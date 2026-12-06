import { addAbortListener } from 'node:events'

/** Wait on verifier work without retaining its cancellation subscription. */
export async function awaitAbortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    // A verifier may already have allocated the promise before observing the
    // cancellation. Observe its eventual failure instead of orphaning it.
    void operation.catch(() => {})
    signal.throwIfAborted()
  }
  const aborted = Promise.withResolvers<never>()
  const listener = addAbortListener(signal, () => {
    const reason: unknown = signal.reason
    aborted.reject(reason instanceof Error ? reason : new Error('operation aborted', { cause: reason }))
  })
  try {
    return await Promise.race([operation, aborted.promise])
  } finally {
    listener[Symbol.dispose]()
  }
}
