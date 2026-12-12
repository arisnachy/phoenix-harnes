import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { turnCache } from './phoenix-turn-cache.mjs'

test('only restores intact checkpoints for this runtime across restarts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'turn-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cache = await turnCache(dir, 'model-a', 50)
  const save = async filename => {
    await writeFile(join(dir, filename), 'data')
    return { n_saved: 2, n_written: 4 }
  }
  await cache.save([1,2], save, true, true)
  await cache.save([1,3], save)
  assert.equal((await turnCache(dir, 'model-b', 50)).entries.length, 0)
  const restored = await turnCache(dir, 'model-a', 50)
  assert.equal(restored.entries.length, 2)
  const entry = restored.entries.find(candidate => candidate.prefix[1] === 3)
  assert.equal(await restored.valid(entry), true)
  await writeFile(join(dir, entry.filename), 'oops')
  assert.equal(await restored.valid(entry), false)
  assert.equal(await restored.valid({ ...restored.entries.find(candidate => candidate.prefix[1] === 2), prefix: [5,6] }), false)
  for (const n of [4,5,6]) await cache.save([1,n], save, true)
  assert.deepEqual(cache.entries.map(e => e.prefix[1]), [6,5,2])
})
