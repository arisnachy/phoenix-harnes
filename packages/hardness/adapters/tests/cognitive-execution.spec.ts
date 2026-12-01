import { describe, expect, it, vi } from 'vitest'
import { CallId } from '@phoenix-ai/dsh-llm'
import type { Agent } from '@phoenix-ai/dsh-agent'
import type { ToolRunContext } from '@phoenix-ai/dsh-tools'
import { createCognitiveExecutionTool, createCognitiveWorker, executeCognitiveOperation } from '../src/cognitive-execution.ts'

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
    const units = Array.from({ length: 6 }, (_, i) => ({ id: 'source-' + i, content: 'text-' + i }))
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

describe('bounded alternative search and evaluator revision', () => {
  const request = { task: 'Solve a problem', rubric: 'Correctness and evidence', baseline: 'original' }
  const judge = (score: number, feedback = 'check evidence') => JSON.stringify({ score, feedback })

  it('expands the strongest candidate and retains evidence and parentage', async () => {
    const worker = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce(judge(40))
      .mockResolvedValueOnce('better').mockResolvedValueOnce(judge(80))
      .mockResolvedValueOnce('worse').mockResolvedValueOnce(judge(20))
      .mockResolvedValueOnce('best').mockResolvedValueOnce(judge(90))
    const result = await executeCognitiveOperation('search', request, worker, signal())
    expect(result).toMatchObject({ calls: 7, selected: 'repair', answer: 'best', improved: true, promoted: false, independentTruthVerification: false,
      candidates: [{ id: 'baseline', parent: null, score: 40 }, { id: 'alternative', parent: 'baseline', score: 80 },
        { id: 'contrast', parent: 'baseline', score: 20 }, { id: 'repair', parent: 'alternative', score: 90 }] })
    expect(worker.mock.calls[5]?.[0]).toContain('better')
    expect(worker.mock.calls[6]?.[0]).not.toContain('alternative')
  })

  it('keeps baseline on ties and regressions and runs two bounded revisions', async () => {
    const worker = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce(judge(80))
      .mockResolvedValueOnce('tied').mockResolvedValueOnce(judge(80))
      .mockResolvedValueOnce('regression').mockResolvedValueOnce(judge(70))
    await expect(executeCognitiveOperation('reflect', request, worker, signal())).resolves.toMatchObject({ calls: 5, selected: 'baseline', answer: 'original', improved: false })
  })

  it('skips duplicate answers without extra judgment', async () => {
    const worker = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce(judge(80)).mockResolvedValue('original')
    await expect(executeCognitiveOperation('search', request, worker, signal())).resolves.toMatchObject({ calls: 4, selected: 'baseline', candidates: [{ id: 'baseline' }] })
  })

  it('fails closed on invalid judgment and invalid input', async () => {
    const worker = vi.fn(async () => judge(101))
    await expect(executeCognitiveOperation('reflect', request, worker, signal())).rejects.toThrow('COGNITIVE_INVALID_SCORE')
    expect(worker).toHaveBeenCalledTimes(1)
    await expect(executeCognitiveOperation('search', { ...request, rubric: '' }, worker, signal())).rejects.toThrow('COGNITIVE_INVALID_TEXT')
    expect(worker).toHaveBeenCalledTimes(1)
  })

  it('cancels alternative search during inference', async () => {
    const controller = new AbortController()
    const worker = vi.fn(async () => { controller.abort(); return judge(80) })
    await expect(executeCognitiveOperation('search', request, worker, controller.signal)).rejects.toThrow()
    expect(worker).toHaveBeenCalledTimes(1)
  })
})

describe('bounded instruction evolution', () => {
  const request = { baseline: 'old', training: [{ id: 'train', input: 'train input', expected: 'train oracle' }],
    cases: [{ id: 'a', input: 'test input A', expected: 'test oracle A' }, { id: 'b', input: 'test input B', expected: 'test oracle B' }] }

  it('selects on training only and evaluates the winner once on the untouched test split', async () => {
    const worker = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce('wrong').mockResolvedValueOnce('variant A').mockResolvedValueOnce('train oracle')
      .mockResolvedValueOnce('variant B').mockResolvedValueOnce('wrong')
      .mockResolvedValueOnce('wrong').mockResolvedValueOnce('test oracle A')
      .mockResolvedValueOnce('test oracle B').mockResolvedValueOnce('test oracle B')
    await expect(executeCognitiveOperation('evolve', request, worker, signal())).resolves.toMatchObject({
      candidate: 'variant A', calls: 9, baselinePasses: 1, candidatePasses: 2, regressions: [], promoted: false,
      verdict: 'candidate-improved-on-supplied-cases',
    })
    for (const [prompt] of worker.mock.calls.slice(0, 5)) expect(prompt).not.toContain('test input')
    for (const [prompt] of worker.mock.calls) expect(prompt).not.toContain('test oracle')
    expect(worker.mock.calls[6]?.[0]).toContain('variant A')
    expect(worker.mock.calls[6]?.[0]).not.toContain('variant B')
  })

  it('does not consult the test split if training does not improve', async () => {
    const worker = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce('train oracle').mockResolvedValueOnce('variant A').mockResolvedValueOnce('train oracle')
      .mockResolvedValueOnce('variant B').mockResolvedValueOnce('train oracle')
    await expect(executeCognitiveOperation('evolve', request, worker, signal())).resolves.toMatchObject({
      calls: 5, candidate: 'old', cases: [], verdict: 'retain-baseline', promoted: false,
    })
  })

  it('rejects train/test overlap before any model call', async () => {
    const worker = vi.fn(async () => 'unused')
    await expect(executeCognitiveOperation('evolve', { ...request, training: [request.cases[0]] }, worker, signal())).rejects.toThrow('COGNITIVE_TRAIN_TEST_OVERLAP')
    expect(worker).not.toHaveBeenCalled()
  })
})
