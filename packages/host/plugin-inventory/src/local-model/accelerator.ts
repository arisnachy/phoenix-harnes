import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, rename, rm, statfs } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { downloadVerifiedArtifact } from './download.js'
import { extractArchiveWithTar } from './extract.js'
import { assertManagedLocalModelPath, type LocalModelPaths } from './paths.js'

const run = promisify(execFile)
const release = 'https://github.com/ggml-org/llama.cpp/releases/download/b10964/'
const artifacts = {
  cuda: [
    { name: 'llama-b10964-bin-win-cuda-12.4-x64.zip', size: 254067651, sha: '264f20d7ee3860aecca9ec12418357a9f3e80349a2b186f66c63859ded1a9593' },
    { name: 'cudart-llama-bin-win-cuda-12.4-x64.zip', size: 391443627, sha: '8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6' },
  ],
  vulkan: [
    { name: 'llama-b10964-bin-win-vulkan-x64.zip', size: 31674542, sha: '1ee3ad952f4ba71f438bd6d7bebef19e1c7af04adcaa35d08b4ddabb27d4c642' },
  ],
} as const

export type AcceleratorBackend = keyof typeof artifacts
export interface LocalAccelerator {
  backend: AcceleratorBackend
  executable: string
  device: string
  totalVramMiB: number
  freeVramMiB: number
}

/** Parse only device rows from the pinned llama.cpp --list-devices output. */
export function selectAcceleratorDevice(stdout: string, backend: AcceleratorBackend): Omit<LocalAccelerator, 'backend' | 'executable'> | undefined {
  const prefix = backend === 'cuda' ? 'CUDA' : 'Vulkan'
  const pattern = new RegExp('^\\s*(' + prefix + '\\d+):\\s+.+\\((\\d+) MiB, (\\d+) MiB free\\)\\s*$', 'i')
  const devices = stdout.split(/\r?\n/u).flatMap(line => {
    const match = pattern.exec(line)
    if (match === null) return []
    const totalVramMiB = Number(match[2])
    const freeVramMiB = Number(match[3])
    if (!Number.isSafeInteger(totalVramMiB) || !Number.isSafeInteger(freeVramMiB)
      || freeVramMiB > totalVramMiB || freeVramMiB < 2048) return []
    return [{ device: match[1]!, totalVramMiB, freeVramMiB }]
  })
  return devices.sort((a, b) => b.freeVramMiB - a.freeVramMiB)[0]
}

/** The pinned server fits offloaded layers to the chosen device, retaining a
 * VRAM margin and the existing context contract. Host RAM admission remains separate. */
export function acceleratorArgs(accelerator: LocalAccelerator): string[] {
  return ['--device', accelerator.device, '--n-gpu-layers', 'auto', '--fit', 'on', '--fit-target',
    String(Math.max(1024, Math.ceil(accelerator.totalVramMiB * 0.1)))]
}

async function exists(target: string): Promise<boolean> {
  try { await access(target); return true } catch { return false }
}

async function eligibleBackends(): Promise<AcceleratorBackend[]> {
  if (process.platform !== 'win32' || process.arch !== 'x64') return []
  const system = process.env['SystemRoot'] ?? 'C:\\Windows'
  const programFiles = process.env['ProgramFiles'] ?? 'C:\\Program Files'
  const result: AcceleratorBackend[] = []
  for (const executable of [path.join(system, 'System32', 'nvidia-smi.exe'),
    path.join(programFiles, 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe')]) {
    if (!await exists(executable)) continue
    try {
      const { stdout } = await run(executable, ['--query-gpu=driver_version,memory.free', '--format=csv,noheader,nounits'],
        { timeout: 3000, windowsHide: true, maxBuffer: 16384 })
      const compatible = stdout.split(/\r?\n/u).some(line => {
        const [driver, memory] = line.split(',').map(v => v.trim())
        return driver !== undefined && memory !== undefined && /^\d+\.\d+$/u.test(driver)
          && Number(driver) >= 551.61 && /^\d+$/u.test(memory) && Number(memory) >= 2048
      })
      if (compatible) result.push('cuda')
      break
    } catch { /* Try the next trusted installed location. */ }
  }
  if (await exists(path.join(system, 'System32', 'vulkan-1.dll'))) result.push('vulkan')
  return result
}

async function prepareExecutable(paths: LocalModelPaths, backend: AcceleratorBackend): Promise<string> {
  const dir = assertManagedLocalModelPath(paths, path.join(paths.runtimesDir, 'b10964-' + backend))
  const executable = path.join(dir, 'llama-server.exe')
  if (await exists(executable)) return executable
  await mkdir(paths.runtimesDir, { recursive: true })
  const space = await statfs(paths.runtimesDir)
  const required = artifacts[backend].reduce((sum, item) => sum + item.size, 0) * 3 + 1024 ** 3
  if (space.bavail * space.bsize < required) throw new Error('Insufficient disk space for optional accelerator')
  const staging = await mkdtemp(path.join(paths.runtimesDir, '.accelerator-'))
  try {
    for (const item of artifacts[backend]) {
      const archive = assertManagedLocalModelPath(paths, path.join(paths.downloadsDir, item.name))
      await downloadVerifiedArtifact({
        sourceUrl: release + item.name, destinationPath: archive,
        expectedSha256: item.sha, expectedSizeBytes: item.size,
        fetchImpl: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(180_000) }),
      })
      await extractArchiveWithTar(archive, staging)
    }
    if (!await exists(path.join(staging, 'llama-server.exe'))) throw new Error('Invalid accelerator archive')
    try { await rename(staging, dir) } catch (error) {
      if (!await exists(executable)) throw error
    }
    return executable
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

/** Only prepare acceleration on an explicitly started local model. Missing
 * drivers, failed verification, insufficient disk or unusable devices fall back. */
export async function prepareLocalAccelerator(paths: LocalModelPaths): Promise<LocalAccelerator | undefined> {
  for (const backend of await eligibleBackends()) {
    try {
      const executable = await prepareExecutable(paths, backend)
      const { stdout } = await run(executable, ['--list-devices'], { timeout: 10_000, windowsHide: true, maxBuffer: 65536 })
      const device = selectAcceleratorDevice(stdout, backend)
      if (device !== undefined) return { backend, executable, ...device }
    } catch { /* Optional acceleration must not prevent the verified CPU runtime. */ }
  }
  return undefined
}
