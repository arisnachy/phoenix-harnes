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
    passed: boolean
    inputTokens: number
    outputTokens: number
  }>
}

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const nonnegative = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const WORKING_REPLY_RESERVE = 2048

function isCalibrationAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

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
    && positive(p.nativeContext) && nonnegative(p.maxAllocated) && nonnegative(p.safeContext)
    && p.safeContext <= p.maxAllocated && p.maxAllocated <= p.nativeContext
    && typeof p.checkedAt === 'string' && Number.isFinite(Date.parse(p.checkedAt))
    && ['native', 'memory', 'unverified', 'budget', 'other-resident'].includes(p.stopReason ?? '')
    && Array.isArray(p.samples) && p.samples.length <= 12
    && p.samples.every((sample: unknown) => {
      if (typeof sample !== 'object' || sample === null) return false
      const s = sample as Partial<Sample>
      return positive(s.context) && positive(s.bytes)
        && nonnegative(s.vramBytes) && s.vramBytes <= s.bytes && nonnegative(s.freeRam)
        && s.context <= (p.nativeContext ?? 0)
    })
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
    .filter(s => s.context <= profile.maxAllocated && s.vramBytes === 0 && s.bytes <= budget)
    .map(s => s.context))
  if (measured === 0) return model
  // A request-sized growth can already have been confirmed since calibration.
  const resident = Math.min(model.contextWindow, model.residentContextWindow ?? 0)
  const contextWindow = Math.max(measured, resident)
  return { ...model, contextWindow, maxTokens: Math.max(1, Math.min(2048, Math.floor(contextWindow / 8))) }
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
  const call = io.workingProbe?.bind(io)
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

/** Restore an exact-model measured allocation after smaller diagnostic probes.
 * Re-admit only recorded safe CPU points using fresh incremental memory; never
 * evict another resident model or treat an SSD as physical RAM. A failed
 * restoration does not invalidate the historical calibration.
 * @param model - Exact installed model.
 * @param profile - Completed allocation calibration.
 * @param signal - Manager lifecycle cancellation.
 * @param io - Local memory, residency and guarded allocation operations.
 * @returns Whether a larger measured allocation was confirmed.
 */
