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
  readonly signal: AbortSignal
  /** Optional tighter limit; the admission-wide queue timeout remains the maximum. */
  readonly timeoutMs?: number
}

/** Idempotent lease returned when an inference request is admitted. */
export interface InferenceAdmissionLease {
  /** Recheck host memory before dispatch after an asynchronous startup. */
  assertMemoryAvailable(): void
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
  /** Interval for rechecking transient idle-host pressure; zero disables retries. Defaults to 500 ms. */
  readonly memoryRetryMs?: number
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
  readonly pressureSafe: boolean
  readonly capacityBytes: number
  readonly maximumHostReservationBytes?: number
  readonly freeBytes?: number
  readonly floorBytes?: number
}

interface Waiter {
  readonly signal: AbortSignal
  readonly reservationBytes: number
  readonly resolve: (lease: InferenceAdmissionLease) => void
  readonly reject: (error: LocalInferenceAdmissionError) => void
  readonly onAbort: () => void
  readonly deadlineAt: number
  timer: ReturnType<typeof setTimeout> | undefined
  settled: boolean
  pressure: MemorySnapshot | undefined
}

const GIB = 1024 ** 3
const DEFAULT_MAX_ACTIVE = 1
const DEFAULT_MAX_WAITING = 16
const DEFAULT_QUEUE_TIMEOUT_MS = 30_000
const DEFAULT_MIN_FREE_MEMORY_BYTES = GIB
const DEFAULT_RESERVE_FRACTION = 0.05
const DEFAULT_MEMORY_RETRY_MS = 500

/**
 * A FIFO admission queue for local inference work within one Host process.
 * Memory is sampled when a new active batch starts and during bounded idle recovery. Reservations describe
 * incremental request memory and intentionally do not count already-loaded weights.
 */
export class InferenceAdmission {
  readonly #maxActive: number
  readonly #maxWaiting: number
  readonly #queueTimeoutMs: number
  readonly #minFreeMemoryBytes: number
  readonly #reserveFraction: number
  readonly #sampleMemory: () => InferenceAdmissionMemory
  readonly #memoryRetryMs: number
  #retryTimer: ReturnType<typeof setTimeout> | undefined
  readonly #queue: Waiter[] = []
  #activeCount = 0
  #reservedBytes = 0
  #batchMemory: MemorySnapshot | undefined

