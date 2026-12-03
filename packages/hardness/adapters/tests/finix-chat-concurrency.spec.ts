import { Context } from '@phoenix-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { MemoryProactivityStore, ProactivityEngine, type ProactivityExecution, type ProactivityTask } from '../src/proactivity-engine.ts'
import { installProactivityRuntime } from '../src/proactivity-runtime.ts'

type Reply = { ok: true; value: Pick<ProactivityTask, 'id' | 'status' | 'recurrence'> } | { ok: false; error: { message: string } }
type Handler = (endpoint: string, input: unknown) => Promise<Reply>

function browserTasks(execute?: ConstructorParameters<typeof ProactivityEngine>[1]['execute']) {
  const ctx = new Context()
  const store = new MemoryProactivityStore()
  const engine = new ProactivityEngine(store, { execute: execute ?? (async () => ({})) })
  if (execute === undefined) {
    // Admission-only tests must not allow the pump to complete pending submissions.
    vi.spyOn(engine, 'runDue').mockResolvedValue(undefined)
  }
  let handler: Handler | undefined
  ctx.provide('connection', {
    rpc: { handle(path: string, mount: Handler, options: unknown) {
      expect(path).toBe('/phoenix-tasks')
      expect(options).toEqual({ authority: 'loopback' })
      handler = mount
      return async () => { handler = undefined }
    } },
  } as never)
  const dispose = installProactivityRuntime(ctx, engine, 60_000)
  const rpc: Handler = async (endpoint, input) => {
    if (handler === undefined) throw new Error('task endpoint was not mounted')
    return handler(endpoint, input)
  }
  return { engine, rpc, dispose, store }
}

