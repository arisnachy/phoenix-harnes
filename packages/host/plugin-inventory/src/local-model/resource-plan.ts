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
  // Reuse a measured existing allocation instead of changing num_ctx on every
  // turn. Never enlarge beyond the current admission ceiling or under pressure.
  const reuse = !pressure && Number.isSafeInteger(resident) && resident !== undefined
    && resident >= minimum && resident <= ceiling
    && (model.residentBytes ?? 0) > 0
  return {
    contextTokens: reuse ? resident : minimum,
    keepAlive: pressure ? '2m' : moderate ? '10m' : '30m',
  }
}

/** Preserve a measured resident window when physical RAM still has headroom.
 * This does not count GPU memory as additional free RAM, nor predict a new
 * allocation based on compressed artifact size. New growth uses the normal
 * conservative cold-memory estimate.
 * @param coldContext - Context affordable on a cold load.
 * @param nativeContext - Known model architecture limit, if available.
 * @param resident - Existing measured allocation from the same exact tag.
 * @param freeRamBytes - Fresh OS memory measurement.
 * @param totalRamBytes - Physical host memory.
 * @returns Effective context cap for the current model.
 */
export function retainResidentContext(
  coldContext: number,
  nativeContext: number | undefined,
  resident: Pick<LocalModelCatalogEntry, 'residentBytes' | 'residentContextWindow'> | undefined,
  freeRamBytes: number,
  totalRamBytes: number,
): number {
  if (!resident || nativeContext === undefined || !Number.isSafeInteger(nativeContext)
    || nativeContext <= 0 || !Number.isFinite(freeRamBytes) || !Number.isFinite(totalRamBytes)
    || freeRamBytes < Math.max(2 * GiB, totalRamBytes * 0.08)) return coldContext
  const window = resident.residentContextWindow
  if (window === undefined || !Number.isSafeInteger(window) || window <= 0
    || (resident.residentBytes ?? 0) <= 0) return coldContext
  return Math.max(coldContext, Math.min(nativeContext, window))
}
