import { afterEach, describe, expect, it, vi } from 'vitest'
import { getLocalModel } from '../src/local-model/catalog.ts'
import { analyzeLocalDocument, parseLocalDocument } from '../src/local-model/virtual-document.ts'

const selected = getLocalModel('qwen3.5-2b-ollama-q4-k-m')!
if (selected.backend !== 'ollama') throw new Error('Expected the linked Ollama fixture')
const model = { ...selected, contextWindow: 4096, capabilities: ['thinking' as const] }
const base = 'http://127.0.0.1:11434/v1'
const document = { document: 'Original text.', question: 'Quote the source.' }
const active = () => model
const signal = new AbortController().signal

afterEach(() => { vi.unstubAllGlobals() })

describe('local virtual document requests', () => {
  it.each([null, { ...document, document: '' }, { ...document, document: '\ud800' },
    { ...document, question: ' ' }, { ...document, question: '\udc00' }])('rejects invalid source input: %j', (payload) => {
    expect(() => parseLocalDocument(Buffer.from(JSON.stringify(payload)))).toThrow(expect.objectContaining({ code: 'invalid_virtual_document' }))
  })

  it('rejects a non-loopback backend without sending the original text', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    await expect(analyzeLocalDocument(document, model, 'http://192.0.2.1/v1', active, signal)).rejects.toMatchObject({
      code: 'invalid_virtual_backend',
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('refuses oversized instructions instead of trimming them', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    await expect(analyzeLocalDocument({ ...document, question: 'x'.repeat(4_096) }, model, base, active, signal)).rejects.toMatchObject({
      code: 'virtual_budget_exceeded',
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('discards output if physical admission changes in flight', async () => {
    let contextWindow = model.contextWindow
    vi.stubGlobal('fetch', vi.fn(async (_url: URL, options: RequestInit) => {
      if (typeof options.body !== 'string') throw new Error('Expected JSON request')
      expect(JSON.parse(options.body)).toMatchObject({ think: false })
      contextWindow = 2048
      return Response.json(null)
    }))
    await expect(analyzeLocalDocument(document, model, base, () => ({ ...model, contextWindow }), signal)).rejects.toMatchObject({
      code: 'virtual_admission_changed',
    })
  })

  it('does not publish coverage after an upstream rejection', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('backend details', { status: 503 })))
    await expect(analyzeLocalDocument(document, model, base, active, signal)).rejects.toMatchObject({ code: 'virtual_inference_failed' })
  })

  it.each([null, { done: true, done_reason: 'stop', message: { content: 'incomplete' } },
    { done: true, done_reason: 'stop', prompt_eval_count: 4095, eval_count: 1, message: { content: 'clipped' } }])(
    'requires native usage evidence before reporting complete coverage: %j', async (payload) => {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json(payload)))
      await expect(analyzeLocalDocument(document, model, base, active, signal)).rejects.toMatchObject({ code: 'virtual_inference_incomplete' })
    },
  )

  it('reduces accumulated evidence before final synthesis', async () => {
    const fetcher = vi.fn(async (_url: URL, options: RequestInit) => {
      if (typeof options.body !== 'string') throw new Error('Expected JSON request')
      const { messages } = JSON.parse(options.body) as { messages: Array<{ content: string }> }
      const content = messages[0]?.content.includes('Extract only evidence') ? 'Evidence '.repeat(100) : 'Concise evidence.'
      expect(Buffer.byteLength(JSON.stringify(messages))).toBeLessThan(4096)
      return Response.json({ done: true, done_reason: 'stop', prompt_eval_count: 120, eval_count: 100, message: { content } })
    })
    vi.stubGlobal('fetch', fetcher)
    const source = 'abcd'.repeat(3_000)
    const result = await analyzeLocalDocument({ ...document, document: source }, model, base, active, signal)
    expect(result.coveredCodeUnits).toBe(source.length)
    expect(result.usage.calls).toBeGreaterThan(result.pages.length + 1)
    expect(result.usage.calls).toBe(fetcher.mock.calls.length)
  })
})
