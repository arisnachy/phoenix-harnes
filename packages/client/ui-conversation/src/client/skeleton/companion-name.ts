const KEY = 'phoenix.companion.display-name.v1'
/** Fallback display label when no valid preference is available. */
export const DEFAULT_COMPANION_NAME = 'Finix'
/**
 * Normalize a display preference without changing mission identity or permissions.
 * @param value - Raw name from the editor or browser storage.
 * @returns The normalized name, or the default when the value is invalid.
 */
export function normalizeCompanionName(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_COMPANION_NAME
  const trimmed = value.normalize('NFC').trim()
  return /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,23}$/u.test(trimmed) ? trimmed : DEFAULT_COMPANION_NAME
}
/**
 * Read the display preference from this browser.
 * @returns The normalized stored label, or the default if absent or unreadable.
 */
export function readCompanionName(): string {
  try { return normalizeCompanionName(window.localStorage.getItem(KEY)) } catch { return DEFAULT_COMPANION_NAME }
}
/**
 * Save the display preference to browser storage when available.
 * @param value - Display label entered by the user.
 * @returns The normalized label to show, even if browser storage is unavailable.
 */
export function saveCompanionName(value: string): string {
  const name = normalizeCompanionName(value)
  try { window.localStorage.setItem(KEY, name) } catch { /* preference remains usable for this view */ }
  return name
}