  constructor(options: InferenceAdmissionOptions = {}) {
    this.#maxActive = positiveInteger(options.maxActive ?? DEFAULT_MAX_ACTIVE, 'maxActive')
    this.#maxWaiting = nonNegativeInteger(options.maxWaiting ?? DEFAULT_MAX_WAITING, 'maxWaiting')
    this.#queueTimeoutMs = positiveInteger(options.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS, 'queueTimeoutMs')
    this.#minFreeMemoryBytes = nonNegativeFinite(options.minFreeMemoryBytes ?? DEFAULT_MIN_FREE_MEMORY_BYTES, 'minFreeMemoryBytes')
    this.#reserveFraction = options.reserveFraction ?? DEFAULT_RESERVE_FRACTION
    if (!Number.isFinite(this.#reserveFraction) || this.#reserveFraction < 0 || this.#reserveFraction >= 1) {
      throw new RangeError('reserveFraction must be finite and in [0, 1)')
    }
    this.#memoryRetryMs = nonNegativeInteger(options.memoryRetryMs ?? DEFAULT_MEMORY_RETRY_MS, 'memoryRetryMs')
    this.#sampleMemory = options.sampleMemory ?? (() => ({ freeBytes: freemem(), totalBytes: totalmem() }))
  }

  /** Queue an inference request and resolve when its reservation becomes active.
   * @param request - Workload reservation and cancellation signal.
   * @returns A lease that releases the active slot and reservation.
   */
  acquire(request: InferenceAdmissionRequest): Promise<InferenceAdmissionLease> {
    const signal = request.signal
    if (signal.aborted) {
      return Promise.reject(new LocalInferenceAdmissionError('aborted', 'Inference request was cancelled before admission'))
    }

    // Treat a queued admission as a snapshot of the validated workload.
    const reservationBytes = request.profile.reservationBytes
    nonNegativeFinite(reservationBytes, 'reservationBytes')
    const requestedTimeout = positiveInteger(request.timeoutMs ?? this.#queueTimeoutMs, 'timeoutMs')
    const timeoutMs = Math.min(requestedTimeout, this.#queueTimeoutMs)
    const deadlineAt = performance.now() + timeoutMs
    return new Promise<InferenceAdmissionLease>((resolve, reject) => {
      const onAbort = () => {
        if (waiter.settled || !this.#remove(waiter)) return
        this.#settleRejected(waiter, new LocalInferenceAdmissionError('aborted', 'Inference request was cancelled while waiting'))
        this.#drain()
      }
      const waiter: Waiter = {
        signal, reservationBytes, resolve, reject, onAbort, deadlineAt, timer: undefined, settled: false, pressure: undefined,
      }
      waiter.timer = setTimeout(() => {
        if (waiter.settled || !this.#remove(waiter)) return
        this.#rejectExpired(waiter)
        this.#drain()
      }, timeoutMs)
      signal.addEventListener('abort', onAbort, { once: true })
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
    waiter.signal.removeEventListener('abort', waiter.onAbort)
  }

  #settleRejected(waiter: Waiter, error: LocalInferenceAdmissionError): void {
    if (waiter.settled) return
    waiter.settled = true
    this.#cleanup(waiter)
    waiter.reject(error)
  }

  #rejectExpired(waiter: Waiter): void {
    this.#settleRejected(waiter, waiter.pressure === undefined
      ? new LocalInferenceAdmissionError('wait-timeout', 'Timed out waiting for local inference capacity')
      : this.#pressureError(waiter, waiter.pressure))
  }

  #sampleBatchMemory(): MemorySnapshot {
    try {
      const sample = this.#sampleMemory()
      if (!Number.isFinite(sample.freeBytes) || sample.freeBytes < 0 ||
          !Number.isFinite(sample.totalBytes) || sample.totalBytes <= 0 || sample.freeBytes > sample.totalBytes) {
        return { pressureSafe: false, capacityBytes: 0 }
      }
      const floorBytes = Math.max(this.#minFreeMemoryBytes, sample.totalBytes * this.#reserveFraction)
      return {
        pressureSafe: sample.freeBytes >= floorBytes,
        capacityBytes: Math.max(0, sample.freeBytes - floorBytes),
        maximumHostReservationBytes: Math.max(0, sample.totalBytes - floorBytes),
        freeBytes: sample.freeBytes,
        floorBytes,
      }
    } catch {
      // Missing or failed memory evidence must fail closed for this batch.
      return { pressureSafe: false, capacityBytes: 0 }
    }
  }

  #pressureError(waiter: Waiter, sample: MemorySnapshot): LocalInferenceAdmissionError {
    const detail = sample.freeBytes === undefined || sample.floorBytes === undefined
      ? 'Host memory measurement is unavailable.'
      : `Free: ${Math.floor(sample.freeBytes / 1024 ** 2)} MiB; host reserve: ${Math.ceil(sample.floorBytes / 1024 ** 2)} MiB; request reservation: ${Math.ceil(waiter.reservationBytes / 1024 ** 2)} MiB.`
    return new LocalInferenceAdmissionError('memory-pressure', `Host memory pressure prevents this local inference request from starting. ${detail}`)
  }

  #scheduleMemoryRetry(): void {
    if (this.#retryTimer !== undefined) return
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = undefined
      this.#drain()
    }, this.#memoryRetryMs)
  }

  #drain(): void {
    if (this.#retryTimer !== undefined) {
      clearTimeout(this.#retryTimer)
      this.#retryTimer = undefined
    }
    if (this.#queue.length === 0) {
      if (this.#activeCount === 0) this.#batchMemory = undefined
      return
    }
    if (this.#activeCount === 0) this.#batchMemory = this.#sampleBatchMemory()
    const batchMemory = this.#batchMemory
    if (!batchMemory) return

    while (this.#activeCount < this.#maxActive) {
      const waiter = this.#queue[0]
      if (waiter === undefined) break
      // If the event loop was busy, release can drain the queue before the
      // timeout callback runs. Never begin inference past the original deadline.
      if (performance.now() >= waiter.deadlineAt) {
        this.#queue.shift()
        this.#rejectExpired(waiter)
        continue
      }
      const reservationBytes = waiter.reservationBytes
      if (batchMemory.maximumHostReservationBytes !== undefined && reservationBytes > batchMemory.maximumHostReservationBytes) {
        // Free RAM can recover; the installed RAM ceiling cannot admit this
        // request even on an idle host. Don't stall following FIFO entries.
        this.#queue.shift()
        this.#settleRejected(waiter, this.#pressureError(waiter, batchMemory))
        continue
      }
      if (!batchMemory.pressureSafe || reservationBytes > batchMemory.capacityBytes) {
        if (this.#memoryRetryMs > 0) {
          // Never dispatch on stale or unsafe evidence. Let an active batch release
          // its reservations, or remeasure an idle host until the original deadline.
          waiter.pressure = batchMemory
          if (this.#activeCount === 0) this.#scheduleMemoryRetry()
          return
        }
        this.#queue.shift()
        this.#settleRejected(waiter, this.#pressureError(waiter, batchMemory))
        continue
      }
      waiter.pressure = undefined
      if (this.#reservedBytes + reservationBytes > batchMemory.capacityBytes) return

      this.#queue.shift()
      waiter.settled = true
      this.#cleanup(waiter)
      this.#activeCount += 1
      this.#reservedBytes += reservationBytes
      let released = false
      waiter.resolve({
        assertMemoryAvailable: () => {
          if (released) return
          const currentMemory = this.#sampleBatchMemory()
          if (!currentMemory.pressureSafe || this.#reservedBytes > currentMemory.capacityBytes) {
            throw this.#pressureError(waiter, currentMemory)
          }
        },
        release: () => {
          if (released) return
          released = true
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
