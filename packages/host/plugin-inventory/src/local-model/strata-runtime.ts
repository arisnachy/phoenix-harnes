/** Exact Strata artifacts; never infer identity from Ollama names or quantization. */
import { freemem } from 'node:os'
import { readdir, realpath, stat, readFile, writeFile, rename, rm } from 'node:fs/promises'
import { basename, resolve, join, isAbsolute } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { callStrataTool, invalidateStrataLibrary } from './strata-library.ts'
import { assertNoUntrackedStrata, recoverPreviousOwnedStrata, recoverReplacedManagedStrata, rememberStrataOwnerReceipt } from './strata-duplicate-recovery.ts'
import { verifyStrataExpertResidency } from './strata-residency.ts'
import { discoverStrata, ensureStrataControl, holdStrataLifecycle, waitForStrataMaintenance } from './strata-manager.ts'
import type { LocalModelCatalogEntry } from './types.js'

type Row = Record<string, unknown>
type StrataEntry = Extract<LocalModelCatalogEntry, { backend:'strata' }>
const obj = (v: unknown): Row => v && typeof v === 'object' && !Array.isArray(v) ? v as Row : {}
const rows = (v: unknown): Row[] => Array.isArray(v) ? v.map(obj) : []
const idOk = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u.test(v)
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
const supported = (v: unknown): boolean => v === 'fits' || v === 'may run slower'

const digest = (data: string) => createHash('sha256').update(data).digest('hex')

// Strata enumerates strata-*.json itself. Cross-check its live inventory against
// the files on disk, following junctions only for artifact identity, never rewriting paths.
async function discoverProfiles(catalog: unknown, status: unknown): Promise<StrataEntry[]> {
  const root = discoverStrata().installRoot
  const official = parseInstalledStrata(catalog, status)
  const result = new Map(official.map(model => [model.strataId, model]))
  const names = new Set(await readdir(root))
  const denied = new Set(rows(obj(catalog).families).flatMap(f => rows(f.sizes))
    .filter(row => row.on_this_pc === 'does not fit').map(row => row.id))
  for (const row of rows(obj(obj(status).installed).models)) {
    const id = row.model
    if (!idOk(id) || denied.has(id)) continue
    const file = 'strata-' + id + '.json'
    if (!names.has(file) && row.config === undefined) continue
    const base = result.get(id)
    result.delete(id)
    if (!names.has(file) || row.config !== file || row.ready !== true || row.parts_missing !== 0
      || row.api_key_set !== false || row.host !== '127.0.0.1' || !positive(row.context)
      || typeof row.model_name !== 'string' || !row.model_name) continue
    try {
      const path = join(root, file)
      if ((await stat(path)).size > 2 ** 20) continue
      const cfg = obj(JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/u, '')))
      if (cfg.model_name !== row.model_name || typeof cfg.exe !== 'string' || !cfg.exe
        || !Array.isArray(cfg.args) || cfg.api_key || (cfg.host ?? '127.0.0.1') !== '127.0.0.1') continue
      const args = (cfg.args as unknown[]).concat(Array.isArray(cfg.user_args) ? cfg.user_args as unknown[] : [])
      const option = (key: string) => {
        const i = args.lastIndexOf(key)
        const value = args[i + 1]
        return i >= 0 && typeof value === 'string' ? value : undefined
      }
      const cwd = typeof cfg.cwd === 'string' ? resolve(root, cfg.cwd) : root
      const architecture = typeof cfg.arch === 'string' ? cfg.arch : 'unknown'
      const native = option('--native') ?? option('--model') ?? option('--gguf') ?? option('--pack')
        ?? args.find((arg): arg is string => typeof arg === 'string' && /\.(?:gguf|strata|safetensors)$/iu.test(arg))
      if (!native && !base) continue
      const files = new Map<string, string>()
      let bytes = 0
      for (const target of new Set([native, option('--native-dense-gguf'), option('--ple-gguf'), option('--pack'),
        option('--expert-profile'), option('--mtp'), typeof cfg.qwen4_mtp === 'string' && cfg.qwen4_mtp_mode !== 'off' ? cfg.qwen4_mtp : undefined,
        typeof obj(cfg.vision).mmproj === 'string' ? String(obj(cfg.vision).mmproj) : undefined])) {
        if (!target) continue
        const canonical = await realpath(resolve(cwd, target))
        const info = await stat(canonical, { bigint:true })
        if (info.isFile() && info.size === 0n) throw new Error('Empty Strata artifact')
        if (info.isFile()) bytes += Number(info.size)
        files.set(target, JSON.stringify([canonical, String(info.dev), String(info.ino), String(info.size), String(info.mtimeNs)]))
      }
      const quant = typeof cfg.quantization === 'string' ? cfg.quantization
        : /(?:IQ|Q)\d(?:_[A-Z0-9]+)*/u.exec(basename(native ?? '').toUpperCase())?.[0]
      const label = typeof cfg.display_name === 'string' ? cfg.display_name
        : /^qwen4-35b-a3b-/iu.test(id.replace(/^phoenix-/u, '')) && quant && native?.includes('GSQ-RCO')
          ? 'Qwen4-35B-A3B · GSQ-RCO ' + quant : base?.displayName ?? row.model_name
      const vision = row.images === 'gpu' || row.images === 'cpu' || row.images === 'on'
      const live = rows(obj(status).running).find(r => r.loaded === true && r.model === id && r.context === row.context)
      const last = obj(live?.last_request)
      result.set(id, {
        id:'strata:' + id, backend:'strata', strataId:id, strataModelName:row.model_name,
        displayName:label, sizeBytes:bytes || base?.sizeBytes || 0, estimatedRamBytes:base?.estimatedRamBytes ?? 0,
        contextWindow:row.context, maxTokens:row.context - 1, recommended:false,
        architecture, vision, ...(quant ? { quantization:quant } : {}),
        weightGroup:digest(JSON.stringify([architecture, quant, native ? files.get(native) : id, files.get(option('--ple-gguf') ?? '')])),
        profileHash:digest(JSON.stringify([cfg, [...files.values()]])),
        ...(live ? { lastRates:{ ...(positiveRate(last.prompt_per_second) ? { prefill:last.prompt_per_second } : {}),
          ...(positiveRate(last.predicted_per_second) ? { decode:last.predicted_per_second } : {}) } } : {}),
      })
    } catch { /* A partial model or broken junction cannot invalidate another profile. */ }
  }
  return [...result.values()].sort((a,b) => Number(b.strataId === b.strataModelName) - Number(a.strataId === a.strataModelName))
}

