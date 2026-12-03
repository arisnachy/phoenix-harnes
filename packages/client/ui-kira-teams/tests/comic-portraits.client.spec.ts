import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { KIRA_AGENT_PORTRAITS } from '../src/client/KiraAgentPortraits.ts'
import { KIRA_PORTRAIT_SHEET } from '../src/client/KiraPortraitSheet.ts'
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

function expectWebpContainer(bytes: Buffer): void {
  expect(bytes.length).toBeGreaterThan(12)
  expect(bytes.toString('ascii', 0, 4)).toBe('RIFF')
  expect(bytes.readUInt32LE(4) + 8).toBe(bytes.length)
  expect(bytes.toString('ascii', 8, 12)).toBe('WEBP')
}

describe('approved standalone KIRA portrait assets', () => {
  it('preserves every original identity in sheet order with distinct complete WebP assets', () => {
    expect(Object.keys(KIRA_AGENT_PORTRAITS)).toEqual([
      'vortice', 'aurora', 'atlas', 'nova', 'lumen',
      'helix', 'prisma', 'orion', 'vega', 'eclipse',
      'argo', 'solaria', 'nexo', 'astra', 'lyra',
      'zenith', 'cobalto', 'quasar', 'senda', 'orbita',
    ])
    const distinct = new Set<string>()
    const prefix = 'data:image/webp;base64,'
    for (const asset of Object.values(KIRA_AGENT_PORTRAITS)) {
      expect(asset.startsWith(prefix)).toBe(true)
      const bytes = Buffer.from(asset.slice(prefix.length), 'base64')
      expectWebpContainer(bytes)
      distinct.add(bytes.toString('base64'))
    }
    expect(distinct.size).toBe(20)
  })

  it('ships a complete WebP with the original 5-by-4 sheet dimensions', () => {
    const bytes = readFileSync(join(process.cwd(), 'apps/web/public', KIRA_PORTRAIT_SHEET))
    expectWebpContainer(bytes)
    expect(bytes.length).toBeGreaterThan(30)
    expect(bytes.toString('ascii', 12, 16)).toBe('VP8 ')
    expect(bytes.readUInt32LE(16) + 20 + (bytes.readUInt32LE(16) % 2)).toBe(bytes.length)
    expect(bytes.subarray(23, 26)).toEqual(Buffer.from([0x9d, 0x01, 0x2a]))
    expect([bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff]).toEqual([400, 320])
  })
})
