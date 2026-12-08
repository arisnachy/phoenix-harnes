import { describe, expect, it } from 'vitest'
import { describeLocalContextPolicy, executeVirtualContext, planContextPages } from '../src/local-model/virtual-context.js'

describe('local virtual context policy', () => {
  it('distinguishes 64K logical target from a small physical admission', () => {
    expect(describeLocalContextPolicy(4096, 262144)).toEqual({
      physicalContextWindow: 4096, preferredPhysicalContext: 65536,
      logicalContextTarget: 65536, virtualizationRequired: true,
    })
  })
  it('never requests an impossible physical floor', () => {
    expect(describeLocalContextPolicy(8192, 8192)).toMatchObject({
      preferredPhysicalContext: 8192, logicalContextTarget: 65536, virtualizationRequired: true,
    })
  })
  it('uses the current admission when the physical ceiling is unknown or invalid', () => {
    for (const ceiling of [undefined, 0, Infinity]) {
      expect(describeLocalContextPolicy(8192, ceiling)).toMatchObject({
        physicalContextWindow: 8192, preferredPhysicalContext: 8192,
      })
    }
  })
  it('retains exact million-token and larger admissions', () => {
    for (const capacity of [1_000_000, 2_000_000]) {
      expect(describeLocalContextPolicy(capacity, capacity)).toMatchObject({
        physicalContextWindow: capacity, logicalContextTarget: capacity, virtualizationRequired: false,
      })
    }
  })
  it('rejects invalid admission', () => {
    expect(() => describeLocalContextPolicy(0)).toThrow(RangeError)
  })
})

describe('lossless context page planning', () => {
  it('covers original Unicode text with no gaps, duplication or split surrogate pairs', () => {
    const text = 'Inicio 🧠 á漢 Fin\n'.repeat(100)
    const count = (s: string): number => Array.from(s).length + 3
    const pages = planContextPages(text, 19, count)
    expect(pages.length).toBeGreaterThan(1)
    expect(pages.map(p => text.slice(p.start, p.end)).join('')).toBe(text)
    let end = 0
    for (const page of pages) {
      expect(page.start).toBe(end)
      const slice = text.slice(page.start, page.end)
      expect(slice).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u)
      expect(page.tokens).toBe(count(slice))
      expect(page.tokens).toBeLessThanOrEqual(19)
      end = page.end
    }
    expect(end).toBe(text.length)
  })
  it('keeps a fitting document whole and handles empty text', () => {
    expect(planContextPages('abc', 5, s => s.length)).toEqual([{ start: 0, end: 3, tokens: 3 }])
    expect(planContextPages('', 5, s => s.length)).toEqual([])
  })
  it('advances past each complete code point when a candidate boundary splits a surrogate pair', () => {
    const text = 'a🧠b'
    const pages = planContextPages(text, 2, s => s.length)
    expect(pages.map(({ start, end }) => text.slice(start, end))).toEqual(['a', '🧠', 'b'])
  })
  it('uses the space between exponential search bounds', () => {
    const text = 'abcdefgh'
    const pages = planContextPages(text, 3, s => s.length)
    expect(pages.map(({ start, end }) => text.slice(start, end))).toEqual(['abc', 'def', 'gh'])
  })
  it('fails explicitly when no page can fit or the counter is invalid', () => {
    expect(() => planContextPages('a', 1, () => 2)).toThrow(RangeError)
    expect(() => planContextPages('a', 1, () => NaN)).toThrow(RangeError)
    expect(() => planContextPages('a', 0, s => s.length)).toThrow(RangeError)
  })
})