/** Session caching is opt-in and can only use the locally configured private
 * checkpoint directory. Never change model, quantization or inference flags. */
export async function configuredStrataRelayRoot(model:StrataEntry):Promise<string|undefined>{
  const requested=process.env.PHOENIX_STRATA_RELAY_ROOT?.trim()
  if(!requested||!isAbsolute(requested)||!idOk(model.strataId))return undefined
  try{
    const configPath=join(discoverStrata().installRoot,'strata-'+model.strataId+'.json')
    if((await stat(configPath)).size>2**20)return undefined
    const config=obj(JSON.parse((await readFile(configPath,'utf8')).replace(/^\uFEFF/u,'')))
    if(typeof config.slot_save_path!=='string'||!isAbsolute(config.slot_save_path))return undefined
    const configured=await realpath(config.slot_save_path)
    return configured===(await realpath(requested))?configured:undefined
  }catch{return undefined}
}
function positiveRate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/**
 * Both official catalog and actual installed configuration must agree.
 * @param catalog - Catalog response describing model families, variants, and fit.
 * @param status - Runtime status with installed model configuration.
 * @param verified - Exact locally tested configurations outside the public catalog.
 * @returns Installed, ready loopback variants whose catalog and configuration agree.
 */
export function parseInstalledStrata(catalog: unknown, status: unknown, verified: ReadonlySet<string> = new Set()): StrataEntry[] {
  const installed = rows(obj(obj(status).installed).models)
  const result: StrataEntry[] = []
  const known = new Set(rows(obj(catalog).families).flatMap(family => rows(family.sizes).map(row => row.id)))
  for (const family of rows(obj(catalog).families)) {
    for (const row of rows(family.sizes)) {
      if (!idOk(row.id) || row.installed !== true || !supported(row.on_this_pc)) continue
      const cfg = installed.find(x => x.model === row.id)
      if (!cfg || cfg.ready !== true || cfg.host !== '127.0.0.1' || cfg.api_key_set !== false
        || typeof cfg.model_name !== 'string' || !cfg.model_name || !positive(cfg.context) || cfg.context < 1024) continue
      const sizeBytes = positive(cfg.disk_bytes) ? cfg.disk_bytes : 0
      const estimatedRamBytes = typeof row.memory_gb === 'number' && Number.isFinite(row.memory_gb) && row.memory_gb > 0
        ? Math.round(row.memory_gb * 1e9) : 0
      result.push({ id: 'strata:' + row.id, backend:'strata', strataId:row.id, strataModelName:cfg.model_name,
        displayName: typeof family.title === 'string' ? family.title + ' · ' + (typeof row.model === 'string' ? row.model : row.id) : (typeof row.model === 'string' ? row.model : row.id),
        sizeBytes, estimatedRamBytes, contextWindow:cfg.context,
        maxTokens:cfg.context - 1, recommended:false })
    }
  }
  for (const cfg of installed) {
    const id = cfg.model
    if (!idOk(id) || !id.startsWith('phoenix-') || known.has(id) || !verified.has(id)
      || cfg.model_name !== id || cfg.config !== 'strata-' + id + '.json' || cfg.ready !== true
      || cfg.parts_missing !== 0 || cfg.host !== '127.0.0.1' || cfg.api_key_set !== false
      || !positive(cfg.context) || cfg.context < 1024 || !positive(cfg.disk_bytes)) continue
    known.add(id)
    result.push({ id:'strata:' + id, backend:'strata', strataId:id, strataModelName:id,
      displayName:cfg.model_name, sizeBytes:cfg.disk_bytes,
      estimatedRamBytes:cfg.disk_bytes, contextWindow:cfg.context, maxTokens:cfg.context - 1, recommended:false })
  }
  return result
}

