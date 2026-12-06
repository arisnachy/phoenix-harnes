import test from 'node:test'
import assert from 'node:assert/strict'
import { estimateLocalModelFit } from './phoenix-local-model-fit.mjs'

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
