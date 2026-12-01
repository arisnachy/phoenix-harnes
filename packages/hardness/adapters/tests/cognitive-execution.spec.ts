import { describe, expect, it, vi } from 'vitest'
import { createCognitiveExecutionTool, executeCognitiveOperation } from '../src/cognitive-execution.ts'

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