describe('virtual context execution', () => {
  const count = (text: string): number => text.length
  it('rejects invalid offsets and a source that ends early', async () => {
    const options = {
      pageBudget: 8, evidenceBudget: 8, countPageTokens: count, countEvidenceTokens: count,
      readPage: async () => 'ok', reduceEvidence: async () => 'ok',
    }
    await expect(executeVirtualContext('₲', { ...options, resume: { coveredCodeUnits: 2, evidence: 'ok' } })).rejects.toThrow('checkpoint offset')
    await expect(executeVirtualContext('🌐abcd', { ...options, resume: { coveredCodeUnits: 1, evidence: 'ok' } })).rejects.toThrow('checkpoint offset')
    await expect(executeVirtualContext({ length: 4, chunks: function* () { yield { start: 0, text: 'ok' } } }, options))
      .rejects.toThrow('Incomplete virtual document source')
  })
  it('returns empty coverage without asking the model to process an empty source', async () => {
    const unexpectedInference = async (): Promise<string> => { throw new Error('unexpected inference') }
    await expect(executeVirtualContext('', {
      pageBudget: 4, evidenceBudget: 4, countPageTokens: count, countEvidenceTokens: count,
      readPage: unexpectedInference, reduceEvidence: unexpectedInference,
    })).resolves.toEqual({ receipts: [], evidence: '', coveredCodeUnits: 0 })
  })
  it('refuses an invalid evidence budget before inference', async () => {
    const unexpectedInference = async (): Promise<string> => { throw new Error('unexpected inference') }
    await expect(executeVirtualContext('source', {
      pageBudget: 8, evidenceBudget: 0, countPageTokens: count, countEvidenceTokens: count,
      readPage: unexpectedInference, reduceEvidence: unexpectedInference,
    })).rejects.toThrow('Invalid evidence budget')
  })
  it.each([NaN, -1])('rejects an invalid evidence token count of %s', async (tokens) => {
    await expect(executeVirtualContext('source', {
      pageBudget: 8, evidenceBudget: 4, countPageTokens: count, countEvidenceTokens: () => tokens,
      readPage: async () => 'ok', reduceEvidence: async () => 'ok',
    })).rejects.toThrow('Invalid evidence token count')
  })
  it.each(['   ', 'oversized'])('rejects unusable page evidence %j before checkpointing', async (evidence) => {
    const saved: string[] = []
    await expect(executeVirtualContext('source', {
      pageBudget: 8, evidenceBudget: 4, countPageTokens: count, countEvidenceTokens: count,
      readPage: async () => evidence, reduceEvidence: async () => 'ok',
      onPage: async (page) => { saved.push(page.evidence) },
    })).rejects.toThrow('Invalid virtual context evidence')
    expect(saved).toEqual([])
  })
  it('processes every page sequentially and checkpoints original ranges', async () => {
    const original = 'abcdefghijklmnopqrstuvwxyz'
    const visited: string[] = []
    const saved: number[] = []
    const result = await executeVirtualContext(original, {
      pageBudget: 5, evidenceBudget: 16, countPageTokens: count, countEvidenceTokens: count,
      readPage: async (page, text) => { visited.push(text); return String(page.start) },
      reduceEvidence: async () => 'x',
      onPage: async (page) => { saved.push(page.end) },
    })
    expect(visited.join('')).toBe(original)
    expect(saved).toEqual(result.receipts.map(page => page.end))
    expect(result.coveredCodeUnits).toBe(original.length)
    expect(result.evidence.length).toBeLessThanOrEqual(16)
  })
  it('does not report completion if one model page fails', async () => {
    let calls = 0
    await expect(executeVirtualContext('abcdefghij', {
      pageBudget: 3, evidenceBudget: 12, countPageTokens: count, countEvidenceTokens: count,
      readPage: async () => { calls++; if (calls === 2) throw new Error('inference failed'); return 'ok' },
      reduceEvidence: async () => 'ok',
    })).rejects.toThrow('inference failed')
    expect(calls).toBe(2)
  })
  it('rejects a non-shrinking synthesis rather than discarding evidence', async () => {
    await expect(executeVirtualContext('abcdef', {
      pageBudget: 3, evidenceBudget: 4, countPageTokens: count, countEvidenceTokens: count,
      readPage: async () => 'abcd', reduceEvidence: async text => text,
    })).rejects.toThrow('did not meet the evidence budget')
  })
  it('honors cancellation before starting a subsequent page', async () => {
    const controller = new AbortController()
    let calls = 0
    await expect(executeVirtualContext('abcdef', {
      pageBudget: 3, evidenceBudget: 12, countPageTokens: count, countEvidenceTokens: count,
      signal: controller.signal,
      readPage: async () => { calls++; controller.abort(new Error('cancelled')); return 'ok' },
      reduceEvidence: async () => 'ok',
    })).rejects.toThrow('cancelled')
    expect(calls).toBe(1)
  })
})
