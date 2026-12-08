import { describe, expect, it, vi } from 'vitest'
import { companionGreeting, companionFailure } from '../src/companion-local-policy.ts'
import { acquireExecutionAgent, createProactivityExecutor } from '../src/proactivity-runtime.ts'
import { parseFinixChat } from '../src/proactivity-rpc-input.ts'
import { MemoryProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
describe('Finix execution recovery', () => {
  it('forwards cancellation into persisted session restoration and releases a late handle', async () => {
    const controller = new AbortController()
    const stop = new Error('mission cancelled while loading')
    const dispose = vi.fn(async () => {})
    const pending = Promise.withResolvers<{ agent: { id: string }; dispose: typeof dispose }>()
    const resume = vi.fn(() => pending.promise)
    const registry = { get: () => undefined, resume, roots: () => [], list: () => [] }
    const result = acquireExecutionAgent(registry as never, 'finix-session', {
      pollMs: 15_000, privateWorkProvider: 'spawn', privateWorkResultChars: 2_000,
    }, controller.signal)
    controller.abort(stop)
    pending.resolve({ agent: { id: 'finix-session' }, dispose })
    await expect(result).rejects.toBe(stop)
    expect(resume).toHaveBeenCalledExactlyOnceWith({ resumeSessionId: 'finix-session', signal: controller.signal })
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('defers when a persisted mission resumes a different workspace', async () => {
    const dispose = vi.fn(async () => {})
    const resume = vi.fn(async () => ({ agent: { id: 'unrelated-session' }, dispose }))
    const roots = vi.fn(() => [{ id: 'kira-session' }])
    const registry = { get: () => undefined, resume, roots, list: roots }
    await expect(acquireExecutionAgent(registry as never, 'finix-session', {
      pollMs: 15_000, privateWorkProvider: 'spawn', privateWorkResultChars: 2_000,
    })).rejects.toThrow('resumed agent did not match the requested session')
    expect(resume).toHaveBeenCalledExactlyOnceWith({ resumeSessionId: 'finix-session' })
    expect(dispose).toHaveBeenCalledOnce()
    expect(roots).not.toHaveBeenCalled()
  })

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
  it('propagates a durable cancellation to the actual local spawn seam and disposes it', async () => {
    const parent = { session: { events: [] }, ctx: { tools: { schemas: () => [] } } }
    const started = Promise.withResolvers<AbortSignal>()
    const dispose = vi.fn(async () => undefined)
    const start = vi.fn(async (_provider: string, request: { signal: AbortSignal }) => {
      const result = new Promise(resolve => {
        request.signal.addEventListener('abort', () => resolve({ stopReason: 'aborted', output: [] }), { once: true })
      })
      started.resolve(request.signal)
      return { result, dispose }
    })
    const executor = createProactivityExecutor(
      { get: () => parent, roots: () => [], list: () => [] } as never,
      { getProvider: () => ({ capabilities: { toolFilter: true, persona: true } }), start } as never,
      { pollMs: 15_000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000 },
    )
    const engine = new ProactivityEngine(new MemoryProactivityStore(), executor)
    const task = await engine.create({
      title: 'Prueba Finix', targetAgentId: 'session-fixture', instruction: 'Resume estas notas sintéticas.',
      runAt: '2026-09-13T15:00:00.000Z', createdBy: 'user', delivery: 'work', executionPolicy: 'companion-local',
    })
    const running = engine.runDue(new Date('2026-09-13T16:00:00.000Z'))
    const signal = await started.promise
    expect(signal.aborted).toBe(false)
    await engine.cancel(task.id)
    expect(signal.aborted).toBe(true)
    await running
    expect(dispose).toHaveBeenCalledOnce()
    expect(await engine.get(task.id)).toMatchObject({ status: 'cancelled', history: [] })
  })
  it.each([true, false])('yields to the originating Kira turn only for background work: %s', async background => {
    const parent = { status: 'running', session: { events: [] }, ctx: { tools: { schemas: () => [] } } }
    const start = vi.fn(async () => ({
      result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'Resultado sintético' }] }),
      dispose: async () => undefined,
    }))
    const executor = createProactivityExecutor(
      { get: () => parent, roots: () => [parent], list: () => [parent] } as never,
      { getProvider: () => ({ capabilities: { toolFilter: true, persona: true } }), start } as never,
      { pollMs: 15_000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000 },
    )
    const engine = new ProactivityEngine(new MemoryProactivityStore(), executor)
    const instruction = 'Resume notas sintéticas.'
    const runAt = '2026-09-13T15:00:00.000Z'
    const task = background
      ? await engine.create({
        title: 'Prueba Finix', targetAgentId: 'session-fixture', instruction,
        runAt, createdBy: 'user', delivery: 'work', executionPolicy: 'companion-local',
      })
      : await engine.create(parseFinixChat({ sessionId: 'session-fixture', instruction }, Date.parse(runAt)), {
        browserAdmission: 'finix-chat',
      })
    const now = new Date('2026-09-13T16:00:00.000Z')
    await engine.runDue(now)
    if (background) {
      expect(start).not.toHaveBeenCalled()
      expect(await engine.get(task.id)).toMatchObject({ status: 'scheduled', history: [], nextRunAt: task.nextRunAt })
      parent.status = 'idle'
      await engine.runDue(now)
    }
    expect(start).toHaveBeenCalledOnce()
    expect(await engine.get(task.id)).toMatchObject({ status: 'completed', history: [{ status: 'completed' }] })
  })

  it.each(['startup', 'result'] as const)('keeps a raw local %s failure out of mission history', async stage => {
    const parent = { session: { events: [] }, ctx: { tools: { schemas: () => [] } } }
    const failure = new Error('No hay memoria libre suficiente. private-fixture-secret')
    const dispose = vi.fn(async () => undefined)
    const start = vi.fn(async () => {
      if (stage === 'startup') throw failure
      return { result: Promise.reject(failure), dispose }
    })
    const executor = createProactivityExecutor(
      { get: () => parent, roots: () => [], list: () => [] } as never,
      { getProvider: () => ({ capabilities: { toolFilter: true, persona: true } }), start } as never,
      { pollMs: 15_000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000 },
    )
    const engine = new ProactivityEngine(new MemoryProactivityStore(), executor)
    const task = await engine.create({
      title: 'Prueba Finix', targetAgentId: 'session-fixture', instruction: 'Resume notas sintéticas.',
      runAt: '2026-09-13T15:00:00.000Z', createdBy: 'user', delivery: 'work', executionPolicy: 'companion-local',
    })
    await engine.runDue(new Date('2026-09-13T16:00:00.000Z'))
    const result = await engine.get(task.id)
    expect(result?.history.at(-1)).toMatchObject({
      status: 'failed', error: expect.stringContaining('[LOCAL_MEMORY]'),
    })
    expect(JSON.stringify(result)).not.toContain('private-fixture-secret')
    expect(start).toHaveBeenCalledOnce()
    expect(dispose).toHaveBeenCalledTimes(stage === 'startup' ? 0 : 1)
  })

  it('records a fixed explanation when the local provider fence rejects a mission route', async () => {
    const parent = { session: { events: [] }, ctx: { tools: { schemas: () => [] } } }
    const dispose = vi.fn(async () => undefined)
    const start = vi.fn(async () => ({
      result: Promise.resolve({ stopReason: 'error', output: [], diagnostic: 'private-value' }),
      localAgent: { session: { events: [{
        type: 'turn/end', data: { reason: { kind: 'error', error: {
          code: 'PROVIDER_RESTRICTED', message: 'private-route',
        } } },
      }] } },
      dispose,
    }))
    const executor = createProactivityExecutor(
      { get: () => parent, roots: () => [], list: () => [] } as never,
      { getProvider: () => ({ capabilities: { toolFilter: true, persona: true } }), start } as never,
      { pollMs: 15_000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000 },
    )
    const engine = new ProactivityEngine(new MemoryProactivityStore(), executor)
    const task = await engine.create({
      title: 'Prueba Finix', targetAgentId: 'session-fixture', instruction: 'Resume estas notas sintéticas.',
      runAt: '2026-09-13T15:00:00.000Z', createdBy: 'user', delivery: 'work', executionPolicy: 'companion-local',
    })
    await engine.runDue(new Date('2026-09-13T16:00:00.000Z'))
    const result = await engine.get(task.id)
    expect(result?.history.at(-1)).toMatchObject({
      status: 'failed', error: expect.stringContaining('[LOCAL_ROUTE_BLOCKED]'),
    })
    expect(JSON.stringify(result)).not.toContain('private-')
    expect(start).toHaveBeenCalledOnce()
    expect(dispose).toHaveBeenCalledOnce()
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
    expect(companionFailure('error', 'PROVIDER_RESTRICTED in raw output')).toContain('[LOCAL_UNKNOWN]')
  })
})

it('does not adopt a dedicated Finix session for a legacy mission, including the untargeted fallback', async () => {
  const dedicated = { id: 'dedicated-finix' }
  const ordinary = { id: 'kira-ordinary' }
  const get = vi.fn(() => dedicated)
  const resume = vi.fn()
  const roots = vi.fn(() => [dedicated, ordinary])
  const registry = { get, resume, roots, list: roots }
  const config = {
    pollMs: 15_000, privateWorkProvider: 'spawn', privateWorkResultChars: 2_000,
    isDedicatedSession: (id: string) => id === dedicated.id,
  }

  await expect(acquireExecutionAgent(registry as never, dedicated.id, config)).rejects.toThrow(/dedicated Finix/u)
  expect(get).not.toHaveBeenCalled()
  expect(resume).not.toHaveBeenCalled()
  expect(roots).not.toHaveBeenCalled()
  expect((await acquireExecutionAgent(registry as never, undefined, config)).agent.id).toBe(ordinary.id)
})
