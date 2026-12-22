import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { execFile } = vi.hoisted(() => ({
  execFile: vi.fn<(file: string, args: string[], options: unknown,
    callback: (error: Error | null, result?: { stdout: string }) => void) => void>(),
}))
vi.mock('node:child_process', () => ({ execFile }))

import { assertNoUntrackedStrata, recoverPreviousOwnedStrata, rememberStrataOwnerReceipt,
  windowsStrataListeners } from '../src/local-model/strata-duplicate-recovery.ts'

const model = { id: 'strata:qwen', modelName: 'qwen', context: 131072, profileHash: 'same' }
const owner = [model.id, model.context, 51172, 321, 'win:1234', model.profileHash, true] as const
const cap = Object.getOwnPropertyDescriptor(process, 'platform')!
let root: string
let install: string

function setPlatform(value: 'win32' | 'linux'): void {
  Object.defineProperty(process, 'platform', { ...cap, value })
}

function inventory(content: unknown): void {
  execFile.mockImplementation((_file, _args, _options, done) => {
    done(null, { stdout: JSON.stringify(content) })
  })
}

function loopback() {
  return { pid: 321, port: 51172, token: 'win:1234', executable: join(root, 'components', 'control', 'python.exe') }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'phoenix-strata-windows-test-'))
  install = join(root, 'install')
  setPlatform('win32')
  execFile.mockReset()
})

afterEach(async () => {
  Object.defineProperty(process, 'platform', cap)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

describe('Windows Strata recovery orchestration', () => {
  it('never spawns for a non-Windows platform or an empty or malformed inventory request', async () => {
    setPlatform('linux')
    expect(await windowsStrataListeners([321])).toEqual([])
    expect(await recoverPreviousOwnedStrata(install, undefined, model)).toEqual([])
    await expect(assertNoUntrackedStrata(install, [])).resolves.toBeUndefined()
    setPlatform('win32')
    expect(await windowsStrataListeners([])).toEqual([])
    await expect(windowsStrataListeners([0])).rejects.toThrow(/inventory/)
    await expect(windowsStrataListeners(Array(33).fill(321))).rejects.toThrow(/inventory/)
    expect(execFile).not.toHaveBeenCalled()
  })

  it('uses only valid listener rows and rejects malformed PowerShell output', async () => {
    const valid = loopback()
    inventory([null, { ...valid, pid: 0 }, { ...valid, port: 99999 }, { ...valid, token: null },
      { ...valid, executable: null }, valid])
    expect(await windowsStrataListeners([321])).toEqual([valid])
    expect(execFile.mock.calls[0]?.[1]).toContain('-NonInteractive')
    inventory({ unexpected: true })
    await expect(windowsStrataListeners([321])).rejects.toThrow(/inventory/)
  })

  it('confirms owned loopback release end to end without touching a real process or network', async () => {
    inventory([loopback()])
    await rememberStrataOwnerReceipt(install, JSON.stringify(owner))
    const health = { service: 'strata', loaded: true, model: model.modelName, max_context: model.context, api_key: false }
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(health))
      .mockResolvedValueOnce(Response.json({ busy: false, queued: 0 }))
      .mockResolvedValueOnce(Response.json({ status: 'unloaded' }))
      .mockResolvedValueOnce(Response.json({ ...health, loaded: false }))
    vi.stubGlobal('fetch', fetcher)
    expect(await recoverPreviousOwnedStrata(install, undefined, model)).toEqual([51172])
    expect(fetcher.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ['http://127.0.0.1:51172/health', 'GET'], ['http://127.0.0.1:51172/status', 'GET'],
      ['http://127.0.0.1:51172/unload', 'POST'], ['http://127.0.0.1:51172/health', 'GET'],
    ])
    expect(fetcher.mock.calls[2]?.[1]?.redirect).toBe('error')
  })

  it('refuses a failed health response and never attempts an unload', async () => {
    inventory([loopback()])
    await rememberStrataOwnerReceipt(install, JSON.stringify(owner))
    const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 403 }))
    vi.stubGlobal('fetch', fetcher)
    await expect(recoverPreviousOwnedStrata(install, undefined, model)).rejects.toThrow(/HTTP 403/)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('blocks untracked resident matches, but ignores a known or unloaded listener', async () => {
    // process.kill is always intercepted; only a liveness probe is expected.
    const kill = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal !== 0) throw Error('Not a liveness check')
      return true
    })
    await expect(assertNoUntrackedStrata(install, [])).resolves.toBeUndefined()
    const registrations = join(root, 'procs')
    await mkdir(registrations)
    await writeFile(join(registrations, '888.json'), '{"role":"engine","pid":888,"parent":{}}')
    await writeFile(join(registrations, '987.json'), '')
    await writeFile(join(registrations, '100.json'), JSON.stringify({
      role: 'engine', pid: 100, parent: { pid: 321, token: 'w:1234' },
    }))
    inventory([loopback()])
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ service: 'strata', loaded: false }))
      .mockResolvedValueOnce(Response.json({ service: 'strata', loaded: true }))
    vi.stubGlobal('fetch', fetcher)
    await expect(assertNoUntrackedStrata(install, [51172])).resolves.toBeUndefined()
    expect(fetcher).not.toHaveBeenCalled()
    await expect(assertNoUntrackedStrata(install, [])).resolves.toBeUndefined()
    await expect(assertNoUntrackedStrata(install, [])).rejects.toThrow(/registered Strata instance/)
    expect(kill).toHaveBeenCalledWith(100, 0)
  })
})
