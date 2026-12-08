import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { stableLlamaAssets, stableLlamaBuild } from '../src/local-model/llama-stable-release.ts'

const marker = 'b12977\n'
const stable = { tag_name: 'v1.1.1', draft: false, prerelease: false, assets: [{
  name: 'nightly-tag.txt', size: marker.length, digest: 'sha256:' + createHash('sha256').update(marker).digest('hex'),
  browser_download_url: 'https://github.com/ggml-org/llama.cpp/releases/download/v1.1.1/nightly-tag.txt',
}] }
describe('stable llama.cpp build mapping', () => {
  it('accepts the stable marker only after verifying its exact digest and byte count', async () => {
    expect(await stableLlamaBuild(stable, async () => new Response(marker))).toBe('b12977')
    expect(await stableLlamaBuild(stable, async () => new Response('b12978\n'))).toBeUndefined()
    expect(await stableLlamaBuild(stable, async () => new Response(marker + 'x'))).toBeUndefined()
    expect(await stableLlamaBuild({ ...stable, prerelease: true }, async () => new Response(marker))).toBeUndefined()
  })
  it('rejects an unexpected redirect and follows only official asset delivery', async () => {
    const malicious = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } }))
    expect(await stableLlamaBuild(stable, malicious)).toBeUndefined()
    expect(malicious).toHaveBeenCalledTimes(1)
    const redirect = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/signed' } }))
      .mockResolvedValueOnce(new Response(marker))
    expect(await stableLlamaBuild(stable, redirect)).toBe('b12977')
  })
  it('requires every exact backend archive and never trusts arbitrary asset URLs', () => {
    const artifact = (name: string) => ({ name, size: 1024, digest: 'sha256:' + 'a'.repeat(64),
      browser_download_url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/' + name })
    const cpu = artifact('llama-b12977-bin-win-cpu-x64.zip')
    const cuda = artifact('llama-b12977-bin-win-cuda-12.4-x64.zip')
    const cudart = artifact('cudart-llama-bin-win-cuda-12.4-x64.zip')
    const build = { tag_name: 'b12977', draft: false, prerelease: true, assets: [cpu, cuda, cudart] }
    expect(stableLlamaAssets('b12977', build, 'cpu')?.[0]?.sha256).toBe('a'.repeat(64))
    expect(stableLlamaAssets('b12977', build, 'cuda')).toHaveLength(2)
    expect(stableLlamaAssets('b12977', { ...build, assets: [cuda] }, 'cuda')).toBeUndefined()
    expect(stableLlamaAssets('b12978', build, 'cpu')).toBeUndefined()
    expect(stableLlamaAssets('b12977', { ...build, assets: [{ ...cpu, browser_download_url: 'https://evil.example/cpu.zip' }] }, 'cpu')).toBeUndefined()
  })
})
