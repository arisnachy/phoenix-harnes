import test from 'node:test'
import assert from 'node:assert/strict'
import { estimateLocalModelFit, recommendLocalModels, compareLocalModelCatalogs } from './phoenix-local-model-fit.mjs'

const fixtures = [
  [
    "gpu",
    {
      "weightBytes": 7516192768,
      "kvBytesPerToken": 131072,
      "nativeContext": 32768
    },
    {
      "freeRamBytes": 21474836480,
      "freeVramBytes": 11811160064,
      "freeDiskBytes": 107374182400
    },
    {
      "contextTokens": 4096,
      "hostReserveBytes": 4294967296,
      "gpuReserveBytes": 1073741824,
      "hostWorkspaceBytes": 1073741824,
      "gpuWorkspaceBytes": 1073741824,
      "additionalDiskBytes": 7516192768,
      "gpuSupported": true,
      "cpuSupported": true,
      "hybridSupported": true
    },
    "estimated",
    "gpu"
  ],
  [
    "cpu",
    {
      "weightBytes": 7516192768,
      "kvBytesPerToken": 131072,
      "nativeContext": 32768
    },
    {
      "freeRamBytes": 21474836480,
      "freeVramBytes": 0,
      "freeDiskBytes": 107374182400
    },
    {
      "contextTokens": 4096,
      "hostReserveBytes": 4294967296,
      "gpuReserveBytes": 1073741824,
      "hostWorkspaceBytes": 1073741824,
      "gpuWorkspaceBytes": 1073741824,
      "additionalDiskBytes": 7516192768,
      "gpuSupported": true,
      "cpuSupported": true,
      "hybridSupported": true
    },
    "estimated",
    "cpu"
  ],
  [
    "hybrid",
    {
      "weightBytes": 21474836480,
      "kvBytesPerToken": 131072,
      "nativeContext": 32768
    },
    {
      "freeRamBytes": 21474836480,
      "freeVramBytes": 11811160064,
      "freeDiskBytes": 107374182400
    },
    {
      "contextTokens": 4096,
      "hostReserveBytes": 4294967296,
      "gpuReserveBytes": 1073741824,
      "hostWorkspaceBytes": 1073741824,
      "gpuWorkspaceBytes": 1073741824,
      "additionalDiskBytes": 7516192768,
      "gpuSupported": true,
      "cpuSupported": true,
      "hybridSupported": true
    },
    "experimental",
    "hybrid"
  ],
  [
    "missing metadata",
    {
      "weightBytes": 7516192768,
      "kvBytesPerToken": 0,
      "nativeContext": 32768
    },
    {
      "freeRamBytes": 21474836480,
      "freeVramBytes": 11811160064,
      "freeDiskBytes": 107374182400
    },
    {
      "contextTokens": 4096,
      "hostReserveBytes": 4294967296,
      "gpuReserveBytes": 1073741824,
      "hostWorkspaceBytes": 1073741824,
      "gpuWorkspaceBytes": 1073741824,
      "additionalDiskBytes": 7516192768,
      "gpuSupported": true,
      "cpuSupported": true,
      "hybridSupported": true
    },
    "unknown",
    null
  ],
  [
    "disk",
    {
      "weightBytes": 7516192768,
      "kvBytesPerToken": 131072,
      "nativeContext": 32768
    },
    {
      "freeRamBytes": 21474836480,
      "freeVramBytes": 11811160064,
      "freeDiskBytes": 0
    },
    {
      "contextTokens": 4096,
      "hostReserveBytes": 4294967296,
      "gpuReserveBytes": 1073741824,
      "hostWorkspaceBytes": 1073741824,
      "gpuWorkspaceBytes": 1073741824,
      "additionalDiskBytes": 7516192768,
      "gpuSupported": true,
      "cpuSupported": true,
      "hybridSupported": true
    },
    "incompatible",
    null
  ],
  [
    "context",
    {
      "weightBytes": 7516192768,
      "kvBytesPerToken": 131072,
      "nativeContext": 32768
    },
    {
      "freeRamBytes": 21474836480,
      "freeVramBytes": 11811160064,
      "freeDiskBytes": 107374182400
    },
    {
      "contextTokens": 65536,
      "hostReserveBytes": 4294967296,
      "gpuReserveBytes": 1073741824,
      "hostWorkspaceBytes": 1073741824,
      "gpuWorkspaceBytes": 1073741824,
      "additionalDiskBytes": 7516192768,
      "gpuSupported": true,
      "cpuSupported": true,
      "hybridSupported": true
    },
    "incompatible",
    null
  ],
  [
    "host reserve",
    {
      "weightBytes": 7516192768,
      "kvBytesPerToken": 131072,
      "nativeContext": 32768
    },
    {
      "freeRamBytes": 1073741824,
      "freeVramBytes": 11811160064,
      "freeDiskBytes": 107374182400
    },
    {
      "contextTokens": 4096,
      "hostReserveBytes": 4294967296,
      "gpuReserveBytes": 1073741824,
      "hostWorkspaceBytes": 1073741824,
      "gpuWorkspaceBytes": 1073741824,
      "additionalDiskBytes": 7516192768,
      "gpuSupported": true,
      "cpuSupported": true,
      "hybridSupported": true
    },
    "incompatible",
    null
  ],
  [
    "no fit",
    {
      "weightBytes": 107374182400,
      "kvBytesPerToken": 131072,
      "nativeContext": 32768
    },
    {
      "freeRamBytes": 21474836480,
      "freeVramBytes": 11811160064,
      "freeDiskBytes": 107374182400
    },
    {
      "contextTokens": 4096,
      "hostReserveBytes": 4294967296,
      "gpuReserveBytes": 1073741824,
      "hostWorkspaceBytes": 1073741824,
      "gpuWorkspaceBytes": 1073741824,
      "additionalDiskBytes": 7516192768,
      "gpuSupported": true,
      "cpuSupported": true,
      "hybridSupported": true
    },
    "incompatible",
    null
  ],
  [
    "unknown engine",
    {
      "weightBytes": 7516192768,
      "kvBytesPerToken": 131072,
      "nativeContext": 32768
    },
    {
      "freeRamBytes": 21474836480,
      "freeVramBytes": 11811160064,
      "freeDiskBytes": 107374182400
    },
    {
      "contextTokens": 4096,
      "hostReserveBytes": 4294967296,
      "gpuReserveBytes": 1073741824,
      "hostWorkspaceBytes": 1073741824,
      "gpuWorkspaceBytes": 1073741824,
      "additionalDiskBytes": 7516192768,
      "cpuSupported": false,
      "hybridSupported": false
    },
    "unknown",
    null
  ]
]
for (const [name, model, hardware, policy, status, placement] of fixtures) {
  test(name, () => {
    const result = estimateLocalModelFit(model, hardware, policy)
    assert.equal(result.status, status)
    assert.equal(result.placement, placement ?? undefined)
  })
}

