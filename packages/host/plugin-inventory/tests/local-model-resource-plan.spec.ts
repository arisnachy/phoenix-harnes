import { describe, expect, it } from 'vitest'
import { getLocalModel } from '../src/local-model/catalog.js'
import { admitOllamaGpuContext, planLocalOllamaResources, retainResidentContext } from '../src/local-model/resource-plan.js'

const GiB = 1024 ** 3
const model = getLocalModel('qwen3.5-2b-ollama-q4-k-m')!
const resident = { ...model, contextWindow: 16_384, residentContextWindow: 16_384, residentBytes: 4 * GiB, residentVramBytes: 2 * GiB }

describe('local resource plan', () => {
  it('admits independently measured dedicated GPU capacity without summing devices or bypassing host reserve', () => {
    expect(admitOllamaGpuContext(4096, 262144, 1.6 * GiB, 4 * GiB, [10 * GiB], undefined, 32768)).toBeGreaterThan(131072)
    expect(admitOllamaGpuContext(4096, 262144, 1.6 * GiB, GiB, [10 * GiB], undefined, 32768)).toBe(4096)
    expect(admitOllamaGpuContext(4096, 262144, 1.6 * GiB, 4 * GiB, [], undefined, 32768)).toBe(4096)
    expect(admitOllamaGpuContext(4096, 262144, 1.6 * GiB, 4 * GiB, [4 * GiB, 4 * GiB], undefined, 32768))
      .toBe(admitOllamaGpuContext(4096, 262144, 1.6 * GiB, 4 * GiB, [4 * GiB], undefined, 32768))
    const onDevice = { residentBytes: 2 * GiB, residentVramBytes: 2 * GiB, residentContextWindow: 4096 }
    expect(admitOllamaGpuContext(4096, 262144, 1.6 * GiB, 4 * GiB, [10 * GiB], onDevice, 32768)).toBe(262144)
  })
  it('reuses an admitted resident allocation without forcing GPU placement', () => {
    expect(planLocalOllamaResources(resident, 5000, 12 * GiB, 32 * GiB)).toEqual({
      contextTokens: 16_384, keepAlive: '30m',
    })
  })
  it('shortens residency under pressure and reuses an allocation that fits the complete request', () => {
    expect(planLocalOllamaResources(resident, 5000, GiB, 32 * GiB)).toEqual({
      contextTokens: 16_384, keepAlive: '2m',
    })
    expect(planLocalOllamaResources(resident, 5000, 4 * GiB, 32 * GiB).keepAlive).toBe('10m')
  })
  it('keeps warm residency despite a larger preferred context and grows only on demand', () => {
    const preferred = { ...resident, contextWindow: 65536, preferredContextWindow: 65536 }
    expect(planLocalOllamaResources(preferred, 5000, 3.5 * GiB, 32 * GiB).contextTokens).toBe(16384)
    expect(planLocalOllamaResources(preferred, 5000, GiB, 32 * GiB).contextTokens).toBe(16384)
    expect(planLocalOllamaResources(preferred, 18000, 12 * GiB, 32 * GiB).contextTokens).toBe(20480)
    expect(planLocalOllamaResources({ ...preferred, residentBytes: 0 }, 5000, 12 * GiB, 32 * GiB).contextTokens).toBe(65536)
  })

  it('does not reuse an allocation beyond the admitted cap or without residency evidence', () => {
    expect(planLocalOllamaResources({ ...resident, contextWindow: 8192 }, 5000, 12 * GiB, 32 * GiB).contextTokens).toBe(8192)
    expect(planLocalOllamaResources({ ...resident, residentBytes: 0 }, 5000, 12 * GiB, 32 * GiB).contextTokens).toBe(8192)
  })
  it('avoids counting already loaded model weights twice without inventing free VRAM', () => {
    expect(retainResidentContext(4096, 32768, resident, 6 * GiB, 32 * GiB)).toBe(16384)
    expect(retainResidentContext(4096, 8192, resident, 6 * GiB, 32 * GiB)).toBe(8192)
    expect(retainResidentContext(4096, 32768, resident, GiB, 32 * GiB)).toBe(16384)
    expect(retainResidentContext(4096, undefined, resident, 6 * GiB, 32 * GiB)).toBe(4096)
    expect(retainResidentContext(4096, 32768, undefined, 6 * GiB, 32 * GiB)).toBe(4096)
  })

  it('grows a small resident context using only the incremental KV budget', () => {
    const loaded = { ...resident, residentContextWindow: 4096 }
    const free = 3.7 * GiB
    const total = 32 * GiB
    const kvBytesPerToken = 65_536
    const contextWindow = retainResidentContext(4096, 262144, loaded, free, total, kvBytesPerToken)

    expect(contextWindow).toBe(20_480)
    expect(planLocalOllamaResources({ ...loaded, contextWindow }, 9_000, free, total).contextTokens).toBe(12_288)
    expect(retainResidentContext(4096, 8_192, loaded, free, total, kvBytesPerToken)).toBe(8_192)
    expect(retainResidentContext(4096, 262144, loaded, 2 * GiB, total, kvBytesPerToken)).toBe(4096)
    expect(retainResidentContext(4096, 262144, undefined, free, total, kvBytesPerToken)).toBe(4096)
    expect(retainResidentContext(4096, 262144, loaded, free, total)).toBe(4096)
    expect(retainResidentContext(4096, 262144, resident, 2 * GiB, total, kvBytesPerToken)).toBe(16_384)
  })

  it('treats nonfinite memory telemetry as unknown and keeps the request budget', () => {
    expect(planLocalOllamaResources(resident, 5000, Number.NaN, 32 * GiB)).toEqual({
      contextTokens: 16_384, keepAlive: '2m',
    })
    expect(planLocalOllamaResources(resident, 5000, 12 * GiB, Number.NaN)).toEqual({
      contextTokens: 16_384, keepAlive: '30m',
    })
  })
  it('rejects missing, nonpositive and malformed residency evidence', () => {
    expect(planLocalOllamaResources(model, 5000, 12 * GiB, 32 * GiB).contextTokens).toBe(8192)
    expect(retainResidentContext(4096, 32768, {}, 6 * GiB, 32 * GiB)).toBe(4096)
    expect(retainResidentContext(4096, 32768, { residentContextWindow: 16384 }, 6 * GiB, 32 * GiB)).toBe(4096)
    expect(retainResidentContext(4096, 32768, { residentContextWindow: 0, residentBytes: GiB }, 6 * GiB, 32 * GiB)).toBe(4096)
    expect(retainResidentContext(4096, 32768, { residentContextWindow: 1.5, residentBytes: GiB }, 6 * GiB, 32 * GiB)).toBe(4096)
    expect(retainResidentContext(4096, 32768, { residentContextWindow: 16384, residentBytes: 0 }, 6 * GiB, 32 * GiB)).toBe(4096)
    expect(retainResidentContext(4096, 0, resident, 6 * GiB, 32 * GiB)).toBe(4096)
    expect(retainResidentContext(4096, 1.5, resident, 6 * GiB, 32 * GiB)).toBe(4096)
    expect(retainResidentContext(4096, 32768, resident, Number.NaN, 32 * GiB)).toBe(4096)
    expect(retainResidentContext(4096, 32768, resident, 6 * GiB, Number.NaN)).toBe(4096)
  })
})

