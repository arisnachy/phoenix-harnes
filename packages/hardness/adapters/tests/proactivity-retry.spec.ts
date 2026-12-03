import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { companionFailure } from '../src/companion-local-policy.ts'
import { JsonProactivityStore, MemoryProactivityStore, ProactivityEngine, type ProactivityExecution } from '../src/proactivity-engine.ts'
import { DEFAULT_PROACTIVITY_RETRY_POLICY } from '../src/proactivity-retry.ts'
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

  it('retries a confirmed Host memory admission wait, not a generic runtime OOM', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-13T16:00:00.000Z'))
    const store = new MemoryProactivityStore()
    const hostEvidence = '429 Host memory pressure prevents this local inference request from starting. Private host sample.'
    const initial = new ProactivityEngine(store, {
      execute: async (input) => {
        throw new Error(companionFailure('error', input.instruction === 'first' ? hostEvidence : 'out of memory'))
      },
    })
    const common = { title: 'Local task', runAt: new Date().toISOString(), createdBy: 'user',
      delivery: 'work', executionPolicy: 'companion-local' } as const
    const admission = await initial.create({ ...common, instruction: 'first' })
    const oom = await initial.create({ ...common, instruction: 'second' })
    await initial.runDue(new Date())
    const previous = (await initial.get(admission.id))?.history[0]
    expect(previous?.error).toContain('[LOCAL_ADMISSION_MEMORY]')
    expect(previous?.error).not.toContain('Private host sample')
    expect((await initial.get(oom.id))?.history[0]?.error).toContain('[LOCAL_MEMORY]')

    const execute = vi.fn(async () => ({ summary: 'Local result after memory recovered' }))
    const restarted = new ProactivityEngine(store, { execute })
    vi.setSystemTime(new Date('2026-09-13T16:00:59.000Z'))
    expect(await retryFailedProactivityTasks(restarted)).toBe(0)
    vi.setSystemTime(new Date('2026-09-13T16:01:00.000Z'))
    expect(await retryFailedProactivityTasks(restarted)).toBe(1)
    await restarted.runDue(new Date())
    expect(execute).toHaveBeenCalledOnce()
    expect((await restarted.get(admission.id))?.history[1]).toMatchObject({
      status: 'completed', scheduledFor: previous?.scheduledFor, idempotencyKey: previous?.idempotencyKey,
    })
    expect(await restarted.get(oom.id)).toMatchObject({ status: 'failed' })
  })

  it.each(['delegated', 'direct'] as const)('keeps a repeated %s Finix request on the same durable memory retry after restart', async (origin) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-13T16:00:00.000Z'))
    const directory = await mkdtemp(join(tmpdir(), 'phoenix-local-handoff-'))
    const path = join(directory, 'tasks.json')
    const request = { title: 'Revisar el estado', instruction: 'Comprueba el estado local.', targetAgentId: 'kira-a' }
    const submit = (engine: ProactivityEngine) => origin === 'delegated'
      ? engine.createFinixDelegation(request)
      : engine.createBrowserTask({
        ...request, runAt: new Date().toISOString(), createdBy: 'user',
        delivery: 'work', executionPolicy: 'companion-local',
      }, 'finix')
    try {
      const first = new ProactivityEngine(new JsonProactivityStore(path), {
        execute: async () => { throw new Error(companionFailure('error', 'phoenix_local_memory_pressure')) },
      })
      const handoff = await submit(first)
      await first.runDue(new Date())
      const failed = await first.get(handoff.id)
      expect(failed).toMatchObject({ status: 'failed', history: [{ error: expect.stringContaining('[LOCAL_ADMISSION_MEMORY]') }] })

      const execute = vi.fn(async (_input: ProactivityExecution) => ({ summary: 'Resultado local verificado.' }))
      const restarted = new ProactivityEngine(new JsonProactivityStore(path), { execute })
      vi.setSystemTime(new Date('2026-09-13T16:00:59.000Z'))
      const repeats = await Promise.all([submit(restarted), submit(restarted)])
      expect(repeats.map(task => task.id)).toEqual([handoff.id, handoff.id])
      expect(await restarted.list()).toHaveLength(1)
      expect(await retryFailedProactivityTasks(restarted)).toBe(0)
      await restarted.runDue(new Date())
      expect(execute).not.toHaveBeenCalled()

      vi.setSystemTime(new Date('2026-09-13T16:01:00.000Z'))
      expect(await retryFailedProactivityTasks(restarted)).toBe(1)
      await restarted.runDue(new Date())
      expect(execute).toHaveBeenCalledOnce()
      expect((await restarted.get(handoff.id))?.history.at(-1)).toMatchObject({
        idempotencyKey: failed?.history[0]?.idempotencyKey,
        scheduledFor: failed?.history[0]?.scheduledFor,
        status: 'completed', summary: 'Resultado local verificado.',
      })

      const newRequest = await submit(restarted)
      expect(newRequest.id).not.toBe(handoff.id)
      expect(newRequest.status).toBe('scheduled')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('does not reuse an exhausted memory-admission retry on a fresh Kira handoff', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-13T16:00:00.000Z'))
    const execute = vi.fn(async () => { throw new Error(companionFailure('error', 'phoenix_local_memory_pressure')) })
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute })
    const request = { title: 'Revisar', instruction: 'Comprueba el estado local.', targetAgentId: 'kira-a' }
    const first = await engine.createFinixDelegation(request)
    await engine.runDue(new Date())
    const { maxAttempts, retryMaxMs } = DEFAULT_PROACTIVITY_RETRY_POLICY
    for (let index = 1; index < maxAttempts; index += 1) {
      vi.setSystemTime(Date.now() + retryMaxMs)
      expect(await retryFailedProactivityTasks(engine)).toBe(1)
      await engine.runDue(new Date())
    }
    vi.setSystemTime(Date.now() + retryMaxMs)
    expect(await retryFailedProactivityTasks(engine)).toBe(0)
    expect(execute).toHaveBeenCalledTimes(maxAttempts)
    const fresh = await engine.createFinixDelegation(request)
    expect(fresh.id).not.toBe(first.id)
    expect(fresh).toMatchObject({ status: 'scheduled', history: [] })
  })

  it('does not undo a manual pause between failed-task discovery and retry admission', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-13T16:00:00.000Z'))
    const execute = vi.fn(async () => { throw new Error('temporary local connection failure') })
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute })
    const task = await engine.create({
      title: 'Local task', instruction: 'Check status.',
      runAt: new Date().toISOString(), createdBy: 'user', delivery: 'work', executionPolicy: 'companion-local',
    })
    await engine.runDue(new Date())
    const list = engine.list.bind(engine)
    vi.spyOn(engine, 'list').mockImplementationOnce(async (options) => {
      const snapshot = await list(options)
      await engine.pause(task.id)
      return snapshot
    })
    vi.setSystemTime(new Date('2026-09-13T16:02:00.000Z'))

    expect(await retryFailedProactivityTasks(engine)).toBe(0)
    await engine.runDue(new Date())
    expect(await engine.get(task.id)).toMatchObject({ status: 'paused', history: [{ status: 'failed' }] })
    expect(execute).toHaveBeenCalledOnce()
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
