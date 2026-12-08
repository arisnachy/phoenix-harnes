import { describe, expect, it, vi } from 'vitest'
import { allNvidiaDevicesHot, localAcceleratorOrder, probeLocalAccelerators, windowsAcceleratorProbePaths, measureWindowsCudaFreeBytes } from '../src/local-model/accelerator.js'

import { createLocalModelPaths } from '../src/local-model/paths.js'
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

describe('independent accelerator detection', () => {
  it('finds CUDA with a working NVIDIA driver even when the Windows adapter query fails', async () => {
    const readNames = vi.fn(async (): Promise<string> => { throw new Error('CIM unavailable') })
    const readNvidia = vi.fn(async () => '48')
    expect(await probeLocalAccelerators(readNames, readNvidia)).toEqual(['cuda', 'vulkan'])
    expect(readNames).toHaveBeenCalledOnce()
    expect(readNvidia).toHaveBeenCalledOnce()
  })

  it('keeps the temperature guard when Windows reports only a generic display adapter', async () => {
    const readNames = vi.fn(async () => 'Microsoft Basic Display Adapter')
    expect(await probeLocalAccelerators(readNames, async () => '86\n92')).toEqual([])
    expect(await probeLocalAccelerators(readNames, async () => '55', 'vulkan')).toEqual(['vulkan'])
  })

  it('does not confuse unknown NVIDIA temperature with overheating or a missing device', async () => {
    const readNames = async () => ''
    expect(await probeLocalAccelerators(readNames, async () => 'N/A')).toEqual(['cuda', 'vulkan'])
    expect(await probeLocalAccelerators(readNames, async () => 'No devices were found')).toEqual([])
  })

  it('keeps Radeon Vulkan when NVIDIA is absent, and never probes in explicit CPU mode', async () => {
    const readNames = vi.fn(async () => 'AMD Radeon')
    const readNvidia = vi.fn(async (): Promise<string> => { throw new Error('nvidia-smi not found') })
    expect(await probeLocalAccelerators(readNames, readNvidia)).toEqual(['vulkan'])
    readNames.mockClear()
    readNvidia.mockClear()
    expect(await probeLocalAccelerators(readNames, readNvidia, 'cpu')).toEqual([])
    expect(readNames).not.toHaveBeenCalled()
    expect(readNvidia).not.toHaveBeenCalled()
  })
})

it('looks only in absolute local Windows system locations for probe executables', () => {
  expect(windowsAcceleratorProbePaths('D:/Windows', 'C:/Program Files')).toEqual({
    powershell: 'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    nvidia: [
      'D:\\Windows\\System32\\nvidia-smi.exe',
      'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe',
    ],
  })
  expect(windowsAcceleratorProbePaths('D:Windows', '\\\\remote\\share')).toEqual({ powershell: undefined, nvidia: [] })
})

describe('dedicated VRAM launch admission', () => {
  const paths = createLocalModelPaths('C:/Phoenix/local', 'win32')
  const cuda = 'C:/Phoenix/local/runtimes/b10964-cuda/llama-server.exe'

  it('only gives memory credit to the exact managed CUDA executable', async () => {
    const query = vi.fn(async () => '8192')
    await expect(measureWindowsCudaFreeBytes(paths, 'C:/Other/runtimes/b10964-cuda/llama-server.exe', query)).resolves.toBeUndefined()
    await expect(measureWindowsCudaFreeBytes(paths, 'C:/Phoenix/local/runtimes/b10964-vulkan/llama-server.exe', query)).resolves.toBeUndefined()
    await expect(measureWindowsCudaFreeBytes(paths, 'b10964-cuda/llama-server.exe', query)).resolves.toBeUndefined()
    expect(query).not.toHaveBeenCalled()
    await expect(measureWindowsCudaFreeBytes(paths, cuda, query)).resolves.toBe(8 * 1024 ** 3)
    expect(query).toHaveBeenCalledExactlyOnceWith('memory.free')
  })

  it.each(['8192\n4096', 'N/A', '8192 MiB', '0', '9007199254740992', ''])(
    'does not use ambiguous or invalid free VRAM data (%j)',
    async (value) => {
      await expect(measureWindowsCudaFreeBytes(paths, cuda, async () => value)).resolves.toBeUndefined()
    },
  )

  it('keeps the RAM gate if the trusted NVIDIA query fails', async () => {
    const query = async (): Promise<string> => { throw new Error('telemetry unavailable') }
    await expect(measureWindowsCudaFreeBytes(paths, cuda, query)).resolves.toBeUndefined()
  })
})
