import { describe, expect, it, vi } from 'vitest'
import { inspectSelectedOllamaModel, listInstalledOllamaModels, pullOllamaModel, resolvePhoenixHome } from '../src/local-model/node-runtime.js'

vi.mock('node:os', async importOriginal => ({
  ...await importOriginal<typeof import('node:os')>(),
  freemem: () => 8_000_000_000,
  totalmem: () => 16_000_000_000,
}))

describe('resolvePhoenixHome', () => {
  it('uses PHOENIX_HOME when Phoenix storage is explicitly configured', () => {
    expect(resolvePhoenixHome({ PHOENIX_HOME: '/srv/phoenix' }, '/home/phoenix')).toBe('/srv/phoenix')
  })

  it('defaults Phoenix-owned data to the .phoenix directory', () => {
    expect(resolvePhoenixHome({}, '/home/phoenix')).toBe('/home/phoenix/.phoenix')
  })

  it('does not inherit the legacy DSH_HOME namespace', () => {
    expect(resolvePhoenixHome({ DSH_HOME: '/srv/deepseek' }, '/home/phoenix')).toBe('/home/phoenix/.phoenix')
  })
})

describe('Ollama residency evidence', () => {
  it.each([
    { payload: { models: [] }, status: 200, absent: true },
    { payload: { models: [{ model: 'other:latest' }] }, status: 200, absent: true },
    { payload: { models: [{ model: 'Fixture:latest' }] }, status: 200, absent: false },
    { payload: { models: [{}] }, status: 200, absent: false },
    { payload: {}, status: 200, absent: false },
    { payload: { models: [] }, status: 503, absent: false },
  ])('requires a complete residency list ($status, absent: $absent)', async ({ payload, status, absent }) => {
    const request = vi.fn((url: string) => {
      if (url === 'http://127.0.0.1:11434/api/tags') {
        return Promise.resolve(Response.json({ models: [{ name: 'fixture' }] }))
      }
      if (url === 'http://127.0.0.1:11434/api/ps') return Promise.resolve(Response.json(payload, { status }))
      if (url === 'http://127.0.0.1:11434/api/show') return Promise.resolve(new Response(null, { status: 503 }))
      throw new Error('Unexpected fixture URL')
    })
    vi.stubGlobal('fetch', request)
    try {
      const [model] = await listInstalledOllamaModels()
      expect(model?.contextWindow).toBe(4096)
      expect(model?.nativeContextWindow).toBeUndefined()
      expect(model?.confirmedNotResident).toBe(absent ? true : undefined)
      expect(request).toHaveBeenCalledTimes(3)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

it('collects a valid installed digest without treating the resident model as its identity', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/api/tags')) return Response.json({ models: [
      { name: 'digest:latest', digest: 'A'.repeat(64) },
      { name: 'malformed:latest', digest: 'none' },
    ] })
    if (url.endsWith('/api/ps')) return Response.json({ models: [
      { name: 'digest:latest', digest: 'b'.repeat(64), size: 2000, size_vram: 0, context_length: 4096 },
    ] })
    if (url.endsWith('/api/show')) return new Response(null, { status: 503 })
    throw new Error('Unexpected fixture URL')
  }))
  try {
    const [valid, malformed] = await listInstalledOllamaModels()
    expect(valid?.installedDigest).toBe('a'.repeat(64))
    expect(malformed?.installedDigest).toBeUndefined()
  } finally {
    vi.unstubAllGlobals()
  }
})

it.each([true, false])('only inherits measured memory from the same installed artifact (matching: %s)', async matches => {
  const installedDigest = 'a'.repeat(64)
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/api/tags')) return Response.json({ models: [
      { name: 'fixture:latest', digest: installedDigest, size: 17_000_000_000 },
    ] })
    if (url.endsWith('/api/ps')) return Response.json({ models: [
      { name: 'fixture:latest', digest: matches ? installedDigest.toUpperCase() : 'b'.repeat(64),
        size: 4_000_000_000, size_vram: 0, context_length: 32_768 },
    ] })
    if (url.endsWith('/api/show')) return Response.json({
      model_info: { 'general.architecture': 'qwen35', 'qwen35.context_length': 262_144 },
    })
    throw new Error('Unexpected fixture URL')
  }))
  try {
    const [model] = await listInstalledOllamaModels()
    expect(model?.installedDigest).toBe(installedDigest)
    expect(model?.contextWindow).toBe(matches ? 32_768 : 4096)
    expect(model?.residentBytes).toBe(matches ? 4_000_000_000 : undefined)
    expect(model?.residentContextWindow).toBe(matches ? 32_768 : undefined)
    expect(model?.confirmedNotResident).toBe(matches ? undefined : true)
    expect(await inspectSelectedOllamaModel('fixture:latest', 17_000_000_000, installedDigest)).toEqual(model)
  } finally {
    vi.unstubAllGlobals()
  }
})

