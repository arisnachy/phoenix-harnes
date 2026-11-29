import { execFile } from 'node:child_process'
import { access, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { downloadVerifiedArtifact } from './download.js'
import { extractArchiveWithTar } from './extract.js'
import { assertManagedLocalModelPath, type LocalModelPaths } from './paths.js'

const run = promisify(execFile)
const archiveName = 'llama-b10964-bin-win-vulkan-x64.zip'

/** Prepare an isolated, pinned GPU runtime without changing the CPU installation.
 * @param paths - Phoenix-managed storage paths.
 * @returns A device-probed executable or undefined for CPU fallback.
 */
export async function prepareWindowsVulkan(paths: LocalModelPaths): Promise<string | undefined> {
  if (process.platform !== 'win32' || process.arch !== 'x64'
    || process.env['PHOENIX_LOCAL_ACCELERATION'] === 'cpu') return undefined
  try {
    const { stdout } = await run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name',
    ], { windowsHide: true, timeout: 8000, maxBuffer: 32768 })
    if (!/NVIDIA|GeForce|Quadro|Radeon|AMD|Intel.*(?:Arc|Iris|Graphics)/iu.test(stdout)) return undefined
    const directory = assertManagedLocalModelPath(paths, path.join(paths.runtimesDir, 'b10964-vulkan'))
    const archive = assertManagedLocalModelPath(paths, path.join(paths.downloadsDir, archiveName))
    const executable = assertManagedLocalModelPath(paths, path.join(directory, 'llama-server.exe'))
    let installed = false
    try { await access(executable); installed = true } catch { /* absent */ }
    if (!installed) {
      await mkdir(paths.downloadsDir, { recursive: true })
      await mkdir(paths.runtimesDir, { recursive: true })
      await downloadVerifiedArtifact({
        sourceUrl: 'https://github.com/ggml-org/llama.cpp/releases/download/b10964/' + archiveName,
        destinationPath: archive,
        expectedSha256: '1ee3ad952f4ba71f438bd6d7bebef19e1c7af04adcaa35d08b4ddabb27d4c642',
        expectedSizeBytes: 31674542,
      })
      await rm(directory, { recursive: true, force: true })
      await extractArchiveWithTar(archive, directory)
    }
    const devices = await run(executable, ['--list-devices'], {
      windowsHide: true, timeout: 15000, maxBuffer: 131072,
    })
    return /(?:Vulkan\d+|Vulkan device \d+)/iu.test(devices.stdout + '\n' + devices.stderr)
      ? executable : undefined
  } catch {
    return undefined
  }
}
