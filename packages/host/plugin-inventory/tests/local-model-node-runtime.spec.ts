import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { readOllamaThinkingCapabilities, resolvePhoenixHome } from '../src/local-model/node-runtime.js'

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
