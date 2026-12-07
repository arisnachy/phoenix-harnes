import { setTimeout as delay } from 'node:timers/promises'
import { LocalInferenceAdmissionError } from './inference-admission.ts'

interface VirtualMemoryPolicy {
  freeBytes: () => number
  reserveBytes: number
  recoveryHeadroomBytes?: number
  sampleMs: number
  maxRecoveries: number
  release: () => void
  readmit: (signal: AbortSignal) => Promise<void>
}

/** Interrupts an unpublished inference on pressure and retries after fresh admission. */
export class VirtualMemoryGovernor {
  #recoveries = 0

  constructor(private readonly policy: VirtualMemoryPolicy) {}

  /** Number of pressure-triggered recoveries attempted across the current job. */
  get recoveries(): number { return this.#recoveries }

  /** Run one auxiliary inference under the job-wide recovery limit.
   * @param signal - Client cancellation and total operation deadline.
   * @param infer - Single inference whose result has not yet been checkpointed.
   * @returns The result of the successful attempt.
   */
  async run<T>(signal: AbortSignal, infer: (attempt: AbortSignal) => Promise<T>): Promise<T> {
    const { freeBytes, reserveBytes, recoveryHeadroomBytes = 0, sampleMs, maxRecoveries, release, readmit } = this.policy
    const pressure = (): boolean => !(freeBytes() >= reserveBytes)
    const readmitFloor = reserveBytes + recoveryHeadroomBytes
    for (;;) {
      signal.throwIfAborted()
      if (!pressure()) {
        const interrupt = new AbortController()
        const sample = setInterval(() => { if (pressure()) interrupt.abort() }, sampleMs)
        sample.unref()
        try {
          const result = await infer(AbortSignal.any([signal, interrupt.signal]))
          signal.throwIfAborted()
          if (!interrupt.signal.aborted) return result
        } catch (error) {
          if (signal.aborted || !interrupt.signal.aborted) throw error
        } finally {
          clearInterval(sample)
        }
      }
      // Each confirmed page is already durable when this operation begins.
      // Wait without holding either the global admission or the model lease.
      release()
      if (this.#recoveries >= maxRecoveries) {
        throw new LocalInferenceAdmissionError('memory-pressure', 'Virtual context paused at the Host RAM reserve')
      }
      this.#recoveries += 1
      await delay(sampleMs, undefined, { signal })
      while (!(freeBytes() >= readmitFloor)) await delay(sampleMs, undefined, { signal })
      await readmit(signal)
    }
  }
}
