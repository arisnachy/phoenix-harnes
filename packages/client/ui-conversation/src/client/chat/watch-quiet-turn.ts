/** A status pull can reconcile a missed completion. Silence alone is never proof of failure. */
export function watchQuietTurn(refresh: () => Promise<void>): () => void {
  let closed = false
  async function check(): Promise<void> {
    try {
      await refresh()
    } catch {
      // The connection service owns reconnect. Keep the same bounded cadence.
    } finally {
      if (!closed) timer = setTimeout(check, 300_000)
    }
  }
  let timer = setTimeout(check, 90_000)
  return () => {
    closed = true
    clearTimeout(timer)
  }
}
