import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CognitiveMemoryLedger, compactCognitiveLedger } from '../src/cognitive.ts'
import type { CognitiveMemoryInput } from '../src/cognitive.ts'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

function input(overrides: Partial<CognitiveMemoryInput> = {}): CognitiveMemoryInput {
  return {
    sessionId: 'session-1',
    eventSeq: 1,
    kind: 'preference',
    layers: ['autobiographical', 'semantic', 'temporal', 'associative'],
    content: 'The user prefers concise answers.',
    summary: 'User prefers concise answers.',
    sourceEventType: 'user/message',
    occurredAt: 100,
    projectId: 'phoenix',
    subject: 'user.preference.response_style',
    value: 'short',
    entities: [{ type: 'concept', value: 'concise', normalized: 'concise' }],
    confidence: 0.95,
    importance: 0.95,
    ...overrides,
  }
}

async function ledger(): Promise<CognitiveMemoryLedger> {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-cognitive-'))
  roots.push(root)
  const value = new CognitiveMemoryLedger(join(root, 'cognitive.jsonl'))
  await value.load()
  return value
}

describe('CognitiveMemoryLedger', () => {
  it('keeps every canonical event and restores provenance after restart', async () => {
    const first = await ledger()
    const preference = await first.remember(input())
    await first.remember(input({
      sessionId: 'session-2',
      eventSeq: 2,
      kind: 'event',
      layers: ['autobiographical', 'episodic', 'temporal'],
      content: 'A later task completed after the sandbox was used.',
      summary: 'A later task completed after the sandbox was used.',
      sourceEventType: 'turn/end',
      occurredAt: 200,
      entities: [{ type: 'concept', value: 'sandbox', normalized: 'sandbox' }],
    }))

    const restored = new CognitiveMemoryLedger(first.path)
    await restored.load()
    expect(restored.allRecords()).toHaveLength(2)
    expect(restored.allRecords().map(record => record.provenance.sourceUri)).toEqual([
      `session:${preference.sessionId}#event:1`,
      'session:session-2#event:2',
    ])
    expect(restored.search({ query: 'short answers', projectId: 'phoenix' })[0]?.record.id).toBe(preference.id)
    expect(restored.search({ query: 'sandbox', projectId: 'other' })).toEqual([])
    expect(restored.timeline({ projectId: 'phoenix', from: 150, to: 250 })[0]?.eventSeq).toBe(2)
    expect((await readFile(restored.path, 'utf8')).trim().split('\n')).toHaveLength(2)
  })

  it('preserves contradictions as history and supersedes only the active value', async () => {
    const value = await ledger()
    const concise = await value.remember(input())
    const detailed = await value.remember(input({
      eventSeq: 2,
      content: 'The user prefers detailed answers.',
      summary: 'User prefers detailed answers.',
      occurredAt: 200,
      value: 'long',
      entities: [{ type: 'concept', value: 'detailed', normalized: 'detailed' }],
    }))

    expect(detailed.supersedes).toBe(concise.id)
    expect(value.history('user.preference.response_style', 'phoenix').map(record => record.status)).toEqual(['superseded', 'active'])
    expect(value.search({ query: 'answers', projectId: 'phoenix' }).map(hit => hit.record.id)).toEqual([detailed.id])
  })

  it('reinforces duplicate facts without duplicating source events and forgets only explicitly', async () => {
    const value = await ledger()
    const first = await value.remember(input())
    const duplicateSource = await value.remember(input())
    const repeatedFact = await value.remember(input({ sessionId: 'session-2', eventSeq: 4, occurredAt: 400 }))

    expect(duplicateSource.id).toBe(first.id)
    expect(repeatedFact.id).toBe(first.id)
    expect(value.allRecords()[0]?.frequency).toBe(2)
    expect(value.search({ query: 'concise', projectId: 'phoenix' })).toHaveLength(1)

    await value.forget(first.id)
    expect(value.search({ query: 'concise', projectId: 'phoenix' })).toEqual([])
    expect(value.allRecords()[0]?.status).toBe('forgotten')
  })

  it('forgets stale low-value episodes from automatic recall without deleting history', async () => {
    const value = await ledger()
    const day = 86_400_000
    const stale = await value.remember(input({
      sessionId: 'session-old',
      eventSeq: 1,
      kind: 'conversation',
      layers: ['episodic', 'temporal'],
      content: 'Incidental weather note from a long-finished conversation.',
      summary: 'Old incidental weather note.',
      subject: 'memory.incidental.weather',
      value: 'rain',
      occurredAt: 0,
      confidence: 0.55,
      importance: 0.15,
      entities: [{ type: 'concept', value: 'weather', normalized: 'weather' }],
    }))
    const identity = await value.remember(input({
      sessionId: 'session-identity',
      eventSeq: 2,
      content: 'The user identity name is Arisnachy.',
      summary: 'User identity name: Arisnachy.',
      subject: 'user.identity.name',
      value: 'Arisnachy',
      occurredAt: day,
      confidence: 0.99,
      importance: 0.99,
      entities: [{ type: 'person', value: 'Arisnachy', normalized: 'arisnachy' }],
    }))
    const pending = await value.remember(input({
      sessionId: 'session-now',
      eventSeq: 3,
      kind: 'pending',
      layers: ['episodic', 'prospective', 'temporal'],
      content: 'Phoenix stable promotion remains pending verification.',
      summary: 'Stable promotion pending verification.',
      subject: 'mission.phoenix.release',
      value: 'pending',
      occurredAt: day * 180,
      confidence: 0.9,
      importance: 0.7,
      entities: [{ type: 'mission', value: 'stable promotion', normalized: 'promotion stable' }],
    }))

    const automatic = value.recall({ projectId: 'phoenix', limit: 10 })
    const automaticIds = automatic.map(hit => hit.record.id)
    expect(automaticIds).not.toContain(stale.id)
    expect(automaticIds).toContain(identity.id)
    expect(automaticIds).toContain(pending.id)

    // Intelligent forgetting is retrieval suppression, not destructive erasure.
    expect(value.search({ query: 'weather', projectId: 'phoenix' })[0]?.record.id).toBe(stale.id)
    expect(value.allRecords().find(record => record.id === stale.id)?.status).toBe('active')
  })

  it('keeps automatic recall lexically relevant to the current task', async () => {
    const value = await ledger()
    const database = await value.remember(input({
      eventSeq: 10,
      kind: 'lesson',
      layers: ['episodic', 'procedural', 'temporal'],
      content: 'For the database migration, verify the schema before switching traffic.',
      summary: 'Database migration schema verification.',
      subject: 'lesson.database.migration',
      value: 'verify schema first',
      occurredAt: 1_000,
      confidence: 0.95,
      importance: 0.85,
      entities: [{ type: 'concept', value: 'database migration', normalized: 'database migration' }],
    }))
    await value.remember(input({
      eventSeq: 11,
      kind: 'lesson',
      layers: ['episodic', 'procedural', 'temporal'],
      content: 'For image export, preserve transparent backgrounds.',
      summary: 'Image export transparency.',
      subject: 'lesson.image.export',
      value: 'preserve transparency',
      occurredAt: 1_100,
      confidence: 0.95,
      importance: 0.85,
      entities: [{ type: 'concept', value: 'image export', normalized: 'export image' }],
    }))

    const recalled = value.recall({ query: 'database migration schema', projectId: 'phoenix', limit: 10 })
    expect(recalled.map(hit => hit.record.id)).toEqual([database.id])
  })

  it('does not inflate storage when reinforced events replay concurrently or after restart', async () => {
    const value = await ledger()
    const initial = await Promise.all(Array.from({ length: 12 }, () => value.remember(input())))
    expect(new Set(initial.map(record => record.id)).size).toBe(1)
    const repeated = input({ sessionId: 'session-2', eventSeq: 4, occurredAt: 400 })
    await Promise.all(Array.from({ length: 12 }, () => value.remember(repeated)))
    expect(value.allRecords()[0]?.frequency).toBe(2)
    const before = await readFile(value.path, 'utf8')
    expect(before.trim().split('\n')).toHaveLength(2)
    const restored = new CognitiveMemoryLedger(value.path)
    await restored.load()
    await restored.remember(repeated)
    expect(restored.allRecords()[0]?.frequency).toBe(2)
    expect(await readFile(value.path, 'utf8')).toBe(before)
    await restored.forget(initial[0]!.id)
    expect((await restored.remember(repeated)).status).toBe('forgotten')
  })

})

