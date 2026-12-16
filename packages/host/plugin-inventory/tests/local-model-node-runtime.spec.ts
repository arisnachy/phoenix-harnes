import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
import { createNodeLocalModelRuntimeManager, listInstalledOllamaModels, readOllamaThinkingCapabilities, resolvePhoenixHome } from '../src/local-model/node-runtime.js'

import { mappedOllamaRunnerOptions, observeOllamaRunnerPlacement } from '../src/local-model/resource-plan.js'

vi.mock('node:os', async importOriginal => ({
  ...await importOriginal<typeof import('node:os')>(),
  freemem: () => 14 * 1024 ** 3,
  totalmem: () => 32 * 1024 ** 3,
}))

describe('resolvePhoenixHome', () => {
  it('uses PHOENIX_HOME when Phoenix storage is explicitly configured', () => {
    expect(resolvePhoenixHome({ PHOENIX_HOME: '/srv/phoenix' }, '/home/phoenix')).toBe(path.resolve('/srv/phoenix'))
  })

  it('defaults Phoenix-owned data to the .phoenix directory', () => {
    expect(resolvePhoenixHome({}, '/home/phoenix')).toBe(path.join('/home/phoenix', '.phoenix'))
  })

  it('does not inherit the legacy DSH_HOME namespace', () => {
    expect(resolvePhoenixHome({ DSH_HOME: '/srv/deepseek' }, '/home/phoenix')).toBe(path.join('/home/phoenix', '.phoenix'))
  })
})

describe('Ollama thinking controls', () => {
  it.each([
    [{ thinking: { values: ['low', 'medium', 'high'], default: 'medium' } },
      { values: ['low', 'medium', 'high'], default: 'medium' }],
    [{ thinking: { values: [false], default: false } }, undefined],
    [{ capabilities: ['thinking', 'completion'], details: { family: 'qwen35' } },
      { values: [false, true], default: null }],
  ])('exposes the available controls from local model metadata', async (payload, expected) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(payload))
    try {
      await expect(readOllamaThinkingCapabilities('model:latest')).resolves.toEqual(expected)
    } finally {
      fetch.mockRestore()
    }
  })
})

describe('Ollama artifact metadata reuse', () => {
  it('uses actual resident context without inventing a native maximum when show omits it', async () => {
    const name = 'fixture:unknown-native-resident'
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/tags')) return Response.json({ models: [{ name, size: 2_000_000_000 }] })
      if (url.endsWith('/api/ps')) return Response.json({ models: [{ name, size: 3_000_000_000, size_vram: 0, context_length: 61440 }] })
      if (url.endsWith('/api/show')) return Response.json({ model_info: {} })
      throw new Error('Unexpected request: ' + url)
    })
    try {
      const [model] = await listInstalledOllamaModels()
      expect(model).toMatchObject({ contextWindow: 61440, residentContextWindow: 61440 })
      expect(model?.nativeContextWindow).toBeUndefined()
    } finally {
      observeOllamaRunnerPlacement(name, undefined)
      fetch.mockRestore()
    }
  })


  it('loads and verifies the complete request through the production runtime when show omits native context', async () => {
    const name = 'fixture:unknown-native-load'
    const id = 'ollama:' + name
    const root = await mkdtemp(path.join(tmpdir(), 'phoenix-unknown-native-'))
    const directory = path.join(root, 'local-models')
    await mkdir(directory)
    await writeFile(path.join(directory, 'state.json'), JSON.stringify({
      schema: 2, mode: 'on-demand', selectedModelId: id, installedModelIds: [id],
    }))
    vi.stubEnv('PHOENIX_HOME', root)
    vi.stubEnv('PHOENIX_LOCAL_HEARTH_CONFIG', 'disable-idle-calibration-for-test')
    vi.stubEnv('PHOENIX_OLLAMA_CPU_ONLY', '1')
    let residentContext = 0
    const allocations: number[] = []
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/tags')) return Response.json({ models: [{ name, size: 2_000_000_000 }] })
      if (url.endsWith('/api/ps')) return Response.json({ models: residentContext === 0 ? []
        : [{ name, size: 6_000_000_000, size_vram: 0, context_length: residentContext }] })
      if (url.endsWith('/api/show')) return Response.json({ model_info: {
        'general.architecture': 'llama', 'llama.block_count': 16,
        'llama.attention.head_count': 16, 'llama.attention.head_count_kv': 4, 'llama.embedding_length': 1024,
      } })
      if (url.endsWith('/api/chat')) {
        const request = JSON.parse(String(init?.body)) as { options: { num_ctx: number } }
        residentContext = request.options.num_ctx
        allocations.push(residentContext)
        return Response.json({ done: true })
      }
      throw new Error('Unexpected request: ' + url)
    })
    const manager = await createNodeLocalModelRuntimeManager()
    try {
      expect(await manager.negotiateOllamaContext?.(id, 61440, new AbortController().signal)).toMatchObject({
        status: 'confirmed', reason: 'resident-verified',
      })
      expect(allocations).toEqual([61440])
      expect(manager.selectedModelMetadata?.()).toMatchObject({ contextWindow: 61440, residentContextWindow: 61440 })
      expect(manager.selectedModelMetadata?.()?.nativeContextWindow).toBeUndefined()
    } finally {
      await manager.dispose()
      fetch.mockRestore()
      observeOllamaRunnerPlacement(name, undefined)
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  }, 20000)

  it('reuses verified digest metadata while refreshing residency and invalidates on replacement', async () => {
    const name = 'fixture:lightning-artifact-cache'
    let digest: string | undefined = 'a'.repeat(64)
    let residentContext = 4096
    let residentVram = 0
    let showReads = 0
    let residencyReads = 0
    let nativeContext = 65536
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('/api/tags')) return Response.json({ models: [{ name, size: 1_000_000_000, digest }] })
      if (url.endsWith('/api/ps')) {
        residencyReads++
        return Response.json({ models: [{ name, size: 2_000_000_000, size_vram: residentVram, context_length: residentContext }] })
      }
      if (url.endsWith('/api/show')) {
        showReads++
        return Response.json({ model_info: { 'general.architecture': 'llama', 'llama.context_length': nativeContext },
          capabilities: ['completion', 'tools'] })
      }
      throw new Error('Unexpected Ollama endpoint: ' + url)
    })
    try {
      vi.stubEnv('PHOENIX_LOCAL_ADAPTIVE_BATCH', '1')
      expect((await listInstalledOllamaModels())[0]).toMatchObject({ nativeContextWindow: 65536, residentContextWindow: 4096 })
      expect([32, 64, 128, 256, 512, 1024]).toContain(mappedOllamaRunnerOptions(name).num_batch)
      expect(mappedOllamaRunnerOptions(name).num_thread).toBeGreaterThan(0)
      residentVram = 1_000_000_000
      residentContext = 8192
      expect((await listInstalledOllamaModels())[0]).toMatchObject({ nativeContextWindow: 65536, residentContextWindow: 8192 })
      expect(mappedOllamaRunnerOptions(name)).toEqual({})
      expect(showReads).toBe(1)
      expect(residencyReads).toBe(2)
      digest = 'b'.repeat(64)
      nativeContext = 131072
      expect((await listInstalledOllamaModels())[0]).toMatchObject({ nativeContextWindow: 131072 })
      digest = undefined
      await listInstalledOllamaModels()
      await listInstalledOllamaModels()
      expect(showReads).toBe(4)
      expect(residencyReads).toBe(5)
    } finally {
      observeOllamaRunnerPlacement(name, undefined)
      vi.unstubAllEnvs()
      fetch.mockRestore()
    }
  }, 15_000)
})