let cache: { at:number; entries:StrataEntry[] } | undefined
let pending: Promise<StrataEntry[]> | undefined
/**
 * No install side effects from the general model selector; a missing engine is harmless.
 * @param fresh - Bypass a cached list; an existing lookup can still be shared.
 * @returns Compatible installed models, or an empty list if discovery fails.
 */
export async function listInstalledStrataModels(fresh = false): Promise<StrataEntry[]> {
  try { discoverStrata() } catch { cache = undefined; return [] }
  if (!fresh && cache && Date.now() - cache.at < 30_000) return cache.entries
  if (pending) return pending
  pending = (async () => {
    try {
      const [catalog, status] = await Promise.all([
        callStrataTool('strata_models', {}).catch(() => ({})),
        callStrataTool('strata_status', { hardware:false }),
      ])
      const entries = await discoverProfiles(catalog, status)
      cache = { at:Date.now(), entries }
      return entries
    } catch { cache = undefined; return [] }
  })().finally(() => { pending = undefined })
  return pending
}
/**
 * Compare a health reply with the exact selected artifact and context window.
 * @param value - Health payload to validate.
 * @param model - Verified installed model configuration.
 * @returns Whether the reported service, loaded identity, context, and no-key status match.
 */
export function strataHealthMatches(value: unknown, model: StrataEntry): boolean {
  const h = obj(value)
  return h.service === 'strata' && h.loaded === true && h.model === model.strataModelName
    && (model.vision === undefined || model.vision === h.images) && h.max_context === model.contextWindow && !h.api_key
}
/**
 * Read only a loopback Strata health endpoint and require the selected model identity.
 * @param baseUrl - Managed loopback base URL ending in /v1.
 * @param model - Installed model whose identity and context must match the response.
 * @returns Whether the bounded health request completed with an exact match.
 */
export async function checkStrataHealth(baseUrl: string, model: StrataEntry): Promise<boolean> {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/u.test(baseUrl)) return false
  try {
    const response = await fetch(new URL('/health', baseUrl), { signal:AbortSignal.timeout(3000), redirect:'error' })
    return response.ok && strataHealthMatches(await response.json(), model)
  } catch { return false }
}

/** GPU fields copied from Strata's host report without aggregating unified memory. */
export interface StrataGpuResourceProfile {
  name?: string
  vendor?: string
  index?: number
  vramGb?: number
  unifiedGb?: number
  uma?: boolean
}

/** Values are copied from Strata's host report; RAM and GPU memory stay separate. */
export interface StrataResourceProfile {
  os?: string
  machine?: string
  hostRamGb?: number
  pageFileGb?: number
  diskFreeGb?: number
  cpu?: { name?: string; cores?: number; threads?: number }
  gpus: StrataGpuResourceProfile[]
}

