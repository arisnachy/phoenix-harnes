import type { LocalModelCatalogEntry } from './types.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { availableParallelism, freemem } from 'node:os'
import { comparableOllamaTag } from './catalog.js'

const GiB = 1024 ** 3
const MiB = 1024 ** 2
const GPU_REFRESH_MS = 30_000
const GPU_QUARANTINE_MS = 10 * 60_000
const runGpuQuery = promisify(execFile)
let gpuEvidence: readonly number[] = []
let gpuCheckedAt = Number.NEGATIVE_INFINITY
let gpuQuarantinedUntil = 0
let gpuRefresh: Promise<void> | undefined

/**
 * Interpret NVIDIA device evidence conservatively. Unknown/legacy or mixed
 * unsupported devices must never authorize Windows automatic placement.
 * @param output - CSV: compute capability, driver version, total and free MiB.
 * @returns Dedicated free-memory measurements for supported devices only.
 */
export function parseWindowsOllamaGpuEvidence(output: string): number[] {
  const rows = output.trim().split(/\r?\n/u)
  if (rows.length > 32) return []
  const free: number[] = []
  for (const row of rows) {
    const fields = row.split(',').map(value => value.trim())
    const [capability, driver, total, available] = fields
    if (fields.length !== 4 || capability === undefined || driver === undefined
      || total === undefined || available === undefined
      || !/^\d+\.\d+$/u.test(capability) || !/^\d+(?:\.\d+)+$/u.test(driver)
      || !/^\d+$/u.test(total) || !/^\d+$/u.test(available)) return []
    const capacity = Number(total)
    const remaining = Number(available)
    if (Number(capability) < 5 || Number(driver.split('.')[0]) < 531
      || !Number.isSafeInteger(capacity) || !Number.isSafeInteger(remaining)
      || capacity < 4096 || remaining > capacity) return []
    free.push(remaining * MiB)
  }
  return free
}

/**
 * The Windows desktop is protected unless dedicated CUDA hardware is
 * independently confirmed and has room for an OS reserve. Other platforms
 * retain their existing backend defaults.
 * @param platform - Host platform.
 * @param evidence - Verified free device bytes.
 * @param quarantined - Whether a recent accelerated request failed.
 * @returns CPU-only override or Ollama's automatic placement.
 */
export function selectOllamaHardwareOptions(platform: string, evidence: readonly number[],
  quarantined: boolean): { num_gpu?: 0 } {
  if (platform !== 'win32') return {}
  return !quarantined && evidence.some(bytes => Number.isFinite(bytes) && bytes >= 2 * GiB)
    ? {} : { num_gpu: 0 }
}

/** Refresh Windows hardware evidence at most once per interval, sharing an in-flight probe. */
export async function refreshOllamaHardware(): Promise<void> {
  if (process.platform !== 'win32' || Date.now() - gpuCheckedAt < GPU_REFRESH_MS) return
  if (gpuRefresh !== undefined) return gpuRefresh
  gpuRefresh = (async () => {
    const args = ['--query-gpu=compute_cap,driver_version,memory.total,memory.free', '--format=csv,noheader,nounits']
    try {
      const result = await runGpuQuery('nvidia-smi.exe', args, { windowsHide: true, timeout: 700, maxBuffer: 32768 })
      gpuEvidence = parseWindowsOllamaGpuEvidence(result.stdout)
    } catch {
      try {
        const executable = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'nvidia-smi.exe')
        const result = await runGpuQuery(executable, args, { windowsHide: true, timeout: 700, maxBuffer: 32768 })
        gpuEvidence = parseWindowsOllamaGpuEvidence(result.stdout)
      } catch {
        gpuEvidence = []
      }
    } finally {
      gpuCheckedAt = Date.now()
    }
  })()
  try { await gpuRefresh } finally { gpuRefresh = undefined }
}

/** Return the same device policy for every native Ollama request. */
export function ollamaHardwareOptions(): { num_gpu?: 0 } {
  if (process.env['PHOENIX_OLLAMA_CPU_ONLY'] === '1') return { num_gpu: 0 }
  return selectOllamaHardwareOptions(process.platform, gpuEvidence, Date.now() < gpuQuarantinedUntil)
}