describe('bounded physical context for interactive local inference', () => {
  const large = { ...resident, contextWindow: 86_016, preferredContextWindow: 86_016,
    residentContextWindow: 86_016, residentVramBytes: 0 }

  it('reclaims an oversized CPU allocation under pressure without lowering the admitted ceiling', () => {
    expect(planLocalOllamaResources(large, 5000, 1.84 * GiB, 15.73 * GiB).contextTokens).toBe(12_288)
    expect(planLocalOllamaResources(large, 60_000, 1.84 * GiB, 15.73 * GiB).contextTokens).toBe(86_016)
    expect(planLocalOllamaResources(large, 5000, 5 * GiB, 15.73 * GiB).contextTokens).toBe(86_016)
    expect(planLocalOllamaResources({ ...large, residentVramBytes: GiB }, 5000, 1.84 * GiB, 15.73 * GiB).contextTokens).toBe(86_016)
    expect(large.contextWindow).toBe(86_016)
  })

  it('preserves a warm CPU context across tool-sized and short requests under moderate pressure', () => {
    const free = 3 * GiB
    const total = 32 * GiB
    expect(planLocalOllamaResources(large, 60_000, free, total)).toEqual({
      contextTokens: 86_016, keepAlive: '10m',
    })
    expect(planLocalOllamaResources(large, 5_000, free, total)).toEqual({
      contextTokens: 86_016, keepAlive: '10m',
    })
    // Critical pressure may still reclaim the allocation safely.
    expect(planLocalOllamaResources(large, 5_000, 1.84 * GiB, total)).toEqual({
      contextTokens: 12_288, keepAlive: '2m',
    })
  })

  it('starts modestly on constrained hosts and still honors the actual request minimum', () => {
    const cold = { ...large, residentBytes: 0 }
    expect(planLocalOllamaResources(cold, 5000, 5 * GiB, 15.73 * GiB).contextTokens).toBe(12_288)
    expect(planLocalOllamaResources(cold, 32_000, 5 * GiB, 15.73 * GiB).contextTokens).toBe(32_768)
    expect(planLocalOllamaResources(cold, 5000, 12 * GiB, 32 * GiB).contextTokens).toBe(86_016)
  })
})