/** Read-only status for one verified managed Strata model and loopback port. */
export interface StrataRuntimeStatus {
  backend: 'strata'
  status: 'running' | 'not-running' | 'identity-mismatch' | 'unavailable'
  port: number
  model: { id: string; name: string; contextWindow: number }
  engineVersion?: string
  engineBackend?: string
  engineVendor?: string
  busy?: boolean
  queued?: number
  resourceProfile?: StrataResourceProfile
  error?: { code: string }
}

/** Bounded explicit benchmark result for one verified managed Strata model. */
export interface StrataBenchmarkResult {
  backend: 'strata'
  status: 'completed' | 'busy' | 'not-running' | 'identity-mismatch' | 'failed'
  port: number
  model: { id: string; name: string; contextWindow: number }
  benchmark?: {
    maxTokens: number
    promptTokens?: number
    outputTokens?: number
    wallSeconds?: number
    promptTokensPerSecond?: number
    outputTokensPerSecond?: number
    wallTokensPerSecond?: number
    finishReason?: string
  }
  error?: { code: string }
}

const finite = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
const shortText = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= 120 ? value : undefined
const reportModel = (model: StrataEntry) => ({ id: model.id, name: model.strataModelName, contextWindow: model.contextWindow })
function validPort(port: number): boolean { return Number.isSafeInteger(port) && port >= 1024 && port <= 65535 }
function runtimeRow(value: unknown, port: number): Row | undefined {
  return rows(obj(value).running).find(row => row.port === port && row.other !== true)
}
function queuedCount(row: Row): number | undefined {
  const value = finite(obj(row.activity).queued)
  return value === undefined ? undefined : Math.floor(value)
}
function resourceProfile(value: unknown): StrataResourceProfile | undefined {
  const hardware = obj(value)
  if (!Object.keys(hardware).length) return undefined
  const os = shortText(hardware.os)
  const machine = shortText(hardware.machine)
  const hostRamGb = finite(hardware.ram_gb)
  const pageFileGb = finite(hardware.page_file_gb)
  const diskFreeGb = finite(hardware.disk_free_gb)
  const cpu = obj(hardware.cpu)
  const name = shortText(cpu.name)
  const cores = finite(cpu.cores)
  const threads = finite(cpu.threads)
  const gpus = rows(hardware.gpus).slice(0, 16).map((gpu) => {
    const name = shortText(gpu.name)
    const vendor = shortText(gpu.vendor)
    const index = finite(gpu.index)
    const vramGb = finite(gpu.vram_gb)
    const unifiedGb = finite(gpu.unified_gb)
    return {
      ...(name === undefined ? {} : { name }),
      ...(vendor === undefined ? {} : { vendor }),
      ...(index === undefined ? {} : { index }),
      ...(vramGb === undefined ? {} : { vramGb }),
      ...(unifiedGb === undefined ? {} : { unifiedGb }),
      ...(typeof gpu.uma === 'boolean' ? { uma: gpu.uma } : {}),
    }
  })
  return {
    ...(os === undefined ? {} : { os }),
    ...(machine === undefined ? {} : { machine }),
    ...(hostRamGb === undefined ? {} : { hostRamGb }),
    ...(pageFileGb === undefined ? {} : { pageFileGb }),
    ...(diskFreeGb === undefined ? {} : { diskFreeGb }),
    ...(Object.keys(cpu).length ? { cpu: {
      ...(name === undefined ? {} : { name }),
      ...(cores === undefined ? {} : { cores }),
      ...(threads === undefined ? {} : { threads }),
    } } : {}),
    gpus,
  }
}

async function readStrataStatus(
  model: StrataEntry,
  port: number,
  hardware: boolean,
): Promise<{ value: Row; row: Row | undefined; health: boolean }> {
  const value = obj(await callStrataTool('strata_status', { port, hardware }))
  const row = runtimeRow(value, port)
  const health = row ? await checkStrataHealth(`http://127.0.0.1:${port}/v1`, model) : false
  return { value, row, health }
}

/** Read only the exact managed loopback process; does not start, stop, or benchmark it.
 * @param model Exact installed Strata catalog entry selected by the Host.
 * @param port Managed Strata loopback port.
 * @returns A serializable status with verified identity and available host resources.
 */
