import { describe, expect, it } from 'vitest'
import { parseRustingGgufFacts } from '../src/local-model/rustingstrata-gguf.js'

function number(value: number, width: 4 | 8): Buffer {
  const bytes = Buffer.alloc(width)
  if (width === 4) bytes.writeUInt32LE(value)
  else bytes.writeBigUInt64LE(BigInt(value))
  return bytes
}
function string(value: string): Buffer {
  const bytes = Buffer.from(value)
  return Buffer.concat([number(bytes.length, 8), bytes])
}
function header(entries: Buffer[]): Buffer {
  return Buffer.concat([Buffer.from('GGUF'), number(3, 4), number(1, 8), number(entries.length, 8), ...entries])
}
const arch = Buffer.concat([string('general.architecture'), number(8, 4), string('qwen4exp')])
const int = (name: string, value: number): Buffer => Buffer.concat([string(name), number(4, 4), number(value, 4)])

describe('RustingStrata GGUF metadata', () => {
  it('identifies architecture, declared context and file type', () => {
    expect(parseRustingGgufFacts(header([int('qwen4exp.context_length', 262144), arch, int('general.file_type', 23)])))
      .toEqual({ architecture: 'qwen4exp', contextWindow: 262144, fileType: 23 })
  })
  it('rejects split, duplicate and truncated metadata', () => {
    expect(parseRustingGgufFacts(header([arch, int('split.count', 2)]))).toBeUndefined()
    expect(parseRustingGgufFacts(header([arch, arch]))).toBeUndefined()
    expect(parseRustingGgufFacts(header([arch]).subarray(0, -1))).toBeUndefined()
  })
  it('bounds declared string lengths before advancing through metadata', () => {
    const huge = Buffer.concat([string('general.architecture'), number(8, 4), number(2 ** 40, 8)])
    expect(parseRustingGgufFacts(header([huge]))).toBeUndefined()
  })
})
