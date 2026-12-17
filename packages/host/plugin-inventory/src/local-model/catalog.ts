import type { LocalModelCatalogEntry, LocalRuntimeManifest } from './types.js'

/** Qwen3.5 2B upstream native context, as published by Qwen and Ollama. */
export const QWEN_35_2B_NATIVE_CONTEXT_WINDOW = 262_144

/** Conservative default for a laptop until the actual available memory is known. */
export const DEFAULT_QWEN_35_2B_RUNTIME_CONTEXT_WINDOW = 16_384

/**
 * Resolve the operational Ollama context from the Phoenix Host environment.
 *
 * Native capacity and the RAM-allocated runtime context are different.
 * The override intentionally never enables >256K/YaRN, which needs a separate
 * compatible engine/configuration rather than a larger num_ctx alone.
 * Invalid values fall back to the safe default.
 */
export function resolveQwen35RuntimeContextWindow(
  configured: string | undefined = process.env['PHOENIX_LOCAL_CONTEXT_TOKENS'],
): number {
  if (configured === undefined || !/^\d+$/.test(configured.trim())) {
    return DEFAULT_QWEN_35_2B_RUNTIME_CONTEXT_WINDOW
  }
  const requested = Number(configured.trim())
  return Number.isSafeInteger(requested)
    && requested >= 4_096 && requested <= QWEN_35_2B_NATIVE_CONTEXT_WINDOW
    ? requested
    : DEFAULT_QWEN_35_2B_RUNTIME_CONTEXT_WINDOW
}

/**
 * Small CPU-first Ollama model already installed by the user.
 * Phoenix connects to the existing local Ollama service; it must never
 * re-download the model or delete it when the user disconnects Phoenix.
 */
const QWEN_35_2B_OLLAMA: LocalModelCatalogEntry = Object.freeze({
  id: 'qwen3.5-2b-ollama-q4-k-m',
  displayName: 'Qwen 3.5 2B Q4_K_M · Ollama',
  backend: 'ollama',
  ollamaModel: 'qwen3.5:2b-q4_K_M',
  sizeBytes: 2_000_000_000,
  estimatedRamBytes: 3_500_000_000,
  // Advertise the actual allocated context to pi-ai so context fitting and
  // Ollama's num_ctx use one number; never promise 262K without allocating it.
  contextWindow: resolveQwen35RuntimeContextWindow(),
  nativeContextWindow: QWEN_35_2B_NATIVE_CONTEXT_WINDOW,
  // Qwen's old 256-token default truncated otherwise healthy normal replies.
  // Local streaming may complete one extra pass; hosted providers are unchanged.
  maxTokens: 768,
  recommended: true,
})

const GEMMA_4_E2B_IT_Q4_0: LocalModelCatalogEntry = Object.freeze({
  id: 'gemma-4-e2b-it-q4-0',
  displayName: 'Gemma 4 E2B-it Q4_0',
  backend: 'llama-server',
  modelFileName: 'gemma-4-E2B-it-Q4_0.gguf',
  sourceUrl: 'https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF/resolve/64ef033dc9f85a88f88e70cceb0a7457366bea64/gemma-4-E2B-it-Q4_0.gguf?download=true',
  sha256: '8e30dff3ac4c8434c49a7036fa15564bdbb6044e42bf04550bf1a096ad7e6a52',
  sizeBytes: 2_841_481_184,
  estimatedRamBytes: 6_000_000_000,
  contextWindow: 131_072,
  maxTokens: 2_048,
  recommended: false,
})

const QWEN_35_4B_Q4_K_M: LocalModelCatalogEntry = Object.freeze({
  id: 'qwen3.5-4b-q4-k-m',
  displayName: 'Qwen3.5-4B Q4_K_M',
  backend: 'llama-server',
  modelFileName: 'Qwen_Qwen3.5-4B-Q4_K_M.gguf',
  sourceUrl: 'https://huggingface.co/bartowski/Qwen_Qwen3.5-4B-GGUF/resolve/ba06320255db2dbec194dad738d066be90dabf29/Qwen_Qwen3.5-4B-Q4_K_M.gguf?download=true',
  sha256: '13c16f426047e2de38cd075bdade4a7bcbc8c774384876f677740cda65f8a983',
  sizeBytes: 3_013_027_808,
  estimatedRamBytes: 8_500_000_000,
  contextWindow: 262_144,
  maxTokens: 2_048,
  recommended: false,
})

