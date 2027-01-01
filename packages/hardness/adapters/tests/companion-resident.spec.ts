import { describe, it, expect } from 'vitest'
import { MemoryProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
import { ensureFinixResident, observeFinix, executeFinixResident, finixAttention, latestFinixObservation } from '../src/companion-resident.ts'
import type { HardnessService } from '@phoenix-ai/dsh-hardness'
const now = new Date('2026-11-27T12:00:00Z')
const hardness = { snapshot: () => ({ formatVersion: 1, capabilities: [{ id: 'fixture', status: 'broken', dependencies: [], version: '1.0' }], evidence: [] }) } as unknown as Pick<HardnessService, 'snapshot'>
describe('Finix resident', () => {
  it('deduplicates a durable system routine across startup and respects pause', async () => {
    const store = new MemoryProactivityStore()
    const executor = { execute: async () => ({ summary: 'ok' }) }
    const engine = new ProactivityEngine(store, executor)
    await ensureFinixResident(engine, now)
    await ensureFinixResident(engine, now)
    const rows = await engine.list()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.executionPolicy).toBe('companion-resident')
    await engine.pause(rows[0]!.id)
    const restarted = new ProactivityEngine(store, executor)
    await ensureFinixResident(restarted, now)
    expect(await restarted.list()).toHaveLength(1)
    expect((await restarted.list())[0]?.status).toBe('paused')
  })
  it('uses observed facts, prioritizes resource pressure, and never needs a model', () => {
    expect(observeFinix([], hardness, 4, now, { free: 5, total: 100 })).toMatchObject({ identity: 'finix', tools: 4, degraded: 1, next: 'resources' })
    expect(observeFinix([], hardness, 4, now, { free: 50, total: 100 }).next).toBe('verify')
  })
  it('persists a genuine observation and deduplicates the same alert across audits', async () => {
    const store = new MemoryProactivityStore()
    const engine: ProactivityEngine = new ProactivityEngine(store, {
      execute: async input => executeFinixResident(input, engine, hardness, 4),
    })
    await ensureFinixResident(engine, new Date(Date.now() - 1000))
    await engine.runDue(new Date())
    const rows = await engine.list()
    expect(latestFinixObservation(rows)?.observation.identity).toBe('finix')
    const alert = finixAttention(rows)[0]
    expect(alert?.revision).toBe(finixAttention(rows)[0]?.revision)
    expect(alert?.title).toContain('Finix')
    expect(alert?.detail).toContain('capacidad declarada degradada')
    expect(alert?.detail).not.toContain('0 casos fallidos')
    expect(latestFinixObservation(rows, new Date(Date.now() + 4 * 3600_000))).toBeUndefined()
  })
  it('keeps old and explicitly aborted failures in history without letting them block other notices', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
    const task = await engine.create({ title: 'Task', instruction: 'Inspect', runAt: now.toISOString(), createdBy: 'user', delivery: 'work' })
    const row = { phase: 'deliver' as const, scheduledFor: now.toISOString(), idempotencyKey: 'test', startedAt: now.toISOString(), status: 'failed' as const }
    const old = { ...task, status: 'failed' as const, history: [{ ...row,
      finishedAt: new Date(now.getTime() - 3 * 3600_000).toISOString(), error: 'provider unavailable' }] }
    const aborted = { ...task, status: 'failed' as const, history: [{ ...row, finishedAt: now.toISOString(), error: 'Finix [LOCAL_ABORTED] interrupted' }] }
    const failure = { ...task, status: 'failed' as const, history: [{ ...row, finishedAt: now.toISOString(), error: 'provider unavailable' }] }
    expect(observeFinix([old, aborted], hardness, 4, now, { free: 50, total: 100 })).toMatchObject({ failed: 0, next: 'verify' })
    expect(observeFinix([failure], hardness, 4, now, { free: 5, total: 100 }).next).toBe('resources')
    const observation = observeFinix([failure], hardness, 4, now, { free: 50, total: 100 })
    expect(observation).toMatchObject({ failed: 1, next: 'diagnose' })
    await ensureFinixResident(engine, now)
    const resident = (await engine.list()).find(item => item.executionPolicy === 'companion-resident')!
    const prior = { ...resident, history: [{ ...row,
      finishedAt: now.toISOString(), status: 'completed' as const, summary: JSON.stringify(observation) }] }
    expect(observeFinix([failure, prior], hardness, 4, now, { free: 50, total: 100 }).next).toBe('verify')
  })
  it('rotates all active categories, ignoring invalid and expired receipts', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
    await ensureFinixResident(engine, now)
    const resident = (await engine.list())[0]!
    const task = await engine.create({ title: 'Due', instruction: 'Inspect', runAt: now.toISOString(), createdBy: 'user', delivery: 'work' })
    const base = { phase: 'deliver' as const, scheduledFor: now.toISOString(), idempotencyKey: 'test',
      startedAt: now.toISOString(), finishedAt: now.toISOString(), status: 'completed' as const }
    const snapshot = observeFinix([], hardness, 4, now, { free: 5, total: 100 })
    const receipt = (next: string) => ({ ...base, summary: JSON.stringify({ ...snapshot, next }) })
    const history = [{ ...base, summary: '{' }, { ...base, summary: 'null' }, { ...base, summary: '{}' },
      { ...receipt('verify'), finishedAt: new Date(now.getTime() - 3 * 3600_000).toISOString() }, receipt('resources')]
    const observed = { ...resident, history }
    expect(observeFinix([task, observed], hardness, 4, now, { free: 5, total: 100 }).next).toBe('verify')
    const reviewed = { ...resident, history: [...history, receipt('verify')] }
    expect(observeFinix([task, reviewed], hardness, 4, now, { free: 5, total: 100 }).next).toBe('review-due')
    const quiet = { ...resident, history: [...reviewed.history, receipt('review-due')] }
    expect(observeFinix([task, quiet], hardness, 4, now, { free: 5, total: 100 }).next).toBe('observe')
  })
  it('rejects a user-created resident policy', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
    await expect(engine.create({ title: 'fake', instruction: 'fake', runAt: now.toISOString(), createdBy: 'user', delivery: 'work', executionPolicy: 'companion-resident' })).rejects.toThrow()
  })
})

