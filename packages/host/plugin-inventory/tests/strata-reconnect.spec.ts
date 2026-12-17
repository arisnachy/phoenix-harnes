import { symlink, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createLocalModelStateStore } from '../src/local-model/state.ts'
import { callStrataTool } from '../src/local-model/strata-library.ts'
import { listInstalledStrataModels, parseInstalledStrata, startInstalledStrata } from '../src/local-model/strata-runtime.ts'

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

it('discovers local GGUF profiles through a junction and distinguishes different artifacts without catalog entries', async () => {
  state.root = await mkdtemp(join(tmpdir(), 'strata-local-'))
  const real = join(state.root, 'external')
  const alias = join(state.root, 'models')
  const models: object[] = []
  try {
    await mkdir(real)
    await symlink(real, alias, process.platform === 'win32' ? 'junction' : 'dir')
    for (const tag of ['a', 'b']) await writeFile(join(real, tag + '.gguf'), tag)
    for (const id of ['first', 'second', 'variant', 'missing']) {
      const config = 'strata-' + id + '.json'
      const native = join(id === 'variant' ? real : alias, id === 'second' ? 'b.gguf' : id === 'missing' ? 'missing.gguf' : 'a.gguf')
      await writeFile(join(state.root, config), JSON.stringify({
        model_name:id, arch:'test', exe:'component:strata', args:['--native', native, '--spec', id === 'variant' ? '4' : '2'],
      }))
      models.push({ model:id, model_name:id, config, ready:true, host:'127.0.0.1', api_key_set:false, context:131072, parts_missing:0 })
    }
    vi.mocked(callStrataTool).mockImplementation(async tool => tool === 'strata_models' ? {} : { installed:{ models } })
    const entries = await listInstalledStrataModels(true)
    expect(entries.map(x => x.strataId)).toEqual(['first','second','variant'])
    expect(entries[0]?.weightGroup).toBe(entries[2]?.weightGroup)
    expect(entries[0]?.weightGroup).not.toBe(entries[1]?.weightGroup)
    expect(entries[0]?.profileHash).not.toBe(entries[2]?.profileHash)
    expect((await listInstalledStrataModels(true))[2]?.id).toBe('strata:variant')
    await writeFile(join(real,'a.gguf'), 'changed')
    await expect(startInstalledStrata(entries[0]!, 8123)).rejects.toThrow()
  } finally {
    await rm(state.root, { recursive:true, force:true })
  }
})

it('persists the exact custom profile across store instances and schema normalization', async () => {
  let json = ''
  const io = { statePath: '/phoenix/models/state.json', mkdir: vi.fn(), rename: vi.fn(),
    readFile: async () => json, writeFile: async (_path:string, data:string) => { json = data } }
  const selectedModelId = 'strata:custom-variant'
  const installedModelIds = ['strata:original', selectedModelId]
  await createLocalModelStateStore(io).save({ mode:'on-demand', selectedModelId, installedModelIds, thinking:null })
  expect(await createLocalModelStateStore(io).load()).toMatchObject({ selectedModelId, installedModelIds })
})
