import { describe, expect, it } from 'vitest'
import { parseWindowsHardware } from '../src/hardware-inventory.ts'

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
