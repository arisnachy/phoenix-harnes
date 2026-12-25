/** Validated appearance presets. No arbitrary CSS or external resources. */
export const PALETTES = {
  ocean: { light: ['#176b91', '#f2f8fb', '#173449'], dark: ['#7ac9f1', '#10232f', '#e2f3ff'] },
  forest: { light: ['#32734f', '#f3f7f1', '#26392c'], dark: ['#86d3a1', '#15251c', '#e4f4e9'] },
  clinical: { light: ['#00787c', '#f5fafa', '#17383a'], dark: ['#6cd9d9', '#10292b', '#e2f8f8'] },
  midnight: { light: ['#525fb0', '#f4f5fc', '#252b49'], dark: ['#a2adff', '#17191e', '#ececf0'] },
  lavender: { light: ['#7851a7', '#f8f5fc', '#382d49'], dark: ['#cbb1fa', '#261e33', '#f3eafa'] },
  minimal: { light: ['#555555', '#ffffff', '#252525'], dark: ['#bbbbbb', '#181818', '#f5f5f5'] },
} as const
export const FONTS = {
  original: '',
  system: 'system-ui, sans-serif',
  segoe: '"Segoe UI", system-ui, sans-serif',
  serif: 'Georgia, serif',
  mono: 'Consolas, monospace',
} as const
type Palette = readonly [string, string, string]
type Preset = keyof typeof PALETTES
type Font = keyof typeof FONTS
export interface AppearanceConfig {
  preset: 'original' | 'custom' | Preset
  font: Font
  light?: Palette
  dark?: Palette
}
export const DEFAULT_APPEARANCE: AppearanceConfig = Object.freeze({ preset: 'original', font: 'original' })
const hex = /^#[0-9a-fA-F]{6}$/
function luminance(color: string): number {
  const rgb = [1, 3, 5].map(i => Number.parseInt(color.slice(i, i + 2), 16) / 255)
  const linear = rgb.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
}
function palette(value: unknown): Palette | undefined {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(c => typeof c === 'string' && hex.test(c))) return undefined
  const [accent, bg, fg] = value as [string, string, string]
  const ratio = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05)
  if (ratio(bg, fg) < 4.5 || ratio(bg, accent) < 3) return undefined
  return [accent, bg, fg]
}
/** Decode untrusted host/import data; reject unsafe or illegible palettes. */
export function parseAppearance(raw: string): AppearanceConfig | undefined {
  if (raw === '') return DEFAULT_APPEARANCE
  if (raw.length > 4096) return undefined
  try {
    const v = JSON.parse(raw) as Record<string, unknown> | null
    if (!v || typeof v.preset !== 'string' || typeof v.font !== 'string' || !Object.hasOwn(FONTS, v.font)) return undefined
    const font = v.font as Font
    if (v.preset === 'original') return { preset: 'original', font }
    if (Object.hasOwn(PALETTES, v.preset)) return { preset: v.preset as Preset, font }
    if (v.preset !== 'custom') return undefined
    const light = palette(v.light)
    const dark = palette(v.dark)
    return light && dark ? { preset: 'custom', font, light, dark } : undefined
  } catch { return undefined }
}
export function resolvePalette(config: AppearanceConfig, mode: 'light' | 'dark'): Palette | undefined {
  if (config.preset === 'original') return undefined
  if (config.preset === 'custom') return config[mode]
  return PALETTES[config.preset][mode]
}
/** Applied through the existing ThemeRuntime presenter, never a second DOM writer. */
export function appearanceTokens(config: AppearanceConfig, mode: 'light' | 'dark'): Record<string, string> {
  const tokens: Record<string, string> = {}
  const colors = resolvePalette(config, mode)
  if (colors) {
    tokens['--dsw-alias-brand-primary'] = colors[0]
    tokens['--dsw-alias-bg-base'] = colors[1]
    tokens['--dsw-alias-label-primary'] = colors[2]
  }
  if (config.font !== 'original') tokens['--dsw-font-family'] = FONTS[config.font]
  return tokens
}
