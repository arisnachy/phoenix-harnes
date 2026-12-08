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
  const graphics = nvidiaReady || /NVIDIA|GeForce|Quadro|Radeon|AMD|Intel.*(?:Arc|Iris|Graphics)/iu.test(names)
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

/**
 * Probe Windows inventory and NVIDIA telemetry independently. CIM can omit a
 * usable card while its driver is already available, and CUDA selection still
 * requires the chosen executable to confirm the device before launch.
 * @param readNames - Windows display adapter query.
 * @param readNvidia - NVIDIA per-device temperature CSV query.
 * @param preference - Operator-selected backend, if any.
 * @returns Candidates to verify, in preference order, or none if all NVIDIA devices are hot.
 */
export async function probeLocalAccelerators(
  readNames: () => Promise<string>, readNvidia: () => Promise<string>, preference?: string,
): Promise<Backend[]> {
  if (preference === 'cpu') return []
  const [names, temperatures] = await Promise.all([
    readNames().catch(() => ''),
    readNvidia().catch(() => ''),
  ])
  if (allNvidiaDevicesHot(temperatures)) return []
  const rows = temperatures.trim().split(/\r?\n/u).map(row => row.trim()).filter(Boolean)
  // A status/error line alone is not evidence of a usable CUDA device.
  const nvidiaReady = rows.length > 0 && rows.every(row => /^(?:\d+(?:\.\d+)?|N\/A|\[N\/A\])$/iu.test(row))
  return localAcceleratorOrder(names, nvidiaReady, preference)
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

/**
 * Resolve only known system-installed probe locations, never project or PATH entries.
 * @param systemRoot - Windows system root reported by the host process.
 * @param programFiles - Native Program Files folder, when available.
 * @returns Absolute local paths to the permitted probes.
 */
export function windowsAcceleratorProbePaths(systemRoot?: string, programFiles?: string): {
  readonly powershell: string | undefined
  readonly nvidia: readonly string[]
} {
  const localRoot = (value: string | undefined): value is string => value !== undefined && /^[a-z]:[\\/]/iu.test(value)
  const system32 = localRoot(systemRoot) ? path.win32.join(systemRoot, 'System32') : undefined
  return {
    powershell: system32 === undefined ? undefined : path.win32.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    nvidia: [
      ...(system32 === undefined ? [] : [path.win32.join(system32, 'nvidia-smi.exe')]),
      ...(localRoot(programFiles) ? [path.win32.join(programFiles, 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe')] : []),
    ],
  }
}

type NvidiaMetric = 'temperature.gpu' | 'memory.free'

function installedWindowsProbes(): ReturnType<typeof windowsAcceleratorProbePaths> {
  return windowsAcceleratorProbePaths(process.env['SystemRoot'], process.env['ProgramW6432'] ?? process.env['ProgramFiles'])
}

async function readInstalledNvidiaMetric(metric: NvidiaMetric): Promise<string> {
  for (const executable of installedWindowsProbes().nvidia) {
    if (!await exists(executable)) continue
    try {
      return (await run(executable, ['--query-gpu=' + metric, '--format=csv,noheader,nounits'],
        { windowsHide: true, timeout: 5000, maxBuffer: 32768 })).stdout
    } catch { /* try the other system-installed location */ }
  }
  return ''
}

/**
 * Credit only measured dedicated memory for the pinned managed CUDA executable.
 * @param paths - Phoenix-managed runtime paths.
 * @param executable - Candidate that the launch admission is evaluating.
 * @param query - System-installed NVIDIA telemetry reader.
 * @returns Free bytes when one dedicated device is measured unambiguously.
 */
export async function measureWindowsCudaFreeBytes(
  paths: LocalModelPaths, executable: string, query = readInstalledNvidiaMetric,
): Promise<number | undefined> {
  const win = path.win32
  if (paths.platform !== 'win32' || !win.isAbsolute(executable)) return undefined
  const expected = win.join(paths.runtimesDir, 'b10964-cuda', 'llama-server.exe')
  if (win.normalize(executable).toLowerCase() !== expected.toLowerCase()) return undefined
  let output: string
  try { output = await query('memory.free') } catch { return undefined }
  const freeMiB = output.trim()
  // Any second device, unavailable metric, or non-numeric output is
  // ambiguous: do not add its memory to the host RAM budget.
  if (!/^\d+$/u.test(freeMiB)) return undefined
  const bytes = Number(freeMiB) * 1024 ** 2
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined
}

/** Prepare an isolated, pinned GPU runtime without changing the CPU installation.
 * @param paths - Phoenix-managed storage paths.
 * @returns A device-probed executable or undefined for CPU fallback.
 */
export async function prepareWindowsVulkan(paths: LocalModelPaths): Promise<string | undefined> {
  const preference = process.env['PHOENIX_LOCAL_ACCELERATION']
  if (process.platform !== 'win32' || process.arch !== 'x64' || preference === 'cpu') return undefined
  // Do not resolve these executables from the project working directory or
  // PATH. The probe must not execute binaries supplied by a workspace.
  const probes = installedWindowsProbes()
  const candidates = await probeLocalAccelerators(
    async () => probes.powershell === undefined ? '' : (await run(probes.powershell,
      ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name'],
      { windowsHide: true, timeout: 8000, maxBuffer: 32768 })).stdout,
    () => readInstalledNvidiaMetric('temperature.gpu'),
    preference,
  )
  for (const backend of candidates) {
    try {
      const executable = await prepareBackend(paths, backend)
      if (executable !== undefined) return executable
    } catch { /* try the next verified candidate */ }
  }
  return undefined
}
