import type { SessionEvent } from '@phoenix-ai/dsh-session'
import { describe, expect, it, vi } from 'vitest'
import { CallId } from '@phoenix-ai/dsh-llm'
import type { Agent } from '@phoenix-ai/dsh-agent'
import type { ToolRunContext } from '@phoenix-ai/dsh-tools'
import { createCognitiveExecutionTool, createCognitiveWorker, executeCognitiveOperation, inspectCognitiveReceipts } from '../src/cognitive-execution.ts'

const signal = () => new AbortController().signal

describe('native cognitive execution', () => {
  it('executes each source separately, then reduces actual findings', async () => {
    const worker = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce('source a finding').mockResolvedValueOnce('source b finding').mockResolvedValueOnce('a and b agree')
    const result = await executeCognitiveOperation('analyze', { task: 'compare', units: [{ id: 'a', content: 'alpha' }, { id: 'b', content: 'beta' }] }, worker, signal())
    expect(result).toMatchObject({ status: 'completed', calls: 3, synthesis: 'a and b agree', sourceCoverage: ['a', 'b'], independentTruthVerification: false })
    expect(worker.mock.calls[0]?.[0]).not.toContain('beta')
    expect(worker.mock.calls[2]?.[0]).toContain('source a finding')
    expect(worker.mock.calls[2]?.[0]).toContain('source b finding')
  })

  it('uses real paired outputs and never exposes the expected reference or promotes prompts', async () => {
    const worker = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce('wrong').mockResolvedValueOnce('oracle-1')
      .mockResolvedValueOnce('oracle-2').mockResolvedValueOnce('oracle-2')
    const result = await executeCognitiveOperation('experiment', { baseline: 'old', candidate: 'new', cases: [
      { id: 'a', input: 'input a', expected: 'oracle-1' }, { id: 'b', input: 'input b', expected: 'oracle-2' },
    ] }, worker, signal())
    expect(result).toMatchObject({ calls: 4, baselinePasses: 1, candidatePasses: 2, regressions: [], promoted: false, verdict: 'candidate-improved-on-supplied-cases' })
    for (const [prompt] of worker.mock.calls) {
      expect(prompt).not.toContain('oracle-1')
      expect(prompt).not.toContain('oracle-2')
    }
  })

  it('retains the baseline on a regression', async () => {
    const worker = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce('yes').mockResolvedValueOnce('no').mockResolvedValueOnce('no').mockResolvedValueOnce('yes')
    const result = await executeCognitiveOperation('experiment', { baseline: 'old', candidate: 'new', cases: [
      { id: 'a', input: 'first', expected: 'yes' }, { id: 'b', input: 'second', expected: 'yes' },
    ] }, worker, signal())
    expect(result).toMatchObject({ verdict: 'retain-baseline', regressions: ['a'], promoted: false })
  })

  it('rejects oversized inputs and duplicate source IDs before inference', async () => {
    const worker = vi.fn(async () => 'unused')
    await expect(executeCognitiveOperation('analyze', { task: 'compare', units: [{ id: 'a', content: 'x' }, { id: 'a', content: 'y' }] }, worker, signal())).rejects.toThrow('COGNITIVE_DUPLICATE_ID')
    await expect(executeCognitiveOperation('analyze', { task: 'compare', units: [{ id: 'a', content: 'x'.repeat(2401) }, { id: 'b', content: 'y' }] }, worker, signal())).rejects.toThrow('COGNITIVE_INVALID_TEXT')
    expect(worker).not.toHaveBeenCalled()
  })

  it('stops after cancellation or a worker error without pretending to complete', async () => {
    const controller = new AbortController()
    const worker = vi.fn(async () => { controller.abort(); return 'partial' })
    const input = { task: 'compare', units: [{ id: 'a', content: 'x' }, { id: 'b', content: 'y' }] }
    await expect(executeCognitiveOperation('analyze', input, worker, controller.signal)).rejects.toThrow()
    expect(worker).toHaveBeenCalledTimes(1)
    const failed = vi.fn(async () => { throw new Error('model failed') })
    await expect(executeCognitiveOperation('analyze', input, failed, signal())).rejects.toThrow('model failed')
    expect(failed).toHaveBeenCalledTimes(1)
  })

  it('publishes the actual tool surface', () => {
    expect(createCognitiveExecutionTool().name).toBe('phoenix_cognitive_execute')
  })
})

