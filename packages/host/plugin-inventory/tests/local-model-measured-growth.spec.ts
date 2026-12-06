import { describe, expect, it } from 'vitest'
import { admitMeasuredCpuGrowth } from '../src/local-model/resource-plan.js'
import type { LocalModelCatalogEntry } from '../src/local-model/types.js'

const GiB = 1024 ** 3
const model: LocalModelCatalogEntry = { id: 'ollama:fixture', displayName: 'Fixture', backend: 'ollama',
  ollamaModel: 'fixture', contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512,
  sizeBytes: 2 * GiB, estimatedRamBytes: 3 * GiB, recommended: false,
  residentContextWindow: 4096, residentBytes: 2 * GiB, residentVramBytes: 0, kvBytesPerToken: 32768 }

describe('measured local context growth', () => {
  it('admits an intermediate request without charging resident weights twice', () => {
    expect(admitMeasuredCpuGrowth(model, 3.5 * GiB, 16 * GiB)).toBeGreaterThanOrEqual(16384)
  })
  it('does not authorize growth during memory pressure or unknown GPU placement', () => {
    expect(admitMeasuredCpuGrowth(model, 1.48 * GiB, 16 * GiB)).toBe(0)
    expect(admitMeasuredCpuGrowth({ ...model, residentVramBytes: GiB }, 4 * GiB, 16 * GiB)).toBe(0)
  })
})