it('compacts only redundant chunk rows into a new file, preserves durable facts and tombstones, and stays idempotent after restart', async () => {
  const original = await ledger()
  const preferred = await original.remember(input())
  const { subject: _subject, value: _value, ...chunk } = input({
    eventSeq: 2, kind: 'event', layers: ['autobiographical', 'working', 'episodic', 'temporal'],
    sourceEventType: 'assistant/chunk', content: 'partial', summary: 'partial',
  })
  await original.remember(chunk)
  await original.forget(preferred.id)
  const before = await readFile(original.path)
  const destination = original.path + '.compact'
  const receipt = await compactCognitiveLedger(original.path, destination)
  expect(receipt.skippedChunks).toBe(1)
  expect(receipt.retainedRows).toBe(2)
  expect(receipt.destinationBytes).toBeLessThan(receipt.sourceBytes)
  expect(await readFile(original.path)).toEqual(before)
  await expect(compactCognitiveLedger(original.path, destination)).rejects.toThrow()
  const restored = new CognitiveMemoryLedger(destination)
  await restored.load()
  expect(restored.allRecords()).toHaveLength(1)
  expect(restored.allRecords()[0]?.status).toBe('forgotten')
  const sizeBeforeReplay = (await readFile(destination)).length
  await restored.remember(input())
  expect((await readFile(destination)).length).toBe(sizeBeforeReplay)
  const oldIndex = new CognitiveMemoryLedger(original.path)
  await oldIndex.load()
  expect(oldIndex.allRecords()).toHaveLength(1)
  expect(await readFile(original.path)).toEqual(before)
})

