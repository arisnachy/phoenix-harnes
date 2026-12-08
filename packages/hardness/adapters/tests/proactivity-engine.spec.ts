import { describe, expect, it, vi } from 'vitest'
import {
  MemoryProactivityStore,
  ProactivityDeferredError,
  ProactivityEngine,
  type ProactivityExecution,
} from '../src/proactivity-engine.ts'

function fixedIds(...ids: string[]) {
  let index = 0
  return () => ids[index++] ?? `task-${index}`
}

describe('HARDNESS ProactivityEngine', () => {
  it.each([false, true])('cancels active Finix work and ignores its late outcome (rejected: %s)', async (rejected) => {
    const store = new MemoryProactivityStore()
    const started = Promise.withResolvers<ProactivityExecution>()
    const stopped = Promise.withResolvers<undefined>()
    const execute = vi.fn(async (input: ProactivityExecution) => {
      started.resolve(input)
      await stopped.promise
      if (rejected) throw new Error('Synthetic cancelled provider')
      return { summary: 'Late synthetic result' }
    })
    const engine = new ProactivityEngine(store, { execute }, { id: fixedIds('cancel-active') })
    const task = await engine.create({
      title: 'Finix local', instruction: 'Revisar datos sintéticos', runAt: '2026-09-13T15:00:00.000Z',
      createdBy: 'user', executionPolicy: 'companion-local', delivery: 'work',
    })
    const now = new Date('2026-09-13T16:00:00.000Z')
    const pending = engine.runDue(now)
    try {
      const execution = await started.promise
      expect(await engine.cancel(task.id)).toMatchObject({ status: 'cancelled' })
      expect(execution.signal?.aborted).toBe(true)
    } finally {
      stopped.resolve(undefined)
      await pending
    }
    expect(await engine.get(task.id)).toMatchObject({ status: 'cancelled', history: [] })
    const restored = new ProactivityEngine(store, { execute })
    await restored.runDue(now)
    expect(execute).toHaveBeenCalledOnce()
  })

  it('edits a durable ordinary task and queues its next occurrence without duplicating its identity', async () => {
    const store = new MemoryProactivityStore()
    const execute = vi.fn(async () => ({ summary: 'done' }))
    const engine = new ProactivityEngine(store, { execute }, { id: fixedIds('edited') })
    const task = await engine.create({ title: 'Before', instruction: 'Old', runAt: new Date(Date.now() + 3600000).toISOString(), createdBy: 'user' })
    const changed = await engine.update(task.id, { title: 'After', instruction: 'New', catchUp: 'skip' })
    expect(changed.id).toBe(task.id)
    expect(changed.instruction).toBe('New')
    expect(changed.catchUp).toBe('skip')
    const queued = await engine.runNow(task.id)
    expect(queued.status).toBe('scheduled')
    expect(execute).not.toHaveBeenCalled()
    const restarted = new ProactivityEngine(store, { execute })
    await restarted.runDue(new Date(Date.now() + 1000))
    expect(execute).toHaveBeenCalledOnce()
    expect((await restarted.get(task.id))?.status).toBe('completed')
    expect((await restarted.list()).length).toBe(1)
    await expect(restarted.runNow(task.id)).rejects.toThrow()
  })

  it('rejects ordinary edits to concealed and system tasks', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
    const future = new Date(Date.now() + 3600000).toISOString()
    const hidden = await engine.create({ title: 'Hidden', instruction: 'Secret', runAt: future, visibility: 'surprise', createdBy: 'harness' })
    const system = await engine.create({ title: 'System', instruction: 'Internal', runAt: future, createdBy: 'system' })
    await expect(engine.update(hidden.id, { title: 'changed' })).rejects.toThrow()
    await expect(engine.runNow(system.id)).rejects.toThrow()
  })
  it('exposes only the already-loaded visible task snapshot without I/O', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) }, { id: fixedIds('visible', 'hidden') })
    const before = engine.peek({ now: new Date('2026-09-13T12:00:00.000Z') })
    expect(before).toEqual([])

    await engine.create({
      title: 'Visible follow-up',
      instruction: 'Follow up.',
      runAt: '2026-09-14T12:00:00.000Z',
      createdBy: 'harness',
    })
    await engine.create({
      title: 'Hidden surprise',
      instruction: 'Do not reveal yet.',
      runAt: '2026-09-20T12:00:00.000Z',
      revealAt: '2026-09-20T12:00:00.000Z',
      visibility: 'surprise',
      createdBy: 'harness',
    })

    expect(engine.peek({ now: new Date('2026-09-13T12:00:00.000Z') }).map(task => task.title))
      .toEqual(['Visible follow-up'])
    expect(engine.peek({ includeHidden: true, now: new Date('2026-09-13T12:00:00.000Z') }).map(task => task.title))
      .toEqual(['Visible follow-up', 'Hidden surprise'])
  })

  it('does not duplicate a Phoenix-initiated standing mission after another turn', async () => {
    const store = new MemoryProactivityStore()
    const first = new ProactivityEngine(store, { execute: async () => ({}) }, { id: fixedIds('one') })
    const input = {
      title: 'Monitor the project',
      instruction: 'Only report material changes.',
      runAt: '2026-11-10T10:00:00.000Z',
      createdBy: 'harness' as const,
      delivery: 'work' as const,
      targetAgentId: 'session-a',
      recurrence: { kind: 'calendar' as const, unit: 'week' as const, every: 1, timezone: 'America/Santo_Domingo' },
    }
    const initial = await first.create(input)
    const second = new ProactivityEngine(store, { execute: async () => ({}) }, { id: fixedIds('two') })
    const repeat = await second.create({ ...input, runAt: '2026-11-17T10:00:00.000Z' })
    expect(repeat.id).toBe(initial.id)
    expect((await second.list({ includeHidden: true })).map(task => task.id)).toEqual(['one'])
  })

  it('persists mission-owned automatic tasks without tying explicit user reminders to the mission', async () => {
    const store = new MemoryProactivityStore()
    const first = new ProactivityEngine(store, { execute: async () => ({}) }, { id: fixedIds('m1', 'm2', 'reminder') })
    const base = {
      title: 'Automatic cleanup', instruction: 'Clean artifacts.',
      runAt: '2026-11-10T10:00:00.000Z', createdBy: 'harness' as const,
    }
    const m1 = await first.create({ ...base, missionScope: {
      sessionId: 'lead', missionId: 'lead:mission:one', epoch: 0,
    } })
    const m2 = await first.create({ ...base, missionScope: {
      sessionId: 'lead', missionId: 'lead:mission:two', epoch: 0,
    } })
    expect(m1.id).not.toBe(m2.id)
    const restarted = new ProactivityEngine(store, { execute: async () => ({}) })
    expect((await restarted.list({ includeHidden: true })).map(task => task.missionScope?.missionId))
      .toEqual(['lead:mission:one', 'lead:mission:two'])
    const independent = await first.create({ ...base, createdBy: 'user', missionScope: {
      sessionId: 'lead', missionId: 'lead:mission:one', epoch: 0,
    } })
    expect(independent.missionScope).toBeUndefined()
  })

  it('allows the user to explicitly create two reminders with similar content', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) }, { id: fixedIds('a', 'b') })
    const input = { title: 'Reminder', instruction: 'Tell me.', runAt: '2026-11-10T10:00:00.000Z', createdBy: 'user' as const }
    await engine.create(input)
    await engine.create(input)
    expect((await engine.list()).map(task => task.id)).toEqual(['a', 'b'])
  })

  it('runs an overdue one-shot once after restart and records completion', async () => {
    const store = new MemoryProactivityStore()
    const firstExecutor = { execute: vi.fn(async () => ({ summary: 'sent' })) }
    const first = new ProactivityEngine(store, firstExecutor, { id: fixedIds('t-1') })
    await first.create({
      title: 'Appointment reminder',
      instruction: 'Remind the user about the appointment.',
      runAt: '2026-09-13T15:00:00.000Z',
      createdBy: 'user',
    })

    const secondExecutor = { execute: vi.fn(async () => ({ summary: 'sent after restart' })) }
    const restarted = new ProactivityEngine(store, secondExecutor)
    await restarted.runDue(new Date('2026-09-13T16:00:00.000Z'))
    await restarted.runDue(new Date('2026-09-13T17:00:00.000Z'))

    expect(secondExecutor.execute).toHaveBeenCalledTimes(1)
    const [task] = await restarted.list({ includeHidden: true, now: new Date('2026-09-13T17:00:00.000Z') })
    expect(task?.status).toBe('completed')
    expect(task?.history).toMatchObject([{ phase: 'deliver', status: 'completed' }])
  })

  it('collapses missed recurring occurrences to the latest slot by default', async () => {
    const store = new MemoryProactivityStore()
    const seen: ProactivityExecution[] = []
    const engine = new ProactivityEngine(store, { execute: async (input) => { seen.push(input); return {} } }, { id: fixedIds('daily') })
    await engine.create({
      title: 'Daily check',
      instruction: 'Perform the daily check.',
      runAt: '2026-09-10T12:00:00.000Z',
      createdBy: 'harness',
      recurrence: { kind: 'interval', everyMs: 86_400_000 },
    })

    await engine.runDue(new Date('2026-09-13T13:00:00.000Z'))

    expect(seen.map(item => item.scheduledFor)).toEqual(['2026-09-13T12:00:00.000Z'])
    const [task] = await engine.list({ includeHidden: true, now: new Date('2026-09-13T13:00:00.000Z') })
    expect(task?.nextRunAt).toBe('2026-09-14T12:00:00.000Z')
    expect(task?.status).toBe('scheduled')
  })

  it('supports all and skip catch-up policies without drifting the anchor', async () => {
    const allSeen: string[] = []
    const all = new ProactivityEngine(new MemoryProactivityStore(), {
      execute: async (input) => { allSeen.push(input.scheduledFor); return {} },
    }, { id: fixedIds('all'), maxCatchUpOccurrences: 10 })
    await all.create({
      title: 'Every day', instruction: 'Run.', runAt: '2026-09-10T12:00:00.000Z', createdBy: 'user',
      recurrence: { kind: 'interval', everyMs: 86_400_000 }, catchUp: 'all',
    })
    await all.runDue(new Date('2026-09-13T13:00:00.000Z'))
    expect(allSeen).toEqual([
      '2026-09-10T12:00:00.000Z',
      '2026-09-11T12:00:00.000Z',
      '2026-09-12T12:00:00.000Z',
      '2026-09-13T12:00:00.000Z',
    ])

    const skipSeen: string[] = []
    const skip = new ProactivityEngine(new MemoryProactivityStore(), {
      execute: async (input) => { skipSeen.push(input.scheduledFor); return {} },
    }, { id: fixedIds('skip') })
    await skip.create({
      title: 'Every day', instruction: 'Run.', runAt: '2026-09-10T12:00:00.000Z', createdBy: 'user',
      recurrence: { kind: 'interval', everyMs: 86_400_000 }, catchUp: 'skip',
    })
    await skip.runDue(new Date('2026-09-13T13:00:00.000Z'))
    expect(skipSeen).toEqual([])
    const [skipped] = await skip.list({ includeHidden: true, now: new Date('2026-09-13T13:00:00.000Z') })
    expect(skipped?.nextRunAt).toBe('2026-09-14T12:00:00.000Z')
  })

  it.each(['time', 'policy'])('does not overwrite a Finix %s edit with an older skip decision', async (edit) => {
    const store = new MemoryProactivityStore()
    const first = '2026-09-10T12:00:00.000Z'
    const replacement = '2030-01-15T17:00:00.000Z'
    const now = new Date('2026-09-10T13:30:00.000Z')
    const execute = vi.fn(() => Promise.resolve({ summary: 'Synthetic result' }))
    const engine = new ProactivityEngine(store, { execute }, { id: fixedIds('skip-edit-finix') })
    const task = await engine.create({
      title: 'Finix scheduled review', instruction: 'Review a fixture.', runAt: first, createdBy: 'user',
      recurrence: { kind: 'interval', everyMs: 3_600_000 }, catchUp: 'skip', executionPolicy: 'companion-local', delivery: 'work',
    })
    const read = engine.get.bind(engine)
    vi.spyOn(engine, 'get').mockImplementationOnce(async (id) => {
      const stale = await read(id)
      await engine.pause(id)
      await engine.update(id, edit === 'time' ? { runAt: replacement } : { catchUp: 'all' })
      await engine.resume(id)
      return stale
    })
    await engine.runDue(now)
    expect(execute).not.toHaveBeenCalled()
    expect(await engine.get(task.id)).toMatchObject({
      nextRunAt: edit === 'time' ? replacement : first, catchUp: edit === 'time' ? 'skip' : 'all', history: [],
    })
    const restarted = new ProactivityEngine(store, { execute })
    await restarted.runDue(edit === 'time' ? new Date(replacement) : now)
    expect(execute).toHaveBeenCalledTimes(edit === 'time' ? 1 : 2)
  })

  it('retries deferred Finix catch-up in order without blocking other tasks', async () => {
    const store = new MemoryProactivityStore()
    const first = '2026-09-10T12:00:00.000Z'
    const second = '2026-09-10T13:00:00.000Z'
    const now = new Date('2026-09-10T13:30:00.000Z')
    const seen: string[] = []
    let temporarilyBusy = true
    const executor = {
      execute: async (input: ProactivityExecution) => {
        seen.push(input.task.id + ':' + input.scheduledFor)
        if (input.task.id === 'finix' && input.scheduledFor === first && temporarilyBusy) {
          throw new ProactivityDeferredError('Synthetic local resource pressure')
        }
        return { summary: 'Verified fixture' }
      },
    }
    const engine = new ProactivityEngine(store, executor, { id: fixedIds('finix', 'other') })
    const finix = await engine.create({
      title: 'Finix backlog', instruction: 'Review local fixture.', runAt: first, createdBy: 'user',
      recurrence: { kind: 'interval', everyMs: 3_600_000 }, catchUp: 'all', executionPolicy: 'companion-local', delivery: 'work',
    })
    const other = await engine.create({ title: 'Independent work', instruction: 'Run.', runAt: second, createdBy: 'user' })
    await engine.runDue(now)
    expect(seen).toEqual(['finix:' + first, 'other:' + second])
    expect(await engine.get(finix.id)).toMatchObject({ status: 'scheduled', nextRunAt: first, history: [] })
    expect(await engine.get(other.id)).toMatchObject({ status: 'completed' })

    temporarilyBusy = false
    const restarted = new ProactivityEngine(store, executor)
    await restarted.runDue(now)
    expect(seen.slice(2)).toEqual(['finix:' + first, 'finix:' + second])
    const saved = await restarted.get(finix.id)
    expect(saved?.history.map(run => run.scheduledFor)).toEqual([first, second])
    expect(saved?.nextRunAt).toBe('2026-09-10T14:00:00.000Z')
  })

  it.each(['completed', 'terminal', 'failed'])('preserves a Finix reschedule after an older %s catch-up run', async (outcome) => {
    const store = new MemoryProactivityStore()
    const first = '2026-09-10T12:00:00.000Z'
    const replacement = '2030-01-15T17:00:00.000Z'
    const seen: string[] = []
    const executor = {
      execute: async (input: ProactivityExecution) => {
        seen.push(input.scheduledFor)
        if (input.scheduledFor === first) {
          await engine.pause(input.task.id)
          await engine.update(input.task.id, { runAt: replacement })
          await engine.resume(input.task.id)
          if (outcome === 'failed') throw new Error('Synthetic older run failure')
          if (outcome === 'terminal') return { summary: 'Synthetic final result', terminal: true }
        }
        return { summary: 'Synthetic result' }
      },
    }
    const engine = new ProactivityEngine(store, executor, { id: fixedIds('rescheduled-finix') })
    const task = await engine.create({
      title: 'Finix backlog', instruction: 'Review a fixture.', runAt: first, createdBy: 'user',
      recurrence: { kind: 'interval', everyMs: 3_600_000 }, catchUp: 'all', executionPolicy: 'companion-local', delivery: 'work',
    })
    await engine.runDue(new Date('2026-09-10T13:30:00.000Z'))
    expect(seen).toEqual([first])
    expect(await engine.get(task.id)).toMatchObject({ status: 'scheduled', nextRunAt: replacement })
    const restarted = new ProactivityEngine(store, executor)
    await restarted.runDue(new Date(replacement))
    expect(seen).toEqual([first, replacement])
    expect((await restarted.get(task.id))?.history.map(run => [run.scheduledFor, run.status])).toEqual([
      [first, outcome === 'failed' ? 'failed' : 'completed'], [replacement, 'completed'],
    ])
  })

  it('waits for deferred Finix preparation and reuses its saved result across restart', async () => {
    const store = new MemoryProactivityStore()
    const now = new Date('2026-09-10T12:00:00.000Z')
    let blocked: ProactivityExecution['phase'] | undefined = 'prepare'
    const execute = vi.fn(async (input: ProactivityExecution) => {
      if (input.phase === blocked) throw new ProactivityDeferredError('Synthetic local resource pressure')
      return { summary: input.phase === 'prepare' ? 'Prepared fixture' : 'Delivered fixture' }
    })
    const engine = new ProactivityEngine(store, { execute }, { id: fixedIds('finix') })
    const task = await engine.create({
      title: 'Finix prepared report', instruction: 'Deliver prepared fixture.', runAt: now.toISOString(),
      createdBy: 'user', executionPolicy: 'companion-local', delivery: 'work',
      preparationInstruction: 'Prepare local fixture.', prepareLeadMs: 60_000,
    })
    await engine.runDue(now)
    expect(execute.mock.calls.map(([input]) => input.phase)).toEqual(['prepare'])
    expect(await engine.get(task.id)).toMatchObject({ status: 'scheduled', history: [] })

    blocked = 'deliver'
    const restarted = new ProactivityEngine(store, { execute })
    await restarted.runDue(now)
    expect(execute.mock.calls.map(([input]) => input.phase)).toEqual(['prepare', 'prepare', 'deliver'])
    expect(await restarted.get(task.id)).toMatchObject({
      status: 'scheduled', history: [{ phase: 'prepare', status: 'completed', summary: 'Prepared fixture' }],
    })

    blocked = undefined
    const recovered = new ProactivityEngine(store, { execute })
    await recovered.runDue(now)
    expect(execute.mock.calls.map(([input]) => input.phase)).toEqual(['prepare', 'prepare', 'deliver', 'deliver'])
    expect(execute).toHaveBeenLastCalledWith(expect.objectContaining({ preparationResult: 'Prepared fixture' }))
    expect(await recovered.get(task.id)).toMatchObject({
      status: 'completed', history: [{ phase: 'prepare', status: 'completed' }, { phase: 'deliver', status: 'completed' }],
    })
  })

  it('does not wake a prepared Finix handoff before its delivery is due', async () => {
    const store = new MemoryProactivityStore()
    const runAt = '2026-09-10T12:00:00.000Z'
    const preparation = new Date('2026-09-10T11:59:30.000Z')
    const origin = 'kira-preparation-fixture'
    const execute = vi.fn(async (_input: ProactivityExecution) => ({ summary: 'Synthetic result' }))
    const engine = new ProactivityEngine(store, { execute }, { id: fixedIds('finix-prepared-wake') })
    const task = await engine.create({
      title: 'Finix prepared report', instruction: 'Deliver prepared fixture.', runAt,
      createdBy: 'user', executionPolicy: 'companion-local', targetAgentId: origin, delivery: 'work',
      preparationInstruction: 'Prepare local fixture.', prepareLeadMs: 60_000,
    })
    expect(engine.hasDueTargetedFinixWork(origin, preparation.getTime())).toBe(true)
    expect(engine.hasDueTargetedFinixWork('other-fixture', preparation.getTime())).toBe(false)
    await engine.runDue(preparation)
    expect(execute.mock.calls.map(([input]) => input.phase)).toEqual(['prepare'])

    const restarted = new ProactivityEngine(store, { execute })
    expect(await restarted.get(task.id)).toMatchObject({ status: 'scheduled', nextRunAt: runAt })
    expect(restarted.hasDueTargetedFinixWork(origin, preparation.getTime())).toBe(false)
    expect(restarted.hasDueTargetedFinixWork(origin, Date.parse(runAt))).toBe(true)
    await restarted.runDue(new Date(runAt))
    expect(execute.mock.calls.map(([input]) => input.phase)).toEqual(['prepare', 'deliver'])
    expect(execute).toHaveBeenLastCalledWith(expect.objectContaining({ preparationResult: 'Synthetic result' }))
  })

  it('keeps surprise details out of ordinary listings until reveal time', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) }, { id: fixedIds('surprise') })
    await engine.create({
      title: 'Birthday surprise',
      instruction: 'Reveal the prepared birthday surprise.',
      runAt: '2027-02-20T12:00:00.000Z',
      createdBy: 'harness',
      visibility: 'surprise',
      revealAt: '2027-02-20T12:00:00.000Z',
      preparationInstruction: 'Prepare a thoughtful birthday artifact.',
      prepareLeadMs: 14 * 86_400_000,
    })

    expect(await engine.list({ now: new Date('2027-02-01T12:00:00.000Z') })).toEqual([])
    const audit = await engine.list({ includeHidden: true, now: new Date('2027-02-01T12:00:00.000Z') })
    expect(audit[0]?.title).toBe('Birthday surprise')
    const revealed = await engine.list({ now: new Date('2027-02-20T12:00:00.000Z') })
    expect(revealed[0]?.title).toBe('Birthday surprise')
  })

  it('prepares a surprise privately before delivery and passes the prepared result forward', async () => {
    const phases: ProactivityExecution[] = []
    const engine = new ProactivityEngine(new MemoryProactivityStore(), {
      execute: async (input) => {
        phases.push(input)
        return input.phase === 'prepare' ? { summary: 'artifact://birthday-card' } : { summary: 'revealed' }
      },
    }, { id: fixedIds('surprise') })
    await engine.create({
      title: 'Birthday surprise', instruction: 'Reveal it.', runAt: '2027-02-20T12:00:00.000Z', createdBy: 'harness',
      visibility: 'surprise', preparationInstruction: 'Prepare it.', prepareLeadMs: 7 * 86_400_000,
    })

    await engine.runDue(new Date('2027-02-13T12:00:00.000Z'))
    expect(phases.map(item => item.phase)).toEqual(['prepare'])
    await engine.runDue(new Date('2027-02-20T12:00:00.000Z'))
    expect(phases.map(item => item.phase)).toEqual(['prepare', 'deliver'])
    expect(phases[1]?.preparationResult).toBe('artifact://birthday-card')
  })

  it('defers without consuming the occurrence when no live execution target exists', async () => {
    const execute = vi.fn(async () => { throw new ProactivityDeferredError('no live agent') })
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute }, { id: fixedIds('deferred') })
    await engine.create({ title: 'Follow up', instruction: 'Ask the user.', runAt: '2026-09-13T15:00:00.000Z', createdBy: 'harness' })

    await engine.runDue(new Date('2026-09-13T16:00:00.000Z'))
    const [task] = await engine.list({ includeHidden: true, now: new Date('2026-09-13T16:00:00.000Z') })
    expect(task?.status).toBe('scheduled')
    expect(task?.history).toEqual([])
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('keeps a recurring condition watch scheduled while false and completes after the first true notification', async () => {
    const seen: ProactivityExecution[] = []
    let met = false
    const engine = new ProactivityEngine(new MemoryProactivityStore(), {
      execute: async (input) => {
        seen.push(input)
        return met
          ? { summary: 'condition met', terminal: true }
          : { summary: 'condition not met' }
      },
    }, { id: fixedIds('watch') })
    const created = await engine.create({
      title: 'Release watch',
      condition: 'The release is publicly available.',
      instruction: 'Notify the user that the release is available.',
      runAt: '2026-09-18T12:00:00.000Z',
      createdBy: 'user',
      recurrence: { kind: 'interval', everyMs: 3_600_000 },
      catchUp: 'latest',
    })

    await engine.runDue(new Date('2026-09-18T12:05:00.000Z'))
    const falseCheck = await engine.get(created.id)
    expect(falseCheck?.status).toBe('scheduled')
    expect(falseCheck?.nextRunAt).toBe('2026-09-18T13:00:00.000Z')
    expect(falseCheck?.history).toHaveLength(1)
    expect(falseCheck?.history[0]?.summary).toBe('condition not met')

    met = true
    await engine.runDue(new Date('2026-09-18T13:05:00.000Z'))
    const trueCheck = await engine.get(created.id)
    expect(trueCheck?.status).toBe('completed')
    expect(trueCheck?.history).toHaveLength(2)
    expect(trueCheck?.history[1]?.summary).toBe('condition met')

    await engine.runDue(new Date('2026-09-18T14:05:00.000Z'))
    expect(seen.map(item => item.scheduledFor)).toEqual([
      '2026-09-18T12:00:00.000Z',
      '2026-09-18T13:00:00.000Z',
    ])
  })

  it('records failures and permits an explicit resume to retry the same occurrence', async () => {
    let fail = true
    const engine = new ProactivityEngine(new MemoryProactivityStore(), {
      execute: async () => {
        if (fail) throw new Error('delivery failed')
        return { summary: 'ok' }
      },
    }, { id: fixedIds('retry') })
    const created = await engine.create({ title: 'Retry me', instruction: 'Run.', runAt: '2026-09-13T15:00:00.000Z', createdBy: 'user' })
    await engine.runDue(new Date('2026-09-13T16:00:00.000Z'))
    expect((await engine.get(created.id))?.status).toBe('failed')

    fail = false
    await engine.resume(created.id)
    await engine.runDue(new Date('2026-09-13T16:01:00.000Z'))
    const task = await engine.get(created.id)
    expect(task?.status).toBe('completed')
    expect(task?.history.map(item => item.status)).toEqual(['failed', 'completed'])
  })
})
