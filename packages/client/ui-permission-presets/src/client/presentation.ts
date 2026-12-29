/** Machine value of the preset that requires an explicit GUI risk gate. */
export const FULL_ACCESS_PRESET = 'danger-full-access'

/**
 * Convert conventional kebab-case preset names into user-facing title case.
 * @param name - host-supplied preset label or key.
 * @returns the title-cased conventional key, or a non-kebab label unchanged.
 */
export function displayPresetName(name: string): string {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return name
  return name.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

export type PermissionLabelKey = 'mode.readOnly' | 'mode.workspaceWrite' | 'mode.fullAccess'

/**
 * Render a permission preset under its product label.
 * @param value - preset machine value.
 * @param name - host-supplied preset name.
 * @param t - optional current-locale translator at the presentation boundary.
 * @returns the localized built-in label or the conventional host-defined display name.
 */
export function displayPermissionPreset(value: string, name: string, t?: (key: PermissionLabelKey) => string): string {
  if (value === FULL_ACCESS_PRESET) return t?.('mode.fullAccess') ?? 'Full access'
  if (value === 'read-only') return t?.('mode.readOnly') ?? displayPresetName(name)
  if (value === 'workspace-write') return t?.('mode.workspaceWrite') ?? displayPresetName(name)
  return displayPresetName(name)
}
