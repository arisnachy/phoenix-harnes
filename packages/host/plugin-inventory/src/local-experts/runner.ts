import { setTimeout as sleep } from 'node:timers/promises'
import type { LocalModelRuntimeManager } from '../local-model/manager.ts'
import type { ExpertCapability, ExpertRequest } from './contracts.ts'
import { validateExpertRequest } from './registry.ts'

export interface ExpertGpuJob<T> {
  minimumAvailableBytes: number
  minimumGpuBytes: number
  waitMs?: number
  gpuWaitMs?: number
  /** Dedicated free bytes on the exact device used by the qualified adapter. */
  measureGpuBytes(signal: AbortSignal): Promise<number | undefined>
  /** The adapter owns and settles its subprocesses before returning or throwing. */
  execute(signal: AbortSignal): Promise<T>
  verifyOutput(value: T, signal: AbortSignal): Promise<boolean>
}

/** Use the existing owned-memory path: it waits for active inference, shares the
 * FLUX/H3 GPU fence, checks physical RAM, and restores the exact Strata profile. */
export async function runExpertGpuTurn<T>(
  manager: Pick<LocalModelRuntimeManager, 'withOwnedMemoryTurn'>,
  request: ExpertRequest,
  capabilities: readonly ExpertCapability[],
  job: ExpertGpuJob<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted()
  const admission = validateExpertRequest(request, capabilities)
  if (!admission.ok) throw new Error(admission.reason)
  if (!Number.isSafeInteger(job.minimumGpuBytes) || job.minimumGpuBytes <= 0
    || !Number.isSafeInteger(job.minimumAvailableBytes) || job.minimumAvailableBytes <= 0) {
    throw new Error('expert-invalid-resource-budget')
  }
  if (!manager.withOwnedMemoryTurn) throw new Error('expert-gpu-turn-not-supported')
  return await manager.withOwnedMemoryTurn(async () => {
    signal.throwIfAborted()
    const wait = job.gpuWaitMs ?? 5000
    if (!Number.isSafeInteger(wait) || wait < 0 || wait > 10000) throw new Error('expert-invalid-gpu-wait')
    const deadline = performance.now() + wait
    // Windows can report the departing model's dedicated memory until its driver
    // releases the allocation. Keep the same fence; never retry unknown hardware.
    for (;;) {
      const free = await job.measureGpuBytes(signal)
      signal.throwIfAborted()
      if (free === undefined || !Number.isSafeInteger(free) || free < 0) throw new Error('expert-insufficient-vram')
      if (free >= job.minimumGpuBytes) break
      const remaining = deadline - performance.now()
      if (remaining <= 0) throw new Error('expert-insufficient-vram')
      await sleep(Math.min(200, remaining), undefined, { signal })
    }
    const value = await job.execute(signal)
    signal.throwIfAborted()
    if (!await job.verifyOutput(value, signal)) throw new Error('expert-output-invalid')
    signal.throwIfAborted()
    return value
  }, signal, { minimumAvailableBytes: job.minimumAvailableBytes, ...(job.waitMs === undefined ? {} : { waitMs:job.waitMs }) })
}
