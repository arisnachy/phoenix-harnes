import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { inflateRawSync } from 'node:zlib'

/** Runtime release with reviewed asset digests. */
export const rustingStrataVersion = '1.8.5'
/** Attribution required by the upstream license. */
export const rustingStrataAttribution = 'Uses RustingStrata by Vasyl Trefilov.'
const base = 'https://github.com/RustingStudio/RustingStrata/releases/download/v' + rustingStrataVersion
const release = {
  win32: { name: 'rustingstrata-windows-x86_64.exe', size: 34245120, sha: '9988cb98f873c40720678b77f9505559ba7e0252242c64b3857cdf6f88746bd7' },
  linux: { name: 'rustingstrata-linux-x86_64', size: 34553352, sha: 'e540a2008f7f70496245c954280025b7ac8ce5f8806ccba5667960206cf91b35' },
} as const

const wheel = {
  url: 'https://files.pythonhosted.org/packages/52/de/823919be3b9d0ccbf1f784035423c5f18f4267fb0123558d58b813c6ec86/nvidia_cuda_nvrtc_cu12-12.9.86-py3-none-win_amd64.whl',
  size: 76408187,
  sha: '72972ebdcf504d69462d3bcd67e7b81edd25d0fb85a2c46d3ea3517666636349',
}
const nvrtcName = 'nvrtc64_120_0.dll'
const nvrtcDlls: Readonly<Record<string, Asset>> = {
  'nvrtc64_120_0.dll': {
    size: 89832960,
    sha: '0cc63349fedffeec1660b30955e8028b6e4e4c26cf1e41c56dc4569fd5eca82c',
  },
  'nvrtc-builtins64_129.dll': {
    size: 7217664,
    sha: 'c405226b0b394ed8bdc593bb1419b94a989f93248ed2873e8f2e0e27c1688ca1',
  },
}

type Asset = { size: number; sha: string }
/** Verified executable and optional private NVRTC library. */
export interface RustingStrataInstallation {
  binary: string
  nvrtc?: string
  version: string
}
/** Configuration for staging a pinned runtime. */
export interface RustingStrataInstallOptions {
  dataDir: string
  existingBinary?: string
  fetchImpl?: typeof fetch
  platform?: NodeJS.Platform
  arch?: string
  signal?: AbortSignal
}

async function matches(file: string, asset: Asset): Promise<boolean> {
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size !== asset.size) return false
    const hash = createHash('sha256')
    for await (const part of createReadStream(file)) {
      if (!Buffer.isBuffer(part)) return false
      hash.update(part)
    }
    return hash.digest('hex') === asset.sha
  } catch { return false }
}

/** Read a bounded official asset and check its digest before use.
 * @param url - Pinned official asset URL.
 * @param asset - Expected size and SHA256.
 * @param fetchImpl - Transport for fetching the pinned asset.
 * @param signal - Optional caller cancellation.
 * @returns Verified bytes.
 */
export async function downloadVerifiedRustingAsset(
  url: string, asset: Asset, fetchImpl: typeof fetch, signal?: AbortSignal,
): Promise<Buffer> {
  const timeout = AbortSignal.timeout(120_000)
  const response = await fetchImpl(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
  if (!response.ok || !response.body) throw new Error('Official RustingStrata component unavailable')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > asset.size) throw new Error('RustingStrata component size mismatch')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
  const result = Buffer.concat(chunks)
  if (size !== asset.size || createHash('sha256').update(result).digest('hex') !== asset.sha) {
    throw new Error('RustingStrata component SHA256 verification failed')
  }
  return result
}

/** Read only the pinned NVRTC DLLs; do not extract ZIP paths or scripts.
 * @param bytes - Verified wheel bytes.
 * @returns Allowlisted DLL basenames and their content.
 */
export function readRustingNvrtcDlls(bytes: Buffer): Map<string, Buffer> {
  const eocd = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]))
  if (eocd < 0 || eocd + 22 > bytes.length) throw new Error('Invalid NVRTC wheel directory')
  let entry = bytes.readUInt32LE(eocd + 16)
  const count = bytes.readUInt16LE(eocd + 10)
  const files = new Map<string, Buffer>()
  for (let index = 0; index < count; index++) {
    if (entry + 46 > eocd || bytes.readUInt32LE(entry) !== 0x02014b50) throw new Error('Invalid NVRTC wheel entry')
    const method = bytes.readUInt16LE(entry + 10)
    const compressedSize = bytes.readUInt32LE(entry + 20)
    const size = bytes.readUInt32LE(entry + 24)
    const nameSize = bytes.readUInt16LE(entry + 28)
    const header = bytes.readUInt32LE(entry + 42)
    const path = bytes.toString('utf8', entry + 46, entry + 46 + nameSize)
    entry += 46 + nameSize + bytes.readUInt16LE(entry + 30) + bytes.readUInt16LE(entry + 32)
    const prefix = 'nvidia/cuda_nvrtc/bin/'
    const name = path.startsWith(prefix) ? path.slice(prefix.length) : ''
    if (!Object.hasOwn(nvrtcDlls, name)) continue
    if (files.has(name) || header + 30 > eocd || bytes.readUInt32LE(header) !== 0x04034b50 || size > 192 * 1024 ** 2) {
      throw new Error('Invalid NVRTC DLL entry')
    }
    const start = header + 30 + bytes.readUInt16LE(header + 26) + bytes.readUInt16LE(header + 28)
    if (start + compressedSize > eocd || (method !== 0 && method !== 8)) throw new Error('Invalid NVRTC DLL data')
    const compressed = bytes.subarray(start, start + compressedSize)
    const data = method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: size })
    if (data.length !== size) throw new Error('Invalid NVRTC DLL size')
    files.set(name, data)
  }
  if (!files.has(nvrtcName) || ![...files.keys()].some(name => name.startsWith('nvrtc-builtins'))) {
    throw new Error('NVRTC compiler or builtins missing')
  }
  return files
}

