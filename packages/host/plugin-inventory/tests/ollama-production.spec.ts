import { describe, expect, it } from 'vitest'
import { isOllamaConnectionRefused, productionOllamaEnvironment } from '../src/local-model/ollama-production.js'

const GiB = 1024 ** 3

describe('production Ollama acceleration environment', () => {
  it('preserves system RAM and serializes interactive inference on a constrained host', () => {
    const env = productionOllamaEnvironment({}, 16 * GiB, 5 * GiB)
    expect(env).toMatchObject({
      OLLAMA_HOST: '127.0.0.1:11434', OLLAMA_FLASH_ATTENTION: '1',
      OLLAMA_NUM_PARALLEL: '1', OLLAMA_MAX_LOADED_MODELS: '1',
      OLLAMA_KEEP_ALIVE: '10m', OLLAMA_MAX_QUEUE: '32', OLLAMA_GPU_OVERHEAD: String(GiB),
    })
    expect(env['OLLAMA_KV_CACHE_TYPE']).toBe('q8_0')
    expect(env['OLLAMA_VULKAN']).toBeUndefined()
  })

  it('permits more resident models only with substantial RAM headroom', () => {
    expect(productionOllamaEnvironment({}, 48 * GiB, 20 * GiB)).toMatchObject({
      OLLAMA_MAX_LOADED_MODELS: '2', OLLAMA_KEEP_ALIVE: '30m',
    })
    expect(productionOllamaEnvironment({}, 48 * GiB, 3 * GiB)['OLLAMA_MAX_LOADED_MODELS']).toBe('1')
  })

  it('chooses native precision with sufficient RAM and does not auto-quantize without Flash Attention', () => {
    expect(productionOllamaEnvironment({}, 48 * GiB, 20 * GiB)['OLLAMA_KV_CACHE_TYPE']).toBeUndefined()
    expect(productionOllamaEnvironment({}, 48 * GiB, 3 * GiB)['OLLAMA_KV_CACHE_TYPE']).toBe('q8_0')
    expect(productionOllamaEnvironment({ OLLAMA_FLASH_ATTENTION: '0' }, 16 * GiB, 5 * GiB)['OLLAMA_KV_CACHE_TYPE']).toBeUndefined()
    expect(productionOllamaEnvironment({}, 16 * GiB, 20 * GiB)['OLLAMA_KV_CACHE_TYPE']).toBeUndefined()
  })

  it('supports all native KV profiles without overriding explicit settings or mutating the parent', () => {
    for (const profile of ['f16', 'q8_0', 'q4_0']) {
      const source = { PHOENIX_OLLAMA_KV_PROFILE: profile, CUDA_VISIBLE_DEVICES: 'GPU-test' }
      expect(productionOllamaEnvironment(source, 48 * GiB, 20 * GiB)).toMatchObject({
        OLLAMA_KV_CACHE_TYPE: profile, CUDA_VISIBLE_DEVICES: 'GPU-test',
      })
      expect(source).not.toHaveProperty('OLLAMA_KV_CACHE_TYPE')
    }
    expect(productionOllamaEnvironment({
      PHOENIX_OLLAMA_KV_PROFILE: 'q4_0', OLLAMA_KV_CACHE_TYPE: 'f16',
      OLLAMA_FLASH_ATTENTION: '0', OLLAMA_NUM_PARALLEL: '2',
      OLLAMA_VULKAN: '1', HIP_VISIBLE_DEVICES: '0',
    }, 48 * GiB, 20 * GiB)).toMatchObject({
      OLLAMA_KV_CACHE_TYPE: 'f16', OLLAMA_FLASH_ATTENTION: '0',
      OLLAMA_NUM_PARALLEL: '2', OLLAMA_VULKAN: '1', HIP_VISIBLE_DEVICES: '0',
    })
    expect(productionOllamaEnvironment({ PHOENIX_OLLAMA_KV_PROFILE: 'invalid' }, NaN, NaN)['OLLAMA_KV_CACHE_TYPE']).toBeUndefined()
  })

  it('starts only for an explicitly refused socket, never an ambiguous timeout', () => {
    expect(isOllamaConnectionRefused(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }))).toBe(true)
    expect(isOllamaConnectionRefused(new TypeError('fetch failed', { cause: { code: 'ETIMEDOUT' } }))).toBe(false)
    expect(isOllamaConnectionRefused(new Error('ECONNREFUSED'))).toBe(false)
    expect(isOllamaConnectionRefused(null)).toBe(false)
  })
})
