import { describe, expect, it } from 'vitest'
import { parseWindowsHardware, parseNvidiaMemory } from '../src/hardware-inventory.ts'

describe('hardware inventory privacy and validity', () => {
  it('projects only GPU names and aggregate disk bytes', () => {
    expect(parseWindowsHardware({ gpuNames: ['GPU'], fixedDiskBytes: 100, freeDiskBytes: 20, serialNumber: 'secret' }))
      .toEqual({ gpuNames: ['GPU'], fixedDiskBytes: 100, freeDiskBytes: 20 })
  })
  it('marks malformed readings unknown', () => {
    expect(parseWindowsHardware(null)).toEqual({ gpuNames: null, fixedDiskBytes: null, freeDiskBytes: null })
    expect(parseWindowsHardware({ gpuNames: [5], fixedDiskBytes: 10, freeDiskBytes: 20 }))
      .toEqual({ gpuNames: null, fixedDiskBytes: null, freeDiskBytes: null })
  })
})

describe('NVIDIA memory evidence', () => {
  it('preserves independent adapters and zero free memory', () => {
    expect(parseNvidiaMemory('0, 12288, 1024\n1, 4096, 0')).toEqual([
      { index: 0, totalVramBytes: 12 * 1024 ** 3, freeVramBytes: 1024 ** 3 },
      { index: 1, totalVramBytes: 4 * 1024 ** 3, freeVramBytes: 0 },
    ])
  })
  it('rejects missing, duplicate, and impossible measurements', () => {
    for (const invalid of ['', '0, N/A, 0', '0, 1, 2', '0, 0, 0', '0, 2, 1\n0, 2, 1',
      '0, 999999999999999999, 0', Array.from({ length: 33 }, (_, i) => `${i}, 1, 0`).join('\n')]) {
      expect(parseNvidiaMemory(invalid)).toBeNull()
    }
  })
})