async function installedNvrtc(root: string): Promise<string | undefined> {
  try {
    for (const [name, asset] of Object.entries(nvrtcDlls)) {
      if (!await matches(join(root, name), asset)) return
    }
    return join(root, nvrtcName)
  } catch { return undefined }
}

/** Refuse unknown siblings and links in the managed DLL and executable search directory. */
async function hasOnlyManagedEntries(root: string, executable: string, windows: boolean): Promise<boolean> {
  try {
    const allowed = new Set([executable, 'NOTICE.txt', ...(windows ? Object.keys(nvrtcDlls) : [])])
    const entries = await readdir(root, { withFileTypes: true })
    return entries.every(entry => entry.isFile() && allowed.has(entry.name))
  } catch { return false }
}

/** Stage completely before exposing the immutable version folder.
 * @param options - Installation location and optional existing binary.
 * @returns The verified managed installation.
 */
export async function ensureRustingStrataInstalled(options: RustingStrataInstallOptions): Promise<RustingStrataInstallation> {
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  if (arch !== 'x64' || (platform !== 'win32' && platform !== 'linux')) throw new Error('RustingStrata 1.8.5 has no official binary for this platform')
  if (!isAbsolute(options.dataDir)) throw new Error('RustingStrata data directory must be absolute')
  const asset = release[platform]
  const windows = platform === 'win32'
  const executable = windows ? 'rustingstrata.exe' : 'rustingstrata'
  const root = join(options.dataDir, 'rustingstrata', rustingStrataVersion + '-' + platform + '-' + arch)
  const path = join(root, executable)
  const candidates = [
    options.existingBinary,
    ...(windows ? [
      join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs', 'RustingStrata', executable),
      join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'RustingStrata-Test', executable),
    ] : [join(homedir(), '.local', 'bin', executable)]),
  ]
  let existing: string | undefined
  for (const candidate of candidates) {
    if (candidate && isAbsolute(candidate) && await matches(candidate, asset)) { existing = candidate; break }
  }
  const ready = async (): Promise<RustingStrataInstallation | undefined> => {
    if (!await hasOnlyManagedEntries(root, executable, windows)) return
    const binary = await matches(path, asset) ? path : undefined
    const nvrtc = windows ? await installedNvrtc(root) : undefined
    if (!binary || (windows && !nvrtc)) return
    return { binary, ...(nvrtc ? { nvrtc } : {}), version: rustingStrataVersion }
  }
  options.signal?.throwIfAborted()
  const installed = await ready()
  if (installed) return installed
  await mkdir(dirname(root), { recursive: true })
  const stage = await mkdtemp(join(dirname(root), '.stage-'))
  try {
    const fetchImpl = options.fetchImpl ?? fetch
    const stagedBinary = join(stage, executable)
    if (existing) {
      // Copy into the managed directory so no sibling DLLs from an external install are loaded.
      await copyFile(existing, stagedBinary, constants.COPYFILE_EXCL)
      if (!await matches(stagedBinary, asset)) throw new Error('Existing RustingStrata binary changed while being copied')
    } else {
      const data = await downloadVerifiedRustingAsset(base + '/' + asset.name, asset, fetchImpl, options.signal)
      await writeFile(stagedBinary, data, { flag: 'wx', mode: 0o700 })
    }
    if (!windows) await chmod(stagedBinary, 0o700)
    if (windows) {
      const data = await downloadVerifiedRustingAsset(wheel.url, wheel, fetchImpl, options.signal)
      for (const [name, dll] of readRustingNvrtcDlls(data)) {
        const pin = nvrtcDlls[name]
        if (!pin || dll.length !== pin.size || createHash('sha256').update(dll).digest('hex') !== pin.sha) {
          throw new Error('NVRTC DLL SHA256 verification failed')
        }
        await writeFile(join(stage, name), dll, { flag: 'wx' })
      }
    }
    await writeFile(join(stage, 'NOTICE.txt'), rustingStrataAttribution + '\nhttps://github.com/RustingStudio/RustingStrata/blob/v1.8.5/LICENSE.md\n', { flag: 'wx' })
    options.signal?.throwIfAborted()
    try { await rename(stage, root) } catch (error) {
      // Never replace a running or damaged install. Another writer may have finished.
      const concurrent = await ready()
      if (concurrent) return concurrent
      throw error
    }
    return { binary: path, ...(windows ? { nvrtc: join(root, nvrtcName) } : {}), version: rustingStrataVersion }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
