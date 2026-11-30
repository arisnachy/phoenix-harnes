import { describe, expect, it } from 'vitest'
import { bundledComicPortrait } from '../src/client/KiraComicPortraits.ts'
import { LIVING_TEAM_KINDS } from '../src/client/team-customization.ts'
import { portraitSrcForKind } from '../src/client/ModelActivityAvatar.tsx'

describe('bundled comic portraits', () => {
  it('provides all 21 distinct local portraits in canonical order', () => {
    expect(LIVING_TEAM_KINDS[0]).toBe('kira')
    const sources = LIVING_TEAM_KINDS.map(bundledComicPortrait)
    expect(sources).toHaveLength(21)
    expect(new Set(sources).size).toBe(21)
    for (const src of sources) {
      expect(src).toMatch(/^data:image\/svg\+xml;charset=utf-8,/)
      expect(decodeURIComponent(src.split(',')[1] ?? '')).toContain('viewBox="0 0 100 100"')
    }
  })
  it('uses comic variants without replacing classic portraits or aliases', () => {
    for (const kind of LIVING_TEAM_KINDS) {
      expect(portraitSrcForKind(kind, 'comic')).toBe(bundledComicPortrait(kind))
      expect(portraitSrcForKind(kind)).not.toBe(bundledComicPortrait(kind))
    }
    expect(portraitSrcForKind('sol', 'comic')).toBe(bundledComicPortrait('solaria'))
    expect(portraitSrcForKind('luna', 'comic')).toBe(bundledComicPortrait('eclipse'))
  })
})
