import { describe, expect, it, vi } from 'vitest'
import { probeLlamaCandidate } from '../src/local-model/llama-candidate-validation.ts'

describe('staged llama.cpp functional validation', () => {
  it('verifies exact context, selected model and synthetic visible chat response', async () => {
    const model = 'model.gguf'
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/props')) return Response.json({ model_path: model, total_slots: 1, default_generation_settings: { n_ctx: 32768 } })
      const token = /PHX-[A-F0-9]{8}/u.exec(String(init?.body))?.[0]
      return Response.json({ choices: [{ message: { content: token } }], usage: { prompt_tokens: 25 } })
    })
    expect(await probeLlamaCandidate('http://127.0.0.1:18000', model, 32768, fetcher)).toBe(true)
    expect(fetcher.mock.calls).toHaveLength(2)
    expect(await probeLlamaCandidate('http://127.0.0.1:18000', model, 65536, fetcher)).toBe(false)
    expect(await probeLlamaCandidate('http://127.0.0.1:18000', 'other.gguf', 32768, fetcher)).toBe(false)
    expect(await probeLlamaCandidate('http://example.com:18000', model, 32768, fetcher)).toBe(false)
  })
  it('rejects a healthy process that returns an incorrect response', async () => {
    const fetcher = vi.fn(async (url: string | URL | Request) => String(url).endsWith('/props')
      ? Response.json({ model_path: 'model.gguf', total_slots: 1, default_generation_settings: { n_ctx: 32768 } })
      : Response.json({ choices: [{ message: { content: 'wrong' } }], usage: { prompt_tokens: 20 } }))
    expect(await probeLlamaCandidate('http://127.0.0.1:18000', 'model.gguf', 32768, fetcher)).toBe(false)
  })
})
