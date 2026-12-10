import { describe, expect, it } from 'vitest'
import { applyLocalContextPreference, isLocalContextPreference } from '../src/local-model/context-preference.js'
import { getLocalModel } from '../src/local-model/catalog.js'
import { planLocalOllamaResources } from '../src/local-model/resource-plan.js'

const GiB = 1024 ** 3
const original = getLocalModel('qwen3.5-2b-ollama-q4-k-m')
if (original === undefined) throw new Error('Missing test model')
const model = { ...original, contextWindow: 32768, nativeContextWindow: 262144 }

describe('local model context preference', () => {
  it('defaults to the native maximum without exceeding admitted memory', () => {
    expect(applyLocalContextPreference(model, undefined)).toEqual(applyLocalContextPreference(model, 'max'))
    const large = { ...model, contextWindow: 1_048_576, nativeContextWindow: 1_048_576 }
    const selected = applyLocalContextPreference(large, undefined)
    expect(selected.contextWindow).toBe(1_048_576)
    expect(selected.preferredContextWindow).toBe(1_048_576)
    expect(applyLocalContextPreference({ ...large, contextWindow: 65536 }, undefined).contextWindow).toBe(65536)
    expect(applyLocalContextPreference(large, 8192).contextWindow).toBe(8192)
  })
  it('keeps automatic fitting unchanged', () => {
    expect(applyLocalContextPreference(model, 'auto')).toBe(model)
  })
  it('bounds maximum and custom choices by admitted memory', () => {
    expect(applyLocalContextPreference(model, 'max').contextWindow).toBe(32768)
    expect(applyLocalContextPreference(model, 131072).contextWindow).toBe(32768)
    expect(applyLocalContextPreference(model, 8192).contextWindow).toBe(8192)
    expect(applyLocalContextPreference({ ...model, contextWindow: 262144 }, 'max').contextWindow).toBe(262144)
  })
  it('preserves a fitting warm allocation above 32K without eagerly reloading the user-selected target', () => {
    const selected = applyLocalContextPreference({
      ...model, contextWindow: 131072, residentContextWindow: 65536,
      residentBytes: 5 * GiB, residentVramBytes: 0,
    }, 131072)
    expect(selected.contextWindow).toBe(131072)
    expect(selected.preferredContextWindow).toBe(131072)
    expect(planLocalOllamaResources(selected, 4096, 12 * GiB, 32 * GiB).contextTokens).toBe(65536)
    expect(planLocalOllamaResources(selected, 70000, 12 * GiB, 32 * GiB).contextTokens).toBe(73728)
  })
  it('rejects invalid choices', () => {
    for (const value of [null, -1, 1.5, Infinity, '4096', {}, 2048]) expect(isLocalContextPreference(value)).toBe(false)
  })
  it('uses the explicit target only without significant pressure', () => {
    const selected = applyLocalContextPreference(model, 'max')
    expect(planLocalOllamaResources(selected, 4096, 16 * GiB, 32 * GiB).contextTokens).toBe(32768)
    expect(planLocalOllamaResources(selected, 4096, 2 * GiB, 32 * GiB).contextTokens).toBe(4096)
  })
})
