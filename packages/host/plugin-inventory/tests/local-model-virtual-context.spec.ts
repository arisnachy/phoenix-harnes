import { describe, expect, it } from 'vitest'
import { describeLocalContextPolicy, planContextPages } from '../src/local-model/virtual-context.js'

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
  it('fails explicitly when no page can fit or the counter is invalid', () => {
    expect(() => planContextPages('a', 1, () => 2)).toThrow(RangeError)
    expect(() => planContextPages('a', 1, () => NaN)).toThrow(RangeError)
    expect(() => planContextPages('a', 0, s => s.length)).toThrow(RangeError)
  })
})
