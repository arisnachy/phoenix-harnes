import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import { agentEvents, type Agent } from '@phoenix-ai/dsh-agent'
import { createUserMessage } from '@phoenix-ai/dsh-llm'
import type { HostConnectionHandle } from '@phoenix-ai/dsh-client-connection'
import { createForegroundPriority, createProactivityExecutor, installProactivityRuntime } from '../src/proactivity-runtime.ts'
import { MemoryProactivityStore, ProactivityDeferredError, ProactivityEngine } from '../src/proactivity-engine.ts'

function priorityFixture() {
  let busy = false
  const watches = new Set<() => void>()
  return {
    isBusy: () => busy,
    subscribe: (callback: () => void) => { watches.add(callback); return () => { watches.delete(callback) } },
    userStarts: () => { busy = true; for (const callback of watches) callback() },
    userStops: () => { busy = false },
    count: () => watches.size,
  }
}

function setup(priority = priorityFixture(), holdFirst = false, companionCycleMaxMs?: number, backgroundResources?: import('../src/background-resource-governor.ts').BackgroundResourceGate) {
  let notifyStarted: (() => void) | undefined
  const started = new Promise<void>((resolve) => { notifyStarted = resolve })
  const dispose = vi.fn(async () => {})
  type Output = { stopReason: 'aborted' | 'completed'; output: { type: 'text'; text: string }[] }
  let calls = 0
  let finishFirst: (() => void) | undefined
  const start = vi.fn(async (_provider: string, options: { signal: AbortSignal }) => {
    calls++
    const result: Promise<Output> = holdFirst && calls === 1
      ? new Promise((resolve) => {
        finishFirst = () => {resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'Verified finding' }] })}
        options.signal.addEventListener('abort', () => {resolve({ stopReason: 'aborted', output: [] })}, { once: true })
      })
      : Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'Verified finding' }] })
    notifyStarted?.()
    return { result, dispose }
  })
  const parent = { ctx: { tools: { schemas: () => [] } } }
  const executor = createProactivityExecutor({ get: () => parent, roots: () => [], list: () => [] } as never,
    { getProvider: () => ({ capabilities: { toolFilter: true, persona: true } }), start } as never,
    { pollMs: 1000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000, foregroundPriority: priority,
      ...(companionCycleMaxMs === undefined ? {} : { companionCycleMaxMs }),
      ...(backgroundResources === undefined ? {} : { backgroundResources }) })
  return {
    engine: new ProactivityEngine(new MemoryProactivityStore(), executor), start, started, dispose, priority,
    finishFirst: () => finishFirst?.(),
  }
}

const now = new Date('2026-12-30T22:30:00.000Z')
const createRecurring = (engine: ProactivityEngine) => engine.create({
  title: 'Local review', instruction: 'Review local status', runAt: now.toISOString(),
  createdBy: 'user', targetAgentId: 'agent-a', delivery: 'work', executionPolicy: 'companion-local',
  recurrence: { kind: 'interval', everyMs: 300_000 },
})

describe('foreground takes priority over recurring autonomous work', () => {
  it('keeps the same due occurrence pending if the user is already active, then automatically executes it', async () => {
    const { engine, priority, start } = setup()
    const task = await createRecurring(engine)
    priority.userStarts()
    await engine.runDue(now)
    expect(start).not.toHaveBeenCalled()
    expect(await engine.get(task.id)).toMatchObject({ status: 'scheduled', nextRunAt: task.nextRunAt, history: [] })
    priority.userStops()
    await engine.runDue(now)
    expect(start).toHaveBeenCalledOnce()
    expect((await engine.get(task.id))?.history).toMatchObject([{ status: 'completed', scheduledFor: task.nextRunAt }])
    expect(priority.count()).toBe(0)
  })
  it('aborts only its own recurring read-only child when user input arrives, then resumes the same occurrence without a failed attempt', async () => {
    const { engine, priority, start, started, dispose } = setup(priorityFixture(), true)
    const task = await createRecurring(engine)
    const pass = engine.runDue(now)
    await started
    priority.userStarts()
    await pass
    expect(dispose).toHaveBeenCalledOnce()
    expect(await engine.get(task.id)).toMatchObject({ status: 'scheduled', nextRunAt: task.nextRunAt, history: [] })
    expect(priority.count()).toBe(0)
    priority.userStops()
    await engine.runDue(now)
    expect(start).toHaveBeenCalledTimes(2)
    expect((await engine.get(task.id))?.history).toMatchObject([{ status: 'completed', scheduledFor: task.nextRunAt }])
    expect(priority.count()).toBe(0)
  }, 3000)
  it('does not interrupt an explicit one-shot local work request', async () => {
    const { engine, priority, start } = setup()
    const task = await engine.create({ title: 'Request', instruction: 'Review local status', runAt: now.toISOString(),
      createdBy: 'user', targetAgentId: 'agent-a', delivery: 'work', executionPolicy: 'companion-local' })
    priority.userStarts()
    await engine.runDue(now)
    expect(start).toHaveBeenCalledOnce()
    expect((await engine.get(task.id))?.status).toBe('completed')
    expect(priority.count()).toBe(0)
  })
})

