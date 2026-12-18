import { describe, expect, it } from 'vitest'
import { createRustingAnswerObserver } from '../src/local-model/rustingstrata-stream.js'

describe('RustingStrata gateway answer timing', () => {
  it('does not count reasoning or tools and recognizes a chunk-split visible answer', () => {
    const read = createRustingAnswerObserver()
    const encode = (text: string) => new TextEncoder().encode(text)
    expect(read(encode('data: {"choices":[{"delta":{"reasoning_content":"thought"}}]}\n\n'))).toBe(false)
    expect(read(encode('data: {"choices":[{"delta":{"tool_calls":[]}}]}\n\n'))).toBe(false)
    expect(read(encode('data: {"choices":[{"delta":{"con'))).toBe(false)
    expect(read(encode('tent":"respuesta"}}]}\n\n'))).toBe(true)
    expect(read(encode('data: {"choices":[{"delta":{"content":"second"}}]}\n\n'))).toBe(false)
  })

  it('stops measuring oversized input without accumulating it', () => {
    const read = createRustingAnswerObserver()
    expect(read(new Uint8Array(65_537))).toBe(false)
    expect(read(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'))).toBe(false)
  })
})
