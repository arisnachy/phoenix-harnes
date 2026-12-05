import { expect, test, vi } from 'vitest'
import { createTicketFetchScope } from '../src/ticket-fetch-scope.ts'

const read = (input: RequestInfo | URL, init?: RequestInit) =>
  Promise.resolve(new Response(JSON.stringify({
    input: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    method: init?.method,
  })))

test('shares cancellation across provider requests without altering other fetch options', async () => {
  const transport = vi.fn(read)
  const scope = createTicketFetchScope(transport)
  await expect((await scope.fetcher('https://example.invalid/a', { method: 'GET' })).json())
    .resolves.toEqual({ input: 'https://example.invalid/a', method: 'GET' })
  await scope.fetcher('https://example.invalid/b')
  const first = transport.mock.calls[0]?.[1]?.signal
  expect(first?.aborted).toBe(false)
  expect(transport.mock.calls[1]?.[1]?.signal).toBe(first)
  scope.abort()
  expect(first?.aborted).toBe(true)
})

test('combines the caller signal and ticket deadline without aborting caller ownership', async () => {
  const transport = vi.fn(read)
  const scope = createTicketFetchScope(transport)
  const caller = new AbortController()
  const other = new AbortController()
  await scope.fetcher('https://example.invalid/a', { signal: caller.signal })
  await scope.fetcher('https://example.invalid/b', { signal: other.signal })
  const first = transport.mock.calls[0]?.[1]?.signal
  const second = transport.mock.calls[1]?.[1]?.signal
  caller.abort()
  expect(first?.aborted).toBe(true)
  expect(second?.aborted).toBe(false)
  scope.abort()
  expect(second?.aborted).toBe(true)
  expect(other.signal.aborted).toBe(false)
})

test('defaults to the provided runtime fetch and retains a pre-aborted signal', async () => {
  const transport = vi.fn(read)
  vi.stubGlobal('fetch', transport)
  try {
    await createTicketFetchScope().fetcher('https://example.invalid/a', { signal: AbortSignal.abort() })
    expect(transport.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  } finally {
    vi.unstubAllGlobals()
  }
})
