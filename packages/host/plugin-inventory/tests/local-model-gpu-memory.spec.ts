import { describe, expect, it } from 'vitest'
import { parseLocalGpuMemory } from '../src/local-model/gpu-memory.js'

describe('read-only dedicated GPU inventory', () => {
  it('keeps devices separate and converts MiB to bytes', () => {
    expect(parseLocalGpuMemory('0, 12288, 8192\r\n1, 2048, 1024')).toEqual([
      { index: 0, totalVramBytes: 12288 * 1048576, freeVramBytes: 8192 * 1048576 },
      { index: 1, totalVramBytes: 2048 * 1048576, freeVramBytes: 1024 * 1048576 },
    ])
  })
  it('rejects unknown, inconsistent and duplicate device data', () => {
    for (const value of ['', '0, N/A, 100', '0, 100, 101', '0, 100, 50\n0, 100, 50', '0, 0, 0']) {
      expect(parseLocalGpuMemory(value)).toEqual([])
    }
  })
})
