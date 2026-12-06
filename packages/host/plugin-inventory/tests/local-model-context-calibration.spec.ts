import { describe, expect, it, vi } from 'vitest'
import { admitCalibratedContext, highestAffordableContext, isContextCalibration, runContextCalibration } from '../src/local-model/context-calibration.js'
import type { LocalModelCatalogEntry } from '../src/local-model/types.js'

const GiB = 1024 ** 3
const model: LocalModelCatalogEntry = { id: 'ollama:calibration:test', displayName: 'Fixture', backend: 'ollama',
  ollamaModel: 'calibration:test', contextWindow: 16384, nativeContextWindow: 262144, maxTokens: 512,
  sizeBytes: GiB, estimatedRamBytes: 2 * GiB, kvBytesPerToken: 16384, recommended: false }

describe('measured local context calibration', () => {
  it('does not stop at 32K when an intermediate step fits the observed Qwen memory slope', () => {
    const context = highestAffordableContext(262144, 32768, (2.83 - 2) * GiB - 256 * 1024 ** 2, 34816 * 1.5)
    expect(context).toBe(40960)
    expect(highestAffordableContext(262144, 32768, 0, 55296)).toBe(32768)
    expect(highestAffordableContext(262144, 32768, 16 * GiB, 55296)).toBe(262144)
  })

  it('advances through actual receipts and stops with a durable safe prefix under memory pressure', async () => {
    let context = 0
    const bytes = (): number => GiB + context * 16384
    const io = {
      totalMemory: () => 16 * GiB,
      freeMemory: () => 6 * GiB - (context === 0 ? 0 : bytes()),
      residency: async () => new Map(context === 0 ? [] : [[model.ollamaModel, {
        residentContextWindow: context, residentBytes: bytes(), residentVramBytes: 0,
      }]]),
      load: vi.fn(async (_tag: string, target: number) => { context = target; return true }),
    }
    const profile = await runContextCalibration(model, 'a'.repeat(64), new AbortController().signal, io)
    expect(profile).toBeDefined()
    if (profile === undefined) throw new Error('missing profile')
    expect(isContextCalibration(profile)).toBe(true)
    expect(profile.maxAllocated).toBeGreaterThan(16384)
    expect(profile.maxAllocated).toBeLessThan(262144)
    expect(profile.stopReason).toBe('memory')
    expect(admitCalibratedContext(model, profile, 8 * GiB).contextWindow).toBeGreaterThan(model.contextWindow)
    expect(admitCalibratedContext(model, profile, GiB)).toEqual(model)
  })

  it('does not load another model while a different model is resident', async () => {
    const load = vi.fn(async () => true)
    const result = await runContextCalibration(model, 'a'.repeat(64), new AbortController().signal, {
      totalMemory: () => 16 * GiB, freeMemory: () => 8 * GiB, load,
      residency: async () => new Map([['foreign:latest', { residentBytes: GiB, residentVramBytes: 0, residentContextWindow: 4096 }]]),
    })
    expect(result).toMatchObject({ stopReason: 'other-resident', maxAllocated: 0, safeContext: 0 })
    expect(isContextCalibration(result)).toBe(true)
    expect(load).not.toHaveBeenCalled()
  })

  it('re-admits a previously measured large allocation only when current RAM can afford it', () => {
    const profile = { key: 'a'.repeat(64), nativeContext: 262144, maxAllocated: 262144, safeContext: 131072,
      samples: [{ context: 131072, bytes: 4 * GiB, vramBytes: 0, freeRam: 3 * GiB },
        { context: 262144, bytes: 6 * GiB, vramBytes: 0, freeRam: GiB }],
      stopReason: 'memory' as const, checkedAt: '2026-12-05T00:00:00Z' }
    expect(isContextCalibration(profile)).toBe(true)
    expect(admitCalibratedContext(model, profile, 9 * GiB).contextWindow).toBe(262144)
    expect(admitCalibratedContext(model, profile, 7 * GiB).contextWindow).toBe(131072)
    expect(admitCalibratedContext(model, profile, 3 * GiB).contextWindow).toBe(model.contextWindow)
  })

  it('rejects invented persisted capacities', () => {
    expect(isContextCalibration({ key: 'a'.repeat(64), nativeContext: 262144, maxAllocated: 262144, safeContext: 262144,
      samples: [], stopReason: 'native', checkedAt: '2026-12-05T00:00:00Z' })).toBe(false)
  })
})
