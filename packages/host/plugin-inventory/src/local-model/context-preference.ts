import type { LocalContextPreference, LocalModelCatalogEntry } from './types.js'

/** Validate persisted and RPC context choices.
 * @param value - Untrusted preference value.
 * @returns Whether the value represents a supported context choice.
 */
export function isLocalContextPreference(value: unknown): value is LocalContextPreference {
  return value === 'auto' || value === 'max' || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 4096)
}

/** Apply a user target to the live admitted context, never extending it.
 * @param model - Catalog entry with hardware-admitted context.
 * @param preference - Stored target for this model; absence requests the native maximum.
 * @returns Bounded runtime metadata used by fitting and inference.
 */
export function applyLocalContextPreference(
  model: LocalModelCatalogEntry, preference: LocalContextPreference | undefined,
): LocalModelCatalogEntry {
  const target = preference ?? 'max'
  if (model.backend === 'rustingstrata') {
    if (typeof target !== 'number' || !isLocalContextPreference(target)) return model
    const contextWindow = Math.min(model.contextWindow, target)
    return { ...model, contextWindow, preferredContextWindow: contextWindow,
      maxTokens: Math.min(model.maxTokens, contextWindow - 1) }
  }
  if (model.backend !== 'ollama' || target === 'auto'
    || !isLocalContextPreference(target) || model.nativeContextWindow === undefined) return model
  const requested = target === 'max' ? model.nativeContextWindow : target
  const contextWindow = Math.min(model.contextWindow, model.nativeContextWindow, requested)
  return { ...model, contextWindow, preferredContextWindow: contextWindow,
    maxTokens: Math.min(model.maxTokens, Math.max(1, Math.floor(contextWindow / 4))) }
}
