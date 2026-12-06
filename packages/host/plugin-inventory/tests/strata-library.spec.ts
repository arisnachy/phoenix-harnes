import { describe, expect, it, vi } from 'vitest'
import { parseStrataLibrary, searchStrataLibrary } from '../src/local-model/strata-library.ts'

const { discoverStrata, ensureStrataControl, refreshStrataFeedIfDue, cacheStat, cacheRead } = vi.hoisted(() => ({
  discoverStrata: vi.fn(() => { throw new Error('Strata is not installed') }),
  ensureStrataControl: vi.fn(() => Promise.resolve()),
  refreshStrataFeedIfDue: vi.fn(),
  cacheStat: vi.fn<() => Promise<{ size: number }>>(() => Promise.reject(new Error('No cached catalog in the test'))),
  cacheRead: vi.fn<() => Promise<string>>(),
}))

vi.mock('../src/local-model/strata-manager.ts', () => ({
  discoverStrata, ensureStrataControl, refreshStrataFeedIfDue, controlEnv: vi.fn(),
}))
vi.mock('node:fs/promises', async (load) => ({
  ...await load<typeof import('node:fs/promises')>(),
  stat: cacheStat,
  readFile: cacheRead,
}))

it('does not install or update a terminal just to inspect the Strata catalog', async () => {
  await expect(searchStrataLibrary('test')).rejects.toThrow('Strata is not installed')
  expect(discoverStrata).toHaveBeenCalledOnce()
  expect(ensureStrataControl).not.toHaveBeenCalled()
  expect(refreshStrataFeedIfDue).not.toHaveBeenCalled()
})

describe('Strata official model catalog', () => {
  it('loads arbitrary new variants without hardcoding models or importing into Ollama', () => {
    const entries = parseStrataLibrary({families:[{title:'New upstream family',sizes:[
      {id:'future-q4',model:'Q4',installed:true,download_gb:12,memory_gb:10,on_this_pc:'fits',update_available:true},
      {id:'retired',model:'Old',offered:false},
      {id:'old-installed',model:'Old installed',offered:false,installed:true},
      {id:'../bad',model:'Bad'}]}]})
    expect(entries.map(x => x.strataId)).toEqual(['future-q4','old-installed'])
    expect(entries[0]).toMatchObject({strataInstalled:true,strataUpdate:true,downloadGb:12,memoryGb:10,fit:'fits'})
    expect(entries[0]?.installId).toBe('strata:future-q4')
    expect(entries[1]?.installId).toBeUndefined()
    expect(entries[1]?.strataOffered).toBe(false)
  })
  it('rejects malformed catalogs', () => expect(() => parseStrataLibrary({})).toThrow())
})

it('can show stale size estimates without a terminal, but exposes no install action or current fit claim', async () => {
  cacheStat.mockResolvedValueOnce({ size: 200 })
  cacheRead.mockResolvedValueOnce(JSON.stringify({
    fetchedAt: '2026-01-01T00:00:00.000Z',
    entries: [{ name: 'Catalog fixture', strataId: 'fixture-q4', downloadGb: 8, memoryGb: 10, fit: 'fits', installId: 'strata:fixture-q4' }],
  }))
  const result = await searchStrataLibrary('fixture')
  expect(result).toMatchObject({
    stale: true,
    entries: [{ strataId: 'fixture-q4', downloadGb: 8, memoryGb: 10 }],
  })
  expect(result.entries[0]).not.toHaveProperty('fit')
  expect(result.entries[0]).not.toHaveProperty('installId')
  expect(ensureStrataControl).not.toHaveBeenCalled()
  expect(refreshStrataFeedIfDue).not.toHaveBeenCalled()
})