describe('cognitive worker and tool integration boundary', () => {
  const parent = { options: { provider: 'local', model: 'test-model' } } as unknown as Agent
  const capabilities = { outputSchema: true, toolFilter: true, depthLimit: true, persona: true }
  const fresh = { inheritsParentContext: false, capabilities }
  function runtime(result: unknown = { stopReason: 'completed', structured: { answer: 'finding' } }) {
    const dispose = vi.fn(async () => {})
    const start = vi.fn(async () => ({ result: Promise.resolve(result), dispose }))
    const getProvider = vi.fn<() => unknown>(() => fresh)
    return { service: { start, getProvider } as unknown as Parameters<typeof createCognitiveWorker>[0], start, getProvider, dispose }
  }
  const input = { task: 'compare', units: [{ id: 'a', content: 'x' }, { id: 'b', content: 'y' }] }
  function execution(agent?: Agent): ToolRunContext {
    return { callId: CallId('cognitive-test'), rootCallId: CallId('cognitive-test'), name: 'phoenix_cognitive_execute',
      arguments: {}, token: Symbol('tool-token') as never, signal: signal(), deferContext: () => {}, concludeTurn: () => {},
      ...(agent === undefined ? {} : { agent }) }
  }

  it('dispatches the current route with no callable tools and disposes the child', async () => {
    const r = runtime()
    await expect(createCognitiveWorker(r.service, parent)('assignment', signal())).resolves.toBe('finding')
    expect(r.start).toHaveBeenCalledWith('spawn', expect.objectContaining({
      parent, agentOptions: { provider: 'local', model: 'test-model' }, maxDepth: 1, toolFilter: { allow: [] },
      prompt: [{ type: 'text', text: 'assignment' }],
    }))
    expect(r.dispose).toHaveBeenCalledTimes(1)
  })

  it('fails closed when route or fresh provider capabilities are unavailable', async () => {
    for (const options of [{}, { provider: 'local' }, { model: 'test-model' }]) {
      const r = runtime()
      await expect(createCognitiveWorker(r.service, { options } as unknown as Agent)('assignment', signal())).rejects.toThrow('COGNITIVE_MODEL_ROUTE_UNAVAILABLE')
      expect(r.start).not.toHaveBeenCalled()
    }
    for (const provider of [undefined, { ...fresh, inheritsParentContext: true },
      ...(['outputSchema', 'toolFilter', 'depthLimit'] as const).map(key => ({ ...fresh, capabilities: { ...capabilities, [key]: false } }))]) {
      const r = runtime()
      r.getProvider.mockReturnValue(provider)
      await expect(createCognitiveWorker(r.service, parent)('assignment', signal())).rejects.toThrow('COGNITIVE_FRESH_WORKER_UNAVAILABLE')
      expect(r.start).not.toHaveBeenCalled()
    }
  })

  it('cleans up incomplete or malformed worker results', async () => {
    for (const result of [{ stopReason: 'error' }, { stopReason: 'completed', structured: null }, { stopReason: 'completed', structured: { answer: '' } }]) {
      const r = runtime(result)
      await expect(createCognitiveWorker(r.service, parent)('assignment', signal())).rejects.toThrow()
      expect(r.dispose).toHaveBeenCalledTimes(1)
    }
  })

  it('executes through the registered tool, and rejects unavailable runtime or agent', async () => {
    const r = runtime()
    const tool = createCognitiveExecutionTool(r.service)
    const args = { operation: 'analyze', request: input }
    await expect(createCognitiveExecutionTool().execute(args, execution(parent))).rejects.toThrow('COGNITIVE_RUNTIME_UNAVAILABLE')
    await expect(tool.execute(args, execution())).rejects.toThrow('COGNITIVE_RUNTIME_UNAVAILABLE')
    const output = await tool.execute(args, execution(parent))
    expect(JSON.parse(String(output))).toMatchObject({ calls: 3, status: 'completed' })
    expect(r.dispose).toHaveBeenCalledTimes(3)
    expect(tool.presentCall?.(args)).toMatchObject({ kind: 'read' })
    expect(tool.isConcurrencySafe?.(args)).toBe(false)
  })

  it('rejects malformed inputs, duplicate cases, identical variants and unknown operations', async () => {
    const worker = vi.fn(async () => 'unused')
    const cases = [{ id: 'a', input: 'x', expected: '1' }, { id: 'b', input: 'x', expected: '2' }]
    for (const [operation, raw, error] of [
      ['analyze', null, 'COGNITIVE_INVALID_OBJECT'],
      ['analyze', { task: 'compare', units: [] }, 'COGNITIVE_INVALID_LIST'],
      ['analyze', { task: 'compare', units: [{ id: 'a b', content: 'x' }, { id: 'b', content: 'y' }] }, 'COGNITIVE_INVALID_ID'],
      ['experiment', { baseline: 'same', candidate: 'same', cases: [{ id: 'a', input: 'first', expected: '1' }, { id: 'b', input: 'second', expected: '2' }] }, 'COGNITIVE_IDENTICAL_VARIANTS'],
      ['experiment', { baseline: 'old', candidate: 'new', cases }, 'COGNITIVE_DUPLICATE_CASE'],
      ['unknown', {}, 'COGNITIVE_UNKNOWN_OPERATION'],
    ] as const) await expect(executeCognitiveOperation(operation, raw, worker, signal())).rejects.toThrow(error)
    expect(worker).not.toHaveBeenCalled()
  })
})