export async function getStrataRuntimeStatus(model: StrataEntry, port: number): Promise<StrataRuntimeStatus> {
  const base = { backend: 'strata' as const, port, model: reportModel(model) }
  if (!validPort(port)) return { ...base, status: 'unavailable', error: { code: 'invalid_port' } }
  try {
    const { value, row, health } = await readStrataStatus(model, port, true)
    if (!row) return { ...base, status: 'not-running' }
    if (!health) return { ...base, status: 'identity-mismatch' }
    const queued = queuedCount(row)
    const profile = resourceProfile(value.hardware)
    const engineVersion = shortText(row.engine_version)
    const engineBackend = shortText(row.engine_backend)
    const engineVendor = shortText(obj(value.hardware).engine_vendor)
    return {
      ...base, status: 'running',
      ...(engineVersion ? { engineVersion } : {}),
      ...(engineBackend ? { engineBackend } : {}),
      ...(engineVendor ? { engineVendor } : {}),
      ...(typeof row.busy === 'boolean' ? { busy: row.busy } : {}),
      ...(queued === undefined ? {} : { queued }),
      ...(profile ? { resourceProfile: profile } : {}),
    }
  } catch {
    return { ...base, status: 'unavailable', error: { code: 'status_unavailable' } }
  }
}

/** Explicit, bounded probe of the already loaded exact Strata model.
 * @param model Exact installed Strata catalog entry selected by the Host.
 * @param port Managed Strata loopback port.
 * @returns A serializable measured result or a typed busy/failure status.
 */
export async function runStrataBenchmark(model: StrataEntry, port: number): Promise<StrataBenchmarkResult> {
  const base = { backend: 'strata' as const, port, model: reportModel(model) }
  if (!validPort(port)) return { ...base, status: 'failed', error: { code: 'invalid_port' } }
  try {
    const preflight = await readStrataStatus(model, port, false)
    if (!preflight.row) return { ...base, status: 'not-running' }
    if (!preflight.health) return { ...base, status: 'identity-mismatch' }
    if (preflight.row.busy === true || (queuedCount(preflight.row) ?? 0) > 0) return { ...base, status: 'busy' }
    const result = obj(await callStrataTool('strata_benchmark', { port, max_tokens: 64 }, 120_000))
    const after = await readStrataStatus(model, port, false)
    if (!after.row) return { ...base, status: 'not-running' }
    if (!after.health) return { ...base, status: 'identity-mismatch' }
    const promptTokens = finite(result.prompt_tokens)
    const outputTokens = finite(result.output_tokens)
    const wallSeconds = finite(result.wall_s)
    const promptTokensPerSecond = finite(result.prompt_tok_s)
    const outputTokensPerSecond = finite(result.output_tok_s)
    const wallTokensPerSecond = finite(result.wall_tok_s)
    const finishReason = shortText(result.finish_reason)
    return {
      ...base, status: 'completed',
      benchmark: {
        maxTokens: 64,
        ...(promptTokens === undefined ? {} : { promptTokens }),
        ...(outputTokens === undefined ? {} : { outputTokens }),
        ...(wallSeconds === undefined ? {} : { wallSeconds }),
        ...(promptTokensPerSecond === undefined ? {} : { promptTokensPerSecond }),
        ...(outputTokensPerSecond === undefined ? {} : { outputTokensPerSecond }),
        ...(wallTokensPerSecond === undefined ? {} : { wallTokensPerSecond }),
        ...(finishReason === undefined ? {} : { finishReason }),
      },
    }
  } catch {
    // Strata reports MCP ToolError for a busy benchmark, so re-read its status
    // to distinguish that expected refusal from an unavailable benchmark.
    try {
      const current = await readStrataStatus(model, port, false)
      if (!current.row) return { ...base, status: 'not-running' }
      if (!current.health) return { ...base, status: 'identity-mismatch' }
      if (current.row.busy === true || (queuedCount(current.row) ?? 0) > 0) return { ...base, status: 'busy' }
    } catch { /* keep the sanitized failure below */ }
    return { ...base, status: 'failed', error: { code: 'benchmark_failed' } }
  }
}
/** Release a dead local supervisor only on positive evidence of process exit. */
export function releaseExitedStrata(pid: number | undefined, release: () => void): boolean {
  if (!positive(pid)) return false
  try {
    process.kill(pid, 0)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
      release()
      return true
    }
  }
  return false
}

