import { describe, expect, it, vi } from 'vitest'
import { catalogArchitecture, parseOllamaLibrary, parseHubLibrary, searchLocalLibrary } from '../src/local-model/library.ts'
import type { LocalLibraryRequest } from '../src/types.ts'

const strata = vi.hoisted(() => vi.fn(async (_query: string) => ({ entries: [], fetchedAt: '2026-01-02T00:00:00Z' })))
vi.mock('../src/local-model/strata-library.ts', () => ({ searchStrataLibrary: strata }))

describe('local model library', () => {
  it('resolves an exact Ollama tag through its family and searches beyond the display limit', async () => {
    const html = [
      ...Array.from({ length: 90 }, (_, index) => `<a href="/library/qwen3:variant-${index}">variant</a>`),
      '<a href="/library/qwen3%3A4b-instruct">target</a>',
      '<a href="/library/qwen3:4b-instruct-q4_K_M">different variant</a>',
      '<a href="/library/qwen3:cloud">cloud</a>',
    ].join('')
    const fetcher = vi.fn(async () => new Response(html))
    const result = await searchLocalLibrary({ source: 'ollama', query: ' qwen3:4b-instruct ' }, fetcher)
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(new URL('https://ollama.com/library/qwen3/tags'), {
      redirect: 'error', signal: expect.any(AbortSignal), headers: { accept: 'text/html' },
    })
    expect(result.entries.map(row => row.installId)).toEqual(['ollama:qwen3:4b-instruct'])
    expect((await searchLocalLibrary({ source: 'ollama', query: 'qwen3:absent' }, fetcher)).entries).toEqual([])
    expect((await searchLocalLibrary({ source: 'ollama', query: 'qwen3:cloud' }, fetcher)).entries).toEqual([])
  })

  it('discovers explicit local tags, excluding cloud and MLX', () => {
    const html = '<a href="/library/qwen:2b">a</a><a href="/library/qwen:cloud">b</a><a href="/library/qwen:2b-mlx">c</a><a href="https://bad.example/library/qwen:4b">d</a>'
    expect(parseOllamaLibrary(html, 'qwen').map(row => row.installId)).toEqual(['ollama:qwen:2b'])
  })
  it('does not expose private, gated or non-GGUF repositories', () => {
    const row = { id:'owner/model-GGUF', private:false, gated:false, tags:['gguf'] }
    expect(parseHubLibrary([row,{ ...row,private:true },{ ...row,gated:'manual' },{ ...row,tags:[] }])).toEqual([{ name:row.id,url:'https://huggingface.co/'+row.id,installId:'ollama:hf.co/'+row.id }])
  })
  it('discards malformed catalog records and keeps only valid optional metadata', () => {
    const modelId = 'owner/model-GGUF'
    const publicModel = { modelId, private: false, tags: ['gguf'] }
    expect(parseHubLibrary([
      null, ['gguf'], 'not a record', { ...publicModel, private: 'false' },
      { ...publicModel, gated: null }, { ...publicModel, tags: 'gguf' },
      { ...publicModel, downloads: -10, lastModified: 'not a date' },
      { ...publicModel, id: 'owner/another-GGUF', downloads: 4, lastModified: '2026-01-02T00:00:00Z' },
    ])).toEqual([
      { name: modelId, installId: `ollama:hf.co/${modelId}`, url: `https://huggingface.co/${modelId}` },
      { name: 'owner/another-GGUF', installId: 'ollama:hf.co/owner/another-GGUF',
        url: 'https://huggingface.co/owner/another-GGUF', downloads: 4, updatedAt: '2026-01-02T00:00:00Z' },
    ])
  })
  it('uses a fixed origin and does not send credentials', async () => {
    const fetcher = vi.fn(async (_url: URL | RequestInfo, _init?: RequestInit) => new Response('[]'))
    await searchLocalLibrary({ source:'huggingface',query:'qwen' },fetcher as typeof fetch)
    const firstCallUrl = fetcher.mock.calls[0]?.[0]
    expect(typeof firstCallUrl === 'string' ? firstCallUrl : String(firstCallUrl)).toContain('https://huggingface.co/api/models?')
    await expect(searchLocalLibrary({ source:'ollama',query:'',family:'../evil' },fetcher as typeof fetch)).rejects.toThrow()
  })

  it('bounds deduplicated Ollama families and keeps only the requested local variant', () => {
    const families = [
      '<a href="/library/model0">first</a>',
      '<a href="https://ollama.com/library/model0">duplicate</a>',
      '<a href="/library/model0/tags">not a family</a>',
      '<a href="/library/model0:2b">not a family</a>',
      ...Array.from({ length: 100 }, (_, index) => `<a href="/models/model${index}">entry</a>`),
    ].join('')
    const entries = parseOllamaLibrary(families)
    expect(entries).toHaveLength(80)
    expect(entries[0]).toMatchObject({ name: 'model0', family: 'model0' })
    expect(entries.at(-1)?.name).toBe('model79')
    expect(parseOllamaLibrary([
      '<a href="/library/other:2b">wrong family</a>',
      '<a href="/library/model0:!!!">invalid tag</a>',
      '<a href="/library/model0%3A2b">valid escaped colon</a>',
    ].join(''), 'model0').map(entry => entry.installId)).toEqual(['ollama:model0:2b'])
  })

  it('drops malformed identifiers and bounds upstream Hub results', () => {
    expect(parseHubLibrary({ entries: [] })).toEqual([])
    const row = { private: false, gated: false, tags: ['gguf'] }
    expect(parseHubLibrary([
      { ...row, id: 3 }, { ...row, id: 'bad id' },
      { ...row, id: `${'a'.repeat(80)}/${'b'.repeat(100)}` },
      { ...row, id: 'owner/public', downloads: 1.5 },
    ])).toEqual([{ name: 'owner/public', url: 'https://huggingface.co/owner/public', installId: 'ollama:hf.co/owner/public' }])
    expect(parseHubLibrary(Array.from({ length: 50 }, (_, index) => ({ ...row, id: `owner/local-${index}` })))).toHaveLength(40)
  })

  it('routes each public catalog request to its fixed endpoint without auth or redirects', async () => {
    const fetcher = vi.fn(async () => new Response('<a href="/library/example%3A2b">local</a>'))
    await searchLocalLibrary({ source: 'ollama', query: ' one & two ' }, fetcher)
    expect(fetcher).toHaveBeenNthCalledWith(1, new URL('https://ollama.com/search?q=one+%26+two'), {
      redirect: 'error', signal: expect.any(AbortSignal), headers: { accept: 'text/html' },
    })
    const variants = await searchLocalLibrary({ source: 'ollama', query: '', family: 'example' }, fetcher)
    expect(fetcher).toHaveBeenNthCalledWith(2, new URL('https://ollama.com/library/example/tags'), expect.anything())
    expect(variants.entries.map(row => row.installId)).toEqual(['ollama:example:2b'])
    const hubFetch = vi.fn(async () => new Response('[]'))
    await searchLocalLibrary({ source: 'huggingface', query: ' café ', sort: 'recent' }, hubFetch)
    const expectedHub = new URL('https://huggingface.co/api/models?search=caf%C3%A9&filter=gguf'
      + '&pipeline_tag=text-generation&limit=30&full=true&sort=lastModified&direction=-1')
    expect(hubFetch).toHaveBeenCalledExactlyOnceWith(expectedHub, {
      redirect: 'error', signal: expect.any(AbortSignal), headers: { accept: 'application/json' },
    })
  })

  it('validates catalog selection before doing IO and uses only the Strata adapter for Strata', async () => {
    const fetcher = vi.fn()
    await expect(searchLocalLibrary({ source: 'ollama', query: 'x'.repeat(101) }, fetcher)).rejects.toThrow('Invalid model query')
    const badSource = { source: 'legacy', query: '' } as unknown as LocalLibraryRequest
    await expect(searchLocalLibrary(badSource, fetcher)).rejects.toThrow('Invalid model source')
    await expect(searchLocalLibrary({ source: 'strata', query: '', family: 'example' }, fetcher)).rejects.toThrow('Invalid Strata family')
    await expect(searchLocalLibrary({ source: 'huggingface', query: '', family: 'example' }, fetcher)).rejects.toThrow('Invalid Ollama family')
    const response = await searchLocalLibrary({ source: 'strata', query: 'example' }, fetcher)
    expect(response.entries).toEqual([])
    expect(strata).toHaveBeenCalledExactlyOnceWith('example')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('does not treat unavailable or missing responses as valid catalogs', async () => {
    const request = { source: 'huggingface', query: 'local' } as const
    await expect(searchLocalLibrary(request, async () => new Response(null, { status: 503 }))).rejects.toThrow('HTTP 503')
    await expect(searchLocalLibrary(request, async () => new Response(null, { status: 204 }))).rejects.toThrow('HTTP 204')
  })

  it('enforces the response byte budget and releases its reader even if cancellation fails', async () => {
    const cancel = vi.fn(() => { throw new Error('Transport already closed') })
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(4_000_001)) },
      cancel,
    })
    await expect(searchLocalLibrary({ source: 'ollama', query: 'local' }, async () => new Response(stream)))
      .rejects.toThrow('Model directory response too large')
    expect(cancel).toHaveBeenCalledOnce()
    expect(stream.locked).toBe(false)
  })
})

it('classifies only explicit architecture evidence and leaves ambiguous names unknown', () => {
  expect(catalogArchitecture('owner/Qwen3-30B-A3B-GGUF')).toBe('moe')
  expect(catalogArchitecture('mixtral:8x7b')).toBe('moe')
  expect(catalogArchitecture('gpt-oss:20b')).toBe('moe')
  expect(catalogArchitecture('owner/model', ['moe'])).toBe('moe')
  expect(catalogArchitecture('owner/model', ['architecture:qwen_moe'])).toBe('moe')
  expect(catalogArchitecture('owner/model', ['dense'])).toBe('dense')
  expect(catalogArchitecture('owner/model', ['dense', 'moe'])).toBeUndefined()
  expect(catalogArchitecture('qwen:8b')).toBeUndefined()
  expect(parseOllamaLibrary('<a href="/library/mixtral:8x7b">x</a>', 'mixtral')[0]?.architecture).toBe('moe')
  expect(parseHubLibrary([{ id: 'owner/model', private: false, tags: ['gguf', 'moe'] }])[0]?.architecture).toBe('moe')
})
