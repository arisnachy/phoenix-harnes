import type { LocalContextCalibration, LocalModelCatalogEntry } from './types.js'
import { comparableOllamaTag, type OllamaDiscoveredModel } from './catalog.js'
import { isToolCalibration } from './tool-calibration.js'

const GiB = 1024 ** 3
type Sample = LocalContextCalibration['samples'][number]
type Resident = Pick<OllamaDiscoveredModel, 'residentBytes' | 'residentVramBytes' | 'residentContextWindow'>

interface CalibrationIo {
  freeMemory(): number
  totalMemory(): number
  residency(signal: AbortSignal): Promise<Map<string, Resident>>
  load(tag: string, context: number, signal: AbortSignal): Promise<boolean>
  workingProbe?(tag: string, context: number, signal: AbortSignal): Promise<{
    passed: boolean; inputTokens: number; outputTokens: number
  }>
}

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const nonnegative = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const WORKING_REPLY_RESERVE = 2048

function validWorkingProbe(value: unknown, safeContext: number): boolean {
  if (typeof value !== 'object' || value === null) return false
  const p = value as Partial<NonNullable<LocalContextCalibration['workingProbe']>>
  return (p.status === 'passed' || p.status === 'failed' || p.status === 'deferred')
    && nonnegative(p.context) && p.context <= safeContext && nonnegative(p.inputTokens)
    && nonnegative(p.outputTokens) && nonnegative(p.freeRam)
    && typeof p.checkedAt === 'string' && Number.isFinite(Date.parse(p.checkedAt))
    && (p.status !== 'passed' || (p.context >= 4096 && p.inputTokens > 0 && p.outputTokens > 0
      && p.inputTokens + WORKING_REPLY_RESERVE <= p.context && p.freeRam >= 2 * GiB))
}

/** Validate untrusted persisted measurements without admitting an invented maximum.
 * @param value - Decoded durable profile.
 * @returns Whether all profile fields and measured samples are consistent.
 */
export function isContextCalibration(value: unknown): value is LocalContextCalibration {
  if (typeof value !== 'object' || value === null) return false
  const p = value as Partial<LocalContextCalibration>
  return typeof p.key === 'string' && /^[a-f0-9]{64}$/u.test(p.key)
    && (p.allocationMethod === undefined || p.allocationMethod === 'native-progressive-v1')
    && positive(p.nativeContext) && nonnegative(p.maxAllocated) && nonnegative(p.safeContext)
    && p.safeContext <= p.maxAllocated && p.maxAllocated <= p.nativeContext
    && typeof p.checkedAt === 'string' && Number.isFinite(Date.parse(p.checkedAt))
    && ['native', 'memory', 'unverified', 'budget', 'other-resident'].includes(p.stopReason ?? '')
    && Array.isArray(p.samples) && p.samples.length <= 12
    && p.samples.every(s => s !== null && typeof s === 'object' && positive(s.context) && positive(s.bytes)
      && nonnegative(s.vramBytes) && s.vramBytes <= s.bytes && nonnegative(s.freeRam)
      && s.context <= (p.nativeContext ?? 0))
    && (p.tools === undefined || isToolCalibration(p.tools))
    && (p.workingProbe === undefined || validWorkingProbe(p.workingProbe, p.safeContext))
    && (p.maxAllocated === 0 || p.samples.some(s => s.context === p.maxAllocated))
    && (p.safeContext === 0 || p.samples.some(s => s.context === p.safeContext && s.freeRam >= 2 * GiB))
}

/** Identify stale or incomplete profiles without repeatedly benchmarking healthy models.
 * @param profile - Persisted result for this exact model, if present.
 * @param key - Current artifact, runtime and hardware fingerprint.
 * @param native - Live native context ceiling.
 * @param available - Current available host RAM including reclaimable exact CPU residency.
 * @param now - Current clock in milliseconds.
 * @param requireWorkingProbe - Require separate workload evidence in the live runtime.
 * @returns Whether a new calibration is due.
 */
