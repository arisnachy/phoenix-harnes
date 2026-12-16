import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { listInstalledOllamaModels, pullOllamaModel, readOllamaThinkingCapabilities, resolvePhoenixHome } from '../src/local-model/node-runtime.js'

import { mappedOllamaRunnerOptions, observeOllamaRunnerPlacement } from '../src/local-model/resource-plan.js'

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

it('never selects a standalone auxiliary shard as a 4096-token model', async () => {
  const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url.endsWith('/api/pull')) return Response.json({ status: 'success' })
    if (url.endsWith('/api/show')) return Response.json({ model_info: { 'split.no': 1, 'split.count': 2 } })
    return Response.json({ models: [{ name: 'aux:latest', size: 11520258240 }] })
  })
  try {
    expect(await listInstalledOllamaModels()).toEqual([])
    await expect(pullOllamaModel('aux:latest', () => {})).rejects.toThrow('archivo principal')
  } finally {
    mock.mockRestore()
  }
})
