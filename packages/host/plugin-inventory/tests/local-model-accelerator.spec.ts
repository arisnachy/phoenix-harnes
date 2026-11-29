import { describe, expect, it } from 'vitest'
import { acceleratorArgs, selectAcceleratorDevice } from '../src/local-model/accelerator.js'

describe('adaptive native accelerator', () => {
  it('selects the compatible device with most measured free VRAM', () => {
    const listing = [
      'Available devices:',
      '  CUDA0: NVIDIA RTX 3060 (12288 MiB, 9800 MiB free)',
      '  CUDA1: NVIDIA device (24576 MiB, 1800 MiB free)',
      '  CUDA2: NVIDIA device (8192 MiB, 7000 MiB free)',
      '  CUDA3: invalid (8192 MiB, 9999 MiB free)',
    ].join('\n')
    expect(selectAcceleratorDevice(listing, 'cuda')).toEqual({
      device: 'CUDA0', totalVramMiB: 12288, freeVramMiB: 9800,
    })
    expect(selectAcceleratorDevice(listing, 'vulkan')).toBeUndefined()
  })

  it('fails closed for missing, malformed or low VRAM reports', () => {
    expect(selectAcceleratorDevice('Available devices:\n  (none)', 'cuda')).toBeUndefined()
    expect(selectAcceleratorDevice('  Vulkan0: GPU (4096 MiB, 1000 MiB free)', 'vulkan')).toBeUndefined()
    expect(selectAcceleratorDevice('  CUDA0: GPU (unknown MiB, 10000 MiB free)', 'cuda')).toBeUndefined()
  })

  it('lets the native engine fit layers while preserving GPU headroom', () => {
    expect(acceleratorArgs({
      backend: 'vulkan', executable: 'llama-server.exe', device: 'Vulkan0',
      totalVramMiB: 12288, freeVramMiB: 9800,
    })).toEqual(['--device', 'Vulkan0', '--n-gpu-layers', 'auto', '--fit', 'on', '--fit-target', '1229'])
  })
})