it('blocks writes after corrupted or oversized rows, and never overwrites a compaction destination', async () => {
  const original = await ledger()
  await original.remember(input())
  const corruption = (await readFile(original.path, 'utf8')) + 'x'.repeat(1024 * 1024 + 1)
  await writeFile(original.path, corruption)
  const restored = new CognitiveMemoryLedger(original.path)
  await expect(restored.load()).rejects.toThrow('exceeds size limit')
  expect(restored.allRecords()).toHaveLength(0)
  await expect(restored.remember(input())).rejects.toThrow('initial ledger load failed')
  const destination = original.path + '.compact'
  await expect(compactCognitiveLedger(original.path, destination)).rejects.toThrow()
  await expect(compactCognitiveLedger(original.path, destination)).rejects.toThrow()
  expect(await readFile(original.path, 'utf8')).toBe(corruption)
})
it('rejects a write that would exceed the cognitive storage budget without changing the index or its source checkpoint', async () => {
  const original = await ledger()
  const first = await original.remember(input())
  const before = await readFile(original.path)
  const limited = new CognitiveMemoryLedger(original.path, before.length + 20)
  await limited.load()
  await expect(limited.remember(input({ eventSeq: 2, subject: 'user.preference.other', value: 'new' }))).rejects.toThrow('storage limit')
  expect(await readFile(original.path)).toEqual(before)
  expect(limited.allRecords()).toHaveLength(1)
  expect((await limited.remember(input())).id).toBe(first.id)
  expect(await readFile(original.path)).toEqual(before)
})

it('never returns a warmed record outside its project or after forgetting and reloading', async () => {
  const db = await ledger()
  const record = await db.remember(input())
  const query = { query: 'concise', projectId: 'phoenix' }
  expect(db.recall(query)).toHaveLength(1)
  expect(db.recall({ ...query, projectId: 'other' })).toEqual([])
  await db.forget(record.id)
  expect(db.search(query)).toEqual([])
  await db.load()
  expect(db.recall(query)).toEqual([])
})

it('ranks usable evidence before the prompt limit without losing explicit history search or reviving deleted facts', async () => {
  const db = await ledger()
  const query = { query: 'concise', projectId: 'phoenix', promptOnly: true, limit: 1 }
  const preference = await db.remember(input())
  for (let i = 0; i < 16; i++) {
    const { subject: _subject, ...row } = input({
      kind: 'conversation', layers: ['episodic'], eventSeq: 10 + i, occurredAt: 200 + i,
      confidence: 1, importance: 1, sourceEventType: 'assistant/message',
    })
    await db.remember(row)
  }
  expect(db.recall(query)[0]?.record.id).toBe(preference.id)
  expect(db.search({ ...query, promptOnly: false })[0]?.record.kind).toBe('conversation')
  const corrected = await db.remember(input({
    eventSeq: 30, occurredAt: 400, value: 'long', summary: 'Detailed', content: 'Detailed',
  }))
  await db.remember(input({ eventSeq: 31, occurredAt: 300 }))
  const bySubject = { projectId: 'phoenix', promptOnly: true, subject: 'user.preference.response_style' }
  expect(db.recall(bySubject).map(h => h.record.id)).toEqual([corrected.id])
  await db.forget(corrected.id)
  await db.load()
  await db.remember(input({ eventSeq: 30, occurredAt: 400, subject: 'user.preference.general' }))
  expect(db.recall(bySubject)).toEqual([])
  expect(db.recall(query)).toEqual([])
})
