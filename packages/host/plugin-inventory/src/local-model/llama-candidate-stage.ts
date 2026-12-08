import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, rename, rm, statfs, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { downloadVerifiedArtifact } from './download.js'
import { extractArchiveWithTar } from './extract.js'
import { assertManagedLocalModelPath, type LocalModelPaths } from './paths.js'
import type { VerifiedLlamaAsset } from './llama-stable-release.js'
import { candidateExecutableHash } from './llama-candidate-validation.js'

const run = promisify(execFile)
const GiB = 1024 ** 3
type Backend = 'cpu' | 'cuda' | 'vulkan'

/** Capability discovery is separate from hardware/model admission.
 * @param help - Actual executable help output.
 * @returns Whether the native expert placement and cache flags exist.
 */
export function hasMoeCacheFlags(help: string): boolean {
  return /(?:^|\s)(?:--cpu-moe|-cmoe)(?:[\s,]|$)/mu.test(help)
    && /(?:^|\s)--moe-cache-mib(?:[\s,]|$)/mu.test(help)
    && /(?:^|\s)--moe-cache-cpu-share(?:[\s,]|$)/mu.test(help)
}

async function exists(file: string): Promise<boolean> {
  try { await access(file); return true } catch { return false }
}

/** Stage a verified runtime without changing an active executable or selection.
 * The caller supplies artifacts derived from the verified official stable marker.
 * @param paths - Phoenix-managed storage.
 * @param build - Stable-linked build tag.
 * @param backend - Explicit requested backend.
 * @param assets - Complete official runtime archive descriptors.
 * @returns Staging state; promotion still requires model-specific smoke tests.
 */
export async function stageLlamaCandidate(paths: LocalModelPaths, build: string, backend: Backend,
  assets: readonly VerifiedLlamaAsset[]): Promise<'already-staged' | 'staged-moe-flags' | 'staged-no-moe-flags'> {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !/^b\d{1,8}$/u.test(build)) throw new Error('Unsupported staged llama.cpp target')
  const expected = backend === 'cuda' ? ['llama-' + build + '-bin-win-cuda-12.4-x64.zip', 'cudart-llama-bin-win-cuda-12.4-x64.zip']
    : ['llama-' + build + '-bin-win-' + backend + '-x64.zip']
  if (assets.length !== expected.length || assets.some((asset, index) => asset.name !== expected[index]
    || asset.sourceUrl !== 'https://github.com/ggml-org/llama.cpp/releases/download/' + build + '/' + asset.name
    || !/^[a-f0-9]{64}$/u.test(asset.sha256) || !Number.isSafeInteger(asset.sizeBytes)
    || asset.sizeBytes <= 0 || asset.sizeBytes > 2 * GiB)) throw new Error('Invalid candidate runtime manifest')
  const directory = assertManagedLocalModelPath(paths, path.join(paths.runtimesDir, 'candidate-' + build + '-' + backend))
  if (await exists(directory)) return 'already-staged'
  await mkdir(paths.runtimesDir, { recursive: true })
  const disk = await statfs(paths.runtimesDir)
  const needed = assets.reduce((sum, asset) => sum + asset.sizeBytes, 0) * 4 + GiB
  if (disk.bavail * disk.bsize < needed) throw new Error('Insufficient disk space for isolated runtime candidate')
  const staging = await mkdtemp(path.join(paths.runtimesDir, 'candidate-stage-'))
  const unpacked = path.join(staging, 'runtime')
  try {
    await mkdir(unpacked)
    for (const asset of assets) {
      const archive = path.join(staging, asset.name)
      await downloadVerifiedArtifact({
        sourceUrl: asset.sourceUrl, destinationPath: archive,
        expectedSha256: asset.sha256, expectedSizeBytes: asset.sizeBytes,
        fetchImpl: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(20 * 60_000) }),
        onProgress: progress => {
          if (progress.receivedBytes > asset.sizeBytes) throw new Error('Candidate archive exceeded pinned size')
        },
      })
      await extractArchiveWithTar(archive, unpacked)
    }
    const executable = path.join(unpacked, 'llama-server.exe')
    if (!await exists(executable)) throw new Error('Candidate executable missing')
    const opts = { windowsHide: true, timeout: 15_000, maxBuffer: 512 * 1024, cwd: unpacked }
    const version = await run(executable, ['--version'], opts)
    const versionText = version.stdout + '\n' + version.stderr
    if (!new RegExp('(?:^|[^0-9])' + build.slice(1) + '(?:[^0-9]|$)', 'u').test(versionText)) throw new Error('Candidate executable version mismatch')
    const help = await run(executable, ['--help'], opts)
    const moeFlags = hasMoeCacheFlags(help.stdout + '\n' + help.stderr)
    await writeFile(path.join(unpacked, 'phoenix-candidate.json'), JSON.stringify({
      build, backend, assets, moeFlags, executableSha256: await candidateExecutableHash(executable),
      promoted: false, verifiedAt: new Date().toISOString(),
    }), { flag: 'wx', mode: 0o600 })
    // Never replace any existing runtime directory, even on a concurrent stage.
    try { await rename(unpacked, directory) } catch (error) {
      if (await exists(directory)) return 'already-staged'
      throw error
    }
    return moeFlags ? 'staged-moe-flags' : 'staged-no-moe-flags'
  } finally { await rm(staging, { recursive: true, force: true }) }
}
