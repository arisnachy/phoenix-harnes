import { describe, expect, it } from 'vitest'
import { selectVulkanDevice } from '../src/local-model/gpu-runtime.js'

describe('managed Vulkan device policy', () => {
  it('uses measured free VRAM rather than the advertised card capacity', () => {
    expect(selectVulkanDevice('Available devices:\n  Vulkan0: RTX 3060 (12288 MiB, 1024 MiB free)\n  Vulkan1: Radeon (8192 MiB, 7000 MiB free)'))
      .toEqual({ device: 'Vulkan1', totalMiB: 8192, freeMiB: 7000 })
  })

  it('rejects unsupported, low-memory, and malformed listings', () => {
    expect(selectVulkanDevice('CPU: processor (32768 MiB, 25000 MiB free)')).toBeUndefined()
    expect(selectVulkanDevice('  Vulkan0: MX150 (2048 MiB, 1200 MiB free)')).toBeUndefined()
    expect(selectVulkanDevice('  Vulkan0: invalid (100 MiB, 9000 MiB free)')).toBeUndefined()
    expect(selectVulkanDevice('  Vulkan0: unknown')).toBeUndefined()
  })
})
