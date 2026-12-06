import { describe, expect, it, vi } from 'vitest'
import { listInstalledOllamaModels, resolvePhoenixHome } from '../src/local-model/node-runtime.js'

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
