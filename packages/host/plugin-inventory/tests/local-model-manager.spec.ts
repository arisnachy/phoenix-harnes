import { describe, expect, it, vi } from 'vitest'
import { createLocalModelPaths } from '../src/local-model/paths.js'
import { getLocalModel } from '../src/local-model/catalog.js'
import { estimateNativePromptTokens, observeNativePromptTokens } from '../src/local-model/ollama-native-chat.js'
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

  it.each([
    { action: 'off', outcome: 'ready' },
    { action: 'off', outcome: 'failed' },
    { action: 'stop', outcome: 'ready' },
  ] as const)('preserves $action when a pending Ollama probe returns $outcome', async ({ action, outcome }) => {
    const id = 'qwen3.5-2b-ollama-q4-k-m'
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const entered = Promise.withResolvers<undefined>()
    const probe = Promise.withResolvers<undefined>()
    vi.mocked(dependencies.probeOllamaModel).mockImplementationOnce(async () => {
      entered.resolve(undefined)
      return probe.promise
    })
    const manager = await createLocalModelRuntimeManager(dependencies)
    const startup = manager.ensureRunning()
    const result = expect(startup).rejects.toMatchObject({
      code: action === 'off' ? 'local-model-disabled' : 'local-model-busy',
    })
    await entered.promise
    if (action === 'off') await manager.setMode('off')
    else await manager.stop()
    if (outcome === 'ready') probe.resolve(undefined)
    else probe.reject(new Error('Late daemon error'))
    await result
    const stopped = manager.snapshot()
    expect(stopped).toMatchObject({
      phase: 'ready', mode: action === 'off' ? 'off' : 'on-demand', selectedModelId: id,
    })
    expect(stopped.baseUrl).toBeUndefined()
    expect(stopped.error).toBeUndefined()
    await manager.setMode('on-demand')
    await expect(manager.ensureRunning()).resolves.toBe('http://127.0.0.1:11434/v1')
    expect(dependencies.probeOllamaModel).toHaveBeenCalledTimes(2)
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

  it('shares overlapping Ollama context probes without caching a completed allocation', async () => {
    const tag = 'hf.co/fixture/qwen35:coalesced-context'
    const id = `ollama:${tag}`
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const observation = { tag, sizeBytes: 3_000_000_000, estimatedRamBytes: 4_000_000_000,
      contextWindow: 20_480, nativeContextWindow: 262_144, maxTokens: 2048 }
    const firstProbe = Promise.withResolvers<typeof observation>()
    const inspect = vi.fn(async () => ({ ...observation, contextWindow: 8_192 }))
      .mockImplementationOnce(async () => firstProbe.promise)
    dependencies.inspectOllamaModel = inspect
    const manager = await createLocalModelRuntimeManager(dependencies)

    const first = manager.refreshSelectedOllamaContext()
    const second = manager.refreshSelectedOllamaContext()
    try {
      expect(inspect).toHaveBeenCalledOnce()
    } finally {
      firstProbe.resolve(observation)
      await Promise.all([first, second])
    }
    expect(manager.selectedModelMetadata?.()).toMatchObject({ id, contextWindow: 20_480 })

    await manager.refreshSelectedOllamaContext()
    expect(inspect).toHaveBeenCalledTimes(2)
    expect(manager.selectedModelMetadata?.()).toMatchObject({ id, contextWindow: 8_192 })
    expect(dependencies.probeOllamaModel).not.toHaveBeenCalled()
  })

  it('uses only the measured resident window when an established model loses description metadata', async () => {
    const tag = 'hf.co/fixture/qwen35:partial-metadata'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const cold = { tag, sizeBytes: 3_000_000_000, estimatedRamBytes: 4_000_000_000,
      contextWindow: 4096, maxTokens: 512, residentBytes: 4_000_000_000 }
    dependencies.inspectOllamaModel = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['inspectOllamaModel']>>()
      .mockResolvedValueOnce({ ...cold, nativeContextWindow: 65_536, contextWindow: 32_768,
        residentContextWindow: 16_384, maxTokens: 2048, capabilities: ['completion', 'tools'] })
      .mockResolvedValueOnce({ ...cold, residentContextWindow: 8192 })
      .mockResolvedValueOnce({ ...cold, residentContextWindow: 16_384 })
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.refreshSelectedOllamaContext()
    expect(manager.selectedModelMetadata()).toMatchObject({ contextWindow: 32_768 })
    await manager.refreshSelectedOllamaContext()
    expect(manager.selectedModelMetadata()).toMatchObject({
      contextWindow: 8192, nativeContextWindow: 65_536, residentContextWindow: 8192,
      maxTokens: 1024, capabilities: ['completion', 'tools'],
    })
    await manager.refreshSelectedOllamaContext()
    expect(manager.selectedModelMetadata()).toMatchObject({ contextWindow: 16_384, maxTokens: 2048 })
    expect(dependencies.probeOllamaModel).not.toHaveBeenCalled()
  })

  it('does not infer a native ceiling from a resident-only report for an unknown model', async () => {
    const tag = 'hf.co/fixture/qwen35:unverified-ceiling'
    const id = 'ollama:' + tag
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    dependencies.inspectOllamaModel = vi.fn(async () => ({
      tag, sizeBytes: 3_000_000_000, estimatedRamBytes: 4_000_000_000,
      contextWindow: 4096, maxTokens: 512, residentBytes: 4_000_000_000, residentContextWindow: 16_384,
    }))
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.refreshSelectedOllamaContext()
    expect(manager.selectedModelMetadata()).toBeUndefined()
  })

  it('withdraws an old resident context after Ollama confirms the model is no longer loaded', async () => {
    const tag = 'hf.co/fixture/qwen35:unloaded-context'
    const id = `ollama:${tag}`
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const cold = { tag, sizeBytes: 3_000_000_000, estimatedRamBytes: 4_000_000_000,
      contextWindow: 4096, maxTokens: 512 }
    dependencies.inspectOllamaModel = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['inspectOllamaModel']>>()
      .mockResolvedValue({ ...cold, confirmedNotResident: true })
      .mockResolvedValueOnce({
        ...cold, contextWindow: 20_480, maxTokens: 2048, nativeContextWindow: 262_144,
        residentBytes: 4_000_000_000, residentContextWindow: 16_384,
      })
      .mockResolvedValueOnce(cold)
    const manager = await createLocalModelRuntimeManager(dependencies)

    await manager.refreshSelectedOllamaContext()
    expect(manager.selectedModelMetadata()).toMatchObject({ contextWindow: 20_480, residentContextWindow: 16_384 })
    await manager.refreshSelectedOllamaContext()
    // An unavailable inspection is not evidence of an unload.
    expect(manager.selectedModelMetadata()).toMatchObject({ contextWindow: 20_480, residentContextWindow: 16_384 })
    await manager.refreshSelectedOllamaContext()
    expect(manager.selectedModelMetadata()).toMatchObject({ id, contextWindow: 4096, maxTokens: 512, nativeContextWindow: 262_144 })
    expect(manager.selectedModelMetadata()?.residentContextWindow).toBeUndefined()
    expect(dependencies.probeOllamaModel).not.toHaveBeenCalled()
  })

  it('retains a newer selected context observation when an older catalog scan completes', async () => {
    const tag = 'hf.co/fixture/qwen35:catalog-race'
    const id = `ollama:${tag}`
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const cold = { tag, sizeBytes: 3_000_000_000, estimatedRamBytes: 4_000_000_000,
      contextWindow: 4096, maxTokens: 512, nativeContextWindow: 262_144 }
    const cached = { ...cold, contextWindow: 20_480, maxTokens: 2048,
      residentBytes: 4_000_000_000, residentContextWindow: 16_384 }
    const scan = Promise.withResolvers<(typeof cached | typeof cold)[]>()
    dependencies.listOllamaModels = vi.fn(async () => scan.promise)
    dependencies.inspectOllamaModel = vi.fn(async () => cold)
    const manager = await createLocalModelRuntimeManager(dependencies)
    const refresh = manager.refreshCatalog()
    try {
      expect(dependencies.listOllamaModels).toHaveBeenCalledOnce()
      await manager.refreshSelectedOllamaContext()
      expect(manager.selectedModelMetadata()).toMatchObject({ id, contextWindow: 4096 })
    } finally {
      scan.resolve([cached, { ...cold, tag: 'fixture:other' }])
      await refresh
    }
    expect(manager.selectedModelMetadata()).toMatchObject({ id, contextWindow: 4096 })
    expect(manager.selectedModelMetadata()?.residentContextWindow).toBeUndefined()
    expect(manager.snapshot().ollamaInstalledModelIds).toContain('ollama:fixture:other')
  })

  it('does not replace a newer successful catalog observation with an older selected probe', async () => {
    const tag = 'hf.co/fixture/qwen35:context-race'
    const id = `ollama:${tag}`
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const cold = { tag, sizeBytes: 3_000_000_000, estimatedRamBytes: 4_000_000_000,
      contextWindow: 4096, maxTokens: 512, nativeContextWindow: 262_144 }
    const earlier = Promise.withResolvers<typeof cold>()
    dependencies.inspectOllamaModel = vi.fn(async () => earlier.promise)
    dependencies.listOllamaModels = vi.fn(async () => [cold])
    const manager = await createLocalModelRuntimeManager(dependencies)
    const probe = manager.refreshSelectedOllamaContext()
    try {
      expect(dependencies.inspectOllamaModel).toHaveBeenCalledOnce()
      await manager.refreshCatalog()
      expect(manager.selectedModelMetadata()).toMatchObject({ id, contextWindow: 4096 })
    } finally {
      earlier.resolve({ ...cold, contextWindow: 20_480 })
      await probe
    }
    expect(manager.selectedModelMetadata()).toMatchObject({ id, contextWindow: 4096 })
  })

  it('ignores a stale context probe when a selected Ollama model is switched away and back', async () => {
    const tag = 'hf.co/fixture/qwen35:context-selection'
    const id = `ollama:${tag}`
    const gguf = 'gemma-4-e2b-it-q4-0'
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id, gguf] })
    const observation = { tag, sizeBytes: 3_000_000_000, estimatedRamBytes: 4_000_000_000,
      contextWindow: 20_480, nativeContextWindow: 262_144, maxTokens: 2048 }
    const staleProbe = Promise.withResolvers<typeof observation>()
    const inspect = vi.fn(async () => ({ ...observation, contextWindow: 8_192 }))
      .mockResolvedValueOnce(observation)
      .mockImplementationOnce(async () => staleProbe.promise)
    dependencies.inspectOllamaModel = inspect
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.refreshSelectedOllamaContext()
    const stale = manager.refreshSelectedOllamaContext()

    try {
      await manager.setDefaultModel(gguf)
      await manager.setDefaultModel(id)
      await manager.refreshSelectedOllamaContext()
      expect(inspect).toHaveBeenCalledTimes(3)
      expect(manager.selectedModelMetadata?.()).toMatchObject({ id, contextWindow: 8_192 })
    } finally {
      staleProbe.resolve(observation)
      await stale
    }
    expect(manager.selectedModelMetadata?.()).toMatchObject({ id, contextWindow: 8_192 })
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

  it('drops learned prompt sizing only after the Ollama model is physically deleted', async () => {
    const tag = 'calibration-lifecycle:latest'
    const alias = 'calibration-lifecycle'
    const unrelated = 'calibration-untouched:latest'
    const id = `ollama:${tag}`
    const { dependencies } = harness()
    let deleted = false
    const deleteModel = vi.fn(async () => { deleted = true })
    dependencies.deleteOllamaModel = deleteModel
    dependencies.listOllamaModels = vi.fn(async () => deleted ? [] : [
      { tag, sizeBytes: 1_000, estimatedRamBytes: 2_000, contextWindow: 4_096, maxTokens: 256 },
    ])
    const manager = await createLocalModelRuntimeManager(dependencies)
    await manager.refreshCatalog()
    await manager.install(id)
    for (const name of [tag, alias, unrelated]) observeNativePromptTokens(name, 3_500, 2_000)

    await manager.uninstall(id)
    expect(estimateNativePromptTokens(tag, 3_500)).toBeGreaterThan(1_000)
    await manager.install(id)
    deleteModel.mockRejectedValueOnce(new Error('synthetic deletion failure'))
    await expect(manager.deleteOllamaModel(id)).rejects.toThrow('synthetic deletion failure')
    expect(estimateNativePromptTokens(tag, 3_500)).toBeGreaterThan(1_000)
    await manager.deleteOllamaModel(id)
    expect(estimateNativePromptTokens(tag, 3_500)).toBe(1_000)
    expect(estimateNativePromptTokens(alias, 3_500)).toBe(1_000)
    expect(estimateNativePromptTokens(unrelated, 3_500)).toBeGreaterThan(1_000)
  })

  it('drops only the replaced Ollama tag calibration when the catalog sees a new digest', async () => {
    const tag = 'catalog-rotation:latest'
    const other = 'catalog-stable:latest'
    const prefix = { sizeBytes: 1_000, estimatedRamBytes: 2_000, contextWindow: 4_096, maxTokens: 256 }
    const id = `ollama:${tag}`
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    let digest: string | undefined = 'a'.repeat(64)
    let conflictingAlias = false
    const list = vi.fn(async () => [
      { ...prefix, tag, ...(digest === undefined ? {} : { installedDigest: digest }) },
      { ...prefix, tag: other, installedDigest: 'b'.repeat(64) },
      ...(conflictingAlias ? [{ ...prefix, tag: 'catalog-rotation', installedDigest: 'd'.repeat(64) }] : []),
    ])
    dependencies.listOllamaModels = list
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const manager = await createLocalModelRuntimeManager(dependencies)
      await manager.refreshCatalog()
      for (const model of [tag, other]) observeNativePromptTokens(model, 3_500, 2_000)
      for (const incomplete of [undefined, 'not a digest', 'a'.repeat(64)]) {
        digest = incomplete
        now += 16_000
        await manager.refreshCatalog()
        expect(estimateNativePromptTokens(tag, 3_500)).toBeGreaterThan(1_000)
      }
      digest = 'c'.repeat(64)
      conflictingAlias = true
      now += 16_000
      await manager.refreshCatalog()
      expect(estimateNativePromptTokens(tag, 3_500)).toBeGreaterThan(1_000)
      conflictingAlias = false
      const release = manager.acquireInference?.(id)
      try {
        now += 16_000
        await manager.refreshCatalog()
        expect(estimateNativePromptTokens(tag, 3_500)).toBeGreaterThan(1_000)
      } finally {
        release?.()
      }
      now += 16_000
      await manager.refreshCatalog()
      expect(estimateNativePromptTokens(tag, 3_500)).toBe(1_000)
      expect(estimateNativePromptTokens(other, 3_500)).toBeGreaterThan(1_000)
    } finally {
      clock.mockRestore()
    }
  })

  it('checks replacement digests even after an incomplete inventory omits the tag', async () => {
    const tag = 'synthetic-catalog-gap:latest'
    const id = `ollama:${tag}`
    const { dependencies } = harness({ selectedModelId: id, installedModelIds: [id] })
    const row = { tag, sizeBytes: 1_000, estimatedRamBytes: 2_000, contextWindow: 4_096, maxTokens: 256 }
    let digest: string | undefined = 'a'.repeat(64)
    dependencies.listOllamaModels = vi.fn(async () => digest === undefined ? [] : [{ ...row, installedDigest: digest }])
    dependencies.inspectOllamaModel = vi.fn(async () => undefined)
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const manager = await createLocalModelRuntimeManager(dependencies)
      await manager.refreshCatalog()
      observeNativePromptTokens(tag, 3_500, 2_000)
      digest = undefined
      now += 16_000
      await manager.refreshCatalog()
      expect(estimateNativePromptTokens(tag, 3_500)).toBeGreaterThan(1_000)
      await manager.refreshSelectedOllamaContext()
      expect(dependencies.inspectOllamaModel).toHaveBeenCalledExactlyOnceWith(tag, expect.any(Number))
      digest = 'b'.repeat(64)
      now += 16_000
      await manager.refreshCatalog()
      expect(estimateNativePromptTokens(tag, 3_500)).toBe(1_000)
    } finally {
      clock.mockRestore()
    }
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
  it.each(['off', 'stop'])('honors %s while a managed GGUF port is still being allocated', async (action) => {
    const id = 'gemma-4-e2b-it-q4-0'
    const { dependencies } = harness({ installedModelIds: [id] })
    const entered = Promise.withResolvers<undefined>()
    const port = Promise.withResolvers<number>()
    dependencies.allocatePort = vi.fn(() => {
      entered.resolve(undefined)
      return port.promise
    })
    const manager = await createLocalModelRuntimeManager(dependencies)
    const result = expect(manager.ensureRunning()).rejects.toMatchObject({
      code: action === 'off' ? 'local-model-disabled' : 'local-model-busy',
    })
    await entered.promise
    if (action === 'off') await manager.setMode('off')
    else await manager.stop()
    port.resolve(17842)
    await result
    expect(dependencies.spawnServer).not.toHaveBeenCalled()
    expect(manager.snapshot()).toMatchObject({ phase: 'ready', mode: action === 'off' ? 'off' : 'on-demand' })
    expect(manager.snapshot().baseUrl).toBeUndefined()
  })

  it('does not start a CPU fallback when a pending GPU health probe fails after switching off', async () => {
    const id = 'gemma-4-e2b-it-q4-0'
    const { dependencies, server } = harness({ installedModelIds: [id] })
    dependencies.prepareAcceleratedRuntime = vi.fn(async () => 'gpu-server.exe')
    const entered = Promise.withResolvers<undefined>()
    const health = Promise.withResolvers<undefined>()
    vi.mocked(dependencies.probeHealth).mockImplementationOnce(() => {
      entered.resolve(undefined)
      return health.promise
    })
    const manager = await createLocalModelRuntimeManager(dependencies)
    const result = expect(manager.ensureRunning()).rejects.toMatchObject({ code: 'local-model-disabled' })
    await entered.promise
    await manager.setMode('off')
    health.reject(new Error('Late synthetic GPU error'))
    await result
    expect(server.stop).toHaveBeenCalledTimes(1)
    expect(dependencies.spawnServer).toHaveBeenCalledTimes(1)
    expect(manager.snapshot()).toMatchObject({ phase: 'ready', mode: 'off' })
    expect(manager.snapshot().error).toBeUndefined()
    await manager.setMode('on-demand')
    await expect(manager.ensureRunning()).resolves.toBe('http://127.0.0.1:17842/v1')
    expect(dependencies.spawnServer).toHaveBeenCalledTimes(2)
  })

  it('remeasures context when a previously running backend exits', async () => {
    const { dependencies } = harness({ installedModelIds: ['gemma-4-e2b-it-q4-0'] })
    let free = 15e9
    dependencies.freeMemoryBytes = vi.fn(() => free)
    const plan = vi.fn<NonNullable<LocalModelRuntimeManagerDependencies['resolveManagedContext']>>(
      (_model, measured) => measured > 15.5e9 ? 16384 : 4096,
    )
    dependencies.resolveManagedContext = plan
    const exits: Array<(error?: Error) => void> = []
    const spawn = vi.fn<LocalModelRuntimeManagerDependencies['spawnServer']>((_executable, _args, onExit) => {
      if (onExit !== undefined) exits.push(onExit)
      return { pid: 4200 + exits.length, stop: async () => {} }
    })
    dependencies.spawnServer = spawn
    const manager = await createLocalModelRuntimeManager(dependencies)
    expect(manager.selectedModelMetadata()?.contextWindow).toBe(4096)
    await manager.ensureRunning()
    expect(spawn.mock.calls[0]?.[1]).toEqual(expect.arrayContaining(['--ctx-size', '4096']))

    free = 16e9
    expect(manager.selectedModelMetadata()?.contextWindow).toBe(4096)
    expect(plan).toHaveBeenCalledOnce()
    exits[0]?.(new Error('Synthetic runtime exit'))
    expect(manager.snapshot().phase).toBe('error')

    expect(manager.selectedModelMetadata()).toMatchObject({ id: 'gemma-4-e2b-it-q4-0', contextWindow: 16384 })
    await manager.ensureRunning()
    expect(spawn.mock.calls[1]?.[1]).toEqual(expect.arrayContaining(['--ctx-size', '16384']))
    expect(plan).toHaveBeenCalledTimes(2)
    free = 15e9
    exits[0]?.(new Error('Late event from previous process'))
    expect(manager.snapshot().phase).toBe('running')
    expect(manager.selectedModelMetadata()?.contextWindow).toBe(16384)
    expect(plan).toHaveBeenCalledTimes(2)
  })

  it('pins metadata before launch and does not change it while memory fluctuates', async () => {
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
  await vi.waitFor(() => expect(manager.snapshot().phase).toBe('ready'))
  expect(manager.snapshot().installedModelIds).toContain(id)
})

it('publishes a rejected queued install and allows retry', async () => {
  const { dependencies } = harness()
  const manager = await createLocalModelRuntimeManager(dependencies)
  expect(manager.beginInstall!('unknown-model-id').phase).toBe('installing')
  await vi.waitFor(() => expect(manager.snapshot().phase).toBe('error'))
  expect(manager.snapshot().error?.code).toBe('unknown-model')
  expect(manager.beginInstall!('gemma-4-e2b-it-q4-0').error).toBeUndefined()
  await vi.waitFor(() => expect(manager.snapshot().phase).toBe('ready'))
})


it('publishes the exact installation target and stage, then the completed receipt', async () => {
  const { dependencies } = harness()
  const manager = await createLocalModelRuntimeManager(dependencies)
  const id = 'gemma-4-e2b-it-q4-0'
  const stages: string[] = []
  manager.subscribe((value) => { if (value.installation) stages.push(value.installation.stage) })
  expect(manager.beginInstall!(id).installation?.modelId).toBe(id)
  await vi.waitFor(() => expect(manager.snapshot().installation?.stage).toBe('complete'))
  expect(stages).toEqual(expect.arrayContaining(['runtime-download', 'runtime-extract', 'model-download', 'verifying', 'complete']))
})

it('reports an active response separately from installation and accepts the retry after release', async () => {
  const { dependencies } = harness()
  const manager = await createLocalModelRuntimeManager(dependencies)
  const id = 'gemma-4-e2b-it-q4-0'
  const release = manager.acquireInference!(id)
  try {
    expect(manager.snapshot().installation).toBeUndefined()
    expect(() => manager.beginInstall!(id)).toThrow('El modelo local está respondiendo.')
    expect(dependencies.downloadArtifact).not.toHaveBeenCalled()
  } finally {
    release()
  }
  expect(manager.beginInstall!(id).phase).toBe('installing')
  await vi.waitFor(() => expect(manager.snapshot().installation?.stage).toBe('complete'))
})

it('reports an outstanding engine start, even before the visible phase becomes starting', async () => {
  const id = 'gemma-4-e2b-it-q4-0'
  const { dependencies } = harness({ installedModelIds: [id] })
  const pathCheck = Promise.withResolvers<boolean>()
  vi.mocked(dependencies.pathExists).mockReturnValueOnce(pathCheck.promise)
  const manager = await createLocalModelRuntimeManager(dependencies)
  const running = manager.ensureRunning()
  try {
    expect(manager.snapshot()).toMatchObject({ phase: 'ready' })
    expect(manager.snapshot().installation).toBeUndefined()
    expect(() => manager.beginInstall!(id)).toThrow('El motor local se está preparando.')
    expect(dependencies.downloadArtifact).not.toHaveBeenCalled()
  } finally {
    pathCheck.resolve(true)
    await running
    await manager.dispose()
  }
})

it.each(['complete', 'failed'] as const)('keeps the live Ollama model selected during a separate download: %s', async (stage) => {
  const active = 'qwen3.5-2b-ollama-q4-k-m'
  const tag = 'finix-install-fixture:latest'
  const incoming = 'ollama:' + tag
  const { dependencies, readState } = harness({ selectedModelId: active, installedModelIds: [active] })
  const pull = Promise.withResolvers<void>()
  let downloaded = false
  dependencies.probeOllamaModel = vi.fn(async (requested) => {
    if (requested === tag && !downloaded) throw new LocalModelRuntimeFault('ollama-model-missing', 'Fixture missing')
  })
  dependencies.pullOllamaModel = vi.fn(async () => { await pull.promise; downloaded = true })
  const manager = await createLocalModelRuntimeManager(dependencies)
  const endpoint = await manager.ensureRunning()
  const alreadyResponding = manager.acquireInference!(active)
  try {
    expect(manager.beginInstall!(incoming)).toMatchObject({ phase: 'running', selectedModelId: active })
    await vi.waitFor(() => expect(dependencies.pullOllamaModel).toHaveBeenCalledOnce())
    const release = manager.acquireInference!(active)
    try {
      expect(await manager.ensureRunning()).toBe(endpoint)
      expect(() => manager.acquireInference!(incoming)).toThrow()
      if (stage === 'complete') pull.resolve()
      else pull.reject(new Error('Fixture download failed'))
      await vi.waitFor(() => expect(manager.snapshot().installation?.stage).toBe(stage))
      expect(readState().installedModelIds.includes(incoming)).toBe(stage === 'complete')
      expect(manager.snapshot()).toMatchObject({ phase: 'running', selectedModelId: active, baseUrl: endpoint })
    } finally {
      release()
    }
  } finally {
    alreadyResponding()
    pull.resolve()
    await manager.dispose()
  }
})


it('preserves an explicit Off racing with an Ollama download receipt save', async () => {
  const active = 'qwen3.5-2b-ollama-q4-k-m'
  const incoming = 'ollama:finix-install-off-fixture:latest'
  const { dependencies, readState } = harness({ selectedModelId: active, installedModelIds: [active] })
  const turnOffMaySave = Promise.withResolvers<void>()
  const enteredSave = Promise.withResolvers<void>()
  const originalSave = vi.mocked(dependencies.stateStore.save).getMockImplementation()!
  vi.mocked(dependencies.stateStore.save).mockImplementation(async (state) => {
    if (state.mode === 'off' && !state.installedModelIds.includes(incoming)) {
      enteredSave.resolve()
      await turnOffMaySave.promise
    }
    await originalSave(state)
  })
  const pulled = Promise.withResolvers<void>()
  dependencies.probeOllamaModel = vi.fn(async (requested) => {
    if (requested === 'finix-install-off-fixture:latest' && !downloaded) {
      throw new LocalModelRuntimeFault('ollama-model-missing', 'Fixture missing')
    }
  })
  let downloaded = false
  dependencies.pullOllamaModel = vi.fn(async () => { await pulled.promise; downloaded = true })
  const manager = await createLocalModelRuntimeManager(dependencies)
  await manager.ensureRunning()
  try {
    manager.beginInstall!(incoming)
    await vi.waitFor(() => expect(dependencies.pullOllamaModel).toHaveBeenCalledOnce())
    const off = manager.setMode('off')
    await enteredSave.promise
    pulled.resolve()
    turnOffMaySave.resolve()
    await off
    await vi.waitFor(() => expect(manager.snapshot().installation?.stage).toBe('complete'))
    expect(readState()).toMatchObject({ mode: 'off', selectedModelId: active, installedModelIds: [active, incoming] })
    expect(manager.snapshot().baseUrl).toBeUndefined()
    await expect(manager.ensureRunning()).rejects.toMatchObject({ code: 'local-model-disabled' })
  } finally {
    pulled.resolve()
    turnOffMaySave.resolve()
    await manager.dispose()
  }
})