export function needsContextCalibration(
  profile: LocalContextCalibration | undefined, key: string, native: number | undefined, available: number, now: number,
  requireWorkingProbe = false,
): boolean {
  if (!isContextCalibration(profile) || profile.key !== key
    || (native !== undefined && profile.nativeContext !== native)) return true
  const elapsed = now - Date.parse(profile.checkedAt)
  if (requireWorkingProbe && profile.allocationMethod !== 'native-progressive-v1') return true
  if (profile.stopReason === 'other-resident') return elapsed >= 30_000
  if (profile.safeContext === 0 || profile.stopReason === 'unverified' || profile.stopReason === 'budget') {
    // A temporary memory failure is not a permanent model limit. If a
    // previously measured allocation exists, retry sooner when RAM returns.
    if (profile.stopReason === 'memory' && elapsed >= 30_000 && Number.isFinite(available)
      && profile.samples.length > 0) {
      const previous = Math.max(...profile.samples.map(s => s.freeRam + s.bytes - s.vramBytes))
      if (available >= previous + 512 * 1024 ** 2) return true
    }
    return elapsed >= 300_000
  }
  if (requireWorkingProbe && profile.safeContext > 0 && profile.workingProbe?.status !== 'passed') {
    const cooldown = profile.workingProbe === undefined ? 0 : profile.workingProbe.status === 'failed' ? 1_800_000 : 300_000
    if (elapsed >= cooldown) return true
  }
  if (profile.safeContext >= profile.nativeContext) return false
  // Memory-limited allocations are valid, but reconsider when resources improve.
  if (profile.stopReason === 'memory' && elapsed >= 300_000 && Number.isFinite(available)) {
    const previous = Math.max(0, ...profile.samples.map(s => s.freeRam + s.bytes - s.vramBytes))
    return available >= previous + 512 * 1024 ** 2
  }
  return false
}

/** Reuse verified CPU-only points subject to fresh memory admission. Never sum RAM and VRAM.
 * @param model - Fresh live catalog entry.
 * @param profile - Previously verified profile with a matching fingerprint.
 * @param free - Current free host bytes.
 * @returns Model metadata with the additional measured admission, if affordable.
 */
export function admitCalibratedContext(
  model: LocalModelCatalogEntry, profile: LocalContextCalibration, free: number,
): LocalModelCatalogEntry {
  if (model.backend !== 'ollama' || model.nativeContextWindow !== profile.nativeContext || !Number.isFinite(free) || free < 2 * GiB) return model
  // Reclaim only the exact resident CPU allocation; GPU points do not justify CPU expansion.
  const reclaim = model.residentBytes !== undefined && model.residentVramBytes === 0 ? model.residentBytes : 0
  // A previously tight allocation can become affordable after memory is freed.
  // Always re-admit its measured bytes against fresh RAM, not the old free-RAM snapshot.
  const budget = free + reclaim - 2 * GiB
  const measured = Math.max(0, ...profile.samples
    .filter(s => s.context <= profile.maxAllocated && s.vramBytes === 0
      && (reclaim > 0
        ? Math.max(0, s.bytes - reclaim) * 1.15 <= free - 2 * GiB
        : s.bytes * 1.15 <= budget))
    .map(s => s.context))
  if (measured === 0) return model
  return { ...model, contextWindow: measured, preferredContextWindow: measured,
    measuredContextWindow: measured, maxTokens: Math.min(2048, Math.max(256, Math.floor(measured / 8))) }
}

/** Test a representative non-private retrieval workload in actual admitted windows.
 * A pass proves this workload, not universal PHOENIX task competence.
 * @param model - Exact local model.
 * @param profile - Measured allocation receipts.
 * @param signal - Manager lifecycle cancellation.
 * @param io - Local inference and live memory checks.
 * @returns Evidence for the smallest tested passing window.
 */
