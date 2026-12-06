import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateLocalCatalog } from './phoenix-local-preflight.mjs'
const G = 1024 ** 3
const policy = { contextTokens: 4096, hostReserveBytes: 4*G, gpuReserveBytes: G, hostWorkspaceBytes: G, gpuWorkspaceBytes: G, additionalDiskBytes: 8*G, cpuSupported: true, gpuSupported: true, hybridSupported: true }
const hardware = { freeRamBytes: 20*G, freeDiskBytes: 100*G, gpuStatus: 'observed', gpus: [{ id: 'a', freeVramBytes: 10*G }, { id: 'b', freeVramBytes: 10*G }] }
const model = { id: 'exact', parameters: 14e9, weightBytes: 7*G, nativeContext: 32768, kvBytesPerToken: 131072 }
test('estimates fit and reports parameter capacity without inference', () => {
  const result = evaluateLocalCatalog([model], hardware, policy)
  assert.equal(result.largestEstimatedParameters, 14e9)
  assert.equal(result.entries[0].fit.placement, 'gpu')
  assert.equal(result.certification, 'not-benchmarked')
})
test('does not sum VRAM across separate cards', () => {
  const result = evaluateLocalCatalog([{ ...model, weightBytes: 15*G, policy: { cpuSupported: false, hybridSupported: false } }], hardware, policy)
  assert.equal(result.largestEstimatedParameters, null)
})
test('unknown GPU does not become a false incompatibility', () => {
  const result = evaluateLocalCatalog([{ ...model, weightBytes: 30*G }], { ...hardware, gpuStatus: 'unknown' }, policy)
  assert.equal(result.entries[0].fit.status, 'unknown')
})
test('invalid and duplicate identities fail closed', () => {
  assert.throws(() => evaluateLocalCatalog([model, model], hardware, policy))
  assert.throws(() => evaluateLocalCatalog(null, hardware, policy))
})
