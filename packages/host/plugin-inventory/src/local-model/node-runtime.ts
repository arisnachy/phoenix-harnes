import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, freemem, totalmem } from 'node:os'
import { retainResidentContext } from './resource-plan.js'
import path from 'node:path'
import net from 'node:net'
import type { LocalThinkingCapabilities } from './types.js'
import { createLocalModelPaths } from './paths.js'
import { prepareWindowsVulkan } from './accelerator.js'
import { planManagedContext } from './context-plan.js'
import { prepareDflashDraft } from './dflash-draft.js'
import { resolveLearnedAdapter, rejectLearnedAdapter, resolveLearnedThreads } from './learned-adapter.js'
import { comparableOllamaTag, validOllamaTag, estimateLocalKvBytesPerToken, resolveAdaptiveLocalContext, parseOllamaResidency, ollamaOutputBudget, type OllamaDiscoveredModel } from './catalog.js'
import { createLocalModelStateStore } from './state.js'
import { downloadVerifiedArtifact } from './download.js'
import { extractArchiveWithTar } from './extract.js'
import {
  createLocalModelRuntimeManager,
  LocalModelRuntimeFault,
  type LocalModelRuntimeManager,
  type LocalServerHandle,
} from './manager.js'

/**
 * Resolve the Phoenix-owned application data root for local-model storage.
 * `PHOENIX_HOME` is the only environment override; legacy DeepSeek namespaces
 * are intentionally ignored so new Phoenix data never lands under `.dsh`.
 * @param environment - Environment values used to resolve the override.
 * @param homeDirectory - User home directory used for the default location.
 * @returns Absolute Phoenix application-data root.
 */
export function resolvePhoenixHome(
  environment: Readonly<Record<string, string | undefined>> = process.env,
  homeDirectory: string = homedir(),
): string {
  const configured = environment['PHOENIX_HOME']?.trim()
  return configured === undefined || configured.length === 0
    ? path.join(homeDirectory, '.phoenix')
    : path.resolve(configured)
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

/** Reserve an ephemeral TCP port reachable only through loopback. */
async function allocateLoopbackPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        server.close()
        reject(new LocalModelRuntimeFault('port-unavailable', 'Phoenix Local no pudo reservar un puerto loopback.'))
        return
      }
      const port = address.port
      server.close((error) => {
        if (error === undefined) resolve(port)
        else reject(error)
      })
    })
  })
}

function spawnLocalServer(executable: string, args: string[], onExit: (error?: Error) => void): LocalServerHandle {
  const child = spawn(executable, args, {
    windowsHide: true,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let diagnostics = ''
  const remember = (chunk: Buffer | string): void => {
    diagnostics = `${diagnostics}${String(chunk)}`.slice(-16_384)
  }
  child.stdout?.on('data', remember)
  child.stderr?.on('data', remember)
  child.once('error', (error) =>{  onExit(error) })
  child.once('exit', (code, signal) => {
    if (code === 0 || signal === 'SIGTERM') onExit()
    else onExit(new Error(
      `llama-server terminó con código ${String(code)}${signal === null ? '' : ` (${signal})`}`
      + (diagnostics.trim().length === 0 ? '' : `: ${diagnostics.trim()}`),
    ))
  })
  return {
    ...(child.pid === undefined ? {} : { pid: child.pid }),
    async stop(): Promise<void> {
      if (child.exitCode !== null || child.killed) return
      child.kill('SIGTERM')
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL')
          resolve()
        }, 3_000)
        timeout.unref()
        child.once('exit', () => {
          clearTimeout(timeout)
          resolve()
        })
      })
    },
  }
}

async function probeHealth(baseUrl: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2_000) })
      if (response.ok) return
      lastError = new Error(`HTTP ${String(response.status)}`)
    } catch (error) {
      lastError = error
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new LocalModelRuntimeFault('health-timeout', 'llama-server no respondió al health check local a tiempo.', {
    cause: lastError,
  })
}

/**
 * Check only the loopback Ollama daemon and the exact local model tag.
 * No remote hosts, cloud APIs, implicit pulls, or user-owned file writes.
 */
