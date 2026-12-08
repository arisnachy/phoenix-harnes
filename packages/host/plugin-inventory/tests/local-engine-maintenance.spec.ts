import { describe, expect, it, vi } from 'vitest'
import { discoverEngineUpdate, isNewEngineVersion } from '../src/local-model/engine-maintenance.ts'

describe('local engine release maintenance', () => {
  it('compares numeric stable releases without downgrades or preview promotion', () => {
    expect(isNewEngineVersion('0.9.9', 'v0.10.0', 'ollama')).toBe(true)
    expect(isNewEngineVersion('0.40.21', 'v0.40.21', 'ollama')).toBe(false)
    expect(isNewEngineVersion('0.40.21', 'v0.40.20', 'ollama')).toBe(false)
    expect(isNewEngineVersion('0.40.21', 'v0.41.0-rc0', 'ollama')).toBe(false)
    expect(isNewEngineVersion('b10964', 'b12973', 'llama')).toBe(true)
    expect(isNewEngineVersion('b12973', 'b10964', 'llama')).toBe(false)
    expect(isNewEngineVersion('unknown', 'b12973', 'llama')).toBe(false)
  })
  it('uses fixed upstreams and refuses draft or prerelease metadata', async () => {
    const fetcher = vi.fn(async () => Response.json({ tag_name: 'v0.40.21', draft: false, prerelease: false }))
    await expect(discoverEngineUpdate('ollama', '0.40.20', fetcher)).resolves.toBe('v0.40.21')
    expect(fetcher).toHaveBeenCalledWith('https://api.github.com/repos/ollama/ollama/releases/latest',
      { redirect: 'error', signal: expect.any(AbortSignal), headers: { accept: 'application/json' } })
    await expect(discoverEngineUpdate('llama', 'b10964', async () => Response.json({
      tag_name: 'b12973', draft: false, prerelease: true,
    }))).resolves.toBeUndefined()
    await expect(discoverEngineUpdate('llama', 'b10964', async () => Response.json({
      tag_name: 'b12973', draft: true, prerelease: false,
    }))).resolves.toBeUndefined()
  })
  it('does not treat failed or malformed release responses as updates', async () => {
    await expect(discoverEngineUpdate('ollama', '0.40.20', async () => new Response(null, { status: 503 }))).rejects.toThrow()
    await expect(discoverEngineUpdate('ollama', '0.40.20', async () => Response.json([]))).rejects.toThrow()
    await expect(discoverEngineUpdate('ollama', '0.40.20', async () => Response.json({
      tag_name: 'https://evil.example', draft: false, prerelease: false,
    }))).resolves.toBeUndefined()
  })
})
