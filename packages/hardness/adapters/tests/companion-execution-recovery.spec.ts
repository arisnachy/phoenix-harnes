import { parseFinixChat } from '../src/proactivity-rpc-input.ts'
import { describe, expect, it, vi } from 'vitest'
import { companionGreeting, companionFailure } from '../src/companion-local-policy.ts'
import { createProactivityExecutor } from '../src/proactivity-runtime.ts'
import { ProactivityDeferredError, MemoryProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
describe('Finix execution recovery', () => {
  it('handles exact greetings without an agent, model or tool provider', async () => {
    const get = vi.fn(() => undefined)
    const executor = createProactivityExecutor({ get, roots: () => [], list: () => [] }, undefined, { pollMs: 15000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000 })
    const engine = new ProactivityEngine(new MemoryProactivityStore(), executor)
    const task = await engine.create({ title: 'hola', instruction: 'hola', runAt: new Date().toISOString(), createdBy: 'user', delivery: 'work', executionPolicy: 'companion-local' })
    await engine.runDue(new Date())
    const result = await engine.get(task.id)
    expect(result?.status).toBe('completed')
    expect(result?.history.at(-1)?.summary).toContain('¡Hola!')
    expect(get).not.toHaveBeenCalled()
  })
  it('keeps a deferred mission pending without spending failure attempts', async () => {
    let busy = true
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => {
      if (busy) throw new ProactivityDeferredError('GPU busy')
      return { summary: 'done' }
    } })
    const task = await engine.create({
      title: 'Read', instruction: 'Read status', runAt: new Date().toISOString(),
      createdBy: 'user', delivery: 'work', executionPolicy: 'companion-local',
    })
    await engine.runDue(new Date())
    expect((await engine.get(task.id))?.status).toBe('scheduled')
    expect((await engine.get(task.id))?.history).toHaveLength(0)
    busy = false
    await engine.runDue(new Date())
    expect((await engine.get(task.id))?.status).toBe('completed')
  })
  it('does not treat requests or questions as greetings', () => {
    expect(companionGreeting('¡Hola, Finix!')).toContain('¡Hola!')
    expect(companionGreeting('hola, revisa mis archivos')).toBeUndefined()
    expect(companionGreeting('¿Puedes ayudarme?')).toBeUndefined()
  })
  it('classifies known local engine failures without exposing raw diagnostic content', () => {
    expect(companionFailure('error', 'Phoenix Local está apagado en Settings. secret=abc')).toContain('[LOCAL_DISABLED]')
    expect(companionFailure('error', 'No hay memoria libre suficiente')).toContain('[LOCAL_MEMORY]')
    expect(companionFailure('error', 'pi-ai stream idle timeout')).toContain('[LOCAL_TIMEOUT]')
    expect(companionFailure('error', 'secret=abc')).not.toContain('secret=abc')
    expect(companionFailure('error', 'unclassified')).toContain('[LOCAL_UNKNOWN]')
  })
})


describe('Finix video completion', () => {
  const request = parseFinixChat({ sessionId: 'agent-a', instruction: 'Hazme un video corto' })
  function exercise(events: unknown[], withRenderer = true) {
    const start = vi.fn(async () => ({ result: Promise.resolve({
      stopReason: 'completed', output: [{ type: 'text', text: 'Plan: remate.' }],
    }), localAgent: { session: { events } }, dispose: async () => {} }))
    const parent = { ctx: { tools: { schemas: () => withRenderer ? [
      { name: 'local_video_generation' }, { name: 'local_video_status' }, { name: 'bash' },
    ] : [] } } }
    const store = new MemoryProactivityStore()
    const adapter = createProactivityExecutor({ get: () => parent } as never, {
      getProvider: () => ({ capabilities: { toolFilter: true, persona: true } }), start,
    } as never, { pollMs: 1000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000 })
    return { start, engine: new ProactivityEngine(store, adapter) }
  }
  it('keeps the permission through persistence and accepts only a real renderer receipt', async () => {
    const { start, engine } = exercise([
      { type: 'tool/call', data: { name: 'local_video_generation', callId: 'video' } },
      { type: 'tool/result', data: { message: { source: { callId: 'video' },
        content: [{ type: 'tool-result', toolCallId: 'video', content: [{ type: 'text', text: 'Video local generado: C:/test/corto.mp4' }] }] } } },
    ])
    const task = await engine.create(request)
    expect((await engine.get(task.id))?.companionLocalVideo).toBe(true)
    await engine.runDue(new Date())
    expect(start).toHaveBeenCalledWith('spawn', expect.objectContaining({
      toolFilter: { allow: ['tool_search', 'local_video_status', 'local_video_generation'] },
      agentOptions: { provider: 'phoenix-local', model: 'phoenix-local' },
    }))
    expect((await engine.get(task.id))?.history.at(-1)).toMatchObject({
      status: 'completed', summary: 'Video local generado: C:/test/corto.mp4',
    })
  })
  it('does not mark a plan-only response completed or fall back when the renderer is missing', async () => {
    for (const available of [true, false]) {
      const { engine, start } = exercise([], available)
      const task = await engine.create(request)
      await engine.runDue(new Date())
      expect((await engine.get(task.id))?.history.at(-1)?.status).toBe('failed')
      if (!available) expect(start).not.toHaveBeenCalled()
    }
  })
})
