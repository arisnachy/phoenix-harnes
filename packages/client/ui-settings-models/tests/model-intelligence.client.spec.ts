import { describe, expect, it } from 'vitest'
import type { NativeDecodeSample } from '../src/client/model-intelligence.ts'
import type { HardwareInventorySnapshot } from '../src/client/hardware-types.ts'
import { cognitiveTarget, defaultModelFilters, installedEvidence, historicalDecodeMean, modelDecodeReference, modelPlacementHint, matchesModelFilters, modelHardwareFit, modelRank, modelRecommendation, publishedEvidence } from '../src/client/model-intelligence.ts'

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

describe('hardware and throughput evidence', () => {
  const rtx: HardwareInventorySnapshot = { ...hardware, totalRamBytes: 48 * gib,
    gpuNames: ['NVIDIA GeForce RTX 3060'], nvidiaGpus: [{ index: 0, totalVramBytes: 12 * gib, freeVramBytes: 11 * gib }] }
  it('offers weight-placement hints without treating them as runtime fit or pooling GPUs', () => {
    expect(modelPlacementHint({}, rtx)).toBe('unknown')
    expect(modelPlacementHint({ weightsBytes: gib }, undefined)).toBe('unknown')
    expect(modelPlacementHint({ weightsBytes: 8 * gib }, rtx)).toBe('gpuWeights')
    expect(modelPlacementHint({ weightsBytes: 20 * gib }, rtx)).toBe('hybridWeights')
    expect(modelPlacementHint({ weightsBytes: 60 * gib }, rtx)).toBe('unknown')
    expect(modelPlacementHint({ weightsBytes: 8 * gib }, { ...rtx, ollamaDevicePolicy: 'cpu-only' })).toBe('cpuWeights')
    expect(modelPlacementHint({ weightsBytes: 20 * gib }, hardware)).toBe('unknown')
    expect(modelPlacementHint({ weightsBytes: gib }, { ...rtx, nvidiaGpus: [
      { index: 0, totalVramBytes: 12 * gib, freeVramBytes: 10 * gib }, { index: 1, totalVramBytes: 12 * gib, freeVramBytes: 10 * gib }] })).toBe('cpuWeights')
    expect(modelRank({ weightsBytes: gib }, 81920, rtx)).toBeGreaterThan(modelRank({ weightsBytes: 20 * gib }, 81920, rtx))
    expect(modelHardwareFit({ weightsBytes: 8 * gib }, rtx)).toBe('unknown')
  })
  it('only shows sourced references for the corresponding model and GPU', () => {
    const qwen = publishedEvidence('ollama:qwen3.6:35b')
    expect(qwen.weightsBytes).toBe(23_000_000_000)
    expect(modelDecodeReference(qwen, rtx)?.samples).toEqual([38.5, 38.39])
    expect(modelDecodeReference(publishedEvidence('ollama:bonsai-2:27b'), rtx)?.samples).toEqual([27])
    expect(modelDecodeReference(publishedEvidence('ollama:qwen3.6:27b'), rtx)).toBeUndefined()
    expect(modelDecodeReference(qwen, undefined)).toBeUndefined()
    expect(modelDecodeReference(qwen, { ...rtx, gpuNames: ['NVIDIA GeForce RTX 3060 Ti'] })).toBeUndefined()
    expect(modelDecodeReference(qwen, { ...rtx, ollamaDevicePolicy: 'cpu-only' })).toBeUndefined()
    expect(modelDecodeReference(qwen, { ...rtx, nvidiaGpus: [{ index: 0, totalVramBytes: 8 * gib, freeVramBytes: 7 * gib }] })).toBeUndefined()
    expect(modelDecodeReference(qwen, { ...rtx, nvidiaGpus: [{ index: 0, totalVramBytes: 16 * gib, freeVramBytes: 15 * gib }] })).toBeUndefined()
    expect(modelDecodeReference(publishedEvidence('ollama:custom-qwen3.6:35b'), rtx)).toBeUndefined()
  })
  it('averages only valid exact-tag native observations and bounds the latest sample count', () => {
    const rows: readonly NativeDecodeSample[] = [{ at: 1, model: 'bonsai-2:4b', metrics: { decodeTokensPerSecond: 10 } },
      { at: 2, model: 'ollama:bonsai-2:4b', metrics: { decodeTokensPerSecond: 30 } },
      { at: 3, model: 'bonsai-2:4b-custom', metrics: { decodeTokensPerSecond: 100 } },
      { at: 4, model: 'bonsai-2:4b', metrics: { decodeTokensPerSecond: 0 } },
      { at: 5, model: 'bonsai-2:4b', metrics: { decodeTokensPerSecond: Infinity } },
      { at: 6, model: 'bonsai-2:4b', metrics: {} }]
    expect(historicalDecodeMean('ollama:bonsai-2:4b', rows)).toEqual({ mean: 20, count: 2 })
    expect(historicalDecodeMean('strata:bonsai-2:4b', rows)).toBeUndefined()
    expect(historicalDecodeMean(undefined, rows)).toBeUndefined()
    expect(historicalDecodeMean('ollama:unknown', rows)).toBeUndefined()
    expect(historicalDecodeMean('ollama:x', Array.from({ length: 25 }, (_, i) => ({
      at: i, model: 'x', metrics: { decodeTokensPerSecond: i + 1 },
    })))).toEqual({ mean: 15.5, count: 20 })
  })
})