const WINDOWS_X64_LLAMA_CPP: LocalRuntimeManifest = Object.freeze({
  version: 'b10964',
  archiveName: 'llama-b10964-bin-win-cpu-x64.zip',
  sourceUrl: 'https://github.com/ggml-org/llama.cpp/releases/download/b10964/llama-b10964-bin-win-cpu-x64.zip',
  sha256: '917f39c076402c421224824607397af20f53625a60defc20e8dd22446bf4c5d7',
  archiveSizeBytes: 18_427_629,
  executableRelativePath: 'llama-server.exe',
})

const LOCAL_MODEL_CATALOG: readonly LocalModelCatalogEntry[] = Object.freeze([
  QWEN_35_2B_OLLAMA,
  GEMMA_4_E2B_IT_Q4_0,
  QWEN_35_4B_Q4_K_M,
])

/** Live Ollama models are discovered through the loopback daemon, never
 * through a fabricated cloud list. This registry is private to the Host. */
export interface OllamaDiscoveredModel {
  tag: string
  sizeBytes: number
  estimatedRamBytes: number
  contextWindow: number
  nativeContextWindow?: number
  kvBytesPerToken?: number
  residentBytes?: number
  residentVramBytes?: number
  residentContextWindow?: number
  capabilities?: string[]
  quantization?: string
  parameterSize?: string
  maxTokens: number
}

const ollamaDiscovered = new Map<string, LocalModelCatalogEntry>()
const strataDiscovered = new Map<string, LocalModelCatalogEntry>()
const rustingStrataDiscovered = new Map<string, LocalModelCatalogEntry>()

/** Replace the verified RustingStrata inventory.
 * @param models - Entries from the host's local artifact probe.
 * @returns The installed RustingStrata profile IDs.
 */
export function synchronizeRustingStrataCatalog(models: LocalModelCatalogEntry[]): string[] {
  rustingStrataDiscovered.clear()
  for (const model of models) {
    if (model.backend === 'rustingstrata' && model.id === 'rustingstrata:' + model.rustingStrataId) {
      rustingStrataDiscovered.set(model.id, { ...model, recommended: false })
    }
  }
  return [...rustingStrataDiscovered.keys()]
}
export function synchronizeStrataCatalog(models: readonly LocalModelCatalogEntry[]): string[] {
  strataDiscovered.clear()
  for (const model of models) if (model.backend === 'strata') strataDiscovered.set(model.id,model)
  return [...strataDiscovered.keys()]
}

export function validOllamaTag(tag: string): boolean {
  return tag.length > 0 && tag.length <= 160
    && /^[a-zA-Z0-9][a-zA-Z0-9._-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._-]*)*(?::[a-zA-Z0-9][a-zA-Z0-9._-]*)?$/u.test(tag)
}

/** Normalize the default tag and registry casing only for identity comparison.
 * @param tag - Valid Ollama model tag.
 * @returns Comparable model identity.
 */
export function comparableOllamaTag(tag: string): string {
  const normalized = tag.toLowerCase()
  return normalized.slice(normalized.lastIndexOf('/') + 1).includes(':') ? normalized : normalized + ':latest'
}

