import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { estimateLocalModelFit } from './phoenix-local-model-fit.mjs'
import { probeLocalHardware } from './phoenix-local-hardware.mjs'

/** Evaluate exact variants against observed capacity, without loading or downloading weights. */
export function evaluateLocalCatalog(variants, hardware, policy) {
  if (!Array.isArray(variants) || variants.length > 500 || !hardware || !policy) throw new Error('Invalid preflight input')
  const seen = new Set()
  const entries = []
  for (const variant of variants) {
    if (!variant || typeof variant.id !== 'string' || !variant.id || seen.has(variant.id)) throw new Error('Invalid or duplicate variant identity')
    seen.add(variant.id)
    const parameters = Number.isSafeInteger(variant.parameters) && variant.parameters > 0 ? variant.parameters : null
    const devices = Array.isArray(hardware.gpus) && hardware.gpuStatus === 'observed' ? hardware.gpus : []
    const results = devices.map(device => ({
      deviceId: device.id,
      ...estimateLocalModelFit(variant, { ...hardware, freeVramBytes: device.freeVramBytes }, {
        ...policy, ...variant.policy,
        // A catalog may not override the user's context or safety reserves.
        contextTokens: policy.contextTokens, hostReserveBytes: policy.hostReserveBytes,
        gpuReserveBytes: policy.gpuReserveBytes,
      }),
    }))
    const cpu = estimateLocalModelFit(variant, { ...hardware, freeVramBytes: 0 }, {
      ...policy, ...variant.policy, contextTokens: policy.contextTokens,
      hostReserveBytes: policy.hostReserveBytes, gpuReserveBytes: policy.gpuReserveBytes,
      gpuSupported: false, hybridSupported: false,
    })
    const gpuFit = results.find(result => result.status === 'estimated' && result.placement === 'gpu')
    const hybridFit = results.find(result => result.status === 'experimental')
    const fit = gpuFit ?? (cpu.status === 'estimated' ? cpu : hybridFit)
      ?? (hardware.gpuStatus !== 'observed' && variant.policy?.gpuSupported !== false
        ? { status: 'unknown', reason: 'gpu-capacity-unobserved' } : cpu)
    entries.push({ id: variant.id, parameters, fit, deviceResults: results })
  }
  const largest = status => entries.filter(entry => entry.fit.status === status && entry.parameters !== null)
    .reduce((max, entry) => Math.max(max, entry.parameters), 0) || null
  return { schema: 1, observedAt: hardware.observedAt, contextTokens: policy.contextTokens,
    largestEstimatedParameters: largest('estimated'), largestExperimentalParameters: largest('experimental'),
    entries, certification: 'not-benchmarked' }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [file, diskPath, nvidiaExecutable] = process.argv.slice(2)
  try {
    if (!file) throw new Error('Usage: node scripts/phoenix-local-preflight.mjs <metadata.json> [diskPath] [trusted-nvidia-smi-path]')
    const input = JSON.parse(await readFile(file, 'utf8'))
    const hardware = await probeLocalHardware({ diskPath, nvidiaExecutable })
    console.log(JSON.stringify(evaluateLocalCatalog(input.variants, hardware, input.policy), null, 2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Preflight failed')
    process.exitCode = 1
  }
}
