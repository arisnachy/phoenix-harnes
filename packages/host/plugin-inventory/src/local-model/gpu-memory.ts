import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'

/** Numeric dedicated GPU inventory, without device UUIDs or executable paths. */
export interface LocalGpuMemory {
  index: number
  totalVramBytes: number
  freeVramBytes: number
}

/** Decode bounded nvidia-smi output; malformed or duplicate devices are not evidence.
 * @param output - CSV containing index, total MiB and free MiB.
 * @returns Separate observed devices, or an empty inventory if malformed.
 */
export function parseLocalGpuMemory(output: string): LocalGpuMemory[] {
  if (output.length > 32768 || !output.trim()) return []
  const rows: LocalGpuMemory[] = []
  const seen = new Set<number>()
  for (const line of output.trim().split(/\r?\n/u)) {
    const columns = line.split(',').map(value => value.trim())
    if (columns.length !== 3 || columns.some(value => !/^\d+$/u.test(value))) return []
    const [index, total, free] = columns.map(Number)
    if (index === undefined || total === undefined || free === undefined
      || !Number.isSafeInteger(index) || !Number.isSafeInteger(total * 1048576)
      || !Number.isSafeInteger(free * 1048576) || total <= 0 || free > total || seen.has(index)) return []
    seen.add(index)
    rows.push({ index, totalVramBytes: total * 1048576, freeVramBytes: free * 1048576 })
  }
  return rows
}

const run = promisify(execFile)
let cached: { at: number; devices: LocalGpuMemory[] } | undefined
let pending: Promise<LocalGpuMemory[]> | undefined

/** Observe NVIDIA devices through fixed system locations, never a project PATH.
 * @returns Recent read-only dedicated VRAM measurements. Empty means unknown.
 */
export async function observeLocalGpuMemory(): Promise<LocalGpuMemory[]> {
  if (cached !== undefined && Date.now() - cached.at < 30_000) return cached.devices.map(device => ({ ...device }))
  if (pending === undefined) {
    pending = (async (): Promise<LocalGpuMemory[]> => {
      const executables = process.platform === 'win32'
        ? [path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'nvidia-smi.exe'),
          path.join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe')]
        : process.platform === 'linux' ? ['/usr/bin/nvidia-smi'] : []
      for (const executable of executables) {
        if (!path.isAbsolute(executable)) continue
        try {
          const result = await run(executable, ['--query-gpu=index,memory.total,memory.free', '--format=csv,noheader,nounits'],
            { windowsHide: true, timeout: 3000, maxBuffer: 32768 })
          const devices = parseLocalGpuMemory(result.stdout)
          if (devices.length > 0) return devices
        } catch { /* An unavailable utility does not mean there is no GPU. */ }
      }
      return []
    })()
  }
  const operation = pending
  try {
    const devices = await operation
    cached = { at: Date.now(), devices }
    return devices.map(device => ({ ...device }))
  } finally {
    if (pending === operation) pending = undefined
  }
}
