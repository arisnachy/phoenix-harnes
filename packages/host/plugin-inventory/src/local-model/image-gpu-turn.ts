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
