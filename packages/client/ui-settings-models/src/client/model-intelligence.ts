import type { HardwareInventorySnapshot } from './hardware-types.ts'

export type ModelArchitecture = 'moe' | 'dense' | 'hybrid' | 'ternary'
export type ModelArchitectureFilter = 'all' | ModelArchitecture | 'unknown'
export interface ModelEvidence {
  readonly modelId?: string
  readonly native?: number
  readonly operational?: number
  readonly resident?: number
  readonly tools?: boolean
  readonly architectures?: readonly ModelArchitecture[]
  readonly estimatedRamBytes?: number
  readonly weightsBytes?: number
  readonly publishedUrl?: string
  readonly contextSource?: 'local' | 'publisher'
}
export interface ModelFilters {
  readonly minimum: number
  readonly architecture: ModelArchitectureFilter
  readonly tools: boolean
  readonly hardware: boolean
  readonly ranked: boolean
}
export const defaultModelFilters: ModelFilters = { minimum: 0, architecture: 'all', tools: false, hardware: false, ranked: false }
export const contextChoices = [0, 32768, 65536, 131072, 262144, 1048576] as const
/** Advisory baseline, not an inference limit. Replace with observed turn demand when available. */
export const DEFAULT_COGNITIVE_TARGET = 81920
const GiB = 1024 ** 3
const valid = (value: number | undefined): value is number => value !== undefined && Number.isSafeInteger(value) && value > 0

/** Exact published variants, not guesses from arbitrary names or parameter counts. */
export interface PublishedModel {
  readonly id: string
  readonly name: string
  readonly evidence: ModelEvidence
}
const candidate = (
  name: string, native: number, tools: boolean, weightsBytes: number, architectures: readonly ModelArchitecture[] = [],
): PublishedModel => ({
  id: 'ollama:' + name, name,
  evidence: { modelId: 'ollama:' + name, native, tools, weightsBytes, architectures, contextSource: 'publisher', publishedUrl: 'https://ollama.com/library/' + name },
})
// Published context/weights: official Ollama model cards, reviewed 2026-12-11.
// Weights are approximate download sizes, NOT required runtime RAM or throughput.
export const publishedModels: readonly PublishedModel[] = [
  candidate('bonsai-2:2b', 262144, true, 911_000_000, ['ternary']),
  candidate('bonsai-2:4b', 262144, true, 1_600_000_000, ['hybrid', 'ternary']),
  candidate('bonsai-2:9b', 262144, true, 3_200_000_000, ['ternary']),
  candidate('bonsai-2:27b', 262144, true, 8_300_000_000, ['ternary', 'hybrid']),
  candidate('qwen3.5:2b', 262144, true, 3_100_000_000, ['dense', 'hybrid']),
  candidate('qwen3.5:4b', 262144, true, 4_000_000_000, ['dense', 'hybrid']),
  candidate('qwen3.5:9b', 262144, true, 7_600_000_000, ['dense', 'hybrid']),
  candidate('qwen3.5:27b', 262144, true, 20_000_000_000, ['dense', 'hybrid']),
  candidate('qwen3.5:35b', 262144, true, 22_000_000_000, ['moe', 'hybrid']),
  candidate('qwen3.6:27b', 262144, true, 19_000_000_000, ['dense', 'hybrid']),
  candidate('qwen3.6:35b', 262144, true, 23_000_000_000, ['moe', 'hybrid']),
  candidate('gemma4:e2b', 131072, true, 7_500_000_000),
  candidate('gemma4:e4b', 131072, true, 9_500_000_000),
  candidate('gemma4:26b', 262144, true, 19_000_000_000, ['moe']),
]
const ternary17: ModelEvidence = {
  native: 32768, architectures: ['ternary'], contextSource: 'publisher',
  publishedUrl: 'https://huggingface.co/prism-ml/Ternary-Bonsai-1.7B-gguf',
}
/** Public facts are advisory and must yield to exact installed metadata. */
export function publishedEvidence(id: string | undefined): ModelEvidence {
  if (id === undefined) return {}
  const key = id.toLowerCase()
  if (key === 'ollama:hf.co/prism-ml/ternary-bonsai-1.7b-gguf' || key === 'ollama:hf.co/prism-ml/ternary-bonsai-1.7b-gguf:latest') return ternary17
  return publishedModels.find(model => model.id === key)?.evidence ?? {}
}

