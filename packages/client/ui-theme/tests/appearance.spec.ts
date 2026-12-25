import { describe, expect, it } from 'vitest'
import { appearanceTokens, DEFAULT_APPEARANCE, PALETTES, parseAppearance } from '../src/appearance.ts'

describe('appearance preferences', () => {
  it('preserves original tokens by default in both modes', () => {
    expect(parseAppearance('')).toEqual(DEFAULT_APPEARANCE)
    expect(appearanceTokens(DEFAULT_APPEARANCE, 'light')).toEqual({})
    expect(appearanceTokens(DEFAULT_APPEARANCE, 'dark')).toEqual({})
  })
  it('resolves each preset against both palettes', () => {
    for (const preset of Object.keys(PALETTES)) {
      const config = parseAppearance(JSON.stringify({ preset, font: 'original' }))!
      expect(config).toBeDefined()
      expect(appearanceTokens(config, 'light')['--dsw-alias-bg-base']).not.toBe(appearanceTokens(config, 'dark')['--dsw-alias-bg-base'])
    }
  })
  it('round-trips custom themes with readable colors', () => {
    const config = { preset: 'custom', font: 'system', light: PALETTES.clinical.light, dark: PALETTES.clinical.dark }
    expect(parseAppearance(JSON.stringify(config))).toEqual(config)
    expect(appearanceTokens(parseAppearance(JSON.stringify(config))!, 'dark')['--dsw-font-family']).toBe('system-ui, sans-serif')
  })
  it('rejects malformed JSON, arbitrary CSS, low contrast, prototype keys and incomplete palettes', () => {
    for (const value of [
      '{', JSON.stringify({ preset: '__proto__', font: 'original' }),
      JSON.stringify({ preset: 'original', font: 'url(https://example.com)' }),
      JSON.stringify({ preset: 'custom', font: 'original', light: ['#ffffff', '#ffffff', '#ffffff'], dark: PALETTES.clinical.dark }),
      JSON.stringify({ preset: 'custom', font: 'original', light: PALETTES.clinical.light }),
    ]) expect(parseAppearance(value)).toBeUndefined()
  })
})