describe('bounded hierarchical reduction and prompt improvement', () => {
  it('reduces two groups of source observations before a final synthesis', async () => {
    const worker = vi.fn(async () => 'bounded finding')
    const units = Array.from({ length: 6 }, (_, i) => ({ id: `source-${i}`, content: `text-${i}` }))
    const result = await executeCognitiveOperation('analyze', { task: 'compare', units }, worker, signal())
    expect(result).toMatchObject({ calls: 9, sourceCoverage: units.map(unit => unit.id), nativeContextExtended: false })
    expect(worker.mock.calls).toHaveLength(9)
  })

  it('generates a candidate using training cases only, then measures against held-out references', async () => {
    const worker = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce('new candidate instruction')
      .mockResolvedValueOnce('wrong').mockResolvedValueOnce('test-oracle-a')
      .mockResolvedValueOnce('test-oracle-b').mockResolvedValueOnce('test-oracle-b')
    const result = await executeCognitiveOperation('optimize', { baseline: 'old instruction',
      training: [{ id: 'train-a', input: 'train input', expected: 'training-answer' }],
      cases: [{ id: 'a', input: 'test input a', expected: 'test-oracle-a' }, { id: 'b', input: 'test input b', expected: 'test-oracle-b' }],
    }, worker, signal())
    expect(result).toMatchObject({ operation: 'optimize', candidate: 'new candidate instruction', calls: 5, baselinePasses: 1, candidatePasses: 2,
      promoted: false, verdict: 'candidate-improved-on-supplied-cases' })
    expect(worker.mock.calls[0]?.[0]).toContain('training-answer')
    expect(worker.mock.calls[0]?.[0]).not.toContain('test input a')
    for (const [prompt] of worker.mock.calls) expect(prompt).not.toContain('test-oracle-')
  })

  it('rejects training and held-out overlap before calling a model', async () => {
    const worker = vi.fn(async () => 'unused')
    await expect(executeCognitiveOperation('optimize', { baseline: 'old',
      training: [{ id: 'train', input: 'same ', expected: '1' }],
      cases: [{ id: 'a', input: 'same', expected: '1' }, { id: 'b', input: 'another', expected: '2' }],
    }, worker, signal())).rejects.toThrow('COGNITIVE_TRAIN_TEST_OVERLAP')
    expect(worker).not.toHaveBeenCalled()
  })
})

