import { runExpertGpuTurn } from '../src/local-experts/runner.ts'
import * as strata from '../src/local-model/strata-runtime.ts'
import * as strataMaintenance from '../src/local-model/strata-manager.ts'
import * as rustingStrata from '../src/local-model/rustingstrata-runtime.js'
import { describe, expect, it, vi } from 'vitest'
import { createLocalModelPaths } from '../src/local-model/paths.js'
import { getLocalModel } from '../src/local-model/catalog.js'
import {
  createLocalModelRuntimeManager,
  localCpuThreadProfile,
  LocalModelRuntimeFault,
  type LocalModelRuntimeManagerDependencies,
  type LocalServerHandle,
} from '../src/local-model/manager.js'
import type { LocalModelPersistentState } from '../src/local-model/types.js'

// Mock functions are standalone values, not unbound receiver methods.
type MockDependencies = Omit<LocalModelRuntimeManagerDependencies,
  | 'probeHealth'
  | 'spawnServer'
  | 'downloadArtifact'
  | 'extractArchive'
  | 'probeOllamaModel'
  | 'remove'
  | 'freeMemoryBytes'
  | 'prepareAcceleratedRuntime'
  | 'prepareDflashDraft'
  | 'readOllamaThinking'
  | 'listOllamaModels'
  | 'pullOllamaModel'
  | 'deleteOllamaModel'
  | 'resolveManagedContext'
  | 'dedicatedGpuFreeBytes'
> & {
  probeHealth: LocalModelRuntimeManagerDependencies['probeHealth']
  spawnServer: LocalModelRuntimeManagerDependencies['spawnServer']
  downloadArtifact: LocalModelRuntimeManagerDependencies['downloadArtifact']
  extractArchive: LocalModelRuntimeManagerDependencies['extractArchive']
  probeOllamaModel: LocalModelRuntimeManagerDependencies['probeOllamaModel']
  remove: LocalModelRuntimeManagerDependencies['remove']
  freeMemoryBytes: LocalModelRuntimeManagerDependencies['freeMemoryBytes']
  prepareAcceleratedRuntime?: NonNullable<LocalModelRuntimeManagerDependencies['prepareAcceleratedRuntime']>
  prepareDflashDraft?: NonNullable<LocalModelRuntimeManagerDependencies['prepareDflashDraft']>
  readOllamaThinking?: NonNullable<LocalModelRuntimeManagerDependencies['readOllamaThinking']>
  listOllamaModels?: NonNullable<LocalModelRuntimeManagerDependencies['listOllamaModels']>
  pullOllamaModel?: NonNullable<LocalModelRuntimeManagerDependencies['pullOllamaModel']>
  deleteOllamaModel?: NonNullable<LocalModelRuntimeManagerDependencies['deleteOllamaModel']>
  resolveManagedContext?: NonNullable<LocalModelRuntimeManagerDependencies['resolveManagedContext']>
  dedicatedGpuFreeBytes?: NonNullable<LocalModelRuntimeManagerDependencies['dedicatedGpuFreeBytes']>
}

function harness(initial?: Partial<LocalModelPersistentState>) {
  let persisted: LocalModelPersistentState = {
    mode: 'on-demand',
    selectedModelId: 'gemma-4-e2b-it-q4-0',
    installedModelIds: [],
    ...initial,
  }
  const server = { pid: 4242, stop: vi.fn(async () => undefined) } satisfies LocalServerHandle
  const dependencies: MockDependencies = {
    platform: 'win32',
    arch: 'x64',
    paths: createLocalModelPaths('C:\\PhoenixData\\local-models', 'win32'),
    stateStore: {
      load: vi.fn(async () => persisted),
      save: vi.fn(async (state: LocalModelPersistentState) => { persisted = structuredClone(state) }),
    },
    downloadArtifact: vi.fn(async request => ({ path: request.destinationPath, bytes: request.expectedSizeBytes ?? 0 })),
    extractArchive: vi.fn(async () => undefined),
    pathExists: vi.fn(async () => true),
    mkdir: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    allocatePort: vi.fn(async () => 17842),
    spawnServer: vi.fn(() => server),
    probeHealth: vi.fn(async () => undefined),
    probeOllamaModel: vi.fn(async () => undefined),
    freeMemoryBytes: vi.fn(() => 16_000_000_000),
    availableCpuThreads: vi.fn(() => 8),
  }
  return { dependencies, server, readState: () => persisted }
}