/** GPU context admission must follow the same verified placement policy. */
export function verifiedWindowsOllamaGpuFreeBytes(): number[] {
  return ollamaHardwareOptions().num_gpu === 0 ? [] : [...gpuEvidence]
}

/**
 * Quarantine automatic GPU placement after an upstream server failure.
 * Do not replay a tool-bearing request or restart a shared Ollama daemon.
 * @param status - Upstream HTTP status.
 * @param options - Device options actually sent for this request.
 */
export function noteOllamaServerFailure(status: number, options: { num_gpu?: unknown }): void {
  if (process.platform === 'win32' && status >= 500 && options.num_gpu !== 0) {
    gpuQuarantinedUntil = Date.now() + GPU_QUARANTINE_MS
  }
}

/**
 * Rebind a positively observed unsafe GPU runner before inference. A
 * verified CPU resident or an absent runner needs no extra model load.
 * @param payload - Exact native chat request whose runner options are needed.
 * @param readVram - Fresh exact-model residency, or undefined if absent.
 * @param send - Bounded native chat transport for load and unload.
 * @param signal - Request cancellation.
 * @returns True after a verified CPU rebind, false if none was needed.
 */
export async function rebindUnsafeOllamaResidency(
  payload: Record<string, unknown>, readVram: () => Promise<number | undefined>,
  send: (body: Record<string, unknown>) => Promise<Response>, signal: AbortSignal,
): Promise<boolean> {
  signal.throwIfAborted()
  const options = payload['options'] as Record<string, unknown> | undefined
  const tag = payload['model']
  if (options?.['num_gpu'] !== 0 || typeof tag !== 'string') return false
  const current = await readVram()
  signal.throwIfAborted()
  if (current === undefined || current === 0) return false
  const unload = await send({ model: tag, messages: [], stream: false, keep_alive: 0 })
  if (!unload.ok) {
    await unload.body?.cancel()
    throw new Error('Ollama could not release an incompatible GPU runner.')
  }
  await unload.text()
  signal.throwIfAborted()
  const load = await send({ model: tag, messages: [], stream: false,
    options, keep_alive: payload['keep_alive'] })
  if (!load.ok) {
    await load.body?.cancel()
    throw new Error('Ollama could not load the required CPU runner.')
  }
  await load.text()
  signal.throwIfAborted()
  if (await readVram() !== 0) throw new Error('Ollama did not confirm CPU-only residency.')
  return true
}

/**
 * Repair a runner reset before any downstream output is emitted. Only the
 * failed model is unloaded, never the shared daemon or another model.
 * @param response - Initial upstream HTTP response.
 * @param payload - Original full native chat request.
 * @param send - Transport bound to the admitted request and its cancellation.
 * @param signal - Overall request cancellation/deadline.
 * @param enabled - Whether Windows runner recovery is enabled.
 * @returns The initial response or the result of exactly one CPU retry.
 */
export async function recoverOllamaRunnerReset(
  response: Response, payload: Record<string, unknown>,
  send: (body: Record<string, unknown>) => Promise<Response>,
  signal: AbortSignal, enabled: boolean,
): Promise<{ response: Response; recovered: boolean }> {
  if (!enabled || response.status !== 500 || signal.aborted || typeof payload['model'] !== 'string') {
    return { response, recovered: false }
  }
  const detail = await response.clone().text()
  if (!/error reading llama-server response/i.test(detail) || !/wsarecv|connection reset|forcibly closed/i.test(detail)) {
    return { response, recovered: false }
  }
  signal.throwIfAborted()
  // Do not restore automatic GPU placement during a failed CPU recovery.
  gpuQuarantinedUntil = Date.now() + GPU_QUARANTINE_MS
  const unload = await send({ model: payload['model'], messages: [], stream: false, keep_alive: 0 })
  if (!unload.ok) {
    await unload.body?.cancel()
    return { response, recovered: false }
  }
  await unload.text()
  signal.throwIfAborted()
  await response.body?.cancel()
  const options = payload['options'] as Record<string, unknown> | undefined
  const retry = await send({ ...payload, options: { ...options, num_gpu: 0 } })
  return { response: retry, recovered: true }
}

