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

type GpuQuery = (executable: string) => Promise<string>

/** Construct an isolated observer with injectable clock and system transport.
 * @param executables - Fixed absolute utility locations supplied by the Host.
 * @param query - Bounded NVIDIA inventory command.
 * @param now - Monotonic-enough cache clock in milliseconds.
 * @returns Read-only observer with coalesced in-flight reads and a short cache.
 */
export function createLocalGpuObserver(executables: readonly string[], query: GpuQuery, now: () => number = Date.now):
  () => Promise<LocalGpuMemory[]> {
  let cached: { at: number; devices: LocalGpuMemory[] } | undefined
  let pending: Promise<LocalGpuMemory[]> | undefined
  const copy = (devices: readonly LocalGpuMemory[]): LocalGpuMemory[] => devices.map(device => ({ ...device }))
  return async (): Promise<LocalGpuMemory[]> => {
    const at = now()
    if (cached !== undefined && at >= cached.at && at - cached.at < 30_000) return copy(cached.devices)
    pending ??= (async (): Promise<LocalGpuMemory[]> => {
      for (const executable of executables) {
        if (!path.isAbsolute(executable)) continue
        try {
          const devices = parseLocalGpuMemory(await query(executable))
          if (devices.length > 0) return devices
        } catch { /* An unavailable utility does not mean there is no GPU. */ }
      }
      return []
    })()
    const operation = pending
    try {
      const devices = await operation
      cached = { at: now(), devices }
      return copy(devices)
    } finally {
      if (pending === operation) pending = undefined
    }
  }
}

/** Resolve fixed system locations for NVIDIA's read-only inventory utility.
 * @param platform - Operating system identifier.
 * @param env - Host-owned system environment.
 * @returns Absolute candidate paths for the specified platform.
 */
export function localGpuUtilityPaths(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') return [
    path.win32.join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'nvidia-smi.exe'),
    path.win32.join(env['ProgramFiles'] ?? 'C:\\Program Files', 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe'),
  ]
  return platform === 'linux' ? ['/usr/bin/nvidia-smi'] : []
}

const observe = createLocalGpuObserver(localGpuUtilityPaths(process.platform, process.env), async (executable) => {
  const result = await run(executable, ['--query-gpu=index,memory.total,memory.free', '--format=csv,noheader,nounits'],
    { windowsHide: true, timeout: 3000, maxBuffer: 32768 })
  return result.stdout
})

/** Observe NVIDIA devices through fixed system locations, never a project PATH.
 * @returns Recent read-only dedicated VRAM measurements. Empty means unknown.
 */
export async function observeLocalGpuMemory(): Promise<LocalGpuMemory[]> {
  return observe()
}