describe('LocalModelRuntimeManager', () => {
  it('keeps a detached shared RustingStrata model hidden after rediscovery and restart', async () => {
    const model = {
      id: 'rustingstrata:gguf-shared', backend: 'rustingstrata', rustingStrataId: 'gguf-shared',
      rustingStrataModelName: 'shared-model', displayName: 'Shared GGUF', contextWindow: 200000,
      maxTokens: 199999, sizeBytes: 1, estimatedRamBytes: 1, recommended: false,
    } as const
    const discovery = vi.spyOn(rustingStrata, 'listRustingStrataModels').mockResolvedValue([model])
    try {
      const { dependencies, readState } = harness()
      dependencies.enableRustingStrata = true
      const manager = await createLocalModelRuntimeManager(dependencies)
      await manager.refreshCatalog()
      expect(manager.snapshot().rustingStrataInstalledModelIds).toContain(model.id)
      const detached = await manager.uninstall(model.id)
      expect(detached.rustingStrataInstalledModelIds).not.toContain(model.id)
      expect(detached.selectedModelId).toBe('gemma-4-e2b-it-q4-0')
      expect(dependencies.remove).not.toHaveBeenCalled()
      expect(readState().rustingStrataExcludedIds).toEqual([model.id])
      const restarted = await createLocalModelRuntimeManager(dependencies)
      await restarted.refreshCatalog()
      expect(restarted.snapshot().rustingStrataInstalledModelIds).not.toContain(model.id)
      expect(getLocalModel(model.id)).toBeUndefined()
    } finally {
      discovery.mockRestore()
    }
  })


  it('restores the previous selection when the experimental RustingStrata startup fails', async () => {
    const previous = 'gemma-4-e2b-it-q4-0'
    const model = {
      id: 'rustingstrata:test', backend: 'rustingstrata', rustingStrataId: 'test', rustingStrataModelName: 'test-model',
      displayName: 'RustingStrata test', contextWindow: 200000, maxTokens: 199999,
      sizeBytes: 1, estimatedRamBytes: 1, recommended: false,
    } as const
    const inventory = vi.spyOn(rustingStrata, 'listRustingStrataModels').mockResolvedValue([model])
    const launch = vi.spyOn(rustingStrata, 'startInstalledRustingStrata').mockRejectedValue(new Error('No GPU budget'))
    try {
      const { dependencies, readState } = harness({ selectedModelId: previous, installedModelIds: [previous] })
      dependencies.enableRustingStrata = true
      const manager = await createLocalModelRuntimeManager(dependencies)
      await expect(manager.setDefaultModel(model.id, true)).rejects.toMatchObject({ code: 'rustingstrata-start-failed' })
      expect(readState().selectedModelId).toBe(previous)
      expect(manager.snapshot()).toMatchObject({ selectedModelId: previous, phase: 'ready' })
      expect(manager.rustingStrataAuthorization?.('http://127.0.0.1:17842/v1', model.id)).toBeUndefined()
    } finally {
      inventory.mockRestore()
      launch.mockRestore()
    }
  })

  it('discovers and restores RustingStrata on cold start when selected in state.json', async () => {
    const model = {
      id: 'rustingstrata:qwen4-35b-a3b-iq3-xxs',
      backend: 'rustingstrata',
      rustingStrataId: 'qwen4-35b-a3b-iq3-xxs',
      rustingStrataModelName: 'phoenix-rustingstrata-qwen4-35b-a3b-iq3-xxs',
      runtimeVersion: '1.8.5',
      displayName: 'Qwen4 35B · RustingStrata (experimental)',
      contextWindow: 200000,
      maxTokens: 199999,
      sizeBytes: 26571386368,
      estimatedRamBytes: 20 * 1024 ** 3,
      recommended: false,
    } as const
    const inventory = vi.spyOn(rustingStrata, 'listRustingStrataModels').mockResolvedValue([model])
    try {
      const { dependencies } = harness({ selectedModelId: model.id, installedModelIds: [] })
      dependencies.enableRustingStrata = true
      const manager = await createLocalModelRuntimeManager(dependencies)
      await manager.refreshCatalog()
      const snap = manager.snapshot()
      expect(snap.selectedModelId).toBe(model.id)
      expect(snap.rustingStrataInstalledModelIds).toContain(model.id)
      expect(getLocalModel(model.id)?.contextWindow).toBe(200000)
    } finally {
      inventory.mockRestore()
    }
  })



  it('quarantines a healthy staged CPU runtime when functional inference fails and preserves the pinned fallback', async () => {
    const id = 'gemma-4-e2b-it-q4-0'
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    dependencies.prepareStagedCpuRuntime = vi.fn(async () => 'staged-server.exe')
    dependencies.probeStagedRuntime = vi.fn(async () => false)
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.ensureRunning()
    const calls = vi.mocked(dependencies.spawnServer).mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[0]?.[0]).toBe('staged-server.exe')
    expect(calls[1]?.[0]).toContain('b10964')
    expect(calls[0]?.[1]).toEqual(calls[1]?.[1])
    expect(manager.snapshot().selectedModelId).toBe(id)
    await manager.stop()
    await manager.ensureRunning()
    expect(vi.mocked(dependencies.spawnServer).mock.calls[2]?.[0]).toContain('b10964')
    await manager.stop()
  })
  it('falls back to the base and rejects the promoted adapter after an unhealthy launch', async () => {
    const id = 'gemma-4-e2b-it-q4-0'
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    dependencies.resolveLearnedAdapter = vi.fn(async () => 'candidate.gguf')
    dependencies.rejectLearnedAdapter = vi.fn(async () => undefined)
    vi.mocked(dependencies.probeHealth).mockRejectedValueOnce(new Error('adapter rejected'))
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.ensureRunning()
    const calls = vi.mocked(dependencies.spawnServer).mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[0]?.[1]).toEqual(expect.arrayContaining(['--lora', 'candidate.gguf']))
    expect(calls[1]?.[1]).not.toContain('--lora')
    expect(dependencies.rejectLearnedAdapter).toHaveBeenCalledWith(id, 'candidate.gguf')
    expect(manager.snapshot().phase).toBe('running')
    await manager.stop()
  })

  it('tries DFlash automatically and keeps the same GPU and model on failure', async () => {
    const id = 'qwen3.5-4b-q4-k-m'
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    dependencies.prepareAcceleratedRuntime = vi.fn(async () => 'gpu-server.exe')
    dependencies.prepareDflashDraft = vi.fn(async () => 'draft.gguf')
    vi.mocked(dependencies.probeHealth).mockRejectedValueOnce(new Error('unsupported draft'))
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.ensureRunning()
    const calls = vi.mocked(dependencies.spawnServer).mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[0]?.[0]).toBe('gpu-server.exe')
    expect(calls[0]?.[1]).toEqual(expect.arrayContaining(['--spec-type', 'draft-dflash', '--spec-draft-model', 'draft.gguf']))
    expect(calls[1]?.[0]).toBe('gpu-server.exe')
    expect(calls[1]?.[1]).not.toContain('draft-dflash')
    await manager.stop()
    await manager.ensureRunning()
    expect(vi.mocked(dependencies.spawnServer).mock.calls[2]?.[0]).toBe('gpu-server.exe')
  })

  it('bounds generation and prefill threads while preserving a CPU for the Host', () => {
    expect(localCpuThreadProfile(8)).toEqual({ generation: 4, prefill: 7 })
    expect(localCpuThreadProfile(1)).toEqual({ generation: 1, prefill: 1 })
    expect(localCpuThreadProfile(2)).toEqual({ generation: 1, prefill: 1 })
    expect(localCpuThreadProfile(64)).toEqual({ generation: 16, prefill: 32 })
    expect(localCpuThreadProfile(Number.NaN)).toEqual({ generation: 1, prefill: 1 })
  })

  it('persists a bounded context choice by model identity', async () => {
    const id = 'qwen3.5-2b-ollama-q4-k-m'
    const { dependencies, readState } = harness({ selectedModelId: id, installedModelIds: [id] })
    const manager = await createLocalModelRuntimeManager(dependencies)
    const change = manager.setContextPreference
    if (change === undefined) throw new Error('Context configuration unavailable')
    await manager.setContextPreference?.(id, 4096)
    expect(readState().contextPreferences?.[id]).toBe(4096)
    expect(manager.selectedModelMetadata?.()?.contextWindow).toBeLessThanOrEqual(4096)
    await expect(manager.setContextPreference?.(id, 524288)).rejects.toMatchObject({ code: 'invalid-context' })
    await expect(manager.setContextPreference?.('wrong-model', 'max')).rejects.toMatchObject({ code: 'invalid-context' })
    await manager.setContextPreference?.(id, 'max')
    expect(readState().contextPreferences?.[id]).toBe('max')
    await manager.setContextPreference?.(id, 'auto')
    expect(readState().contextPreferences?.[id]).toBe('auto')
  })

  it('accepts only thinking modes discovered in local Ollama metadata', async () => {
    const id = 'qwen3.5-2b-ollama-q4-k-m'
    const { dependencies, readState } = harness({ selectedModelId: id, thinking: false })
    dependencies.readOllamaThinking = vi.fn(async () => ({
      values: [false, true, 'medium'], default: false,
    }))
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.refreshThinking()
    expect(manager.snapshot().thinkingCapabilities?.values).toEqual([false, true, 'medium'])
    await expect(manager.setThinking('high')).rejects.toThrow(/Ollama/)
    await manager.setThinking('medium')
    expect(readState().thinking).toBe('medium')
    await manager.setThinking(null)
    expect(readState().thinking).toBeNull()
  })

  it.each(['gemma-4-e2b-it-q4-0', 'qwen3.5-4b-q4-k-m'])('supports native thinking on managed GGUF %s', async (id) => {
    const { dependencies, readState, server } = harness({ selectedModelId: id, installedModelIds: [id] })
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.refreshThinking()
    expect(manager.snapshot().thinkingCapabilities).toEqual({ values: [false, true], default: false })
    await manager.ensureRunning()
    await manager.setThinking(true)
    expect(readState().thinking).toBe(true)
    expect(server.stop).toHaveBeenCalledTimes(1)
    await manager.ensureRunning()
    expect(vi.mocked(dependencies.spawnServer).mock.calls[1]![1]).toEqual(expect.arrayContaining(['--reasoning', 'on']))
    await manager.setThinking(false)
    await manager.ensureRunning()
    expect(vi.mocked(dependencies.spawnServer).mock.calls[2]![1]).toEqual(expect.arrayContaining(['--reasoning', 'off']))
    await expect(manager.setThinking('high')).rejects.toThrow(/motor local/)
  })

  it('installs the pinned runtime and recommended model with visible lifecycle phases', async () => {
    const { dependencies, readState } = harness()
    const manager = await createLocalModelRuntimeManager(dependencies)
    const phases: string[] = []
    manager.subscribe(snapshot => phases.push(snapshot.phase))

    await manager.install('gemma-4-e2b-it-q4-0')

    expect(phases).toContain('installing')
    expect(manager.snapshot().phase).toBe('ready')
    expect(readState().installedModelIds).toEqual(['gemma-4-e2b-it-q4-0'])
    expect(dependencies.downloadArtifact).toHaveBeenCalledTimes(2)
    expect(dependencies.extractArchive).toHaveBeenCalledTimes(1)
  })

  it('connects Qwen 2B from existing Ollama without downloading artifacts or spawning a child', async () => {
    const modelId = 'qwen3.5-2b-ollama-q4-k-m'
    const { dependencies, readState } = harness()
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.install(modelId)
    expect(dependencies.probeOllamaModel).toHaveBeenCalledWith('qwen3.5:2b-q4_K_M')
    expect(dependencies.downloadArtifact).not.toHaveBeenCalled()
    expect(readState().selectedModelId).toBe(modelId)
    await expect(manager.ensureRunning()).resolves.toBe('http://127.0.0.1:11434/v1')
    expect(manager.snapshot()).toMatchObject({ phase: 'running', port: 11434 })
    expect(dependencies.spawnServer).not.toHaveBeenCalled()
    await manager.stop()
    expect(manager.snapshot().baseUrl).toBeUndefined()
    await manager.uninstall(modelId)
    expect(dependencies.remove).not.toHaveBeenCalled()
    expect(readState().installedModelIds).not.toContain(modelId)
  })

  it('fails with a clear Ollama error if the requested tag is absent', async () => {
    const { dependencies } = harness()
    dependencies.probeOllamaModel = vi.fn(async () => { throw new Error('missing Qwen') })
    const manager = await createLocalModelRuntimeManager(dependencies)
    await expect(manager.install('qwen3.5-2b-ollama-q4-k-m')).rejects.toMatchObject({
      code: 'ollama-unavailable',
    })
    expect(dependencies.downloadArtifact).not.toHaveBeenCalled()
  })

  it('starts llama-server on loopback and returns the OpenAI-compatible v1 endpoint', async () => {
    const { dependencies } = harness({ installedModelIds: ['gemma-4-e2b-it-q4-0'] })
    const manager = await createLocalModelRuntimeManager(dependencies)

    await expect(manager.ensureRunning()).resolves.toBe('http://127.0.0.1:17842/v1')

    expect(dependencies.spawnServer).toHaveBeenCalledTimes(1)
    const [executable, args] = vi.mocked(dependencies.spawnServer).mock.calls[0]!
    expect(executable).toContain('llama-server.exe')
    expect(args).toEqual(expect.arrayContaining([
      '--host', '127.0.0.1',
      '--port', '17842',
      '--ctx-size', '131072',
      '--parallel', '1',
      '--threads', '4',
      '--threads-batch', '7',
      '--cache-type-k', 'q8_0',
      '--cache-type-v', 'q8_0',
      '--model', expect.stringContaining('gemma-4-E2B-it-Q4_0.gguf'),
    ]))
    expect(args).toEqual(expect.arrayContaining(['--reasoning', 'off']))
    expect(manager.snapshot()).toMatchObject({ phase: 'running', pid: 4242, port: 17842 })
  })

  it('keeps Qwen3.5-4B as an installable and selectable alternative', async () => {
    const qwen = 'qwen3.5-4b-q4-k-m'
    const gemma = 'gemma-4-e2b-it-q4-0'
    const { dependencies } = harness({ installedModelIds: [gemma, qwen] })
    const manager = await createLocalModelRuntimeManager(dependencies)

    await manager.setDefaultModel(qwen)
    await manager.ensureRunning()

    const [, args] = vi.mocked(dependencies.spawnServer).mock.calls[0]!
    expect(args).toEqual(expect.arrayContaining([
      '--ctx-size', '262144',
      '--parallel', '1',
      '--threads', '4',
      '--threads-batch', '7',
      '--reasoning', 'off',
      '--model', expect.stringContaining('Qwen_Qwen3.5-4B-Q4_K_M.gguf'),
    ]))
    expect(manager.snapshot().selectedModelId).toBe(qwen)
  })

  it('coalesces concurrent on-demand starts into one supervised llama-server', async () => {
    const { dependencies } = harness({ installedModelIds: ['gemma-4-e2b-it-q4-0'] })
    let releaseHealth: (() => void) | undefined
    dependencies.probeHealth = vi.fn(() => new Promise<void>((resolve) => { releaseHealth = resolve }))
    const manager = await createLocalModelRuntimeManager(dependencies)

    const first = manager.ensureRunning()
    const second = manager.ensureRunning()

    await vi.waitFor(() =>{  expect(dependencies.spawnServer).toHaveBeenCalledTimes(1) })
    releaseHealth?.()
    await expect(Promise.all([first, second])).resolves.toEqual([
      'http://127.0.0.1:17842/v1',
      'http://127.0.0.1:17842/v1',
    ])
    expect(dependencies.spawnServer).toHaveBeenCalledTimes(1)
  })

  it('does not start while local inference is switched off', async () => {
    const { dependencies } = harness({ mode: 'off', installedModelIds: ['gemma-4-e2b-it-q4-0'] })
    const manager = await createLocalModelRuntimeManager(dependencies)
    const promise = manager.ensureRunning()
    await expect(promise).rejects.toMatchObject({ code: 'local-model-disabled' })
    expect(dependencies.spawnServer).not.toHaveBeenCalled()
  })

  it('refuses to start when the selected model is not installed', async () => {
    const { dependencies } = harness()
    const manager = await createLocalModelRuntimeManager(dependencies)
    await expect(manager.ensureRunning()).rejects.toMatchObject({ code: 'model-not-installed' })
  })

  it('stops the supervised child without stopping the Phoenix host', async () => {
    const { dependencies, server } = harness({ installedModelIds: ['gemma-4-e2b-it-q4-0'] })
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.ensureRunning()
    await manager.stop()
    expect(server.stop).toHaveBeenCalledTimes(1)
    expect(manager.snapshot().phase).toBe('ready')
  })

  it('stops first and removes only Phoenix-managed artifacts when uninstalling the last model', async () => {
    const { dependencies, server } = harness({ installedModelIds: ['gemma-4-e2b-it-q4-0'] })
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.ensureRunning()
    await manager.uninstall('gemma-4-e2b-it-q4-0')

    expect(server.stop).toHaveBeenCalledTimes(1)
    for (const [target] of vi.mocked(dependencies.remove).mock.calls) {
      expect(String(target).startsWith('C:\\PhoenixData\\local-models')).toBe(true)
    }
    expect(manager.snapshot().phase).toBe('not-installed')
  })

  it('discovers locally installed Ollama models and reads allocated capacities without cloud credentials', async () => {
    const tag = 'gemma4:e2b'
    const id = `ollama:${tag}`
    const { dependencies } = harness()
    dependencies.listOllamaModels = vi.fn(async () => [{
      tag, sizeBytes: 3_000_000_000, estimatedRamBytes: 4_000_000_000,
      contextWindow: 8_192, nativeContextWindow: 131_072, maxTokens: 768,
    }])
    const manager = await createLocalModelRuntimeManager(dependencies)
    const first = await manager.refreshCatalog()
    expect(first.ollamaInstalledModelIds).toContain(id)
    const entry = getLocalModel(id)
    expect(entry).toMatchObject({
      backend: 'ollama', contextWindow: 8_192, nativeContextWindow: 131_072, maxTokens: 768,
    })
    await manager.refreshCatalog()
    expect(dependencies.listOllamaModels).toHaveBeenCalledTimes(1)
  })

  it('activates an already-installed Ollama tag without downloading it', async () => {
    const tag = 'gemma4:e2b'
    const id = `ollama:${tag}`
    const { dependencies, readState } = harness()
    dependencies.listOllamaModels = vi.fn(async () => [{
      tag, sizeBytes: 1_000, estimatedRamBytes: 4_000_000, contextWindow: 4_096, maxTokens: 256,
    }])
    dependencies.pullOllamaModel = vi.fn(async () => undefined)
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.refreshCatalog()
    const selected = await manager.setDefaultModel(id, true)
    expect(selected.selectedModelId).toBe(id)
    expect(readState().installedModelIds).toContain(id)
    expect(dependencies.probeOllamaModel).toHaveBeenCalledWith(tag)
    expect(dependencies.pullOllamaModel).not.toHaveBeenCalled()
    dependencies.probeOllamaModel = vi.fn(async () => { throw new LocalModelRuntimeFault('ollama-model-missing', 'removed') })
    await expect(manager.setDefaultModel(id, true)).rejects.toThrow('removed')
    expect(dependencies.pullOllamaModel).not.toHaveBeenCalled()
  })

  it('calibrates once per artifact and hardware, persists, and allows explicit recheck', async () => {
    const tag = 'fixture:calibration'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    let key = 'a'.repeat(64)
    dependencies.contextCalibrationKey = async () => key
    dependencies.inspectOllamaModel = async () => ({ tag, sizeBytes: 1_000_000_000, estimatedRamBytes: 2_000_000_000,
      contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512 })
    const calibrate = vi.fn(async () => ({ key, nativeContext: 262144, maxAllocated: 65536, safeContext: 65536,
      samples: [{ context: 65536, bytes: 2_000_000_000, vramBytes: 0, freeRam: 4_000_000_000 }],
      stopReason: 'memory' as const, checkedAt: new Date().toISOString() }))
    dependencies.calibrateOllamaContext = calibrate
    let manager = await createLocalModelRuntimeManager(dependencies)
    await manager.refreshSelectedOllamaContext()
    await manager.refreshContextCalibration?.()
    await manager.refreshContextCalibration?.()
    expect(calibrate).toHaveBeenCalledTimes(1)
    manager = await createLocalModelRuntimeManager(dependencies)
    await manager.refreshContextCalibration?.()
    expect(calibrate).toHaveBeenCalledTimes(1)
    await manager.refreshContextCalibration?.(true, id)
    expect(calibrate).toHaveBeenCalledTimes(2)
    key = 'b'.repeat(64)
    await manager.refreshContextCalibration?.()
    expect(calibrate).toHaveBeenCalledTimes(3)
    expect(manager.snapshot().contextCalibration?.maxAllocated).toBe(65536)
  })

  it('starts production Ollama without a blocking benchmark and keeps explicit recalibration available', async () => {
    const tag = 'fixture:startup-without-benchmark'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id], mode: 'always-on' })
    const description = {
      tag, sizeBytes: 1_000_000_000, estimatedRamBytes: 2_000_000_000,
      contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512,
    }
    dependencies.automaticContextCalibration = true
    dependencies.listOllamaModels = async () => [description]
    dependencies.inspectOllamaModel = async () => description
    dependencies.contextCalibrationKey = async () => 'a'.repeat(64)
    const calibrate = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['calibrateOllamaContext']>>(
      async (_model, key) => ({
        key, nativeContext: 262144, maxAllocated: 16384, safeContext: 16384,
        samples: [{ context: 16384, bytes: 2_000_000_000, vramBytes: 0, freeRam: 4_000_000_000 }],
        stopReason: 'memory', checkedAt: new Date().toISOString(),
      }))
    dependencies.calibrateOllamaContext = calibrate
    const manager = await createLocalModelRuntimeManager(dependencies)
    try {
      expect((await manager.start()).phase).toBe('running')
      expect(calibrate).not.toHaveBeenCalled()
      await manager.refreshContextCalibration?.(true, id)
      expect(calibrate).toHaveBeenCalledTimes(1)
    } finally {
      await manager.dispose()
    }
  })

  it('returns thinking choices on selection without awaiting the idle context benchmark', async () => {
    const id = 'qwen3.5-2b-ollama-q4-k-m'
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    dependencies.contextCalibrationKey = async () => 'd'.repeat(64)
    dependencies.readOllamaThinking = async () => ({ values: ['low', 'medium', 'high'], default: 'medium' })
    const calibrate = vi.fn(async () => undefined)
    dependencies.calibrateOllamaContext = calibrate
    const manager = await createLocalModelRuntimeManager(dependencies)
    try {
      const state = await manager.setDefaultModel(id, true)
      expect(state.thinkingCapabilities).toEqual({ values: ['low', 'medium', 'high'], default: 'medium' })
      expect(calibrate).not.toHaveBeenCalled()
    } finally {
      await manager.dispose()
    }
  })

  it('prioritizes installed model selection over idle calibration and waits for actual cleanup', async () => {
    const id = 'qwen3.5-2b-ollama-q4-k-m'
    const target = 'gemma-4-e2b-it-q4-0'
    const { dependencies, readState } = harness({ selectedModelId: id, installedModelIds: [id, target] })
    dependencies.contextCalibrationKey = async () => 'b'.repeat(64)
    const entered = Promise.withResolvers<AbortSignal>()
    const cleanup = Promise.withResolvers<undefined>()
    dependencies.calibrateOllamaContext = async (_model, _key, signal) => {
      entered.resolve(signal)
      await cleanup.promise
      return undefined
    }
    const manager = await createLocalModelRuntimeManager(dependencies)
    const calibration = manager.refreshContextCalibration?.()
    try {
      const benchmark = await entered.promise
      const selection = manager.setDefaultModel(target, true)
      const controller = new AbortController()
      const cancelled = manager.interruptAutomaticCalibration?.(controller.signal)
      controller.abort()
      await expect(cancelled).rejects.toMatchObject({ name:'AbortError' })
      const ready = vi.fn()
      const waiting = manager.interruptAutomaticCalibration?.(new AbortController().signal).then(ready)
      await Promise.resolve()
      expect(ready).not.toHaveBeenCalled()
      expect(benchmark.aborted).toBe(true)
      expect(manager.snapshot().selectedModelId).toBe(id)
      expect(() => manager.acquireInference?.(id)).toThrow()
      await expect(manager.setDefaultModel(id, true)).rejects.toThrow('Se está seleccionando otro modelo local.')
      cleanup.resolve(undefined)
      expect((await selection).selectedModelId).toBe(target)
      await waiting
      expect(ready).toHaveBeenCalledOnce()
      expect(readState().selectedModelId).toBe(target)
      expect(manager.snapshot().calibratingContext).toBe(false)
      expect(dependencies.downloadArtifact).not.toHaveBeenCalled()
      const release = manager.acquireInference?.(target)
      release?.()
    } finally {
      cleanup.resolve(undefined)
      await calibration
      await manager.dispose()
    }
  })

  it('lets a local context negotiation interrupt an idle calibration', async () => {
    const id = 'qwen3.5-2b-ollama-q4-k-m'
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    dependencies.contextCalibrationKey = async () => 'b'.repeat(64)
    const entered = Promise.withResolvers<AbortSignal>()
    dependencies.calibrateOllamaContext = async (_model, _key, signal) => {
      entered.resolve(signal)
      await new Promise<void>((resolve) =>{  signal.addEventListener('abort', () => { resolve() }, { once: true }) })
      return undefined
    }
    const manager = await createLocalModelRuntimeManager(dependencies)
    const calibration = manager.refreshContextCalibration?.()
    try {
      const signal = await entered.promise
      const outcome = await manager.negotiateOllamaContext?.(id, 8192, new AbortController().signal)
      expect(signal.aborted).toBe(true)
      expect(outcome?.reason).toBe('metadata-unavailable')
    } finally {
      await manager.dispose()
      await calibration
    }
  })

  it('cancels an interactive wait without releasing a still-running calibration', async () => {
    const id = 'qwen3.5-2b-ollama-q4-k-m'
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    dependencies.contextCalibrationKey = async () => 'b'.repeat(64)
    const entered = Promise.withResolvers<AbortSignal>()
    const cleanup = Promise.withResolvers<undefined>()
    dependencies.calibrateOllamaContext = async (_model, _key, signal) => {
      entered.resolve(signal)
      await cleanup.promise
      return undefined
    }
    const manager = await createLocalModelRuntimeManager(dependencies)
    const calibration = manager.refreshContextCalibration?.()
    try {
      const benchmark = await entered.promise
      const caller = new AbortController()
      const wait = manager.interruptAutomaticCalibration?.(caller.signal)
      expect(benchmark.aborted).toBe(true)
      caller.abort(new Error('interactive request cancelled'))
      await expect(wait).rejects.toThrow('interactive request cancelled')
      expect(() => manager.acquireInference?.(id)).toThrow()
      cleanup.resolve(undefined)
      await calibration
      const release = manager.acquireInference?.(id)
      release?.()
    } finally {
      cleanup.resolve(undefined)
      await calibration
      await manager.dispose()
    }
  })

  it('defers automatic calibration of a verified resident runner even before interactive use', async () => {
    const tag = 'fixture:resident-before-first-turn'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const description = { tag, sizeBytes: 1_000_000_000, estimatedRamBytes: 2_000_000_000,
      contextWindow: 12288, nativeContextWindow: 262144, maxTokens: 2048,
      residentContextWindow: 12288, residentBytes: 2_000_000_000, residentVramBytes: 0 }
    dependencies.automaticContextCalibration = true
    dependencies.inspectOllamaModel = async () => description
    dependencies.listOllamaModels = async () => [description]
    dependencies.contextCalibrationKey = async () => 'a'.repeat(64)
    const calibrate = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['calibrateOllamaContext']>>(
      async (_model, key) => ({ key, nativeContext: 262144, maxAllocated: 12288, safeContext: 12288,
        samples: [{ context: 12288, bytes: 2_000_000_000, vramBytes: 0, freeRam: 4_000_000_000 }],
        stopReason: 'memory', checkedAt: new Date().toISOString() }))
    dependencies.calibrateOllamaContext = calibrate
    const manager = await createLocalModelRuntimeManager(dependencies)
    try {
      await manager.refreshContextCalibration?.()
      await manager.scanContextCalibrations?.()
      expect(calibrate).not.toHaveBeenCalled()
      expect(manager.selectedModelMetadata?.()?.residentContextWindow).toBe(12288)
      await manager.refreshContextCalibration?.(true, id)
      expect(calibrate).toHaveBeenCalledTimes(1)
    } finally {
      await manager.dispose()
    }
  })

  it('protects a recently used Ollama runner from automatic benchmark churn but permits later calibration', async () => {
    const id = 'qwen3.5-2b-ollama-q4-k-m'
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    dependencies.automaticContextCalibration = true
    dependencies.contextCalibrationKey = async () => 'a'.repeat(64)
    const calibrate = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['calibrateOllamaContext']>>(async () => undefined)
    dependencies.calibrateOllamaContext = calibrate
    const manager = await createLocalModelRuntimeManager(dependencies)
    const now = vi.spyOn(Date, 'now')
    const started = Date.now()
    try {
      await manager.interruptAutomaticCalibration?.(new AbortController().signal)
      await manager.refreshContextCalibration?.()
      await manager.scanContextCalibrations?.()
      expect(calibrate).not.toHaveBeenCalled()
      const release = manager.acquireInference?.(id)
      release?.()
      await manager.refreshContextCalibration?.()
      await manager.scanContextCalibrations?.()
      expect(calibrate).not.toHaveBeenCalled()
      now.mockReturnValue(started + 301_000)
      await manager.refreshContextCalibration?.()
      expect(calibrate).toHaveBeenCalledTimes(1)
    } finally {
      now.mockRestore()
      await manager.dispose()
    }
  })

  it('scans separate model profiles without changing selection or context preferences', async () => {
    const first = 'fixture:scan-first'
    const second = 'fixture:scan-second'
    const id1 = 'ollama:' + first
    const id2 = 'ollama:' + second
    const { dependencies, readState } = harness({ selectedModelId: id1, installedModelIds: [id1, id2],
      contextPreferences: { [id1]: 4096, [id2]: 'auto' } })
    const description = (tag: string) => ({ tag, sizeBytes: 1_000_000_000, estimatedRamBytes: 2_000_000_000,
      contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512 })
    dependencies.listOllamaModels = async () => [description(first), description(second)]
    dependencies.inspectOllamaModel = async tag => description(tag)
    let hardware = 'a'
    dependencies.contextCalibrationKey = async tag => (tag === first ? hardware : 'b').repeat(64)
    const calibrate = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['calibrateOllamaContext']>>(
      async (_model, key) => ({ key, nativeContext: 262144, maxAllocated: 8192, safeContext: 8192,
        samples: [{ context: 8192, bytes: 2_000_000_000, vramBytes: 0, freeRam: 4_000_000_000 }],
        stopReason: 'memory', checkedAt: new Date().toISOString() }))
    dependencies.calibrateOllamaContext = calibrate
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.scanContextCalibrations?.()
    await manager.scanContextCalibrations?.()
    expect(calibrate).toHaveBeenCalledTimes(2)
    expect(readState().contextCalibrations?.[id1]?.key).toBe('a'.repeat(64))
    expect(readState().contextCalibrations?.[id2]?.key).toBe('b'.repeat(64))
    expect(readState().selectedModelId).toBe(id1)
    expect(readState().contextPreferences).toEqual({ [id1]: 4096, [id2]: 'auto' })
    const release = manager.acquireInference?.(id1)
    hardware = 'c'
    await manager.scanContextCalibrations?.()
    expect(calibrate).toHaveBeenCalledTimes(2)
    release?.()
    await manager.scanContextCalibrations?.()
    expect(calibrate).toHaveBeenCalledTimes(3)
    expect(readState().contextCalibrations?.[id1]?.key).toBe('c'.repeat(64))
    expect(readState().contextCalibrations?.[id2]?.key).toBe('b'.repeat(64))
    expect(readState().selectedModelId).toBe(id1)
    await manager.dispose()
  })

  it('defers unselected model calibration while RAM is needed by the selected model', async () => {
    const first = 'fixture:selected-9b-memory'
    const second = 'fixture:unselected-2b-memory'
    const id1 = 'ollama:' + first
    const id2 = 'ollama:' + second
    const { dependencies } = harness({ selectedModelId: id1, installedModelIds: [id1, id2] })
    const description = (tag: string) => ({
      tag, sizeBytes: tag === first ? 5_780_090_581 : 1_600_000_000,
      estimatedRamBytes: tag === first ? 7_000_000_000 : 2_000_000_000,
      contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512,
    })
    dependencies.listOllamaModels = async () => [description(first), description(second)]
    dependencies.inspectOllamaModel = async tag => description(tag)
    dependencies.contextCalibrationKey = async () => 'd'.repeat(64)
    const calibrate = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['calibrateOllamaContext']>>(
      async () => undefined)
    dependencies.calibrateOllamaContext = calibrate
    vi.mocked(dependencies.freeMemoryBytes).mockReturnValue(3_713_892_352)
    const manager = await createLocalModelRuntimeManager(dependencies)
    try {
      await manager.refreshCatalog()
      await manager.refreshContextCalibration?.(false, id2)
      expect(calibrate).not.toHaveBeenCalled()
      vi.mocked(dependencies.freeMemoryBytes).mockReturnValue(16_000_000_000)
      await manager.refreshContextCalibration?.(false, id2)
      expect(calibrate).toHaveBeenCalledOnce()
      expect(manager.snapshot().selectedModelId).toBe(id1)
    } finally {
      await manager.dispose()
    }
  })

  it('does not automatically retry an interrupted or unverified calibration on restart', async () => {
    const tag = 'fixture:calibration-interrupted'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    dependencies.contextCalibrationKey = async () => 'c'.repeat(64)
    dependencies.inspectOllamaModel = async () => ({ tag, sizeBytes: 1_000_000_000, estimatedRamBytes: 2_000_000_000,
      contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512 })
    const calibrate = vi.fn(async () => { throw new Error('simulated interruption') })
    dependencies.calibrateOllamaContext = calibrate
    let manager = await createLocalModelRuntimeManager(dependencies)
    await manager.refreshSelectedOllamaContext()
    await manager.refreshContextCalibration?.()
    manager = await createLocalModelRuntimeManager(dependencies)
    await manager.refreshContextCalibration?.()
    expect(calibrate).toHaveBeenCalledTimes(1)
    expect(manager.snapshot().contextCalibration?.stopReason).toBe('unverified')
    await expect(manager.refreshContextCalibration?.(true, id)).rejects.toThrow()
    expect(calibrate).toHaveBeenCalledTimes(2)
  })

  it('reports an unlinked selection without trying to allocate or download it', async () => {
    const id = 'qwen3.5-2b-ollama-q4-k-m'
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [] })
    const warm = vi.fn(async () => undefined)
    dependencies.warmOllamaContext = warm
    const manager = await createLocalModelRuntimeManager(dependencies)
    expect(await manager.negotiateOllamaContext?.(id, 16384, new AbortController().signal)).toMatchObject({
      status: 'blocked', reason: 'model-not-linked', linked: false, requested: 16384,
    })
    expect(warm).not.toHaveBeenCalled()
  })

  it('negotiates beyond 32K, verifies residency, and respects the explicit preference', async () => {
    const tag = 'fixture:large-recovery'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const initial = { tag, sizeBytes: 2_000_000_000, estimatedRamBytes: 3_000_000_000,
      contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512 }
    dependencies.inspectOllamaModel = async () => initial
    const warm = vi.fn(async () => ({ ...initial, contextWindow: 262144, residentContextWindow: 262144, residentBytes: 6_000_000_000 }))
    dependencies.warmOllamaContext = warm
    const manager = await createLocalModelRuntimeManager(dependencies)
    const signal = new AbortController().signal
    await manager.negotiateOllamaContext?.(id, 262144, signal)
    expect(warm).toHaveBeenCalledWith(expect.objectContaining({ id, recoveryContextWindow: 262144 }), 262144, signal, 262144)
    expect(manager.selectedModelMetadata?.()?.contextWindow).toBe(262144)
    await manager.setContextPreference?.(id, 65536)
    warm.mockClear()
    await manager.negotiateOllamaContext?.(id, 131072, signal)
    expect(warm).not.toHaveBeenCalled()
    expect(manager.selectedModelMetadata?.()?.recoveryContextWindow).toBe(65536)
  })

  it('negotiates the request-sized allocation without forcing a 64K reload', async () => {
    const tag = 'fixture:intermediate-context'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const initial = { tag, sizeBytes: 2_000_000_000, estimatedRamBytes: 3_000_000_000,
      contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512 }
    dependencies.inspectOllamaModel = async () => initial
    const warm = vi.fn(async () => ({ ...initial, contextWindow: 12288, residentContextWindow: 12288, residentBytes: 3_000_000_000 }))
    dependencies.warmOllamaContext = warm
    const manager = await createLocalModelRuntimeManager(dependencies)
    const signal = new AbortController().signal
    await manager.negotiateOllamaContext?.(id, 12288, signal)
    expect(warm).toHaveBeenCalledWith(expect.objectContaining({ id }), 12288, signal, 12288)
    expect(manager.snapshot().lastRequiredContext).toBe(12288)
    expect(manager.selectedModelMetadata?.()?.contextWindow).toBe(12288)
  })

  it('retains a sufficient resident window below an optimistic capacity estimate', async () => {
    const tag = 'fixture:lightning-resident'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const initial = { tag, sizeBytes: 1_579_008_522, estimatedRamBytes: 3_000_000_000,
      contextWindow: 77824, nativeContextWindow: 262144, maxTokens: 2048,
      residentContextWindow: 20480, residentBytes: 2_367_663_634 }
    dependencies.inspectOllamaModel = async () => initial
    const warm = vi.fn(async () => ({ ...initial, residentContextWindow: 24576 }))
    dependencies.warmOllamaContext = warm
    const manager = await createLocalModelRuntimeManager(dependencies)
    try {
      const signal = new AbortController().signal
      expect(await manager.negotiateOllamaContext?.(id, 8192, signal)).toMatchObject({
        status: 'confirmed', reason: 'already-resident',
      })
      expect(warm).not.toHaveBeenCalled()
      expect(await manager.negotiateOllamaContext?.(id, 24576, signal)).toMatchObject({
        status: 'confirmed', reason: 'resident-verified',
      })
      expect(warm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id }), 24576, signal, 24576)
    } finally {
      await manager.dispose()
    }
  })

  it('recovers a timed-out context allocation only when fresh residency confirms the complete request', async () => {
    const tag = 'fixture:late-context-allocation'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const initial = { tag, sizeBytes: 1_579_008_522, estimatedRamBytes: 5_000_000_000,
      contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512 }
    let resident = false
    dependencies.inspectOllamaModel = async () => resident
      ? { ...initial, contextWindow: 69632, residentContextWindow: 69632, residentBytes: 5_000_000_000 }
      : initial
    const warm = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['warmOllamaContext']>>(async () => {
      resident = true
      throw new DOMException('Timed out', 'TimeoutError')
    })
    dependencies.warmOllamaContext = warm
    vi.mocked(dependencies.freeMemoryBytes).mockReturnValue(8_500_000_000)
    const manager = await createLocalModelRuntimeManager(dependencies)
    try {
      expect(await manager.negotiateOllamaContext?.(id, 65383, new AbortController().signal)).toMatchObject({
        status: 'confirmed', reason: 'resident-verified',
      })
      expect(manager.selectedModelMetadata?.()).toMatchObject({ residentContextWindow: 69632 })
      expect(warm).toHaveBeenCalledTimes(1)
    } finally {
      await manager.dispose()
    }
  })

  it('distinguishes a timeout from context overflow without inventing resident capacity', async () => {
    const tag = 'fixture:unconfirmed-context-timeout'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    dependencies.inspectOllamaModel = async () => ({
      tag, sizeBytes: 1_579_008_522, estimatedRamBytes: 5_000_000_000,
      contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512,
    })
    const warm = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['warmOllamaContext']>>(async () => {
      throw new DOMException('Timed out', 'TimeoutError')
    })
    dependencies.warmOllamaContext = warm
    vi.mocked(dependencies.freeMemoryBytes).mockReturnValue(8_500_000_000)
    const manager = await createLocalModelRuntimeManager(dependencies)
    try {
      expect(await manager.negotiateOllamaContext?.(id, 69581, new AbortController().signal)).toMatchObject({
        status: 'blocked', reason: 'context-recovery-timeout',
      })
      expect(warm).toHaveBeenCalledTimes(1)
    } finally {
      await manager.dispose()
    }
  })

  it('does not reload a cold model repeatedly after a physical memory abort', async () => {
    const tag = 'fixture:cold-pressure-cooldown'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const initial = { tag, sizeBytes: 5_780_090_581, estimatedRamBytes: 7_000_000_000,
      contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512 }
    dependencies.inspectOllamaModel = async () => initial
    const warm = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['warmOllamaContext']>>(async () => {
      throw new LocalModelRuntimeFault('context-recovery-memory-pressure', 'Physical RAM reserve reached')
    })
    dependencies.warmOllamaContext = warm
    vi.mocked(dependencies.freeMemoryBytes).mockReturnValue(8_063_954_944)
    const manager = await createLocalModelRuntimeManager(dependencies)
    try {
      const signal = new AbortController().signal
      expect(await manager.negotiateOllamaContext?.(id, 8192, signal)).toMatchObject({
        status: 'blocked', reason: 'context-recovery-memory-pressure',
      })
      expect(await manager.negotiateOllamaContext?.(id, 8192, signal)).toMatchObject({
        status: 'blocked', reason: 'context-recovery-memory-pressure',
      })
      expect(warm).toHaveBeenCalledTimes(1)
      vi.mocked(dependencies.freeMemoryBytes).mockReturnValue(9_200_000_000)
      warm.mockResolvedValueOnce({ ...initial, contextWindow: 8192, residentContextWindow: 8192, residentBytes: 6_000_000_000 })
      expect(await manager.negotiateOllamaContext?.(id, 8192, signal)).toMatchObject({
        status: 'confirmed', reason: 'resident-verified',
      })
      expect(warm).toHaveBeenCalledTimes(2)
    } finally {
      await manager.dispose()
    }
  })

  it('does not repeatedly warm or evict the selected runner when warm reclamation frees no RAM', async () => {
    const tag = 'fixture:warm-admission-no-headroom'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    dependencies.inspectOllamaModel = async () => ({
      tag, sizeBytes: 1_579_008_522, estimatedRamBytes: 4_500_000_000,
      contextWindow: 69_632, nativeContextWindow: 262144, maxTokens: 2048,
      residentContextWindow: 53_248, residentBytes: 4_500_000_000,
      residentVramBytes: 0, kvBytesPerToken: 49_152,
    })
    const warm = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['warmOllamaContext']>>()
      .mockRejectedValue(new LocalModelRuntimeFault('context-recovery-admission', 'admitted 69632, minimum 77824'))
    dependencies.warmOllamaContext = warm
    dependencies.reclaimIdleOllama = vi.fn(async () => undefined)
    vi.mocked(dependencies.freeMemoryBytes).mockReturnValue(3_299_622_912)
    const manager = await createLocalModelRuntimeManager(dependencies)
    try {
      const signal = new AbortController().signal
      expect(await manager.negotiateOllamaContext?.(id, 77_824, signal)).toMatchObject({
        status: 'blocked', reason: 'context-recovery-admission',
      })
      expect(warm).toHaveBeenCalledTimes(1)
      expect(dependencies.reclaimIdleOllama).toHaveBeenCalledExactlyOnceWith(tag, signal)
      expect(manager.snapshot().selectedModelId).toBe(id)
    } finally {
      await manager.dispose()
    }
  })

  it('reclaims idle memory on warm admission failure without discarding the selected context', async () => {
    const tag = 'fixture:warm-admission-recovery'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const initial = { tag, sizeBytes: 1_579_008_522, estimatedRamBytes: 4_500_000_000,
      contextWindow: 69_632, nativeContextWindow: 262144, maxTokens: 2048,
      residentContextWindow: 53_248, residentBytes: 4_500_000_000,
      residentVramBytes: 0, kvBytesPerToken: 49_152 }
    dependencies.inspectOllamaModel = async () => initial
    const warm = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['warmOllamaContext']>>()
      .mockRejectedValueOnce(new LocalModelRuntimeFault('context-recovery-admission', 'admitted 69632, minimum 77824'))
      .mockResolvedValueOnce({ ...initial, contextWindow: 77_824, residentContextWindow: 77_824, residentBytes: 5_700_000_000 })
    dependencies.warmOllamaContext = warm
    vi.mocked(dependencies.freeMemoryBytes).mockReturnValue(3_299_622_912)
    const reclaim = vi.fn(async () => {
      vi.mocked(dependencies.freeMemoryBytes).mockReturnValue(4_500_000_000)
    })
    dependencies.reclaimIdleOllama = reclaim
    const manager = await createLocalModelRuntimeManager(dependencies)
    try {
      const signal = new AbortController().signal
      expect(await manager.negotiateOllamaContext?.(id, 77_824, signal)).toMatchObject({
        status: 'confirmed', reason: 'resident-verified',
      })
      expect(reclaim).toHaveBeenCalledExactlyOnceWith(tag, signal)
      expect(warm).toHaveBeenCalledTimes(2)
      expect(warm).toHaveBeenLastCalledWith(expect.objectContaining({ id }), 77_824, signal, 77_824)
      expect(manager.snapshot().selectedModelId).toBe(id)
    } finally {
      await manager.dispose()
    }
  })

  it('reclaims idle runner memory and retries the same cold model once', async () => {
    const tag = 'fixture:auto-memory-recovery'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const initial = { tag, sizeBytes: 3_000_000_000, estimatedRamBytes: 4_000_000_000,
      contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512 }
    dependencies.inspectOllamaModel = async () => initial
    const warm = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['warmOllamaContext']>>()
      .mockRejectedValueOnce(new LocalModelRuntimeFault('context-recovery-memory-pressure', 'Physical RAM reserve reached'))
      .mockResolvedValueOnce({ ...initial, contextWindow: 8192, residentContextWindow: 8192, residentBytes: 4_000_000_000 })
    dependencies.warmOllamaContext = warm
    vi.mocked(dependencies.freeMemoryBytes).mockReturnValue(4_500_000_000)
    const reclaim = vi.fn(async () => {
      vi.mocked(dependencies.freeMemoryBytes).mockReturnValue(6_500_000_000)
    })
    dependencies.reclaimIdleOllama = reclaim
    const manager = await createLocalModelRuntimeManager(dependencies)
    try {
      const signal = new AbortController().signal
      expect(await manager.negotiateOllamaContext?.(id, 8192, signal)).toMatchObject({
        status: 'confirmed', reason: 'resident-verified',
      })
      expect(reclaim).toHaveBeenCalledExactlyOnceWith(tag, signal)
      expect(warm).toHaveBeenCalledTimes(2)
      expect(warm).toHaveBeenLastCalledWith(expect.objectContaining({ id }), 8192, signal, 8192)
      expect(manager.snapshot().selectedModelId).toBe(id)
    } finally {
      await manager.dispose()
    }
  })

  it('does not retry a cold load when reclamation frees no measured RAM', async () => {
    const tag = 'fixture:auto-memory-no-headroom'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    dependencies.inspectOllamaModel = async () => ({ tag, sizeBytes: 3_000_000_000,
      estimatedRamBytes: 4_000_000_000, contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512 })
    const warm = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['warmOllamaContext']>>()
      .mockRejectedValue(new LocalModelRuntimeFault('context-recovery-memory-pressure', 'Physical RAM reserve reached'))
    dependencies.warmOllamaContext = warm
    dependencies.reclaimIdleOllama = vi.fn(async () => undefined)
    vi.mocked(dependencies.freeMemoryBytes).mockReturnValue(4_500_000_000)
    const manager = await createLocalModelRuntimeManager(dependencies)
    try {
      const signal = new AbortController().signal
      expect(await manager.negotiateOllamaContext?.(id, 8192, signal)).toMatchObject({
        status: 'blocked', reason: 'context-recovery-memory-pressure',
      })
      expect(warm).toHaveBeenCalledTimes(1)
      expect(dependencies.reclaimIdleOllama).toHaveBeenCalledExactlyOnceWith(tag, signal)
    } finally {
      await manager.dispose()
    }
  })

  it('regression: reclaims idle runner memory and retries the same cold model once', async () => {
    const tag = 'fixture:auto-memory-recovery'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const initial = { tag, sizeBytes: 3_000_000_000, estimatedRamBytes: 4_000_000_000,
      contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512 }
    dependencies.inspectOllamaModel = async () => initial
    const warm = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['warmOllamaContext']>>()
      .mockRejectedValueOnce(new LocalModelRuntimeFault('context-recovery-memory-pressure', 'Physical RAM reserve reached'))
      .mockResolvedValueOnce({ ...initial, contextWindow: 8192, residentContextWindow: 8192, residentBytes: 4_000_000_000 })
    dependencies.warmOllamaContext = warm
    vi.mocked(dependencies.freeMemoryBytes).mockReturnValue(4_500_000_000)
    const reclaim = vi.fn(async () => {
      vi.mocked(dependencies.freeMemoryBytes).mockReturnValue(6_500_000_000)
    })
    dependencies.reclaimIdleOllama = reclaim
    const manager = await createLocalModelRuntimeManager(dependencies)
    try {
      const signal = new AbortController().signal
      expect(await manager.negotiateOllamaContext?.(id, 8192, signal)).toMatchObject({
        status: 'confirmed', reason: 'resident-verified',
      })
      expect(reclaim).toHaveBeenCalledExactlyOnceWith(tag, signal)
      expect(warm).toHaveBeenCalledTimes(2)
      expect(warm).toHaveBeenLastCalledWith(expect.objectContaining({ id }), 8192, signal, 8192)
      expect(manager.snapshot().selectedModelId).toBe(id)
    } finally {
      await manager.dispose()
    }
  })

  it('regression: does not retry a cold load when reclamation frees no measured RAM', async () => {
    const tag = 'fixture:auto-memory-no-headroom'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    dependencies.inspectOllamaModel = async () => ({ tag, sizeBytes: 3_000_000_000,
      estimatedRamBytes: 4_000_000_000, contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512 })
    const warm = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['warmOllamaContext']>>()
      .mockRejectedValue(new LocalModelRuntimeFault('context-recovery-memory-pressure', 'Physical RAM reserve reached'))
    dependencies.warmOllamaContext = warm
    dependencies.reclaimIdleOllama = vi.fn(async () => undefined)
    vi.mocked(dependencies.freeMemoryBytes).mockReturnValue(4_500_000_000)
    const manager = await createLocalModelRuntimeManager(dependencies)
    try {
      const signal = new AbortController().signal
      expect(await manager.negotiateOllamaContext?.(id, 8192, signal)).toMatchObject({
        status: 'blocked', reason: 'context-recovery-memory-pressure',
      })
      expect(warm).toHaveBeenCalledTimes(1)
      expect(dependencies.reclaimIdleOllama).toHaveBeenCalledExactlyOnceWith(tag, signal)
    } finally {
      await manager.dispose()
    }
  })

  it('publishes a verified smaller resident allocation without claiming the larger request succeeded', async () => {
    const tag = 'fixture:partial-resident-recovery'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const initial = { tag, sizeBytes: 2_000_000_000, estimatedRamBytes: 3_000_000_000,
      contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512 }
    dependencies.inspectOllamaModel = async () => initial
    dependencies.warmOllamaContext = async () => ({ ...initial, contextWindow: 8192,
      residentContextWindow: 8192, residentBytes: 3_000_000_000 })
    const manager = await createLocalModelRuntimeManager(dependencies)
    try {
      const outcome = await manager.negotiateOllamaContext?.(id, 16384, new AbortController().signal)
      expect(outcome).toMatchObject({ status: 'blocked', reason: 'resident-below-request', requested: 16384 })
      expect(manager.selectedModelMetadata?.()).toMatchObject({ contextWindow: 8192, residentContextWindow: 8192 })
    } finally {
      await manager.dispose()
    }
  })

  it('refreshes a saved Ollama model capacity before catalog discovery or inference', async () => {
    const tag = 'hf.co/fixture/qwen35:context'
    const id = `ollama:${tag}`
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const inspect = vi.fn(async () => ({
      tag, sizeBytes: 3_000_000_000, estimatedRamBytes: 4_000_000_000,
      residentBytes: 3_500_000_000, residentContextWindow: 4096,
      contextWindow: 20_480, nativeContextWindow: 262_144, maxTokens: 2_048,
    }))
    dependencies.inspectOllamaModel = inspect
    const manager = await createLocalModelRuntimeManager(dependencies)
    expect(manager.selectedModelMetadata?.()).toBeUndefined()

    await manager.refreshSelectedOllamaContext()

    expect(inspect).toHaveBeenCalledWith(tag, 0)
    expect(manager.selectedModelMetadata?.()).toMatchObject({ id, contextWindow: 20_480, residentContextWindow: 4096 })
    expect(dependencies.probeOllamaModel).not.toHaveBeenCalled()
  })

  it('downloads an Ollama tag only after an explicit install request, while unlink remains non-destructive', async () => {
    const tag = 'gemma4:e2b'
    const id = `ollama:${tag}`
    const { dependencies, readState } = harness()
    let physicallyInstalled = false
    dependencies.probeOllamaModel = vi.fn(async (model) => {
      if (!physicallyInstalled) throw new LocalModelRuntimeFault('ollama-model-missing', `missing ${model}`)
    })
    dependencies.pullOllamaModel = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['pullOllamaModel']>>(async (_tag, onProgress) => {
      physicallyInstalled = true
      onProgress({ receivedBytes: 1_000, totalBytes: 1_000 })
    })
    dependencies.listOllamaModels = vi.fn(async () => physicallyInstalled
      ? [{ tag, sizeBytes: 1_000, estimatedRamBytes: 4_000_000,
        contextWindow: 4_096, maxTokens: 256 }] : [])
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.install(id)
    expect(dependencies.pullOllamaModel).toHaveBeenCalledWith(tag, expect.any(Function))
    expect(readState().installedModelIds).toContain(id)
    await manager.uninstall(id)
    expect(dependencies.deleteOllamaModel).toBeUndefined()
    expect(readState().installedModelIds).not.toContain(id)
  })

  it('only permanently deletes Ollama files through the separate method', async () => {
    const tag = 'gemma4:e2b'
    const id = `ollama:${tag}`
    const { dependencies } = harness()
    dependencies.listOllamaModels = vi.fn(async () => [{
      tag, sizeBytes: 1_000, estimatedRamBytes: 2_000, contextWindow: 4_096, maxTokens: 256,
    }])
    dependencies.deleteOllamaModel = vi.fn(async () => undefined)
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.refreshCatalog()
    await manager.install(id)
    expect(dependencies.deleteOllamaModel).not.toHaveBeenCalled()
    await manager.deleteOllamaModel(id)
    expect(dependencies.deleteOllamaModel).toHaveBeenCalledTimes(1)
    expect(dependencies.deleteOllamaModel).toHaveBeenCalledWith(tag)
  })
})

