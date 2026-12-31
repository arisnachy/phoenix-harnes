import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { join, relative, isAbsolute } from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { hasOneNoteSignature, localOneNoteBackend } from '../../../llm/llm-pi-ai/src/onenote-local.ts'

const io = vi.hoisted(() => ({
  exec: vi.fn(), exists: vi.fn(), tmp: vi.fn(), realpath: vi.fn(), stat: vi.fn(), read: vi.fn(), remove: vi.fn(),
}))
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), execFile: io.exec,
}))
vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(), existsSync: io.exists,
}))
vi.mock('node:os', async importOriginal => ({
  ...await importOriginal<typeof import('node:os')>(), tmpdir: io.tmp,
}))
vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  realpath: io.realpath, lstat: io.stat, readFile: io.read, rm: io.remove,
}))

const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
const os = await vi.importActual<typeof import('node:os')>('node:os')
const initialPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const noteData = Buffer.alloc(2048)
Buffer.from('e4525c7b8cd8a74daeb15378d02996d3', 'hex').copy(noteData)
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const request = { title: 'Agenda literal', body: 'Texto <tag>& ]]>; no ejecutar' }
type Receipt = { closed: boolean; verified: boolean; sha256: string; bytes: number }
type NativeInput = { root: string; title: string; body: string }
type Callback = (error: Error | null, output: string) => void
let testRoot: string
let workRoot: string | undefined

function platform(value: string) {
  Object.defineProperty(process, 'platform', { configurable: true, value })
}
const okReceipt = (data = noteData): Receipt => ({ closed: true, verified: true, sha256: digest(data), bytes: data.length })
function fakeWorker(handler: (input: NativeInput, callback: Callback) => Promise<void> | void) {
  io.exec.mockImplementation((_exe: string, _args: string[], _opts: object, callback: Callback) => {
    const stream = new EventEmitter()
    return { stdin: Object.assign(stream, { end: (serialized: string) => {
      const input = JSON.parse(serialized) as NativeInput
      workRoot = input.root
      void Promise.resolve().then(() => handler(input, callback)).catch((error: unknown) => {
        callback(error instanceof Error ? error : Error(String(error)), '')
      })
    } }) }
  })
}
async function fileFor(input: NativeInput, data = noteData) {
  const dir = join(input.root, 'Notebook')
  await fs.mkdir(dir)
  const file = join(dir, 'Section.one')
  await fs.writeFile(file, data, { flag: 'wx' })
  return file
}
async function backendCreate(signal = new AbortController().signal) {
  const backend = localOneNoteBackend()
  if (!backend) throw Error('Fixture local backend unavailable')
  return backend.create(request, signal)
}

beforeEach(async () => {
  vi.resetAllMocks()
  platform('win32')
  vi.stubEnv('SystemRoot', 'C:/Windows')
  vi.stubEnv('ProgramFiles', 'C:/Program Files')
  vi.stubEnv('ProgramFiles(x86)', undefined)
  io.exists.mockReturnValue(true)
  testRoot = await fs.realpath(await fs.mkdtemp(join(os.tmpdir(), 'phoenix-onenote-test-')))
  workRoot = undefined
  io.tmp.mockReturnValue(testRoot)
  io.realpath.mockImplementation(fs.realpath)
  io.stat.mockImplementation(fs.lstat)
  io.read.mockImplementation(fs.readFile)
  io.remove.mockImplementation(fs.rm)
})
afterEach(async () => {
  if (initialPlatform) Object.defineProperty(process, 'platform', initialPlatform)
  vi.unstubAllEnvs()
  const temp = await fs.realpath(os.tmpdir())
  const delta = relative(temp, testRoot)
  if (delta.startsWith('phoenix-onenote-test-') && !isAbsolute(delta) && await fs.realpath(testRoot) === testRoot)
    await fs.rm(testRoot, { recursive: true, force: true })
})

