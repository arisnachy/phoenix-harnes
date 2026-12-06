/** Conservative per-artifact estimate, not a measured allocation.
 * Qwen3.5-4B uses 8 full-attention layers, 4 KV heads, 256-dimensional K/V
 * and Q8_0 cache in the managed server. 48 KiB/token includes padding
 * over the ~17 KiB raw quantized cache. Recurrent state and compute buffers
 * receive a separate fixed allowance. Unknown models keep the generic estimate.
 * @param modelId - Exact pinned managed catalog identity.
 * @returns Estimated context-dependent bytes per token.
 */
export function managedKvBytesPerToken(modelId?: string): number {
  return modelId === 'qwen3.5-4b-q4-k-m' ? 48 * 1024 : 512 * 1024
}

/** Estimate model, cache and host reserve with the same assumptions as the planner.
 * @param weights - Verified artifact size.
 * @param context - Effective allocated context.
 * @param modelId - Exact managed model identity.
 * @returns Estimated minimum free host memory.
 */
export function managedRequiredMemory(weights: number, context: number, modelId?: string): number {
  return Math.ceil(weights * 1.3) + context * managedKvBytesPerToken(modelId)
    + (modelId === 'qwen3.5-4b-q4-k-m' ? 1_000_000_000 : 0) + 2_000_000_000
}

/** Compute a memory-bounded window, pinned before adapter preparation.
 * @param native - Configured/native context ceiling.
 * @param free - Host free RAM in bytes.
 * @param weights - Artifact size in bytes.
 * @param modelId - Exact managed model identity.
 * @returns Context rounded down to 4096 tokens, bounded by the model ceiling.
 */
export function planManagedContext(native: number, free: number, weights: number, modelId?: string): number {
  if (!Number.isSafeInteger(native) || native <= 0) return 4096
  if (!Number.isFinite(free) || !Number.isFinite(weights) || free <= 0 || weights <= 0) return Math.min(native, 4096)
  const reserve = Math.max(2_000_000_000, Math.ceil(free * 0.25))
  const fixed = managedRequiredMemory(weights, 0, modelId) - 2_000_000_000
  const usable = Math.max(0, free - reserve - fixed)
  const tokens = Math.floor(usable / managedKvBytesPerToken(modelId) / 4096) * 4096
  return Math.min(native, Math.max(4096, tokens))
}

/** Estimate cold CPU capacity with the actual managed runtime planner.
 * @param native - Configured context ceiling.
 * @param free - Observed free host RAM in bytes.
 * @param weights - Exact catalog artifact size.
 * @param modelId - Managed catalog identity.
 * @returns Advisory capacity, or undefined when evidence is invalid.
 */
export function estimateManagedCpuCapacity(native: number, free: number, weights: number, modelId: string):
  { contextTokens: number; requiredBytes: number; fits: boolean } | undefined {
  if (!Number.isSafeInteger(native) || native <= 0 || !Number.isSafeInteger(free) || free < 0
    || !Number.isSafeInteger(weights) || weights <= 0) return undefined
  const contextTokens = planManagedContext(native, free, weights, modelId)
  const requiredBytes = managedRequiredMemory(weights, contextTokens, modelId)
  if (!Number.isSafeInteger(requiredBytes)) return undefined
  return { contextTokens, requiredBytes, fits: requiredBytes <= free }
}