describe('verified local acceleration', () => {
  it('uses GPU fitting with unchanged context', async () => {
    const { dependencies } = harness({ installedModelIds: ['gemma-4-e2b-it-q4-0'] })
    dependencies.prepareAcceleratedRuntime = vi.fn(async () => 'vulkan-llama-server.exe')
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.ensureRunning()
    expect(vi.mocked(dependencies.spawnServer).mock.calls[0]![0]).toBe('vulkan-llama-server.exe')
    expect(vi.mocked(dependencies.spawnServer).mock.calls[0]![1]).toEqual(expect.arrayContaining([
      '--ctx-size', '131072', '--parallel', '1', '--n-gpu-layers', 'auto', '--fit-target', '1024',
    ]))
  })

  it('stops an unhealthy GPU candidate and falls back to CPU once', async () => {
    const { dependencies, server } = harness({ installedModelIds: ['gemma-4-e2b-it-q4-0'] })
    dependencies.prepareAcceleratedRuntime = vi.fn(async () => 'vulkan-llama-server.exe')
    vi.mocked(dependencies.probeHealth).mockRejectedValueOnce(new Error('GPU unavailable'))
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.ensureRunning()
    expect(server.stop).toHaveBeenCalledTimes(1)
    expect(dependencies.spawnServer).toHaveBeenCalledTimes(2)
    expect(vi.mocked(dependencies.spawnServer).mock.calls[1]![1]).toEqual(expect.arrayContaining([
      '--ctx-size', '131072', '--n-gpu-layers', '0',
    ]))
    expect(manager.snapshot().phase).toBe('running')
  })
})