describe('bounded recurring companion cycles', () => {
  it('cancels and records a hung own cycle, then continues the next scheduled task', async () => {
    const f = setup(priorityFixture(), true, 30)
    const stuck = await createRecurring(f.engine)
    const next = await f.engine.create({
      title: 'Other recurring review', instruction: 'Review resource status', runAt: now.toISOString(),
      createdBy: 'user', targetAgentId: 'agent-a', delivery: 'work',
      executionPolicy: 'companion-local', recurrence: { kind: 'interval', everyMs: 300_000 },
    })
    await f.engine.runDue(now)
    expect(f.start).toHaveBeenCalledTimes(2)
    expect(f.dispose).toHaveBeenCalledTimes(2)
    expect(await f.engine.get(stuck.id)).toMatchObject({
      status: 'failed', history: [{ status: 'failed', scheduledFor: stuck.nextRunAt }],
    })
    expect((await f.engine.get(stuck.id))?.history[0]?.error).toContain('cycle deadline')
    expect((await f.engine.get(next.id))?.history).toMatchObject([{ status: 'completed' }])
    expect(f.priority.count()).toBe(0)
  }, 1200)
  it('never applies the recurring budget to an explicit one-shot', async () => {
    const f = setup(priorityFixture(), true, 15)
    const task = await f.engine.create({
      title: 'Direct request', instruction: 'Review local status', runAt: now.toISOString(),
      createdBy: 'user', targetAgentId: 'agent-a', delivery: 'work', executionPolicy: 'companion-local',
    })
    const pass = f.engine.runDue(now)
    await f.started
    await new Promise(resolve => setTimeout(resolve, 40))
    expect((await f.engine.get(task.id))?.status).toBe('running')
    f.finishFirst()
    await pass
    expect((await f.engine.get(task.id))?.status).toBe('completed')
  }, 1000)
})
describe('scheduler foreground ordering and deferred checkpoint integrity', () => {
  it('serves a due explicit one-shot companion request before an earlier recurring task', async () => {
    const order: string[] = []
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async (input) => {
      order.push(input.task.title)
      return { summary: 'ok' }
    } })
    await createRecurring(engine)
    await engine.create({ title: 'Direct user request', instruction: 'Find a file', runAt: now.toISOString(),
      createdBy: 'user', targetAgentId: 'agent-a', delivery: 'work', executionPolicy: 'companion-local' })
    await engine.runDue(now)
    expect(order).toEqual(['Direct user request', 'Local review'])
  })
  it('does not execute later missed occurrences in the same pass when the first is deferred', async () => {
    const attempts: string[] = []
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async (input) => {
      attempts.push(input.scheduledFor)
      throw new ProactivityDeferredError('foreground busy')
    } })
    const task = await engine.create({ title: 'Recurring task', instruction: 'Review', runAt: now.toISOString(),
      createdBy: 'user', targetAgentId: 'agent-a', delivery: 'work', executionPolicy: 'companion-local',
      recurrence: { kind: 'interval', everyMs: 300_000 }, catchUp: 'all' })
    await engine.runDue(new Date(now.getTime() + 2 * 300_000))
    expect(attempts).toEqual([task.nextRunAt])
    expect(await engine.get(task.id)).toMatchObject({ status: 'scheduled', nextRunAt: task.nextRunAt, history: [] })
  })
})
it('observes real Cordis root-agent human input and status without reacting to child activity', () => {
  const ctx = new Context()
  const root = { id: 'root', status: 'idle', inbox: { nextTurn: [], nextStep: [] } } as unknown as Agent
  const child = { id: 'child', status: 'running' } as unknown as Agent
  const priority = createForegroundPriority(ctx, { roots: () => [root] })
  const interrupt = vi.fn()
  const unsubscribe = priority.subscribe(interrupt)
  const message = createUserMessage({ content: [{ type: 'text', text: 'Synthetic user input' }], source: { kind: 'user' } })
  agentEvents(ctx, child).emit('agent/status', { status: 'running' })
  agentEvents(ctx, child).emit('agent/inbox/inserted', { message })
  expect(interrupt).not.toHaveBeenCalled()
  expect(priority.isBusy()).toBe(false)
  agentEvents(ctx, root).emit('agent/inbox/inserted', { message })
  expect(interrupt).toHaveBeenCalledOnce()
  agentEvents(ctx, root).emit('agent/status', { status: 'running' })
  expect(interrupt).toHaveBeenCalledTimes(2)
  unsubscribe()
  agentEvents(ctx, root).emit('agent/status', { status: 'running' })
  expect(interrupt).toHaveBeenCalledTimes(2)
})

