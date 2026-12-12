import { describe, expect, it } from 'vitest'
import type { HardwareInventorySnapshot } from '../src/client/hardware-types.ts'
import { cognitiveTarget, defaultModelFilters, installedEvidence, matchesModelFilters, modelHardwareFit, modelRank, modelRecommendation, publishedEvidence } from '../src/client/model-intelligence.ts'

const gib = 1024 ** 3
const hardware: HardwareInventorySnapshot = {
  observedAt: '2026-12-11T00:00:00Z', platform: 'win32', architecture: 'x64', cpuModel: 'Fixture',
  logicalCores: 16, availableParallelism: 16, totalRamBytes: 16 * gib, freeRamBytes: 9 * gib,
  gpuNames: ['Fixture GPU'], fixedDiskBytes: null, freeDiskBytes: null,
}
const installed = {
  id: 'ollama:bonsai-2:4b', nativeContextWindow: 262144, contextWindow: 77824,
  residentContextWindow: 73728, capabilities: ['completion', 'tools'], estimatedRamBytes: 5 * gib, sizeBytes: 2 * gib,
}

describe('PHOENIX model intelligence', () => {
  it('distinguishes exact 32K and 256K variants without inferring from names', () => {
    expect(publishedEvidence('ollama:hf.co/prism-ml/Ternary-Bonsai-1.7B-gguf:latest').native).toBe(32768)
    expect(publishedEvidence('ollama:bonsai-2:4b').native).toBe(262144)
    expect(publishedEvidence('ollama:unrelated-bonsai-2:4b').native).toBeUndefined()
    expect(publishedEvidence('ollama:bonsai-2:4b-custom').native).toBeUndefined()
  })
  it('uses local metadata over public claims and distinguishes native, allocated and resident context', () => {
    const evidence = installedEvidence({ ...installed, nativeContextWindow: 32768, contextWindow: 24576 })
    expect(evidence.native).toBe(32768)
    expect(evidence.contextSource).toBe('local')
    expect(evidence.operational).toBe(24576)
    expect(installedEvidence(installed).resident).toBe(73728)
    expect(modelRecommendation(evidence, 70146, hardware)).toBe('nativeShort')
    expect(modelRecommendation(installedEvidence(installed), 80000, hardware)).toBe('workingShort')
  })
  it('keeps unknown models visible unless an explicit filter is set', () => {
    expect(matchesModelFilters({}, defaultModelFilters, hardware)).toBe(true)
    expect(matchesModelFilters({}, { ...defaultModelFilters, minimum: 65536 }, hardware)).toBe(false)
    expect(matchesModelFilters({ native: 32768 }, { ...defaultModelFilters, minimum: 65536 }, hardware)).toBe(false)
    expect(matchesModelFilters(installedEvidence(installed), { ...defaultModelFilters, minimum: 65536, tools: true, architecture: 'ternary', hardware: true }, hardware)).toBe(true)
    expect(matchesModelFilters({ architectures: ['moe'] }, { ...defaultModelFilters, architecture: 'dense' }, hardware)).toBe(false)
  })
  it('uses reported requirements as an advisory target and avoids claiming hardware fit without evidence', () => {
    expect(cognitiveTarget(71421)).toBe(71421)
    expect(cognitiveTarget(undefined)).toBe(81920)
    expect(modelHardwareFit({ weightsBytes: gib }, hardware)).toBe('unknown')
    expect(modelHardwareFit({ estimatedRamBytes: 20 * gib }, hardware)).toBe('pressure')
    expect(modelHardwareFit({ estimatedRamBytes: 20 * gib }, { ...hardware, totalRamBytes: 48 * gib })).toBe('estimated')
    expect(modelRecommendation(installedEvidence(installed), 70146, hardware)).toBe('candidate')
    expect(modelRecommendation(publishedEvidence(installed.id), 70146, hardware)).toBe('publishedCandidate')
    expect(modelRank(installedEvidence(installed), 70146, hardware)).toBeGreaterThan(modelRank({ native: 32768 }, 70146, hardware))
  })
})
