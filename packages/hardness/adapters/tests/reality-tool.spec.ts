import { describe, expect, it, vi } from 'vitest'
import { createRealitySnapshotTool, measureInternetDownload, measureInternetQuality } from '../src/reality-tool.ts'

describe('phoenix_reality_now tool', () => {
  it('measures a completed 2 MB download, not the negotiated link or upload', async () => {
    const request = vi.fn(async () => new Response(new Uint8Array(2_000_000)))
    const result = await measureInternetDownload(undefined, request as typeof fetch)
    expect(result).toMatchObject({ status: 'measured', bytes: 2_000_000, uploadMbps: null })
    expect(Number(result.downloadMbps)).toBeGreaterThan(0)
    expect(request).toHaveBeenCalledOnce()
  })
  it('rejects incomplete download samples', async () => {
    const request = vi.fn(async () => new Response(new Uint8Array(12)))
    expect(await measureInternetDownload(undefined, request as typeof fetch)).toMatchObject({ status: 'unavailable', downloadMbps: null })
  })

  it('measures independent HTTPS upload, download and idle latency using synthetic data', async () => {
    const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname === '/__up') {
        expect(init?.method).toBe('POST')
        expect(init?.body).toBeInstanceOf(Uint8Array)
        return new Response(null)
      }
      const bytes = Number(url.searchParams.get('bytes'))
      return new Response(new Uint8Array(bytes))
    })
    const result = await measureInternetQuality(undefined, request as typeof fetch)
    expect(result.status).toBe('measured')
    expect(Number(result.downloadMbps)).toBeGreaterThan(0)
    expect(Number(result.uploadMbps)).toBeGreaterThan(0)
    expect(result.latencySamplesMs).toHaveLength(5)
    expect(result.latencyMethod).toContain('not ICMP')
    expect(request.mock.calls.filter(([url]) => String(url).endsWith('/__up')).length).toBeGreaterThan(0)
  })

  it('does not invent download or upload results for rejected transfers', async () => {
    const request = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      return url.searchParams.get('bytes') === '0' ? new Response(null) : new Response(null, { status: 503 })
    })
    const result = await measureInternetQuality(undefined, request as typeof fetch)
    expect(result).toMatchObject({ status: 'partial', downloadMbps: null, uploadMbps: null })
    expect(result.latencySamplesMs).toHaveLength(5)
  })

  it('performs no traffic when already cancelled', async () => {
    const request = vi.fn(async () => new Response(null))
    const controller = new AbortController()
    controller.abort()
    expect(await measureInternetQuality(controller.signal, request as typeof fetch)).toMatchObject({
      status: 'cancelled', downloadMbps: null, uploadMbps: null, latencyMs: null,
    })
    expect(request).not.toHaveBeenCalled()
  })

  it('waits for a full refresh and keeps active-agent context in the returned snapshot', async () => {
    const ctx = { get() { return undefined } } as never
    const agent = { id: 'agent-1', options: {}, session: { id: 'agent-1' } }
    const expected = { schema: 1, generatedAt: 'now' }
    const refreshNow = vi.fn(async () => undefined)
    const snapshot = vi.fn(() => expected)
    const tool = createRealitySnapshotTool({ refreshNow, snapshot } as never, ctx)

    const result = await tool.execute({ mode: 'full' }, { agent } as never)

    expect(refreshNow).toHaveBeenCalledWith(ctx, true, { agent })
    expect(snapshot).toHaveBeenCalledWith(ctx, expect.any(Date), { agent })
    expect(result).toEqual(expected)
    expect(result).not.toBe(expected)
  })

  it('uses TTL-aware refresh unless full mode is explicitly requested', async () => {
    const ctx = {} as never
    const refreshNow = vi.fn(async () => undefined)
    const snapshot = vi.fn(() => ({ schema: 1 }))
    const tool = createRealitySnapshotTool({ refreshNow, snapshot } as never, ctx)

    await tool.execute({}, {} as never)

    expect(refreshNow).toHaveBeenCalledWith(ctx, false, undefined)
  })
})