async function probeInstalledOllamaModel(modelTag: string): Promise<void> {
  let response: Response
  try {
    response = await fetch('http://127.0.0.1:11434/api/tags', {
      signal: AbortSignal.timeout(3_000),
    })
  } catch (error) {
    throw new LocalModelRuntimeFault(
      'ollama-unavailable',
      'No se puede conectar con Ollama. Inícialo en esta computadora y comprueba el puerto 11434.',
      { cause: error },
    )
  }
  if (!response.ok) {
    throw new LocalModelRuntimeFault('ollama-unavailable', `Ollama respondió HTTP ${String(response.status)}.`)
  }
  const payload = await response.json() as { models?: Array<{ name?: string; model?: string }> }
  const wanted = comparableOllamaTag(modelTag)
  const installed = Array.isArray(payload.models) && payload.models.some(entry =>
    (typeof entry.name === 'string' && comparableOllamaTag(entry.name) === wanted)
      || (typeof entry.model === 'string' && comparableOllamaTag(entry.model) === wanted),
  )
  if (!installed) {
    throw new LocalModelRuntimeFault(
      'ollama-model-missing',
      `No se encontró ${modelTag} en Ollama. Ejecuta: ollama pull ${modelTag}`,
    )
  }
}

/**
 * Query Ollama's authoritative local model metadata without pulling or updating
 * anything. Named reasoning levels must never be invented or inferred.
 * @param model - Exact local Ollama model tag to inspect.
 * @returns Advertised thinking choices or undefined on unsupported Ollama versions.
 */
export async function readOllamaThinkingCapabilities(model: string): Promise<LocalThinkingCapabilities | undefined> {
  const response = await fetch('http://127.0.0.1:11434/api/show', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model }),
    signal: AbortSignal.timeout(3_000),
  })
  if (!response.ok) return undefined
  const payload = await response.json() as {
    thinking?: { values?: unknown; default?: unknown }
    capabilities?: unknown
    details?: { family?: unknown }
  }
  const raw = payload.thinking
  if (!Array.isArray(raw?.values)) {
    // Standard Ollama /api/show advertises "thinking" in capabilities but
    // does not necessarily include a values extension. Qwen3-family thinking
    // uses the native boolean switch; never infer named levels for other families.
    const family = payload.details?.family
    if (Array.isArray(payload.capabilities) && payload.capabilities.includes('thinking')
      && typeof family === 'string' && /^qwen(?:3|35|3next)(?:[._-][a-z0-9]+)*$/iu.test(family)) {
      return { values: [false, true], default: null }
    }
    return undefined
  }
  const values = raw.values.filter((value): value is boolean | string =>
    typeof value === 'boolean' || (typeof value === 'string' && value.length > 0 && value.length <= 64))
  if (values.length === 0 || values.length > 16) return undefined
  const defaultValue = raw.default
  const selectedDefault = values.find(value => value === defaultValue) ?? null
  return { values, default: selectedDefault }
}

/** Read the installed Ollama catalog and model-reported native context.
 * The returned operational window is capped separately by local free memory. */
export async function listInstalledOllamaModels(): Promise<OllamaDiscoveredModel[]> {
  const response = await fetch('http://127.0.0.1:11434/api/tags', {
    signal: AbortSignal.timeout(4_000),
  })
  if (!response.ok) throw new Error(`Ollama /api/tags: HTTP ${String(response.status)}`)
  const result = await response.json() as { models?: Array<{ name?: string; model?: string; size?: number; digest?: unknown }> }
  const candidates = (result.models ?? []).slice(0, 128)
    .filter((entry): entry is { name: string; size?: number; digest?: unknown } =>
      typeof entry.name === 'string' && validOllamaTag(entry.name))
  return inspectOllamaModels(candidates, 3_000)
}

async function readInstalledOllamaSize(tag: string): Promise<number | undefined> {
  try {
    const response = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(1_250) })
    if (!response.ok) return undefined
    const payload: unknown = await response.json()
    if (payload === null || typeof payload !== 'object') return undefined
    const rows = (payload as { models?: unknown }).models
    if (!Array.isArray(rows) || rows.length > 128) return undefined
    const wanted = comparableOllamaTag(tag)
    const sizes = new Set<number>()
    for (const row of rows as unknown[]) {
      if (row === null || typeof row !== 'object') continue
      const { name, model, size } = row as Record<string, unknown>
      const exact = typeof name === 'string' ? name : model
      if (typeof exact !== 'string' || !validOllamaTag(exact) || comparableOllamaTag(exact) !== wanted) continue
      if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) return undefined
      sizes.add(size)
    }
    return sizes.size === 1 ? sizes.values().next().value : undefined
  } catch {
    return undefined
  }
}