/** Plan request resources without pretending that RAM, VRAM and SSD are interchangeable.
 * Ollama owns device placement; never force num_gpu based on resident VRAM.
 * @param model - Selected model and measured residency, when available.
 * @param requiredTokens - Complete request budget, including output and framing.
 * @param freeRamBytes - Fresh OS memory measurement.
 * @param totalRamBytes - Physical host memory.
 * @returns A bounded context and residency policy for the selected backend.
 */
export function planLocalOllamaResources(
  model: LocalModelCatalogEntry,
  requiredTokens: number,
  freeRamBytes: number,
  totalRamBytes: number,
): { contextTokens: number; keepAlive: string } {
  const ceiling = model.contextWindow
  const minimum = Math.min(ceiling, Math.max(Math.min(4096, ceiling), Math.ceil(requiredTokens / 4096) * 4096))
  const free = Number.isFinite(freeRamBytes) ? Math.max(0, freeRamBytes) : 0
  const total = Number.isFinite(totalRamBytes) ? Math.max(0, totalRamBytes) : 0
  const pressure = free < Math.max(2 * GiB, total * 0.08)
  const moderate = free < Math.max(4 * GiB, total * 0.15)
  const resident = model.residentContextWindow
  // Reusing a measured allocation avoids reloading the already resident model.
  const reuse = Number.isSafeInteger(resident) && resident !== undefined
    && resident >= minimum && resident <= ceiling
    && (model.residentBytes ?? 0) > 0
  // Prefer verified residency over optional expansion. When an existing
  // allocation is too small, grow only for this request; calibration owns
  // the preferred capacity. Cold starts retain the existing preference policy.
  const mapped = model.backend === 'ollama' && mappedOllamaRunnerOptions(model.ollamaModel).use_mmap === true
  const hasResident = Number.isSafeInteger(resident) && resident !== undefined
    && resident > 0 && (model.residentBytes ?? 0) > 0
  // Keep a fitting resident allocation under ordinary and moderate pressure.
  // Resizing destroys its KV prefix. Only critical physical pressure justifies
  // reclaiming an oversized CPU runner, and the full request must still fit.
  const interactiveMinimum = Math.max(minimum, Math.min(ceiling, 12_288))
  const recoverOversizedCpu = reuse && model.residentVramBytes === 0
    && Number.isFinite(freeRamBytes) && free >= GiB && pressure
    && resident >= 65_536 && interactiveMinimum <= resident / 4
  const constrainedCold = !hasResident && total > 0 && total <= 16 * GiB && free < 8 * GiB
  return {
    contextTokens: recoverOversizedCpu ? interactiveMinimum : reuse ? resident
      : !hasResident && !mapped && !pressure && model.preferredContextWindow !== undefined
        ? Math.max(minimum, Math.min(ceiling, model.preferredContextWindow,
          constrainedCold ? interactiveMinimum : ceiling))
        : minimum,
    keepAlive: pressure ? '2m' : moderate ? '10m' : '30m',
  }
}

/** Extend an Ollama admission using measured dedicated GPU memory, not a sum
 * of unrelated memory pools. Ollama still owns device placement and allocation.
 * @param cpuContext - Existing RAM/residency-based admission.
 * @param nativeContext - Model-reported architecture maximum.
 * @param weights - Exact installed model artifact bytes.
 * @param freeRam - OS free host memory.
 * @param freeGpuBytes - Independent NVIDIA device free-memory measurements.
 * @param resident - Exact model's Ollama residency observation.
 * @param kvBytesPerToken - Model-specific conservative KV estimate.
 * @returns Bounded context candidate, not a claim of actual allocation.
 */