describe('OneNote native worker boundary (portable; real COM separately qualified)', () => {
  it('only detects the installed native client and system PowerShell, including 32-bit Office', () => {
    platform('linux')
    expect(localOneNoteBackend()).toBeNull()
    expect(io.exists).not.toHaveBeenCalled()
    platform('win32')
    vi.stubEnv('SystemRoot', undefined)
    vi.stubEnv('ProgramFiles', undefined)
    vi.stubEnv('ProgramFiles(x86)', 'C:/Office32')
    io.exists.mockReturnValue(false)
    expect(localOneNoteBackend()).toBeNull()
    io.exists.mockImplementation((path: string) => path.endsWith('ONENOTE.EXE'))
    expect(localOneNoteBackend()).toBeNull()
    io.exists.mockReturnValue(true)
    expect(localOneNoteBackend()).not.toBeNull()
  })
  it('rejects undersized, oversized and incorrect section signatures', () => {
    expect(hasOneNoteSignature(Buffer.alloc(16))).toBe(false)
    expect(hasOneNoteSignature(Buffer.alloc(24 * 1024 * 1024 + 1))).toBe(false)
    expect(hasOneNoteSignature(Buffer.alloc(2048))).toBe(false)
    expect(hasOneNoteSignature(noteData)).toBe(true)
  })
  it('passes user text as JSON only, verifies the actual byte digest and removes only its closed private directory', async () => {
    fakeWorker(async (input, callback) => {
      expect(input.title).toBe(request.title)
      expect(input.body).toBe(request.body)
      expect(relative(testRoot, input.root)).toMatch(/^phoenix-onenote-/u)
      await fileFor(input)
      callback(null, JSON.stringify(okReceipt()))
    })
    const result = await backendCreate()
    expect(result).toMatchObject({ verified: true, sha256: digest(noteData) })
    expect(result.data.equals(noteData)).toBe(true)
    const args = io.exec.mock.calls[0]?.[1] as string[]
    expect(args).toContain('-EncodedCommand')
    expect(args.join(' ')).not.toContain(request.body)
    expect(io.exec.mock.calls[0]?.[2]).toMatchObject({ windowsHide: true, timeout: 35000 })
    expect(io.remove).toHaveBeenCalledWith(workRoot, { recursive: true, force: true })
    await expect(fs.stat(workRoot as string)).rejects.toThrow()
  })

  it('uses a short digest-pinned bootstrap and a private static worker file instead of a Windows-length command', async () => {
    fakeWorker(async (input, callback) => {
      const command = io.exec.mock.calls[0]?.[1] as string[]
      const opts = io.exec.mock.calls[0]?.[2] as { env?: Record<string, string | undefined> }
      const encoded = command[command.indexOf('-EncodedCommand') + 1] ?? ''
      expect(encoded.length).toBeLessThan(4096)
      const path = join(input.root, 'worker.ps1')
      const script = await fs.readFile(path)
      expect(opts.env?.PHOENIX_ONENOTE_WORKER_PATH).toBe(path)
      expect(opts.env?.PHOENIX_ONENOTE_WORKER_SHA256).toBe(digest(script))
      expect(script.toString('utf8')).toContain('New-Object -ComObject OneNote.Application')
      expect(script.toString('utf8')).not.toContain(request.body)
      await fileFor(input)
      callback(null, JSON.stringify(okReceipt()))
    })
    await expect(backendCreate()).resolves.toMatchObject({ verified: true })
  })

  it('refuses a canceled request before launching a worker', async () => {
    const c = new AbortController()
    c.abort()
    await expect(backendCreate(c.signal)).rejects.toThrow()
    expect(io.exec).not.toHaveBeenCalled()
  })
  it('refuses a resolved temp directory outside the approved root', async () => {
    io.realpath.mockImplementation(async (path: string) => path === testRoot ? testRoot : join(testRoot, '..', 'other-root'))
    await expect(backendCreate()).rejects.toThrow(/escaped/u)
    expect(io.exec).not.toHaveBeenCalled()
  })
  it('does not delete a notebook if the native process failed before confirming closure', async () => {
    fakeWorker(async (input, callback) => {
      await fileFor(input)
      callback(Error('native timeout'), '')
    })
    await expect(backendCreate()).rejects.toThrow(/could not create/u)
    expect(io.remove).not.toHaveBeenCalled()
    expect((await fs.stat(join(workRoot as string, 'Notebook', 'Section.one'))).isFile()).toBe(true)
  })
  it('handles a worker spawn failure with no stdin', async () => {
    io.exec.mockImplementation((_exe: string, _args: string[], _opts: object, callback: Callback) => {
      queueMicrotask(() => { callback(Error('spawn failed'), '') })
      return { stdin: null }
    })
    await expect(backendCreate()).rejects.toThrow(/could not create/u)
    expect(io.remove).not.toHaveBeenCalled()
  })
  it('handles a worker pipe error without leaking an unhandled exception', async () => {
    io.exec.mockImplementation((_exe: string, _args: string[], _opts: object, callback: Callback) => {
      const stream = new EventEmitter()
      return { stdin: Object.assign(stream, { end: () => {
        stream.emit('error', Error('pipe closed'))
        callback(Error('worker exit'), '')
      } }) }
    })
    await expect(backendCreate()).rejects.toThrow(/could not create/u)
  })
  it.each([
    [null, /Invalid OneNote receipt/u], ['unexpected', /Invalid OneNote receipt/u],
    [{ ...okReceipt(), closed: false }, /Unverified native/u],
    [{ ...okReceipt(), verified: false }, /Unverified native/u],
    [{ ...okReceipt(), sha256: 50 }, /Unverified native/u],
    [{ ...okReceipt(), bytes: '2048' }, /Unverified native/u],
    [{ ...okReceipt(), bytes: 24 * 1024 * 1024 + 1 }, /Unverified native/u],
  ])('refuses invalid native receipts without declaring a readable section: %#', async (receipt, error) => {
    fakeWorker((_input, callback) => { callback(null, JSON.stringify(receipt)) })
    await expect(backendCreate()).rejects.toThrow(error)
  })
  it('rejects a directory in place of the section', async () => {
    fakeWorker(async (input, callback) => {
      await fs.mkdir(join(input.root, 'Notebook'))
      await fs.mkdir(join(input.root, 'Notebook', 'Section.one'))
      callback(null, JSON.stringify(okReceipt()))
    })
    await expect(backendCreate()).rejects.toThrow(/section identity changed/u)
  })
  it('rejects linked files and paths escaping the own notebook before reading bytes', async () => {
    fakeWorker(async (input, callback) => {
      await fileFor(input)
      callback(null, JSON.stringify(okReceipt()))
    })
    io.stat.mockImplementation(async (path: string) => {
      const actual = await fs.lstat(path)
      if (path.endsWith('Section.one')) return Object.assign(actual, { isSymbolicLink: () => true })
      return actual
    })
    await expect(backendCreate()).rejects.toThrow(/section identity changed/u)
    expect(io.read).not.toHaveBeenCalled()
    io.stat.mockImplementation(fs.lstat)
    io.realpath.mockImplementation(async (path: string) => path.endsWith('Section.one')
      ? join(testRoot, 'outside.one') : fs.realpath(path))
    await expect(backendCreate()).rejects.toThrow(/section identity changed/u)
    expect(io.read).not.toHaveBeenCalled()
  })
  it('rejects mismatched sizes, signatures and digests instead of delivering misleading bytes', async () => {
    fakeWorker(async (input, callback) => {
      await fileFor(input)
      callback(null, JSON.stringify({ ...okReceipt(), bytes: noteData.length + 1 }))
    })
    await expect(backendCreate()).rejects.toThrow(/section identity changed/u)
    const invalid = Buffer.alloc(2048)
    fakeWorker(async (input, callback) => {
      await fileFor(input, invalid)
      callback(null, JSON.stringify(okReceipt(invalid)))
    })
    await expect(backendCreate()).rejects.toThrow(/digest differs/u)
    fakeWorker(async (input, callback) => {
      await fileFor(input)
      callback(null, JSON.stringify({ ...okReceipt(), sha256: '0'.repeat(64) }))
    })
    await expect(backendCreate()).rejects.toThrow(/digest differs/u)
  })
  it('rejects bytes changed between stat and read, even when the new digest is valid', async () => {
    const changed = Buffer.concat([noteData, Buffer.from('more')])
    fakeWorker(async (input, callback) => {
      await fileFor(input)
      callback(null, JSON.stringify({ ...okReceipt(), sha256: digest(changed) }))
    })
    io.read.mockResolvedValue(changed)
    await expect(backendCreate()).rejects.toThrow(/digest differs/u)
  })
  it('never force-cleans a changed or locked private directory', async () => {
    fakeWorker(async (input, callback) => {
      await fileFor(input)
      callback(null, JSON.stringify(okReceipt()))
    })
    io.stat.mockImplementation(async (path: string) => {
      const actual = await fs.lstat(path)
      if (path === workRoot) return Object.assign(actual, { isSymbolicLink: () => true })
      return actual
    })
    await expect(backendCreate()).resolves.toMatchObject({ verified: true })
    expect(io.remove).not.toHaveBeenCalled()
    io.stat.mockImplementation(fs.lstat)
    io.remove.mockRejectedValue(Error('locked by app'))
    await expect(backendCreate()).resolves.toMatchObject({ verified: true })
    expect(io.remove).toHaveBeenCalled()
  })
})


