import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  address: '100.70.1.2',
  start: vi.fn<() => Promise<void>>(),
  suspend: vi.fn<() => void>(),
  reconnect: vi.fn<() => Promise<void>>(),
  shutdown: vi.fn<() => Promise<void>>(),
  gateway: vi.fn<() => { address: string; overlay: true; transport: 'embedded'; cert: string; key: string }>(),
  close: vi.fn<() => void>(),
}))

vi.mock('@phoenix-ai/dsh-mobile-access', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@phoenix-ai/dsh-mobile-access')>()
  const embedded = {
    available: true, enabled: true,
    snapshot: () => ({ address: fixture.address, ready: true, state: 'Running' }),
    isCurrent: (address: string) => address === fixture.address,
    reconnect: fixture.reconnect, shutdown: fixture.shutdown,
  }
  return {
    ...actual,
    EmbeddedNetworkManager: { open: () => Promise.resolve(embedded) },
    rememberedOptIn: () => true,
    openRememberedStore: () => Promise.resolve({ gateway: fixture.gateway, close: fixture.close }),
    MobileAccess: class {
      status() { return { active: false, devices: [] } }
      start = fixture.start
      suspend = fixture.suspend
      deleted() {}
    },
  }
})

import { registerMobileRoutes } from '../src/mobile-routes.ts'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

function mount(): () => void {
  let cleanup: (() => void) | undefined
  registerMobileRoutes({
    webServer: { host: '127.0.0.1', register: () => () => {} },
    effect: (start: () => () => void) => { cleanup = start() },
    on: () => {}, agents: { list: () => [] },
  } as never)
  if (!cleanup) throw Error('Mobile routes did not mount')
  return cleanup
}

describe('Mobile cold restore lifecycle', () => {
  let dir: string
  let release: ReturnType<typeof deferred>
  let dispose: (() => void) | undefined
  beforeEach(() => {
    vi.clearAllMocks()
    dir = mkdtempSync(join(tmpdir(), 'phoenix-mobile-cold-lifecycle-'))
    vi.stubEnv('PHOENIX_HOME', dir)
    const cert = join(dir, 'cert.pem'), key = join(dir, 'key.pem')
    const exe = process.platform === 'win32'
      ? join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git', 'usr', 'bin', 'openssl.exe') : 'openssl'
    execFileSync(exe, ['req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '1',
      '-keyout', key, '-out', cert, '-subj', '/CN=PHOENIX Lifecycle Fixture',
      '-addext', 'subjectAltName=IP:' + fixture.address], { stdio: 'ignore', windowsHide: true, timeout: 15000 })
    fixture.gateway.mockReturnValue({ address: fixture.address, overlay: true, transport: 'embedded',
      cert: readFileSync(cert, 'utf8'), key: readFileSync(key, 'utf8') })
    release = deferred()
    fixture.reconnect.mockReturnValue(release.promise)
    fixture.start.mockResolvedValue(undefined)
    fixture.shutdown.mockResolvedValue(undefined)
  })
  afterEach(async () => {
    dispose?.(); dispose = undefined
    release.resolve()
    await vi.waitFor(() => { expect(fixture.close).toHaveBeenCalled() })
    vi.unstubAllEnvs()
    unlinkSync(join(dir, 'cert.pem')); unlinkSync(join(dir, 'key.pem')); rmdirSync(dir)
  })
  it('restores a valid opted-in binding when the asynchronous private route becomes ready', async () => {
    dispose = mount()
    await vi.waitFor(() => { expect(fixture.reconnect).toHaveBeenCalledTimes(2) })
    release.resolve()
    await vi.waitFor(() => { expect(fixture.start).toHaveBeenCalledTimes(1) })
  })
  it('does not start a listener after disposal while the remembered embedded route is reconnecting', async () => {
    dispose = mount()
    await vi.waitFor(() => { expect(fixture.reconnect).toHaveBeenCalledTimes(2) })
    dispose(); dispose = undefined
    release.resolve()
    await vi.waitFor(() => { expect(fixture.close).toHaveBeenCalled() })
    expect(fixture.start.mock.calls.length).toBe(0)
  })
})
