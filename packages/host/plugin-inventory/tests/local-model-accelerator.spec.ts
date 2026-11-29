import { describe, expect, it } from 'vitest'
import { allNvidiaDevicesHot, localAcceleratorOrder } from '../src/local-model/accelerator.js'

describe('local accelerator policy', () => {
  it('prioritizes CUDA only when device telemetry is present', () => {
    expect(localAcceleratorOrder('NVIDIA GeForce RTX 3060', true)).toEqual(['cuda', 'vulkan'])
    expect(localAcceleratorOrder('AMD Radeon', false)).toEqual(['vulkan'])
    expect(localAcceleratorOrder('Intel Iris Graphics', false, 'cpu')).toEqual([])
    expect(localAcceleratorOrder('', false, 'openvino')).toEqual(['openvino'])
    expect(localAcceleratorOrder('Microsoft Basic Display Adapter', false)).toEqual([])
  })
  it('does not invent temperature data', () => {
    expect(allNvidiaDevicesHot('85\n90')).toBe(true)
    expect(allNvidiaDevicesHot('88\n72')).toBe(false)
    expect(allNvidiaDevicesHot('N/A')).toBe(false)
    expect(allNvidiaDevicesHot('')).toBe(false)
  })
})