/**
 * Start only the exact locally prepared variant. Never claim a foreign server or force-stop a model.
 * @param model - Exact installed model selected for startup.
 * @param port - Loopback port for the managed inference server.
 * @param recoverReplacedOwner - Enable bounded recovery of the previous managed lease in always-on mode.
 * @returns Verified loopback URL, optional process ID, and a graceful stop handle for the managed instance.
 */
export async function startInstalledStrata(
  model: StrataEntry,
  port: number,
  recoverReplacedOwner = false,
): Promise<{ baseUrl: string; pid?: number; releaseIfExited: () => boolean; stop: () => Promise<void> }> {
  await waitForStrataMaintenance(180_000)
  const release = holdStrataLifecycle()
  let handedOff = false
  try {
    // One read-only snapshot for both compatibility and ownership checks.
    // The official start operation still enforces process exclusion.
    const [catalog, current] = await Promise.all([
      callStrataTool('strata_models', {}).catch(() => ({})),
      callStrataTool('strata_status', { hardware:false }),
    ])
    const status = obj(current)
    const fresh = (await discoverProfiles(catalog, status)).find(x => x.id === model.id)
    if (!fresh || fresh.profileHash !== model.profileHash || fresh.contextWindow !== model.contextWindow
      || fresh.strataModelName !== model.strataModelName) {
      throw new Error('Strata compatibility or context changed; select the model again')
    }
    let running = rows(status.running)
    if (!status.loading && obj(status.install).running !== true) {
      const previous = (await Promise.all(running.map(live => previousStrataServer(live, model)))).find(Boolean)
      const recovered = await recoverPreviousOwnedStrata(discoverStrata().installRoot, previous?.port, {
        id: model.id, modelName: model.strataModelName, context: model.contextWindow,
        ...(model.profileHash === undefined ? {} : { profileHash: model.profileHash }),
      })
      running = running.filter(live => !recovered.includes(Number(live.port)))
      await assertNoUntrackedStrata(discoverStrata().installRoot, running.flatMap(live => positive(live.port) ? [live.port] : []))
    }
    if (running.length === 1 && !status.loading && obj(status.install).running !== true) {
      const live = running[0]
      const previous = await previousStrataServer(live, model)
      if (live && previous && await restoreStrataReadiness(live, previous.baseUrl, model)) {
        let degraded = false
        try {
          await verifyStrataExpertResidency(discoverStrata().installRoot, model.strataId, model.profileHash)
        } catch (error) {
          if (!(error instanceof Error) || !error.message.startsWith('Strata lost its resident RAM expert arena')) throw error
          degraded = true
        }
        if (degraded) {
          if ((queuedCount(live) ?? 0) > 0) throw new Error('Strata is queued; wait before recovering expert RAM')
          // The previously verified owner is idle. Stop only this tracked model,
          // then try the unchanged profile once with the recovered memory.
          await callStrataTool('strata_stop', { port: previous.port, force: false }, 120_000)
          running = []
        } else {
          await rememberStrataServer(model, previous.port, previous.pid)
          handedOff = true
          return { ...previous, releaseIfExited: () => releaseExitedStrata(previous.pid, release), stop: async () => {
            await callStrataTool('strata_stop', { port: previous.port, force: false }, 120_000)
            release()
          } }
        }
      }
    }
    // A managed always-on profile can recover its exact previously reserved
    // port when a verified official replacement outlived the old owner.
    // On-demand and unverified servers retain the original refusal.
    if (recoverReplacedOwner && running.length === 1 && !status.loading && obj(status.install).running !== true) {
      const control = discoverStrata()
      if (await recoverReplacedManagedStrata(control.installRoot, control.python, {
        id: model.id, modelName: model.strataModelName, context: model.contextWindow,
        ...(model.profileHash === undefined ? {} : { profileHash: model.profileHash }),
        ...(model.vision === undefined ? {} : { vision: model.vision }),
      }, () => callStrataTool('strata_status', { hardware:false }, 15_000),
      port => callStrataTool('strata_stop', { port, force:false }, 120_000))) {
        const after = obj(await callStrataTool('strata_status', { hardware:false }))
        if (after.loading || obj(after.install).running === true || rows(after.running).length !== 0) {
          throw new Error('Strata changed during recovery; no second model was started')
        }
        const rechecked = (await discoverProfiles(catalog, after)).find(x => x.id === model.id)
        if (!rechecked || rechecked.profileHash !== model.profileHash || rechecked.contextWindow !== model.contextWindow
          || rechecked.strataModelName !== model.strataModelName) {
          throw new Error('Strata profile changed during recovery; no model was started')
        }
        running = []
      }
    }
    if (running.length || status.loading || obj(status.install).running === true) {
      throw new Error('Another Strata process is running or being installed; no process was stopped')
    }
    if (freemem() < 2e9) throw new Error('Insufficient free host memory for Strata')
    const baseUrl = `http://127.0.0.1:${port}/v1`
    let owned = false
    try {
      const result = obj(await callStrataTool('strata_start', { model:model.strataId, port, wait_seconds:180 }, 200_000))
      const server = obj(result.server)
      const loading = obj(result.loading)
      owned = (positive(server.pid) && server.port === port) || (positive(loading.pid) && loading.port === port)
      if (!owned) throw new Error('Strata did not confirm a new managed process')
      const end = Date.now() + 60_000
      while (!(await checkStrataHealth(baseUrl,model))) {
        if (Date.now() >= end) throw new Error('Strata did not report the expected loaded model and context')
        await new Promise(resolve => setTimeout(resolve, 1500))
      }
      await verifyStrataExpertResidency(discoverStrata().installRoot, model.strataId, model.profileHash)
      const pid = positive(server.pid) ? server.pid : positive(loading.pid) ? loading.pid : undefined
      if (pid !== undefined) await rememberStrataServer(model, port, pid)
      handedOff = true
      return { baseUrl, ...(pid === undefined ? {} : { pid }), releaseIfExited: () => releaseExitedStrata(pid, release), stop:async () => {
      // Official MCP owns PID/start-time validation; never use force.
        await callStrataTool('strata_stop', { port,force:false }, 120_000)
        release()
      } }
    } catch (error) {
      if (owned) await callStrataTool('strata_stop', { port,force:false }, 120_000).catch(() => undefined)
      throw error
    }
  } finally { if (!handedOff) release() }
}