export function admitOllamaGpuContext(
  cpuContext: number, nativeContext: number | undefined, weights: number, freeRam: number,
  freeGpuBytes: readonly number[], resident: Pick<LocalModelCatalogEntry, 'residentBytes' | 'residentVramBytes' | 'residentContextWindow'> | undefined,
  kvBytesPerToken?: number,
): number {
  if (nativeContext === undefined || !Number.isSafeInteger(nativeContext) || nativeContext <= 0
    || !Number.isFinite(freeRam) || freeRam < 2 * GiB
    || !Number.isFinite(weights) || weights <= 0
    || freeGpuBytes.length === 0 || freeGpuBytes.some(bytes => !Number.isFinite(bytes) || bytes < 0)) return cpuContext
  const perToken = kvBytesPerToken !== undefined && Number.isFinite(kvBytesPerToken) && kvBytesPerToken > 0
    ? Math.max(32_768, kvBytesPerToken) : 512 * 1024
  // Use only a single device's free VRAM; never add VRAM to free RAM.
  const gpu = Math.max(...freeGpuBytes)
  const reserve = Math.max(GiB, Math.ceil(gpu * 0.15))
  const cold = Math.floor(Math.max(0, gpu - reserve - Math.ceil(weights * 1.15) - GiB) / perToken / 4096) * 4096
  const loaded = resident?.residentContextWindow
  // Only a single measured NVIDIA device plus wholly GPU-resident weights can
  // justify incremental growth without charging the weights twice.
  const increment = freeGpuBytes.length === 1 && loaded !== undefined && Number.isSafeInteger(loaded) && loaded > 0
    && (resident?.residentBytes ?? 0) > 0 && resident?.residentVramBytes === resident?.residentBytes
    ? loaded + Math.floor(Math.max(0, gpu - reserve) / perToken / 4096) * 4096 : 0
  return Math.max(cpuContext, Math.min(nativeContext, Math.max(cold, increment)))
}

/** Admit an Ollama context using the measured allocation and available RAM.
 * Already resident weights are accounted for by the OS free-memory reading.
 * With known KV geometry, only additional context consumes that headroom.
 * @param coldContext - Context affordable on a cold load.
 * @param nativeContext - Known model architecture limit, if available.
 * @param resident - Existing measured allocation from the same exact tag.
 * @param freeRamBytes - Fresh OS memory measurement.
 * @param totalRamBytes - Physical host memory.
 * @param kvBytesPerToken - Estimated model KV bytes per token, when known.
 * @returns Effective context cap for the current model.
 */
export function retainResidentContext(
  coldContext: number,
  nativeContext: number | undefined,
  resident: Pick<LocalModelCatalogEntry, 'residentBytes' | 'residentContextWindow'> | undefined,
  freeRamBytes: number,
  totalRamBytes: number,
  kvBytesPerToken?: number,
): number {
  if (!resident || nativeContext === undefined || !Number.isSafeInteger(nativeContext)
    || nativeContext <= 0 || !Number.isFinite(freeRamBytes) || !Number.isFinite(totalRamBytes)) return coldContext
  const window = resident.residentContextWindow
  if (window === undefined || !Number.isSafeInteger(window) || window <= 0
    || (resident.residentBytes ?? 0) <= 0) return coldContext
  const perToken = kvBytesPerToken !== undefined && Number.isFinite(kvBytesPerToken) && kvBytesPerToken > 0
    ? Math.max(32_768, kvBytesPerToken)
    : undefined
  const reserve = Math.max(2 * GiB, totalRamBytes * 0.08, freeRamBytes * 0.25)
  const headroom = Math.max(0, freeRamBytes - reserve)
  const growth = perToken === undefined ? 0 : Math.floor(headroom / perToken / 4096) * 4096
  return Math.max(coldContext, Math.min(nativeContext, window + growth))
}

/** Extend a measured CPU-only allocation by incremental KV cost instead of
 * charging its already resident weights a second time. Unknown geometry is
 * never interpreted as free capacity; the same live RAM reserve still applies.
 * @param model - Exact selected Ollama catalog and resident observation.
 * @param free - Fresh available RAM in bytes.
 * @param total - Total physical host RAM in bytes.
 * @returns Additional admitted window, or zero when evidence is insufficient.
 */
