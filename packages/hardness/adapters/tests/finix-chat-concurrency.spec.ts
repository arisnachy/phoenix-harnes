import { Context } from '@phoenix-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { MemoryProactivityStore, ProactivityEngine, type ProactivityTask } from '../src/proactivity-engine.ts'
import { installProactivityRuntime } from '../src/proactivity-runtime.ts'

type Reply = { ok: true; value: Pick<ProactivityTask, 'id' | 'status' | 'recurrence'> } | { ok: false; error: { message: string } }
type Handler = (endpoint: string, input: unknown) => Promise<Reply>

function browserTasks() {
  const ctx = new Context()
  const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
  // These tests exercise submission and the ledger, not the background timer.
  vi.spyOn(engine, 'runDue').mockResolvedValue(undefined)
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
  return { engine, rpc, dispose }
}

describe('Finix local browser submissions', () => {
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
