import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createLocalModelPaths } from '../src/local-model/paths.js'
import { createLocalModelRuntimeManager, type LocalModelRuntimeManagerDependencies } from '../src/local-model/manager.js'
import { checkStrataHealth, listInstalledStrataModels, startInstalledStrata } from '../src/local-model/strata-runtime.ts'
import type { LocalModelCatalogEntry, LocalModelPersistentState } from '../src/local-model/types.js'

vi.mock('../src/local-model/strata-runtime.ts', () => ({
  checkStrataHealth: vi.fn(),
  installStrataArtifact: vi.fn(),
  listInstalledStrataModels: vi.fn(),
  startInstalledStrata: vi.fn(),
}))

const model = {
  backend: 'strata', id: 'strata:stop-test', displayName: 'Fixture', strataId: 'stop-test',
  strataModelName: 'Fixture', sizeBytes: 1_000_000, estimatedRamBytes: 2_000_000,
  contextWindow: 4096, maxTokens: 1024, recommended: false,
} satisfies LocalModelCatalogEntry
const mockStart = vi.mocked(startInstalledStrata)
const mockHealth = vi.mocked(checkStrataHealth)
const mockCatalog = vi.mocked(listInstalledStrataModels)

function fixture() {
  let persisted: LocalModelPersistentState = { mode: 'on-demand', selectedModelId: model.id, installedModelIds: [model.id] }
  const allocatePort = vi.fn(() => Promise.resolve(17842))
  const deps: LocalModelRuntimeManagerDependencies = {
    platform: 'win32', arch: 'x64', enableStrata: true, paths: createLocalModelPaths('C:\\LocalTest', 'win32'),
    stateStore: {
      load: () => Promise.resolve(persisted),
      save: (next) => { persisted = next; return Promise.resolve() },
    },
    downloadArtifact: () => { throw new Error('Unexpected download') },
    extractArchive: () => { throw new Error('Unexpected extract') },
    pathExists: () => Promise.resolve(true),
    mkdir: () => { throw new Error('Unexpected mkdir') },
    remove: () => { throw new Error('Unexpected removal') },
    allocatePort,
    spawnServer: () => { throw new Error('Unexpected native process spawn') },
    probeHealth: () => { throw new Error('Unexpected native probe') },
    probeOllamaModel: () => { throw new Error('Unexpected Ollama probe') },
    freeMemoryBytes: () => 16e9,
  }
  return { deps, allocatePort }
}

beforeEach(() => {
  mockStart.mockReset()
  mockHealth.mockReset()
  mockCatalog.mockReset()
  mockCatalog.mockResolvedValue([model])
})

describe('managed Strata startup cancellation', () => {
  it('does not start the daemon after Stop interrupts port allocation', async () => {
    const { deps, allocatePort } = fixture()
    const entered = Promise.withResolvers<undefined>()
    const port = Promise.withResolvers<number>()
    allocatePort.mockImplementationOnce(() => { entered.resolve(undefined); return port.promise })
    const manager = await createLocalModelRuntimeManager(deps)
    const result = expect(manager.ensureRunning()).rejects.toMatchObject({ code: 'local-model-busy' })
    await entered.promise
    await manager.stop()
    port.resolve(17842)
    await result
    expect(mockStart).not.toHaveBeenCalled()
    expect(manager.snapshot()).toMatchObject({ phase: 'ready', mode: 'on-demand' })
  })

  it('stops only its late managed process and keeps Off after the startup promise resolves', async () => {
    const { deps } = fixture()
    const entered = Promise.withResolvers<undefined>()
    const launch = Promise.withResolvers<Awaited<ReturnType<typeof startInstalledStrata>>>()
    const stop = vi.fn(() => Promise.resolve())
    mockStart.mockImplementationOnce(() => { entered.resolve(undefined); return launch.promise })
    const manager = await createLocalModelRuntimeManager(deps)
    const result = expect(manager.ensureRunning()).rejects.toMatchObject({ code: 'local-model-disabled' })
    await entered.promise
    await manager.setMode('off')
    launch.resolve({ stop, pid: 4242, baseUrl: 'http://127.0.0.1:17842/v1' })
    try {
      await result
      expect(stop).toHaveBeenCalledOnce()
      expect(manager.snapshot()).toMatchObject({ phase: 'ready', mode: 'off' })
      expect(manager.snapshot().strataActive).not.toBe(true)
      expect(manager.snapshot().baseUrl).toBeUndefined()
      expect(manager.snapshot().error).toBeUndefined()
    } finally {
      await manager.dispose()
    }
  })
})

describe('resident Strata health checks after Stop', () => {
  it.each(['ensureRunning', 'start'] as const)('does not return or reopen a stopped endpoint from %s', async (method) => {
    const { deps } = fixture()
    const stop = vi.fn(() => Promise.resolve())
    mockStart.mockResolvedValue({ stop, pid: 4242, baseUrl: 'http://127.0.0.1:17842/v1' })
    const manager = await createLocalModelRuntimeManager(deps)
    await manager.start()
    const entered = Promise.withResolvers<undefined>()
    const health = Promise.withResolvers<boolean>()
    mockHealth.mockImplementationOnce(() => { entered.resolve(undefined); return health.promise })
    const result = expect(manager[method]()).rejects.toMatchObject({ code: 'local-model-busy' })
    await entered.promise
    await manager.stop()
    health.resolve(method === 'ensureRunning')
    await result
    expect(mockStart).toHaveBeenCalledOnce()
    expect(stop).toHaveBeenCalledOnce()
    expect(manager.snapshot().baseUrl).toBeUndefined()
  })

  it('does not re-advertise a healthy Strata process after Off', async () => {
    const { deps } = fixture()
    mockStart.mockResolvedValue({ stop: () => Promise.resolve(), pid: 4242, baseUrl: 'http://127.0.0.1:17842/v1' })
    const manager = await createLocalModelRuntimeManager(deps)
    await manager.start()
    const health = Promise.withResolvers<boolean>()
    mockHealth.mockReturnValueOnce(health.promise)
    const inspection = manager.refreshThinking()
    await manager.setMode('off')
    health.resolve(true)
    expect((await inspection).strataActive).not.toBe(true)
    expect(manager.snapshot()).toMatchObject({ phase: 'ready', mode: 'off' })
  })
})