export function admitMeasuredCpuGrowth(model: LocalModelCatalogEntry, free: number, total: number): number {
  if (model.backend !== 'ollama' || model.residentVramBytes !== 0
    || !Number.isFinite(free) || !Number.isFinite(total) || total <= 0
    || !Number.isSafeInteger(model.residentContextWindow) || !Number.isSafeInteger(model.nativeContextWindow)
    || !Number.isFinite(model.residentBytes) || (model.residentBytes ?? 0) <= 0
    || !Number.isFinite(model.kvBytesPerToken) || (model.kvBytesPerToken ?? 0) <= 0) return 0
  const resident = model.residentContextWindow ?? 0
  const native = model.nativeContextWindow ?? 0
  if (resident < 4096 || resident > native) return 0
  const reserve = Math.max(2 * GiB, total * 0.08, free * 0.25)
  if (free < reserve) return 0
  const perToken = Math.max(32768, model.kvBytesPerToken ?? 0)
  const growth = Math.floor(Math.max(0, free - reserve - 256 * 1024 ** 2) / perToken / 4096) * 4096
  return Math.min(native, resident + growth)
}

/** Physical RAM required to load the selected artifact at its initial context.
 * @param model - Exact installed model and any verified CPU allocation.
 * @param free - Available physical host memory in bytes.
 * @param total - Total physical host memory in bytes.
 * @returns The startup allocation and headroom in bytes.
 */
export function ollamaBootstrapRequiredBytes(model: LocalModelCatalogEntry, free: number, total: number): number {
  const verified = model.verifiedBootstrapBytes
  if (verified !== undefined && Number.isFinite(verified) && verified >= model.sizeBytes) {
    return Math.ceil(Math.max(2 * GiB, total * 0.08, free * 0.25) + verified + 128 * 1024 ** 2)
  }
  return Math.ceil(Math.max(2 * GiB, total * 0.08, free * 0.25) + model.sizeBytes * 1.15 + 1_000_000_000)
}

/** Allow one small cold-start probe only if estimated weights, startup margin
 * and the existing host reserve all fit. A probe is not a large-context grant.
 * @param model - Exact installed model metadata.
 * @param free - Available host RAM in bytes.
 * @param total - Total physical host RAM in bytes.
 * @returns Whether a 4096-token bootstrap may be attempted.
 */
export function canBootstrapOllamaContext(model: LocalModelCatalogEntry, free: number, total: number): boolean {
  if (model.backend !== 'ollama' || (model.nativeContextWindow ?? 0) < 4096
    || model.residentContextWindow !== undefined || model.residentBytes !== undefined
    || !Number.isFinite(model.sizeBytes) || model.sizeBytes <= 0
    || !Number.isFinite(free) || !Number.isFinite(total) || total <= 0 || free > total) return false
  return free >= ollamaBootstrapRequiredBytes(model, free, total)
}

/** A bounded disk-mapped probe is not permission to count swap as physical RAM.
 * @param model - Exact cold model selected by the user.
 * @param free - Measured available physical memory.
 * @param total - Measured total physical memory.
 * @param commitHeadroom - Independently measured OS commit limit minus usage.
 * @returns Whether a small, guarded mapped-weight inference may be attempted.
 */
export function canTryMappedOllamaBootstrap(model: LocalModelCatalogEntry, free: number, total: number, commitHeadroom: number): boolean {
  if (model.backend !== 'ollama' || (model.nativeContextWindow ?? 0) < 4096
    || model.residentContextWindow !== undefined || model.residentBytes !== undefined
    || !Number.isFinite(model.sizeBytes) || model.sizeBytes <= 0
    || !Number.isFinite(free) || !Number.isFinite(total) || total <= 0 || free > total
    || !Number.isFinite(commitHeadroom)) return false
  const reserve = Math.max(2 * GiB, total * 0.08)
  // Preserve working-buffer RAM and independently reserve conservative commit.
  return free >= reserve + GiB && commitHeadroom >= Math.ceil(model.sizeBytes * 1.15) + 2 * GiB
}

// Keep the smallest recovery batch across subsequent native calls. This
// reduces scratch-buffer allocation, not the weight or context capacity.
const mappedRunnerTags = new Set<string>()
const MAPPED_RECOVERY_BATCH = 16

/** Retain the exact runner options only after a successful mapped-weight probe.
 * @param tag - The exact Ollama model tag that passed the probe.
 */
export function retainMappedOllamaRunner(tag: string): void {
  if (mappedRunnerTags.size >= 128 && !mappedRunnerTags.has(tag)) return
  mappedRunnerTags.add(tag)
}

