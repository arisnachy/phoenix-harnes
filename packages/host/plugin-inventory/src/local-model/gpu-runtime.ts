import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { access, mkdir, rm } from 'node:fs/promises'
import { downloadVerifiedArtifact } from './download.js'
import { extractArchiveWithTar } from './extract.js'
import { assertManagedLocalModelPath, type LocalModelPaths } from './paths.js'

const run = promisify(execFile)
const VULKAN_ARCHIVE = 'llama-b10964-bin-win-vulkan-x64.zip'
const VULKAN_SHA256 = '1ee3ad952f4ba71f438bd6d7bebef19e1c7af04adcaa35d08b4ddabb27d4c642'
const VULKAN_BYTES = 31_674_542

export interface LocalGpuRuntime {
  executable: string
  device: string
  freeMiB: number
  totalMiB: number
}

/** Parse only the pinned llama.cpp device listing. Missing/unknown values
 * never count as available VRAM. Leave a desktop reserve on each card.
 */
export function selectVulkanDevice(listing: string): Omit<LocalGpuRuntime, 'executable'> | undefined {
  const devices: Array<Omit<LocalGpuRuntime, 'executable'>> = []
  for (const line of listing.split(/\r?\n/)) {
    const match = /^\s*(Vulkan\d+):\s*.+\((\d+) MiB, (\d+) MiB free\)\s*$/i.exec(line)
    if (!match) continue
    const totalMiB = Number(match[2])
    const freeMiB = Number(match[3])
    if (!Number.isSafeInteger(totalMiB) || !Number.isSafeInteger(freeMiB)
      || freeMiB > totalMiB || freeMiB < 1536) continue
    devices.push({ device: match[1]!, totalMiB, freeMiB })
  }
  return devices.sort((a, b) => b.freeMiB - a.freeMiB)[0]
}

/** Install only the pinned optional backend, into an independent managed directory.
 * The CPU runtime and weights remain untouched. No driver/registry changes.
 */
export async function prepareLocalVulkanRuntime(paths: LocalModelPaths): Promise<LocalGpuRuntime | undefined> {
  if (process.platform !== 'win32' || process.arch !== 'x64'
    || process.env.PHOENIX_LOCAL_GPU === 'off' || !process.env.SystemRoot) return undefined
  try {
    await access(path.join(process.env.SystemRoot, 'System32', 'vulkan-1.dll'))
    const directory = assertManagedLocalModelPath(paths, path.join(paths.runtimesDir, 'b10964-vulkan'))
    const archive = assertManagedLocalModelPath(paths, path.join(paths.downloadsDir, VULKAN_ARCHIVE))
    const executable = assertManagedLocalModelPath(paths, path.join(directory, 'llama-server.exe'))
    try {
      await access(executable)
    } catch {
      await mkdir(paths.downloadsDir, { recursive: true })
      await mkdir(paths.runtimesDir, { recursive: true })
      await downloadVerifiedArtifact({
        sourceUrl: 'https://github.com/ggml-org/llama.cpp/releases/download/b10964/' + VULKAN_ARCHIVE,
        destinationPath: archive, expectedSha256: VULKAN_SHA256, expectedSizeBytes: VULKAN_BYTES,
      })
      await rm(directory, { recursive: true, force: true })
      try {
        await extractArchiveWithTar(archive, directory)
        await access(executable)
      } catch (error) {
        await rm(directory, { recursive: true, force: true })
        throw error
      }
    }
    const { stdout, stderr } = await run(executable, ['--list-devices'], {
      windowsHide: true, timeout: 10_000, maxBuffer: 256 * 1024, cwd: directory,
    })
    const device = selectVulkanDevice(stdout + '\n' + stderr)
    return device === undefined ? undefined : { executable, ...device }
  } catch {
    // Optional acceleration must never prevent a CPU-capable local session.
    return undefined
  }
}
