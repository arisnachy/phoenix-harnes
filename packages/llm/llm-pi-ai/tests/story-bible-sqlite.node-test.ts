import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test as it } from 'node:test'
import assert from 'node:assert/strict'
import { recordStoryCheckpoint, readStoryBible, recordStoryDraft, recordStoryObservation } from '../src/story-bible-sqlite.ts'

const episode = {
  seriesId: 'aventura', episode: 1, draft: { scenes: ['Ana camina', 'Ana descansa'], dialogue: ['', 'Hola'] },
  cast: 'Ana', completed: 0, published: false, artifact: 'test.mp4',
}
const sourceSha = 'a'.repeat(64)
const draft = {
  entities: [{ id: 'ana', kind: 'character' as const, name: 'Ana' },
    { id: 'llave', kind: 'prop' as const, name: 'Llave' }],
  beats: [{ id: 'beat-a', shot: 1, storyTime: 50, presentation: 1 },
    { id: 'beat-b', shot: 2, storyTime: 20, presentation: 2 }],
  versions: [{ entityId: 'ana', attribute: 'wardrobe' as const, storyTime: 20, value: 'blue' }],
  facts: [{ id: 'secret', text: 'The key opens the gate', knownBy: ['ana'], storyTime: 50 }],
  obligations: [{ id: 'mystery', setup: 'The lost key', resolution: null }],
}

it('reopens real SQLite with exact draft revision/checkpoint, no canon from completed counters', async () => {
  const root = await mkdtemp(join(tmpdir(), 'story-bible-'))
  try {
    await recordStoryCheckpoint(root, episode)
    const first = await readStoryBible(root, episode.seriesId)
    assert.deepEqual(first?.episodes.map(({ completed, revision, status }) => ({ completed, revision, status })), [{ completed: 0, revision: 1, status: 'draft' }])
    await recordStoryCheckpoint(root, { ...episode, completed: 2, published: true })
    const next = await readStoryBible(root, episode.seriesId)
    assert.deepEqual(next?.episodes.map(({ completed, revision, status }) => ({ completed, revision, status })), [{ completed: 2, revision: 1, status: 'rendered-unreviewed' }])
    assert.deepEqual(next?.observations, [])
    await assert.rejects(readStoryBible(root, 'different'), /project/i)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('retains draft history, separates story time from presentation, and rejects stale or invalid references atomically', async () => {
  const root = await mkdtemp(join(tmpdir(), 'story-bible-'))
  try {
    await recordStoryCheckpoint(root, episode)
    const first = await readStoryBible(root, episode.seriesId)
    const revisionSha = first?.episodes[0]?.revisionSha ?? ''
    await recordStoryDraft(root, episode.seriesId, 1, revisionSha, draft)
    const before = await readStoryBible(root, episode.seriesId)
    assert.deepEqual(before?.drafts[0]?.story, draft)
    await assert.rejects(recordStoryDraft(root, episode.seriesId, 1, revisionSha, {
      ...draft, facts: [{ ...draft.facts[0], id: 'secret', text: 'wrong', knownBy: ['missing'], storyTime: 50 }],
    }))
    assert.deepEqual(await readStoryBible(root, episode.seriesId), before)
    await recordStoryCheckpoint(root, { ...episode, draft: { ...episode.draft, scenes: ['New scene', 'Ana descansa'] } })
    assert.equal((await readStoryBible(root, episode.seriesId))?.episodes[0]?.revision, 2)
    await assert.rejects(recordStoryDraft(root, episode.seriesId, 1, revisionSha, draft), /revision/i)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('keeps observed and rejected evidence separate without declaring canon', async () => {
  const root = await mkdtemp(join(tmpdir(), 'story-bible-'))
  try {
    await recordStoryCheckpoint(root, episode)
    const revisionSha = (await readStoryBible(root, episode.seriesId))?.episodes[0]?.revisionSha ?? ''
    const evidence = { episode: 1, shot: 1, revisionSha, candidateSha: sourceSha, receiptSha: 'b'.repeat(64),
      status: 'rejected' as const, storyTime: 20, presentation: 1, observation: { wardrobe: 'red' } }
    await recordStoryObservation(root, episode.seriesId, evidence)
    const state = await readStoryBible(root, episode.seriesId)
    assert.deepEqual(state?.observations[0], evidence)
    assert.deepEqual(state?.approvedObservations, [])
    await assert.rejects(recordStoryObservation(root, episode.seriesId, {
      ...evidence, status: 'approved',
    } as never), /status/i)
    assert.deepEqual(await readStoryBible(root, episode.seriesId), state)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('atomically includes authored story in the same episode revision and exposes only planned context', async () => {
  const root = await mkdtemp(join(tmpdir(), 'story-bible-'))
  try {
    const { parseStoryDraft, readStoryContext } = await import('../src/story-bible-sqlite.ts')
    const planned = parseStoryDraft(draft, 2)
    await recordStoryCheckpoint(root, { ...episode, draft: { ...episode.draft, storyDraft: planned } })
    const context = await readStoryContext(root, episode.seriesId, 1)
    assert.deepEqual(context?.story, planned)
    assert.equal(context?.status, 'draft')
    assert.equal(context?.source, 'planned-not-observed')
    assert.equal(context?.truncated, false)
    assert.throws(() => parseStoryDraft({ ...draft, independentlyApproved: true }, 2))
    assert.throws(() => parseStoryDraft({ ...draft, beats: [{ id:'outside', shot:3, storyTime:0, presentation:1 }] }, 2))
    const before = await readStoryBible(root, episode.seriesId)
    await assert.rejects(recordStoryCheckpoint(root, { ...episode, draft: { ...episode.draft,
      storyDraft: { ...draft, beats: [{ id:'outside', shot:3, storyTime:0, presentation:1 }] },
    } }))
    assert.deepEqual(await readStoryBible(root, episode.seriesId), before)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('migrates the unversioned database monotonically and refuses future schema without writing', async () => {
  const root = await mkdtemp(join(tmpdir(),'story-bible-'))
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const { readStoryContext } = await import('../src/story-bible-sqlite.ts')
    await recordStoryCheckpoint(root,episode)
    const file = join(root,'story-bible.sqlite')
    const db = new DatabaseSync(file)
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version,1)
    db.exec('PRAGMA user_version=0')
    db.close()
    assert.equal((await readStoryContext(root,episode.seriesId,1))?.completed,0)
    await recordStoryCheckpoint(root,episode)
    const reopened = new DatabaseSync(file)
    assert.equal(reopened.prepare('PRAGMA user_version').get()?.user_version,1)
    reopened.exec('PRAGMA user_version=2')
    reopened.close()
    await assert.rejects(recordStoryCheckpoint(root,episode),/Unsupported story schema/)
    await assert.rejects(readStoryContext(root,episode.seriesId,1),/Unsupported story schema/)
    const future = new DatabaseSync(file)
    assert.equal(future.prepare('PRAGMA user_version').get()?.user_version,2)
    future.close()
  } finally { await rm(root,{ recursive:true,force:true }) }
})