export async function restoreCalibratedResidency(
  model: LocalModelCatalogEntry, profile: LocalContextCalibration, signal: AbortSignal, io: CalibrationIo,
): Promise<boolean> {
  if (model.backend !== 'ollama' || model.nativeContextWindow !== profile.nativeContext || signal.aborted) return false
  const tag = comparableOllamaTag(model.ollamaModel)
  const reserve = Math.max(2 * GiB, io.totalMemory() * 0.1)
  const pressure = new AbortController()
  const deadline = AbortSignal.any([signal, pressure.signal, AbortSignal.timeout(60_000)])
  try {
    const residents = await io.residency(deadline)
    if ([...residents.keys()].some(name => name !== tag)) return false
    const resident = residents.get(tag)
    const current = resident?.residentContextWindow
    const bytes = resident?.residentBytes
    if (!positive(current) || !positive(bytes) || resident?.residentVramBytes !== 0) return false
    const free = io.freeMemory()
    if (!Number.isFinite(free) || free < reserve + 256 * 1024 ** 2) return false
    const ceiling = Math.min(profile.safeContext, model.preferredContextWindow ?? profile.nativeContext)
    const target = profile.samples.filter(sample => sample.context > current && sample.context <= ceiling
      && sample.vramBytes === 0 && sample.freeRam >= reserve
      && Math.max(0, sample.bytes - bytes) * 1.15 + 256 * 1024 ** 2 <= free - reserve)
      .sort((a, b) => b.context - a.context)[0]
    if (target === undefined) return false
    // Recheck immediately before allocation, then monitor the live reserve.
    if (io.freeMemory() < reserve + Math.max(0, target.bytes - bytes) * 1.15 + 256 * 1024 ** 2) return false
    const watch = setInterval(() => {
      if (io.freeMemory() < reserve) pressure.abort()
    }, 250)
    watch.unref()
    try {
      if (!await io.load(model.ollamaModel, target.context, deadline)) return false
      deadline.throwIfAborted()
      const after = await io.residency(deadline)
      return ![...after.keys()].some(name => name !== tag)
        && after.get(tag)?.residentContextWindow === target.context
        && positive(after.get(tag)?.residentBytes) && io.freeMemory() >= reserve
    } finally {
      clearInterval(watch)
    }
  } catch {
    return false
  }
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
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(240_000)])
  const samples: Sample[] = []
  let maxAllocated = 0
  let safeContext = 0
  let upperBound = native
  let nextProbeCap = native
  let stopReason: LocalContextCalibration['stopReason'] = 'budget'
  const memoryPressure = new Error('Calibration memory reserve reached')
  const load = async (context: number): Promise<boolean> => {
    const pressure = new AbortController()
    const sample = setInterval(() => {
      if (io.freeMemory() < reserve) pressure.abort(memoryPressure)
    }, 250)
    sample.unref()
    try {
      const result = await io.load(model.ollamaModel, context, AbortSignal.any([deadline, pressure.signal]))
      pressure.signal.throwIfAborted()
      return result
    } finally {
      clearInterval(sample)
    }
  }
  try {
    let residents = await io.residency(deadline)
    if ([...residents.keys()].some(name => name !== tag)) {
      return { key, nativeContext: native, maxAllocated, safeContext, samples,
        stopReason: 'other-resident', checkedAt: new Date().toISOString() }
    }
    let resident = residents.get(tag)
    let target = Math.min(native, 4096)
    for (let step = 0; step < 11; step++) {
      deadline.throwIfAborted()
      let free = io.freeMemory()
      const existing = resident?.residentContextWindow ?? 0
      const bytes = resident?.residentBytes ?? 0
      const vram = resident?.residentVramBytes
      if (existing >= target && bytes > 0 && vram !== undefined && existing <= upperBound) {
        if (!samples.some(s => s.context === existing)) {
          // Residency alone does not prove a usable allocation. Verify it with
          // the same short generation probe used for newly allocated contexts.
          if (free < reserve || vram < 0 || vram > bytes) { stopReason = 'memory'; break }
          if (!await load(existing)) { stopReason = 'unverified'; break }
          residents = await io.residency(deadline)
          if ([...residents.keys()].some(name => name !== tag)) { stopReason = 'other-resident'; break }
          resident = residents.get(tag)
          const verifiedBytes = resident?.residentBytes
          const verifiedVram = resident?.residentVramBytes
          if (resident?.residentContextWindow !== existing || !positive(verifiedBytes)
            || !nonnegative(verifiedVram) || verifiedVram > verifiedBytes) { stopReason = 'unverified'; break }
          free = io.freeMemory()
          samples.push({ context: existing, bytes: verifiedBytes, vramBytes: verifiedVram,
            freeRam: Math.max(0, Math.floor(free)) })
        }
        maxAllocated = Math.max(maxAllocated, existing)
        if (samples.some(s => s.context === existing && s.freeRam >= reserve)) safeContext = Math.max(safeContext, existing)
        if (existing === native) { stopReason = safeContext === native ? 'native' : 'memory'; break }
        if (free < reserve) { stopReason = 'memory'; break }
        target = Math.min(native, existing * 2)
      }
      // Bootstrap with metadata; refine the CPU memory slope from verified receipts.
      const cpu = samples.filter(s => s.vramBytes === 0).sort((a, b) => a.context - b.context)
      const first = cpu[0], last = cpu.at(-1)
      let admitted = target <= model.contextWindow
      if (bytes === 0) {
        // Start at the highest preflight-admissible cold context, not the
        // architectural maximum if the weights and KV cache cannot fit.
        const perToken = positive(model.kvBytesPerToken) ? model.kvBytesPerToken * 1.5 : 512 * 1024
        const available = free - reserve - Math.ceil(model.sizeBytes * 1.15) - GiB - 256 * 1024 ** 2
        target = Math.min(upperBound, highestAffordableContext(native, 0, available, perToken))
        const bootstrap = Math.min(native, 4096)
        if (target < bootstrap && free - reserve >= model.sizeBytes + GiB) target = bootstrap
        admitted = target >= bootstrap
      }
      if (first !== undefined && last !== undefined && last.context > first.context && last.bytes >= first.bytes && vram === 0) {
        const observed = (last.bytes - first.bytes) / (last.context - first.context)
        const perToken = Math.max(4096, model.kvBytesPerToken ?? 0, observed * 1.35)
        admitted = Math.max(0, target - existing) * perToken + 256 * 1024 ** 2 <= free - reserve
      } else if (last !== undefined && vram === 0 && positive(model.kvBytesPerToken)) {
        admitted = Math.max(0, target - existing) * model.kvBytesPerToken * 1.5 + 512 * 1024 ** 2 <= free - reserve
      }
      target = Math.min(upperBound, nextProbeCap, target)
      // The native limit is the search ceiling, not a license to allocate unsafe RAM.
      // For a measured CPU allocation, evaluate the largest affordable step instead
      // of stopping when the next doubling is too expensive.
      if (bytes > 0 && vram === 0 && positive(existing)) {
        const metadata = positive(model.kvBytesPerToken) ? model.kvBytesPerToken : undefined
        const observed = first !== undefined && last !== undefined && last.context > first.context && last.bytes > first.bytes
          ? (last.bytes - first.bytes) / (last.context - first.context) : undefined
        const perToken = observed === undefined
          ? (metadata === undefined ? undefined : metadata * 1.5)
          : Math.max(32_768, observed * 1.5, (metadata ?? 0) * 0.75)
        if (perToken !== undefined) {
          const candidate = highestAffordableContext(native, existing, free - reserve - 256 * 1024 ** 2, perToken)
          target = Math.min(upperBound, nextProbeCap, candidate)
          admitted = target > existing
        }
      }
      // A rejected allocation can remain resident. Only permit an exact-model downgrade under safe RAM.
      if (existing > upperBound && positive(bytes) && nonnegative(vram) && vram <= bytes) {
        target = Math.min(upperBound, nextProbeCap)
        admitted = target >= Math.min(native, 4096) && target < existing
      }
      target = Math.min(target, nextProbeCap)
      if (!Number.isFinite(free) || free < reserve || !admitted || target > upperBound || (bytes > 0 && vram === undefined)
        || (bytes === 0 && model.sizeBytes + GiB > free - reserve)) {
        stopReason = 'memory'; break
      }
      if (!await load(target)) {
        // Do not retry an unsafe allocation. A failed engine request can leave a
        // different resident context, so refresh evidence before a smaller probe.
        upperBound = Math.floor((target - 1) / 4096) * 4096
        residents = await io.residency(deadline)
        if ([...residents.keys()].some(name => name !== tag)) { stopReason = 'other-resident'; break }
        resident = residents.get(tag)
        if (upperBound <= safeContext || upperBound < Math.min(native, 4096)) { stopReason = 'unverified'; break }
        // Bisect the remaining interval instead of descending one step at a time.
        const midpoint = Math.floor((safeContext + upperBound) / 2 / 4096) * 4096
        nextProbeCap = Math.min(upperBound, Math.max(Math.min(native, 4096), safeContext + 4096, midpoint))
        target = nextProbeCap
        continue
      }
      residents = await io.residency(deadline)
      if ([...residents.keys()].some(name => name !== tag)) { stopReason = 'other-resident'; break }
      resident = residents.get(tag)
      const actual = resident?.residentContextWindow
      const actualBytes = resident?.residentBytes
      const actualVram = resident?.residentVramBytes
      if (!positive(actual) || actual < target || actual > upperBound || !positive(actualBytes)
        || !nonnegative(actualVram) || actualVram > actualBytes) {
        stopReason = 'unverified'; break
      }
      const after = Math.max(0, Math.floor(io.freeMemory()))
      if (!samples.some(s => s.context === actual)) {
        samples.push({ context: actual, bytes: actualBytes, vramBytes: actualVram, freeRam: after })
      }
      maxAllocated = Math.max(maxAllocated, actual)
      if (after >= reserve) safeContext = Math.max(safeContext, actual)
      if (after < reserve) { stopReason = 'memory'; break }
      if (actual === native) { stopReason = 'native'; break }
      if (actual >= upperBound) { stopReason = 'unverified'; break }
      nextProbeCap = upperBound
      target = Math.min(upperBound, actual * 2)
    }
  } catch (error) {
    if (signal.aborted) return undefined
    stopReason = error === memoryPressure || io.freeMemory() < reserve ? 'memory' : deadline.aborted ? 'budget' : 'unverified'
  }
  // Persist the result; the scheduler decides when evidence justifies another attempt.
  const profile: LocalContextCalibration = { key, nativeContext: native, maxAllocated, safeContext, samples,
    stopReason, checkedAt: new Date().toISOString() }
  if (io.workingProbe === undefined || signal.aborted) return profile
  const workingProbe = await runFunctionalContextProbe(model, profile, signal, io)
  // Small functional probes must not leave a larger safe allocation stranded.
  // Restoration is best effort and cannot turn a historical receipt into a live guarantee.
  await restoreCalibratedResidency(model, profile, signal, io)
  // Cancellation may arrive during either asynchronous probe despite the earlier check.
  if (isCalibrationAborted(signal)) return undefined
  return { ...profile, workingProbe, checkedAt: new Date().toISOString() }
}