// Generic placement-aware candidate: the CPU result is measured on one
// hybrid model, not a universal optimum. Never infer GPU support from a tag.
const cpuRunnerTags = new Map<string, { num_batch: number; num_thread: number }>()

/** Conservative CPU profile for a new observed runner. It is not a benchmark
 * winner: retain it for the runner lifetime to avoid repeated reloads.
 * @param parallelism - Available logical processors.
 * @param free - Available physical memory in bytes.
 * @returns Native CPU batch and thread options.
 */
export function selectOllamaCpuProfile(parallelism: number, free: number): { num_batch: number; num_thread: number } {
  // Logical CPU count is affinity-aware; do not impose a workstation-sized
  // ceiling on servers or leave a single-thread machine with no capacity.
  const threads = Number.isSafeInteger(parallelism) && parallelism > 0
    ? Math.max(1, Math.floor(parallelism / 2)) : 1
  // Scratch memory is bounded separately from model weights and context.
  // This is an initial candidate, not a measured optimum.
  const batch = !Number.isFinite(free) || free < 4 * GiB ? 32
    : free < 8 * GiB ? 64 : free < 12 * GiB ? 128
      : free < 32 * GiB ? 256 : free < 64 * GiB ? 512 : 1024
  return { num_batch: batch, num_thread: threads }
}

/** Update the candidate policy from fresh, exact Ollama residency evidence.
 * @param tag - Exact model tag.
 * @param resident - Validated allocation from /api/ps, if available.
 */
export function observeOllamaRunnerPlacement(tag: string, resident: Pick<LocalModelCatalogEntry, 'residentBytes' | 'residentVramBytes'> | undefined): void {
  const key = comparableOllamaTag(tag)
  if (resident?.residentVramBytes !== 0 || !Number.isSafeInteger(resident.residentBytes)
    || (resident.residentBytes ?? 0) <= 0) {
    cpuRunnerTags.delete(key)
    return
  }
  if (cpuRunnerTags.has(key)) return
  if (cpuRunnerTags.size >= 128) {
    const oldest = cpuRunnerTags.keys().next().value
    if (oldest !== undefined) cpuRunnerTags.delete(oldest)
  }
  cpuRunnerTags.set(key, selectOllamaCpuProfile(availableParallelism(), freemem()))
}

/** Return consistent native options across chat, warming and calibration.
 * @param tag - Exact Ollama tag, independent of model family or name.
 * @param probing - True only during guarded mapped recovery.
 * @returns Low-memory recovery, observed CPU candidate, or native defaults.
 */
export function mappedOllamaRunnerOptions(tag: string, probing = false): { use_mmap?: true; num_batch?: number; num_thread?: number } {
  if (probing || mappedRunnerTags.has(tag)) return { use_mmap: true, num_batch: MAPPED_RECOVERY_BATCH }
  const profile = cpuRunnerTags.get(comparableOllamaTag(tag))
  // Native defaults preserve Ollama's architecture-aware batch/thread selection.
  // Only an explicitly selected fallback or a verified mapped recovery may override it.
  return process.env['PHOENIX_LOCAL_ADAPTIVE_BATCH'] === '1' && profile !== undefined
    ? { ...profile } : {}
}

/** Decide when another cold attempt has materially different memory evidence.
 * @param failedFreeBytes - Physical RAM available before the unsuccessful load.
 * @param freeBytes - Current OS available RAM.
 * @param failedAtMs - Timestamp of the failed attempt.
 * @param nowMs - Current timestamp.
 * @returns Whether the next bounded probe may run.
 */
export function canRetryColdMemory(failedFreeBytes: number, freeBytes: number, failedAtMs: number, nowMs: number): boolean {
  if (![failedFreeBytes, freeBytes, failedAtMs, nowMs].every(Number.isFinite)) return false
  // The previous probe is not proof of permanent incompatibility. Allow an
  // immediate retry after materially improved headroom, or a periodic retry.
  const elapsed = nowMs - failedAtMs
  return freeBytes >= failedFreeBytes + GiB
    || (elapsed >= 15_000 && freeBytes >= failedFreeBytes + GiB / 2)
    || elapsed >= 120_000
}