export interface InstalledModelEvidence {
  readonly id: string
  readonly nativeContextWindow?: number
  readonly contextWindow: number
  readonly residentContextWindow?: number
  readonly capabilities?: readonly string[]
  readonly estimatedRamBytes: number
  readonly sizeBytes: number
}
/** Use exact Host metadata before any upstream model-card claims. */
export function installedEvidence(model: InstalledModelEvidence): ModelEvidence {
  const upstream = publishedEvidence(model.id)
  return {
    ...upstream,
    modelId: model.id,
    ...(valid(model.nativeContextWindow) ? { native: model.nativeContextWindow, contextSource: 'local' as const } : {}),
    ...(valid(model.contextWindow) ? { operational: model.contextWindow } : {}),
    ...(valid(model.residentContextWindow) ? { resident: model.residentContextWindow } : {}),
    ...(model.capabilities !== undefined && model.capabilities.length > 0 ? { tools: model.capabilities.includes('tools') } : {}),
    ...(valid(model.estimatedRamBytes) ? { estimatedRamBytes: model.estimatedRamBytes } : {}),
    ...(valid(model.sizeBytes) ? { weightsBytes: model.sizeBytes } : {}),
  }
}
export function cognitiveTarget(required: number | undefined): number {
  return valid(required) ? required : DEFAULT_COGNITIVE_TARGET
}
export type HardwareFit = 'estimated' | 'pressure' | 'unknown'
/** Conservative CPU RAM estimate; never add unverified VRAM to RAM. */
export function modelHardwareFit(evidence: ModelEvidence, hardware: HardwareInventorySnapshot | undefined): HardwareFit {
  if (hardware === undefined || !valid(hardware.totalRamBytes)) return 'unknown'
  const capacity = Math.max(0, hardware.totalRamBytes - Math.max(2 * GiB, hardware.totalRamBytes * 0.1))
  if (valid(evidence.weightsBytes) && evidence.weightsBytes > capacity) return 'pressure'
  if (!valid(evidence.estimatedRamBytes)) return 'unknown'
  return evidence.estimatedRamBytes <= capacity ? 'estimated' : 'pressure'
}
export type PlacementHint = 'gpuWeights' | 'hybridWeights' | 'cpuWeights' | 'unknown'
/** Weight-only candidates, never runtime admission: KV, graph and backend remain unverified. */
export function modelPlacementHint(evidence: ModelEvidence, hardware: HardwareInventorySnapshot | undefined): PlacementHint {
  if (hardware === undefined || !valid(evidence.weightsBytes)) return 'unknown'
  const weights = evidence.weightsBytes
  const gpu = hardware.nvidiaGpus?.length === 1 && hardware.ollamaDevicePolicy !== 'cpu-only'
    ? hardware.nvidiaGpus[0] : undefined
  if (gpu !== undefined && valid(gpu.totalVramBytes) && gpu.totalVramBytes >= 4 * GiB) {
    if (weights <= gpu.totalVramBytes - 2 * GiB) return 'gpuWeights'
    if (valid(hardware.totalRamBytes) && weights <= hardware.totalRamBytes - Math.max(2 * GiB, hardware.totalRamBytes * 0.1)) return 'hybridWeights'
    return 'unknown'
  }
  if (valid(hardware.totalRamBytes) && weights <= hardware.totalRamBytes - Math.max(2 * GiB, hardware.totalRamBytes * 0.1)) return 'cpuWeights'
  return 'unknown'
}
export interface DecodeReference {
  readonly samples: readonly number[]
  readonly setup: string
  readonly source: string
}
/** Curated single-card external observations; never extrapolate to other GPUs or model families. */
export function modelDecodeReference(evidence: ModelEvidence, hardware: HardwareInventorySnapshot | undefined): DecodeReference | undefined {
  const gpu = hardware?.nvidiaGpus?.length === 1 ? hardware.nvidiaGpus[0] : undefined
  if (gpu === undefined || gpu.totalVramBytes < 11.5 * GiB || gpu.totalVramBytes > 12.5 * GiB
    || hardware?.gpuNames?.some(name => /\\bRTX 3060\\b(?!\\s*Ti)/iu.test(name)) !== true
    || hardware.ollamaDevicePolicy === 'cpu-only') return undefined
  if (evidence.modelId === 'ollama:bonsai-2:27b') return {
    samples: [27], setup: 'RTX 3060 12GB · Ollama · Q2_0 · 32K context · 2026-11-07',
    source: 'https://llm-bench.io/benchmarks/cmw6ubhtz005601rwe1dnnzlh',
  }
  if (evidence.modelId === 'ollama:qwen3.6:35b') return {
    samples: [38.5, 38.39], setup: 'RTX 3060 12GB · llama.cpp · UD-Q4_K_M · 4K prompt · 24 CPU MoE layers · 2026-07/09 · GGUF',
    source: 'https://insiderllm.com/benchmarks/',
  }
  return undefined
}
export interface NativeDecodeSample {
  readonly at: number
  readonly model: string
  readonly metrics: Readonly<Record<string, number>>
}
/** Arithmetic mean of up to 20 recent exact-tag native passes; history is not GPU-specific. */
export function historicalDecodeMean(modelId: string | undefined, records: readonly NativeDecodeSample[]): { mean: number; count: number } | undefined {
  if (modelId === undefined || !modelId.startsWith('ollama:')) return undefined
  const tag = modelId.slice('ollama:'.length)
  const values = records.filter(row => row.model === tag || row.model === modelId)
    .sort((a, b) => b.at - a.at)
    .map(row => row.metrics['decodeTokensPerSecond'])
    .filter((value): value is number => value !== undefined && Number.isFinite(value) && value > 0)
    .slice(0, 20)
  return values.length === 0 ? undefined : { mean: values.reduce((sum, value) => sum + value, 0) / values.length, count: values.length }
}
export type Recommendation = 'nativeShort' | 'workingShort' | 'memoryPressure' | 'candidate' | 'publishedCandidate' | 'review'
/** Advisory recommendation, never a claim of benchmarked reasoning or Hearth support. */
export function modelRecommendation(
  evidence: ModelEvidence, target: number, hardware: HardwareInventorySnapshot | undefined,
): Recommendation {
  if (valid(evidence.native) && evidence.native < target) return 'nativeShort'
  if (valid(evidence.operational) && evidence.operational < target) return 'workingShort'
  const fit = modelHardwareFit(evidence, hardware)
  if (fit === 'pressure') return 'memoryPressure'
  if (valid(evidence.native) && evidence.native >= target && evidence.tools === true && fit === 'estimated'
    && valid(evidence.operational) && evidence.operational >= target) return 'candidate'
  if (valid(evidence.native) && evidence.native >= target && evidence.tools === true) return 'publishedCandidate'
  return 'review'
}
export function matchesModelFilters(
  evidence: ModelEvidence, filters: ModelFilters, hardware: HardwareInventorySnapshot | undefined,
): boolean {
  return (filters.minimum === 0 || (valid(evidence.native) && evidence.native >= filters.minimum))
    && (filters.architecture === 'all' || (filters.architecture === 'unknown'
      ? (evidence.architectures?.length ?? 0) === 0 : evidence.architectures?.includes(filters.architecture) === true))
    && (!filters.tools || evidence.tools === true)
    && (!filters.hardware || modelHardwareFit(evidence, hardware) === 'estimated')
}
/** Rank by context fit, then tools and RAM evidence. Never infer intelligence from size. */
export function modelRank(evidence: ModelEvidence, target: number, hardware: HardwareInventorySnapshot | undefined): number {
  const native = valid(evidence.native) ? evidence.native >= target ? 8 : -8 : 0
  const operational = valid(evidence.operational) ? evidence.operational >= target ? 4 : -4 : 0
  const fit = modelHardwareFit(evidence, hardware)
  const placement = modelPlacementHint(evidence, hardware)
  return native + operational + (evidence.tools === true ? 2 : 0) + (fit === 'estimated' ? 2 : fit === 'pressure' ? -6 : 0)
    + (placement === 'gpuWeights' ? 2 : placement === 'hybridWeights' ? 1 : 0)
}
