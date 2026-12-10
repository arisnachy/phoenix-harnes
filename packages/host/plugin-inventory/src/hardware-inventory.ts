import { cpus, availableParallelism, totalmem, freemem } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { HardwareInventorySnapshot } from './types.ts'
import { refreshOllamaHardware, ollamaHardwareOptions } from './local-model/resource-plan.js'

type WindowsInventory = Pick<HardwareInventorySnapshot, 'gpuNames' | 'fixedDiskBytes' | 'freeDiskBytes'>
const unavailable: WindowsInventory = { gpuNames: null, fixedDiskBytes: null, freeDiskBytes: null }

/** Validate the untrusted local probe and omit device identifiers.
 * @param value - Parsed JSON from the fixed Windows command.
 * @returns GPU display names and aggregate logical disk capacity, or unknown.
 */
export function parseWindowsHardware(value: unknown): WindowsInventory {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return unavailable
  const data = value as Record<string, unknown>
  const names = data['gpuNames']
  const size = data['fixedDiskBytes']
  const free = data['freeDiskBytes']
  const validNames = Array.isArray(names) && names.length <= 32 &&
    names.every((name: unknown) => typeof name === 'string' && name.length > 0 && name.length <= 256)
  const validDisks = typeof size === 'number' && typeof free === 'number' &&
    Number.isSafeInteger(size) && Number.isSafeInteger(free) && size >= 0 && free >= 0 && free <= size
  return {
    gpuNames: validNames ? names as string[] : null,
    fixedDiskBytes: validDisks ? size : null,
    freeDiskBytes: validDisks ? free : null,
  }
}

/** Parse bounded numerical NVIDIA driver readings without trusting device labels.
 * @param stdout - CSV with GPU index, total MiB and free MiB.
 * @returns Valid readings, or null for an unavailable or invalid probe.
 */
export function parseNvidiaMemory(stdout: string): NonNullable<HardwareInventorySnapshot['nvidiaGpus']> | null {
  const rows = stdout.trim().split(/\r?\n/u)
  if (rows.length > 32) return null
  const result: { index: number; totalVramBytes: number; freeVramBytes: number }[] = []
  const seen = new Set<number>()
  for (const row of rows) {
    const match = /^(\d+)\s*,\s*(\d+)\s*,\s*(\d+)$/u.exec(row.trim())
    if (match === null) return null
    const index = Number(match[1])
    const total = Number(match[2]) * 1024 ** 2
    const free = Number(match[3]) * 1024 ** 2
    if (!Number.isSafeInteger(index) || seen.has(index) || !Number.isSafeInteger(total)
      || !Number.isSafeInteger(free) || total <= 0 || free > total) return null
    seen.add(index)
    result.push({ index, totalVramBytes: total, freeVramBytes: free })
  }
  return result
}

async function readNvidiaMemory(): Promise<NonNullable<HardwareInventorySnapshot['nvidiaGpus']> | null> {
  if (process.platform !== 'win32' && process.platform !== 'linux') return null
  try {
    const { stdout } = await promisify(execFile)(process.platform === 'win32' ? 'nvidia-smi.exe' : 'nvidia-smi', [
      '--query-gpu=index,memory.total,memory.free', '--format=csv,noheader,nounits',
    ], { windowsHide: true, timeout: 1500, maxBuffer: 32768 })
    return parseNvidiaMemory(stdout)
  } catch {
    return null
  }
}

/** Read hardware without changing settings or starting inference.
 * @returns Sanitized inventory with unsupported measurements marked unknown.
 */
export async function readHardwareInventory(): Promise<HardwareInventorySnapshot> {
  let windows = unavailable
  if (process.platform === 'win32') {
    try {
      const { stdout } = await promisify(execFile)('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        "$ErrorActionPreference='Stop'; $g=@(Get-CimInstance Win32_VideoController | ForEach-Object {$_.Name}); $d=@(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3'); @{gpuNames=$g;fixedDiskBytes=[long](($d | Measure-Object Size -Sum).Sum);freeDiskBytes=[long](($d | Measure-Object FreeSpace -Sum).Sum)} | ConvertTo-Json -Compress",
      ], { windowsHide: true, timeout: 5000, maxBuffer: 65536 })
      const parsed: unknown = JSON.parse(stdout)
      windows = parseWindowsHardware(parsed)
    } catch {
      // Missing CIM is unknown, not evidence of absent hardware.
    }
  }
  const nvidiaGpus = await readNvidiaMemory()
  await refreshOllamaHardware()
  const processors = cpus()
  return {
    observedAt: new Date().toISOString(), platform: process.platform, architecture: process.arch,
    ollamaDevicePolicy: ollamaHardwareOptions().num_gpu === 0 ? 'cpu-only' : 'backend-auto',
    cpuModel: processors[0]?.model ?? null, logicalCores: processors.length,
    availableParallelism: availableParallelism(), totalRamBytes: totalmem(), freeRamBytes: freemem(),
    ...windows,
    nvidiaGpus,
  }
}
