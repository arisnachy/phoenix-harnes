import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { JsonProactivityStore, MemoryProactivityStore, ProactivityDeferredError, ProactivityEngine } from '../src/proactivity-engine.ts'
import { ensureFinixResident } from '../src/companion-resident.ts'
import { createFinixDelegateTool } from '../src/proactivity-tools.ts'
import { parseFinixChat } from '../src/proactivity-rpc-input.ts'
import { finixConversationContext, installProactivityRuntime } from '../src/proactivity-runtime.ts'
describe('Finix direct chat admission', () => {
  it('targets the actual conversation, using the host clock and local route', () => {
    expect(parseFinixChat({ sessionId:'session-1',instruction:'Hola' },0)).toMatchObject({
      targetAgentId:'session-1', instruction:'Hola', runAt:'1970-01-01T00:00:00.000Z',
      createdBy:'user', executionPolicy:'companion-local', delivery:'work', attentionMode:'result',
    })
  })
  it('rejects attempts to supply a provider, external delivery, or an empty message', () => {
    expect(() => parseFinixChat({ sessionId:'session-1',instruction:'Hola',provider:'remote' })).toThrow()
    expect(() => parseFinixChat({ sessionId:'session-1',instruction:'Hola',delivery:'email' })).toThrow()
    expect(() => parseFinixChat({ sessionId: 'session-1', instruction: 'Hola', finixHandoff: true })).toThrow()
    expect(() => parseFinixChat({ sessionId:'../x',instruction:'Hola' })).toThrow()
    expect(() => parseFinixChat({ sessionId:'session-1',instruction:' ' })).toThrow()
    expect(() => parseFinixChat({ sessionId: 'session-1', instruction: 'Hola', attemptId: '123' })).toThrow()
    expect(parseFinixChat({ sessionId: 'session-1', instruction: 'misión: revisar', attemptId: 'a'.repeat(32) }))
      .toHaveProperty('finixAttemptId', 'a'.repeat(32))
  })
})

it('keeps completed Kira handoffs and same-clock later turns out of Finix chat context', async () => {
  const now = new Date('2026-09-13T15:00:00.000Z')
  const engine = new ProactivityEngine(new MemoryProactivityStore(), {
    execute: async ({ instruction }) => ({ summary: 'Synthetic result: ' + instruction }),
  })
  const sessionId = 'local-finix-context'
  const direct = (instruction: string, session = sessionId) => engine.create(
    parseFinixChat({ sessionId: session, instruction }, now.getTime()), { browserAdmission: 'finix-chat' },
  )
  await direct('Earlier direct message')
  const handoff = await engine.create(
    parseFinixChat({ sessionId, instruction: 'Kira synthetic handoff' }, now.getTime()),
    { reuseActiveFinixHandoff: true },
  )
  await direct('Different session message', 'other-finix-context')
  const current = await direct('Current message')
  await direct('Later direct message')
  await engine.runDue(now)
  const context = finixConversationContext(engine.peek({ now }), current)
  expect(context).toContain('Synthetic result: Earlier direct message')
  expect(context).not.toMatch(/Kira synthetic|Different session|Current message|Later direct/)
  expect(finixConversationContext(engine.peek({ now }), handoff)).toBe('')
})

it('creates an explicit persistent local mission without widening permissions', () => {
  expect(parseFinixChat({ sessionId:'session-1',instruction:'misión: mejorar PHOENIX' },0)).toMatchObject({
    instruction:'mejorar PHOENIX', recurrence:{ kind:'interval',everyMs:3600_000 }, catchUp:'latest', executionPolicy:'companion-local', delivery:'work',
  })
  expect(parseFinixChat({ sessionId:'session-1',instruction:'misión cada 6 horas: revisar CI' },0).recurrence).toEqual({ kind:'interval',everyMs:21600_000 })
  expect(parseFinixChat({ sessionId:'session-1',instruction:'quiero una misión' },0).recurrence).toBeUndefined()
  expect(() => parseFinixChat({ sessionId:'session-1',instruction:'misión cada 0 horas: revisar' })).toThrow()
  expect(() => parseFinixChat({ sessionId:'session-1',instruction:'misión:' })).toThrow()
})


