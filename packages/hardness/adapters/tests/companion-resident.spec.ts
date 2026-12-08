import { describe, it, expect } from 'vitest'
import { MemoryProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
import { ensureFinixResident, observeFinix, executeFinixResident, finixAttention, latestFinixObservation } from '../src/companion-resident.ts'
import type { HardnessService } from '@phoenix-ai/dsh-hardness'
const now = new Date('2026-11-27T12:00:00Z')
const hardness = { snapshot: () => ({ capabilities: [{ status: 'broken' }] }) } as unknown as Pick<HardnessService, 'snapshot'>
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
    expect(latestFinixObservation(rows, new Date(Date.now() + 4 * 3600_000))).toBeUndefined()
  })
  it.each(['normal', 'unknown', 'pressure'])('does not alert without matching memory evidence (%s)', async (memory) => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
    await ensureFinixResident(engine, now)
    const resident = (await engine.list())[0]
    if (resident === undefined) throw new Error('Missing Finix resident')
    const summary = JSON.stringify({
      ...observeFinix([], hardness, 4, now, { free: 5, total: 100 }), memory,
    })
    const tasks = [{ ...resident, history: [{
      status: 'completed' as const, phase: 'deliver' as const, idempotencyKey: 'memory-receipt',
      scheduledFor: now.toISOString(), startedAt: now.toISOString(), finishedAt: now.toISOString(), summary,
    }] }]
    expect(finixAttention(tasks, now)).toHaveLength(memory === 'pressure' ? 1 : 0)
  })
  it.each([
    ['not a timestamp', false], ['2026-11-27T12:00:01Z', false],
    ['2026-11-27T09:00:00Z', false], ['2026-11-27T11:59:59Z', true], [now.toISOString(), true],
  ])('only uses observations with a valid recent completion time (%s)', async (finishedAt, accepted) => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
    await ensureFinixResident(engine, now)
    const resident = (await engine.list())[0]
    if (resident === undefined) throw new Error('Missing Finix resident')
    const tasks = [{ ...resident, history: [{
      status: 'completed' as const, phase: 'deliver' as const, idempotencyKey: 'time-receipt',
      scheduledFor: now.toISOString(), startedAt: now.toISOString(), finishedAt,
      summary: JSON.stringify(observeFinix([], hardness, 4, now, { free: 5, total: 100 })),
    }] }]
    expect(latestFinixObservation(tasks, now) !== undefined).toBe(accepted)
    expect(finixAttention(tasks, now)).toHaveLength(accepted ? 1 : 0)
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
