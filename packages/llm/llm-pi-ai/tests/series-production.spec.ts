import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, it } from 'vitest'
import { advanceSeriesProduction, type PreparedShotReferences, type ProductionAsset, runPreparedSeriesShot } from '../src/series-production.ts'

const plan = {
  characters: [{ id: 'elena', name: 'Elena', direction: 'Green coat', voice: 'Dominican adult' }],
  locations: [{ id: 'tower', direction: 'Outside the tower' }, { id: 'hall', direction: 'Inside the hall' }],
  shots: [{ characters: ['elena'], location: 'tower' }, { characters: [], location: 'hall' }],
}
const signal = new AbortController().signal
function fakePng(index: number) {
  const png = Buffer.alloc(57)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(png)
  png.write('IHDR', 12)
  png.writeUInt32BE(2, 16)
  png.writeUInt32BE(2, 20)
  png.writeUInt8(index, 32)
  png.write('IEND', 49)
  return png
}

it('resumes one Qwen asset per lease and never sends the model sheet as a shot identity', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'series-production-'))
  const seen: ProductionAsset[] = []
  const render = async (asset: ProductionAsset) => { seen.push(asset); return fakePng(seen.length) }
  try {
    expect(await advanceSeriesProduction(workspace, 'aurora', plan, render, signal)).toMatchObject({ ready: false, completed: 1, total: 4 })
    for (let i = 2; i <= 3; i++) {
      expect(await advanceSeriesProduction(workspace, 'aurora', undefined, render, signal)).toMatchObject({ ready: false, completed: i })
    }
    const ready = await advanceSeriesProduction(workspace, 'aurora', undefined, render, signal)
    expect(seen.map(x => x.purpose)).toEqual(['turnaround', 'portrait', 'location', 'location'])
    expect(seen[1]?.source).toEqual(fakePng(1))
    expect(ready.shots).toEqual([
      { characters: [{ id: 'elena', png: fakePng(2) }], location: { id: 'tower', png: fakePng(3) } },
      { characters: [], location: { id: 'hall', png: fakePng(4) } },
    ])
    expect(await advanceSeriesProduction(workspace, 'aurora', plan, render, signal)).toEqual(ready)
    expect(seen).toHaveLength(4)
    await writeFile(join(workspace, '.artifacts', 'series', 'show-aurora', 'production-v1', 'portrait-elena.png'), fakePng(8))
    await expect(advanceSeriesProduction(workspace, 'aurora', undefined, render, signal)).rejects.toThrow(/cambió/)
    expect(seen).toHaveLength(4)
  } finally { await rm(workspace, { recursive: true, force: true }) }
})

it('does not call Qwen for invalid plans or when the previous request was cancelled', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'series-production-reject-'))
  const render = async () => { throw Error('unexpected Qwen') }
  try {
    const invalid = { ...plan, shots: [{ characters: [], location: 'missing' }] }
    await expect(advanceSeriesProduction(workspace, 'aurora', invalid, render, signal)).rejects.toThrow(/toma/)
    const cancel = new AbortController()
    cancel.abort(Error('cancelled'))
    await expect(advanceSeriesProduction(workspace, 'aurora', plan, render, cancel.signal)).rejects.toThrow('cancelled')
  } finally { await rm(workspace, { recursive: true, force: true }) }
})

it('runs H3 only after verified Qwen references and caps total distinct input images at two', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'series-production-h3-'))
  let drawn = 0
  let renderCalls = 0
  const renderer = {
    supportsSeparateIdentityAndLocation: true,
    draw: async () => fakePng(++drawn),
    render: async (selected: PreparedShotReferences) => {
      renderCalls++
      expect(selected.characters).toEqual([{ id: 'elena', png: fakePng(2) }])
      expect(selected.location).toEqual({ id: 'tower', png: fakePng(3) })
      return 'stub H3'
    },
  }
  try {
    await expect(runPreparedSeriesShot(workspace, 'aurora', { shot: 0, requested: plan,
      renderer: { ...renderer, supportsSeparateIdentityAndLocation: false },
    }, signal)).rejects.toThrow(/no confirma/)
    expect(drawn).toBe(0)
    for (let i = 1; i <= 3; i++) {
      expect(await runPreparedSeriesShot(workspace, 'aurora',
        { shot: 0, renderer, ...(i === 1 ? { requested: plan } : {}) }, signal))
        .toMatchObject({ stage: 'references', completed: i })
    }
    expect(renderCalls).toBe(0)
    expect(await runPreparedSeriesShot(workspace, 'aurora', { shot: 0, renderer }, signal))
      .toEqual({ stage: 'rendered', value: 'stub H3' })
    expect(drawn).toBe(4)
    expect(renderCalls).toBe(1)
  } finally { await rm(workspace, { recursive: true, force: true }) }
})