export async function runFunctionalContextProbe(
  model: LocalModelCatalogEntry, profile: LocalContextCalibration, signal: AbortSignal, io: CalibrationIo,
): Promise<NonNullable<LocalContextCalibration['workingProbe']>> {
  const tag = model.backend === 'ollama' ? comparableOllamaTag(model.ollamaModel) : ''
  const reserve = Math.max(2 * GiB, io.totalMemory() * 0.1)
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(180_000)])
  const report = (status: 'passed' | 'failed' | 'deferred', context = 0, inputTokens = 0, outputTokens = 0) => ({
    status, context, inputTokens, outputTokens, freeRam: Math.max(0, Math.floor(io.freeMemory())),
    checkedAt: new Date().toISOString(),
  })
  const call = io.workingProbe
  if (tag === '' || call === undefined || profile.safeContext < 4096) return report('deferred')
  const candidates = [...new Set([4096, 8192, 12288, 16384, profile.safeContext])]
    .filter(context => context <= profile.safeContext).sort((a, b) => a - b)
  let last = report('deferred')
  for (const context of candidates) {
    try {
      deadline.throwIfAborted()
      const residents = await io.residency(deadline)
      if ([...residents.keys()].some(name => name !== tag)) return report('deferred')
      const resident = residents.get(tag)
      const free = io.freeMemory()
      if (!Number.isFinite(free) || free < reserve + 256 * 1024 ** 2) return report('deferred')
      const alreadyAdmitted = (resident?.residentContextWindow ?? 0) >= context && (resident?.residentBytes ?? 0) > 0
      const receipt = profile.samples.filter(sample => sample.context >= context && sample.context <= profile.safeContext
        && sample.vramBytes === 0 && sample.freeRam >= reserve).sort((a, b) => a.bytes - b.bytes)[0]
      const reclaim = resident?.residentVramBytes === 0 ? resident.residentBytes ?? 0 : 0
      if (!alreadyAdmitted && (receipt === undefined || Math.max(0, receipt.bytes - reclaim) * 1.15 > free - reserve)) {
        return report('deferred')
      }
      const result = await call(model.backend === 'ollama' ? model.ollamaModel : tag, context, deadline)
      const after = await io.residency(deadline)
      if ([...after.keys()].some(name => name !== tag)) return report('deferred')
      const actual = after.get(tag)?.residentContextWindow
      if (io.freeMemory() < reserve) return report('deferred')
      if (actual !== context || !positive(result.inputTokens) || !positive(result.outputTokens)) {
        last = report('failed', context)
        continue
      }
      last = report('failed', context, result.inputTokens, result.outputTokens)
      if (result.passed && result.inputTokens + WORKING_REPLY_RESERVE <= context) {
        return report('passed', context, result.inputTokens, result.outputTokens)
      }
    } catch {
      return report('deferred')
    }
  }
  return last
}

/** Find the highest aligned context within the current allocation budget.
 * @param native - Native context ceiling.
 * @param current - Verified resident context, or zero before a cold allocation.
 * @param available - Bytes available for incremental context after reserves.
 * @param perToken - Conservative bytes per token for the current placement.
 * @returns Highest affordable 4096-token step, or the exact native ceiling.
 */
export function highestAffordableContext(native: number, current: number, available: number, perToken: number): number {
  if (!positive(native) || !nonnegative(current) || current > native
    || !Number.isFinite(available) || available < 0 || !Number.isFinite(perToken) || perToken <= 0) return current
  const upper = Math.min(native, current + Math.floor(available / perToken))
  return upper === native ? native : Math.max(current, Math.floor(upper / 4096) * 4096)
}

/** Probe bounded local allocations once, retaining the last safe observation.
 * Only synthetic local probes; no user prompts, downloads, external requests, or preference changes.
 * @param model - Exact installed model with native metadata.
 * @param key - Artifact, runtime and hardware fingerprint.
 * @param signal - Manager lifecycle cancellation.
 * @param io - Local-only memory, residency and load operations.
 * @returns Measured allocation profile, or undefined if the engine is occupied or unsupported.
 */
