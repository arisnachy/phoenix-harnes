/** Conservative memory-based GGUF context estimate. No VRAM is invented.
 * The real window is pinned before adapter fitting and cannot change mid-turn.
 * @param native - Configured/native context ceiling.
 * @param free - Host free RAM in bytes.
 * @param weights - Artifact size in bytes.
 * @returns Context rounded down to 4096 tokens, bounded by the model ceiling.
 */
export function planManagedContext(native: number, free: number, weights: number): number {
  if (!Number.isSafeInteger(native) || native <= 0) return 4096
  if (!Number.isFinite(free) || !Number.isFinite(weights) || free <= 0 || weights <= 0) return Math.min(native, 4096)
  const reserve = Math.max(2_000_000_000, Math.ceil(free * 0.25))
  // Conservative allowance for unknown attention geometry and runtime overhead;
  // this is not a measured KV footprint, and does not include free GPU memory.
  const kvEstimate = 512 * 1024
  const usable = Math.max(0, free - reserve - Math.ceil(weights * 1.3))
  const tokens = Math.floor(usable / kvEstimate / 4096) * 4096
  return Math.min(native, Math.max(4096, tokens))
}