describe('bounded source retrieval and literal evidence checks', () => {
  const units = [
    { id: 'a', content: 'Unrelated garden plants.' },
    { id: 'b', content: 'The GPU has twelve gigabytes of memory.' },
    { id: 'c', content: 'Storage is available.' },
    { id: 'd', content: 'Unrelated device.' },
  ]
  const claim = { statement: 'GPU memory is twelve gigabytes', sourceId: 'b', quote: 'twelve gigabytes of memory' }
  it('selects relevant context and explicitly reports omitted sources', async () => {
    const worker = vi.fn(async () => JSON.stringify([claim]))
    const result = await executeCognitiveOperation('ground', { task: 'GPU memory', units }, worker, signal())
    expect(result).toMatchObject({ calls: 1, claims: [claim], selectedSourceIds: ['b', 'a', 'c'], omittedSourceIds: ['d'],
      evidenceStatus: 'literal-matches-only', independentTruthVerification: false, nativeContextExtended: false })
  })
  it('retries fabricated quotes within adaptive budget', async () => {
    const worker = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce(JSON.stringify([{ ...claim, quote: 'invented quotation' }]))
      .mockResolvedValueOnce(JSON.stringify([claim]))
    expect(await executeCognitiveOperation('ground', { task: 'GPU memory', units }, worker, signal()))
      .toMatchObject({ calls: 2, claims: [claim], rejectedClaims: 0, evidenceStatus: 'literal-matches-only' })
  })
  it('does not accept a quote from an omitted source or exceed instant budget', async () => {
    const worker = vi.fn(async () => JSON.stringify([{ ...claim, sourceId: 'd', quote: 'Unrelated device.' }]))
    expect(await executeCognitiveOperation('ground', { task: 'GPU memory', units, effort: 'instant' }, worker, signal()))
      .toMatchObject({ calls: 1, claims: [], rejectedClaims: 1, evidenceStatus: 'insufficient-evidence' })
  })
  it('bounds malformed responses and rejects invalid effort before inference', async () => {
    const worker = vi.fn(async () => 'not JSON')
    expect(await executeCognitiveOperation('ground', { task: 'GPU memory', units, effort: 'deep' }, worker, signal()))
      .toMatchObject({ calls: 3, claims: [], evidenceStatus: 'insufficient-evidence' })
    await expect(executeCognitiveOperation('ground', { task: 'GPU memory', units, effort: 'unlimited' }, worker, signal()))
      .rejects.toThrow('COGNITIVE_INVALID_EFFORT')
    expect(worker).toHaveBeenCalledTimes(3)
  })
  it('stops on cancellation before retry', async () => {
    const controller = new AbortController()
    const worker = vi.fn(async () => { controller.abort(); return 'invalid' })
    await expect(executeCognitiveOperation('ground', { task: 'GPU memory', units }, worker, controller.signal)).rejects.toThrow()
    expect(worker).toHaveBeenCalledTimes(1)
  })
})

describe('bounded cognitive strategy search', () => {
  const checks = [
    { id: 'a', kind: 'contains', expected: 'oracle-alpha' },
    { id: 'b', kind: 'contains', expected: 'oracle-beta' },
  ]
  it('accepts a strictly better solution and stops on all supplied checks', async () => {
    const worker = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce('oracle-alpha').mockResolvedValueOnce('oracle-alpha oracle-beta')
    expect(await executeCognitiveOperation('solve', { task: 'solve the task', checks, maxCalls: 4 }, worker, signal()))
      .toMatchObject({ calls: 2, answer: 'oracle-alpha oracle-beta', passed: ['a', 'b'], failed: [],
        verdict: 'all-supplied-checks-passed', independentTruthVerification: false })
    for (const [prompt] of worker.mock.calls) {
      expect(prompt).not.toContain('oracle-alpha')
      expect(prompt).not.toContain('oracle-beta')
    }
  })
  it('keeps the baseline when alternatives regress or tie', async () => {
    const worker = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce('oracle-alpha').mockResolvedValueOnce('oracle-beta').mockResolvedValueOnce('wrong')
    expect(await executeCognitiveOperation('solve', { task: 'solve', checks, maxCalls: 3 }, worker, signal()))
      .toMatchObject({ calls: 3, answer: 'oracle-alpha', passed: ['a'], failed: ['b'], verdict: 'unresolved-checks',
        attempts: [{ accepted: true }, { accepted: false }, { accepted: false }] })
  })
  it('supports exact and exclusion checks and a one-call budget', async () => {
    const worker = vi.fn(async () => 'yes')
    expect(await executeCognitiveOperation('solve', { task: 'decide', maxCalls: 1, checks: [
      { id: 'exact', kind: 'exact', expected: 'yes' }, { id: 'exclude', kind: 'excludes', expected: 'no' },
    ] }, worker, signal())).toMatchObject({ calls: 1, passed: ['exact', 'exclude'] })
    await expect(executeCognitiveOperation('solve', { task: 'decide', checks, maxCalls: 5 }, worker, signal()))
      .rejects.toThrow('COGNITIVE_INVALID_BUDGET')
    expect(worker).toHaveBeenCalledTimes(1)
  })
  it('rejects invalid and duplicate checks before inference', async () => {
    const worker = vi.fn(async () => 'unused')
    await expect(executeCognitiveOperation('solve', { task: 'solve', checks: [checks[0], checks[0]] }, worker, signal())).rejects.toThrow('COGNITIVE_DUPLICATE_ID')
    await expect(executeCognitiveOperation('solve', { task: 'solve', checks: [{ id: 'bad', kind: 'regex', expected: 'x' }] }, worker, signal())).rejects.toThrow('COGNITIVE_INVALID_CHECK')
    expect(worker).not.toHaveBeenCalled()
  })
  it('stops on cancellation without declaring a successful solution', async () => {
    const controller = new AbortController()
    const worker = vi.fn(async () => { controller.abort(); return 'oracle-alpha' })
    await expect(executeCognitiveOperation('solve', { task: 'solve', checks }, worker, controller.signal)).rejects.toThrow()
    expect(worker).toHaveBeenCalledTimes(1)
  })
})