export async function runContextCalibration(
  model: LocalModelCatalogEntry, key: string, signal: AbortSignal, io: CalibrationIo,
): Promise<LocalContextCalibration | undefined> {
  if (model.backend !== 'ollama' || !positive(model.nativeContextWindow) || !positive(model.sizeBytes)
    || (model.capabilities !== undefined && !model.capabilities.includes('completion'))) return undefined
  const native = model.nativeContextWindow
  const tag = comparableOllamaTag(model.ollamaModel)
  const reserve = Math.max(2 * GiB, io.totalMemory() * 0.1)
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(600_000)])
  const samples: Sample[] = []
  let maxAllocated = 0
  let safeContext = 0
  let stopReason: LocalContextCalibration['stopReason'] = 'budget'
  // Start with a real, bounded allocation; subsequent steps use the measured
  // memory slope, not the estimated model context or a fixed 32K ceiling.
  let rejected = native + 1
  let target = Math.min(native, 4096)
  try {
    for (let step = 0; step < 12; step++) {
      deadline.throwIfAborted()
      const residents = await io.residency(deadline)
      if ([...residents.keys()].some(name => name !== tag)) { stopReason = 'other-resident'; break }
      const resident = residents.get(tag)
      const existing = resident?.residentContextWindow ?? 0
      const residentBytes = resident?.residentBytes ?? 0
      const vram = resident?.residentVramBytes
      const free = io.freeMemory()
      if (!Number.isFinite(free) || free < reserve || (residentBytes > 0 && !nonnegative(vram))) {
        stopReason = 'memory'; break
      }
      // Cold startup uses a conservative physical guard only. A successful
      // load supplies the baseline; it never defines the model's final limit.
      const metadata = positive(model.kvBytesPerToken) ? model.kvBytesPerToken : 512 * 1024
      if (residentBytes === 0) {
        const cold = Math.ceil(model.sizeBytes * 1.15) + GiB + target * metadata * 1.5
        if (cold > free - reserve) { stopReason = 'memory'; break }
      }
      const cpu = samples.filter(sample => sample.vramBytes === 0).sort((a, b) => a.context - b.context)
      const first = cpu[0], last = cpu.at(-1)
      const observed = first !== undefined && last !== undefined && last.context > first.context && last.bytes > first.bytes
        ? (last.bytes - first.bytes) / (last.context - first.context) : undefined
      // Allow one small step to establish a slope. Once measured, metadata
      // must not override that empirical slope indefinitely.
      const perToken = observed === undefined ? metadata * 1.5 : Math.max(4096, observed * 1.5)
      if (existing > 0 && target > existing && vram !== 0) {
        // Mixed/GPU residency must stay inside the independently admitted
        // device-aware window. Host free RAM is not free VRAM.
        target = Math.min(target, model.contextWindow)
        if (target <= existing) { stopReason = 'memory'; break }
      }
      if (existing > 0 && target > existing && vram === 0) {
        const headroom = Math.max(0, free - reserve - 256 * 1024 ** 2)
        const affordable = highestAffordableContext(native, existing, headroom, perToken)
        target = Math.min(target, affordable)
        if (target <= existing && samples.some(sample => sample.context === existing)) {
          stopReason = 'memory'; break
        }
      }
      if (target < 1 || samples.some(sample => sample.context === target) || target >= rejected) {
        stopReason = 'memory'; break
      }
      if (!await io.load(model.ollamaModel, target, deadline)) {
        rejected = Math.min(rejected, target)
        const lower = safeContext
        const middle = Math.floor((lower + rejected) / 2 / 4096) * 4096
        if (middle <= lower || middle >= rejected) { stopReason = 'unverified'; break }
        target = middle
        continue
      }
      const afterResidents = await io.residency(deadline)
      if ([...afterResidents.keys()].some(name => name !== tag)) { stopReason = 'other-resident'; break }
      const actual = afterResidents.get(tag)
      const context = actual?.residentContextWindow
      const bytes = actual?.residentBytes
      const gpuBytes = actual?.residentVramBytes
      if (!positive(context) || context !== target || context > native || !positive(bytes)
        || !nonnegative(gpuBytes) || gpuBytes > bytes) { stopReason = 'unverified'; break }
      const after = Math.max(0, Math.floor(io.freeMemory()))
      samples.push({ context, bytes, vramBytes: gpuBytes, freeRam: after })
      maxAllocated = Math.max(maxAllocated, context)
      if (after < reserve) { stopReason = 'memory'; break }
      safeContext = Math.max(safeContext, context)
      if (context === native) { stopReason = 'native'; break }
      // Walk the same real allocation sequence as the manual experiment.
      // If the next doubling cannot fit, test the affordable intermediate.
      const next = Math.min(native, context * 2)
      target = rejected <= native ? Math.min(next, Math.floor((context + rejected) / 2 / 4096) * 4096) : next
      if (target <= context) { stopReason = 'unverified'; break }
    }
  } catch {
    if (signal.aborted) return undefined
    stopReason = io.freeMemory() < reserve ? 'memory' : deadline.aborted ? 'budget' : 'unverified'
  }
  // Persist the result; the scheduler decides when evidence justifies another attempt.
  const profile: LocalContextCalibration = { allocationMethod: 'native-progressive-v1', key,
    nativeContext: native, maxAllocated, safeContext, samples,
    stopReason, checkedAt: new Date().toISOString() }
  if (io.workingProbe === undefined || signal.aborted) return profile
  const workingProbe = await runFunctionalContextProbe(model, profile, signal, io)
  return signal.aborted ? undefined : { ...profile, workingProbe, checkedAt: new Date().toISOString() }
}
