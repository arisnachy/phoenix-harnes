import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { open, mkdir, opendir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join, relative } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ensureRustingStrataInstalled } from './rustingstrata-install.ts'
import { classifyRustingCudaGguf, readRustingGgufFacts } from './rustingstrata-gguf.js'
import type { GgufFacts } from './rustingstrata-gguf.js'
import type { LocalModelPaths } from './paths.js'
import type { LocalModelCatalogEntry } from './types.js'

type Entry = Extract<LocalModelCatalogEntry, { backend: 'rustingstrata' }>
/** Startup budget when the native engine has not reported first-time CUDA compilation. */
export const RUSTINGSTRATA_START_TIMEOUT_MS = 300_000
const RUSTINGSTRATA_FIRST_CUDA_START_TIMEOUT_MS = 1_200_000

/**
 * Return a bounded startup budget based on the native CUDA compiler message.
 * @param nativeOutput - Recent output from the owned RustingStrata child process.
 * @returns Maximum elapsed startup time in milliseconds.
 */
export function rustingStrataStartupTimeout(nativeOutput: string): number {
  // oxlint-disable-next-line @stylistic/max-len -- Match the exact upstream CUDA compile marker.
  return /(?:^|\n)\[\d{2}:\d{2}:\d{2}\] compiling CUDA kernels for sm_\d+ with NVRTC \d+\.\d+ \(first run only\)(?:\r?\n|$)/u.test(nativeOutput)
    ? RUSTINGSTRATA_FIRST_CUDA_START_TIMEOUT_MS : RUSTINGSTRATA_START_TIMEOUT_MS
}
const context = 200_000

/** Explicit launch settings admitted for the installed CUDA artifact pair. */
export interface RustingStrataLaunchProfile {
  readonly contextWindow: number
  readonly device: number
  readonly backend: 'cuda' | 'vulkan' | 'hip'
  readonly kv: 'q4' | 'q8' | 'f16'
  readonly threads: number
  readonly chunk: number
  readonly short: number
  readonly vramMarginMiB: number
  readonly ramMarginMiB: number
  readonly expertCacheRamMiB: number
  readonly tailSkip: number
  readonly mtp: number
  readonly think: boolean
  readonly thinkingBudget: number
  readonly reasoningEffort: 'low' | 'medium' | 'high'
  readonly preserveThinking: boolean
  readonly parallel: number
  readonly mmproj?: string
  readonly temp?: number
}

/** The pinned configuration remains the calibrated baseline for RTX 3060. */
export const RUSTINGSTRATA_RTX3060_BASELINE: RustingStrataLaunchProfile = Object.freeze({
  contextWindow: context,
  device: 0,
  backend: 'cuda',
  kv: 'q4',
  threads: 8,
  chunk: 2048,
  short: 32,
  vramMarginMiB: 512,
  ramMarginMiB: 4096,
  expertCacheRamMiB: 1024,
  tailSkip: 0,
  mtp: 0,
  think: true,
  thinkingBudget: 0,
  reasoningEffort: 'high',
  preserveThinking: true,
  parallel: 1,
})
const mib = 1024 ** 2
const id = 'qwen4-35b-a3b-iq3-xxs'
const modelName = 'phoenix-rustingstrata-' + id
const metadataCache = new Map<string, GgufFacts>()

async function artifact(file: string, expectedSize?: number) {
  const path = await realpath(file)
  const info = await stat(path, { bigint: true })
  if (!info.isFile() || (expectedSize !== undefined && info.size !== BigInt(expectedSize))) throw new Error('RustingStrata artifact does not match the experimental profile.')
  const handle = await open(path, 'r')
  try {
    const header = Buffer.alloc(8)
    if ((await handle.read(header)).bytesRead !== 8 || header.toString('ascii', 0, 4) !== 'GGUF' || header.readUInt32LE(4) !== 3) {
      throw new Error('RustingStrata expected a GGUF v3 artifact.')
    }
  } finally { await handle.close() }
  return {
    path, sizeBytes: Number(info.size), identity:[path, String(info.dev), String(info.ino), String(info.size), String(info.mtimeNs)],
  }
}

