import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@phoenix-ai/dsh-agent'
import { createCognitiveWorker, type CognitiveWorkerRuntime } from '../src/cognitive-worker.ts'

const signal = () => new AbortController().signal

function agent(options: Agent['options'], resolved?: ReturnType<Agent['session']['requestContext']>): Agent {
  return { options, session: { requestContext: () => resolved } } as unknown as Agent
}

function runtime(result: unknown, capabilities = { outputSchema: true, toolFilter: true, depthLimit: true, persona: true }) {
  const dispose = vi.fn(async () => {})
  const start = vi.fn(async (_provider: string, request: { agentOptions: { provider: string; model: string } }) => ({
    result: Promise.resolve(result),
    dispose,
    localAgent: agent({}, request.agentOptions) as Agent | undefined,
  }))
  const provider = { inheritsParentContext: false, capabilities }
  const getProvider = vi.fn(() => provider)
  return { service: { start, getProvider } as unknown as CognitiveWorkerRuntime, start, getProvider, dispose, provider }
}

describe('HARDNESS cognitive worker transport', () => {
  it('uses the exact active local model and accepts final text without a structured-output tool', async () => {
    const r = runtime({ stopReason: 'completed', output: [
      { type: 'reasoning', text: 'private intermediate text' }, { type: 'text', text: 'evidence' },
    ] }, { outputSchema: false, toolFilter: true, depthLimit: true, persona: true })
    const parent = agent({ provider: 'phoenix-local', model: 'old-local-model' },
      { provider: 'phoenix-local', model: 'active-local-model', contextWindow: 8192 })
    const abort = signal()
    await expect(createCognitiveWorker(r.service, parent)('Compare the examples', abort)).resolves.toBe('evidence')
    expect(r.start).toHaveBeenCalledWith('spawn', expect.objectContaining({
      agentOptions: expect.objectContaining({ provider: 'phoenix-local', model: 'active-local-model' }),
      parent, signal: abort, maxDepth: 1, toolFilter: { allow: [] },
    }))
    expect(r.start.mock.calls).toHaveLength(1)
    expect(r.start).not.toHaveBeenCalledWith('spawn', expect.objectContaining({ outputSchema: expect.anything() }))
    expect(r.dispose).toHaveBeenCalledTimes(1)
  })

  it('keeps the configured cloud/API worker schema when no request has been resolved yet', async () => {
    const r = runtime({ stopReason: 'completed', structured: { answer: 'structured answer' }, output: [] })
    const parent = agent({ provider: 'cloud-api', model: 'approved-model' })
    await expect(createCognitiveWorker(r.service, parent)('assignment', signal())).resolves.toBe('structured answer')
    expect(r.start).toHaveBeenCalledWith('spawn', expect.objectContaining({
      parent, agentOptions: { provider: 'cloud-api', model: 'approved-model' }, maxDepth: 1,
      outputSchema: expect.objectContaining({ required: ['answer'] }), toolFilter: { allow: [] },
    }))
    expect(r.dispose).toHaveBeenCalledTimes(1)
  })

  it('refuses remote fallback for an explicitly selected local model', async () => {
    const r = runtime({ stopReason: 'completed', output: [] })
    const parent = agent({ provider: 'phoenix-local', model: 'local-model' }, { provider: 'cloud-api', model: 'cloud-model' })
    await expect(createCognitiveWorker(r.service, parent)('assignment', signal())).rejects.toThrow('COGNITIVE_LOCAL_ROUTE_CHANGED')
    expect(r.start).not.toHaveBeenCalled()
  })

  it('rejects oversized work before spawning on a small local context', async () => {
    const r = runtime({ stopReason: 'completed', output: [] })
    const parent = agent({}, { provider: 'phoenix-local', model: 'local-model', contextWindow: 2048 })
    await expect(createCognitiveWorker(r.service, parent)('é'.repeat(513), signal())).rejects.toThrow('COGNITIVE_LOCAL_FRAGMENT_TOO_LARGE')
    expect(r.start).not.toHaveBeenCalled()
  })

  it('does not use reasoning as a final answer and disposes canceled, failed, or malformed workers', async () => {
    const parent = agent({ provider: 'phoenix-local', model: 'local-model' })
    for (const result of [{ stopReason: 'max-tokens', output: [{ type: 'text', text: 'partial' }] },
      { stopReason: 'completed', output: [{ type: 'reasoning', text: 'intermediate only' }] },
      { stopReason: 'completed', output: [{ type: 'text', text: 'too long '.repeat(200) }] }]) {
      const r = runtime(result)
      await expect(createCognitiveWorker(r.service, parent)('assignment', signal())).rejects.toThrow(/COGNITIVE_/u)
      expect(r.dispose).toHaveBeenCalledTimes(1)
    }
    const r = runtime({ stopReason: 'completed', output: [{ type: 'text', text: 'answer' }] })
    const controller = new AbortController()
    const call = createCognitiveWorker(r.service, parent)('assignment', controller.signal)
    controller.abort()
    await expect(call).rejects.toThrow()
    expect(r.dispose).toHaveBeenCalledTimes(1)
  })

  it('does not start an aborted request, a request without a route, or a provider that inherits context', async () => {
    const r = runtime({ stopReason: 'completed', output: [] })
    const parent = agent({ provider: 'phoenix-local', model: 'local-model' })
    const controller = new AbortController()
    controller.abort('test abort')
    await expect(createCognitiveWorker(r.service, parent)('assignment', controller.signal)).rejects.toBe('test abort')
    await expect(createCognitiveWorker(r.service, agent({}))('assignment', signal()))
      .rejects.toThrow('COGNITIVE_MODEL_ROUTE_UNAVAILABLE')
    r.provider.inheritsParentContext = true
    await expect(createCognitiveWorker(r.service, parent)('assignment', signal()))
      .rejects.toThrow('COGNITIVE_FRESH_WORKER_UNAVAILABLE')
    expect(r.start).not.toHaveBeenCalled()
  })

  it('discards a completed child answer when its observed provider route differs', async () => {
    const r = runtime({ stopReason: 'completed', output: [{ type: 'text', text: 'answer' }] })
    const run = r.start.getMockImplementation()!
    r.start.mockImplementation(async (...args) => ({
      ...await run(...args),
      localAgent: agent({}, { provider: 'cloud-api', model: 'other-model' }),
    }))
    const parent = agent({ provider: 'phoenix-local', model: 'local-model' })
    await expect(createCognitiveWorker(r.service, parent)('assignment', signal()))
      .rejects.toThrow('COGNITIVE_WORKER_ROUTE_CHANGED')
    expect(r.dispose).toHaveBeenCalledTimes(1)
  })

  it('requires observable local routing before accepting a local answer', async () => {
    const r = runtime({ stopReason: 'completed', output: [{ type: 'text', text: 'answer' }] })
    const run = r.start.getMockImplementation()!
    r.start.mockImplementation(async (...args) => ({ ...await run(...args), localAgent: undefined }))
    const parent = agent({ provider: 'phoenix-local', model: 'local-model' })
    await expect(createCognitiveWorker(r.service, parent)('assignment', signal()))
      .rejects.toThrow('COGNITIVE_LOCAL_ROUTE_UNVERIFIED')
    expect(r.dispose).toHaveBeenCalledTimes(1)
  })

  it('requires a valid structured answer on a cloud/API route', async () => {
    const parent = agent({ provider: 'cloud-api', model: 'cloud-model' })
    for (const structured of [undefined, 'eyewitness report', {}, { answer: ' ' }]) {
      const r = runtime({ stopReason: 'completed', structured, output: [{ type: 'text', text: 'fallback' }] })
      await expect(createCognitiveWorker(r.service, parent)('assignment', signal()))
        .rejects.toThrow('COGNITIVE_INVALID_ANSWER')
      expect(r.dispose).toHaveBeenCalledTimes(1)
    }
  })
})
