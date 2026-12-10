import { describe, expect, it } from 'vitest'
import { isOllamaConnectionRefused, productionOllamaEnvironment } from '../src/local-model/ollama-production.js'

const GiB = 1024 ** 3

describe('production Ollama acceleration environment', () => {
  it('leaves native acceleration and scheduling unspecified on every hardware class', () => {
    for (const [total, free] of [[16, 5], [48, 20], [256, 128], [48, 3], [NaN, NaN]] as const) {
      const env = productionOllamaEnvironment({}, total * GiB, free * GiB)
      expect(env).toMatchObject({ OLLAMA_HOST: '127.0.0.1:11434', OLLAMA_MAX_QUEUE: '32' })
      for (const key of ['OLLAMA_FLASH_ATTENTION', 'OLLAMA_KV_CACHE_TYPE', 'OLLAMA_NUM_PARALLEL',
        'OLLAMA_MAX_LOADED_MODELS', 'OLLAMA_GPU_OVERHEAD', 'OLLAMA_VULKAN']) {
        expect(env[key]).toBeUndefined()
      }
    }
  })

  it('retains a bounded idle lifetime based on available memory', () => {
    expect(productionOllamaEnvironment({}, 16 * GiB, 5 * GiB)['OLLAMA_KEEP_ALIVE']).toBe('10m')
    expect(productionOllamaEnvironment({}, 48 * GiB, 20 * GiB)['OLLAMA_KEEP_ALIVE']).toBe('30m')
    expect(productionOllamaEnvironment({}, 48 * GiB, 3 * GiB)['OLLAMA_KEEP_ALIVE']).toBe('10m')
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
