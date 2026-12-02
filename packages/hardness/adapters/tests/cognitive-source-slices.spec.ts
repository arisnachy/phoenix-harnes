import { describe, expect, it } from 'vitest'
import { sliceCognitiveSources } from '../src/cognitive-source-slices.ts'

describe('bounded cognitive source slicing', () => {
  it('preserves source text and identity without splitting Unicode code points', () => {
    const text = 'a'.repeat(255) + '🚀' + 'é'.repeat(200)
    const fragments = sliceCognitiveSources([{ id: 'source', content: text }], 256)
    expect(fragments.map(fragment => fragment.content).join('')).toBe(text)
    expect(fragments.every(fragment => Buffer.byteLength(fragment.content) <= 256)).toBe(true)
    expect(fragments.map(fragment => fragment.id)).toEqual(['source#1', 'source#2', 'source#3'])
    expect(fragments.map(fragment => fragment.sourceId)).toEqual(['source', 'source', 'source'])
    expect(fragments[1]?.content.startsWith('🚀')).toBe(true)
  })

  it('never drops later sources or silently exceeds the shared inference limit', () => {
    expect(() => sliceCognitiveSources([
      { id: 'a', content: 'x'.repeat(1536) }, { id: 'b', content: 'next source' },
    ], 256)).toThrow('COGNITIVE_FRAGMENT_LIMIT')
    expect(sliceCognitiveSources([{ id: 'a', content: 'x'.repeat(1536) }], 256)).toHaveLength(6)
  })
})

describe('explicit extended fragment allowance', () => {
  it('allows twelve bounded fragments without changing the default', () => {
    const source = [{ id: 'a', content: 'x'.repeat(12 * 256) }]
    expect(() => sliceCognitiveSources(source, 256)).toThrow('COGNITIVE_FRAGMENT_LIMIT')
    const result = sliceCognitiveSources(source, 256, 12)
    expect(result).toHaveLength(12)
    expect(result.map(fragment => fragment.content).join('')).toBe(source[0]?.content)
    expect(() => sliceCognitiveSources(source, 256, 13)).toThrow('COGNITIVE_INVALID_FRAGMENT_BUDGET')
  })
})
