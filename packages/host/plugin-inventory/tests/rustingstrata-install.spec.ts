import { createHash } from 'node:crypto'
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
})