/** Inspect the selected local Ollama model before the full catalog is loaded.
 * @param tag - Exact local model tag.
 * @param sizeBytes - Known installed weight bytes, or zero if not yet discovered.
 * @param installedDigest - Last known installed identity, when available.
 * @returns The observed model and the admissible context budget.
 */
export async function inspectSelectedOllamaModel(tag: string, sizeBytes: number, installedDigest?: string): Promise<OllamaDiscoveredModel | undefined> {
  if (!validOllamaTag(tag)) return undefined
  const knownSize = Number.isSafeInteger(sizeBytes) && sizeBytes > 0
  const sizeProbe = knownSize ? undefined : readInstalledOllamaSize(tag)
  const [model] = await inspectOllamaModels([{ name: tag, size: knownSize ? sizeBytes : 0, digest: installedDigest }], 1_250, sizeProbe)
  return model
}

// A failed/malformed response or truncated list is not proof of absence.
function completeResidentOllamaTags(payload: unknown): ReadonlySet<string> | undefined {
  if (payload === null || typeof payload !== 'object') return undefined
  const rows = (payload as { models?: unknown }).models
  if (!Array.isArray(rows) || rows.length > 128) return undefined
  const tags = new Set<string>()
  for (const row of rows as unknown[]) {
    if (row === null || typeof row !== 'object') return undefined
    const { name, model } = row as Record<string, unknown>
    const tag = typeof name === 'string' ? name : model
    if (typeof tag !== 'string' || !validOllamaTag(tag)) return undefined
    tags.add(comparableOllamaTag(tag))
  }
  return tags
}