it('wakes the actual authenticated Finix RPC immediately and resumes the interrupted recurring occurrence', async () => {
  const ctx = new Context()
  let handler: ((endpoint: string, input: unknown) => Promise<unknown>) | undefined
  const connection = { rpc: { handle: (_channel: string, callback: typeof handler) => {
    handler = callback
    return async () => {}
  } } } as unknown as HostConnectionHandle
  ctx.provide('connection', connection)
  const priority = createForegroundPriority(ctx, { roots: () => [] }, () =>
    engine.hasForegroundCompanionRequest())
  const order: string[] = []
  let began: (() => void) | undefined
  const beganPromise = new Promise<void>((resolve) => { began = resolve })
  const parent = { ctx: { tools: { schemas: () => [] } } }
  const adapter = createProactivityExecutor({ get: () => parent, roots: () => [], list: () => [] } as never,
    { getProvider: () => ({ capabilities: { persona: true, toolFilter: true } }),
      start: async (_provider: string, input: { label: string; signal: AbortSignal }) => {
        order.push(input.label)
        const result = order.length === 1 ? new Promise((resolve) => {
          input.signal.addEventListener('abort', () => {resolve({ stopReason: 'aborted', output: [] })}, { once: true })
        }) : Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'Verified' }] })
        began?.()
        return { result, dispose: async () => {} }
      } } as never, { pollMs: 60_000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000, foregroundPriority: priority })
  const engine = new ProactivityEngine(new MemoryProactivityStore(), adapter)
  const task = await engine.create({ title: 'Background', instruction: 'Review status', runAt: new Date().toISOString(),
    createdBy: 'user', targetAgentId: 'test-root', recurrence: { kind: 'interval', everyMs: 300_000 },
    delivery: 'work', executionPolicy: 'companion-local' })
  const stop = installProactivityRuntime(ctx, engine, 60_000, undefined, undefined, undefined, priority)
  try {
    await beganPromise
    expect(handler).toBeDefined()
    await handler?.('finix-chat', { sessionId: 'test-root', instruction: 'Find my test file' })
    await vi.waitFor(() => {
      expect(order).toEqual(['Scheduled: Background', 'Scheduled: Find my test file', 'Scheduled: Background'])
      const current = engine.peek().find(row => row.id === task.id)
      expect(current?.history).toMatchObject([{ status: 'completed', scheduledFor: task.nextRunAt }])
    }, { timeout: 1500 })
  } finally {
    stop()
  }
}, 3000)
it('does not indefinitely reserve the foreground for an old unavailable explicit request', async () => {
  const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({ summary: 'ok' }) })
  await engine.create({ title: 'Old user request', instruction: 'Find old file', runAt: now.toISOString(),
    createdBy: 'user', targetAgentId: 'missing-session', delivery: 'work', executionPolicy: 'companion-local' })
  expect(engine.hasForegroundCompanionRequest(now)).toBe(true)
  expect(engine.hasForegroundCompanionRequest(new Date(now.getTime() + 61_000))).toBe(false)
})
it('does not deliver a deferred preparation or execute later work before that preparation completes', async () => {
  let deferred = true
  const phases: string[] = []
  const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async (input) => {
    phases.push(input.phase)
    if (input.phase === 'prepare' && deferred) throw new ProactivityDeferredError('temporarily unavailable')
    return { summary: 'verified' }
  } })
  const task = await engine.create({ title: 'Prepared report', instruction: 'Deliver a report', runAt: now.toISOString(),
    createdBy: 'user', delivery: 'work', preparationInstruction: 'Prepare it', prepareLeadMs: 60_000 })
  await engine.runDue(now)
  expect(phases).toEqual(['prepare'])
  expect(await engine.get(task.id)).toMatchObject({ status: 'scheduled', history: [] })
  deferred = false
  await engine.runDue(now)
  expect(phases).toEqual(['prepare', 'prepare', 'deliver'])
  expect((await engine.get(task.id))?.status).toBe('completed')
})

