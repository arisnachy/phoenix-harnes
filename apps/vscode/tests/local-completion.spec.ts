import { describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const { localCompletion } = createRequire(import.meta.url)('../local-completion.cjs') as {
  localCompletion: (fetcher: typeof fetch, readContext: (prefix: number, suffix: number) => { prefix: string; suffix: string }, signal: AbortSignal) => Promise<string | undefined>
}

describe('local inline suggestion client', () => {
  const meta = { selectedModelId: 'local-test', contextWindow: 4096, maxTokens: 256 }
  const response = (data: unknown) => new Response(JSON.stringify(data))
  const read = () => ({ prefix: 'function f() {', suffix: '}' })
  it('uses bounded context, loopback only, pinned model and no redirects', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response(meta))
      .mockResolvedValueOnce(response({ choices: [{ message: { content: 'return 42;' } }] }))
    const readContext = vi.fn(read)
    expect(await localCompletion(fetcher, readContext, new AbortController().signal)).toBe('return 42;')
    expect(readContext).toHaveBeenCalledWith(576, 288)
    expect(fetcher.mock.calls.map(call => call[0])).toEqual([
      'http://127.0.0.1:17842/v1/phoenix-local/metadata', 'http://127.0.0.1:17842/v1/chat/completions',
    ])
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ redirect: 'error', headers: { 'x-phoenix-local-model-id': 'local-test' } })
  })
  it('refuses insufficient capacity before reading code', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({ ...meta, contextWindow: 256 }))
    const readContext = vi.fn(read)
    await expect(localCompletion(fetcher, readContext, new AbortController().signal)).rejects.toThrow('context too small')
    expect(readContext).not.toHaveBeenCalled()
  })
  it('does not return fenced prose or an existing suffix', async () => {
    for (const content of ['\x60\x60\x60js\ncode\n\x60\x60\x60', '}']) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response(meta))
        .mockResolvedValueOnce(response({ choices: [{ message: { content } }] }))
      expect(await localCompletion(fetcher, read, new AbortController().signal)).toBeUndefined()
    }
  })
})
