import { freemem, totalmem } from 'node:os'

/** Incremental memory estimate and identity for a local inference workload. */
export interface LocalInferenceProfile {
  readonly key: string
  /** Estimated incremental memory needed by this request. Loaded model weights are not included. */
  readonly reservationBytes: number
}

/** Input used to reserve local inference capacity before starting work. */
export interface InferenceAdmissionRequest {
  readonly profile: LocalInferenceProfile
  /** Only for an already loaded, identity-checked local server. */
  readonly residentStrata?: boolean
  readonly signal: AbortSignal
  /** Sanitized operation kind, never prompt content or a session identifier. */
  readonly purpose?: 'chat' | 'prewarm' | 'context-negotiation' | 'document' | 'benchmark' | 'other'
  /** Optional tighter limit; the admission-wide queue timeout remains the maximum. */
  readonly timeoutMs?: number
}

/** Idempotent lease returned when an inference request is admitted. */
export interface InferenceAdmissionLease {
  /** Releases the active slot and memory reservation. Safe to call more than once. */
  release(): void
}

/** Host memory evidence used to check pressure at the start of an active batch. */
export interface InferenceAdmissionMemory {
  readonly freeBytes: number
  readonly totalBytes: number
}

/** Limits and host-memory policy for an inference admission queue. */
export interface InferenceAdmissionOptions {
  /** Maximum simultaneous local inference requests. Defaults to one shared model request. */
  readonly maxActive?: number
  /** Maximum queued requests, excluding active requests. Defaults to 16. */
  readonly maxWaiting?: number
  /** Maximum time a request may remain queued. Defaults to 30 seconds. */
  readonly queueTimeoutMs?: number
  /** Minimum host memory left free after reservations. Defaults to 1 GiB. */
  readonly minFreeMemoryBytes?: number
  /** Fraction of total RAM to leave free after reservations. Defaults to 5%. */
  readonly reserveFraction?: number
  /** Injectable for deterministic tests; sampled once for each active batch. */
  readonly sampleMemory?: () => InferenceAdmissionMemory
}

/** Typed outcomes returned when local inference capacity cannot be admitted. */
export type InferenceAdmissionErrorCode =
  | 'queue-full'
  | 'wait-timeout'
  | 'memory-pressure'
  | 'aborted'

/** Error produced when an inference request is cancelled or cannot be admitted. */
export class LocalInferenceAdmissionError extends Error {
  /** Machine-readable admission outcome for HTTP error mapping. */
  readonly code: InferenceAdmissionErrorCode

  constructor(code: InferenceAdmissionErrorCode, message: string) {
    super(message)
    this.name = 'LocalInferenceAdmissionError'
    this.code = code
  }
}

interface MemorySnapshot {
  readonly maxCapacity?: number
  readonly pressureSafe: boolean
  readonly capacityBytes: number
}

interface Waiter {
  readonly request: InferenceAdmissionRequest
  readonly resolve: (lease: InferenceAdmissionLease) => void
  readonly reject: (error: LocalInferenceAdmissionError) => void
  readonly onAbort: () => void
  timer: ReturnType<typeof setTimeout> | undefined
  retry?: ReturnType<typeof setTimeout>
  settled: boolean
}

const GIB = 1024 ** 3
const DEFAULT_MAX_ACTIVE = 1
const DEFAULT_MAX_WAITING = 16
const DEFAULT_QUEUE_TIMEOUT_MS = 30_000
const DEFAULT_MIN_FREE_MEMORY_BYTES = GIB
const DEFAULT_RESERVE_FRACTION = 0.05

/**
 * A FIFO admission queue for local inference work within one Host process.
 * Memory is sampled only when a new active batch starts. Reservations describe
 * incremental request memory and intentionally do not count already-loaded weights.
 */
export class InferenceAdmission {
  readonly #maxActive: number
  readonly #maxWaiting: number
  readonly #queueTimeoutMs: number
  readonly #minFreeMemoryBytes: number
  readonly #reserveFraction: number
  readonly #defaultReserve: boolean
  readonly #sampleMemory: () => InferenceAdmissionMemory
  readonly #queue: Waiter[] = []
  readonly #holders = new Set<{ purpose: NonNullable<InferenceAdmissionRequest['purpose']>; startedAt: number }>()
  #activeCount = 0
  #reservedBytes = 0
  #batchMemory: MemorySnapshot | undefined