describe('managed GGUF adaptive context', () => {
  it('rejects a pinned context when RAM drops below the safe requirement', async () => {
    const { dependencies } = harness({ installedModelIds: ['gemma-4-e2b-it-q4-0'] })
    dependencies.resolveManagedContext = vi.fn((_model, free) => free > 15.5e9 ? 16384 : 4096)
    const manager = await createLocalModelRuntimeManager(dependencies)
    expect(manager.selectedModelMetadata?.()?.contextWindow).toBe(16384)

    // Admission must reject an unsafe launch rather than silently shrink the prepared context.
    dependencies.freeMemoryBytes = vi.fn(() => 9e9)
    await expect(manager.ensureRunning()).rejects.toMatchObject({ code: 'insufficient-memory' })
    expect(dependencies.spawnServer).not.toHaveBeenCalled()
    expect(manager.selectedModelMetadata?.()?.contextWindow).toBe(16384)

    // RAM has recovered enough for the pinned context, but not enough to reselect it.
    dependencies.freeMemoryBytes = vi.fn(() => 15e9)
    await manager.ensureRunning()
    expect(manager.selectedModelMetadata?.()?.contextWindow).toBe(16384)
    expect(vi.mocked(dependencies.spawnServer).mock.calls[0]![1]).toEqual(expect.arrayContaining(['--ctx-size', '16384']))
    expect(dependencies.resolveManagedContext).toHaveBeenCalledTimes(1)
  })
})

