import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { downloadVerifiedArtifact } from './download.js'
import { extractArchiveWithTar } from './extract.js'
import { assertManagedLocalModelPath, type LocalModelPaths } from './paths.js'

const run = promisify(execFile)
const release = 'https://github.com/ggml-org/llama.cpp/releases/download/b10964/'
type Backend = 'cuda' | 'vulkan' | 'openvino'
type Artifact = readonly [name: string, sha256: string, bytes: number]
const artifacts: Record<Backend, readonly Artifact[]> = {
  cuda: [
    ['llama-b10964-bin-win-cuda-12.4-x64.zip', '264f20d7ee3860aecca9ec12418357a9f3e80349a2b186f66c63859ded1a9593', 254067651],
    ['cudart-llama-bin-win-cuda-12.4-x64.zip', '8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6', 391443627],
  ],
  vulkan: [['llama-b10964-bin-win-vulkan-x64.zip', '1ee3ad952f4ba71f438bd6d7bebef19e1c7af04adcaa35d08b4ddabb27d4c642', 31674542]],
  openvino: [['llama-b10964-bin-win-openvino-2026.3.1-x64.zip', 'f607ea279c0ffd85c13bcd050768631c73b400d16c6e5e1de9ff468ad33c6456', 80276320]],
}

const exists = async (file: string): Promise<boolean> => {
  try { await access(file); return true } catch { return false }
}

/** Choose candidates only from observed device evidence and operator preference.
 * @param names - Windows display adapter names.
 * @param nvidiaReady - Whether nvidia-smi successfully reported GPUs.
 * @param preference - Optional explicit backend preference.
 * @returns Ordered accelerator candidates.
 */
export function localAcceleratorOrder(names: string, nvidiaReady: boolean, preference?: string): Backend[] {
  if (preference === 'cpu') return []
  if (preference === 'openvino') return ['openvino']
  const graphics = /NVIDIA|GeForce|Quadro|Radeon|AMD|Intel.*(?:Arc|Iris|Graphics)/iu.test(names)
  if (preference === 'vulkan') return graphics ? ['vulkan'] : []
  return nvidiaReady ? ['cuda', 'vulkan'] : graphics ? ['vulkan'] : []
}

/** A launch admission guard, not a continuous thermal controller.
 * @param output - nvidia-smi CSV with one temperature per GPU.
 * @returns True only when all reported GPUs are at least 85 C.
 */
export function allNvidiaDevicesHot(output: string): boolean {
  const rows = output.trim().split(/\r?\n/u).map(row => row.trim()).filter(Boolean)
  return rows.length > 0 && rows.every(row => /^\d+(?:\.\d+)?$/u.test(row) && Number(row) >= 85)
}

async function prepareBackend(paths: LocalModelPaths, backend: Backend): Promise<string | undefined> {
  const directory = assertManagedLocalModelPath(paths, path.join(paths.runtimesDir, 'b10964-' + backend))
  const executable = path.join(directory, 'llama-server.exe')
  if (!await exists(executable)) {
    await mkdir(paths.downloadsDir, { recursive: true })
    await mkdir(paths.runtimesDir, { recursive: true })
    const staging = await mkdtemp(path.join(paths.runtimesDir, 'accel-stage-'))
    try {
      for (const [name, sha256, bytes] of artifacts[backend]) {
        const archive = assertManagedLocalModelPath(paths, path.join(paths.downloadsDir, name))
        await downloadVerifiedArtifact({ sourceUrl: release + name, destinationPath: archive,
          expectedSha256: sha256, expectedSizeBytes: bytes })
        await extractArchiveWithTar(archive, staging)
      }
      if (!await exists(path.join(staging, 'llama-server.exe'))) return undefined
      try { await rename(staging, directory) } catch (error) {
        // Never remove a possibly active runtime owned by another Host.
        if (!await exists(executable)) throw error
      }
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  }
  const devices = await run(executable, ['--list-devices'], {
    windowsHide: true, timeout: 15000, maxBuffer: 131072,
  })
  const output = devices.stdout + '\n' + devices.stderr
  const match = backend === 'cuda' ? /(?:CUDA\d+|CUDA device \d+)/iu
    : backend === 'vulkan' ? /(?:Vulkan\d+|Vulkan device \d+)/iu
      : /(?:OPENVINO|OpenVINO).*\b(?:GPU|NPU)\b/iu
  return match.test(output) ? executable : undefined
}

/** Prepare an isolated, pinned GPU runtime without changing the CPU installation.
 * @param paths - Phoenix-managed storage paths.
 * @returns A device-probed executable or undefined for CPU fallback.
 */
export async function prepareWindowsVulkan(paths: LocalModelPaths): Promise<string | undefined> {
  const preference = process.env['PHOENIX_LOCAL_ACCELERATION']
  if (process.platform !== 'win32' || process.arch !== 'x64' || preference === 'cpu') return undefined
  let names = ''
  try {
    const result = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name'],
    { windowsHide: true, timeout: 8000, maxBuffer: 32768 })
    names = result.stdout
  } catch { /* nvidia-smi may still detect a usable device */ }
  let nvidiaReady = false
  if (/NVIDIA|GeForce|Quadro/iu.test(names)) {
    try {
      const result = await run('nvidia-smi.exe', ['--query-gpu=temperature.gpu', '--format=csv,noheader,nounits'],
        { windowsHide: true, timeout: 5000, maxBuffer: 32768 })
      if (allNvidiaDevicesHot(result.stdout)) return undefined
      nvidiaReady = result.stdout.trim().length > 0
    } catch { /* Vulkan can still be available */ }
  }
  for (const backend of localAcceleratorOrder(names, nvidiaReady, preference)) {
    try {
      const executable = await prepareBackend(paths, backend)
      if (executable !== undefined) return executable
    } catch { /* try the next verified candidate */ }
  }
  return undefined
}