  constructor(options: InferenceAdmissionOptions = {}) {
    this.#maxActive = positiveInteger(options.maxActive ?? DEFAULT_MAX_ACTIVE, 'maxActive')
    this.#maxWaiting = nonNegativeInteger(options.maxWaiting ?? DEFAULT_MAX_WAITING, 'maxWaiting')
    this.#queueTimeoutMs = positiveInteger(options.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS, 'queueTimeoutMs')
    this.#minFreeMemoryBytes = nonNegativeFinite(options.minFreeMemoryBytes ?? DEFAULT_MIN_FREE_MEMORY_BYTES, 'minFreeMemoryBytes')
    this.#defaultReserve = options.reserveFraction === undefined && options.minFreeMemoryBytes === undefined
    this.#reserveFraction = options.reserveFraction ?? DEFAULT_RESERVE_FRACTION
    if (!Number.isFinite(this.#reserveFraction) || this.#reserveFraction < 0 || this.#reserveFraction >= 1) {
      throw new RangeError('reserveFraction must be finite and in [0, 1)')
    }
    this.#sampleMemory = options.sampleMemory ?? (() => ({ freeBytes: freemem(), totalBytes: totalmem() }))
  }

  /** Read-only queue evidence; does not start, cancel or release any work.
   * @returns Counts and sanitized active-operation ages.
   */
  snapshot(): { active: number; waiting: number; queueTimeoutMs: number; holders: { purpose: string; ageMs: number }[] } {
    const now = performance.now()
    return { active: this.#activeCount, waiting: this.#queue.length, queueTimeoutMs: this.#queueTimeoutMs,
      holders: [...this.#holders].map(holder => ({ purpose: holder.purpose, ageMs: Math.max(0, Math.round(now - holder.startedAt)) })) }
  }

  /** Queue an inference request and resolve when its reservation becomes active.
   * @param request - Workload reservation and cancellation signal.
   * @returns A lease that releases the active slot and reservation.
   */
  acquire(request: InferenceAdmissionRequest): Promise<InferenceAdmissionLease> {
    if (request.signal.aborted) {
      return Promise.reject(new LocalInferenceAdmissionError('aborted', 'Inference request was cancelled before admission'))
    }

    const timeoutMs = Math.min(request.timeoutMs ?? this.#queueTimeoutMs, this.#queueTimeoutMs)
    return new Promise<InferenceAdmissionLease>((resolve, reject) => {
      const onAbort = () => {
        if (waiter.settled || !this.#remove(waiter)) return
        this.#settleRejected(waiter, new LocalInferenceAdmissionError('aborted', 'Inference request was cancelled while waiting'))
        this.#drain()
      }
      const waiter: Waiter = { request, resolve, reject, onAbort, timer: undefined, settled: false }
      waiter.timer = setTimeout(() => {
        if (waiter.settled || !this.#remove(waiter)) return
        this.#settleRejected(waiter, waiter.retry !== undefined
          ? new LocalInferenceAdmissionError('memory-pressure', 'No se recuperó suficiente RAM para continuar el turno local.')
          : new LocalInferenceAdmissionError('wait-timeout', 'Timed out waiting for local inference capacity'))
        this.#drain()
      }, timeoutMs)
      request.signal.addEventListener('abort', onAbort, { once: true })
      this.#queue.push(waiter)
      this.#drain()

      // Bound waiting requests without rejecting work that could be admitted immediately.
      if (!waiter.settled && this.#queue.length > this.#maxWaiting && this.#remove(waiter)) {
        this.#settleRejected(waiter, new LocalInferenceAdmissionError('queue-full', 'Local inference queue is full'))
        this.#drain()
      }
    })
  }

  #remove(waiter: Waiter): boolean {
    const index = this.#queue.indexOf(waiter)
    if (index < 0) return false
    this.#queue.splice(index, 1)
    return true
  }

  #cleanup(waiter: Waiter): void {
    if (waiter.timer !== undefined) clearTimeout(waiter.timer)
    waiter.timer = undefined
    if (waiter.retry !== undefined) clearTimeout(waiter.retry)
    delete waiter.retry
    waiter.request.signal.removeEventListener('abort', waiter.onAbort)
  }

  #settleRejected(waiter: Waiter, error: LocalInferenceAdmissionError): void {
    if (waiter.settled) return
    waiter.settled = true
    this.#cleanup(waiter)
    waiter.reject(error)
  }

  #sampleBatchMemory(request?: InferenceAdmissionRequest): MemorySnapshot {
    try {
      const sample = this.#sampleMemory()
      if (!Number.isFinite(sample.freeBytes) || sample.freeBytes < 0 ||
          !Number.isFinite(sample.totalBytes) || sample.totalBytes <= 0) {
        return { pressureSafe: false, capacityBytes: 0 }
      }
      const coldFloor = Math.max(this.#minFreeMemoryBytes, sample.totalBytes * this.#reserveFraction)
      // A single resident chat needs no second model allocation. Keep the full
      // absolute floor, plus 128 MiB of workspace and the actual body reservation.
      const floorBytes = this.#defaultReserve && this.#maxActive === 1 && request?.purpose === 'chat'
        && request.residentStrata === true ? Math.min(coldFloor, this.#minFreeMemoryBytes + GIB / 8) : coldFloor
      return {
        maxCapacity: Math.max(0, sample.totalBytes - floorBytes),
        pressureSafe: sample.freeBytes >= floorBytes,
        capacityBytes: Math.max(0, sample.freeBytes - floorBytes),
      }
    } catch {
      // Missing or failed memory evidence must fail closed for this batch.
      return { pressureSafe: false, capacityBytes: 0 }
    }
  }

  #drain(): void {
    if (this.#queue.length === 0) {
      if (this.#activeCount === 0) this.#batchMemory = undefined
      return
    }

    while (this.#activeCount < this.#maxActive) {
      const waiter = this.#queue[0]
      if (waiter === undefined) break
      if (this.#activeCount === 0) this.#batchMemory = this.#sampleBatchMemory(waiter.request)
      const batchMemory = this.#batchMemory
      if (!batchMemory) return
      const reservationBytes = waiter.request.profile.reservationBytes
      if (!batchMemory.pressureSafe || reservationBytes > batchMemory.capacityBytes) {
        // Keep the same FIFO position, cancellation and original deadline. No model or tool replay.
        if (waiter.request.purpose === 'chat' && batchMemory.maxCapacity !== undefined
          && reservationBytes >= 0 && reservationBytes <= batchMemory.maxCapacity) {
          if (this.#activeCount === 0 && waiter.retry === undefined) {
            waiter.retry = setTimeout(() => {
              delete waiter.retry
              if (!waiter.settled) this.#drain()
            }, 250)
          }
          return
        }
        this.#queue.shift()
        this.#settleRejected(waiter, new LocalInferenceAdmissionError(
          'memory-pressure',
          'Host memory pressure prevents this local inference request from starting',
        ))
        continue
      }
      if (this.#reservedBytes + reservationBytes > batchMemory.capacityBytes) return

      this.#queue.shift()
      waiter.settled = true
      this.#cleanup(waiter)
      this.#activeCount += 1
      this.#reservedBytes += reservationBytes
      const holder = { purpose: waiter.request.purpose ?? 'other', startedAt: performance.now() }
      this.#holders.add(holder)
      let released = false
      waiter.resolve({
        release: () => {
          if (released) return
          released = true
          this.#holders.delete(holder)
          this.#activeCount -= 1
          this.#reservedBytes -= reservationBytes
          if (this.#activeCount === 0) this.#batchMemory = undefined
          this.#drain()
        },
      })
    }

    if (this.#activeCount === 0 && this.#queue.length === 0) this.#batchMemory = undefined
  }
}

/** Create an independent admission queue with the supplied process policy.
 * @param options - Active, waiting, timeout, and memory-pressure limits.
 * @returns A FIFO queue that issues inference leases.
 */
export function createInferenceAdmission(options: InferenceAdmissionOptions = {}): InferenceAdmission {
  return new InferenceAdmission(options)
}

/** Shared admission queue for all local inference routes in this Host process. */
export const localInferenceAdmission = createInferenceAdmission()

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive integer`)
  return value
}

function nonNegativeInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a non-negative integer`)
  return value
}

function nonNegativeFinite(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`${name} must be finite and non-negative`)
  return value
}
