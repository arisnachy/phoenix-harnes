import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { downloadVerifiedRustingAsset, ensureRustingStrataInstalled, readRustingNvrtcDlls } from '../src/local-model/rustingstrata-install.ts'

function storedZip(names: string[]): Buffer {
  let offset = 0
  const files: Buffer[] = []
  const entries: Buffer[] = []
  const data = Buffer.from('fixture')
  for (const name of names) {
    const path = Buffer.from(name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(path.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(path.length, 28)
    central.writeUInt32LE(offset, 42)
    files.push(local, path, data)
    entries.push(central, path)
    offset += local.length + path.length + data.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(names.length, 10)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...files, ...entries, end])
}

describe('RustingStrata managed installer', () => {
  it('rejects unsupported CPU architectures before fetching', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    await expect(ensureRustingStrataInstalled({ dataDir: 'unused', arch: 'arm64', fetchImpl })).rejects.toThrow('no official binary')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('verifies the exact payload digest and rejects oversize downloads', async () => {
    const url = 'https://example.test/asset'
    const payload = 'abcd'
    const sha = createHash('sha256').update(payload).digest('hex')
    const asset = { size: 4, sha }
    await expect(downloadVerifiedRustingAsset(url, asset, async () => new Response(payload))).resolves.toEqual(Buffer.from(payload))
    await expect(downloadVerifiedRustingAsset(url, asset, async () => new Response('abcd!'))).rejects.toThrow('size mismatch')
    await expect(downloadVerifiedRustingAsset(url, asset, async () => new Response('abce'))).rejects.toThrow('SHA256')
  })

  it('extracts only the compiler and builtins from the expected wheel path', () => {
    const prefix = 'nvidia/cuda_nvrtc/bin/'
    const files = readRustingNvrtcDlls(storedZip([
      prefix + 'nvrtc64_120_0.dll', prefix + 'nvrtc-builtins64_129.dll',
      prefix + '../nvrtc.dll', 'root/bin/evil.exe',
    ]))
    expect([...files.keys()]).toEqual(['nvrtc64_120_0.dll', 'nvrtc-builtins64_129.dll'])
    expect(() => readRustingNvrtcDlls(storedZip([prefix + 'nvrtc64_120_0.dll']))).toThrow('builtins missing')
  })

  it('does not run or reuse a same-length unverified existing binary', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'phoenix-rusting-invalid-'))
    try {
      const existingBinary = join(dataDir, 'candidate')
      const handle = await open(existingBinary, 'wx')
      try { await handle.truncate(34553352) } finally { await handle.close() }
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('bad payload'))
      await expect(ensureRustingStrataInstalled({
        dataDir, existingBinary, platform: 'linux', arch: 'x64', fetchImpl,
      })).rejects.toThrow('SHA256')
      expect(fetchImpl).toHaveBeenCalledWith(
        'https://github.com/RustingStudio/RustingStrata/releases/download/v1.8.5/rustingstrata-linux-x86_64',
        expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
      )
      expect(await readdir(join(dataDir, 'rustingstrata'))).toEqual([])
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('preserves an existing directory and discards staging after a bad download', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'phoenix-rusting-rollback-'))
    try {
      const existing = join(dataDir, 'rustingstrata', '1.8.5-win32-x64')
      await mkdir(existing, { recursive: true })
      await writeFile(join(existing, 'untrusted.dll'), 'untouched')
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('bad payload'))
      await expect(ensureRustingStrataInstalled({
        dataDir, platform: 'win32', arch: 'x64', fetchImpl,
      })).rejects.toThrow('SHA256')
      expect(await readdir(join(dataDir, 'rustingstrata'))).toEqual(['1.8.5-win32-x64'])
      expect(await readdir(existing)).toEqual(['untrusted.dll'])
      expect(await readFile(join(existing, 'untrusted.dll'), 'utf8')).toBe('untouched')
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('rejects malformed central directories and duplicated pinned DLL entries', () => {
    const prefix = 'nvidia/cuda_nvrtc/bin/'
    expect(() => readRustingNvrtcDlls(Buffer.from('invalid'))).toThrow('directory')
    expect(() => readRustingNvrtcDlls(storedZip([
      prefix + 'nvrtc64_120_0.dll', prefix + 'nvrtc64_120_0.dll',
      prefix + 'nvrtc-builtins64_129.dll',
    ]))).toThrow('Invalid NVRTC DLL entry')
    expect(() => readRustingNvrtcDlls(storedZip([
      prefix + '../nvrtc64_120_0.dll', prefix + 'nvrtc-builtins64_129.dll',
    ]))).toThrow('compiler or builtins missing')
  })


  const verifiedWindowsFixture = process.env.PHOENIX_TEST_RUSTINGSTRATA_BINARY
  it.skipIf(!verifiedWindowsFixture)('reuses the exact official binary, commits verified DLLs and then works offline', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'phoenix-rusting-official-'))
    try {
      const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
        const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
        if (!href.startsWith('https://files.pythonhosted.org/')) throw new Error('Pinned binary must be reused')
        return await fetch(url, init)
      })
      const options = {
        dataDir, ...(verifiedWindowsFixture ? { existingBinary: verifiedWindowsFixture } : {}),
        platform: 'win32' as const, arch: 'x64',
      }
      const installed = await ensureRustingStrataInstalled({ ...options, fetchImpl })
      expect(installed).toEqual({
        binary: join(dataDir, 'rustingstrata', '1.8.5-win32-x64', 'rustingstrata.exe'),
        nvrtc: join(dataDir, 'rustingstrata', '1.8.5-win32-x64', 'nvrtc64_120_0.dll'),
        version: '1.8.5',
      })
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      const offline = vi.fn<typeof fetch>().mockRejectedValue(new Error('network disabled'))
      await expect(ensureRustingStrataInstalled({ ...options, fetchImpl: offline })).resolves.toEqual(installed)
      expect(offline).not.toHaveBeenCalled()
      await writeFile(join(dataDir, 'rustingstrata', '1.8.5-win32-x64', 'untrusted.dll'), 'untouched')
      await expect(ensureRustingStrataInstalled({ ...options, fetchImpl: offline })).rejects.toThrow('network disabled')
      expect(await readdir(join(dataDir, 'rustingstrata'))).toEqual(['1.8.5-win32-x64'])
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  }, 120_000)

})