const GiB = 1024 ** 3
const recommendationHardware = { freeRamBytes: 14 * GiB, freeVramBytes: 0, freeDiskBytes: 100 * GiB }
const candidate = (id, parameters, weight, extra = {}) => ({
  engine: 'ollama', id, revision: 'fixture-v1', parameterCount: parameters, quantization: 'Q4',
  capabilities: ['chat', 'tools'], model: { weightBytes: weight, kvBytesPerToken: 65536, nativeContext: 131072 },
  policy: { hostReserveBytes: 3 * GiB, gpuReserveBytes: 0, hostWorkspaceBytes: GiB, gpuWorkspaceBytes: 0,
    additionalDiskBytes: weight, gpuSupported: false, cpuSupported: true, hybridSupported: false },
  ...extra,
})
test('recommendation uses exact artifact and context, not parameter count alone', () => {
  const rows = [
    candidate('2B', 2e9, 2 * GiB),
    candidate('4B', 4e9, 3 * GiB),
    candidate('9B', 9e9, 6 * GiB),
    candidate('9B-full', 9e9, 18 * GiB),
    candidate('70B', 70e9, 40 * GiB),
    candidate('unknown', 12e9, 0),
    candidate('vision-only', 2e9, 2 * GiB, { capabilities: ['vision'] }),
  ]
  const result = recommendLocalModels(rows, recommendationHardware, { contextTokens: 32768, requiredCapabilities: ['chat'] })
  assert.equal(result.status, 'advisory')
  assert.equal(result.largestEstimatedParameterCount, 9e9)
  const byId = Object.fromEntries(result.candidates.map(row => [row.id, row]))
  assert.equal(byId['9B'].status, 'estimated')
  assert.equal(byId['9B'].estimatedContextCeiling, 65536)
  assert.equal(byId['9B-full'].status, 'incompatible')
  assert.equal(byId['70B'].status, 'incompatible')
  assert.equal(byId.unknown.status, 'unknown')
  assert.equal(byId['vision-only'].reason, 'capability-mismatch')
})
test('hybrid recommendation remains experimental and never raises the estimated ceiling', () => {
  const model = candidate('hybrid', 14e9, 12 * GiB)
  model.policy = { ...model.policy, gpuSupported: true, hybridSupported: true }
  const result = recommendLocalModels([model], { ...recommendationHardware, freeVramBytes: 8 * GiB },
    { contextTokens: 4096, requiredCapabilities: ['chat'] })
  assert.equal(result.largestEstimatedParameterCount, null)
  assert.equal(result.largestExperimentalParameterCount, 14e9)
  assert.equal(result.candidates[0].estimatedContextCeiling, null)
})
test('catalog discovery identifies exact revisions across independent engines', () => {
  const old = { engine: 'ollama', id: '9B', revision: 'old' }
  const revised = { ...old, revision: 'new' }
  const other = { ...old, engine: 'llama.cpp' }
  assert.deepEqual(compareLocalModelCatalogs([old], [revised, other]), {
    status: 'compared', added: [other], updated: [{ ...revised, previousRevision: 'old' }], removed: [],
  })
  assert.equal(compareLocalModelCatalogs([], [old, old]).status, 'invalid-catalog')
})