describe('OneNote native append copy boundary', () => {
  const revised = Buffer.from(noteData)
  revised[30] = 1
  const nativeReceipt = { ...okReceipt(revised), sourceSha256: digest(noteData), oldPageCount: 1, newPageCount: 2,
    oldTextPreserved: true, newTextVerified: true }

  async function append(source = noteData, hash = digest(noteData), signal = new AbortController().signal) {
    const backend = localOneNoteBackend()
    if (!backend?.append) throw Error('Native append backend missing')
    return backend.append({ ...request, data: source, sourceSha256: hash }, signal)
  }

  it('creates an immutable private source copy, verifies page receipt and returns a different section', async () => {
    fakeWorker(async (input, callback) => {
      const supplied = input as NativeInput & { sourceSha256?: string }
      expect(supplied.sourceSha256).toBe(digest(noteData))
      expect(await fs.readFile(join(input.root, 'Input.one'))).toEqual(noteData)
      await fileFor(input, revised)
      callback(null, JSON.stringify(nativeReceipt))
    })
    const result = await append()
    expect(result).toMatchObject({ verified: true, data: revised, sha256: digest(revised),
      sourceSha256: digest(noteData), oldPageCount: 1, newPageCount: 2, oldTextPreserved: true, newTextVerified: true })
    expect(digest(noteData)).toBe(nativeReceipt.sourceSha256)
    expect(io.remove).toHaveBeenCalledOnce()
  })

  it('refuses wrong source hash, invalid bytes or cancellation before invoking COM', async () => {
    const aborted = new AbortController()
    aborted.abort()
    await expect(append(noteData, '0'.repeat(64))).rejects.toThrow(/digest|hash/iu)
    await expect(append(Buffer.alloc(2048), digest(Buffer.alloc(2048)))).rejects.toThrow(/signature/iu)
    await expect(append(noteData, digest(noteData), aborted.signal)).rejects.toThrow()
    expect(io.exec).not.toHaveBeenCalled()
  })

  it.each([
    { ...nativeReceipt, oldTextPreserved: false },
    { ...nativeReceipt, newTextVerified: false },
    { ...nativeReceipt, newPageCount: 3 },
    { ...nativeReceipt, sourceSha256: '0'.repeat(64) },
  ])('rejects a native receipt that does not prove exactly one new page', async (receipt) => {
    fakeWorker(async (input, callback) => {
      await fileFor(input, revised)
      callback(null, JSON.stringify(receipt))
    })
    await expect(append()).rejects.toThrow(/receipt|verification|native/i)
    expect(io.exec).toHaveBeenCalledOnce()
  })

  it('rejects changed source bytes in the private working copy', async () => {
    fakeWorker(async (input, callback) => {
      await fs.writeFile(join(input.root, 'Input.one'), revised)
      await fileFor(input, revised)
      callback(null, JSON.stringify(nativeReceipt))
    })
    await expect(append()).rejects.toThrow(/source|digest|hash/iu)
  })
})
