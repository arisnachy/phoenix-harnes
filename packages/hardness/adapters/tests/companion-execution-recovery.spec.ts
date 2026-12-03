import { CallId, type ContentBlock } from '@phoenix-ai/dsh-llm'
import type { Agent } from '@phoenix-ai/dsh-agent'
import { describe, expect, it, vi } from 'vitest'
import { directFinixConversation } from '../src/finix-conversation.ts'
import { parseFinixChat } from '../src/proactivity-rpc-input.ts'
import { companionGreeting, companionFailure } from '../src/companion-local-policy.ts'
import { buildProactivityAttentionItems, createProactivityExecutor } from '../src/proactivity-runtime.ts'
import { MemoryProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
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
  it('does not treat requests or questions as greetings', () => {
    expect(companionGreeting('¡Hola, Finix!')).toContain('¡Hola!')
    expect(companionGreeting('hola, revisa mis archivos')).toBeUndefined()
    expect(companionGreeting('¿Puedes ayudarme?')).toBeUndefined()
  })
  it('keeps a recurring local mission queued while Kira is busy, without blocking direct requests', async () => {
    const parent = { status: 'idle', ctx: { tools: { schemas: () => [] } } }
    const kira = { status: 'running' }
    const start = vi.fn(async () => ({
      result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'Listo' }] }),
      dispose: async () => {},
    }))
    const agents = { get: () => parent, roots: () => [parent, kira], list: () => [parent, kira] }
    const subagents = { getProvider: () => ({ capabilities: { toolFilter: true, persona: true } }), start }
    const executor = createProactivityExecutor(agents as never, subagents as never,
      { pollMs: 15000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000 })
    const engine = new ProactivityEngine(new MemoryProactivityStore(), executor)
    const runAt = new Date().toISOString()
    const common = { targetAgentId: 'kira-conversation', runAt,
      createdBy: 'user', delivery: 'work', executionPolicy: 'companion-local' } as const
    const background = await engine.create({
      ...common, title: 'Revisión recurrente', instruction: 'Revisa el estado local.',
      recurrence: { kind: 'interval', everyMs: 3600000 },
    })
    const foreground = await engine.create({ ...common, title: 'Consulta directa', instruction: 'Describe el estado local.' })
    const now = new Date(Date.now() + 1000)
    await engine.runDue(now)
    expect(start).toHaveBeenCalledOnce()
    expect(await engine.get(background.id)).toMatchObject({ status: 'scheduled', nextRunAt: runAt, history: [] })
    expect(await engine.get(foreground.id)).toMatchObject({ status: 'completed' })

    kira.status = 'idle'
    await engine.runDue(now)
    expect(start).toHaveBeenCalledTimes(2)
    expect(await engine.get(background.id)).toMatchObject({ status: 'scheduled', history: [{ status: 'completed' }] })
  })
  it('interrupts an in-flight recurring read-only run and retries its original occurrence after Kira is idle', async () => {
    const parent = { status: 'idle', ctx: { tools: { schemas: () => [] } } }
    const kira = { status: 'idle' }
    const child = { status: 'running' }
    const listeners = new Set<(agent: Agent) => void>()
    const started = Promise.withResolvers<AbortSignal>()
    const finish = Promise.withResolvers<{ stopReason: string; output: { type: string; text: string }[] }>()
    const dispose = vi.fn(async () => {})
    const start = vi.fn(async (_provider: string, { signal }: { signal: AbortSignal }) => {
      if (start.mock.calls.length > 1) {
        return { result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'Revisión final' }] }), dispose }
      }
      signal.addEventListener('abort', () => finish.resolve({ stopReason: 'aborted', output: [] }), { once: true })
      started.resolve(signal)
      return { result: finish.promise, dispose }
    })
    const agents = { get: () => parent, roots: () => [parent, kira], list: () => [parent, kira, child] }
    const subagents = { getProvider: () => ({ capabilities: { toolFilter: true, persona: true } }), start }
    const observeAgentRunning = (listener: (agent: Agent) => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }
    const executor = createProactivityExecutor(agents as never, subagents as never, {
      pollMs: 15000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000, observeAgentRunning,
    })
    const engine = new ProactivityEngine(new MemoryProactivityStore(), executor)
    const runAt = new Date().toISOString()
    const task = await engine.create({
      targetAgentId: 'kira-conversation', runAt, title: 'Revisión recurrente', instruction: 'Revisa el estado local.',
      createdBy: 'user', delivery: 'work', executionPolicy: 'companion-local',
      recurrence: { kind: 'interval', everyMs: 3600000 },
    })
    const now = new Date(Date.now() + 1000)
    const pending = engine.runDue(now)
    const signal = await started.promise
    for (const listener of listeners) listener(child as Agent)
    const interruptedByChild = signal.aborted
    kira.status = 'running'
    for (const listener of listeners) listener(kira as Agent)
    const interruptedByKira = signal.aborted
    // Make the regression finish promptly even before interruption is implemented.
    finish.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'No publicar' }] })
    await pending
    expect(interruptedByChild).toBe(false)
    expect(interruptedByKira).toBe(true)
    expect(dispose).toHaveBeenCalledOnce()
    expect(listeners.size).toBe(0)
    expect(await engine.get(task.id)).toMatchObject({ status: 'scheduled', nextRunAt: runAt, history: [] })

    await engine.runDue(now)
    expect(start).toHaveBeenCalledOnce()
    kira.status = 'idle'
    await engine.runDue(now)
    expect(start).toHaveBeenCalledTimes(2)
    expect(listeners.size).toBe(0)
    expect(await engine.get(task.id)).toMatchObject({
      status: 'scheduled', history: [{ status: 'completed', scheduledFor: runAt, summary: expect.stringContaining('Revisión final') }],
    })
  })

  it('does not deliver private intermediate blocks or mark an unanswered local turn complete', async () => {
    const parent = { status: 'idle', ctx: { tools: { schemas: () => [] } } }
    const agents = { get: () => parent, roots: () => [parent], list: () => [parent] }
    const callId = CallId('intermediate-call')
    const internal: ContentBlock[] = [
      { type: 'reasoning', text: 'private model intermediate' },
      { type: 'tool-call', id: callId, name: 'read_file', arguments: '{"path":"private.txt"}' },
      { type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text: 'private raw tool data' }] },
    ]
    const outputs: ContentBlock[][] = [
      [],
      [{ type: 'text', text: '  ' }, ...internal],
      [...internal, { type: 'text', text: 'Resultado comprobado.' }],
    ]
    const dispose = vi.fn(async () => {})
    const start = vi.fn(async () => ({
      result: Promise.resolve({ stopReason: 'completed', output: outputs.shift() ?? [] }),
      dispose,
    }))
    const subagents = { getProvider: () => ({ capabilities: { toolFilter: true, persona: true } }), start }
    const executor = createProactivityExecutor(agents as never, subagents as never, {
      pollMs: 15000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000,
    })
    const engine = new ProactivityEngine(new MemoryProactivityStore(), executor)
    const tasks = []
    for (const instruction of ['Describe el estado.', 'Explica el resultado.', 'Resume la respuesta.']) {
      tasks.push(await engine.createBrowserTask(parseFinixChat({ sessionId: 'kira-session', instruction }), 'finix'))
    }
    const now = new Date(Date.now() + 1000)
    await engine.runDue(now)
    const [empty, thoughtOnly, answered] = await Promise.all(tasks.map(task => engine.get(task.id)))
    for (const task of [empty, thoughtOnly]) {
      expect(task).toMatchObject({ status: 'failed', history: [{ status: 'failed', error: expect.stringContaining('[LOCAL_EMPTY_OUTPUT]') }] })
      expect(task?.history[0]?.summary).toBeUndefined()
    }
    expect(answered).toMatchObject({ status: 'completed', history: [{ status: 'completed', summary: 'Resultado comprobado.' }] })
    const attention = buildProactivityAttentionItems(await engine.list(), now)
    expect(attention).toMatchObject([{ taskId: answered?.id, kind: 'result', detail: 'Resultado comprobado.' }])
    const next = await engine.createBrowserTask(parseFinixChat({ sessionId: 'kira-session', instruction: '¿Algo más?' }), 'finix')
    const ledger = await engine.list()
    expect(JSON.stringify(ledger)).not.toMatch(/private model intermediate|private raw tool data|private\.txt/u)
    const context = directFinixConversation(next, ledger)
    expect(context).toContain('Resultado comprobado.')
    expect(context).not.toMatch(/Describe el estado|Explica el resultado/u)
    expect(start).toHaveBeenCalledTimes(3)
    expect(dispose).toHaveBeenCalledTimes(3)
  })

  it('classifies known local engine failures without exposing raw diagnostic content', () => {
    expect(companionFailure('error', 'Phoenix Local está apagado en Settings. secret=abc')).toContain('[LOCAL_DISABLED]')
    expect(companionFailure('error', 'No hay memoria libre suficiente')).toContain('[LOCAL_MEMORY]')
    expect(companionFailure('error', 'phoenix_local_memory_pressure')).toContain('[LOCAL_ADMISSION_MEMORY]')
    expect(companionFailure('error', 'GPU out of memory after starting inference')).toContain('[LOCAL_MEMORY]')
    expect(companionFailure('error', 'pi-ai stream idle timeout')).toContain('[LOCAL_TIMEOUT]')
    expect(companionFailure('error', 'secret=abc')).not.toContain('secret=abc')
    expect(companionFailure('error', 'unclassified')).toContain('[LOCAL_UNKNOWN]')
  })
})

