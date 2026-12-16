import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { callStrataTool } from '../src/local-model/strata-library.ts'
import { parseInstalledStrata, startInstalledStrata } from '../src/local-model/strata-runtime.ts'

const state = vi.hoisted(() => ({ root: '', free: 16e9 }))
vi.mock('node:os', async importOriginal => ({
  ...await importOriginal<typeof import('node:os')>(), freemem: () => state.free,
}))
vi.mock('../src/local-model/strata-manager.ts', () => ({
  discoverStrata: () => ({ installRoot: state.root }),
  holdStrataLifecycle: () => () => {},
  waitForStrataMaintenance: async () => {},
  ensureStrataControl: async () => {},
}))
vi.mock('../src/local-model/strata-library.ts', () => ({ callStrataTool: vi.fn(), invalidateStrataLibrary: vi.fn() }))

it('reuses only the verified Strata instance started by this host across restarts', async () => {
  state.root = await mkdtemp(join(tmpdir(), 'strata-reconnect-'))
  const dir = join(state.root, '.strata-mcp')
  const catalog = { families: [{ title: 'Local', sizes: [{ id: 'model', model: 'A', installed: true, on_this_pc: 'fits' }] }] }
  const config = { model: 'model', model_name: 'Local', ready: true, host: '127.0.0.1', api_key_set: false, context: 8192 }
  const installed = { models: [config] }
  const model = parseInstalledStrata(catalog, { installed })[0]!
  const server = { pid: 1234, port: 8123, model: 'model', ident: 'original' }
  const live = { port: 8123, model: 'Local', busy: false, loaded: true, context: 8192, api_key_required: false,
    url: 'http://127.0.0.1:8123', started_by: 'this MCP server (pid 1234)' }
  const running: object[] = []
  vi.mocked(callStrataTool).mockImplementation(async (tool) => {
    if (tool === 'strata_models') return catalog
    if (tool === 'strata_start') return { server }
    return { installed, running }
  })
  const health = { service: 'strata', loaded: true, model: 'Local', max_context: 8192, api_key: false }
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(health)))
  try {
    await mkdir(dir)
    await writeFile(join(dir, 'server.json'), JSON.stringify(server))
    await startInstalledStrata(model, 8123)
    state.free = 1e9
    await expect(startInstalledStrata(model, 9999)).rejects.toThrow('Insufficient free host memory')
    running.push(live)
    const recovered = await startInstalledStrata(model, 9999)
    expect(recovered.baseUrl).toBe('http://127.0.0.1:8123/v1')
    live.busy = true
    await expect(startInstalledStrata(model, 9999)).rejects.toThrow('Another Strata process')
    live.busy = false
    await writeFile(join(dir, 'server.json'), JSON.stringify({ ...server, ident: 'different' }))
    await expect(startInstalledStrata(model, 9999)).rejects.toThrow('Another Strata process')
    expect(vi.mocked(callStrataTool).mock.calls.filter(([name]) => name === 'strata_start')).toHaveLength(1)
    expect(vi.mocked(callStrataTool).mock.calls.some(([name]) => name === 'strata_stop')).toBe(false)
  } finally {
    vi.unstubAllGlobals()
    await rm(state.root, { recursive: true, force: true })
  }
})