async function inspectOllamaModels(
  candidates: readonly { name: string; size?: number; digest?: unknown }[],
  showTimeoutMs: number,
  selectedSize?: Promise<number | undefined>,
): Promise<OllamaDiscoveredModel[]> {
  // A bounded loopback read measures actual resident CPU/GPU distribution.
  // Missing /api/ps support must never block the model catalog.
  const residency = fetch('http://127.0.0.1:11434/api/ps', { signal: AbortSignal.timeout(1_500) })
    .then(async (response): Promise<unknown> => response.ok ? await response.json() : undefined)
    .catch(() => undefined)
    .then(payload => ({
      models: parseOllamaResidency(payload),
      tags: completeResidentOllamaTags(payload),
    }))
  // Bound metadata calls so even large installations do not flood the daemon.
  const descriptions: OllamaDiscoveredModel[] = []
  for (let index = 0; index < candidates.length; index += 6) {
    const group = await Promise.all(candidates.slice(index, index + 6).map(async (entry) => {
      let nativeContextWindow: number | undefined
      let kvBytesPerToken: number | undefined
      let capabilities: string[] | undefined
      let quantization: string | undefined
      let parameterSize: string | undefined
      try {
        const response = await fetch('http://127.0.0.1:11434/api/show', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: entry.name }),
          signal: AbortSignal.timeout(showTimeoutMs),
        })
        if (response.ok) {
          const metadata = await response.json() as {
            model_info?: Record<string, unknown>
            capabilities?: unknown
            details?: { quantization_level?: unknown; parameter_size?: unknown }
          }
          if (Array.isArray(metadata.capabilities)) capabilities = metadata.capabilities.filter((value): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,40}$/u.test(value)).slice(0, 20)
          if (typeof metadata.details?.quantization_level === 'string') quantization = metadata.details.quantization_level.slice(0, 40)
          if (typeof metadata.details?.parameter_size === 'string') parameterSize = metadata.details.parameter_size.slice(0, 40)
          const capacities = Object.entries(metadata.model_info ?? {})
            .filter(([key, value]) => key.endsWith('.context_length')
              && typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
            .map(([, value]) => value as number)
          const info = metadata.model_info ?? {}
          const architecture = info['general.architecture']
          const exact = typeof architecture === 'string' ? info[architecture + '.context_length'] : undefined
          if (typeof exact === 'number' && Number.isSafeInteger(exact) && exact > 0) nativeContextWindow = exact
          else if (capacities.length === 1) nativeContextWindow = capacities[0]
          kvBytesPerToken = estimateLocalKvBytesPerToken(info)
        }
      } catch {
        // Context metadata is optional; never claim an unknown native maximum.
      }
      const [{ models, tags }, selectedSizeBytes] = await Promise.all([residency, selectedSize])
      const tag = comparableOllamaTag(entry.name)
      const installedDigest = typeof entry.digest === 'string' && /^[0-9a-f]{64}$/iu.test(entry.digest)
        ? entry.digest.toLowerCase() : undefined
      const { digest: residentDigest, ...allocation } = models.get(tag) ?? {}
      // An earlier load can still appear under a tag now pointing at a new artifact.
      const replaced = installedDigest !== undefined && residentDigest !== undefined && installedDigest !== residentDigest
      const resident = replaced ? undefined : allocation
      const confirmedNotResident = replaced || (tags !== undefined && !tags.has(tag))
      const memory = freemem()
      const sizeBytes = selectedSizeBytes
        ?? (typeof entry.size === 'number' && Number.isSafeInteger(entry.size) && entry.size > 0 ? entry.size : 0)
      // A native context limit says nothing about the RAM left after loading
      // unknown weights. Only measured residency can justify a larger window.
      const coldContext = sizeBytes === 0 ? Math.min(nativeContextWindow ?? 4_096, 4_096)
        : resolveAdaptiveLocalContext(nativeContextWindow, memory, sizeBytes, kvBytesPerToken)
      const contextWindow = retainResidentContext(coldContext, nativeContextWindow, resident, memory, totalmem(), kvBytesPerToken)
      return {
        tag: entry.name, sizeBytes,
        ...(installedDigest === undefined ? {} : { installedDigest }),
        ...resident,
        ...(confirmedNotResident ? { confirmedNotResident: true as const } : {}),
        estimatedRamBytes: sizeBytes + 1_000_000_000,
        contextWindow,
        ...(nativeContextWindow === undefined ? {} : { nativeContextWindow }),
        ...(capabilities === undefined ? {} : { capabilities }),
        ...(quantization === undefined ? {} : { quantization }),
        ...(parameterSize === undefined ? {} : { parameterSize }),
        maxTokens: ollamaOutputBudget(contextWindow),
      }
    }))
    descriptions.push(...group)
  }
  return descriptions
}

/** Explicit user-requested Ollama pull; surface real byte-level progress. */
export async function pullOllamaModel(
  tag: string,
  onProgress: (progress: { receivedBytes: number; totalBytes?: number }) => void,
): Promise<void> {
  if (!validOllamaTag(tag)) throw new LocalModelRuntimeFault('invalid-model', 'Nombre de modelo Ollama inválido.')
  const response = await fetch('http://127.0.0.1:11434/api/pull', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: tag, stream: true }),
    signal: AbortSignal.timeout(30 * 60_000),
  })
  if (!response.ok || response.body === null) {
    throw new LocalModelRuntimeFault('ollama-pull-failed', `Ollama rechazó la descarga (HTTP ${String(response.status)}).`)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  let succeeded = false
  const checkLine = (line: string): void => {
    if (!line.trim()) return
    if (line.length > 1_000_000) throw new LocalModelRuntimeFault('ollama-pull-failed', 'Ollama envió un evento de descarga demasiado grande.')
    const parsed: unknown = JSON.parse(line)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new LocalModelRuntimeFault('ollama-pull-failed', 'Ollama envió un evento de descarga inválido.')
    }
    const event = parsed as { error?: unknown; completed?: unknown; total?: unknown; status?: unknown }
    if (typeof event.error === 'string' && event.error) throw new LocalModelRuntimeFault('ollama-pull-failed', event.error.slice(0, 500))
    succeeded = event.status === 'success'
    if (typeof event.completed === 'number') onProgress({
      receivedBytes: Math.max(0, event.completed),
      ...(typeof event.total === 'number' && event.total > 0 ? { totalBytes: event.total } : {}),
    })
  }
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      pending += decoder.decode(part.value, { stream: true })
      const lines = pending.split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) checkLine(line)
      if (pending.length > 1_000_000) throw new LocalModelRuntimeFault('ollama-pull-failed', 'Ollama envió un evento de descarga demasiado grande.')
    }
    checkLine(pending + decoder.decode())
    // Byte progress and a clean EOF do not prove the manifest was installed.
    if (!succeeded) throw new LocalModelRuntimeFault('ollama-pull-failed', 'Ollama cerró la descarga sin confirmar que terminó.')
  } catch (error) {
    void reader.cancel().catch(() => undefined)
    throw error
  } finally {
    reader.releaseLock()
  }
}