describe('adaptive startup admission under memory pressure', () => {
  it('admits a verified GPU before rejecting a CPU-sized memory estimate', async () => {
    const id = 'gemma-4-e2b-it-q4-0'
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    dependencies.freeMemoryBytes = vi.fn(() => 5_000_000_000)
    dependencies.prepareAcceleratedRuntime = vi.fn(async () => 'gpu-server.exe')
    dependencies.dedicatedGpuFreeBytes = vi.fn(async () => 6 * 1024 ** 3)
    dependencies.prepareDflashDraft = vi.fn(async () => 'draft.gguf')
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.ensureRunning()
    expect(dependencies.spawnServer).toHaveBeenCalledTimes(1)
    expect(vi.mocked(dependencies.spawnServer).mock.calls[0]![0]).toBe('gpu-server.exe')
    expect(dependencies.prepareDflashDraft).not.toHaveBeenCalled()
    expect(manager.selectedModelMetadata?.()?.id).toBe(id)
  })

  it('does not count unknown GPU memory or start an unsafe CPU fallback', async () => {
    const id = 'gemma-4-e2b-it-q4-0'
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    dependencies.freeMemoryBytes = vi.fn(() => 5_000_000_000)
    dependencies.prepareAcceleratedRuntime = vi.fn(async () => 'gpu-server.exe')
    const manager = await createLocalModelRuntimeManager(dependencies)
    await expect(manager.ensureRunning()).rejects.toMatchObject({ code: 'insufficient-memory' })
    expect(dependencies.spawnServer).not.toHaveBeenCalled()
  })

  it('stops the failed GPU and does not launch CPU when RAM remains insufficient', async () => {
    const id = 'gemma-4-e2b-it-q4-0'
    const { dependencies, server } = harness({ selectedModelId: id, installedModelIds: [id] })
    dependencies.freeMemoryBytes = vi.fn(() => 5_000_000_000)
    dependencies.prepareAcceleratedRuntime = vi.fn(async () => 'gpu-server.exe')
    dependencies.dedicatedGpuFreeBytes = vi.fn(async () => 6 * 1024 ** 3)
    vi.mocked(dependencies.probeHealth).mockRejectedValueOnce(new Error('GPU unavailable'))
    const manager = await createLocalModelRuntimeManager(dependencies)
    await expect(manager.ensureRunning()).rejects.toThrow()
    expect(dependencies.spawnServer).toHaveBeenCalledTimes(1)
    expect(server.stop).toHaveBeenCalledTimes(1)
  })
})


