import { describe, expect, it, vi } from 'vitest'
import { admitCalibratedContext, highestAffordableContext, isContextCalibration,
  needsContextCalibration, restoreCalibratedResidency, runContextCalibration, runFunctionalContextProbe } from '../src/local-model/context-calibration.js'
import type { LocalModelCatalogEntry } from '../src/local-model/types.js'

const GiB = 1024 ** 3
const model = { id: 'ollama:calibration:test', displayName: 'Fixture', backend: 'ollama',
  ollamaModel: 'calibration:test', contextWindow: 16384, nativeContextWindow: 262144, maxTokens: 512,
  sizeBytes: GiB, estimatedRamBytes: 2 * GiB, kvBytesPerToken: 16384, recommended: false } satisfies LocalModelCatalogEntry

describe('measured local context calibration', () => {
  it('measures a working floor from actual probe receipts rather than the maximum allocation', async () => {
    let context = 16384
    const residentBytes = () => GiB + context * 16384
    const probe = vi.fn(async (_tag: string, target: number) => {
      context = target
      return { passed: true, inputTokens: 3581, outputTokens: 20 }
    })
    const profile = { key: 'a'.repeat(64), nativeContext: 262144, maxAllocated: 16384, safeContext: 16384,
      samples: [{ context: 16384, bytes: GiB + 16384 * 16384, vramBytes: 0, freeRam: 4 * GiB }],
      stopReason: 'memory' as const, checkedAt: new Date().toISOString() }
    const io = {
      totalMemory: () => 16 * GiB,
      freeMemory: () => 4 * GiB,
      residency: async () => new Map([[model.ollamaModel, {
        residentBytes: residentBytes(), residentVramBytes: 0, residentContextWindow: context,
      }]]),
      load: vi.fn(async () => true),
      workingProbe(tag: string, target: number) {
        expect(this.freeMemory()).toBe(4 * GiB)
        return probe(tag, target)
      },
    }
    const result = await runFunctionalContextProbe(model, profile, new AbortController().signal, io)
    expect(result).toMatchObject({ status: 'passed', context: 8192, inputTokens: 3581, outputTokens: 20 })
    expect(probe.mock.calls.map(call => call[1])).toEqual([4096, 8192])
    expect(isContextCalibration({ ...profile, workingProbe: result })).toBe(true)
    for (const invalid of [null, 42, {}, { ...profile.samples[0], vramBytes: -1 }]) {
      expect(isContextCalibration({ ...profile, samples: [invalid] })).toBe(false)
    }
    expect(isContextCalibration({ ...profile, workingProbe: { ...result, context: 4096 } })).toBe(false)
    const blocked = await runFunctionalContextProbe(model, profile, new AbortController().signal, {
      ...io, freeMemory: () => GiB,
    })
    expect(blocked.status).toBe('deferred')
    expect(probe).toHaveBeenCalledTimes(2)
  })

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

  it('backs down from a rejected native allocation and verifies a smaller usable context', async () => {
    let context = 0
    const bytes = (): number => GiB + context * 16384
    const io = {
      totalMemory: () => 32 * GiB,
      freeMemory: () => 25 * GiB - (context === 0 ? 0 : bytes()),
      residency: async () => new Map(context === 0 ? [] : [[model.ollamaModel, {
        residentContextWindow: context, residentBytes: bytes(), residentVramBytes: 0,
      }]]),
      load: vi.fn(async (_tag: string, target: number) => {
        if (target > 131072) return false
        context = target
        return true
      }),
    }
    const profile = await runContextCalibration(model, 'a'.repeat(64), new AbortController().signal, io)
    expect(io.load.mock.calls[0]?.[1]).toBe(262144)
    expect(profile?.safeContext).toBe(131072)
    expect(isContextCalibration(profile)).toBe(true)
    expect(io.load.mock.calls.length).toBeLessThanOrEqual(11)
  })

  it('starts with a measured bootstrap when the cold estimate rejects a model with available RAM', async () => {
    const heavy = { ...model, sizeBytes: 5_780_000_000, kvBytesPerToken: 65536, contextWindow: 4096 }
    let context = 0
    const bytes = () => heavy.sizeBytes + context * 65536
    const load = vi.fn(async (_tag: string, target: number) => {
      context = target
      return true
    })
    const calibration = await runContextCalibration(heavy, 'a'.repeat(64), new AbortController().signal, {
      load, totalMemory: () => 16 * GiB, freeMemory: () => 9_900_000_000 - (context === 0 ? 0 : bytes()),
      residency: async () => new Map(context === 0 ? [] : [[model.ollamaModel, {
        residentContextWindow: context, residentBytes: bytes(), residentVramBytes: 0,
      }]]),
    })
    expect(load.mock.calls[0]?.[1]).toBe(4096)
    expect(calibration?.safeContext).toBeGreaterThan(4096)
  })

  it('does not certify a resident context when its generation probe fails', async () => {
    const load = vi.fn(async () => false)
    const result = await runContextCalibration(model, 'a'.repeat(64), new AbortController().signal, {
      totalMemory: () => 16 * GiB, freeMemory: () => 8 * GiB, load,
      residency: async () => new Map([[model.ollamaModel, {
        residentBytes: GiB, residentVramBytes: 0, residentContextWindow: 4096,
      }]]),
    })
    expect(result).toMatchObject({ stopReason: 'unverified', safeContext: 0, maxAllocated: 0 })
    expect(load).toHaveBeenCalledTimes(1)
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
    expect(admitCalibratedContext(model, profile, 8.25 * GiB).contextWindow).toBe(262144)
    expect(admitCalibratedContext(model, profile, 7 * GiB).contextWindow).toBe(131072)
    expect(admitCalibratedContext(model, profile, 3 * GiB).contextWindow).toBe(model.contextWindow)
  })

  it('uses the highest affordable measured window when the catalog estimates a larger one', () => {
    const profile = { key: 'a'.repeat(64), nativeContext: 262144, maxAllocated: 65536, safeContext: 65536,
      samples: [{ context: 65536, bytes: 4 * GiB, vramBytes: 0, freeRam: 3 * GiB }],
      stopReason: 'memory' as const, checkedAt: new Date().toISOString() }
    const optimistic = { ...model, contextWindow: 131072 }
    expect(admitCalibratedContext(optimistic, profile, 8 * GiB).contextWindow).toBe(65536)
  })

  it('reuses measured context growth rather than charging resident weights twice', () => {
    const profile = { key: 'a'.repeat(64), nativeContext: 262144, maxAllocated: 32768, safeContext: 32768,
      samples: [{ context: 32768, bytes: 6.5 * GiB, vramBytes: 0, freeRam: 3 * GiB }],
      stopReason: 'memory' as const, checkedAt: new Date().toISOString() }
    const resident = { ...model, contextWindow: 4096, residentContextWindow: 4096,
      residentBytes: 6 * GiB, residentVramBytes: 0 }
    expect(admitCalibratedContext(resident, profile, 2.7 * GiB).contextWindow).toBe(32768)
    expect(admitCalibratedContext(resident, profile, 2.3 * GiB).contextWindow).toBe(4096)
  })

  it('detects absent, stale, failed and resource-limited profiles independently', () => {
    const now = Date.parse('2026-12-06T12:00:00Z')
    const key = 'a'.repeat(64)
    const profile = { key, nativeContext: 262144, maxAllocated: 32768, safeContext: 32768,
      samples: [{ context: 32768, bytes: 6 * GiB, vramBytes: 0, freeRam: 3 * GiB }],
      stopReason: 'memory' as const, checkedAt: new Date(now - 300_000).toISOString() }
    expect(needsContextCalibration(undefined, key, 262144, 9 * GiB, now)).toBe(true)
    expect(needsContextCalibration(profile, 'b'.repeat(64), 262144, 9 * GiB, now)).toBe(true)
    expect(needsContextCalibration(profile, key, 131072, 9 * GiB, now)).toBe(true)
    expect(needsContextCalibration(profile, key, 262144, 9 * GiB, now)).toBe(false)
    expect(needsContextCalibration(profile, key, 262144, 10 * GiB, now)).toBe(true)
    const failed = { ...profile, maxAllocated: 0, safeContext: 0, samples: [], stopReason: 'unverified' as const }
    expect(needsContextCalibration(failed, key, 262144, 9 * GiB, now)).toBe(true)
    expect(needsContextCalibration({ ...failed, checkedAt: new Date(now).toISOString() }, key, 262144, 9 * GiB, now)).toBe(false)
  })

  it('rejects invented persisted capacities', () => {
    expect(isContextCalibration({ key: 'a'.repeat(64), nativeContext: 262144, maxAllocated: 262144, safeContext: 262144,
      samples: [], stopReason: 'native', checkedAt: '2026-12-05T00:00:00Z' })).toBe(false)
  })
})

