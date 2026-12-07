import type { LocalModelCatalogEntry } from './types.js'

const GiB = 1024 ** 3

/** Plan request resources without pretending that RAM, VRAM and SSD are interchangeable.
 * Ollama owns device placement; never force num_gpu based on resident VRAM.
 * @param model - Selected model and measured residency, when available.
 * @param requiredTokens - Complete request budget, including output and framing.
 * @param freeRamBytes - Fresh OS memory measurement.
 * @param totalRamBytes - Physical host memory.
 * @returns A bounded context and residency policy for the selected backend.
 */
export function planLocalOllamaResources(
  model: LocalModelCatalogEntry,
  requiredTokens: number,
  freeRamBytes: number,
  totalRamBytes: number,
): { contextTokens: number; keepAlive: string } {
  const ceiling = model.contextWindow
  const minimum = Math.min(ceiling, Math.max(Math.min(4096, ceiling), Math.ceil(requiredTokens / 4096) * 4096))
  const free = Number.isFinite(freeRamBytes) ? Math.max(0, freeRamBytes) : 0
  const total = Number.isFinite(totalRamBytes) ? Math.max(0, totalRamBytes) : 0
  const pressure = free < Math.max(2 * GiB, total * 0.08)
  const moderate = free < Math.max(4 * GiB, total * 0.15)
  const resident = model.residentContextWindow
  // Reusing a measured allocation avoids reloading the already resident model.
  const reuse = Number.isSafeInteger(resident) && resident !== undefined
    && resident >= minimum && resident <= ceiling
    && (model.residentBytes ?? 0) > 0
  return {
    contextTokens: !pressure && model.preferredContextWindow !== undefined
      ? Math.max(minimum, Math.min(ceiling, model.preferredContextWindow))
      : reuse ? resident : minimum,
    keepAlive: pressure ? '2m' : moderate ? '10m' : '30m',
  }
}

/** Extend an Ollama admission using measured dedicated GPU memory, not a sum
 * of unrelated memory pools. Ollama still owns device placement and allocation.
 * @param cpuContext - Existing RAM/residency-based admission.
 * @param nativeContext - Model-reported architecture maximum.
 * @param weights - Exact installed model artifact bytes.
 * @param freeRam - OS free host memory.
 * @param freeGpuBytes - Independent NVIDIA device free-memory measurements.
 * @param resident - Exact model's Ollama residency observation.
 * @param kvBytesPerToken - Model-specific conservative KV estimate.
 * @returns Bounded context candidate, not a claim of actual allocation.
 */
export function admitOllamaGpuContext(
  cpuContext: number, nativeContext: number | undefined, weights: number, freeRam: number,
  freeGpuBytes: readonly number[], resident: Pick<LocalModelCatalogEntry, 'residentBytes' | 'residentVramBytes' | 'residentContextWindow'> | undefined,
  kvBytesPerToken?: number,
): number {
  if (nativeContext === undefined || !Number.isSafeInteger(nativeContext) || nativeContext <= 0
    || !Number.isFinite(freeRam) || freeRam < 2 * GiB
    || !Number.isFinite(weights) || weights <= 0
    || freeGpuBytes.length === 0 || freeGpuBytes.some(bytes => !Number.isFinite(bytes) || bytes < 0)) return cpuContext
  const perToken = kvBytesPerToken !== undefined && Number.isFinite(kvBytesPerToken) && kvBytesPerToken > 0
    ? Math.max(32_768, kvBytesPerToken) : 512 * 1024
  // Use only a single device's free VRAM; never add VRAM to free RAM.
  const gpu = Math.max(...freeGpuBytes)
  const reserve = Math.max(GiB, Math.ceil(gpu * 0.15))
  const cold = Math.floor(Math.max(0, gpu - reserve - Math.ceil(weights * 1.15) - GiB) / perToken / 4096) * 4096
  const loaded = resident?.residentContextWindow
  // Only a single measured NVIDIA device plus wholly GPU-resident weights can
  // justify incremental growth without charging the weights twice.
  const increment = freeGpuBytes.length === 1 && loaded !== undefined && Number.isSafeInteger(loaded) && loaded > 0
    && (resident?.residentBytes ?? 0) > 0 && resident?.residentVramBytes === resident?.residentBytes
    ? loaded + Math.floor(Math.max(0, gpu - reserve) / perToken / 4096) * 4096 : 0
  return Math.max(cpuContext, Math.min(nativeContext, Math.max(cold, increment)))
}

/** Admit an Ollama context using the measured allocation and available RAM.
 * Already resident weights are accounted for by the OS free-memory reading.
 * With known KV geometry, only additional context consumes that headroom.
 * @param coldContext - Context affordable on a cold load.
 * @param nativeContext - Known model architecture limit, if available.
 * @param resident - Existing measured allocation from the same exact tag.
 * @param freeRamBytes - Fresh OS memory measurement.
 * @param totalRamBytes - Physical host memory.
 * @param kvBytesPerToken - Estimated model KV bytes per token, when known.
 * @returns Effective context cap for the current model.
 */
