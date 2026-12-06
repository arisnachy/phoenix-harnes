import { describe, expect, it } from 'vitest'
import { estimateManagedCpuCapacity, managedRequiredMemory, planManagedContext } from '../src/local-model/context-plan.js'

describe('managed GGUF RAM context plan', () => {
  it('scales with memory but never exceeds native capacity', () => {
    const small = planManagedContext(262144, 8e9, 3e9)
    const large = planManagedContext(262144, 64e9, 3e9)
    expect(small).toBe(4096)
    expect(large).toBeGreaterThan(small)
    expect(large % 4096).toBe(0)
    expect(planManagedContext(8192, 64e9, 3e9)).toBe(8192)
  })
  it('bounds incomplete and invalid evidence', () => {
    expect(planManagedContext(2048, NaN, 3e9)).toBe(2048)
    expect(planManagedContext(131072, 0, 3e9)).toBe(4096)
  })
})

it('uses pinned Qwen hybrid geometry instead of the generic 512 KiB estimate', () => {
  const id = 'qwen3.5-4b-q4-k-m'
  const weights = 3_013_027_808
  const context = planManagedContext(262144, 16e9, weights, id)
  expect(context).toBeGreaterThanOrEqual(131072)
  expect(managedRequiredMemory(weights, context, id)).toBeLessThan(16e9)
  expect(planManagedContext(262144, 32e9, weights, id)).toBe(262144)
  expect(planManagedContext(262144, 8e9, weights, id)).toBeLessThan(context)
  expect(planManagedContext(262144, 16e9, weights, 'unknown')).toBeLessThan(context)
})

it('reports the cold CPU allocation from the same planner and admission budget', () => {
  const capacity = estimateManagedCpuCapacity(262144, 16e9, 3_013_027_808, 'qwen3.5-4b-q4-k-m')
  expect(capacity).toEqual({
    contextTokens: planManagedContext(262144, 16e9, 3_013_027_808, 'qwen3.5-4b-q4-k-m'),
    requiredBytes: managedRequiredMemory(3_013_027_808, capacity!.contextTokens, 'qwen3.5-4b-q4-k-m'),
    fits: true,
  })
})
it('does not claim a minimum context fits when free memory is insufficient', () => {
  expect(estimateManagedCpuCapacity(131072, 1e9, 2_841_481_184, 'gemma-4-e2b-it-q4-0')).toMatchObject({ contextTokens: 4096, fits: false })
})
it('leaves capacity unknown for invalid metadata', () => {
  expect(estimateManagedCpuCapacity(0, 16e9, 3e9, 'unknown')).toBeUndefined()
  expect(estimateManagedCpuCapacity(4096, NaN, 3e9, 'unknown')).toBeUndefined()
  expect(estimateManagedCpuCapacity(4096, 16e9, 0, 'unknown')).toBeUndefined()
})