/** A destructive user action, never a side effect of disconnect. */
export async function deleteInstalledOllamaModel(tag: string): Promise<void> {
  if (!validOllamaTag(tag)) throw new LocalModelRuntimeFault('invalid-model', 'Nombre de modelo Ollama inválido.')
  const response = await fetch('http://127.0.0.1:11434/api/delete', {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: tag }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new LocalModelRuntimeFault('ollama-delete-failed',
    `Ollama no pudo eliminar ${tag} (HTTP ${String(response.status)}).`)
}

/**
 * Create the production Phoenix Local runtime manager for this Host process.
 * The heavy llama-server receives an ephemeral loopback port and stays hidden
 * behind Phoenix's stable proxy; no model is downloaded until Settings asks.
 * @returns the initialized local-model runtime manager.
 */
export async function createNodeLocalModelRuntimeManager(): Promise<LocalModelRuntimeManager> {
  const paths = createLocalModelPaths(path.join(resolvePhoenixHome(), 'local-models'), process.platform)
  const stateStore = createLocalModelStateStore({
    statePath: paths.statePath,
    readFile,
    writeFile,
    rename,
    mkdir,
  })
  return createLocalModelRuntimeManager({
    platform: process.platform,
    arch: process.arch,
    paths,
    stateStore,
    downloadArtifact: downloadVerifiedArtifact,
    extractArchive: extractArchiveWithTar,
    pathExists,
    mkdir: (target, options) => mkdir(target, options),
    remove: (target, options) => rm(target, options),
    allocatePort: allocateLoopbackPort,
    spawnServer: spawnLocalServer,
    resolveLearnedAdapter,
    resolveLearnedThreads,
    rejectLearnedAdapter,
    probeHealth,
    probeOllamaModel: probeInstalledOllamaModel,
    listOllamaModels: listInstalledOllamaModels,
    inspectOllamaModel: inspectSelectedOllamaModel,
    enableStrata:true,
    pullOllamaModel,
    deleteOllamaModel: deleteInstalledOllamaModel,
    readOllamaThinking: readOllamaThinkingCapabilities,
    freeMemoryBytes: freemem,
    resolveManagedContext: (model, free) => planManagedContext(model.contextWindow, free, model.sizeBytes, model.id),
    prepareAcceleratedRuntime: () => prepareWindowsVulkan(paths),
    dedicatedGpuFreeBytes: async (executable) => {
      // The CUDA runtime and one measured dedicated NVIDIA device are the
      // only unambiguous association here. Other backends retain the RAM gate.
      if (process.platform !== 'win32' || path.basename(path.dirname(executable)) !== 'b10964-cuda') return undefined
      try {
        const result = await promisify(execFile)('nvidia-smi.exe', [
          '--query-gpu=memory.free', '--format=csv,noheader,nounits',
        ], { windowsHide: true, timeout: 5000, maxBuffer: 32768 })
        const rows = result.stdout.trim().split(/\r?\n/u)
        const freeMiB = rows[0]?.trim()
        if (rows.length !== 1 || freeMiB === undefined || !/^\d+$/u.test(freeMiB)) return undefined
        const bytes = Number(freeMiB) * 1024 ** 2
        return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined
      } catch { return undefined }
    },
    speculativeNgram: process.env['PHOENIX_LOCAL_SPECULATION'] === 'ngram',
    prepareDflashDraft: modelId => prepareDflashDraft(paths, modelId, freemem()),
  })
}
