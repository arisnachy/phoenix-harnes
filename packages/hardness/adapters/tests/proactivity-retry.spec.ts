import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
import { companionFailure } from '../src/companion-local-policy.ts'
import { retryFailedProactivityTasks } from '../src/proactivity-runtime.ts'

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

  it.each([
    { error: companionFailure('error', '', 'PROVIDER_RESTRICTED'), retry: false },
    { error: companionFailure('error', 'ECONNREFUSED'), retry: true },
  ])('only requeues a local failure that can recover automatically: $retry', async ({ error, retry }) => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-13T16:00:00.000Z'))
    const execute = vi.fn(async () => { throw new Error(error) })
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute })
    const task = await engine.create({
      title: 'Revisión sintética', instruction: 'Procesar contenido de prueba.',
      runAt: '2026-09-13T15:00:00.000Z', executionPolicy: 'companion-local', delivery: 'work', createdBy: 'user',
    })
    await engine.runDue(new Date())
    expect(await engine.get(task.id)).toMatchObject({ status: 'failed' })
    vi.setSystemTime(new Date('2026-09-13T16:10:00.000Z'))
    expect(await retryFailedProactivityTasks(engine)).toBe(retry ? 1 : 0)
    expect(await engine.get(task.id)).toMatchObject({ status: retry ? 'scheduled' : 'failed' })
    if (!retry) {
      expect(await engine.resume(task.id)).toMatchObject({ status: 'scheduled' })
    }
    expect(execute).toHaveBeenCalledOnce()
  })

  it('does not undo a user pause made after the automatic retry scan', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-13T16:00:00.000Z'))
    const execute = vi.fn(async () => { throw new Error('temporary failure') })
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute }, { id: () => 'pause-race' })
    await engine.create({
      title: 'Revisión sintética', instruction: 'Procesar contenido de prueba.',
      runAt: '2026-09-13T15:00:00.000Z', executionPolicy: 'companion-local', delivery: 'work', createdBy: 'user',
    })
    await engine.runDue(new Date())
    expect((await engine.get('pause-race'))?.status).toBe('failed')
    vi.setSystemTime(new Date('2026-09-13T16:10:00.000Z'))
    const list = engine.list.bind(engine)
    vi.spyOn(engine, 'list').mockImplementationOnce(async options => {
      const scanned = await list(options)
      await engine.pause('pause-race')
      return scanned
    })

    expect(await retryFailedProactivityTasks(engine)).toBe(0)
    expect((await engine.get('pause-race'))?.status).toBe('paused')
    await engine.runDue(new Date())
    expect(execute).toHaveBeenCalledOnce()
    expect(await engine.resume('pause-race')).toMatchObject({ status: 'scheduled' })
  })

  it('does not requeue a new failure using an older scan, even with the same finish time', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-13T16:00:00.000Z'))
    const execute = vi.fn(async () => { throw new Error('temporary failure') })
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute }, { id: () => 'new-failure-race' })
    await engine.create({
      title: 'Revisión sintética', instruction: 'Procesar contenido de prueba.',
      runAt: '2026-09-13T15:00:00.000Z', executionPolicy: 'companion-local', delivery: 'work', createdBy: 'user',
    })
    await engine.runDue(new Date())
    const list = engine.list.bind(engine)
    vi.spyOn(engine, 'list').mockImplementationOnce(async options => {
      const scanned = await list(options)
      await engine.resume('new-failure-race')
      await engine.runDue(new Date())
      return scanned
    })
    const eligibleScanTime = new Date(Date.now() + 60_000)
    expect(await retryFailedProactivityTasks(engine, eligibleScanTime)).toBe(0)
    const task = await engine.get('new-failure-race')
    expect(task?.status).toBe('failed')
    expect(task?.history).toHaveLength(2)
    expect(task?.history[0]?.finishedAt).toBe(task?.history[1]?.finishedAt)
    expect(execute).toHaveBeenCalledTimes(2)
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