it('treats real user activity pulses as short-lived foreground work without storing content', () => {
  const ctx = new Context()
  let clock = 100
  const priority = createForegroundPriority(ctx, { roots: () => [] }, () => false, () => clock)
  const interrupt = vi.fn()
  const unsubscribe = priority.subscribe(interrupt)
  expect(priority.isBusy()).toBe(false)
  ctx.emit('phoenix/user-activity', { mode: 'typing' })
  expect(interrupt).toHaveBeenCalledOnce()
  expect(priority.isBusy()).toBe(true)
  clock += 9000
  expect(priority.isBusy()).toBe(false)
  ctx.emit('phoenix/user-activity', { mode: 'voice' })
  expect(interrupt).toHaveBeenCalledTimes(2)
  expect(priority.isBusy()).toBe(true)
  clock += 13_000
  expect(priority.isBusy()).toBe(false)
  unsubscribe()
})

it('admits only content-free activity metadata over the existing authenticated task RPC', async () => {
  const ctx = new Context()
  let handle: ((endpoint: string, input: unknown) => Promise<unknown>) | undefined
  ctx.provide('connection', { rpc: { handle: (_channel: string, callback: typeof handle) => {
    handle = callback
    return async () => {}
  } } } as unknown as HostConnectionHandle)
  const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
  const priority = createForegroundPriority(ctx, { roots: () => [] })
  const stop = installProactivityRuntime(ctx, engine, 60_000, undefined, undefined, undefined, priority)
  try {
    expect(await handle?.('foreground-activity', { mode: 'typing', text: 'must not be accepted' })).toMatchObject({ ok: false })
    expect(priority.isBusy()).toBe(false)
    expect(await handle?.('foreground-activity', { mode: 'typing' })).toMatchObject({ ok: true })
    expect(priority.isBusy()).toBe(true)
    expect(await engine.list()).toEqual([])
  } finally { stop() }
})

it('defers the same autonomous occurrence on hot hardware and pauses only the running background worker', async () => {
  let allowed = false
  let listener: ((reason: string) => void) | undefined
  const gate = {
    admit: vi.fn(async () => ({ allowed, reason: allowed ? 'READY' : 'GPU_HOT', state: allowed ? 'ready' : 'cooling' })),
    watch: vi.fn((notify: (reason: string) => void) => { listener = notify; return () => { listener = undefined } }),
  }
  const f = setup(priorityFixture(), true, undefined, gate)
  const task = await createRecurring(f.engine)
  await f.engine.runDue(now)
  expect(f.start).not.toHaveBeenCalled()
  expect(await f.engine.get(task.id)).toMatchObject({ status: 'scheduled', nextRunAt: task.nextRunAt, history: [] })
  allowed = true
  const active = f.engine.runDue(now)
  await f.started
  listener?.('GPU_HOT')
  await active
  expect(f.dispose).toHaveBeenCalledOnce()
  expect(await f.engine.get(task.id)).toMatchObject({ status: 'scheduled', nextRunAt: task.nextRunAt, history: [] })
  expect(listener).toBeUndefined()
  await f.engine.runDue(now)
  expect(f.start).toHaveBeenCalledTimes(2)
  expect((await f.engine.get(task.id))?.history).toMatchObject([{ status: 'completed', scheduledFor: task.nextRunAt }])
})