describe('deterministic cognitive dependency scheduling', () => {
  const tasks = [
    { id: 'publish', dependencies: ['test', 'review'] },
    { id: 'review', dependencies: ['build'] },
    { id: 'build', dependencies: [] },
    { id: 'test', dependencies: ['build'] },
  ]
  it('orders dependent tasks and identifies only currently ready work without model calls', async () => {
    const worker = vi.fn(async () => 'unused')
    expect(await executeCognitiveOperation('schedule', { tasks }, worker, signal())).toMatchObject({
      calls: 0, waves: [['build'], ['review', 'test'], ['publish']], ready: ['build'],
      blocked: ['publish', 'review', 'test'], completionEvidenceVerified: false, executionAuthorized: false,
    })
    expect(worker).not.toHaveBeenCalled()
  })
  it('recomputes ready work from reported completion references, not assumed success', async () => {
    const worker = vi.fn(async () => 'unused')
    expect(await executeCognitiveOperation('schedule', { tasks, completed: [{ id: 'build', evidence: 'receipt-1' }] }, worker, signal()))
      .toMatchObject({ ready: ['review', 'test'], blocked: ['publish'], completed: ['build'], completionEvidenceVerified: false })
    expect(worker).not.toHaveBeenCalled()
  })
  it('rejects cycles, missing dependencies, duplicate dependencies and inconsistent completions', async () => {
    const worker = vi.fn(async () => 'unused')
    for (const [raw, error] of [
      [{ tasks: [{ id: 'a', dependencies: ['b'] }, { id: 'b', dependencies: ['a'] }] }, 'COGNITIVE_DEPENDENCY_CYCLE'],
      [{ tasks: [{ id: 'a', dependencies: ['missing'] }] }, 'COGNITIVE_UNKNOWN_DEPENDENCY'],
      [{ tasks: [{ id: 'a', dependencies: ['a', 'a'] }] }, 'COGNITIVE_DUPLICATE_DEPENDENCY'],
      [{ tasks, completed: [{ id: 'publish', evidence: 'claim' }] }, 'COGNITIVE_INCONSISTENT_COMPLETION'],
      [{ tasks, completed: [{ id: 'missing', evidence: 'claim' }] }, 'COGNITIVE_UNKNOWN_COMPLETION'],
    ] as const) await expect(executeCognitiveOperation('schedule', raw, worker, signal())).rejects.toThrow(error)
    expect(worker).not.toHaveBeenCalled()
  })
  it('honors cancellation and handles all tasks reported complete', async () => {
    const worker = vi.fn(async () => 'unused')
    const controller = new AbortController()
    controller.abort()
    await expect(executeCognitiveOperation('schedule', { tasks }, worker, controller.signal)).rejects.toThrow()
    expect(await executeCognitiveOperation('schedule', { tasks, completed: tasks.map(task => ({ id: task.id, evidence: 'receipt-' + task.id })) }, worker, signal()))
      .toMatchObject({ ready: [], blocked: [], waves: [], calls: 0 })
    expect(worker).not.toHaveBeenCalled()
  })
})