describe('hot model removal', () => {
  const active = 'gemma-4-e2b-it-q4-0'
  const other = 'qwen3.5-4b-q4-k-m'
  it('removes an inactive GGUF while preserving the running model and its endpoint', async () => {
    const { dependencies, server } = harness({ selectedModelId: active, installedModelIds: [active, other] })
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.ensureRunning()
    const before = manager.snapshot()
    const release = manager.acquireInference?.(active)
    try {
      const after = await manager.uninstall(other)
      expect(after).toMatchObject({ phase: 'running', selectedModelId: active, pid: before.pid, baseUrl: before.baseUrl, installedModelIds: [active] })
      expect(server.stop).not.toHaveBeenCalled()
    } finally { release?.() }
  })
  it('does not interrupt inference when the selected model is removed', async () => {
    const { dependencies, server } = harness({ selectedModelId: active, installedModelIds: [active, other] })
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.ensureRunning()
    const release = manager.acquireInference?.(active)
    try {
      await expect(manager.uninstall(active)).rejects.toMatchObject({ code: 'local-model-busy' })
      expect(server.stop).not.toHaveBeenCalled()
      expect(dependencies.remove).not.toHaveBeenCalled()
    } finally { release?.() }
    const after = await manager.uninstall(active)
    expect(after).toMatchObject({ phase: 'running', selectedModelId: other, installedModelIds: [other] })
    expect(server.stop).toHaveBeenCalledTimes(1)
  })
  it('deletes an unrelated Ollama tag without stopping a managed GGUF', async () => {
    const tag = 'hot-removal-test:latest'
    const id = `ollama:${tag}`
    const { dependencies, server } = harness({ selectedModelId: active, installedModelIds: [active, id] })
    let deleted = false
    dependencies.listOllamaModels = vi.fn(async () => deleted ? [] : [{
      tag, sizeBytes: 1000, estimatedRamBytes: 2000, contextWindow: 4096, maxTokens: 256,
    }])
    dependencies.deleteOllamaModel = vi.fn(async () => { deleted = true })
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.refreshCatalog()
    await manager.ensureRunning()
    const after = await manager.deleteOllamaModel(id)
    expect(after).toMatchObject({ phase: 'running', selectedModelId: active, installedModelIds: [active] })
    expect(dependencies.deleteOllamaModel).toHaveBeenCalledWith(tag)
    expect(server.stop).not.toHaveBeenCalled()
  })
})


