import { getEventListeners } from 'node:events'
import { describe, expect, it } from 'vitest'
import { awaitAbortable } from '../src/await-abortable.ts'

describe('verification cancellation boundary', () => {
  it('disposes the listener after success and preserves verifier errors', async () => {
    const controller = new AbortController()
    await expect(awaitAbortable(Promise.resolve(42), controller.signal)).resolves.toBe(42)
    const failure = new Error('verification failed')
    await expect(awaitAbortable(Promise.reject(failure), controller.signal)).rejects.toBe(failure)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('preserves cancellation and observes a late verifier failure', async () => {
    const controller = new AbortController()
    const work = Promise.withResolvers<number>()
    const result = awaitAbortable(work.promise, controller.signal)
    const cancelled = new Error('user cancelled')
    controller.abort(cancelled)
    await expect(result).rejects.toBe(cancelled)
    work.reject(new Error('late failure'))
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('observes a rejected operation when the signal was already cancelled', async () => {
    const cancelled = new Error('already cancelled')
    await expect(awaitAbortable(Promise.reject(new Error('abandoned')), AbortSignal.abort(cancelled))).rejects.toBe(cancelled)
  })

  it('keeps plain cancellation reasons as a diagnostic cause', async () => {
    const controller = new AbortController()
    const result = awaitAbortable(new Promise<never>(() => {}), controller.signal)
    controller.abort('operator stopped')
    await expect(result).rejects.toMatchObject({ message: 'operation aborted', cause: 'operator stopped' })
  })
})
