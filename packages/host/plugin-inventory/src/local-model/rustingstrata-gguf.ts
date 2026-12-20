import { open } from 'node:fs/promises'

/** Untrusted GGUF declarations, not proof of engine compatibility. */
export interface GgufFacts {
  architecture: string
  contextWindow?: number
  fileType?: number
}

const maxPrefix = 32 * 1024 ** 2
const fixed = new Map<number, number>([[0, 1], [1, 1], [2, 2], [3, 2], [4, 4], [5, 4], [6, 4], [7, 1], [10, 8], [11, 8], [12, 8]])

/** Parse bounded v3 metadata. Split models are not eligible until shard validation is available.
 * @param bytes - Bounded initial bytes of the artifact.
 * @returns Declared model facts, or undefined for unsupported or incomplete metadata.
 */
export function parseRustingGgufFacts(bytes: Buffer): GgufFacts | undefined {
  if (bytes.length < 24 || bytes.toString('ascii', 0, 4) !== 'GGUF' || bytes.readUInt32LE(4) !== 3) return
  const end = Math.min(bytes.length, maxPrefix)
  let offset = 8
  const take = (size: number): number => {
    if (size < 0 || size > end - offset) throw new Error('GGUF metadata exceeds bounds')
    const start = offset
    offset += size
    return start
  }
  const u32 = (): number => bytes.readUInt32LE(take(4))
  const u64 = (maximum: number): number => {
    const value = bytes.readBigUInt64LE(take(8))
    if (value > BigInt(maximum)) throw new Error('GGUF metadata count exceeds bounds')
    return Number(value)
  }
  const str = (limit: number, decode: boolean): string => {
    const length = u64(limit)
    const start = take(length)
    return decode ? bytes.toString('utf8', start, start + length) : ''
  }
  try {
    if (u64(100_000) === 0) return
    const count = u64(8192)
    let architecture: string | undefined
    let fileType: number | undefined
    const contexts = new Map<string, number>()
    const seen = new Set<string>()
    for (let i = 0; i < count; i++) {
      const key = str(4096, true)
      const type = u32()
      if (key.startsWith('split.') || seen.has(key)) return
      seen.add(key)
      if (key === 'general.architecture') {
        if (type !== 8) return
        architecture = str(128, true)
      } else if (key === 'general.file_type' || key.endsWith('.context_length')) {
        if (type !== 4) return
        const value = u32()
        if (key === 'general.file_type') fileType = value
        else contexts.set(key, value)
      } else if (type === 9) {
        const elementType = u32()
        const elements = u64(2_000_000)
        const size = fixed.get(elementType)
        if (size !== undefined) take(elements * size)
        else if (elementType === 8) {
          for (let j = 0; j < elements; j++) str(end, false)
        } else return
      } else {
        const size = fixed.get(type)
        if (size !== undefined) take(size)
        else if (type === 8) str(end, false)
        else return
      }
    }
    if (architecture === undefined || !/^[a-z][a-z0-9_-]{0,63}$/u.test(architecture)) return
    const contextWindow = contexts.get(architecture + '.context_length')
    return { architecture, ...(contextWindow === undefined || contextWindow === 0 ? {} : { contextWindow }),
      ...(fileType === undefined ? {} : { fileType }) }
  } catch { return undefined }
}

/** Read a bounded prefix of a canonical file without loading tensors.
 * @param path - Canonical host-owned model path.
 * @returns Header facts, or undefined if the file is absent or invalid.
 */
export async function readRustingGgufFacts(path: string): Promise<GgufFacts | undefined> {
  if (/-\d{5}-of-\d{5}\.gguf$/iu.test(path)) return
  try {
    const handle = await open(path, 'r')
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size < 24) return
      const prefix = Buffer.alloc(Math.min(info.size, maxPrefix))
      let offset = 0
      while (offset < prefix.length) {
        const { bytesRead } = await handle.read(prefix, offset, prefix.length - offset, offset)
        if (bytesRead === 0) break
        offset += bytesRead
      }
      return parseRustingGgufFacts(prefix.subarray(0, offset))
    } finally { await handle.close() }
  } catch { return undefined }
}

type RustingCudaGgufCandidate =
  | { kind: 'candidate'; quantization: string; nativeContextWindow: number }
  | { kind: 'requires-profile' | 'unverified-quantization' | 'missing-context' }

const initialDenseArchitectures = new Set(['qwen3', 'qwen35'])
// GGUF general.file_type (llama_ftype), not ggml tensor type numbers.
const initialCudaFileTypes = new Map([[14, 'Q4_K_S'], [15, 'Q4_K_M'], [16, 'Q5_K_S'], [17, 'Q5_K_M']])

/**
 * Screen an ordinary, unsplit GGUF for the first generic CUDA profile.
 * Positive metadata is not proof of a successful load or fit on this GPU.
 * @param facts - Bounded header facts from the canonical GGUF.
 * @returns The preliminary classification, before native compatibility and memory checks.
 */
export function classifyRustingCudaGguf(facts: GgufFacts): RustingCudaGgufCandidate {
  if (!initialDenseArchitectures.has(facts.architecture)) return { kind: 'requires-profile' }
  const quantization = facts.fileType === undefined ? undefined : initialCudaFileTypes.get(facts.fileType)
  if (quantization === undefined) return { kind: 'unverified-quantization' }
  const nativeContextWindow = facts.contextWindow
  if (nativeContextWindow === undefined || !Number.isSafeInteger(nativeContextWindow) || nativeContextWindow < 4096) {
    return { kind: 'missing-context' }
  }
  return { kind: 'candidate', quantization, nativeContextWindow }
}