describe('Finix manual stops', () => {
  it.each(['pause', 'cancel'] as const)('aborts running inference on %s without publishing a stale result', async (action) => {
    const parent = { status: 'idle', ctx: { tools: { schemas: () => [] } } }
    const agents = { get: () => parent, roots: () => [parent], list: () => [parent] }
    const started = Promise.withResolvers<AbortSignal>()
    const finish = Promise.withResolvers<{ stopReason: string; output: { type: string; text: string }[] }>()
    const dispose = vi.fn(async () => {})
    const start = vi.fn(async (_provider: string, { signal }: { signal: AbortSignal }) => {
      if (start.mock.calls.length > 1) {
        return { result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'Resultado nuevo' }] }), dispose }
      }
      started.resolve(signal)
      signal.addEventListener('abort', () => finish.resolve({ stopReason: 'aborted', output: [] }), { once: true })
      return { result: finish.promise, dispose }
    })
    const subagents = { getProvider: () => ({ capabilities: { toolFilter: true, persona: true } }), start }
    const executor = createProactivityExecutor(agents as never, subagents as never,
      { pollMs: 15000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000 })
    const engine = new ProactivityEngine(new MemoryProactivityStore(), executor)
    const runAt = new Date().toISOString()
    const task = await engine.createFinixDelegation({
      title: 'Revisar trabajo', instruction: 'Revisa el trabajo local pendiente.', targetAgentId: 'kira-session',
    })
    const due = new Date(Date.parse(runAt) + 1000)
    const pass = engine.runDue(due)
    const signal = await started.promise
    const stopped = await engine[action](task.id)
    const aborted = signal.aborted
    finish.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'Resultado descartado' }] })
    await pass
    expect(aborted).toBe(true)
    expect(dispose).toHaveBeenCalledOnce()
    expect(await engine.get(task.id)).toMatchObject({
      status: action === 'pause' ? 'paused' : 'cancelled', nextRunAt: stopped.nextRunAt, history: [],
    })
    if (action === 'pause') await engine.resume(task.id)
    await engine.runDue(due)
    if (action === 'pause') {
      expect(start).toHaveBeenCalledTimes(2)
      expect(await engine.get(task.id)).toMatchObject({
        status: 'completed', history: [{ status: 'completed', summary: expect.stringContaining('Resultado nuevo') }],
      })
    } else {
      expect(start).toHaveBeenCalledOnce()
      expect(await engine.get(task.id)).toMatchObject({ status: 'cancelled', history: [] })
    }
  })
})
