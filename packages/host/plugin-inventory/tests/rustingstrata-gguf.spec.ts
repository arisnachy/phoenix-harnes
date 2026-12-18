import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocalModelPaths } from '../src/local-model/paths.js'
import { listRustingStrataModels } from '../src/local-model/rustingstrata-runtime.js'
import { describe, expect, it } from 'vitest'
import { classifyRustingCudaGguf, parseRustingGgufFacts } from '../src/local-model/rustingstrata-gguf.js'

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

describe('RustingStrata CUDA candidate checks', () => {
  it('recognizes ordinary single-file Qwen GGUF candidates by metadata', () => {
    expect(classifyRustingCudaGguf({ architecture: 'qwen3', contextWindow: 40960, fileType: 15 }))
      .toEqual({ kind: 'candidate', quantization: 'Q4_K_M', nativeContextWindow: 40960 })
  })
  it('does not generalize the external-PLE Qwen profile or advertise uncertain GPU quants', () => {
    expect(classifyRustingCudaGguf({ architecture: 'qwen4exp', contextWindow: 262144, fileType: 15 }))
      .toEqual({ kind: 'requires-profile' })
    expect(classifyRustingCudaGguf({ architecture: 'unknown', contextWindow: 40960, fileType: 15 }))
      .toEqual({ kind: 'requires-profile' })
    expect(classifyRustingCudaGguf({ architecture: 'qwen35', contextWindow: 40960, fileType: 999 }))
      .toEqual({ kind: 'unverified-quantization' })
    expect(classifyRustingCudaGguf({ architecture: 'qwen3', fileType: 15 }))
      .toEqual({ kind: 'missing-context' })
  })
})
it('adds standalone dense Qwen models from the managed directory by metadata, not their names', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rusting-models-'))
  try {
    const paths = createLocalModelPaths(root)
    await mkdir(paths.modelsDir)
    const dense = Buffer.concat([string('general.architecture'), number(8, 4), string('qwen3')])
    await writeFile(join(paths.modelsDir, 'renamed-arbitrary.gguf'), header([dense, int('qwen3.context_length', 40960), int('general.file_type', 15)]))
    await writeFile(join(paths.modelsDir, 'incomplete-00001-of-00002.gguf'), header([dense, int('qwen3.context_length', 40960), int('general.file_type', 15)]))
    expect((await listRustingStrataModels(paths)).filter(model => model.id.startsWith('rustingstrata:gguf-'))).toEqual([
      expect.objectContaining({ id: expect.stringMatching(/^rustingstrata:gguf-/), backend: 'rustingstrata',
        contextWindow: 40960, nativeContextWindow: 40960, quantization: 'Q4_K_M', recommended: false }),
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
