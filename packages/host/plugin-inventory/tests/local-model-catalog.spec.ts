import { describe, expect, it } from 'vitest'
import { getLocalModelCatalog, getRuntimeManifest, resolveQwen35RuntimeContextWindow, estimateLocalKvBytesPerToken, resolveAdaptiveLocalContext, parseOllamaResidency } from '../src/local-model/catalog.js'

describe('Phoenix Local catalog', () => {
  it('recommends the existing CPU-friendly Ollama Qwen 2B and keeps native GGUF models selectable', () => {
    const catalog = getLocalModelCatalog()
    const model = catalog.find(entry => entry.recommended)
    expect(model).toMatchObject({
      id: 'qwen3.5-2b-ollama-q4-k-m',
      displayName: 'Qwen 3.5 2B Q4_K_M · Ollama',
      backend: 'ollama',
      ollamaModel: 'qwen3.5:2b-q4_K_M',
      contextWindow: resolveQwen35RuntimeContextWindow(),
      nativeContextWindow: 262144,
      maxTokens: 768,
      recommended: true,
    })
    expect(catalog).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'gemma-4-e2b-it-q4-0',
        backend: 'llama-server',
        sha256: '8e30dff3ac4c8434c49a7036fa15564bdbb6044e42bf04550bf1a096ad7e6a52',
        recommended: false,
      }),
      expect.objectContaining({
        id: 'qwen3.5-4b-q4-k-m',
        displayName: 'Qwen3.5-4B Q4_K_M',
        contextWindow: 262144,
        maxTokens: 2048,
        recommended: false,
      }),
    ]))
  })

  it('offers safe local context defaults and explicit native-window tuning', () => {
    expect(resolveQwen35RuntimeContextWindow('')).toBe(16384)
    expect(resolveQwen35RuntimeContextWindow('4096')).toBe(4096)
    expect(resolveQwen35RuntimeContextWindow('32768')).toBe(32768)
    expect(resolveQwen35RuntimeContextWindow('131072')).toBe(131072)
    expect(resolveQwen35RuntimeContextWindow('262144')).toBe(262144)
    expect(resolveQwen35RuntimeContextWindow('1010000')).toBe(16384)
    expect(resolveQwen35RuntimeContextWindow('0')).toBe(16384)
    expect(resolveQwen35RuntimeContextWindow('invalid')).toBe(16384)
  })

  it('pins the verified Windows x64 llama.cpp runtime', () => {
    expect(getRuntimeManifest('win32', 'x64')).toEqual({
      version: 'b10964',
      archiveName: 'llama-b10964-bin-win-cpu-x64.zip',
      sourceUrl: 'https://github.com/ggml-org/llama.cpp/releases/download/b10964/llama-b10964-bin-win-cpu-x64.zip',
      sha256: '917f39c076402c421224824607397af20f53625a60defc20e8dd22446bf4c5d7',
      archiveSizeBytes: 18427629,
      executableRelativePath: 'llama-server.exe',
    })
  })

  it('does not invent an unverified runtime for unsupported targets', () => {
    expect(getRuntimeManifest('freebsd', 'x64')).toBeUndefined()
  })
})

describe('Adaptive local context admission', () => {
  it('uses exact architecture geometry', () => {
    const kv = estimateLocalKvBytesPerToken({ 'general.architecture': 'llama', 'llama.block_count': 32,
      'llama.attention.head_count': 32, 'llama.attention.head_count_kv': 8, 'llama.embedding_length': 4096 })
    expect(kv).toBe(163_840)
    expect(estimateLocalKvBytesPerToken({ 'general.architecture': 'unknown', 'vision.block_count': 32 })).toBeUndefined()
  })
  it('expands with memory without exceeding native capacity', () => {
    const kv = 163_840
    expect(resolveAdaptiveLocalContext(262_144, 32_000_000_000, 3_000_000_000, kv)).toBeGreaterThan(65_536)
    expect(resolveAdaptiveLocalContext(32_768, 64_000_000_000, 3_000_000_000, kv)).toBe(32_768)
    expect(resolveAdaptiveLocalContext(262_144, 3_000_000_000, 3_000_000_000, kv)).toBe(4_096)
    expect(resolveAdaptiveLocalContext(262_144, 32_000_000_000, 3_000_000_000)).toBeGreaterThan(16_384)
    expect(resolveAdaptiveLocalContext(undefined, 64_000_000_000, 3_000_000_000, kv)).toBe(4_096)
  })
})

it('reports only measured resident Ollama CPU/GPU allocations and exact tags', () => {
  const rows = parseOllamaResidency({ models: [
    { name: 'qwen:latest', size: 8_000_000_000, size_vram: 6_000_000_000, context_length: 65_536 },
    { name: 'bad:latest', size: 100, size_vram: 101 },
  ] })
  expect(rows.get('qwen:latest')).toEqual({ residentBytes: 8_000_000_000, residentVramBytes: 6_000_000_000, residentContextWindow: 65_536 })
  expect(rows.has('bad:latest')).toBe(false)
  expect(parseOllamaResidency({}).size).toBe(0)
})

it('accounts for only full attention layers on known Qwen hybrid geometry', () => {
  const info = { 'general.architecture': 'qwen35', 'qwen35.block_count': 24, 'qwen35.attention.head_count': 8,
    'qwen35.attention.head_count_kv': 2, 'qwen35.attention.key_length': 256, 'qwen35.attention.value_length': 256 }
  const hybrid = estimateLocalKvBytesPerToken({ ...info, 'qwen35.full_attention_interval': 4 })!
  expect(estimateLocalKvBytesPerToken({ ...info, 'qwen35.full_attention_interval': 4,
    'qwen35.attention.head_count': Array.from({ length: 24 }, () => 8),
    'qwen35.attention.head_count_kv': Array.from({ length: 24 }, (_, index) => index % 4 === 3 ? 2 : 0),
  })).toBe(hybrid)
  expect(estimateLocalKvBytesPerToken({ ...info, 'qwen35.attention.head_count_kv': [] })).toBeUndefined()
  expect(hybrid).toBeLessThan(estimateLocalKvBytesPerToken(info)!)
  expect(resolveAdaptiveLocalContext(262144, 16e9, 2e9, hybrid)).toBeGreaterThanOrEqual(131072)
  expect(resolveAdaptiveLocalContext(262144, 32e9, 2e9, hybrid)).toBe(262144)
})