export function retainResidentContext(
  coldContext: number,
  nativeContext: number | undefined,
  resident: Pick<LocalModelCatalogEntry, 'residentBytes' | 'residentContextWindow'> | undefined,
  freeRamBytes: number,
  totalRamBytes: number,
  kvBytesPerToken?: number,
): number {
  if (!resident || nativeContext === undefined || !Number.isSafeInteger(nativeContext)
    || nativeContext <= 0 || !Number.isFinite(freeRamBytes) || !Number.isFinite(totalRamBytes)) return coldContext
  const window = resident.residentContextWindow
  if (window === undefined || !Number.isSafeInteger(window) || window <= 0
    || (resident.residentBytes ?? 0) <= 0) return coldContext
  const perToken = kvBytesPerToken !== undefined && Number.isFinite(kvBytesPerToken) && kvBytesPerToken > 0
    ? Math.max(32_768, kvBytesPerToken)
    : undefined
  const reserve = Math.max(2 * GiB, totalRamBytes * 0.08, freeRamBytes * 0.25)
  const headroom = Math.max(0, freeRamBytes - reserve)
  const growth = perToken === undefined ? 0 : Math.floor(headroom / perToken / 4096) * 4096
  return Math.max(coldContext, Math.min(nativeContext, window + growth))
}

/** Extend a measured CPU-only allocation by incremental KV cost instead of
 * charging its already resident weights a second time. Unknown geometry is
 * never interpreted as free capacity; the same live RAM reserve still applies.
 * @param model - Exact selected Ollama catalog and resident observation.
 * @param free - Fresh available RAM in bytes.
 * @param total - Total physical host RAM in bytes.
 * @returns Additional admitted window, or zero when evidence is insufficient.
 */
export function admitMeasuredCpuGrowth(model: LocalModelCatalogEntry, free: number, total: number): number {
  if (model.backend !== 'ollama' || model.residentVramBytes !== 0
    || !Number.isFinite(free) || !Number.isFinite(total) || total <= 0
    || !Number.isSafeInteger(model.residentContextWindow) || !Number.isSafeInteger(model.nativeContextWindow)
    || !Number.isFinite(model.residentBytes) || (model.residentBytes ?? 0) <= 0
    || !Number.isFinite(model.kvBytesPerToken) || (model.kvBytesPerToken ?? 0) <= 0) return 0
  const resident = model.residentContextWindow ?? 0
  const native = model.nativeContextWindow ?? 0
  if (resident < 4096 || resident > native) return 0
  const reserve = Math.max(2 * GiB, total * 0.08, free * 0.25)
  if (free < reserve) return 0
  const perToken = Math.max(32768, model.kvBytesPerToken ?? 0)
  const growth = Math.floor(Math.max(0, free - reserve - 256 * 1024 ** 2) / perToken / 4096) * 4096
  return Math.min(native, resident + growth)
}

/** Physical RAM required to load the selected artifact at its initial context.
 * @param model - Exact installed model and any verified CPU allocation.
 * @param free - Available physical host memory in bytes.
 * @param total - Total physical host memory in bytes.
 * @returns The startup allocation and headroom in bytes.
 */
export function ollamaBootstrapRequiredBytes(model: LocalModelCatalogEntry, free: number, total: number): number {
  if (model.verifiedBootstrapBytes !== undefined) {
    return Math.ceil(Math.max(2 * GiB, total * 0.08) + model.verifiedBootstrapBytes + 128 * 1024 ** 2)
  }
  return Math.ceil(Math.max(2 * GiB, total * 0.08, free * 0.25) + model.sizeBytes * 1.15 + 1_000_000_000)
}

/** Allow one small cold-start probe only if estimated weights, startup margin
 * and the existing host reserve all fit. A probe is not a large-context grant.
 * @param model - Exact installed model metadata.
 * @param free - Available host RAM in bytes.
 * @param total - Total physical host RAM in bytes.
 * @returns Whether a 4096-token bootstrap may be attempted.
 */
export function canBootstrapOllamaContext(model: LocalModelCatalogEntry, free: number, total: number): boolean {
  if (model.backend !== 'ollama' || (model.nativeContextWindow ?? 0) < 4096
    || model.residentContextWindow !== undefined || model.residentBytes !== undefined
    || !Number.isFinite(model.sizeBytes) || model.sizeBytes <= 0
    || !Number.isFinite(free) || !Number.isFinite(total) || total <= 0 || free > total) return false
  return free >= ollamaBootstrapRequiredBytes(model, free, total)
}
