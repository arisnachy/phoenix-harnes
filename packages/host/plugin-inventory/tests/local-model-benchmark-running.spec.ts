import { describe, expect, it, vi } from 'vitest'
import { benchmarkRunningLocal } from '../src/local-model/benchmark-running.js'
import type { LocalModelRuntimeSnapshot } from '../src/local-model/types.js'

const modelId = 'gemma-4-e2b-it-q4-0'
const running: LocalModelRuntimeSnapshot = {
  selectedModelId: modelId, installedModelIds: [modelId], mode: 'on-demand', phase: 'running',
}
const reply = (content: unknown, tokens?: unknown): Response => new Response(JSON.stringify({
  choices: [{ message: { content } }], usage: { completion_tokens: tokens },
}))

describe('explicit local benchmark', () => {
  it('refuses stopped, disabled or different models without fetching', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => reply('ok'))
    for (const snapshot of [{ ...running, phase: 'ready' as const }, { ...running, mode: 'off' as const }]) {
      await expect(benchmarkRunningLocal(snapshot, modelId, fetcher)).resolves.toEqual({ modelId, status: 'not-running' })
    }
    await expect(benchmarkRunningLocal(running, 'other', fetcher)).resolves.toMatchObject({ status: 'not-running' })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('uses only the fixed loopback route, bounded synthetic prompt and selected model fence', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => reply('Blue sky.', 12))
    await expect(benchmarkRunningLocal(running, modelId, fetcher)).resolves.toMatchObject({
      modelId, status: 'completed', visibleOutput: true, elapsedMs: expect.any(Number), outputTokens: 12,
    })
    const [url, init] = fetcher.mock.calls[0] ?? []
    expect(url).toBe('http://127.0.0.1:17842/v1/chat/completions')
    expect(init).toMatchObject({ redirect: 'error', method: 'POST', headers: {
      authorization: 'Bearer phoenix-local', 'x-phoenix-local-model-id': modelId, 'x-phoenix-local-running-only': '1',
    } })
    expect(JSON.parse(String(init?.body))).toMatchObject({ stream: false, max_tokens: 64, temperature: 0 })
  })
  it('reports model changes and HTTP failures, including absent bodies', async () => {
    for (const [response, status] of [
      [new Response('conflict', { status: 409 }), 'not-running'],
      [new Response(null, { status: 409 }), 'not-running'],
      [new Response('unavailable', { status: 503 }), 'failed'],
      [new Response(null, { status: 200 }), 'failed'],
      [new Response(null, { status: 503 }), 'failed'],
    ] as const) {
      await expect(benchmarkRunningLocal(running, modelId, async () => response)).resolves.toMatchObject({ status })
    }
  })
  it('rejects oversized and malformed responses and transport errors', async () => {
    for (const response of [new Response('x'.repeat(262145)), new Response('{')]) {
      await expect(benchmarkRunningLocal(running, modelId, async () => response)).resolves.toMatchObject({ status: 'failed' })
    }
    await expect(benchmarkRunningLocal(running, modelId, async () => { throw new Error('offline') }))
      .resolves.toMatchObject({ status: 'failed' })
  })
  it('does not invent output or usage when content and counters are missing or invalid', async () => {
    for (const content of ['', 42, '   ', undefined]) {
      const result = await benchmarkRunningLocal(running, modelId, async () => reply(content))
      expect(result).toMatchObject({ status: 'failed', visibleOutput: false })
      expect(result).not.toHaveProperty('outputTokens')
    }
    for (const tokens of [-1, 2.5, '12']) {
      const result = await benchmarkRunningLocal(running, modelId, async () => reply('ok', tokens))
      expect(result.status).toBe('completed')
      expect(result).not.toHaveProperty('outputTokens')
    }
    const result = await benchmarkRunningLocal(running, modelId, async () => new Response('{}'))
    expect(result).toMatchObject({ status: 'failed', visibleOutput: false })
  })
})
