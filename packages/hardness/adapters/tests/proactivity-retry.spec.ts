import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
import { retryFailedProactivityTasks } from '../src/proactivity-runtime.ts'
import { ensureFinixResident } from '../src/companion-resident.ts'

describe('proactivity automatic retry', () => {
  afterEach(() => { vi.useRealTimers() })

  it('waits for exponential backoff, survives a recreated engine, and retries the same occurrence', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-13T16:00:00.000Z'))

    const store = new MemoryProactivityStore()
    const failed = new ProactivityEngine(store, {
      execute: async () => { throw new Error('temporary delivery failure') },
    }, { id: () => 'retryable' })
    await failed.create({
      title: 'Retryable reminder',
      instruction: 'Deliver the reminder.',
      runAt: '2026-09-13T15:00:00.000Z',
      createdBy: 'user',
    })
    await failed.runDue(new Date())
    expect((await failed.get('retryable'))?.status).toBe('failed')

    const execute = vi.fn(async () => ({ summary: 'delivered after restart' }))
    const restarted = new ProactivityEngine(store, { execute })

    vi.setSystemTime(new Date('2026-09-13T16:00:59.000Z'))
    expect(await retryFailedProactivityTasks(restarted, new Date(), {
      maxAttempts: 5,
      retryBaseMs: 60_000,
      retryMaxMs: 3_600_000,
    })).toBe(0)
    await restarted.runDue(new Date())
    expect(execute).not.toHaveBeenCalled()

    vi.setSystemTime(new Date('2026-09-13T16:01:00.000Z'))
    expect(await retryFailedProactivityTasks(restarted, new Date(), {
      maxAttempts: 5,
      retryBaseMs: 60_000,
      retryMaxMs: 3_600_000,
    })).toBe(1)
    await restarted.runDue(new Date())

    expect(execute).toHaveBeenCalledTimes(1)
    expect((await restarted.get('retryable'))?.status).toBe('completed')
  })

  it('stops retrying after the configured attempt ceiling', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-13T16:00:00.000Z'))

    const store = new MemoryProactivityStore()
    const engine = new ProactivityEngine(store, {
      execute: async () => { throw new Error('still failing') },
    }, { id: () => 'bounded' })
    await engine.create({
      title: 'Bounded retry',
      instruction: 'Run.',
      runAt: '2026-09-13T15:00:00.000Z',
      createdBy: 'harness',
    })
    await engine.runDue(new Date())

    vi.setSystemTime(new Date('2026-09-13T16:10:00.000Z'))
    expect(await retryFailedProactivityTasks(engine, new Date(), {
      maxAttempts: 1,
      retryBaseMs: 1_000,
      retryMaxMs: 60_000,
    })).toBe(0)
    expect((await engine.get('bounded'))?.status).toBe('failed')
  })
  it('preserves the exhausted resident failure but re-arms the next regular cycle after restart', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-01-01T04:00:00.000Z'))
    const store = new MemoryProactivityStore()
    const failed = new ProactivityEngine(store, {
      execute: async () => { throw new Error('local registry temporarily unavailable') },
    }, { id: () => 'resident' })
    await ensureFinixResident(failed, new Date())
    await failed.runDue(new Date())
    const before = await failed.get('resident')
    expect(before?.status).toBe('failed')
    const execute = vi.fn(async () => ({ summary: 'local observation' }))
    const restarted = new ProactivityEngine(store, { execute })
    const policy = { maxAttempts: 1, retryBaseMs: 1_000, retryMaxMs: 60_000 }
    vi.setSystemTime(new Date('2027-01-01T04:00:00.999Z'))
    expect(await retryFailedProactivityTasks(restarted, new Date(), policy)).toBe(0)
    vi.setSystemTime(new Date('2027-01-01T04:00:01.000Z'))
    expect(await retryFailedProactivityTasks(restarted, new Date(), policy)).toBe(1)
    expect(await restarted.get('resident')).toMatchObject({
      status: 'scheduled', nextRunAt: '2027-01-01T04:30:00.000Z', history: before?.history,
    })
    await ensureFinixResident(restarted, new Date())
    expect((await restarted.list()).filter(task => task.executionPolicy === 'companion-resident')).toHaveLength(1)
    await restarted.runDue(new Date())
    expect(execute).not.toHaveBeenCalled()
    const afterRestart = new ProactivityEngine(store, { execute })
    vi.setSystemTime(new Date('2027-01-01T04:30:00.000Z'))
    await afterRestart.runDue(new Date())
    expect(execute).toHaveBeenCalledOnce()
    expect(await afterRestart.get('resident')).toMatchObject({
      status: 'scheduled', nextRunAt: '2027-01-01T05:00:00.000Z',
      history: [{ status: 'failed' }, { status: 'completed', scheduledFor: '2027-01-01T04:30:00.000Z' }],
    })
  })
  it('lets a pause or cancellation win over a stale resident rearm request', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-01-01T04:00:00.000Z'))
    const store = new MemoryProactivityStore()
    const engine = new ProactivityEngine(store, {
      execute: async () => { throw new Error('unavailable') },
    }, { id: () => 'resident' })
    await ensureFinixResident(engine, new Date())
    await engine.runDue(new Date())
    const stale = await engine.get('resident')
    const receipt = stale?.history.at(-1)
    if (stale === undefined || receipt === undefined) throw Error('Missing failure')
    vi.setSystemTime(new Date('2027-01-01T04:10:00.000Z'))
    await engine.pause('resident')
    expect(await engine.rearmExhaustedResident(stale, receipt, new Date())).toBe(false)
    expect((await engine.get('resident'))?.status).toBe('paused')
    await engine.cancel('resident')
    expect(await engine.rearmExhaustedResident(stale, receipt, new Date())).toBe(false)
    const restarted = new ProactivityEngine(store, { execute: vi.fn(async () => ({})) })
    await ensureFinixResident(restarted, new Date())
    expect((await restarted.list()).map(task => task.status)).toEqual(['cancelled'])
  })

  it('does not rearm other recurring tasks with exhausted retries', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-01-01T04:00:00.000Z'))
    let id = 0
    const engine = new ProactivityEngine(new MemoryProactivityStore(), {
      execute: async () => { throw new Error('unavailable') },
    }, { id: () => String(++id) })
    await engine.create({ title: 'Email check', instruction: 'Check email', createdBy: 'user',
      runAt: new Date().toISOString(), recurrence: { kind: 'interval', everyMs: 300_000 },
      executionPolicy: 'companion-local', delivery: 'work', targetAgentId: 'owner' })
    await engine.create({ title: 'Draft', instruction: 'Prepare a proposal', createdBy: 'user',
      runAt: new Date().toISOString(), recurrence: { kind: 'interval', everyMs: 300_000 },
      executionPolicy: 'companion-local', delivery: 'work', targetAgentId: 'owner',
      companionInitiative: true, companionInitiativeDrafts: true })
    await engine.runDue(new Date())
    vi.setSystemTime(new Date('2027-01-01T04:10:00.000Z'))
    expect(await retryFailedProactivityTasks(engine, new Date(), {
      maxAttempts: 1, retryBaseMs: 1_000, retryMaxMs: 60_000,
    })).toBe(0)
    expect((await engine.list()).map(task => task.status)).toEqual(['failed', 'failed'])
  })

  it('rearms only the first future resident interval when the machine was offline across several cycles', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-01-01T04:00:00.000Z'))
    const store = new MemoryProactivityStore()
    const engine = new ProactivityEngine(store, {
      execute: async () => { throw new Error('unavailable') },
    }, { id: () => 'resident' })
    await ensureFinixResident(engine, new Date())
    await engine.runDue(new Date())
    const execute = vi.fn(async () => ({ summary: 'healthy' }))
    const restarted = new ProactivityEngine(store, { execute })
    vi.setSystemTime(new Date('2027-01-01T06:17:00.000Z'))
    const policy = { maxAttempts: 1, retryBaseMs: 1_000, retryMaxMs: 60_000 }
    expect(await retryFailedProactivityTasks(restarted, new Date(), policy)).toBe(1)
    expect(await restarted.get('resident')).toMatchObject({
      status: 'scheduled', nextRunAt: '2027-01-01T06:30:00.000Z', history: [{ status: 'failed' }],
    })
    await restarted.runDue(new Date())
    expect(execute).not.toHaveBeenCalled()
    expect(await retryFailedProactivityTasks(restarted, new Date(), policy)).toBe(0)
  })
  it('parks expired ambiguous mail for owner review without automatic retries', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-13T16:00:00.000Z'))
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => { throw new Error('mail delivery requires manual review: provider confirmation missing beyond its retry window') } }, { id: () => 'parked' })
    await engine.create({ title: 'Ambiguous mail', instruction: 'Send.', runAt: '2026-09-13T15:00:00.000Z', createdBy: 'user' })
    await engine.runDue(new Date())
    vi.setSystemTime(new Date('2026-09-15T16:00:00.000Z'))
    expect(await retryFailedProactivityTasks(engine)).toBe(0)
    expect((await engine.get('parked'))?.status).toBe('failed')
  })

})