async function profile(paths: LocalModelPaths) {
  const platformRoot = process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Strata')
    : join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'strata')
  for (const root of [paths.modelsDir, join(platformRoot, 'Strata-data', 'models', 'qwen4-gsq')]) {
    try {
      const model = await artifact(join(root, 'trunk40-GSQ-RCO-IQ3_XXS.gguf'), 15051128128)
      const ple = await artifact(join(root, 'Qwen4-35B-A3B-ngram-IQ4_NL.gguf'), 11520258240)
      const key = JSON.stringify(model.identity)
      let facts = metadataCache.get(key)
      if (facts === undefined) {
        facts = await readRustingGgufFacts(model.path)
        if (facts === undefined) continue
        if (metadataCache.size >= 4) metadataCache.clear()
        metadataCache.set(key, facts)
      }
      if (facts.architecture !== 'qwen4exp') continue
      const availableContext = Math.min(context, facts.contextWindow ?? context)
      if (availableContext < 4096) continue
      const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
      const weightGroup = digest([model.identity, ple.identity])
      const entry: Entry = {
        id:'rustingstrata:' + id, backend:'rustingstrata', rustingStrataId:id, rustingStrataModelName:modelName,
        runtimeVersion:'1.8.5', displayName:'Qwen4-35B-A3B · GSQ-RCO IQ3_XXS', architecture:'qwen4', quantization:'IQ3_XXS',
        contextWindow:availableContext, maxTokens:availableContext - 1, sizeBytes:26571386368,
        estimatedRamBytes:20 * 1024 * mib, recommended:false, vision:false, weightGroup,
        profileHash:digest([weightGroup, '1.8.5', availableContext, facts.fileType, 'cuda-rtx3060-v1']),
      }
      return { entry, model:model.path, ple:ple.path }
    } catch (error) {
      // Pinned weights are optional on a fresh installation; missing files are not an error.
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue
      console.warn('[RustingStrata] profile discovery skipped root:', root, error instanceof Error ? error.message : String(error))
    }
  }
}

async function managedProfiles(paths: LocalModelPaths) {
  const entries: Array<{ entry: Entry; model: string; ple?: string }> = []
  try {
    const root = await realpath(paths.modelsDir)
    const folder = await opendir(root)
    let scanned = 0
    for await (const file of folder) {
      if (++scanned > 128) break
      if (!file.isFile() || !/\.gguf$/iu.test(file.name) || /^\W*mmproj/iu.test(file.name)) continue
      try {
        const candidate = await artifact(join(root, file.name))
        if (relative(root, candidate.path) !== file.name || !Number.isSafeInteger(candidate.sizeBytes)) continue
        const identity = JSON.stringify(candidate.identity)
        let facts = metadataCache.get(identity)
        if (facts === undefined) {
          facts = await readRustingGgufFacts(candidate.path)
          if (facts === undefined) continue
          if (metadataCache.size >= 64) metadataCache.clear()
          metadataCache.set(identity, facts)
        }
        const compatibility = classifyRustingCudaGguf(facts)
        if (compatibility.kind !== 'candidate') continue
        const weightGroup = createHash('sha256').update(identity).digest('hex')
        const stableId = 'gguf-' + createHash('sha256').update(candidate.path).digest('hex').slice(0, 24)
        const availableContext = Math.min(context, compatibility.nativeContextWindow)
        entries.push({
          model: candidate.path,
          entry: {
            id: 'rustingstrata:' + stableId, backend: 'rustingstrata', rustingStrataId: stableId,
            rustingStrataModelName: 'phoenix-rustingstrata-' + stableId, runtimeVersion: '1.8.5',
            architecture: facts.architecture, displayName: file.name === 'Qwen3.5-4B-Ollama-Q4_K_M.gguf' ? 'Qwen3.5-4B-Q4_K_M' : basename(file.name, '.gguf'),
            quantization: compatibility.quantization, contextWindow: availableContext,
            nativeContextWindow: compatibility.nativeContextWindow, maxTokens: availableContext - 1,
            sizeBytes: candidate.sizeBytes, estimatedRamBytes: 20 * 1024 * mib,
            recommended: false, vision: false, weightGroup,
            profileHash: createHash('sha256').update(JSON.stringify([weightGroup, availableContext, '1.8.5', 'cuda-dense-v1'])).digest('hex'),
          },
        })
      } catch { /* Never publish an unverifiable candidate. */ }
    }
  } catch { /* Managed model folder can be absent. */ }
  return entries
}