describe('bounded environment observation reconciliation', () => {
  it('separates missing, stale, conflicting and reported values with zero inference', async () => {
    const now = Date.now()
    const worker = vi.fn(async () => 'unused')
    const observations = [
      { id: 'old', key: 'focus', source: 'uia', value: 'window-a', observedAt: now - 120_000 },
      { id: 'a', key: 'network', source: 'probe-a', value: 'online', observedAt: now - 100 },
      { id: 'b', key: 'network', source: 'probe-b', value: 'offline', observedAt: now - 100 },
      { id: 'c', key: 'power', source: 'os', value: 'ac', observedAt: now - 100 },
    ]
    expect(await executeCognitiveOperation('observe', { keys: ['missing', 'focus', 'network', 'power'], observations }, worker, signal()))
      .toMatchObject({ calls: 0, independentTruthVerification: false, executionAuthorized: false, observations: [
        { key: 'missing', state: 'missing', sourceIds: [] },
        { key: 'focus', state: 'stale', sourceIds: ['old'] },
        { key: 'network', state: 'conflicting', sourceIds: ['a', 'b'] },
        { key: 'power', state: 'reported', value: 'ac', sourceIds: ['c'] },
      ] })
    expect(worker).not.toHaveBeenCalled()
  })
  it('supersedes older observations only from the same observer', async () => {
    const now = Date.now()
    const worker = vi.fn(async () => 'unused')
    const observations = [
      { id: 'a', key: 'focus', source: 'uia', value: 'old', observedAt: now - 500 },
      { id: 'b', key: 'focus', source: 'uia', value: 'new', observedAt: now - 100 },
    ]
    expect(await executeCognitiveOperation('observe', { keys: ['focus'], observations }, worker, signal()))
      .toMatchObject({ observations: [{ key: 'focus', state: 'reported', value: 'new', sourceIds: ['b'] }] })
    expect(worker).not.toHaveBeenCalled()
  })
  it('rejects future times, unknown keys and invalid freshness budgets', async () => {
    const worker = vi.fn(async () => 'unused')
    const row = { id: 'a', key: 'focus', source: 'uia', value: 'window', observedAt: Date.now() }
    await expect(executeCognitiveOperation('observe', { keys: ['focus'], observations: [{ ...row, observedAt: Date.now() + 60_000 }] }, worker, signal())).rejects.toThrow('COGNITIVE_INVALID_OBSERVATION_TIME')
    await expect(executeCognitiveOperation('observe', { keys: ['network'], observations: [row] }, worker, signal())).rejects.toThrow('COGNITIVE_UNKNOWN_OBSERVATION_KEY')
    await expect(executeCognitiveOperation('observe', { keys: ['focus'], observations: [], maxAgeMs: 0 }, worker, signal())).rejects.toThrow('COGNITIVE_INVALID_OBSERVATION_AGE')
    expect(worker).not.toHaveBeenCalled()
  })
  it('preserves conflicting values at the same timestamp and honors cancellation', async () => {
    const now = Date.now()
    const worker = vi.fn(async () => 'unused')
    const observations = [
      { id: 'a', key: 'focus', source: 'uia', value: 'one', observedAt: now },
      { id: 'b', key: 'focus', source: 'uia', value: 'two', observedAt: now },
    ]
    expect(await executeCognitiveOperation('observe', { keys: ['focus'], observations }, worker, signal()))
      .toMatchObject({ observations: [{ state: 'conflicting', sourceIds: ['a', 'b'] }] })
    const controller = new AbortController()
    controller.abort()
    await expect(executeCognitiveOperation('observe', { keys: ['focus'], observations }, worker, controller.signal)).rejects.toThrow()
    expect(worker).not.toHaveBeenCalled()
  })
})

