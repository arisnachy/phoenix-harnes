import { describe, expect, it } from 'vitest'
import { display, isRecord } from '../src/client/chat/visual-value.ts'

describe('visual value presentation', () => {
  it('keeps objects distinct from absent values, scalars and arrays', () => {
    expect([{}, null, 'x', []].map(isRecord)).toEqual([true, false, false, false])
  })

  it('preserves normal chart labels and table cell values', () => {
    expect([null, undefined, ' a ', 3, false, [1], { value: 2 }].map(display))
      .toEqual(['null', '', ' a ', '3', 'false', '[1]', '{"value":2}'])
  })

  it('renders a safe label for values that JSON omits or cannot serialize', () => {
    const circular: { self?: object } = {}
    circular.self = circular
    expect(display(circular)).toBe('[unprintable value]')
    expect(display(Symbol('fixture'))).toBe('[unprintable value]')
  })
})