describe('post-diagnostic residency recovery', () => {
  const profile = { key: 'a'.repeat(64), nativeContext: 262144, maxAllocated: 69632, safeContext: 69632,
    samples: [
      { context: 8192, bytes: 5.5 * GiB, vramBytes: 0, freeRam: 4 * GiB },
      { context: 69632, bytes: 7 * GiB, vramBytes: 0, freeRam: 2.5 * GiB },
    ], stopReason: 'memory' as const, checkedAt: new Date().toISOString() }
  function fixture(free: number, foreign = false) {
    let current = 8192
    const load = vi.fn(async (_tag: string, target: number) => { current = target; return true })
    const io = { load, freeMemory: () => free, totalMemory: () => 16 * GiB,
      residency: async () => new Map([[foreign ? 'other:latest' : model.ollamaModel, {
        residentContextWindow: current, residentBytes: (current === 8192 ? 5.5 : 7) * GiB, residentVramBytes: 0,
      }]]) }
    return io
  }
  it('restores the measured 69632 allocation after a smaller functional test', async () => {
    const io = fixture(4.5 * GiB)
    expect(await restoreCalibratedResidency(model, profile, new AbortController().signal, io)).toBe(true)
    expect(io.load).toHaveBeenCalledWith(model.ollamaModel, 69632, expect.any(AbortSignal))
  })
  it('does not bypass RAM reserve or evict an unrelated resident', async () => {
    for (const io of [fixture(2.1 * GiB), fixture(8 * GiB, true)]) {
      expect(await restoreCalibratedResidency(model, profile, new AbortController().signal, io)).toBe(false)
      expect(io.load).not.toHaveBeenCalled()
    }
  })
  it('respects cancellation and explicit smaller preference', async () => {
    const io = fixture(8 * GiB)
    const controller = new AbortController()
    controller.abort()
    expect(await restoreCalibratedResidency(model, profile, controller.signal, io)).toBe(false)
    expect(await restoreCalibratedResidency({ ...model, preferredContextWindow: 32768 }, profile,
      new AbortController().signal, io)).toBe(false)
    expect(io.load).not.toHaveBeenCalled()
  })
})
