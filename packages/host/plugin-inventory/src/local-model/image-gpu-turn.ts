/** Run a GPU job only after the previous owned runtime has stopped. Restore on failure or cancellation. */
export async function runGpuTurn<T>(
  hooks: { stop(): Promise<unknown>; resume(): Promise<unknown> },
  render: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted()
  await hooks.stop()
  try {
    signal.throwIfAborted()
    return await render()
  } finally {
    await hooks.resume()
  }
}

/** Expose a completed render while the caller retains the GPU lease through restoration.
 * @param hooks - Stop and restore the owned model runtime.
 * @param render - Produce the media asset while the GPU is free.
 * @param signal - Cancellation for this GPU turn.
 * @returns The rendered asset and the separate completion of restoration.
 */
export async function runGpuTurnEarly<T>(
  hooks: { stop(): Promise<unknown>; resume(): Promise<unknown> },
  render: () => Promise<T>,
  signal: AbortSignal,
): Promise<{ value: T; restored: Promise<void> }> {
  signal.throwIfAborted()
  await hooks.stop()
  let value: T
  try {
    signal.throwIfAborted()
    value = await render()
    signal.throwIfAborted()
  } catch (error: unknown) {
    await hooks.resume()
    throw error
  }
  const restored = Promise.resolve().then(() => hooks.resume()).then(() => {})
  return { value, restored }
}