it('accepts a long install immediately, rejects duplicate requests, and publishes completion', async () => {
  const { dependencies } = harness()
  const id = 'gemma-4-e2b-it-q4-0'
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  vi.mocked(dependencies.downloadArtifact).mockImplementationOnce(async (request) => {
    await gate
    return { path: request.destinationPath, bytes: request.expectedSizeBytes ?? 0 }
  })
  const manager = await createLocalModelRuntimeManager(dependencies)
  expect(manager.beginInstall!(id).phase).toBe('installing')
  expect(() => manager.beginInstall!(id)).toThrow(/instalación/)
  release()
  await vi.waitFor(() =>{  expect(manager.snapshot().phase).toBe('ready') })
  expect(manager.snapshot().installedModelIds).toContain(id)
})

it('publishes a rejected queued install and allows retry', async () => {
  const { dependencies } = harness()
  const manager = await createLocalModelRuntimeManager(dependencies)
  expect(manager.beginInstall!('unknown-model-id').phase).toBe('installing')
  await vi.waitFor(() =>{  expect(manager.snapshot().phase).toBe('error') })
  expect(manager.snapshot().error?.code).toBe('unknown-model')
  expect(manager.beginInstall!('gemma-4-e2b-it-q4-0').error).toBeUndefined()
  await vi.waitFor(() =>{  expect(manager.snapshot().phase).toBe('ready') })
})


it('publishes the exact installation target and stage, then the completed receipt', async () => {
  const { dependencies } = harness()
  const manager = await createLocalModelRuntimeManager(dependencies)
  const id = 'gemma-4-e2b-it-q4-0'
  const stages: string[] = []
  manager.subscribe((value) => { if (value.installation) stages.push(value.installation.stage) })
  expect(manager.beginInstall!(id).installation?.modelId).toBe(id)
  await vi.waitFor(() =>{  expect(manager.snapshot().installation?.stage).toBe('complete') })
  expect(stages).toEqual(expect.arrayContaining(['runtime-download', 'runtime-extract', 'model-download', 'verifying', 'complete']))
})

it('clears the startup phase after a port allocation failure and permits installation', async () => {
  const id = 'gemma-4-e2b-it-q4-0'
  const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
  vi.mocked(dependencies.allocatePort).mockRejectedValueOnce(new Error('port unavailable'))
  const manager = await createLocalModelRuntimeManager(dependencies)
  await expect(manager.ensureRunning()).rejects.toThrow('port unavailable')
  expect(manager.snapshot().phase).toBe('error')
  expect(manager.snapshot().error?.code).toBe('start-failed')
  expect(manager.beginInstall!(id).phase).toBe('installing')
  await vi.waitFor(() =>{  expect(manager.snapshot().phase).toBe('ready') })
})

it('reports an active inference instead of a fictitious installation and permits retry after release', async () => {
  const id = 'gemma-4-e2b-it-q4-0'
  const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
  const manager = await createLocalModelRuntimeManager(dependencies)
  const release = manager.acquireInference!(id)
  try {
    expect(() => manager.beginInstall!(id)).toThrow(/1 solicitud/)
    expect(manager.snapshot().installation).toBeUndefined()
  } finally {
    release()
  }
  expect(manager.beginInstall!(id).phase).toBe('installing')
  await vi.waitFor(() =>{  expect(manager.snapshot().phase).toBe('ready') })
})

describe('independent Ollama download lifecycle', () => {
  it.each([false, true])('keeps the selected model usable during a second model pull (failure=%s)', async (fail) => {
    const selected = 'qwen3.5-2b-ollama-q4-k-m'
    const tag = 'phoenix-test-background:latest'
    const target = 'ollama:' + tag
    const { dependencies, readState } = harness({ selectedModelId: selected, installedModelIds: [selected] })
    let installed = false
    let releasePull!: () => void
    const gate = new Promise<void>((resolve) => { releasePull = resolve })
    dependencies.probeOllamaModel = vi.fn(async (name) => {
      if (name === tag && !installed) throw new LocalModelRuntimeFault('ollama-model-missing', 'fixture missing')
    })
    dependencies.pullOllamaModel = vi.fn(async (_name, progress) => {
      progress({ receivedBytes: 1, totalBytes: 2 })
      await gate
      if (fail) throw new Error('fixture pull failed')
      installed = true
    })
    const manager = await createLocalModelRuntimeManager(dependencies)
    const endpoint = await manager.ensureRunning()
    const release = manager.acquireInference!(selected)
    try {
      expect(manager.beginInstall!(target).phase).toBe('running')
      await vi.waitFor(() =>{  expect(manager.snapshot().installation?.stage).toBe('model-download') })
      expect(await manager.ensureRunning()).toBe(endpoint)
      const concurrent = manager.acquireInference!(selected)
      concurrent()
      expect(() => manager.acquireInference!(target)).toThrow()
      await expect(manager.setDefaultModel(target)).rejects.toMatchObject({ code: 'local-model-busy' })
    } finally {
      release()
      releasePull()
    }
    await vi.waitFor(() =>{  expect(manager.snapshot().installation?.stage).toBe(fail ? 'failed' : 'complete') })
    expect(manager.snapshot().phase).toBe('running')
    expect(manager.snapshot().selectedModelId).toBe(selected)
    expect(readState().selectedModelId).toBe(selected)
    expect(readState().installedModelIds.includes(target)).toBe(!fail)
    expect(await manager.ensureRunning()).toBe(endpoint)
    const again = manager.acquireInference!(selected)
    again()
  })
})


it('defers a foreign Ollama resident and retries a stale deferred profile without repeating completed probes', async () => {
  const tag = 'fixture:deferred-calibration'
  const id = 'ollama:' + tag
  const key = 'd'.repeat(64)
  const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
  dependencies.contextCalibrationKey = async () => key
  dependencies.inspectOllamaModel = async () => ({
    tag, sizeBytes: 1_000_000_000, estimatedRamBytes: 2_000_000_000,
    contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512,
  })
  const calibrate = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['calibrateOllamaContext']>>()
    .mockResolvedValueOnce({ key, nativeContext: 262144, maxAllocated: 0, safeContext: 0,
      samples: [], stopReason: 'other-resident', checkedAt: new Date(Date.now() - 31_000).toISOString() })
    .mockResolvedValueOnce({ key, nativeContext: 262144, maxAllocated: 16384, safeContext: 16384,
      samples: [{ context: 16384, bytes: 2_000_000_000, vramBytes: 0, freeRam: 4_000_000_000 }],
      stopReason: 'memory', checkedAt: new Date().toISOString() })
  dependencies.calibrateOllamaContext = calibrate
  const manager = await createLocalModelRuntimeManager(dependencies)
  await manager.refreshContextCalibration?.(true, id)
  expect(manager.snapshot().contextCalibration?.stopReason).toBe('other-resident')
  await manager.refreshContextCalibration?.()
  await manager.refreshContextCalibration?.()
  expect(calibrate).toHaveBeenCalledTimes(2)
  expect(manager.snapshot().contextCalibration?.safeContext).toBe(16384)
})

