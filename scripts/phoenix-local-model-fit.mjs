// Pure advisory preflight. All memory and storage inputs are bytes; no I/O or downloads.
// KV and workspace estimates must come from the selected architecture and engine.
export function estimateLocalModelFit(model, hardware, policy) {
  const isBytes = value => Number.isSafeInteger(value) && value >= 0
  const positive = value => Number.isSafeInteger(value) && value > 0
  const unknown = reason => ({ status: 'unknown', reason })
  if (!model || !hardware || !policy) return unknown('missing-input')
  if (![model.weightBytes, model.kvBytesPerToken, model.nativeContext, policy.contextTokens].every(positive)) return unknown('missing-or-invalid-model-metadata')
  if (policy.contextTokens > model.nativeContext) return { status: 'incompatible', reason: 'native-context-limit' }
  if (![hardware.freeRamBytes, hardware.freeVramBytes, hardware.freeDiskBytes, policy.hostReserveBytes, policy.gpuReserveBytes, policy.hostWorkspaceBytes, policy.gpuWorkspaceBytes, policy.additionalDiskBytes].every(isBytes)) return unknown('missing-or-invalid-resource-budget')
  if (hardware.freeRamBytes < policy.hostReserveBytes + policy.hostWorkspaceBytes) return { status: 'incompatible', reason: 'host-headroom' }
  if (hardware.freeDiskBytes < policy.additionalDiskBytes) return { status: 'incompatible', reason: 'disk-headroom' }
  const kvBytes = model.kvBytesPerToken * policy.contextTokens
  const totalBytes = model.weightBytes + kvBytes
  if (!Number.isSafeInteger(totalBytes)) return unknown('overflow')
  const hostBytes = hardware.freeRamBytes - policy.hostReserveBytes - policy.hostWorkspaceBytes
  const gpuBytes = Math.max(0, hardware.freeVramBytes - policy.gpuReserveBytes - policy.gpuWorkspaceBytes)
  if (policy.gpuSupported === true && totalBytes <= gpuBytes) return { status: 'estimated', placement: 'gpu', totalBytes, kvBytes, contextTokens: policy.contextTokens }
  if (policy.cpuSupported === true && totalBytes <= hostBytes) return { status: 'estimated', placement: 'cpu', totalBytes, kvBytes, contextTokens: policy.contextTokens }
  if (policy.gpuSupported === true && policy.hybridSupported === true && gpuBytes > 0 && hostBytes > 0 && totalBytes <= gpuBytes + hostBytes) return { status: 'experimental', placement: 'hybrid', reason: 'requires-layer-placement-validation', totalBytes, kvBytes, contextTokens: policy.contextTokens }
  if (policy.gpuSupported !== false && policy.gpuSupported !== true || policy.cpuSupported !== false && policy.cpuSupported !== true || policy.hybridSupported !== false && policy.hybridSupported !== true) return unknown('engine-capability-unverified')
  return { status: 'incompatible', reason: 'no-supported-placement-within-budget' }
}

/** Evaluate exact artifacts, not parameter-count classes. Candidate policies
 * must be supplied by trusted engine adapters; this is not a benchmark.
 * The ceiling is conditional on current free resources and the supplied policy.
 */
export function recommendLocalModels(catalog, hardware, request) {
  const validString = value => typeof value === 'string' && value.length > 0 && value.length <= 512
  const positive = value => Number.isSafeInteger(value) && value > 0
  if (!Array.isArray(catalog) || catalog.length > 2048 || !positive(request?.contextTokens)
    || !Array.isArray(request.requiredCapabilities) || !request.requiredCapabilities.every(validString)) return { status: 'invalid-input' }
  const seen = new Set()
  const rows = []
  for (const candidate of catalog) {
    if (!validString(candidate?.engine) || !validString(candidate.id) || !validString(candidate.revision)) return { status: 'invalid-catalog' }
    const identity = JSON.stringify([candidate.engine, candidate.id])
    if (seen.has(identity)) return { status: 'invalid-catalog' }
    seen.add(identity)
    const info = { engine: candidate.engine, id: candidate.id, revision: candidate.revision,
      parameterCount: positive(candidate.parameterCount) ? candidate.parameterCount : null,
      quantization: validString(candidate.quantization) ? candidate.quantization : null }
    if (!Array.isArray(candidate.capabilities) || !candidate.capabilities.every(validString)) {
      rows.push({ ...info, status: 'unknown', reason: 'capabilities-unverified' }); continue
    }
    if (!request.requiredCapabilities.every(capability => candidate.capabilities.includes(capability))) {
      rows.push({ ...info, status: 'incompatible', reason: 'capability-mismatch' }); continue
    }
    const model = candidate.model
    const policy = candidate.policy
    const evaluate = contextTokens => estimateLocalModelFit(model, hardware, { ...policy, contextTokens })
    const fit = evaluate(request.contextTokens)
    const ceiling = accept => {
      if (!positive(model?.nativeContext)) return null
      let lo = 0, hi = model.nativeContext
      while (lo < hi) {
        const mid = lo + Math.ceil((hi - lo) / 2)
        if (accept(evaluate(mid).status)) lo = mid
        else hi = mid - 1
      }
      return lo || null
    }
    // Separately expose possible hybrid fits; they are never certified GPU/CPU placements.
    rows.push({ ...info, ...fit,
      estimatedContextCeiling: ceiling(status => status === 'estimated'),
      potentialContextCeiling: ceiling(status => status === 'estimated' || status === 'experimental') })
  }
  const rank = { estimated: 0, experimental: 1, unknown: 2, incompatible: 3 }
  rows.sort((a, b) => rank[a.status] - rank[b.status]
    || (b.estimatedContextCeiling ?? 0) - (a.estimatedContextCeiling ?? 0)
    || a.engine.localeCompare(b.engine) || a.id.localeCompare(b.id))
  const largest = status => Math.max(0, ...rows.filter(row => row.status === status).map(row => row.parameterCount ?? 0)) || null
  return { status: 'advisory', requestedContext: request.contextTokens,
    largestEstimatedParameterCount: largest('estimated'), largestExperimentalParameterCount: largest('experimental'), candidates: rows }
}

/** Compare normalized snapshots from catalog adapters. Revision changes are
 * discovery signals, not permission to download, replace or execute weights.
 */
export function compareLocalModelCatalogs(previous, current) {
  const index = rows => {
    if (!Array.isArray(rows) || rows.length > 2048) return null
    const result = new Map()
    for (const row of rows) {
      if (!row || !['engine', 'id', 'revision'].every(key => typeof row[key] === 'string' && row[key].length > 0 && row[key].length <= 512)) return null
      const key = JSON.stringify([row.engine, row.id])
      if (result.has(key)) return null
      result.set(key, { engine: row.engine, id: row.id, revision: row.revision })
    }
    return result
  }
  const before = index(previous), after = index(current)
  if (!before || !after) return { status: 'invalid-catalog' }
  const added = [], updated = [], removed = []
  for (const [key, row] of after) {
    const old = before.get(key)
    if (!old) added.push(row)
    else if (old.revision !== row.revision) updated.push({ ...row, previousRevision: old.revision })
  }
  for (const [key, row] of before) if (!after.has(key)) removed.push(row)
  return { status: 'compared', added, updated, removed }
}
