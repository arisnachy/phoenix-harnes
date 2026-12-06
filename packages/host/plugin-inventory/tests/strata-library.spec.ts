import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { invalidateStrataLibrary, parseStrataLibrary, searchStrataLibrary } from '../src/local-model/strata-library.ts'

const { discoverStrata, ensureStrataControl, refreshStrataFeedIfDue, cacheStat, cacheRead, spawnStrata } = vi.hoisted(() => ({
  discoverStrata: vi.fn<() => { root: string; python: string; installRoot: string }>(() => { throw new Error('Strata is not installed') }),
  ensureStrataControl: vi.fn(() => Promise.resolve()),
  refreshStrataFeedIfDue: vi.fn(),
  cacheStat: vi.fn<() => Promise<{ size: number }>>(() => Promise.reject(new Error('No cached catalog in the test'))),
  cacheRead: vi.fn<() => Promise<string>>(),
  spawnStrata: vi.fn(),
}))

vi.mock('../src/local-model/strata-manager.ts', () => ({
  discoverStrata, ensureStrataControl, refreshStrataFeedIfDue, controlEnv: vi.fn(),
}))
vi.mock('node:child_process', () => ({ spawn: spawnStrata }))
vi.mock('node:fs/promises', async (load) => ({
  ...await load<typeof import('node:fs/promises')>(),
  stat: cacheStat,
  readFile: cacheRead,
  mkdir: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
  rm: vi.fn(async () => {}),
  writeFile: vi.fn(async () => {}),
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

it('drops live compatibility and install claims when a warm catalog can no longer be verified', async () => {
  invalidateStrataLibrary()
  discoverStrata.mockReturnValueOnce({ root: '/mock-strata', python: '/mock-python', installRoot: '/mock-install' })
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
  })
  spawnStrata.mockReturnValueOnce(child)
  const freshPromise = searchStrataLibrary('fixture')
  child.stdout.write(JSON.stringify({ id: 1, result: { serverInfo: { name: 'strata' } } }) + '\n')
  child.stdout.write(JSON.stringify({ id: 2, result: { structuredContent: { families: [{
    title: 'Fixture', sizes: [{ id: 'warm-q4', model: 'Q4', download_gb: 6, memory_gb: 7,
      on_this_pc: 'fits', installed: true, update_available: true }],
  }] } } }) + '\n')
  const fresh = await freshPromise
  expect(fresh.entries[0]).toMatchObject({ fit: 'fits', installId: 'strata:warm-q4', strataInstalled: true, strataUpdate: true })
  const time = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(fresh.fetchedAt) + 300_001)
  try {
    const stale = await searchStrataLibrary('fixture')
    expect(stale).toMatchObject({ stale: true, entries: [{ downloadGb: 6, memoryGb: 7 }] })
    for (const field of ['fit', 'installId', 'strataInstalled', 'strataUpdate']) {
      expect(stale.entries[0]).not.toHaveProperty(field)
    }
    expect(fresh.entries[0]?.fit).toBe('fits')
  } finally {
    time.mockRestore()
    invalidateStrataLibrary()
  }
})