describe('owned memory turn', () => {
  const gib = 1024 ** 3
  async function fixture() {
    const model = { id: 'strata:memory-fixture', backend: 'strata', strataId: 'memory-fixture',
      strataModelName: 'memory-fixture', displayName: 'Memory fixture', contextWindow: 131072,
      maxTokens: 131071, sizeBytes: 20 * gib, estimatedRamBytes: 25 * gib, recommended: false,
      profileHash: 'a'.repeat(64) } as const
    const catalog = vi.spyOn(strata, 'listInstalledStrataModels').mockResolvedValue([model])
    const { dependencies } = harness({ selectedModelId: model.id, installedModelIds: [model.id] })
    dependencies.enableStrata = true
    const events: string[] = []
    let ram = 9 * gib
    let releasedRam = 28 * gib
    dependencies.freeMemoryBytes = () => { events.push('measure'); return ram }
    const start = vi.spyOn(strata, 'startInstalledStrata').mockImplementation(async (entry) => {
      events.push('start:' + String(entry.profileHash))
      ram = 9 * gib
      return { baseUrl: 'http://127.0.0.1:17842/v1', pid: 4242, releaseIfExited: () => false,
        stop: async () => { events.push('stop'); ram = releasedRam } }
    })
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.start()
    events.length = 0
    return { manager, model, events, start, catalog,
      setReleasedRam: (bytes: number) => { releasedRam = bytes },
      cleanup: () => { start.mockRestore(); catalog.mockRestore() } }
  }

  it('fences Strata maintenance from before the media shutdown through model restoration', async () => {
    const f = await fixture()
    let held = false
    const hold = vi.spyOn(strataMaintenance, 'holdStrataLifecycle').mockImplementation(() => {
      held = true
      f.events.push('hold')
      return () => { held = false; f.events.push('release') }
    })
    const wait = vi.spyOn(strataMaintenance, 'waitForStrataMaintenance').mockImplementation(async () => {
      expect(held).toBe(true)
      f.events.push('wait')
    })
    try {
      await expect(f.manager.withImageGpuTurn!(async () => {
        f.events.push('render')
        expect(held).toBe(true)
        return 'png'
      }, new AbortController().signal)).resolves.toBe('png')
      expect(f.events).toEqual(['hold', 'wait', 'stop', 'render', 'start:' + f.model.profileHash, 'release'])
      expect(held).toBe(false)
      expect(f.manager.snapshot().phase).toBe('running')
    } finally { hold.mockRestore(); wait.mockRestore(); f.cleanup() }
  })

  it('keeps the maintenance hold during early publication and releases after restoration fails', async () => {
    const f = await fixture()
    let held = false
    const hold = vi.spyOn(strataMaintenance, 'holdStrataLifecycle').mockImplementation(() => {
      held = true
      return () => { held = false }
    })
    const wait = vi.spyOn(strataMaintenance, 'waitForStrataMaintenance').mockResolvedValue(undefined)
    const restore = Promise.withResolvers<never>()
    void restore.promise.catch(() => {})
    f.start.mockImplementationOnce(async () => await restore.promise)
    try {
      const result = await f.manager.withImageGpuTurn!(async () => 'png', new AbortController().signal,
        { publishBeforeRestore: true })
      expect(result).toBe('png')
      expect(held).toBe(true)
      const finished = f.manager.waitForMediaRestore!(new AbortController().signal)
      restore.reject(new Error('restoration failed'))
      await expect(finished).rejects.toThrow()
      expect(held).toBe(false)
    } finally {
      restore.reject(new Error('restore cancelled'))
      await f.manager.waitForMediaRestore!(new AbortController().signal).catch(() => {})
      hold.mockRestore(); wait.mockRestore(); f.cleanup()
    }
  })

  it('leaves the runtime running when existing maintenance cannot finish and releases its reservation', async () => {
    const f = await fixture()
    const release = vi.fn()
    const hold = vi.spyOn(strataMaintenance, 'holdStrataLifecycle').mockReturnValue(release)
    const wait = vi.spyOn(strataMaintenance, 'waitForStrataMaintenance').mockRejectedValue(new Error('maintenance busy'))
    const render = vi.fn(async () => 'png')
    try {
      await expect(f.manager.withImageGpuTurn!(render, new AbortController().signal)).rejects.toThrow('maintenance busy')
      expect(render).not.toHaveBeenCalled()
      expect(f.events).toEqual([])
      expect(f.manager.snapshot().phase).toBe('running')
      expect(release).toHaveBeenCalledTimes(1)
    } finally { hold.mockRestore(); wait.mockRestore(); f.cleanup() }
  })

  it('waits for active inference and restores the same profile after render-only work', async () => {
    const f = await fixture()
    try {
      const release = f.manager.acquireInference!(f.model.id)
      const job = f.manager.withOwnedMemoryTurn!(async () => {
        f.events.push('render')
        expect(() => f.manager.acquireInference!(f.model.id)).toThrow()
        await expect(f.manager.start()).rejects.toMatchObject({ code: 'local-model-busy' })
        return 'wav'
      }, new AbortController().signal, { minimumAvailableBytes: 14 * gib, waitMs: 1000 })
      expect(f.events).toEqual([])
      release()
      expect(await job).toBe('wav')
      expect(f.events).toEqual(['stop', 'measure', 'render', 'start:' + f.model.profileHash])
      expect(f.manager.snapshot().phase).toBe('running')
    } finally { f.cleanup() }
  })

  it('times out without stopping a busy runtime, including cancellation while queued', async () => {
    const f = await fixture()
    try {
      const release = f.manager.acquireInference!(f.model.id)
      const options = { minimumAvailableBytes: 14 * gib, waitMs: 20 }
      const render = vi.fn(async () => 'wav')
      await expect(f.manager.withOwnedMemoryTurn!(render, new AbortController().signal, options))
        .rejects.toMatchObject({ code: 'local-model-busy' })
      const controller = new AbortController()
      const job = f.manager.withOwnedMemoryTurn!(render, controller.signal, { ...options, waitMs: 1000 })
      controller.abort()
      await expect(job).rejects.toMatchObject({ name: 'AbortError' })
      expect(render).not.toHaveBeenCalled()
      expect(f.events).toEqual([])
      release()
    } finally { f.cleanup() }
  })

  it('does not render on insufficient measured RAM and restores after cancellation or error', async () => {
    const f = await fixture()
    try {
      const options = { minimumAvailableBytes: 14 * gib, waitMs: 0 }
      const render = vi.fn(async () => 'wav')
      f.setReleasedRam(13 * gib)
      await expect(f.manager.withOwnedMemoryTurn!(render, new AbortController().signal, options)).rejects.toThrow(/memoria/i)
      expect(render).not.toHaveBeenCalled()
      expect(f.manager.snapshot().phase).toBe('running')
      f.setReleasedRam(28 * gib)
      await expect(f.manager.withOwnedMemoryTurn!(async () => { throw Error('render failed') }, new AbortController().signal, options)).rejects.toThrow('render failed')
      const controller = new AbortController()
      await expect(f.manager.withOwnedMemoryTurn!(async () => { controller.abort(); return 'discard' }, controller.signal, options)).rejects.toMatchObject({ name: 'AbortError' })
      expect(f.start).toHaveBeenCalledTimes(4)
      expect(f.manager.snapshot().phase).toBe('running')
    } finally { f.cleanup() }
  })

  it('serializes two render jobs through complete restoration without racing inference or stopping a user process', async () => {
    const f = await fixture()
    try {
      const ready = Promise.withResolvers<undefined>()
      const complete = Promise.withResolvers<undefined>()
      const options = { minimumAvailableBytes: 14 * gib, waitMs: 1000 }
      const first = f.manager.withOwnedMemoryTurn!(async () => {
        f.events.push('first')
        ready.resolve(undefined)
        await complete.promise
        return 1
      }, new AbortController().signal, options)
      await ready.promise
      const second = f.manager.withOwnedMemoryTurn!(async () => {
        f.events.push('second')
        return 2
      }, new AbortController().signal, options)
      await expect(f.manager.stop()).rejects.toMatchObject({ code: 'local-model-busy' })
      expect(f.events).toEqual(['stop', 'measure', 'first'])
      complete.resolve(undefined)
      expect(await Promise.all([first, second])).toEqual([1, 2])
      expect(f.events).toEqual([
        'stop', 'measure', 'first', 'start:' + f.model.profileHash,
        'stop', 'measure', 'second', 'start:' + f.model.profileHash,
      ])
    } finally { f.cleanup() }
  })

  it('holds the same media fence through restoration and refuses a changed profile', async () => {
    const f = await fixture()
    try {
      const options = { minimumAvailableBytes: 14 * gib, waitMs: 0 }
      await expect(f.manager.withOwnedMemoryTurn!(async () => {
        await expect(f.manager.withImageGpuTurn!(async () => 'png', new AbortController().signal)).rejects.toThrow()
        await expect(f.manager.setMode('off')).rejects.toMatchObject({ code: 'local-model-busy' })
        f.catalog.mockResolvedValue([{ ...f.model, profileHash: 'b'.repeat(64) }])
        return 'wav'
      }, new AbortController().signal, options)).rejects.toThrow(/perfil/i)
      expect(f.start).toHaveBeenCalledTimes(1)
    } finally { f.cleanup() }
  })
  it('runs an admitted expert on the existing GPU handoff and publishes only verified output', async () => {
    const f = await fixture()
    try {
      const request = { expertId: 'music-original', intent: 'generate-original', modality: 'text', locale: 'es-DO', attachments: [] } as const
      const available = [{ expertId: 'music-original', status: 'qualified', assets: [] }] as const
      const result = await runExpertGpuTurn(f.manager, request, available, {
        minimumAvailableBytes: 14 * gib, minimumGpuBytes: 9 * gib, waitMs: 1000,
        measureGpuBytes: async () => { f.events.push('gpu'); return 10 * gib },
        execute: async () => { f.events.push('expert'); return 'wav' },
        verifyOutput: async (value) => { f.events.push('verify'); return value === 'wav' },
      }, new AbortController().signal)
      expect(result).toBe('wav')
      expect(f.events).toEqual(['stop', 'measure', 'gpu', 'expert', 'verify', 'start:' + f.model.profileHash])
      expect(f.manager.snapshot().phase).toBe('running')
    } finally { f.cleanup() }
  })

  it('waits inside the owned GPU fence for delayed dedicated memory release', async () => {
    const f = await fixture()
    try {
      const request = { expertId:'music-original',intent:'generate-original',modality:'text',locale:'es-DO',attachments:[] } as const
      const available = [{ expertId:'music-original',status:'qualified',assets:[] }] as const
      let reads=0
      const result=await runExpertGpuTurn(f.manager,request,available,{
        minimumAvailableBytes:14*gib,minimumGpuBytes:9*gib,waitMs:1000,gpuWaitMs:1000,
        measureGpuBytes:async()=>{f.events.push('gpu');return ++reads===1?8*gib:10*gib},
        execute:async()=>{f.events.push('expert');return 'wav'},
        verifyOutput:async()=>true,
      },new AbortController().signal)
      expect(result).toBe('wav')
      expect(f.events).toEqual(['stop','measure','gpu','gpu','expert','start:'+f.model.profileHash])
    } finally { f.cleanup() }
  })

  it('does not hand over GPU for unqualified experts or start with insufficient VRAM', async () => {
    const f = await fixture()
    try {
      const request = { expertId: 'music-original', intent: 'generate-original', modality: 'text', locale: 'es-DO', attachments: [] } as const
      const execute = vi.fn(async () => 'wav')
      const job = { minimumAvailableBytes: 14 * gib, minimumGpuBytes: 9 * gib, waitMs: 0, gpuWaitMs: 0,
        measureGpuBytes: async () => 8 * gib, execute, verifyOutput: async () => true }
      await expect(runExpertGpuTurn(f.manager, request, [{ expertId:'music-original',status:'downloaded',assets:[] }], job,
        new AbortController().signal)).rejects.toThrow('expert-not-qualified')
      expect(f.events).toEqual([])
      await expect(runExpertGpuTurn(f.manager, request, [{ expertId:'music-original',status:'qualified',assets:[] }], job,
        new AbortController().signal)).rejects.toThrow('expert-insufficient-vram')
      expect(execute).not.toHaveBeenCalled()
      expect(f.manager.snapshot().phase).toBe('running')
      expect(f.events).toEqual(['stop','measure','start:' + f.model.profileHash])
    } finally { f.cleanup() }
  })

  it('restores on invalid expert output and cancellation before returning an artifact', async () => {
    const f = await fixture()
    try {
      const request = { expertId: 'music-original', intent: 'generate-original', modality: 'text', locale: 'es-DO', attachments: [] } as const
      const available = [{ expertId: 'music-original', status: 'qualified', assets: [] }] as const
      const job = { minimumAvailableBytes: 14 * gib, minimumGpuBytes: 9 * gib, waitMs: 0, gpuWaitMs: 0,
        measureGpuBytes: async () => 10 * gib, execute: async () => 'wav', verifyOutput: async () => false }
      await expect(runExpertGpuTurn(f.manager, request, available, job, new AbortController().signal)).rejects.toThrow('expert-output-invalid')
      const controller = new AbortController()
      await expect(runExpertGpuTurn(f.manager, request, available, { ...job, execute: async () => { controller.abort(); return 'wav' } },
        controller.signal)).rejects.toMatchObject({ name:'AbortError' })
      expect(f.manager.snapshot().phase).toBe('running')
      expect(f.start).toHaveBeenCalledTimes(3)
    } finally { f.cleanup() }
  })

})

it('limits replaced-lease recovery to always-on and clears only a proven recovered Strata error', async () => {
  const model={ id:'strata:stale-lease-fixture',backend:'strata',strataId:'stale-lease-fixture',
    strataModelName:'stale-lease-fixture',displayName:'Recovery fixture',contextWindow:8192,maxTokens:8191,
    sizeBytes:1,estimatedRamBytes:1,recommended:false,vision:true,profileHash:'b'.repeat(64) } as const
  const catalog=vi.spyOn(strata,'listInstalledStrataModels').mockResolvedValue([model])
  const start=vi.spyOn(strata,'startInstalledStrata')
    .mockRejectedValueOnce(new Error('old lease cannot be used'))
    .mockResolvedValueOnce({ baseUrl:'http://127.0.0.1:17842/v1',releaseIfExited:()=>false,stop:async()=>{} })
  try {
    const { dependencies }=harness({ selectedModelId:model.id,installedModelIds:[model.id] })
    dependencies.enableStrata=true
    const manager=await createLocalModelRuntimeManager(dependencies)
    await expect(manager.start()).rejects.toMatchObject({ code:'strata-start-failed' })
    expect(manager.snapshot().error?.code).toBe('strata-start-failed')
    expect(start).toHaveBeenNthCalledWith(1,model,17842,false)
    const recovered=await manager.setMode('always-on')
    expect(start).toHaveBeenNthCalledWith(2,model,17842,true)
    expect(recovered.phase).toBe('running')
    expect(recovered.strataActive).toBe(true)
    expect(recovered.error).toBeUndefined()
    expect(recovered.pid).toBeUndefined()
  } finally {start.mockRestore();catalog.mockRestore()}
})
