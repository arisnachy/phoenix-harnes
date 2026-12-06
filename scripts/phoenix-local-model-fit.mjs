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