/**
 * Download only an explicitly selected official variant, after its live setup plan passes.
 * @param modelId - Explicit official variant identifier with the strata: prefix.
 * @returns Installed catalog entry after compatibility and readiness are confirmed.
 */
export async function installStrataArtifact(modelId: string): Promise<StrataEntry> {
  const id = modelId.startsWith('strata:') ? modelId.slice(7) : ''
  if (!idOk(id)) throw new Error('Invalid Strata variant')
  await ensureStrataControl()
  await waitForStrataMaintenance()
  const release = holdStrataLifecycle()
  try {
    const existing = (await listInstalledStrataModels(true)).find(x => x.id === modelId)
    if (existing) return existing
    const catalog = obj(await callStrataTool('strata_models', {}))
    const match = rows(catalog.families).flatMap(family => rows(family.sizes).filter(row => row.id === id)
      .map(row => ({ family,row }))).find(({ family,row }) => family.available !== false && row.offered !== false)
    if (!match || typeof match.family.family !== 'string' || typeof match.row.model !== 'string'
      || !supported(match.row.on_this_pc) || freemem() < 2e9) throw new Error('Strata did not confirm that this variant fits this PC')
    const args = { family:match.family.family,model:match.row.model }
    const status = obj(await callStrataTool('strata_status',{ hardware:false }))
    if (rows(status.running).length || status.loading) throw new Error('A Strata model is running; installation did not interrupt it')
    const job = obj(status.install)
    if (job.running === true) {
      if (job.family !== args.family || job.model !== args.model) throw new Error('Another Strata model is being installed')
    } else {
      // The library confirmation authorizes this exact variant only, not another model or an arbitrary command.
      const plan = obj(obj(await callStrataTool('strata_install',{ ...args,confirm:false },60_000)).plan)
      if (plan.family !== args.family || plan.model !== args.model || plan.disk_short || !positive(plan.context)) {
        throw new Error('Official Strata setup plan was not safe or did not match the requested variant')
      }
      await callStrataTool('strata_install',{ ...args,context:plan.context,confirm:true },60_000)
    }
    const end = Date.now() + 4 * 60 * 60_000
    while (Date.now() < end) {
      await new Promise(resolve => setTimeout(resolve, 5000))
      const current = obj(obj(await callStrataTool('strata_status',{ hardware:false },60_000)).install)
      if (current.running === true) {
        if (current.family !== args.family || current.model !== args.model) throw new Error('Strata installation identity changed')
        continue
      }
      const installed = (await listInstalledStrataModels(true)).find(x => x.id === modelId)
      if (installed) { invalidateStrataLibrary(); return installed }
      throw new Error('Strata setup did not produce a ready compatible configuration')
    }
    throw new Error('Strata setup is still running; reopen the same variant to resume checking its progress')
  } finally { release() }
}