export function registerOllamaCandidate(tag: string, metadata?: OllamaDiscoveredModel): LocalModelCatalogEntry {
  if (!validOllamaTag(tag)) throw new Error('Invalid local Ollama model tag')
  const existing = LOCAL_MODEL_CATALOG.find(entry => entry.backend === 'ollama' && comparableOllamaTag(entry.ollamaModel) === comparableOllamaTag(tag))
  const id = existing?.id ?? `ollama:${tag}`
  const previous = ollamaDiscovered.get(id)
  const capacity = metadata?.contextWindow ?? previous?.contextWindow ?? existing?.contextWindow ?? 4_096
  const entry: LocalModelCatalogEntry = {
    id, displayName: existing?.displayName ?? `${tag} · Ollama`,
    backend: 'ollama', ollamaModel: tag,
    sizeBytes: metadata?.sizeBytes ?? previous?.sizeBytes ?? existing?.sizeBytes ?? 0,
    estimatedRamBytes: metadata?.estimatedRamBytes ?? previous?.estimatedRamBytes ?? existing?.estimatedRamBytes ?? 0,
    contextWindow: capacity,
    ...(metadata?.kvBytesPerToken === undefined ? {} : { kvBytesPerToken: metadata.kvBytesPerToken }),
    ...(metadata?.residentBytes === undefined ? {} : { residentBytes: metadata.residentBytes }),
    ...(metadata?.residentVramBytes === undefined ? {} : { residentVramBytes: metadata.residentVramBytes }),
    ...(metadata?.residentContextWindow === undefined ? {} : { residentContextWindow: metadata.residentContextWindow }),
    ...(metadata?.nativeContextWindow === undefined
      ? previous?.nativeContextWindow === undefined
        ? existing?.nativeContextWindow === undefined ? {} : { nativeContextWindow: existing.nativeContextWindow }
        : { nativeContextWindow: previous.nativeContextWindow }
      : { nativeContextWindow: metadata.nativeContextWindow }),
    ...(metadata?.capabilities === undefined ? {} : { capabilities: metadata.capabilities }),
    ...(metadata?.quantization === undefined ? {} : { quantization: metadata.quantization }),
    ...(metadata?.parameterSize === undefined ? {} : { parameterSize: metadata.parameterSize }),
    maxTokens: metadata?.maxTokens ?? previous?.maxTokens ?? existing?.maxTokens ?? 512,
    recommended: existing?.recommended ?? false,
  }
  ollamaDiscovered.set(id, entry)
  return entry
}

/** A refresh also evicts models physically removed outside PHOENIX. */
export function synchronizeOllamaCatalog(models: readonly OllamaDiscoveredModel[]): string[] {
  const active = new Set<string>()
  const installed: string[] = []
  for (const metadata of models.slice(0, 128)) {
    if (!validOllamaTag(metadata.tag)) continue
    const entry = registerOllamaCandidate(metadata.tag, metadata)
    active.add(entry.id)
    installed.push(entry.id)
  }
  for (const id of ollamaDiscovered.keys()) {
    if (!active.has(id)) ollamaDiscovered.delete(id)
  }
  return installed
}

export function forgetOllamaCandidate(modelId: string): void {
  ollamaDiscovered.delete(modelId)
}

/** Stable id of the model Phoenix Local selects on first use. */
export const DEFAULT_LOCAL_MODEL_ID = QWEN_35_2B_OLLAMA.id

/**
 * Return Phoenix's immutable catalog of supported local models.
 * @returns The supported Phoenix Local model catalog.
 */
export function getLocalModelCatalog(): readonly LocalModelCatalogEntry[] {
  return [...strataDiscovered.values(), ...rustingStrataDiscovered.values(),
    ...LOCAL_MODEL_CATALOG.map(model => ollamaDiscovered.get(model.id) ?? model),
    ...[...ollamaDiscovered.values()].filter(model => !LOCAL_MODEL_CATALOG.some(staticModel => staticModel.id === model.id))]
}

/**
 * Resolve one local-model catalog entry by id.
 * @param modelId - Stable Phoenix Local model identifier.
 * @returns The matching catalog entry, when supported.
 */
export function getLocalModel(modelId: string): LocalModelCatalogEntry | undefined {
  return strataDiscovered.get(modelId) ?? rustingStrataDiscovered.get(modelId) ?? ollamaDiscovered.get(modelId)
    ?? LOCAL_MODEL_CATALOG.find(entry => entry.id === modelId)
}

/**
 * Return the pinned llama.cpp runtime manifest for a verified target.
 * @param platform - Node platform identifier.
 * @param arch - Node architecture identifier.
 * @returns The verified runtime manifest for the target, when supported.
 */
export function getRuntimeManifest(platform: string, arch: string): LocalRuntimeManifest | undefined {
  if (platform === 'win32' && arch === 'x64') return WINDOWS_X64_LLAMA_CPP
  return undefined
}

/** Estimate FP16 attention KV bytes/token with allocator headroom from the exact
 * model architecture. This is a conservative RAM estimate, not measured VRAM.
 * @param info - Ollama model_info metadata.
 * @returns Estimated bytes per token, or undefined for incomplete geometry.
 */