describe('canonical cognitive receipt inspection', () => {
  function call(callId: string, seq: number): SessionEvent {
    return { type: 'tool/call', seq, time: 1000 + seq * 10, data: { callId, name: 'computer', arguments: 'private-arguments' } } as unknown as SessionEvent
  }
  function result(callId: string, seq: number, failed = false): SessionEvent {
    return { type: 'tool/result', seq, time: 1000 + seq * 10, data: {
      message: { source: { callId }, content: [{ type: 'text', text: 'private-payload', isError: failed }] },
    } } as unknown as SessionEvent
  }
  it('distinguishes actual returns, errors, missing receipts and unfinished calls', () => {
    const events = [call('ok', 1), result('ok', 2), call('bad', 3), result('bad', 4, true), call('pending', 5)]
    const output = inspectCognitiveReceipts({ callIds: ['ok', 'bad', 'pending', 'missing'] }, events, 0, signal())
    expect(output).toMatchObject({ calls: 0, canonicalSessionLog: true, externalEffectVerified: false, receipts: [
      { callId: 'ok', state: 'tool-returned', durationMs: 10 },
      { callId: 'bad', state: 'tool-error' },
      { callId: 'pending', state: 'pending-or-unobserved' },
      { callId: 'missing', state: 'not-observed' },
    ] })
    expect(JSON.stringify(output)).not.toContain('private-')
  })
  it('excludes inherited events and rejects ambiguous duplicated receipts', () => {
    const events = [call('inherited', 1), result('inherited', 2), call('dup', 3), result('dup', 4), result('dup', 5)]
    expect(inspectCognitiveReceipts({ callIds: ['inherited', 'dup'] }, events, 3, signal())).toMatchObject({
      receipts: [{ state: 'not-observed' }, { state: 'ambiguous' }],
    })
  })
  it('does not accept model-supplied receipts or expose old unobserved calls', () => {
    const events = [call('old', 0), result('old', 1), ...Array.from({ length: 512 }, (_, i) => call(`other-${i}`, i + 2))]
    expect(inspectCognitiveReceipts({ callIds: ['old'], receipts: [{ callId: 'old', state: 'tool-returned' }] }, events, 0, signal()))
      .toMatchObject({ inspectedEvents: 512, truncated: true, receipts: [{ state: 'not-observed' }] })
  })
  it('rejects duplicate requests and respects cancellation', () => {
    expect(() => inspectCognitiveReceipts({ callIds: ['a', 'a'] }, [], 0, signal())).toThrow('COGNITIVE_DUPLICATE_ID')
    const controller = new AbortController()
    controller.abort()
    expect(() => inspectCognitiveReceipts({ callIds: ['a'] }, [], 0, controller.signal)).toThrow()
  })
})

describe('cognitive regression edge cases', () => {
  it('uses the fourth strategy and the automatic larger-check budget', async () => {
    const checks = Array.from({ length: 4 }, (_, i) => ({ id: String(i), kind: 'contains', expected: String(i) }))
    const worker = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce('none').mockResolvedValueOnce('0').mockResolvedValueOnce('0 1')
      .mockResolvedValueOnce('0 1 2 3')
    expect(await executeCognitiveOperation('solve', { task: 'solve', checks, maxCalls: 4 }, worker, signal()))
      .toMatchObject({ calls: 4, verdict: 'all-supplied-checks-passed' })
    expect(worker.mock.calls[3]?.[0]).toContain('0 1')
    const limited = vi.fn(async () => 'none')
    expect(await executeCognitiveOperation('solve', { task: 'solve', checks }, limited, signal()))
      .toMatchObject({ calls: 3, budget: 3, verdict: 'unresolved-checks' })
  })

  it('rejects duplicate observation keys and duplicate training cases before inference', async () => {
    const worker = vi.fn(async () => 'unused')
    await expect(executeCognitiveOperation('observe', { keys: ['focus', 'focus'], observations: [] }, worker, signal()))
      .rejects.toThrow('COGNITIVE_DUPLICATE_ID')
    await expect(executeCognitiveOperation('optimize', {
      baseline: 'old',
      cases: [{ id: 'a', input: 'one', expected: '1' }, { id: 'b', input: 'two', expected: '2' }],
      training: [{ id: 'c', input: 'three', expected: '3' }, { id: 'd', input: 'three', expected: '3' }],
    }, worker, signal())).rejects.toThrow('COGNITIVE_DUPLICATE_CASE')
    expect(worker).not.toHaveBeenCalled()
  })

  it('rejects non-array output and duplicate claims, and prefers a clean grounded answer', async () => {
    const claim = { statement: 'confirmed', sourceId: 'a', quote: 'actual evidence' }
    const worker = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce('{}')
      .mockResolvedValueOnce(JSON.stringify([claim, claim]))
      .mockResolvedValueOnce(JSON.stringify([claim]))
    const result = await executeCognitiveOperation('ground', {
      task: '?', effort: 'expert', units: [{ id: 'a', content: 'actual evidence' }],
    }, worker, signal())
    expect(result).toMatchObject({ calls: 3, claims: [claim], rejectedClaims: 0, evidenceStatus: 'literal-matches-only' })
  })
})
