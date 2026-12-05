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
 * @param preference - Stored target for this model.
 * @returns Bounded runtime metadata used by fitting and inference.
 */
export function applyLocalContextPreference(model: LocalModelCatalogEntry, preference: LocalContextPreference | undefined): LocalModelCatalogEntry {
  if (model.backend !== 'ollama' || preference === undefined || preference === 'auto'
    || !isLocalContextPreference(preference) || model.nativeContextWindow === undefined) return model
  const requested = preference === 'max' ? model.nativeContextWindow : preference
  const contextWindow = Math.min(model.contextWindow, model.nativeContextWindow, requested)
  return { ...model, contextWindow, preferredContextWindow: contextWindow,
    maxTokens: Math.min(model.maxTokens, Math.max(1, Math.floor(contextWindow / 4))) }
}