export function estimateLocalKvBytesPerToken(info: Record<string, unknown>): number | undefined {
  const arch = info['general.architecture']
  if (typeof arch !== 'string' || !arch) return undefined
  const integer = (key: string): number | undefined => {
    const v = info[arch + '.' + key]
    return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : undefined
  }
  const layers = integer('block_count')
  // Hybrid GGUF metadata can expose per-layer counts rather than scalars.
  // Taking the maximum positive count is conservative; never treat an empty
  // or malformed array as evidence of a smaller cache.
  const headCount = (key: string): number | undefined => {
    const raw = info[arch + '.' + key]
    if (!Array.isArray(raw)) return integer(key)
    if (layers === undefined || raw.length !== layers || raw.length > 1024
      || !raw.every(value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)) return undefined
    const count = Math.max(...raw as number[])
    return count > 0 ? count : undefined
  }
  const heads = headCount('attention.head_count')
  const rawKvHeads = info[arch + '.attention.head_count_kv']
  const kvHeads = rawKvHeads === undefined ? heads : headCount('attention.head_count_kv')
  const embedding = integer('embedding_length')
  const inferred = embedding !== undefined && heads !== undefined && embedding % heads === 0 ? embedding / heads : undefined
  const key = integer('attention.key_length') ?? inferred
  const value = integer('attention.value_length') ?? inferred
  if (layers === undefined || heads === undefined || kvHeads === undefined || kvHeads > heads
    || key === undefined || value === undefined) return undefined
  // Only apply hybrid savings when the exact architecture and interval are known.
  const interval = integer('full_attention_interval')
  const hybrid = arch === 'qwen35' && interval !== undefined && interval <= layers
  const attentionLayers = hybrid ? Math.ceil(layers / interval) : layers
  const estimate = Math.ceil(attentionLayers * kvHeads * (key + value) * 2 * (hybrid ? 1.5 : 1.25))
  return Number.isSafeInteger(estimate) ? Math.max(hybrid ? 32_768 : 65_536, estimate) : undefined
}

/** Compute the effective window from model metadata and RAM, not a fixed 16K
 * ceiling. Unknown geometry uses the previous cautious tiers.
 * @param native - Native model context capacity.
 * @param free - OS-reported available memory in bytes.
 * @param weights - Model artifact size in bytes.
 * @param kv - Estimated KV bytes per token.
 * @returns Operational window, bounded by native capacity.
 */
export function resolveAdaptiveLocalContext(native: number | undefined, free: number, weights: number, kv?: number): number {
  const limit = native !== undefined && Number.isSafeInteger(native) && native > 0 ? native : 4_096
  const memory = Number.isFinite(free) ? Math.max(0, free) : 0
  const fallback = memory < 4_000_000_000 ? 4_096 : memory < 8_000_000_000 ? 8_192 : 16_384
  if (!Number.isFinite(weights) || weights <= 0 || native === undefined) return Math.min(limit, fallback)
  // Known native capacity and weights may grow even without complete geometry.
  const perToken = kv !== undefined && Number.isFinite(kv) && kv > 0 ? Math.max(32_768, kv) : 512 * 1024
  const reserve = Math.max(2_000_000_000, Math.ceil(memory * 0.25))
  const available = Math.max(0, memory - reserve - Math.ceil(weights * 1.15) - 1_000_000_000)
  const tokens = Math.floor(available / perToken / 4_096) * 4_096
  return Math.min(limit, Math.max(4_096, tokens))
}

/** Parse measured Ollama resident memory without confusing it with GPU capacity.
 * @param payload - Native /api/ps response.
 * @returns Exact model-tag observations, omitting malformed measurements.
 */
export function parseOllamaResidency(payload: unknown): Map<string, Pick<OllamaDiscoveredModel, 'residentBytes' | 'residentVramBytes' | 'residentContextWindow'>> {
  const result = new Map<string, Pick<OllamaDiscoveredModel, 'residentBytes' | 'residentVramBytes' | 'residentContextWindow'>>()
  if (payload === null || typeof payload !== 'object') return result
  const rows = (payload as { models?: unknown }).models
  if (!Array.isArray(rows)) return result
  for (const row of rows.slice(0, 128)) {
    if (row === null || typeof row !== 'object') continue
    const { name, model, size, size_vram: vram, context_length: context } = row as Record<string, unknown>
    const tag = typeof name === 'string' ? name : model
    if (typeof tag !== 'string' || !validOllamaTag(tag)) continue
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0
      || typeof vram !== 'number' || !Number.isSafeInteger(vram) || vram < 0 || vram > size) continue
    result.set(comparableOllamaTag(tag), {
      residentBytes: size, residentVramBytes: vram,
      ...(typeof context === 'number' && Number.isSafeInteger(context) && context > 0 ? { residentContextWindow: context } : {}),
    })
  }
  return result
}