it('persists a one-time Kira handoff separately from an identical recurring Finix mission', async () => {
  const root = await mkdtemp(join(tmpdir(), 'finix-handoff-'))
  const path = join(root, 'tasks.json')
  const executor = { execute: async () => ({ summary: 'Synthetic local result' }) }
  let next = 0
  const newEngine = (): ProactivityEngine => new ProactivityEngine(
    new JsonProactivityStore(path), executor, { id: () => `fixture-${++next}` },
  )
  try {
    const title = 'Revisar evidencia sintética'
    const args = { title, instruction: title }
    const context = { agent: { id: 'session-kira' }, signal: new AbortController().signal } as never
    const engine = newEngine()
    const recurring = await engine.create(parseFinixChat({
      sessionId: 'session-kira', instruction: 'misión: ' + title,
    }, Date.now() + 3_600_000))
    const delegated = await createFinixDelegateTool(engine).execute(args, context)
    expect(delegated).toMatchObject({
      id: 'fixture-2', recurrence: { kind: 'once' }, status: 'scheduled', delivery: 'work', execution_policy: 'companion-local',
    })
    const restarted = newEngine()
    expect(await createFinixDelegateTool(restarted).execute(args, context)).toEqual(delegated)
    expect(await restarted.get(recurring.id)).toMatchObject({ recurrence: { kind: 'interval', everyMs: 3_600_000 } })
    expect(await restarted.get('fixture-2')).toMatchObject({ targetAgentId: 'session-kira', recurrence: { kind: 'once' } })
    expect(await restarted.list()).toHaveLength(2)
    await restarted.runDue(new Date())
    expect(await newEngine().get('fixture-2')).toMatchObject({
      status: 'completed', history: [expect.objectContaining({ summary: 'Synthetic local result' })],
    })
    expect(await newEngine().get(recurring.id)).toMatchObject({ status: 'scheduled', history: [] })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('lets Kira hand off an explicitly recurring local mission without reusing a direct mission', async () => {
  const root = await mkdtemp(join(tmpdir(), 'finix-recurring-handoff-'))
  try {
    const path = join(root, 'tasks.json')
    const execute = vi.fn(async () => ({ summary: 'Resultado sintético comprobado' }))
    const open = () => new ProactivityEngine(new JsonProactivityStore(path), { execute })
    const engine = open()
    const id = 'recurring-kira'
    const instruction = 'Revisar el estado sintético'
    const direct = await engine.create(parseFinixChat({
      sessionId: id, instruction: 'misión cada 2 horas: ' + instruction,
    }, Date.now() + 86_400_000), { browserAdmission: 'finix-chat' })
    const args = { title: instruction, instruction, everyHours: 2 }
    const context = { agent: { id }, signal: new AbortController().signal } as never
    const handoff = await createFinixDelegateTool(engine).execute(args, context) as { id: string }
    expect(handoff).toMatchObject({ recurrence: { kind: 'interval', every_ms: 7_200_000 }, execution_policy: 'companion-local' })
    expect(handoff.id).not.toBe(direct.id)
    const restarted = open()
    expect(await createFinixDelegateTool(restarted).execute(args, context)).toEqual(handoff)
    expect(await restarted.list()).toHaveLength(2)
    const legacyRetry = await restarted.create(parseFinixChat({
      sessionId: id, instruction: 'misión cada 2 horas: ' + instruction,
    }), { browserAdmission: 'finix-chat' })
    expect(legacyRetry.id).toBe(direct.id)
    await restarted.runDue(new Date())
    expect(execute).toHaveBeenCalledOnce()
    expect(await open().get(handoff.id)).toMatchObject({ status: 'scheduled', history: [{ status: 'completed' }] })
    await expect(createFinixDelegateTool(restarted).execute({ ...args, everyHours: 0.5 }, context)).rejects.toThrow(/1.*168/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.each([false, true])('keeps direct chat and an identical Kira handoff separate (Kira first: %s)', async (kiraFirst) => {
  const store = new MemoryProactivityStore()
  const engine = new ProactivityEngine(store, { execute: async () => ({}) })
  const title = 'Revisar el estado sintético'
  const sessionId = 'kira-with-finix'
  const direct = () => engine.create(parseFinixChat({ sessionId, instruction: title }), { browserAdmission: 'finix-chat' })
  const delegate = () => createFinixDelegateTool(engine).execute({ title, instruction: title },
    { agent: { id: sessionId }, signal: new AbortController().signal } as never)
  let handoff: unknown
  let message: Awaited<ReturnType<typeof direct>>
  if (kiraFirst) {
    handoff = await delegate()
    message = await direct()
  } else {
    message = await direct()
    handoff = await delegate()
  }
  expect(message).toMatchObject({ finixRequestText: title, targetAgentId: sessionId })
  expect(handoff).not.toMatchObject({ id: message.id })
  expect(await direct()).toEqual(message)
  expect(await delegate()).toEqual(handoff)
  expect((await store.load()).tasks).toHaveLength(2)
})

it('commits one durable handoff for simultaneous retries and preserves separate sessions', async () => {
  const store = new MemoryProactivityStore()
  const engine = new ProactivityEngine(store, { execute: async () => ({}) })
  const tool = createFinixDelegateTool(engine)
  const args = { title: 'Revisar pruebas', instruction: 'Revisar las pruebas sintéticas' }
  const sessionA = { agent: { id: 'kira-a' }, signal: new AbortController().signal } as never
  const sessionB = { agent: { id: 'kira-b' }, signal: new AbortController().signal } as never
  const [original, retry, separate] = await Promise.all([
    tool.execute(args, sessionA), tool.execute(args, sessionA), tool.execute(args, sessionB),
  ])
  expect(retry).toEqual(original)
  expect(separate).not.toEqual(original)
  const saved = await store.load()
  expect(saved.tasks.map(task => task.targetAgentId)).toEqual(['kira-a', 'kira-b'])
})


it('does not persist a Kira handoff cancelled while waiting to read the ledger', async () => {
  const store = new MemoryProactivityStore()
  const original = await store.load()
  const readStarted = Promise.withResolvers<undefined>()
  const read = Promise.withResolvers<typeof original>()
  vi.spyOn(store, 'load').mockImplementationOnce(() => { readStarted.resolve(undefined); return read.promise })
  const save = vi.spyOn(store, 'save')
  const engine = new ProactivityEngine(store, { execute: async () => ({}) })
  const controller = new AbortController()
  const args = { title: 'Revisar ejemplo', instruction: 'Revisar evidencia sintética' }
  const context = { agent: { id: 'kira-queue' }, signal: controller.signal } as never
  const result = expect(createFinixDelegateTool(engine).execute(args, context)).rejects.toMatchObject({ name: 'AbortError' })
  await readStarted.promise
  controller.abort()
  read.resolve(original)
  await result
  expect(save).not.toHaveBeenCalled()
  expect((await store.load()).tasks).toEqual([])
})

it('keeps the saved handoff when cancellation races with a ledger write already in progress', async () => {
  const store = new MemoryProactivityStore()
  const originalSave = store.save.bind(store)
  const saveStarted = Promise.withResolvers<undefined>()
  const releaseSave = Promise.withResolvers<undefined>()
  vi.spyOn(store, 'save').mockImplementationOnce(async (snapshot) => {
    saveStarted.resolve(undefined)
    await releaseSave.promise
    await originalSave(snapshot)
  })
  const engine = new ProactivityEngine(store, { execute: async () => ({}) }, { id: () => 'durable-kira' })
  const controller = new AbortController()
  const context = { agent: { id: 'kira-queue' }, signal: controller.signal } as never
  const result = createFinixDelegateTool(engine).execute({ title: 'Ejemplo', instruction: 'Revisar dato sintético' }, context)
  await saveStarted.promise
  controller.abort()
  releaseSave.resolve(undefined)
  expect(await result).toMatchObject({ id: 'durable-kira', status: 'scheduled' })
  expect((await store.load()).tasks).toEqual([expect.objectContaining({ id: 'durable-kira', status: 'scheduled' })])
})

it('wakes the scheduler promptly once a new Kira handoff commits, without running a retry twice', async () => {
  const store = new MemoryProactivityStore()
  const execute = vi.fn(() => Promise.resolve({ summary: 'Synthetic handoff result' }))
  const engine = new ProactivityEngine(store, { execute }, { id: () => 'kira-immediate' })
  const entered = Promise.withResolvers<undefined>()
  const finishScan = Promise.withResolvers<undefined>()
  const runDue = vi.spyOn(engine, 'runDue').mockImplementationOnce(() => {
    entered.resolve(undefined)
    return finishScan.promise
  })
  const ctx = { get: () => undefined, on: () => () => {}, logger: { warn: () => {} } } as never
  const dispose = installProactivityRuntime(ctx, engine, 3_600_000)
  try {
    await entered.promise
    const delegate = createFinixDelegateTool(engine)
    const args = { title: 'Revisar ejemplo', instruction: 'Revisar dato sintético' }
    const context = { agent: { id: 'kira-immediate-session' }, signal: new AbortController().signal } as never
    const [first, retry] = await Promise.all([delegate.execute(args, context), delegate.execute(args, context)])
    expect(first).toEqual(retry)
    expect((await store.load()).tasks).toHaveLength(1)
    expect(execute).not.toHaveBeenCalled()
    finishScan.resolve(undefined)
    await vi.waitFor(async () => {
      expect(await engine.get('kira-immediate')).toMatchObject({ status: 'completed' })
    }, { timeout: 250, interval: 5 })
    expect(execute).toHaveBeenCalledOnce()
    expect(runDue).toHaveBeenCalledTimes(2)
  } finally {
    finishScan.resolve(undefined)
    dispose()
  }
})

it.each([
  { instruction: 'Revisar un dato sintético', expectedStatus: 'completed' },
  { instruction: 'Misión cada 2 horas: Revisar un dato sintético', expectedStatus: 'scheduled' },
])('wakes the task pump for a committed Finix request: $instruction', async ({ instruction, expectedStatus }) => {
  const store = new MemoryProactivityStore()
  const execute = vi.fn(() => Promise.resolve({ summary: 'Synthetic local answer' }))
  const engine = new ProactivityEngine(store, { execute })
  const entered = Promise.withResolvers<undefined>()
  const finishScan = Promise.withResolvers<undefined>()
  const runDue = vi.spyOn(engine, 'runDue').mockImplementationOnce(() => {
    entered.resolve(undefined)
    return finishScan.promise
  })
  type Reply = { ok: true; value: { id: string } } | { ok: false }
  let dispatch: (endpoint: string, input: unknown) => Promise<Reply> = async () => {
    throw new Error('Finix RPC handler not registered')
  }
  const ctx = {
    get: (key: string) => key === 'connection' ? {
      rpc: { handle: (_route: string, handler: typeof dispatch) => {
        dispatch = handler
        return async () => {}
      } },
    } : undefined,
    on: () => () => {},
    logger: { warn: () => {} },
  } as never
  const dispose = installProactivityRuntime(ctx, engine, 3_600_000)
  try {
    await entered.promise
    const input = { sessionId: 'finix-wake-test', instruction, attemptId: 'a'.repeat(32) }
    const [first, retry] = await Promise.all([dispatch('finix-chat', input), dispatch('finix-chat', input)])
    expect(first.ok).toBe(true)
    if (!first.ok) throw new Error('Missing durable Finix acceptance')
    expect(retry).toEqual(first)
    expect((await store.load()).tasks).toHaveLength(1)
    expect(execute).not.toHaveBeenCalled()
    finishScan.resolve(undefined)
    await vi.waitFor(async () => {
      expect(await engine.get(first.value.id)).toMatchObject({
        status: expectedStatus,
        history: [{ status: 'completed', summary: 'Synthetic local answer' }],
      })
    }, { timeout: 150, interval: 5 })
    expect(await dispatch('finix-chat', input)).toMatchObject({ ok: true, value: { id: first.value.id } })
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(execute).toHaveBeenCalledTimes(1)
    expect(runDue).toHaveBeenCalledTimes(2)
  } finally {
    finishScan.resolve(undefined)
    dispose()
  }
})

it('wakes due Finix background work only when its originating session becomes idle', async () => {
  let busy = true
  const attempted = Promise.withResolvers<undefined>()
  const execute = vi.fn(async () => {
    attempted.resolve(undefined)
    if (busy) throw new ProactivityDeferredError('origin is busy')
    return { summary: 'Resultado sintético' }
  })
  const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute })
  const task = await engine.create({
    targetAgentId: 'origin', instruction: 'Revisar notas sintéticas.', title: 'Notas',
    runAt: new Date(Date.now() - 1000).toISOString(), createdBy: 'user', delivery: 'work',
    executionPolicy: 'companion-local',
  })
  type Status = (value: { agent: { id: string }; status: 'running' | 'idle' }) => void
  let statusChanged: Status | undefined
  const detach = vi.fn()
  const ctx = {
    get: () => undefined,
    on: (event: string, handler: Status) => {
      if (event === 'agent/status') {
        statusChanged = handler
        return () => { statusChanged = undefined; detach() }
      }
      return () => {}
    },
    logger: { warn: () => {} },
  } as never
  const dispose = installProactivityRuntime(ctx, engine, 3_600_000)
  try {
    await attempted.promise
    await vi.waitFor(async () => {
      expect(await engine.get(task.id)).toMatchObject({ status: 'scheduled', history: [] })
    }, { timeout: 200, interval: 5 })
    busy = false
    statusChanged?.({ agent: { id: 'another' }, status: 'idle' })
    statusChanged?.({ agent: { id: 'origin' }, status: 'running' })
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(execute).toHaveBeenCalledOnce()
    statusChanged?.({ agent: { id: 'origin' }, status: 'idle' })
    await vi.waitFor(async () => {
      expect(await engine.get(task.id)).toMatchObject({ status: 'completed', history: [{ status: 'completed' }] })
    }, { timeout: 200, interval: 5 })
    expect(execute).toHaveBeenCalledTimes(2)
  } finally {
    dispose()
  }
  expect(detach).toHaveBeenCalledOnce()
})

it('admits concurrent browser retries as one Finix message without merging sessions or schedules', async () => {
  const store = new MemoryProactivityStore()
  const engine = new ProactivityEngine(store, { execute: async () => ({}) })
  type Row = { id: string }
  type Reply = { ok: true; value: Row | Row[] } | { ok: false }
  let dispatch: (endpoint: string, input: unknown) => Promise<Reply> = async () => {
    throw new Error('Finix RPC handler not registered')
  }
  const connection = {
    rpc: {
      handle: (_route: string, handler: typeof dispatch) => {
        dispatch = handler
        return async () => {}
      },
    },
  }
  const ctx = {
    get: (key: string) => key === 'connection' ? connection : undefined,
    on: () => () => {},
    logger: { warn: () => {} },
  } as never
  // Exercise admission and projection only; do not race startup execution.
  vi.spyOn(engine, 'runDue').mockResolvedValue(undefined)
  const stop = installProactivityRuntime(ctx, engine, 60_000)
  const send = (sessionId: string, instruction: string) => dispatch('finix-chat', { sessionId, instruction })
  try {
    const message = 'Revisar evidencia de prueba\n\n' + 'detalle adicional '.repeat(12) + 'FIN del mensaje'
    const [original, retry, other, recurring] = await Promise.all([
      send('session-a', message), send('session-a', message), send('session-b', message), send('session-a', 'misión: ' + message),
    ])
    expect(original.ok).toBe(true)
    expect(retry).toEqual(original)
    expect(other.ok && recurring.ok).toBe(true)
    expect(other).not.toEqual(original)
    expect(recurring).not.toEqual(original)
    expect((await store.load()).tasks).toHaveLength(3)
    if (!recurring.ok || Array.isArray(recurring.value)) throw new Error('Missing recurring receipt')
    await engine.pause(recurring.value.id)
    expect(await send('session-a', 'misión: ' + message)).toMatchObject({ ok: true, value: { id: recurring.value.id } })
    expect((await store.load()).tasks).toHaveLength(3)
    if (!original.ok || Array.isArray(original.value) || !other.ok) throw new Error('Missing conversation receipts')
    expect(await dispatch('finix-output', { sessionId: 'session-a' })).toMatchObject({
      ok: true, value: [expect.objectContaining({ ...original.value, requestText: message }),
        expect.objectContaining({ id: recurring.value.id })],
    })
    expect(await dispatch('list', {})).not.toEqual(expect.objectContaining({
      value: expect.arrayContaining([expect.objectContaining({ requestText: expect.any(String) as unknown })]) as unknown,
    }))
    expect(await dispatch('finix-output', { sessionId: 'session-a' })).not.toEqual(expect.objectContaining({
      value: expect.arrayContaining([
        expect.objectContaining({ id: recurring.value.id, requestText: expect.any(String) as unknown }),
      ]) as unknown,
    }))
    expect(await dispatch('finix-output', { sessionId: 'session-b' })).toMatchObject({ ok: true, value: [other.value] })
    expect(await dispatch('finix-output', {})).toEqual({ ok: true, value: [] })
    expect(await dispatch('finix-missions', {})).toMatchObject({
      ok: true, value: [expect.objectContaining({ id: recurring.value.id, status: 'paused', executionPolicy: 'companion-local' })],
    })
    const unbound = await dispatch('create', {
      title: 'Misión independiente sintética', instruction: 'Revisar datos sintéticos',
      runAt: new Date(Date.now() + 3_600_000).toISOString(), delivery: 'work', executionPolicy: 'companion-local',
    })
    expect(unbound.ok).toBe(true)
    expect(await dispatch('finix-output', {})).toEqual({ ok: true, value: [] })
    expect(await dispatch('finix-missions', {})).toMatchObject({
      ok: true, value: [expect.objectContaining({ id: recurring.value.id }), unbound.ok ? unbound.value : null],
    })
    for (let i = 0; i < 195; i++) {
      await engine.create(parseFinixChat({ sessionId: 'session-a', instruction: `Tarea de prueba ${i}` }))
    }
    const ordinary = () => dispatch('create', {
      title: 'Última tarea convencional', instruction: 'Verificar el contador sin ejecutar esta tarea',
      runAt: new Date(Date.now() + 60_000).toISOString(),
    })
    const lastSlots = await Promise.all([send('session-a', 'Último A'), ordinary()])
    expect(lastSlots.filter(result => result.ok)).toHaveLength(1)
    expect((await store.load()).tasks).toHaveLength(200)
    expect(await send('session-a', message)).toEqual(original)
    const originalId = original.value.id
    await engine.pause(originalId)
    const feed = await dispatch('finix-output', { sessionId: 'session-a' })
    expect(feed).toMatchObject({ ok: true, value: expect.arrayContaining([
      expect.objectContaining({ id: original.value.id, status: 'paused', requestText: message }),
      expect.objectContaining({ id: recurring.value.id, status: 'paused', editable: true }),
    ]) as unknown })
    if (!feed.ok || !Array.isArray(feed.value)) throw new Error('Missing feed')
    expect(feed.value.find(row => row.id === originalId)).not.toHaveProperty('editable')
    expect(await dispatch('update', { id: original.value.id, instruction: 'Otro encargo' })).toMatchObject({ ok: false })
  } finally {
    stop()
  }
})

it('confirms observation freshness on the host without removing its history', async () => {
  const store = new MemoryProactivityStore()
  const now = new Date()
  await ensureFinixResident(new ProactivityEngine(store, { execute: async () => ({}) }), now)
  const snapshot = await store.load()
  const task = snapshot.tasks[0]
  if (task === undefined) throw new Error('Missing resident task')
  const summary = JSON.stringify({ identity: 'finix', tools: 3, capabilities: 4, degraded: 0,
    failed: 0, repeated: 0, due: 0, running: 0, memory: 'pressure', next: 'resources' })
  const row = { status: 'completed' as const, phase: 'deliver' as const, idempotencyKey: 'resident-check',
    scheduledFor: now.toISOString(), startedAt: now.toISOString(), finishedAt: now.toISOString(), summary }
  await store.save({ ...snapshot, tasks: [{ ...task, history: [row] }] })
  const engine = new ProactivityEngine(store, { execute: async () => ({}) })
  type Dispatch = (endpoint: string, input: unknown) => Promise<unknown>
  let dispatch: Dispatch = async () => { throw new Error('Finix RPC handler not registered') }
  const connection = { rpc: { handle: (_route: string, handler: Dispatch) => {
    dispatch = handler
    return async () => {}
  } } }
  const ctx = { get: (key: string) => key === 'connection' ? connection : undefined,
    on: () => () => {}, logger: { warn: () => {} } } as never
  vi.spyOn(engine, 'runDue').mockResolvedValue(undefined)
  const stop = installProactivityRuntime(ctx, engine, 60_000)
  try {
    expect(await dispatch('finix-output', {})).toMatchObject({
      value: [{ residentObservationCurrent: true, recentHistory: [{ summary }] }],
    })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now.getTime() + 60 * 60_000 + 1)
    const expired = await dispatch('finix-output', {})
    expect(expired).toMatchObject({ value: [{ recentHistory: [{ summary }] }] })
    expect(expired).not.toMatchObject({ value: [{ residentObservationCurrent: true }] })
  } finally {
    vi.useRealTimers()
    stop()
  }
})

it('restores original direct Finix text from disk after a scheduler restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'finix-chat-original-'))
  const path = join(root, 'tasks.json')
  const executor = { execute: async () => ({ summary: 'Synthetic local result' }) }
  try {
    const instruction = 'Primera línea\n\n' + 'contenido adicional '.repeat(12) + 'Última línea'
    const engine = new ProactivityEngine(new JsonProactivityStore(path), executor)
    const task = await engine.create(parseFinixChat({ sessionId: 'retained-finix', instruction }), {
      browserAdmission: 'finix-chat',
    })
    expect(task.title).not.toEqual(instruction)
    const restarted = new ProactivityEngine(new JsonProactivityStore(path), executor)
    expect(await restarted.get(task.id)).toMatchObject({ finixRequestText: instruction, targetAgentId: 'retained-finix' })
    await restarted.runDue(new Date(Date.now() + 1000))
    expect(await new ProactivityEngine(new JsonProactivityStore(path), executor).get(task.id)).toMatchObject({
      finixRequestText: instruction, status: 'completed',
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('reuses the same direct submission after a lost receipt, completion and restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'finix-retry-'))
  const file = join(root, 'tasks.json')
  const execute = vi.fn(async () => ({ summary: 'Synthetic result' }))
  const makeEngine = () => new ProactivityEngine(new JsonProactivityStore(file), { execute })
  const first = makeEngine()
  const send = (engine: ProactivityEngine, sessionId: string, instruction: string, attemptId: string) => {
    const { finixAttemptId, ...input } = parseFinixChat({ sessionId, instruction, attemptId })
    return engine.create(input, {
      browserAdmission: 'finix-chat',
      ...(finixAttemptId === undefined ? {} : { finixAttemptId }),
    })
  }
  const key = 'b527ca9e0fe64b3bb8760997a43adc68'
  const nextKey = 'a57f57e7d7e84a468adbdbf2c98237bb'
  try {
    const accepted = await send(first, 'retry-session', 'Prepare a local summary', key)
    await first.runDue(new Date(Date.now() + 1000))
    const restarted = makeEngine()
    const retry = await send(restarted, 'retry-session', 'Prepare a local summary', key)
    expect(retry).toMatchObject({ id: accepted.id, status: 'completed' })
    await restarted.runDue(new Date(Date.now() + 1000))
    expect(execute).toHaveBeenCalledTimes(1)
    await expect(send(restarted, 'retry-session', 'Different task', key)).rejects.toThrow('different message')
    const intentionalRepeat = await send(restarted, 'retry-session', 'Prepare a local summary', nextKey)
    expect(intentionalRepeat.id).not.toBe(accepted.id)
    const anotherSession = await send(restarted, 'other-session', 'Prepare a local summary', key)
    expect(anotherSession.id).not.toBe(accepted.id)
    expect(await restarted.list()).toHaveLength(3)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('does not recreate a cancelled recurring mission when the original receipt is retried after restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'finix-recurring-retry-'))
  const file = join(root, 'tasks.json')
  const execute = vi.fn(async () => ({ summary: 'Synthetic local result' }))
  const openEngine = () => new ProactivityEngine(new JsonProactivityStore(file), { execute })
  const send = (engine: ProactivityEngine, instruction: string, attemptId: string) => {
    const { finixAttemptId, ...input } = parseFinixChat({ sessionId: 'recurring-retry', instruction, attemptId })
    return engine.create(input, {
      browserAdmission: 'finix-chat',
      ...(finixAttemptId === undefined ? {} : { finixAttemptId }),
    })
  }
  const original = 'misión cada 6 horas: revisar un informe'
  const retryId = '4'.repeat(32)
  try {
    const initial = openEngine()
    const first = await send(initial, original, retryId)
    await initial.cancel(first.id)
    const restarted = openEngine()
    expect(await send(restarted, original, retryId)).toMatchObject({ id: first.id, status: 'cancelled' })
    await expect(send(restarted, 'misión cada 8 horas: revisar un informe', retryId)).rejects.toThrow('different message')
    await expect(send(restarted, 'revisar un informe', retryId)).rejects.toThrow('different message')
    await restarted.runDue(new Date(Date.now() + 1000))
    expect(execute).not.toHaveBeenCalled()
    const deliberate = await send(restarted, original, '5'.repeat(32))
    expect(deliberate.id).not.toBe(first.id)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('does not let a paused direct message change the instruction shown in its original receipt', async () => {
  const store = new MemoryProactivityStore()
  const execute = vi.fn(async () => ({ summary: 'local synthetic answer' }))
  const engine = new ProactivityEngine(store, { execute })
  const original = 'Contar las notas sintéticas'
  const input = parseFinixChat({ sessionId: 'immutable-direct', instruction: original })
  const options = { browserAdmission: 'finix-chat', finixAttemptId: 'b'.repeat(32) } as const
  const task = await engine.create(input, options)
  await engine.pause(task.id)
  await expect(engine.update(task.id, { instruction: 'Ejecutar una tarea distinta' })).rejects.toThrow('ordinary')
  expect(await engine.create(input, options)).toMatchObject({ id: task.id, status: 'paused', instruction: original })
  await engine.resume(task.id)
  await engine.runDue(new Date(Date.now() + 1000))
  expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ instruction: original }))
})

it('preserves a completed direct result if a stale cancel arrives after delivery', async () => {
  const store = new MemoryProactivityStore()
  const execute = vi.fn(async () => ({ summary: 'Resultado sintético verificado' }))
  const engine = new ProactivityEngine(store, { execute })
  const input = parseFinixChat({ sessionId: 'completed-direct', instruction: 'Revisar notas sintéticas' })
  const options = { browserAdmission: 'finix-chat', finixAttemptId: 'c'.repeat(32) } as const
  const task = await engine.create(input, options)
  await engine.runDue(new Date(Date.now() + 1000))
  const completed = await engine.get(task.id)
  expect(completed?.status).toBe('completed')
  expect(await engine.cancel(task.id)).toEqual(completed)

  const restarted = new ProactivityEngine(store, { execute })
  expect(await restarted.create(input, options)).toEqual(completed)
  expect(completed?.history).toEqual([expect.objectContaining({
    status: 'completed',
    summary: 'Resultado sintético verificado',
  })])
  await restarted.runDue(new Date(Date.now() + 2000))
  expect(execute).toHaveBeenCalledTimes(1)
})

it.each([
  ['paused', 'direct'], ['failed', 'direct'], ['paused', 'handoff'], ['failed', 'handoff'],
] as const)('runs a manually resumed %s %s without waiting for the next tick', async (status, work) => {
  const execute = vi.fn(async () => ({ summary: 'Respuesta sintética' }))
  const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute })
  const sessionId = 'finix-resume-wake'
  const instruction = 'Revisar notas sintéticas'
  const request = parseFinixChat({ sessionId, instruction })
  const task = work === 'direct' ? await engine.create(request, { browserAdmission: 'finix-chat' })
    : await engine.create(request, { reuseActiveFinixHandoff: true })
  expect(task.finixRequestText).toBe(work === 'direct' ? instruction : undefined)
  if (status === 'paused') await engine.pause(task.id)
  else {
    execute.mockRejectedValueOnce(new Error('Finix [LOCAL_DISABLED] El motor no está listo.'))
    await engine.runDue(new Date(Date.now() + 1000))
    execute.mockClear()
  }
  expect((await engine.get(task.id))?.status).toBe(status)
  type Reply = { ok: true; value: { id: string; status: string } } | { ok: false }
  let dispatch: (endpoint: string, input: unknown) => Promise<Reply> = async () => {
    throw new Error('Finix RPC handler not registered')
  }
  const ctx = {
    get: (key: string) => key === 'connection' ? {
      rpc: { handle: (_route: string, handler: typeof dispatch) => {
        dispatch = handler
        return async () => {}
      } },
    } : undefined,
    on: () => () => {},
    logger: { warn: () => {} },
  } as never
  const scanFinished = Promise.withResolvers<undefined>()
  const originalRunDue = engine.runDue.bind(engine)
  vi.spyOn(engine, 'runDue').mockImplementationOnce(async (now) => {
    await originalRunDue(now)
    scanFinished.resolve(undefined)
  })
  const dispose = installProactivityRuntime(ctx, engine, 3_600_000)
  try {
    await scanFinished.promise
    expect(execute).not.toHaveBeenCalled()
    expect(await dispatch('resume', { id: task.id })).toMatchObject({
      ok: true, value: { id: task.id, status: 'scheduled' },
    })
    await vi.waitFor(async () => {
      expect(await engine.get(task.id)).toMatchObject({ status: 'completed' })
    }, { timeout: 250, interval: 5 })
    expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      instruction: 'Revisar notas sintéticas',
      task: expect.objectContaining({ id: task.id }) as unknown,
      scheduledFor: task.nextRunAt,
    }))
    expect((await engine.get(task.id))?.history.filter(row => row.status === 'completed')).toHaveLength(1)
  } finally {
    dispose()
  }
})

it('wakes a persisted Finix mission when the owner selects Run now', async () => {
  const store = new MemoryProactivityStore()
  const execute = vi.fn(async () => ({ summary: 'Respuesta sintética' }))
  const seed = new ProactivityEngine(store, { execute })
  const task = await seed.create({
    title: 'Misión sintética', instruction: 'Revisar notas sintéticas', createdBy: 'user',
    runAt: new Date(Date.now() + 3_600_000).toISOString(), recurrence: { kind: 'interval', everyMs: 3_600_000 },
    targetAgentId: 'kira-run-now', delivery: 'work', executionPolicy: 'companion-local',
  })
  const engine = new ProactivityEngine(store, { execute })
  type Reply = { ok: true; value: { id: string; status: string; nextRunAt: string } } | { ok: false }
  let dispatch: (endpoint: string, input: unknown) => Promise<Reply> = async () => {
    throw new Error('Finix RPC handler not registered')
  }
  const ctx = {
    get: (key: string) => key === 'connection' ? {
      rpc: { handle: (_route: string, handler: typeof dispatch) => {
        dispatch = handler
        return async () => {}
      } },
    } : undefined,
    on: () => () => {},
    logger: { warn: () => {} },
  } as never
  const scanFinished = Promise.withResolvers<undefined>()
  const originalRunDue = engine.runDue.bind(engine)
  vi.spyOn(engine, 'runDue').mockImplementationOnce(async (now) => {
    await originalRunDue(now)
    scanFinished.resolve(undefined)
  })
  const dispose = installProactivityRuntime(ctx, engine, 3_600_000)
  try {
    await scanFinished.promise
    expect(execute).not.toHaveBeenCalled()
    const receipt = await dispatch('run-now', { id: task.id })
    expect(receipt).toMatchObject({ ok: true, value: { id: task.id, status: 'scheduled' } })
    await vi.waitFor(async () => {
      expect((await engine.get(task.id))?.history).toHaveLength(1)
    }, { timeout: 250, interval: 5 })
    expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      instruction: 'Revisar notas sintéticas',
      task: expect.objectContaining({ id: task.id, targetAgentId: 'kira-run-now' }) as unknown,
    }))
    expect((await engine.get(task.id))?.status).toBe('scheduled')
    expect((await engine.get(task.id))?.history[0]).toMatchObject({ status: 'completed', summary: 'Respuesta sintética' })
  } finally {
    dispose()
  }
})

it('keeps the delivered Finix result visible while preparing the next occurrence', async () => {
  let failPreparation = false
  const engine = new ProactivityEngine(new MemoryProactivityStore(), {
    execute: async ({ phase, scheduledFor }) => {
      if (phase === 'prepare' && failPreparation) throw new Error('No se pudo preparar la prueba')
      return { summary: (phase === 'prepare' ? 'Borrador sintético ' : 'Entrega sintética ') + scheduledFor }
    },
  })
  const first = Date.now() + 120_000
  const next = first + 120_000
  const firstAt = new Date(first).toISOString()
  const nextAt = new Date(next).toISOString()
  const task = await engine.create({
    title: 'Misión sintética programada', instruction: 'Entregar resumen de prueba',
    targetAgentId: 'finix-recurring-evidence', executionPolicy: 'companion-local', delivery: 'work',
    createdBy: 'user', runAt: firstAt, recurrence: { kind: 'interval', everyMs: 120_000 },
    preparationInstruction: 'Preparar un borrador sintético', prepareLeadMs: 30_000,
  })
  await engine.runDue(new Date(first))
  await engine.runDue(new Date(next - 15_000))
  expect((await engine.get(task.id))?.history.at(-1)).toMatchObject({
    phase: 'prepare', summary: 'Borrador sintético ' + nextAt,
  })
  type Reply = { ok: boolean; value?: unknown }
  let dispatch: (endpoint: string, input: unknown) => Promise<Reply> = async () => {
    throw new Error('Finix RPC handler not registered')
  }
  const ctx = {
    get: (key: string) => key === 'connection' ? {
      rpc: { handle: (_route: string, handler: typeof dispatch) => {
        dispatch = handler
        return async () => {}
      } },
    } : undefined,
    on: () => () => {},
    logger: { warn: () => {} },
  } as never
  const stop = installProactivityRuntime(ctx, engine, 3_600_000)
  const readers = [() => dispatch('finix-output', { sessionId: 'finix-recurring-evidence' }),
    () => dispatch('finix-missions', {})]
  try {
    for (const read of readers) expect(await read()).toMatchObject({
      ok: true, value: [{ id: task.id, status: 'scheduled', nextRunAt: nextAt,
        recentHistory: [{ phase: 'deliver', summary: 'Entrega sintética ' + firstAt }] }],
    })
    await engine.runDue(new Date(next))
    for (const read of readers) expect(await read()).toMatchObject({
      ok: true, value: [{ id: task.id, recentHistory: [
        { phase: 'deliver', summary: 'Entrega sintética ' + firstAt },
        { phase: 'deliver', summary: 'Entrega sintética ' + nextAt },
      ] }],
    })
    failPreparation = true
    await engine.runDue(new Date(next + 120_000 - 15_000))
    for (const read of readers) expect(await read()).toMatchObject({
      ok: true, value: [{ id: task.id, status: 'failed', recentHistory: [
        { phase: 'deliver', summary: 'Entrega sintética ' + firstAt },
        { phase: 'deliver', summary: 'Entrega sintética ' + nextAt },
        { phase: 'prepare', status: 'failed', error: 'No se pudo preparar la prueba' },
      ] }],
    })
  } finally {
    stop()
  }
})

it('keeps private-space tasks out of the old Finix feed and does not accept a reserved session ID on that route', async () => {
  const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
  const reserved = 'reserved-finix-space'
  const ordinary = 'ordinary-finix'
  const hidden = await engine.create(parseFinixChat({ sessionId: reserved, instruction: 'Fixture private task' }, Date.now() + 86_400_000))
  const visible = await engine.create(parseFinixChat({ sessionId: ordinary, instruction: 'Fixture ordinary task' }, Date.now() + 86_400_000))
  let dispatch: (endpoint: string, input: unknown) => Promise<unknown> = async () => { throw new Error('task route missing') }
  const ctx = {
    get: (key: string) => key === 'connection' ? {
      rpc: { handle: (_route: string, handler: typeof dispatch) => { dispatch = handler; return async () => {} } },
    } : undefined,
    on: () => () => {},
    logger: { warn: () => {} },
  } as never
  const stop = installProactivityRuntime(ctx, engine, 3_600_000, undefined, undefined, undefined, id => id === reserved)
  try {
    expect(await dispatch('finix-chat', { sessionId: reserved, instruction: 'Fixture second private task' })).toMatchObject({ ok: false })
    expect(await dispatch('finix-output', { sessionId: reserved })).toMatchObject({
      ok: false, error: { code: 'session-not-found', details: { sessionId: reserved } },
    })
    expect(await dispatch('run-now', { id: hidden.id })).toMatchObject({ ok: false })
    expect(await dispatch('list', {})).toMatchObject({ ok: true, value: [{ id: visible.id }] })
    expect(await dispatch('finix-output', { sessionId: ordinary })).toMatchObject({ ok: true, value: [{ id: visible.id }] })
    expect(await engine.list()).toHaveLength(2)
  } finally {
    stop()
  }
})

it('does not acknowledge an ordinary scheduled task as a one-time Kira handoff', async () => {
  const root = await mkdtemp(join(tmpdir(), 'finix-origin-receipt-'))
  try {
    const path = join(root, 'tasks.json')
    const open = () => new ProactivityEngine(new JsonProactivityStore(path), { execute: async () => ({}) })
    const engine = open()
    const targetAgentId = 'kira-exact'
    const args = { title: 'Revisar evidencia sintética', instruction: 'Lee la nota sintética' }
    const ordinary = await engine.create({
      ...args, runAt: new Date(Date.now() + 3600_000).toISOString(), createdBy: 'user',
      targetAgentId, delivery: 'work', executionPolicy: 'companion-local', senderIdentity: 'harness',
    }, { browserAdmission: 'create' })
    const context = { agent: { id: targetAgentId }, signal: new AbortController().signal } as never
    const handoff = await createFinixDelegateTool(engine).execute(args, context) as { id: string }
    expect(handoff.id).not.toBe(ordinary.id)
    const restarted = open()
    expect(await restarted.get(ordinary.id)).not.toHaveProperty('finixHandoff')
    expect(await restarted.get(handoff.id)).toMatchObject({
      finixHandoff: true, targetAgentId, status: 'scheduled', recurrence: { kind: 'once' },
    })
    expect(await createFinixDelegateTool(restarted).execute(args, context)).toEqual(handoff)
    expect(await restarted.list()).toHaveLength(2)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})


it('does not reuse a scheduled receipt with a recipient as a private Kira handoff', async () => {
  const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
  const targetAgentId = 'kira-route-fixture'
  const args = { title: 'Revisión del fixture', instruction: 'Verifica el dato sintético' }
  const ordinary = await engine.create({
    ...args, delivery: 'work', recipient: 'synthetic-recipient', runAt: new Date(Date.now() + 3600_000).toISOString(), createdBy: 'user',
    targetAgentId, executionPolicy: 'companion-local', senderIdentity: 'auto', attentionMode: 'result',
  })
  const context = { agent: { id: targetAgentId }, signal: new AbortController().signal } as never
  const handoff = await createFinixDelegateTool(engine).execute(args, context) as { id: string }
  expect(handoff.id).not.toBe(ordinary.id)
  expect(await engine.get(handoff.id)).toMatchObject({ finixHandoff: true, delivery: 'work' })
  expect(await createFinixDelegateTool(engine).execute(args, context)).toEqual(handoff)
  expect(await engine.list()).toHaveLength(2)
})

it('still recognizes a retry of a legacy Kira one-shot without asserting its provenance', async () => {
  const root = await mkdtemp(join(tmpdir(), 'finix-legacy-origin-'))
  try {
    const path = join(root, 'tasks.json')
    const open = () => new ProactivityEngine(new JsonProactivityStore(path), { execute: async () => ({}) })
    const context = { agent: { id: 'legacy-kira' }, signal: new AbortController().signal } as never
    const args = { title: 'Revisión', instruction: 'Revisa el dato sintético' }
    const saved = await createFinixDelegateTool(open()).execute(args, context) as { id: string }
    const ledger = await readFile(path, 'utf8')
    expect(ledger).toMatch(/"finixHandoff":\s*true/u)
    await writeFile(path, ledger.replace(/"finixHandoff":\s*true,?/u, ''), 'utf8')
    const restarted = open()
    expect(await createFinixDelegateTool(restarted).execute(args, context)).toEqual(saved)
    expect(await restarted.get(saved.id)).not.toHaveProperty('finixHandoff')
    expect(await restarted.list()).toHaveLength(1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('projects durable marked receipts only for authorized exact sessions after restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'finix-status-ledger-'))
  try {
    const path = join(root, 'tasks.json')
    const open = () => new ProactivityEngine(new JsonProactivityStore(path), {
      execute: async () => ({ summary: 'Synthetic private result' }),
    })
    const engine = open()
    const origin = 'kira-in-workspace'
    const args = { title: 'Revisión sintética', instruction: 'Never project this instruction' }
    const make = (id: string) => createFinixDelegateTool(engine).execute(
      args, { agent: { id }, signal: new AbortController().signal } as never,
    ) as Promise<{ id: string }>
    const one = await make(origin)
    await make('kira-in-other-workspace')
    await engine.create({
      ...args, createdBy: 'user', targetAgentId: origin, executionPolicy: 'companion-local',
      delivery: 'work', runAt: new Date(Date.now() + 3600_000).toISOString(),
    })
    const restarted = open()
    await restarted.runDue(new Date())
    const rows = await open().finixHandoffStatuses(new Set([origin]), new AbortController().signal)
    expect(rows).toEqual([{
      originSessionId: origin, id: one.id, title: args.title, status: 'completed',
      nextRunAt: expect.any(String) as unknown, resultAt: expect.any(String) as unknown,
    }])
    const resultAt = rows[0]?.resultAt
    if (resultAt === undefined) throw new Error('Missing durable result revision')
    const signal = new AbortController().signal
    expect(await open().finixHandoffResult(new Set([origin]), one.id, resultAt, signal)).toEqual({
      originSessionId: origin, id: one.id, finishedAt: resultAt, text: 'Synthetic private result', truncated: false,
    })
    expect(await open().finixHandoffResult(new Set(['kira-in-other-workspace']), one.id, resultAt, signal)).toBeUndefined()
    expect(await open().finixHandoffResult(new Set([origin]), one.id, '1970-01-01T00:00:00.000Z', signal)).toBeUndefined()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
