import { describe, expect, it, vi } from 'vitest'
import { discoverNvidiaServices, nvidiaServiceOrigin } from '../src/nvidia-native-bridge.ts'

describe('native NVIDIA discovery', () => {
  it('is disabled unless the owner enables it and never accepts arbitrary remote origins', () => {
    expect(nvidiaServiceOrigin('retriever', { PHOENIX_NVIDIA_RETRIEVER_ORIGIN: 'http://127.0.0.1:8000' })).toBeUndefined()
    expect(nvidiaServiceOrigin('retriever', { PHOENIX_NVIDIA_NATIVE_TOOLS: '1', PHOENIX_NVIDIA_RETRIEVER_ORIGIN: 'https://example.com' })).toBeUndefined()
    expect(nvidiaServiceOrigin('retriever', { PHOENIX_NVIDIA_NATIVE_TOOLS: '1', PHOENIX_NVIDIA_RETRIEVER_ORIGIN: 'http://127.0.0.1:8000' })).toBe('http://127.0.0.1:8000')
  })
  it('checks only configured services and distinguishes configured from reachable', async () => {
    const request = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 503 }))
    const rows = await discoverNvidiaServices({ PHOENIX_NVIDIA_NATIVE_TOOLS: '1', PHOENIX_NVIDIA_RETRIEVER_ORIGIN: 'http://127.0.0.1:8000' }, request)
    expect(request).toHaveBeenCalledOnce()
    expect(request.mock.calls[0]?.[0]).toBe('http://127.0.0.1:8000/v1/health/ready')
    expect(rows.find(row => row.kind === 'retriever')).toMatchObject({ configured: true, reachable: false })
    expect(rows.find(row => row.kind === 'cuopt')).toMatchObject({ configured: false, reachable: false })
  })
})
