import { describe, expect, it } from 'vitest'
import { managedRequiredMemory, planManagedContext } from '../src/local-model/context-plan.js'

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