describe('Finix resident inventory continuity', () => {
  const period = 30 * 60_000
  const inventoryAtlas = (count: number) => ({
    snapshot: () => ({ formatVersion: 1, capabilities: Array.from({ length: count }, (_, i) => ({
      id: 'fixture-' + String(i), version: '1.0', status: 'verified', dependencies: [],
    })), evidence: [] }),
  }) as unknown as Pick<HardnessService, 'snapshot'>

  it('treats a partial startup as unconfirmed, recovers silently, and flags only a persistent inventory change', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
    await ensureFinixResident(engine, now)
    const resident = (await engine.list())[0]!
    const at = (n: number) => new Date(now.getTime() + n * period)
    const healthy = observeFinix([], inventoryAtlas(955), 802, at(0), { free: 50, total: 100 })
    const row = (observation: ReturnType<typeof observeFinix>, n: number) => ({
      phase: 'deliver' as const, scheduledFor: at(n).toISOString(), idempotencyKey: 'inventory-' + String(n),
      startedAt: at(n).toISOString(), finishedAt: at(n).toISOString(), status: 'completed' as const, summary: JSON.stringify(observation),
    })
    const baseline = { ...resident, history: [row(healthy, 0)] }
    const drop = observeFinix([baseline], inventoryAtlas(406), 253, at(1), { free: 50, total: 100 })
    expect(drop).toMatchObject({ next: 'observe', inventory: { state: 'partial', baselineTools: 802, baselineCapabilities: 955, consecutive: 1 } })
    const first = { ...baseline, history: [...baseline.history, row(drop, 1)] }
    expect(finixAttention([first], at(1))).toEqual([])
    const recovered = observeFinix([first], inventoryAtlas(955), 802, at(2), { free: 50, total: 100 })
    expect(recovered.inventory).toBeUndefined()
    expect(recovered.next).toBe('observe')
    const stillReduced = observeFinix([first], inventoryAtlas(406), 253, at(2), { free: 50, total: 100 })
    expect(stillReduced).toMatchObject({ next: 'verify', inventory: { state: 'reduced', baselineTools: 802, baselineCapabilities: 955, consecutive: 2 } })
    const second = { ...first, history: [...first.history, row(stillReduced, 2)] }
    const finding = finixAttention([second], at(2))[0]
    expect(finding?.detail).toContain('802')
    expect(finding?.detail).toContain('253')
    expect(finding?.detail).toContain('955')
    expect(finding?.detail).toContain('406')
    expect(finding?.detail).not.toContain('0 capacidades')
    expect(observeFinix([second], inventoryAtlas(406), 253, at(3), { free: 50, total: 100 }).next).toBe('observe')
    expect(observeFinix([second], inventoryAtlas(405), 257, at(3), { free: 50, total: 100 }).next).toBe('observe')
    const restored = { ...second, history: [...second.history, row(recovered, 3)] }
    const anotherDrop = observeFinix([restored], inventoryAtlas(406), 253, at(4), { free: 50, total: 100 })
    const anotherFirst = { ...restored, history: [...restored.history, row(anotherDrop, 4)] }
    const anotherReduced = observeFinix([anotherFirst], inventoryAtlas(406), 253, at(5), { free: 50, total: 100 })
    const anotherSecond = { ...anotherFirst, history: [...anotherFirst.history, row(anotherReduced, 5)] }
    expect(finixAttention([anotherSecond], at(5))[0]?.revision).not.toBe(finding?.revision)
    expect(observeFinix([baseline], inventoryAtlas(955), 795, at(1), { free: 50, total: 100 }).inventory).toBeUndefined()
    expect(observeFinix([baseline], inventoryAtlas(406), 253, at(6), { free: 50, total: 100 }).inventory).toBeUndefined()
  })

  it('never republishes arbitrary historical fields or future clock observations', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
    await ensureFinixResident(engine, now)
    const task = (await engine.list())[0]!
    const clean = observeFinix([], inventoryAtlas(955), 802, now, { free: 50, total: 100 })
    const row = { phase: 'deliver' as const, scheduledFor: now.toISOString(), idempotencyKey: 'inventory-test',
      startedAt: now.toISOString(), finishedAt: now.toISOString(), status: 'completed' as const,
      summary: JSON.stringify({ ...clean, unexpectedPrivateField: 'DO_NOT_EXPORT' }) }
    const stored = { ...task, history: [row] }
    const result = latestFinixObservation([stored], now)
    expect(result?.observation).toEqual(clean)
    expect(JSON.stringify(result?.observation)).not.toContain('DO_NOT_EXPORT')
    const future = { ...row, finishedAt: new Date(now.getTime() + 1).toISOString() }
    expect(latestFinixObservation([{ ...stored, history: [future] }], now)).toBeUndefined()
    expect(latestFinixObservation([{ ...stored, history: [{ ...row, finishedAt: 'not-a-date' }] }], now)).toBeUndefined()
  })
})

it('atomically deduplicates concurrent resident startup and never revives a cancelled routine', async () => {
  const store = new MemoryProactivityStore()
  const engine = new ProactivityEngine(store, { execute: async () => ({ summary: 'ok' }) })
  await Promise.all(Array.from({ length: 8 }, () => ensureFinixResident(engine, now)))
  const rows = await engine.list()
  expect(rows).toHaveLength(1)
  const original = rows[0]!
  await engine.cancel(original.id)
  const cold = new ProactivityEngine(store, { execute: async () => ({ summary: 'ok' }) })
  await Promise.all(Array.from({ length: 5 }, () => ensureFinixResident(cold, now)))
  expect(await cold.list()).toMatchObject([{ id: original.id, status: 'cancelled' }])
})
