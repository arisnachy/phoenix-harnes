const initialDelays = [250, 750, 1500, 3000] as const
/** Retry a still-pending first baseline. Successful empty lists count as ready;
 * an established connection that outlives a slow Host boot gets a low-rate
 * recovery probe instead of waiting for the user to refresh the page.
 */
export async function recoverFirstBaseline(
  refresh: () => Promise<void>,
  pending: () => boolean,
  transient: () => boolean,
): Promise<void> {
  let attempt = 0
  await refresh()
  while (pending()) {
    const delay = initialDelays[attempt] ?? 30_000
    if (attempt >= initialDelays.length && !transient()) return
    await new Promise<void>((resolve) => { setTimeout(resolve, delay) })
    if (!pending()) return
    await refresh()
    attempt++
  }
}