describe('Finix local browser submissions', () => {
  it('wakes a direct turn promptly and remembers arrivals during an active pump', async () => {
    const firstAnswer = Promise.withResolvers<string>()
    const execute = vi.fn(async ({ instruction }: { instruction: string }) => ({
      summary: instruction === 'Primera pregunta' ? await firstAnswer.promise : 'Segunda respuesta',
    }))
    const { engine, rpc, dispose } = browserTasks(execute)
    try {
      const first = await rpc('finix-chat', { sessionId: 'a', instruction: 'Primera pregunta' })
      if (!first.ok) throw new Error(first.error.message)
      // The timer is set to 60 seconds; an interactive message must wake it now.
      await vi.waitFor(() => { expect(execute).toHaveBeenCalledTimes(1) }, { timeout: 700, interval: 10 })
      expect((await engine.get(first.value.id))?.status).toBe('running')
      const second = await rpc('finix-chat', { sessionId: 'a', instruction: 'Segunda pregunta' })
      if (!second.ok) throw new Error(second.error.message)
      expect(await rpc('finix-chat', { sessionId: 'a', instruction: 'Segunda pregunta' })).toEqual(second)
      expect(execute).toHaveBeenCalledTimes(1)
      firstAnswer.resolve('Primera respuesta')
      await vi.waitFor(async () => {
        expect(await engine.get(second.value.id)).toMatchObject({
          status: 'completed', history: [{ status: 'completed', summary: 'Segunda respuesta' }],
        })
      }, { timeout: 700, interval: 10 })
      expect(execute.mock.calls.map(([input]) => input.instruction)).toEqual(['Primera pregunta', 'Segunda pregunta'])
    } finally {
      firstAnswer.resolve('Primera respuesta')
      dispose()
    }
  })

  it('wakes the host for a durable Kira handoff without waiting for the poll interval', async () => {
    const execute = vi.fn(async (input: ProactivityExecution) => ({
      summary: 'Handoff: ' + input.instruction,
    }))
    const { engine, rpc, dispose, store } = browserTasks(execute)
    try {
      const first = await rpc('finix-chat', { sessionId: 'a', instruction: 'Consulta directa' })
      if (!first.ok) throw new Error(first.error.message)
      await vi.waitFor(async () => {
        expect(await engine.get(first.value.id)).toMatchObject({ status: 'completed' })
      }, { timeout: 700, interval: 10 })

      const request = { title: 'Revisión', instruction: 'Verifica el estado', targetAgentId: 'a' }
      vi.spyOn(store, 'save').mockRejectedValueOnce(new Error('ledger write failed'))
      await expect(engine.createFinixDelegation(request)).rejects.toThrow('ledger write failed')
      expect(await engine.list()).toHaveLength(1)
      expect(execute).toHaveBeenCalledTimes(1)

      const delegated = await engine.createFinixDelegation(request)
      await vi.waitFor(async () => {
        expect(await engine.get(delegated.id)).toMatchObject({
          status: 'completed', finixOrigin: 'delegated',
          history: [{ status: 'completed', summary: 'Handoff: Verifica el estado' }],
        })
      }, { timeout: 700, interval: 10 })
      expect(execute.mock.calls.map(([input]) => input.task.id)).toEqual([first.value.id, delegated.id])
    } finally { dispose() }
  })

  it('yields an active local mission only for direct chat in its session and resumes the same occurrence', async () => {
    const firstLease = Promise.withResolvers<ProactivityExecution>()
    const release = Promise.withResolvers<string>()
    const execute = vi.fn(async (input: ProactivityExecution) => {
      if (execute.mock.calls.length === 1) {
        firstLease.resolve(input)
        input.signal?.addEventListener('abort', () => { release.resolve('no publicar') }, { once: true })
        return { summary: await release.promise }
      }
      return { summary: 'Listo: ' + input.instruction }
    })
    const { engine, rpc, dispose, store } = browserTasks(execute)
    let originalPass: Promise<void> | undefined
    try {
      const recurring = await rpc('finix-chat', { sessionId: 'a', instruction: 'misión: Revisa recursos' })
      if (!recurring.ok) throw new Error(recurring.error.message)
      originalPass = engine.runDue()
      const initial = await firstLease.promise
      expect(initial.task.id).toBe(recurring.value.id)
      vi.spyOn(store, 'save').mockRejectedValueOnce(new Error('ledger write failed'))
      expect(await rpc('finix-chat', { sessionId: 'a', instruction: 'No se pudo guardar' })).toMatchObject({ ok: false })
      expect(initial.signal?.aborted).toBe(false)
      expect(await engine.list()).toHaveLength(1)
      const other = await rpc('finix-chat', { sessionId: 'b', instruction: 'Chat en otra sesión' })
      if (!other.ok) throw new Error(other.error.message)
      expect(initial.signal?.aborted).toBe(false)
      const direct = await rpc('finix-chat', { sessionId: 'a', instruction: 'Dame el estado' })
      if (!direct.ok) throw new Error(direct.error.message)
      expect(initial.signal?.aborted).toBe(true)
      await originalPass
      await vi.waitFor(async () => {
        expect(await engine.get(recurring.value.id)).toMatchObject({
          status: 'scheduled', history: [{
            status: 'completed', idempotencyKey: initial.idempotencyKey, scheduledFor: initial.scheduledFor,
            summary: 'Listo: Revisa recursos',
          }],
        })
      }, { timeout: 700, interval: 10 })
      expect(execute.mock.calls.map(([input]) => input.task.id)).toEqual([
        recurring.value.id, other.value.id, direct.value.id, recurring.value.id,
      ])
      expect(await engine.get(direct.value.id)).toMatchObject({ status: 'completed' })
    } finally {
      release.resolve('limpieza de prueba')
      await originalPass
      dispose()
    }
  })

  it('projects Finix results for the requested conversation without changing the global task list', async () => {
    const { engine, rpc, dispose } = browserTasks()
    try {
      const own = await rpc('finix-chat', { sessionId: 'a', instruction: 'Conversación A' })
      const other = await rpc('finix-chat', { sessionId: 'b', instruction: 'Conversación B' })
      if (!own.ok || !other.ok) throw new Error('missing browser tasks')
      const delegated = await engine.createFinixDelegation({
        title: 'Encargo explícito', instruction: 'Encargo explícito', targetAgentId: 'a',
      })
      const unrelated = await engine.create({
        title: 'Tarea sin vínculo', instruction: 'No pertenece al chat', targetAgentId: 'a',
        runAt: new Date().toISOString(), delivery: 'work', createdBy: 'user', executionPolicy: 'companion-local',
      })
      const resident = await engine.create({
        title: 'Estado del sistema', instruction: 'Resumen de salud', runAt: new Date().toISOString(),
        delivery: 'work', createdBy: 'system', executionPolicy: 'companion-resident',
      })
      expect(await rpc('finix-feed', { sessionId: 'a' })).toMatchObject({
        ok: true, value: [{ id: own.value.id }, { id: delegated.id }, { id: resident.id }],
      })
      expect(await rpc('finix-feed', { sessionId: 'b' })).toMatchObject({ ok: true, value: [{ id: other.value.id }, { id: resident.id }] })
      expect(await rpc('finix-feed', {})).toMatchObject({ ok: true, value: [{ id: resident.id }] })
      expect(await rpc('finix-feed', { sessionId: 'a', includeHidden: true })).toMatchObject({ ok: false })
      expect(await rpc('list', {})).toMatchObject({
        ok: true, value: [{ id: own.value.id }, { id: other.value.id }, { id: delegated.id }, { id: unrelated.id }, { id: resident.id }],
      })
    } finally { dispose() }
  })

  it('coalesces simultaneous requests only in the same session and recurrence, including paused missions', async () => {
    const { engine, rpc, dispose } = browserTasks()
    try {
      const message = { sessionId: 'a', instruction: 'misión cada 2 horas: Revisa el estado' }
      const [first, second, otherSession, otherInterval] = await Promise.all([
        rpc('finix-chat', message),
        rpc('finix-chat', message),
        rpc('finix-chat', { ...message, sessionId: 'b' }),
        rpc('finix-chat', { ...message, instruction: 'misión cada 3 horas: Revisa el estado' }),
      ])
      expect(first).toEqual(second)
      expect(first).not.toEqual(otherSession)
      expect(first).not.toEqual(otherInterval)
      expect(await engine.list()).toHaveLength(3)
      if (!first.ok) throw new Error(first.error.message)
      await engine.pause(first.value.id)
      expect(await rpc('finix-chat', message)).toMatchObject({ ok: true, value: { id: first.value.id, status: 'paused' } })
      expect(await engine.list()).toHaveLength(3)
    } finally { dispose() }
  })

  it('keeps a Kira handoff distinct from a direct message with identical text', async () => {
    const { engine, rpc, dispose } = browserTasks()
    try {
      const instruction = 'Revisa el estado'
      const handoff = await engine.createFinixDelegation({ title: instruction, instruction, targetAgentId: 'a' })
      const message = await rpc('finix-chat', { sessionId: 'a', instruction })
      if (!message.ok) throw new Error(message.error.message)
      expect(message.value.id).not.toBe(handoff.id)
      expect(await rpc('finix-chat', { sessionId: 'a', instruction })).toEqual(message)
      expect(await engine.createFinixDelegation({ title: instruction, instruction, targetAgentId: 'a' })).toEqual(handoff)
      expect(await engine.list()).toHaveLength(2)
    } finally { dispose() }
  })

  it('shares the last permitted browser task slot across ordinary and Finix submissions', async () => {
    const { engine, rpc, dispose } = browserTasks()
    try {
      const runAt = new Date(Date.now() + 60_000).toISOString()
      for (let i = 0; i < 199; i++) {
        await engine.create({ title: 'Existing', instruction: 'Existing', runAt, createdBy: 'user' })
      }
      const hidden = await engine.create({
        title: 'Revisa el estado', instruction: 'Revisa el estado', runAt, createdBy: 'user',
        targetAgentId: 'a', delivery: 'work', executionPolicy: 'companion-local', visibility: 'surprise',
      })
      const [finix, ordinary] = await Promise.all([
        rpc('finix-chat', { sessionId: 'a', instruction: 'Revisa el estado' }),
        rpc('create', { title: 'Otra tarea', instruction: 'Revisa el estado', runAt }),
      ])
      if (!finix.ok) throw new Error(finix.error.message)
      expect(finix.value.id).not.toBe(hidden.id)
      expect(ordinary).toMatchObject({
        ok: false, error: { message: 'scheduled task limit reached; archive or cancel an existing task' },
      })
      expect(await engine.list()).toHaveLength(200)
      expect(await engine.list({ includeHidden: true })).toHaveLength(201)
      expect(await rpc('finix-chat', { sessionId: 'a', instruction: 'Revisa el estado' })).toEqual(finix)
    } finally { dispose() }
  })
})