async function serverIdentity(model: StrataEntry, port: number, pid: number): Promise<string | undefined> {
  const file = join(discoverStrata().installRoot, '.strata-mcp', 'server.json')
  const state = obj(JSON.parse(await readFile(file, 'utf8')))
  if (state.port !== port || state.pid !== pid || state.model !== model.strataId
    || (model.profileHash && state.config !== 'strata-' + model.strataId + '.json')
    || typeof state.ident !== 'string' || !state.ident) return
  return JSON.stringify([model.id, model.contextWindow, port, pid, state.ident, model.profileHash ?? null, model.vision ?? null])
}

function receiptPath(): string {
  return join(discoverStrata().installRoot, '.strata-mcp', 'phoenix-owner.json')
}

async function rememberStrataServer(model: StrataEntry, port: number, pid: number): Promise<void> {
  try {
    const identity = await serverIdentity(model, port, pid)
    if (!identity) return
    await rememberStrataOwnerReceipt(discoverStrata().installRoot, identity).catch(() => undefined)
    const path = receiptPath()
    const tmp = path + '.' + randomUUID()
    try {
      await writeFile(tmp, identity, { flag: 'wx', mode: 0o600 })
      await rename(tmp, path)
    } finally {
      await rm(tmp, { force: true }).catch(() => undefined)
    }
  } catch { /* A missing receipt disables reattachment only. */ }
}

/** Recover an idle, PHOENIX-owned exact Strata model without stopping the server.
 * @param model - Verified selected model and context.
 * @param port - Loopback port of the running managed server.
 * @returns Whether Strata now reports the exact model loaded and ready.
 */
export async function recoverOwnedStrata(model: StrataEntry, port: number): Promise<boolean> {
  try {
    const status = obj(await callStrataTool('strata_status', { port, hardware:false }))
    const running = rows(status.running)
    if (running.length !== 1 || status.loading || obj(status.install).running === true) return false
    const live = running[0]
    if (live?.port !== port || (queuedCount(live) ?? 0) > 0) return false
    const previous = await previousStrataServer(live, model)
    return previous !== undefined && await restoreStrataReadiness(live, previous.baseUrl, model)
  } catch { return false }
}

async function restoreStrataReadiness(live: Row, baseUrl: string, model: StrataEntry): Promise<boolean> {
  try {
    const root = new URL(baseUrl)
    const response = await fetch(new URL('/health', root), { signal:AbortSignal.timeout(3000), redirect:'error' })
    if (!response.ok) return false
    const health = obj(await response.json())
    if (strataHealthMatches(health, model)) return true
    if (live.loaded !== false || health.loaded !== false || queuedCount(live) !== 0 || health.api_key !== false
      || !strataHealthMatches({ ...health, loaded:true }, model)) return false
    // Native load admission refuses active or queued requests atomically. Do not
    // send a synthetic chat turn, and never force-stop on a refused reload.
    const resumed = await fetch(new URL('/v1/load', root), {
      method:'POST', headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify({ model:model.strataModelName }), signal:AbortSignal.timeout(180_000), redirect:'error',
    })
    return resumed.ok && await checkStrataHealth(baseUrl, model)
  } catch { return false }
}

async function previousStrataServer(live: Row | undefined, model: StrataEntry) {
  if (!live || live.other === true || !positive(live.port) || live.port > 65535 || live.busy !== false
    || (model.vision !== undefined && live.images !== model.vision)
    || live.api_key_required !== false || (live.model !== model.strataModelName && live.model !== model.strataId)
    || live.context !== model.contextWindow
    || live.url !== 'http://127.0.0.1:' + String(live.port) || typeof live.started_by !== 'string') return
  const pid = Number(/^this MCP server \(pid (\d+)\)$/u.exec(live.started_by)?.[1])
  if (!positive(pid)) return
  try {
    const identity = await serverIdentity(model, live.port, pid)
    if (!identity || await readFile(receiptPath(), 'utf8') !== identity) return
    return { baseUrl: live.url + '/v1', port: live.port, pid }
  } catch { return }
}
