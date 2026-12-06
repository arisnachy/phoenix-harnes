import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createLocalGpuObserver, localGpuUtilityPaths, parseLocalGpuMemory } from '../src/local-model/gpu-memory.js'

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

describe('GPU observation cache and system locations', () => {
  it('uses fixed utility paths and never searches the project PATH', () => {
    expect(localGpuUtilityPaths('win32', {})).toEqual([
      'C:\\Windows\\System32\\nvidia-smi.exe', 'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe',
    ])
    expect(localGpuUtilityPaths('win32', { SystemRoot: 'D:\\Windows', ProgramFiles: 'D:\\Programs' })[0])
      .toBe('D:\\Windows\\System32\\nvidia-smi.exe')
    expect(localGpuUtilityPaths('linux', {})).toEqual(['/usr/bin/nvidia-smi'])
    expect(localGpuUtilityPaths('darwin', {})).toEqual([])
  })
  it('coalesces reads, returns independent copies and refreshes after expiry', async () => {
    let time = 1000
    const query = vi.fn(async () => '0, 12288, 8192')
    const observe = createLocalGpuObserver([path.resolve('nvidia-smi')], query, () => time)
    const [first, second] = await Promise.all([observe(), observe()])
    expect(query).toHaveBeenCalledTimes(1)
    expect(first).toEqual(second)
    first.splice(0)
    expect(await observe()).toHaveLength(1)
    expect(query).toHaveBeenCalledTimes(1)
    time += 30_000
    expect(await observe()).toHaveLength(1)
    expect(query).toHaveBeenCalledTimes(2)
    time = 10
    await observe()
    expect(query).toHaveBeenCalledTimes(3)
  })
  it('tries trusted absolute fallbacks and preserves unknown on failure', async () => {
    const [bad, invalid, good] = ['bad', 'invalid', 'good'].map(name => path.resolve(name))
    const query = vi.fn(async (executable: string) => {
      if (executable === bad) throw new Error('unavailable')
      return executable === good ? '0, 2048, 0' : 'invalid'
    })
    const observe = createLocalGpuObserver(['nvidia-smi', path.resolve('bad'), path.resolve('invalid'), path.resolve('good')], query)
    expect(await observe()).toEqual([{ index: 0, totalVramBytes: 2048 * 1048576, freeVramBytes: 0 }])
    expect(query.mock.calls.map(([name]) => name)).toEqual([bad, invalid, good])
    expect(await createLocalGpuObserver([path.resolve('bad')], query)()).toEqual([])
  })
  it('rejects oversized rows and numeric overflow', () => {
    for (const value of ['x'.repeat(32769), '0, 100', '99999999999999999, 100, 0', '0, 99999999999999999, 0',
      '0, 100, 99999999999999999']) expect(parseLocalGpuMemory(value)).toEqual([])
  })
})