/** Enumerate the pinned profile and supported managed GGUF candidates without starting the engine.
 * @param paths - Phoenix's managed model and runtime paths.
 * @returns Experimental managed candidates; launch still verifies attachment and CUDA memory.
 */
export async function listRustingStrataModels(paths: LocalModelPaths): Promise<Entry[]> {
  if (process.arch !== 'x64' || !['win32', 'linux'].includes(process.platform)) return []
  const found = await profile(paths)
  return [...(found ? [found.entry] : []), ...(await managedProfiles(paths)).map(item => item.entry)]
}

/** Native counters safe to publish; excludes model text, credentials and paths. */
export interface RustingStrataTelemetry {
  backend: 'cuda'
  contextWindow: number
  vramUsedBytes?: number
  vramTotalBytes?: number
  ramCapBytes?: number
  expertHits?: number
  expertMisses?: number
  lastRates?: { prefill?: number; decode?: number }
}

const statsObject = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const counter = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const rate = (tokens: number, ms: unknown): number | undefined => {
  if (tokens <= 0 || typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return
  const value = tokens * 1000 / ms
  if (Number.isFinite(value)) return value
}

/** Project only the measured numbers for the expected loaded CUDA model.
 * @param value - Untrusted authenticated server telemetry.
 * @param expectedModel - Exact alias of the managed model.
 * @returns Validated counters, or undefined if the runtime is not ready.
 */
export function parseRustingStrataTelemetry(value: unknown, expectedModel: string): RustingStrataTelemetry | undefined {
  const stats = statsObject(value)
  if (stats.model !== expectedModel || stats.backend !== 'cuda' || stats.loading !== false || stats.unloaded !== false
      || !counter(stats.ctx) || stats.ctx <= 0) return
  const out: RustingStrataTelemetry = { backend:'cuda', contextWindow:stats.ctx }
  const [used, total] = Array.isArray(stats.vram) ? stats.vram as unknown[] : []
  if (counter(used) && counter(total) && total > 0 && used <= total) {
    out.vramUsedBytes = used
    out.vramTotalBytes = total
  }
  if (counter(stats.ram_cap) && stats.ram_cap > 0) out.ramCapBytes = stats.ram_cap
  const [hits, misses] = Array.isArray(stats.experts) ? stats.experts as unknown[] : []
  if (counter(hits) && counter(misses)) { out.expertHits = hits; out.expertMisses = misses }
  const recent = Array.isArray(stats.recent) ? stats.recent.slice(-40).map(statsObject) : []
  const last = recent.findLast(row => row.model === expectedModel && typeof row.finish === 'string'
    && ['stop', 'length', 'tool_calls'].includes(row.finish))
  if (last) {
    const prefill = counter(last.prompt_tokens) && counter(last.cached_tokens) && last.cached_tokens <= last.prompt_tokens
      ? rate(last.prompt_tokens - last.cached_tokens, last.prefill_ms) : undefined
    const decode = counter(last.completion_tokens) ? rate(last.completion_tokens, last.decode_ms) : undefined
    if (prefill !== undefined || decode !== undefined) {
      out.lastRates = { ...(prefill === undefined ? {} : { prefill }), ...(decode === undefined ? {} : { decode }) }
    }
  }
  return out
}

/** Host-private handle for the owned RustingStrata child. */
export interface RustingStrataHandle {
  readonly baseUrl: string
  readonly apiKey: string
  readonly pid?: number
  stop(): Promise<void>
  readTelemetry(): Promise<RustingStrataTelemetry | undefined>
  releaseIfExited(): boolean
}

/** Build a pinned profile; only managed callers supply the resolved paths.
 * @param port - Allocated local listening port.
 * @param model - Canonical model artifact path.
 * @param ple - Canonical external n-gram table path, when the model requires it.
 * @param cache - Profile-isolated prompt cache path.
 * @param profile - Validated settings for the recognized artifact.
 * @param alias - Internal model-specific name validated before starting the server.
 * @returns Arguments for the pinned executable.
 */
export function rustingStrataLaunchArgs(
  port: number, model: string, ple: string | undefined, cache: string, profile: RustingStrataLaunchProfile = RUSTINGSTRATA_RTX3060_BASELINE,
  alias = modelName,
): string[] {
  if (!Number.isSafeInteger(profile.contextWindow) || profile.contextWindow < 4096 || profile.contextWindow > context) {
    throw new Error('Invalid RustingStrata context window.')
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid RustingStrata port.')
  if (!/^phoenix-rustingstrata-[a-z0-9][a-z0-9-]{0,100}$/u.test(alias)) throw new Error('Invalid RustingStrata alias.')
  const args = ['serve', '--model', model, ...(ple === undefined ? [] : ['--ple', ple]), '--alias', alias,
    '--gpu', '--backend', profile.backend, '--device', String(profile.device), '--ctx', String(profile.contextWindow), '--kv', profile.kv,
    '--threads', String(profile.threads), '--chunk', String(profile.chunk), '--short', String(profile.short),
    '--vram-margin', String(profile.vramMarginMiB), '--ram-margin', String(profile.ramMarginMiB),
    '--cache-ram', String(profile.expertCacheRamMiB), '--tail-skip', String(profile.tailSkip), '--mtp', String(profile.mtp),
    '--think', String(profile.think), '--thinking-budget', String(profile.thinkingBudget),
    '--reasoning-effort', profile.reasoningEffort, '--preserve-thinking', String(profile.preserveThinking),
    '--parallel', String(profile.parallel), '--addr', `127.0.0.1:${String(port)}`, '--prompt-cache', cache]
  if (profile.mmproj !== undefined) args.push('--mmproj', profile.mmproj)
  if (profile.temp !== undefined) args.push('--temp', String(profile.temp))
  return args
}

/** Dynamic memory admission based on weights, experts, KV cache, and buffers.
 * @param freeRamBytes - Currently available physical system memory.
 * @param gpuFreeBytes - Verified currently available dedicated memory.
 * @param profile - Launch profile used to estimate KV cache and memory margins.
 */
export function admitRustingStrataMemory(
  freeRamBytes: number,
  gpuFreeBytes?: number,
  profile: RustingStrataLaunchProfile = RUSTINGSTRATA_RTX3060_BASELINE,
): void {
  // RustingStrata uses mmap, selective expert loading, and native --vram-margin/--ram-margin
  // rather than loading the entire GGUF/PLE file size into resident RAM upfront.
  const minVramBytes = (profile.vramMarginMiB + 1024) * mib
  const minRamBytes = (profile.ramMarginMiB + profile.expertCacheRamMiB) * mib
  if (!Number.isFinite(freeRamBytes) || freeRamBytes < minRamBytes
      || gpuFreeBytes === undefined || !Number.isFinite(gpuFreeBytes) || gpuFreeBytes < minVramBytes) {
    throw new Error('Memoria RAM o VRAM libre insuficiente para los márgenes y caché de expertos de RustingStrata.')
  }
}

/** Start the managed, exact-model runtime and authenticate readiness before publishing a route.
 * @param model - The selected experimental catalog entry.
 * @param paths - Phoenix's persistent runtime and model paths.
 * @param port - Allocated local listening port.
 * @param freeRamBytes - Current physical system memory available to the runner.
 * @param gpuFreeBytes - Verified available memory on the CUDA device.
 * @param refreshMemory - Fresh budgets after download and just before allocating the device.
 * @returns An authenticated endpoint and owned process lifecycle handle.
 */
export async function startInstalledRustingStrata(model: Entry, paths: LocalModelPaths, port: number,
  freeRamBytes: number, gpuFreeBytes?: number,
  refreshMemory?: () => Promise<{ ram: number; vram: number | undefined }>,
): Promise<RustingStrataHandle> {
  admitRustingStrataMemory(freeRamBytes, gpuFreeBytes)
  const found = model.rustingStrataId === id ? await profile(paths)
    : (await managedProfiles(paths)).find(candidate => candidate.entry.id === model.id)
  const profileHash = found?.entry.profileHash
  if (!found || profileHash === undefined || found.entry.id !== model.id || profileHash !== model.profileHash
    || model.contextWindow > found.entry.contextWindow) {
    throw new Error('Los archivos del perfil RustingStrata cambiaron.')
  }
  if (found.ple === undefined && (gpuFreeBytes ?? 0) < found.entry.sizeBytes + 2 * 1024 * mib) {
    throw new Error('RustingStrata no verificó VRAM libre suficiente para los pesos GGUF y buffers CUDA.')
  }
  const dataDir = join(paths.runtimesDir, 'rustingstrata')
  const installer = await ensureRustingStrataInstalled({ dataDir })
  const cacheDir = join(paths.root, 'rustingstrata-cache')
  await mkdir(cacheDir, { recursive:true })
  const apiKey = randomBytes(32).toString('hex')
  // Isolate upstream presets, MCP settings, chats, and cache from existing installations.
  const home = join(dataDir, 'private-home')
  const temp = join(home, 'tmp')
  const appData = join(home, 'AppData')
  await Promise.all([mkdir(temp, { recursive:true }), mkdir(appData, { recursive:true })])
  const env: NodeJS.ProcessEnv = {
    STRATA_API_KEY:apiKey, STRATA_NO_UPDATE_CHECK:'1',
    HOME:home, USERPROFILE:home, LOCALAPPDATA:appData, APPDATA:appData,
    XDG_CONFIG_HOME:home, XDG_CACHE_HOME:home, XDG_DATA_HOME:home,
    TMP:temp, TEMP:temp, TMPDIR:temp,
  }
  if (process.platform === 'win32') {
    const windows = process.env.SystemRoot || 'C:\\Windows'
    env.SYSTEMROOT = windows
    env.WINDIR = windows
    env.PATH = [installer.nvrtc ? dirname(installer.nvrtc) : undefined, join(windows, 'System32'), windows].filter(Boolean).join(delimiter)
  } else env.PATH = '/usr/bin:/bin'
  if (installer.nvrtc) env.STRATA_NVRTC = installer.nvrtc
  const launchProfile = { ...RUSTINGSTRATA_RTX3060_BASELINE, contextWindow: model.contextWindow }
  const cacheKey = createHash('sha256').update(JSON.stringify([profileHash, launchProfile])).digest('hex')
  const args = rustingStrataLaunchArgs(port, found.model, found.ple, join(cacheDir, cacheKey + '.bin'), launchProfile, found.entry.rustingStrataModelName)
  const currentMemory = await refreshMemory?.()
  if (currentMemory !== undefined) {
    admitRustingStrataMemory(currentMemory.ram, currentMemory.vram)
    if (found.ple === undefined && (currentMemory.vram ?? 0) < found.entry.sizeBytes + 2 * 1024 * mib) {
      throw new Error('RustingStrata perdió VRAM suficiente antes de cargar el GGUF.')
    }
  }
  const startAt = Date.now()
  let startupBudget = RUSTINGSTRATA_START_TIMEOUT_MS
  const child = spawn(installer.binary, args, { cwd:home, env, windowsHide:true, stdio:['ignore', 'pipe', 'pipe'], shell:false })
  for (const stream of [child.stdout, child.stderr]) {
    let recent = ''
    stream?.setEncoding('utf8')
    stream?.on('data', (chunk: string) => {
      if (startupBudget !== RUSTINGSTRATA_START_TIMEOUT_MS) return
      const combined = recent + chunk
      startupBudget = rustingStrataStartupTimeout(combined)
      recent = combined.slice(-256)
    })
  }
  const lifecycle = { exited: false, stopped: false }
  const hasExited = (): boolean => lifecycle.exited
  const hasStopped = (): boolean => lifecycle.stopped
  const end = new Promise<void>((resolve) => {
    child.once('error', () => { lifecycle.exited = true; resolve() })
    child.once('exit', () => { lifecycle.exited = true; resolve() })
  })
  const stop = async () => {
    if (hasExited()) return
    if (!hasStopped()) { lifecycle.stopped = true; child.kill() }
    await Promise.race([end, delay(4000)])
    if (!hasExited()) { child.kill('SIGKILL'); await Promise.race([end, delay(4000)]) }
    if (!hasExited()) throw new Error('RustingStrata no confirmó que se detuvo.')
  }
  const baseUrl = `http://127.0.0.1:${String(port)}/v1`
  const readTelemetry = async (): Promise<RustingStrataTelemetry | undefined> => {
    if (hasExited() || hasStopped()) return
    try {
      const response = await fetch(new URL('/api/stats', baseUrl), {
        headers:{ authorization:'Bearer ' + apiKey }, redirect:'error', signal:AbortSignal.timeout(1000),
      })
      if (!response.ok) { await response.body?.cancel(); return }
      const stats: unknown = await response.json()
      if (!hasExited() && !hasStopped()) return parseRustingStrataTelemetry(stats, found.entry.rustingStrataModelName)
    } catch { /* Unavailable stats never become promotional evidence. */ }
  }
  try {
    let diagnostic = 'el motor no respondió al control de salud'
    while (!hasExited() && Date.now() - startAt < startupBudget) {
      try {
        const health = await fetch(new URL('/health', baseUrl), { redirect:'error', signal:AbortSignal.timeout(1000) })
        const state = await health.json() as { status?: string }
        if (health.status === 503 && state.status === 'loading') diagnostic = 'el motor seguía cargando el modelo'
        else if (!health.ok || state.status !== 'ok') diagnostic = 'el motor no confirmó la carga del modelo'
        else diagnostic = 'el motor cargó, pero no confirmó la identidad, CUDA, el contexto o el acceso protegido'
        if (!health.ok || state.status !== 'ok') {
          await Promise.race([end, delay(1000)])
          continue
        }
        const response = await fetch(baseUrl + '/models', {
          headers:{ authorization:'Bearer ' + apiKey }, redirect:'error', signal:AbortSignal.timeout(1000),
        })
        if (response.ok) {
          const data = await response.json() as { data?: { id?: string }[] }
          const stats = await fetch(new URL('/api/stats', baseUrl), {
            headers:{ authorization:'Bearer ' + apiKey }, redirect:'error', signal:AbortSignal.timeout(1000),
          })
          const live = stats.ok ? await stats.json() as {
            model?: string
            backend?: string
            ctx?: number
            slots?: number
            loading?: boolean
            unloaded?: boolean
            vram?: number[]
          } : undefined
          if (!stats.ok) await stats.body?.cancel()
          const gpuReady = live?.model === found.entry.rustingStrataModelName && live.backend === 'cuda' && live.ctx === launchProfile.contextWindow && live.slots === 1
            && live.loading === false && live.unloaded === false && (live.vram?.[0] ?? 0) > 0
          const unauthenticated = await fetch(new URL('/api/stats', baseUrl), {
            redirect:'error', signal:AbortSignal.timeout(1000),
          })
          await unauthenticated.body?.cancel()
          if (Array.isArray(data.data) && data.data.some(row => row.id === found.entry.rustingStrataModelName)
              && gpuReady && [401, 403].includes(unauthenticated.status) && !hasExited()) {
            return { baseUrl, apiKey, ...(child.pid === undefined ? {} : { pid:child.pid }),
              stop, readTelemetry, releaseIfExited:hasExited }
          }
        } else await response.body?.cancel()
      } catch { /* The authenticated endpoint may still be loading. */ }
      await Promise.race([end, delay(1000)])
    }
    throw new Error('RustingStrata no está disponible: ' + (hasExited() ? 'el proceso terminó antes de confirmar la carga' : diagnostic) + '.')
  } catch (error) {
    await stop()
    throw error
  }
}