describe('selected Ollama model sizing', () => {
  it.each([
    { tagSize: 17_000_000_000, cachedSize: 0, expectedSize: 17_000_000_000, expectedWindow: 4096, reads: 1 },
    { tagSize: undefined, cachedSize: 0, expectedSize: 0, expectedWindow: 4096, reads: 1 },
    { tagSize: 1_000_000_000, cachedSize: 0, expectedSize: 1_000_000_000, expectedWindow: 114_688, reads: 1 },
    { tagSize: undefined, cachedSize: 17_000_000_000, expectedSize: 17_000_000_000, expectedWindow: 4096, reads: 0 },
  ])('requires cold-load weights before admitting a larger window (cached: $cachedSize, reported: $tagSize)', async ({ tagSize, cachedSize, expectedSize, expectedWindow, reads }) => {
    const request = vi.fn(async (url: string) => {
      if (url.endsWith('/api/tags')) return Response.json({ models: [
        { name: 'fixture:small', size: 1_000_000 },
        { model: 'Fixture:latest', size: tagSize },
      ] })
      if (url.endsWith('/api/ps')) return Response.json({ models: [] })
      if (url.endsWith('/api/show')) return Response.json({
        model_info: { 'general.architecture': 'qwen35', 'qwen35.context_length': 262_144,
          'qwen35.block_count': 24, 'qwen35.attention.head_count': 8, 'qwen35.attention.head_count_kv': 2,
          'qwen35.embedding_length': 1024, 'qwen35.full_attention_interval': 4 },
      })
      throw new Error('Unexpected fixture URL')
    })
    vi.stubGlobal('fetch', request)
    try {
      const observed = await inspectSelectedOllamaModel('fixture', cachedSize)
      expect(observed).toMatchObject({
        nativeContextWindow: 262_144, confirmedNotResident: true, sizeBytes: expectedSize,
        estimatedRamBytes: expectedSize + 1_000_000_000, contextWindow: expectedWindow,
      })
      expect(request.mock.calls.filter(([url]) => url.endsWith('/api/tags'))).toHaveLength(reads)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('Ollama download evidence', () => {
  it('rejects a download that closes after progress without a success event', async () => {
    const progress = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      '{"status":"pulling fixture","completed":10,"total":10}\n{"status":"writing manifest"}\n',
    )))
    try {
      await expect(pullOllamaModel('fixture:latest', progress)).rejects.toMatchObject({ code: 'ollama-pull-failed' })
      expect(progress).toHaveBeenCalledExactlyOnceWith({ receivedBytes: 10, totalBytes: 10 })
    } finally { vi.unstubAllGlobals() }
  })
})

it('recognizes an explicit Ollama success split across reads without a final line break', async () => {
  const progress = vi.fn()
  const encoder = new TextEncoder()
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(encoder.encode('{"status":"pulling fixture","completed":5,"total":10}\n{"status":"suc'))
      stream.enqueue(encoder.encode('cess"}'))
      stream.close()
    },
  }))))
  try {
    await expect(pullOllamaModel('fixture:latest', progress)).resolves.toBeUndefined()
    expect(progress).toHaveBeenCalledExactlyOnceWith({ receivedBytes: 5, totalBytes: 10 })
  } finally { vi.unstubAllGlobals() }
})

it('stops reading on an explicit Ollama pull error instead of trusting earlier progress', async () => {
  const cancel = vi.fn()
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
    start(stream) { stream.enqueue(new TextEncoder().encode('{"error":"fixture manifest unavailable"}\n')) },
    cancel,
  }))))
  try {
    await expect(pullOllamaModel('fixture:latest', vi.fn())).rejects.toMatchObject({
      code: 'ollama-pull-failed', message: 'fixture manifest unavailable',
    })
    expect(cancel).toHaveBeenCalledOnce()
  } finally { vi.unstubAllGlobals() }
})
