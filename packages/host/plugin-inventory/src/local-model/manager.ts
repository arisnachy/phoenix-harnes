import path from 'node:path'
import { synchronizeStrataCatalog } from './catalog.js'
import { checkStrataHealth, listInstalledStrataModels, startInstalledStrata, installStrataArtifact } from './strata-runtime.ts'
import { forgetNativePromptCalibration } from './ollama-native-chat.js'
import { managedRequiredMemory } from './context-plan.js'
import { availableParallelism } from 'node:os'
import { comparableOllamaTag, getLocalModelCatalog, forgetOllamaCandidate, getLocalModel, getRuntimeManifest, registerOllamaCandidate, synchronizeOllamaCatalog, validOllamaTag, ollamaOutputBudget, type OllamaDiscoveredModel } from './catalog.js'
import {
  LocalModelRuntimeFault,
  type ArtifactDownloadRequest,
  type ArtifactDownloadResult,
} from './download.js'
import { assertManagedLocalModelPath, type LocalModelPaths } from './paths.js'
import type { LocalModelStateStore } from './state.js'
import type {
  LocalModelCatalogEntry,
  LocalModelMode,
  LocalModelPersistentState,
  LocalModelRuntimeError,
  LocalModelRuntimeSnapshot,
  LocalThinking,
  LocalThinkingCapabilities,
} from './types.js'

export { LocalModelRuntimeFault } from './download.js'

/** Handle for a running local inference server process. */
export interface LocalServerHandle {
  readonly pid?: number
  stop(): Promise<void>
}

/** Injectable operating-system dependencies used by the Phoenix Local runtime manager. */
export interface LocalModelRuntimeManagerDependencies {
  platform: string
  arch: string
  paths: LocalModelPaths
  stateStore: LocalModelStateStore
  downloadArtifact(request: ArtifactDownloadRequest): Promise<ArtifactDownloadResult>
  extractArchive(archivePath: string, destinationDir: string): Promise<void>
  pathExists(target: string): Promise<boolean>
  mkdir(target: string, options?: { recursive?: boolean }): Promise<unknown>
  remove(target: string, options?: { recursive?: boolean; force?: boolean }): Promise<unknown>
  allocatePort(): Promise<number>
  spawnServer(executable: string, args: string[], onExit: (error?: Error) => void): LocalServerHandle
  probeHealth(baseUrl: string, timeoutMs: number): Promise<void>
  /** Validate that an exact local Ollama model tag is present; never pull implicitly. */
  probeOllamaModel(modelTag: string): Promise<void>
  /** Optional metadata; old Ollama releases may omit thinking support. */
  readOllamaThinking?(modelTag: string): Promise<LocalThinkingCapabilities | undefined>
  /** Only the Host can enumerate, download or remove models at loopback Ollama. */
  listOllamaModels?(): Promise<OllamaDiscoveredModel[]>
  inspectOllamaModel?(modelTag: string, sizeBytes: number, installedDigest?: string): Promise<OllamaDiscoveredModel | undefined>
  enableStrata?: boolean
  pullOllamaModel?(tag: string, onProgress: (progress: { receivedBytes: number; totalBytes?: number }) => void): Promise<void>
  deleteOllamaModel?(tag: string): Promise<void>
  freeMemoryBytes(): number
  /** Measured dedicated free VRAM for the exact accelerator; unknown is not RAM. */
  dedicatedGpuFreeBytes?(executable: string): Promise<number | undefined>
  /** Production memory planner; absent for deterministic legacy fixtures. */
  resolveManagedContext?(model: LocalModelCatalogEntry, freeBytes: number): number
  /** Explicit opt-in to no-draft speculative decoding. */
  speculativeNgram?: boolean
  /** Explicitly verified draft candidate for this exact target model. */
  prepareDflashDraft?(modelId: string): Promise<string | undefined>
  resolveLearnedAdapter?(modelId: string, modelPath: string): Promise<string | undefined>
  resolveLearnedThreads?(modelId: string, modelPath: string, logicalCpus: number): Promise<number | undefined>
  rejectLearnedAdapter?(modelId: string, adapter: string): Promise<void>
  /** Prepare a verified GPU runtime candidate. */
  prepareAcceleratedRuntime?(): Promise<string | undefined>
  /** Available logical CPUs, honoring OS affinity where supported. */
  availableCpuThreads?(): number
}

/** Lifecycle API for installing, starting, stopping, and configuring Phoenix Local. */
export interface LocalModelRuntimeManager {
  snapshot(): LocalModelRuntimeSnapshot
  /** Effective selected model metadata, pinned for the Host's selected model. */
  selectedModelMetadata?(): LocalModelCatalogEntry | undefined
  subscribe(listener: (snapshot: LocalModelRuntimeSnapshot) => void): () => void
  install(modelId: string): Promise<LocalModelRuntimeSnapshot>
  /** Accept a long download without holding the client RPC open. */
  beginInstall?(modelId: string): LocalModelRuntimeSnapshot
  start(): Promise<LocalModelRuntimeSnapshot>
  ensureRunning(): Promise<string>
  /** Hold a lease until the proxy finishes forwarding a request. */
  acquireInference?(modelId: string): () => void
  stop(): Promise<LocalModelRuntimeSnapshot>
  uninstall(modelId: string): Promise<LocalModelRuntimeSnapshot>
  setMode(mode: LocalModelMode): Promise<LocalModelRuntimeSnapshot>
  setDefaultModel(modelId: string, installedOnly?: boolean): Promise<LocalModelRuntimeSnapshot>
  refreshThinking(): Promise<LocalModelRuntimeSnapshot>
  refreshCatalog(): Promise<LocalModelRuntimeSnapshot>
  /** Refresh capacity for the selected Ollama model without starting it. */
  refreshSelectedOllamaContext(): Promise<void>
  deleteOllamaModel(modelId: string): Promise<LocalModelRuntimeSnapshot>
  setThinking(thinking: LocalThinking): Promise<LocalModelRuntimeSnapshot>
  dispose(): Promise<void>
}

const MEMORY_HEADROOM_BYTES = 1_000_000_000
const HEALTH_TIMEOUT_MS = 60_000

/** Conservative CPU-first launch settings; no model weights or context are changed.
 * @param logicalThreads - Logical CPUs available to this Host.
 * @returns Separate bounded generation and prefill thread counts.
 */
export function localCpuThreadProfile(logicalThreads: number): { generation: number; prefill: number } {
  const available = Number.isFinite(logicalThreads) ? Math.max(1, Math.floor(logicalThreads)) : 1
  const budget = Math.max(1, available - 1)
  return {
    generation: Math.min(16, budget, Math.max(1, Math.floor(available / 2))),
    prefill: Math.min(32, budget),
  }
}

function apiFor(platform: string): typeof path.win32   {
  return platform === 'win32' ? path.win32 : path.posix
}

function fault(error: unknown, fallbackCode: string, fallbackMessage: string): LocalModelRuntimeFault {
  if (error instanceof LocalModelRuntimeFault) return error
  return new LocalModelRuntimeFault(fallbackCode, fallbackMessage, { cause: error })
}

function cloneSnapshot(snapshot: LocalModelRuntimeSnapshot): LocalModelRuntimeSnapshot {
  return structuredClone(snapshot)
}

class RuntimeManager implements LocalModelRuntimeManager {
  private readonly listeners = new Set<(snapshot: LocalModelRuntimeSnapshot) => void>()
  private persistent: LocalModelPersistentState
  private current: LocalModelRuntimeSnapshot
  private server: LocalServerHandle | undefined
  private strataStartFlight: { modelId: string; promise: Promise<LocalModelRuntimeSnapshot> } | undefined
  private accelerationRetryAt = 0
  private contextPlan: { modelId: string; contextWindow: number } | undefined
  private ensureRunningPromise: Promise<string> | undefined
  private inferenceCount = 0
  private strataInstallPromise: Promise<void> | undefined
  private installJob: Promise<void> | undefined
  private removalInProgress = false
  private selectedRemoval = false
  private lastOllamaCatalogRead = 0
  private ollamaCatalogInflight: Promise<LocalModelRuntimeSnapshot> | undefined
  private ollamaContextProbe: Promise<void> | undefined
  private ollamaObservationEpoch = 0
  private readonly ollamaInstalledDigests = new Map<string, string>()
  private appliedOllamaCatalogEpoch = 0
  private selectedOllamaObservation: { epoch: number; entry: LocalModelCatalogEntry } | undefined
  private runtimeStartEpoch = 0
  private backgroundOllamaInstall = false
  private pendingPersistence: Promise<void> | undefined

  constructor(
    private readonly dependencies: LocalModelRuntimeManagerDependencies,
    persistent: LocalModelPersistentState,
  ) {
    this.persistent = structuredClone(persistent)
    this.current = {
      ...structuredClone(persistent),
      phase: persistent.installedModelIds.includes(persistent.selectedModelId) ? 'ready' : 'not-installed',
    }
  }

  snapshot(): LocalModelRuntimeSnapshot {
    const snapshot = cloneSnapshot(this.current)
    return this.installJob !== undefined && !this.backgroundOllamaInstall && snapshot.phase !== 'installing' && snapshot.phase !== 'starting' && snapshot.phase !== 'stopping'
      ? { ...snapshot, phase: 'installing' } : snapshot
  }

  /** Effective metadata before either model fitting or managed server startup.
   * @returns Selected catalog model, with the same pinned runtime context.
   */
  selectedModelMetadata(): LocalModelCatalogEntry | undefined {
    const model = getLocalModel(this.persistent.selectedModelId)
    if (model?.backend !== 'llama-server' || this.dependencies.resolveManagedContext === undefined) return model
    if (this.contextPlan?.modelId !== model.id) {
      const planned = this.dependencies.resolveManagedContext(model, this.dependencies.freeMemoryBytes())
      const contextWindow = Number.isSafeInteger(planned) && planned > 0
        ? Math.min(model.contextWindow, planned) : model.contextWindow
      this.contextPlan = { modelId: model.id, contextWindow }
    }
    const contextWindow = this.contextPlan.contextWindow
    return { ...model, contextWindow, nativeContextWindow: model.nativeContextWindow ?? model.contextWindow,
      maxTokens: Math.min(model.maxTokens, Math.max(256, Math.floor(contextWindow / 4))) }
  }

  async refreshSelectedOllamaContext(): Promise<void> {
    const inspect = this.dependencies.inspectOllamaModel
    if (inspect === undefined) return
    if (this.ollamaContextProbe !== undefined) return this.ollamaContextProbe
    const selectedId = this.persistent.selectedModelId
    const selected = getLocalModel(selectedId)
    const tag = selected?.backend === 'ollama' ? selected.ollamaModel
      : selected === undefined && selectedId.startsWith('ollama:') && this.persistent.installedModelIds.includes(selectedId)
        ? selectedId.slice('ollama:'.length) : undefined
    if (tag === undefined || !validOllamaTag(tag)) return
    // Coalesce only pending inspections. A subsequent turn must be able to
    // observe changed allocation, and an old selection must not replace it.
    const epoch = ++this.ollamaObservationEpoch
    const installedDigest = this.current.ollamaInstalledModelIds?.includes(selectedId) === true
      ? this.ollamaInstalledDigests.get(comparableOllamaTag(tag)) : undefined
    const observedModel = async () => installedDigest === undefined
      ? inspect.call(this.dependencies, tag, selected?.sizeBytes ?? 0)
      : inspect.call(this.dependencies, tag, selected?.sizeBytes ?? 0, installedDigest)
    const probe: Promise<void> = observedModel().then((observed) => {
      if (this.ollamaContextProbe !== probe || epoch < this.appliedOllamaCatalogEpoch || observed === undefined
        || comparableOllamaTag(observed.tag) !== comparableOllamaTag(tag)) return
      if (observed.nativeContextWindow !== undefined) {
        this.selectedOllamaObservation = { epoch, entry: registerOllamaCandidate(tag, observed) }
        return
      }
      const previous = getLocalModel(selectedId)
      if (previous?.backend !== 'ollama') return
      const native = previous.nativeContextWindow
      const resident = observed.residentContextWindow
      const residentBytes = observed.residentBytes
      const measured = observed.confirmedNotResident !== true && native !== undefined && Number.isSafeInteger(native) && native > 0
        && resident !== undefined && Number.isSafeInteger(resident) && resident > 0
        && residentBytes !== undefined && Number.isSafeInteger(residentBytes) && residentBytes > 0
        ? Math.min(resident, native) : undefined
      const unloaded = observed.confirmedNotResident === true && previous.residentContextWindow !== undefined
      if (measured === undefined && !unloaded) return
      // If only /api/show failed, the exact tag's measured allocation is still
      // useful. Use no speculative growth, and never treat cached residency as live.
      const entry = registerOllamaCandidate(tag, {
        ...observed,
        contextWindow: measured ?? Math.min(previous.contextWindow, observed.contextWindow),
        maxTokens: measured === undefined ? Math.min(previous.maxTokens, observed.maxTokens) : ollamaOutputBudget(measured),
        ...(previous.capabilities === undefined ? {} : { capabilities: [...previous.capabilities] }),
        ...(previous.quantization === undefined ? {} : { quantization: previous.quantization }),
        ...(previous.parameterSize === undefined ? {} : { parameterSize: previous.parameterSize }),
      })
      this.selectedOllamaObservation = { epoch, entry }
    })
    this.ollamaContextProbe = probe
    try {
      await probe
    } finally {
      if (this.ollamaContextProbe === probe) this.ollamaContextProbe = undefined
    }
  }

  /** Rate-limited live inventory: avoid flooding the daemon during a model pull. */
  async refreshCatalog(): Promise<LocalModelRuntimeSnapshot> {
    if (this.dependencies.enableStrata) {
      const strataInstalledModelIds = synchronizeStrataCatalog(await listInstalledStrataModels())
      this.publish({ ...this.current, strataInstalledModelIds })
    }
    if (this.dependencies.listOllamaModels === undefined) return this.snapshot()
    if (this.ollamaCatalogInflight !== undefined) return this.ollamaCatalogInflight
    if (Date.now() - this.lastOllamaCatalogRead < 15_000) return this.snapshot()
    const epoch = ++this.ollamaObservationEpoch
    this.ollamaCatalogInflight = (async () => {
      try {
        const models = await this.dependencies.listOllamaModels?.()
        if (models === undefined) return this.snapshot()
        this.observeInstalledOllamaDigests(models)
        // The catalog samples residency before fetching descriptions for the
        // whole list. Its late completion is not a newer context measurement.
        const recent = this.selectedOllamaObservation
        const newerContext = recent !== undefined && recent.epoch > epoch ? recent.entry : undefined
        const ollamaInstalledModelIds = synchronizeOllamaCatalog(models, newerContext)
        this.appliedOllamaCatalogEpoch = epoch
        this.publish({ ...this.current, ollamaInstalledModelIds })
      } catch {
        // Ollama may be stopped; preserve last known model configuration.
      } finally {
        this.lastOllamaCatalogRead = Date.now()
      }
      return this.snapshot()
    })()
    try {
      return await this.ollamaCatalogInflight
    } finally {
      this.ollamaCatalogInflight = undefined
    }
  }

  private observeInstalledOllamaDigests(models: readonly OllamaDiscoveredModel[]): void {
    // Don't erase or re-learn against a running pass. A later catalog read
    // can still see the replacement because the prior baseline stays intact.
    if (this.inferenceCount > 0) return
    const observed = new Map<string, string | undefined>()
    for (const model of models.slice(0, 128)) {
      if (!validOllamaTag(model.tag)) continue
      const key = comparableOllamaTag(model.tag)
      const digest = model.installedDigest
      const current = typeof digest === 'string' && /^[0-9a-f]{64}$/iu.test(digest)
        ? digest.toLowerCase() : undefined
      // Duplicate aliases without one consistent digest aren't evidence.
      observed.set(key, !observed.has(key) || observed.get(key) === current ? current : undefined)
    }
    // Inventory is bounded and can omit a tag. Keep the last known digest
    // for later comparison, not as evidence that a missing model is installed.
    for (const [key, digest] of observed) {
      if (digest === undefined) continue
      const previous = this.ollamaInstalledDigests.get(key)
      if (previous !== undefined && previous !== digest) forgetNativePromptCalibration(key)
      this.ollamaInstalledDigests.delete(key)
      this.ollamaInstalledDigests.set(key, digest)
    }
    while (this.ollamaInstalledDigests.size > 128) {
      const oldest = this.ollamaInstalledDigests.keys().next().value
      if (oldest === undefined) break
      this.ollamaInstalledDigests.delete(oldest)
      // Calibration without its digest baseline cannot survive a future
      // replacement of this tag safely.
      forgetNativePromptCalibration(oldest)
    }
  }

  /** Discover native reasoning controls for the selected local runtime. */
  async refreshThinking(): Promise<LocalModelRuntimeSnapshot> {
    const selectedModelId = this.persistent.selectedModelId
    const model = getLocalModel(selectedModelId)
    if (model?.backend === 'strata') {
      const epoch = this.runtimeStartEpoch
      const base = this.current.baseUrl
      const active = this.current.phase === 'running' && base !== undefined && await checkStrataHealth(base, model)
      if (epoch === this.runtimeStartEpoch && this.persistent.selectedModelId === selectedModelId
        && this.current.baseUrl === base) this.publish({ ...this.current, strataActive: active })
      return this.snapshot()
    }
    if (model?.backend === 'llama-server') {
      // The pinned llama-server supports --reasoning on/off. Only advertise
      // this for the managed hybrid artifacts whose templates support it.
      if (model.id === 'gemma-4-e2b-it-q4-0' || model.id === 'qwen3.5-4b-q4-k-m') {
        this.publish({ ...this.current, thinkingCapabilities: { values: [false, true], default: false } })
      }
      return this.snapshot()
    }
    if (model?.backend !== 'ollama' || this.dependencies.readOllamaThinking === undefined) {
      return this.snapshot()
    }
    try {
      const thinkingCapabilities = await this.dependencies.readOllamaThinking(model.ollamaModel)
      if (thinkingCapabilities !== undefined && this.persistent.selectedModelId === selectedModelId) {
        this.publish({ ...this.current, thinkingCapabilities })
      }
    } catch {
      // Older Ollama installations remain usable without thinking metadata.
    }
    return this.snapshot()
  }

  /** Persist only a native mode supported by the selected local artifact. */
  async setThinking(thinking: LocalThinking): Promise<LocalModelRuntimeSnapshot> {
    this.assertNoRemoval()
    const model = getLocalModel(this.persistent.selectedModelId)
    if (model === undefined) {
      throw new LocalModelRuntimeFault('invalid-thinking', 'No hay un modelo local seleccionado.')
    }
    if (this.current.phase === 'installing' || this.current.phase === 'starting' || this.current.phase === 'stopping') {
      throw new LocalModelRuntimeFault('local-model-busy', 'El modelo local está ocupado cambiando de estado.')
    }
    await this.refreshThinking()
    if (this.persistent.selectedModelId !== model.id) {
      throw new LocalModelRuntimeFault('local-model-busy', 'El modelo local cambió durante la selección.')
    }
    if (thinking !== null && !this.current.thinkingCapabilities?.values.some(value => value === thinking)) {
      throw new LocalModelRuntimeFault('unsupported-thinking', 'Este nivel de razonamiento no está confirmado por el motor local (Ollama o llama-server).')
    }
    // llama-server's reasoning setting is process-wide. Reuse the existing
    // stop/start lifecycle rather than run two copies of the model in RAM.
    const restart = model.backend === 'llama-server' && this.current.phase === 'running'
      && (this.persistent.thinking === true) !== (thinking === true)
    if (restart) await this.stop()
    await this.savePersistent(state => ({ ...state, thinking }))
    this.publish({ ...this.current, thinking })
    if (restart && this.persistent.mode === 'always-on') return this.start()
    return this.snapshot()
  }

  subscribe(listener: (snapshot: LocalModelRuntimeSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private publish(next: LocalModelRuntimeSnapshot): void {
    this.current = cloneSnapshot(next)
    const publicSnapshot = this.snapshot()
    for (const listener of this.listeners) listener(publicSnapshot)
  }

  private installStage(stage: NonNullable<LocalModelRuntimeSnapshot['installation']>['stage']): void {
    const { progress: _progress, ...rest } = this.current
    if (rest.installation === undefined) return
    this.publish({ ...rest, installation: { ...rest.installation, stage } })
  }

  private publishPhase(phase: LocalModelRuntimeSnapshot['phase']): void {
    this.publish({ ...this.current, phase })
  }

  private publishError(error: LocalModelRuntimeFault): void {
    const publicError: LocalModelRuntimeError = { code: error.code, message: error.message }
    this.publish({ ...this.current, phase: 'error', error: publicError })
  }

  private async savePersistent(
    update: LocalModelPersistentState | ((state: LocalModelPersistentState) => LocalModelPersistentState),
  ): Promise<void> {
    const write = async (): Promise<void> => {
      const next = typeof update === 'function' ? update(this.persistent) : update
      await this.dependencies.stateStore.save(next)
      if (this.persistent.selectedModelId !== next.selectedModelId) {
        this.contextPlan = undefined
        this.ollamaContextProbe = undefined
        this.runtimeStartEpoch++
      }
      this.persistent = structuredClone(next)
      this.current = { ...this.current, ...structuredClone(next) }
    }
    const previous = this.pendingPersistence
    const pending = previous === undefined ? write() : previous.catch(() => undefined).then(write)
    this.pendingPersistence = pending
    try { await pending } finally {
      if (this.pendingPersistence === pending) this.pendingPersistence = undefined
    }
  }

  private modelPath(modelId: string): string {
    const model = getLocalModel(modelId)
    if (model === undefined) throw new LocalModelRuntimeFault('unknown-model', `Modelo local desconocido: ${modelId}`)
    if (model.backend !== 'llama-server') throw new LocalModelRuntimeFault('invalid-runtime', 'Este modelo pertenece a Ollama, no a llama-server.')
    const target = apiFor(this.dependencies.platform).join(this.dependencies.paths.modelsDir, model.modelFileName)
    return assertManagedLocalModelPath(this.dependencies.paths, target)
  }

  private runtimePaths(): { archivePath: string; runtimeDir: string; executablePath: string } {
    const runtime = getRuntimeManifest(this.dependencies.platform, this.dependencies.arch)
    if (runtime === undefined) {
      throw new LocalModelRuntimeFault(
        'unsupported-platform',
        `Phoenix Local todavía no tiene un runtime verificado para ${this.dependencies.platform}/${this.dependencies.arch}.`,
      )
    }
    const api = apiFor(this.dependencies.platform)
    const archivePath = assertManagedLocalModelPath(
      this.dependencies.paths,
      api.join(this.dependencies.paths.downloadsDir, runtime.archiveName),
    )
    const runtimeDir = assertManagedLocalModelPath(
      this.dependencies.paths,
      api.join(this.dependencies.paths.runtimesDir, runtime.version),
    )
    const executablePath = assertManagedLocalModelPath(
      this.dependencies.paths,
      api.join(runtimeDir, runtime.executableRelativePath),
    )
    return { archivePath, runtimeDir, executablePath }
  }

  private async stageOllamaModel(modelId: string, tag: string): Promise<string> {
    try {
      await this.dependencies.probeOllamaModel(tag)
    } catch (error) {
      if (!(error instanceof LocalModelRuntimeFault) || error.code !== 'ollama-model-missing'
        || this.dependencies.pullOllamaModel === undefined) throw error
      this.installStage('model-download')
      await this.dependencies.pullOllamaModel(tag, (progress) => {
        if (this.current.phase === 'installing' || this.backgroundOllamaInstall) this.publish({ ...this.current, progress })
      })
      this.installStage('verifying')
      await this.dependencies.probeOllamaModel(tag)
    }
    this.installStage('verifying')
    this.lastOllamaCatalogRead = 0
    await this.refreshCatalog()
    return getLocalModelCatalog().find(entry => entry.backend === 'ollama'
      && comparableOllamaTag(entry.ollamaModel) === comparableOllamaTag(tag))?.id ?? modelId
  }

  private backgroundOllamaTarget(modelId: string): string | undefined {
    if (this.current.phase !== 'running' || this.current.baseUrl === undefined || this.persistent.mode === 'off') return
    const selected = getLocalModel(this.persistent.selectedModelId)
    if (selected?.backend !== 'ollama') return
    const candidate = getLocalModel(modelId)
    const tag = candidate?.backend === 'ollama' ? candidate.ollamaModel
      : candidate === undefined && modelId.startsWith('ollama:') ? modelId.slice('ollama:'.length) : undefined
    return tag !== undefined && validOllamaTag(tag)
      && comparableOllamaTag(tag) !== comparableOllamaTag(selected.ollamaModel) ? tag : undefined
  }

  beginInstall(modelId: string): LocalModelRuntimeSnapshot {
    this.assertNoRemoval()
    if (this.installJob !== undefined || this.strataInstallPromise !== undefined || this.current.phase === 'installing') {
      throw new LocalModelRuntimeFault('local-model-busy', 'Ya hay una instalación de modelo en curso.')
    }
    if (this.current.phase === 'stopping') {
      throw new LocalModelRuntimeFault('local-model-busy', 'El motor local se está deteniendo. Reintenta cuando se detenga.')
    }
    const backgroundTag = this.backgroundOllamaTarget(modelId)
    if (this.inferenceCount > 0 && backgroundTag === undefined) {
      throw new LocalModelRuntimeFault('local-model-busy', 'El modelo local está respondiendo. Reintenta cuando termine la respuesta.')
    }
    if (this.ensureRunningPromise !== undefined || this.current.phase === 'starting') {
      throw new LocalModelRuntimeFault('local-model-busy', 'El motor local se está preparando. Reintenta cuando esté listo.')
    }
    const { error: _error, progress: _progress, ...clean } = this.current
    this.current = { ...clean, installation: { modelId, stage: 'preparing' } }
    this.backgroundOllamaInstall = backgroundTag !== undefined
    const operation = backgroundTag === undefined ? this.install(modelId) : Promise.resolve().then(async () => {
      const candidate = getLocalModel(modelId) ?? registerOllamaCandidate(backgroundTag)
      if (candidate.backend !== 'ollama') throw new LocalModelRuntimeFault('unknown-model', 'Modelo Ollama no reconocido.')
      const installed = await this.stageOllamaModel(candidate.id, backgroundTag)
      // Adding a downloaded tag must not change the selected model or turn an
      // explicit concurrent Off back on. Merge into the newest saved state.
      await this.savePersistent(state => ({ ...state, installedModelIds: [...new Set([...state.installedModelIds, installed])] }))
    })
    const job = operation.then(() => {
      if (!modelId.startsWith('strata:')) this.installStage(this.current.phase === 'error' ? 'failed' : 'complete')
    }, (error: unknown) => {
      const issue = fault(error, 'install-failed', 'No se pudo instalar el modelo local.')
      if (backgroundTag === undefined) this.publishError(issue)
      else this.publish({ ...this.current, error: { code: issue.code, message: issue.message } })
      this.installStage('failed')
    }).finally(() => {
      if (this.installJob !== job) return
      this.installJob = undefined
      this.backgroundOllamaInstall = false
      this.publish(this.current)
    })
    this.installJob = job
    return this.snapshot()
  }

  async install(modelId: string): Promise<LocalModelRuntimeSnapshot> {
    this.assertNoRemoval()
    if (this.installJob !== undefined || this.inferenceCount > 0 || ['installing', 'starting', 'stopping'].includes(this.current.phase)) throw new LocalModelRuntimeFault('local-model-busy', 'El motor local está ocupado.')
    if (this.strataInstallPromise) throw new LocalModelRuntimeFault('local-model-busy','Strata ya está preparando un modelo.')
    if (modelId.startsWith('strata:')) return this.installStrata(modelId)
    const requested = getLocalModel(modelId)
    const model = requested ?? (modelId.startsWith('ollama:')
      ? registerOllamaCandidate(modelId.slice('ollama:'.length)) : undefined)
    if (model === undefined) throw new LocalModelRuntimeFault('unknown-model', `Modelo local desconocido: ${modelId}`)
    modelId = model.id
    if (model.backend === 'strata') throw new LocalModelRuntimeFault('invalid-model','Selecciona la variante exacta de Strata.')
    if (model.backend === 'ollama') {
      if (this.current.phase === 'running') await this.stop()
      this.publishPhase('installing')
      try {
        if (!model.ollamaModel) throw new LocalModelRuntimeFault('invalid-model', 'Falta el identificador de Ollama.')
        modelId = await this.stageOllamaModel(modelId, model.ollamaModel)
        const installedModelIds = [...new Set([...this.persistent.installedModelIds, modelId])]
        await this.savePersistent({ ...this.persistent, selectedModelId: modelId, installedModelIds })
        this.publishPhase('ready')
        await this.refreshThinking()
        if (this.current.mode === 'always-on') { this.installStage('activating'); await this.start() }
        return this.snapshot()
      } catch (error) {
        const runtimeError = fault(error, 'ollama-unavailable', 'No fue posible conectar con el Qwen instalado en Ollama.')
        this.publishError(runtimeError)
        throw runtimeError
      }
    }
    const runtime = getRuntimeManifest(this.dependencies.platform, this.dependencies.arch)
    if (runtime === undefined) {
      throw new LocalModelRuntimeFault(
        'unsupported-platform',
        `Phoenix Local todavía no tiene un runtime verificado para ${this.dependencies.platform}/${this.dependencies.arch}.`,
      )
    }
    const { archivePath, runtimeDir, executablePath } = this.runtimePaths()
    const modelPath = this.modelPath(modelId)
    if (this.current.phase === 'running' || this.server !== undefined) await this.stop()
    this.publish({ ...this.current, phase: 'installing', progress: { receivedBytes: 0 } })
    try {
      await this.dependencies.mkdir(this.dependencies.paths.downloadsDir, { recursive: true })
      await this.dependencies.mkdir(this.dependencies.paths.modelsDir, { recursive: true })
      await this.dependencies.mkdir(this.dependencies.paths.runtimesDir, { recursive: true })
      this.installStage('runtime-download')
      await this.dependencies.downloadArtifact({
        sourceUrl: runtime.sourceUrl,
        destinationPath: archivePath,
        expectedSha256: runtime.sha256,
        expectedSizeBytes: runtime.archiveSizeBytes,
        onProgress: (progress) => {
          if (this.current.phase === 'installing') this.publish({ ...this.current, progress })
        },
      })
      this.installStage('runtime-extract')
      await this.dependencies.remove(runtimeDir, { recursive: true, force: true })
      await this.dependencies.extractArchive(archivePath, runtimeDir)
      if (!await this.dependencies.pathExists(executablePath)) {
        throw new LocalModelRuntimeFault('runtime-invalid', 'llama-server no apareció después de extraer el runtime verificado.')
      }
      this.installStage('model-download')
      await this.dependencies.downloadArtifact({
        sourceUrl: model.sourceUrl,
        destinationPath: modelPath,
        expectedSha256: model.sha256,
        expectedSizeBytes: model.sizeBytes,
        onProgress: (progress) => {
          if (this.current.phase === 'installing') this.publish({ ...this.current, progress })
        },
      })
      this.installStage('verifying')
      const installedModelIds = [...new Set([...this.persistent.installedModelIds, modelId])]
      await this.savePersistent({ ...this.persistent, selectedModelId: modelId, installedModelIds })
      this.publish({ ...this.current, phase: 'ready' })
      if (this.current.mode === 'always-on') { this.installStage('activating'); await this.start() }
      return this.snapshot()
    } catch (error) {
      const runtimeError = fault(error, 'install-failed', 'No se pudo instalar Phoenix Local.')
      this.publishError(runtimeError)
      throw runtimeError
    }
  }

  private async installStrata(modelId: string): Promise<LocalModelRuntimeSnapshot> {
    if (!this.dependencies.enableStrata || this.inferenceCount > 0 || ['installing','starting','stopping'].includes(this.current.phase)) {
      throw new LocalModelRuntimeFault('local-model-busy','No se puede preparar Strata durante otro cambio de modelo o una respuesta.')
    }
    if (this.current.phase === 'running' || this.server) await this.stop()
    this.publishPhase('installing')
    this.installStage('strata-setup')
    const operation = (async () => {
      try {
        const model = await installStrataArtifact(modelId)
        this.installStage('verifying')
        const ids = synchronizeStrataCatalog(await listInstalledStrataModels(true))
        if (!ids.includes(model.id)) throw new Error('Strata model disappeared after setup')
        await this.savePersistent({
          ...this.persistent,
          selectedModelId: model.id,
          thinking: null,
          installedModelIds: [...new Set([...this.persistent.installedModelIds, model.id])],
        })
        const { thinkingCapabilities:_old,error:_error,progress:_progress,...rest } = this.current
        this.publish({ ...rest,phase:'ready',strataInstalledModelIds:ids,strataActive:false })
        if (this.persistent.mode !== 'off') { this.installStage('activating'); await this.ensureRunning() }
        this.installStage('complete')
      } catch (error) {
        this.publishError(fault(error,'strata-install-failed','Strata no pudo preparar la variante seleccionada; consulta el diagnóstico oficial.'))
        this.installStage('failed')
      }
    })()
    this.strataInstallPromise = operation
    void operation.finally(() => {if (this.strataInstallPromise === operation) this.strataInstallPromise = undefined})
    return this.snapshot()
  }

  private assertCurrentRuntimeStart(epoch: number): void {
    if (this.persistent.mode === 'off') {
      throw new LocalModelRuntimeFault('local-model-disabled', 'Phoenix Local está apagado en Settings.')
    }
    if (epoch !== this.runtimeStartEpoch) {
      throw new LocalModelRuntimeFault('local-model-busy', 'La conexión local cambió mientras se iniciaba.')
    }
  }

  async start(): Promise<LocalModelRuntimeSnapshot> {
    const modelId = this.persistent.selectedModelId
    if (!modelId.startsWith('strata:')) return this.startSelectedRuntime()
    if (this.persistent.mode === 'off') {
      throw new LocalModelRuntimeFault('local-model-disabled', 'Phoenix Local está apagado en Settings.')
    }
    const active = this.strataStartFlight
    if (active !== undefined) {
      if (active.modelId !== modelId) throw new LocalModelRuntimeFault('local-model-busy', 'Otro modelo Strata sigue iniciándose.')
      return active.promise
    }
    // Settings and the chat proxy share the same launch, including stale
    // resident recovery. Preserve Stop's generation checks and owned cleanup.
    const flight = { modelId, promise: this.startSelectedRuntime() }
    this.strataStartFlight = flight
    try {
      return await flight.promise
    } finally {
      if (this.strataStartFlight === flight) this.strataStartFlight = undefined
    }
  }

  private async startSelectedRuntime(): Promise<LocalModelRuntimeSnapshot> {
    if (this.selectedRemoval) throw new LocalModelRuntimeFault('local-model-busy', 'Se está cambiando el modelo local seleccionado.')
    // Refresh even the pinned Ollama model before its first request so the
    // effective runtime window reflects the installed tag and host memory.
    const initialEpoch = this.runtimeStartEpoch
    const selectedModelId = this.persistent.selectedModelId
    const selected = getLocalModel(selectedModelId)
    if (selected === undefined || selected.backend === 'ollama' || selected.backend === 'strata') await this.refreshCatalog()
    this.assertCurrentRuntimeStart(initialEpoch)
    if (selectedModelId !== this.persistent.selectedModelId) {
      throw new LocalModelRuntimeFault('local-model-busy', 'Cambió el modelo local seleccionado.')
    }
    if (this.current.phase === 'running' && (this.server !== undefined || getLocalModel(this.persistent.selectedModelId)?.backend === 'ollama')) {
      if (selected?.backend !== 'strata') return this.snapshot()
      const baseUrl = this.current.baseUrl
      const healthy = baseUrl !== undefined && await checkStrataHealth(baseUrl, selected)
      this.assertCurrentRuntimeStart(initialEpoch)
      if (healthy) return this.snapshot()
      await this.stop()
      // A second Stop (or Off) during our cleanup wins over automatic recovery.
      this.assertCurrentRuntimeStart(initialEpoch + 1)
    }
    if (this.persistent.mode === 'off') {
      throw new LocalModelRuntimeFault('local-model-disabled', 'Phoenix Local está apagado en Settings.')
    }
    const model = this.selectedModelMetadata()
    if (model === undefined) throw new LocalModelRuntimeFault('unknown-model', 'El modelo local seleccionado ya no existe en el catálogo.')
    if (!this.persistent.installedModelIds.includes(model.id)) {
      throw new LocalModelRuntimeFault('model-not-installed', 'Phoenix Local no está instalado. Instálalo desde Settings → Models.')
    }
    if (model.backend === 'ollama') {
      const epoch = this.runtimeStartEpoch
      this.publishPhase('starting')
      try {
        if (!model.ollamaModel) throw new LocalModelRuntimeFault('invalid-model', 'Falta el identificador de Ollama.')
        await this.dependencies.probeOllamaModel(model.ollamaModel)
        this.assertCurrentRuntimeStart(epoch)
        this.publish({
          ...this.current,
          phase: 'running',
          port: 11_434,
          baseUrl: 'http://127.0.0.1:11434/v1',
        })
        await this.refreshThinking()
        this.assertCurrentRuntimeStart(epoch)
        return this.snapshot()
      } catch (error) {
        // A late daemon result must not reopen or overwrite disconnected state.
        this.assertCurrentRuntimeStart(epoch)
        const runtimeError = fault(error, 'ollama-unavailable', 'Ollama no está disponible en 127.0.0.1:11434.')
        this.publishError(runtimeError)
        throw runtimeError
      }
    }
    if (model.backend === 'strata') {
      const epoch = this.runtimeStartEpoch
      this.publish({ ...this.current,phase:'starting',strataActive:false })
      let started: Awaited<ReturnType<typeof startInstalledStrata>> | undefined
      try {
        const port = await this.dependencies.allocatePort()
        this.assertCurrentRuntimeStart(epoch)
        started = await startInstalledStrata(model,port)
        this.assertCurrentRuntimeStart(epoch)
        this.server = started
        this.publish({ ...this.current,phase:'running',port,baseUrl:started.baseUrl,strataActive:true,...(started.pid === undefined ? {} : { pid:started.pid }) })
        return this.snapshot()
      } catch (error) {
        // This handle, if returned, is the one Strata positively identified as
        // owned by this startup. Never stop a different process or publish it.
        if (started !== undefined && this.server !== started) {
          try { await started.stop() } catch {
            throw new LocalModelRuntimeFault('strata-stop-failed', 'No se pudo confirmar el apagado de Strata. Revisa el motor local.')
          }
        }
        this.assertCurrentRuntimeStart(epoch)
        const e = fault(error,'strata-start-failed','Strata no pudo iniciar el modelo exacto; revisa su compatibilidad y diagnóstico.')
        this.publishError(e)
        throw e
      }
    }
    const epoch = this.runtimeStartEpoch
    const { executablePath } = this.runtimePaths()
    const modelPath = this.modelPath(model.id)
    const installed = await this.dependencies.pathExists(executablePath) && await this.dependencies.pathExists(modelPath)
    this.assertCurrentRuntimeStart(epoch)
    if (!installed) {
      throw new LocalModelRuntimeFault('installation-incomplete', 'La instalación de Phoenix Local está incompleta. Vuelve a instalarla desde Settings.')
    }
    // Keep the prepared context pinned. A smaller allocated window can need less
    // than the catalog estimate for the full model; use the existing conservative
    // managed planner's weight and KV assumptions, not virtual memory as RAM.
    const legacyRequired = model.estimatedRamBytes + MEMORY_HEADROOM_BYTES
    const plannedRequired = managedRequiredMemory(model.sizeBytes, model.contextWindow, model.id)
    const required = this.dependencies.resolveManagedContext !== undefined && model.sizeBytes > 0
      ? plannedRequired : legacyRequired
    const memoryFault = (free: number): LocalModelRuntimeFault => new LocalModelRuntimeFault(
      'insufficient-memory', `No hay memoria libre suficiente para iniciar Phoenix Local de forma segura. RAM libre: ${Math.floor(free / 1e6)} MB; objetivo CPU: ${Math.ceil(required / 1e6)} MB. Se conserva el modelo y su contexto; no se utiliza memoria GPU sin verificar.`,
    )
    // Never prepare a new backend when even the host reserve cannot be kept.
    const hostReserve = 2 * MEMORY_HEADROOM_BYTES
    if (this.dependencies.freeMemoryBytes() < Math.min(required, hostReserve)) {
      throw memoryFault(this.dependencies.freeMemoryBytes())
    }

    this.publishPhase('starting')
    const port = await this.dependencies.allocatePort()
    this.assertCurrentRuntimeStart(epoch)
    const base = `http://127.0.0.1:${String(port)}`
    const logicalCpus = this.dependencies.availableCpuThreads?.() ?? availableParallelism()
    const defaultCpu = localCpuThreadProfile(logicalCpus)
    const learnedThreads = await this.dependencies.resolveLearnedThreads?.(model.id, modelPath, logicalCpus).catch(() => undefined)
    this.assertCurrentRuntimeStart(epoch)
    const cpu = learnedThreads !== undefined && Number.isSafeInteger(learnedThreads) && learnedThreads >= 1
      && learnedThreads <= Math.min(16, Math.max(1, logicalCpus - 1))
      ? { generation: learnedThreads, prefill: learnedThreads } : defaultCpu
    const args = [
      '--model', modelPath,
      '--host', '127.0.0.1',
      '--port', String(port),
      '--ctx-size', String(model.contextWindow),
      // The managed CPU server has one resident model. A single slot avoids
      // automatic slot partitioning reducing the advertised per-turn context.
      // Concurrent local requests queue at the server instead of sharing slots.
      '--parallel', '1',
      '--threads', String(cpu.generation),
      '--threads-batch', String(cpu.prefill),
      // Keep hybrid local models in fast mode unless the user opts in.
      ...(model.id === 'qwen3.5-4b-q4-k-m' || model.id === 'gemma-4-e2b-it-q4-0'
        ? ['--reasoning', this.persistent.thinking === true ? 'on' : 'off'] : []),
      // Keep long local contexts affordable on CPU-first machines by halving
      // the default f16 KV-cache footprint without changing model weights.
      '--cache-type-k', 'q8_0',
      '--cache-type-v', 'q8_0',
      '--cache-prompt',
    ]
    let accelerated: string | undefined
    if (Date.now() >= this.accelerationRetryAt && this.dependencies.prepareAcceleratedRuntime !== undefined) {
      try { accelerated = await this.dependencies.prepareAcceleratedRuntime() } catch { accelerated = undefined }
      this.assertCurrentRuntimeStart(epoch)
      if (accelerated === undefined) this.accelerationRetryAt = Date.now() + 600000
    }
    const cpuCandidate = { executable: executablePath, flags: ['--n-gpu-layers', '0'], gpu: false }
    const candidates = accelerated === undefined ? [cpuCandidate] : [
      { executable: accelerated, flags: ['--n-gpu-layers', 'auto', '--fit', 'on', '--fit-target', '1024'], gpu: true },
      cpuCandidate,
    ]
    const admit = async (candidate: typeof cpuCandidate): Promise<boolean> => {
      const free = this.dependencies.freeMemoryBytes()
      if (free >= required) return true
      if (!candidate.gpu || free < hostReserve) return false
      // Only credit verified dedicated VRAM, leaving device headroom and
      // limiting the credit to offloadable weights. Integrated/shared memory
      // and unmeasured devices cannot be counted twice.
      let gpuFree: number | undefined
      try { gpuFree = await this.dependencies.dedicatedGpuFreeBytes?.(candidate.executable) } catch { gpuFree = undefined }
      if (gpuFree === undefined || !Number.isFinite(gpuFree) || gpuFree <= 0) return false
      const credit = Math.min(Math.floor(model.sizeBytes * 0.75), Math.max(0, gpuFree - 1024 ** 3))
      const latestFree = this.dependencies.freeMemoryBytes()
      return latestFree >= hostReserve && latestFree + credit >= required
    }
    // Prefer a verified DFlash pair automatically; retry ordinary inference if startup fails.
    let draft: string | undefined
    const roomForSpeculation = this.dependencies.freeMemoryBytes() >= required + MEMORY_HEADROOM_BYTES
    if (roomForSpeculation) {
      try { draft = await this.dependencies.prepareDflashDraft?.(model.id) } catch { draft = undefined }
      this.assertCurrentRuntimeStart(epoch)
    }
    const speculativeFlags = draft !== undefined ? ['--spec-type', 'draft-dflash', '--spec-draft-model', draft]
      : roomForSpeculation && this.dependencies.speculativeNgram === true ? ['--spec-type', 'ngram-simple'] : []
    const ordinaryCandidates = speculativeFlags.length > 0
      ? candidates.flatMap(candidate => [
        { ...candidate, flags: [...candidate.flags, ...speculativeFlags] }, candidate,
      ]) : candidates
    const learned = await this.dependencies.resolveLearnedAdapter?.(model.id, modelPath).catch(() => undefined)
    // LoRA and speculative decoding are not assumed interoperable. Try the
    // evaluated candidate without speculation, then the unmodified base.
    const launchCandidates = learned === undefined ? ordinaryCandidates : [
      ...candidates.map(candidate => ({ ...candidate, flags: [...candidate.flags, '--lora', learned] })),
      ...ordinaryCandidates,
    ]
    let triedLearned = false
    let lastError: unknown
    for (const candidate of launchCandidates) {
      this.assertCurrentRuntimeStart(epoch)
      const admitted = await admit(candidate)
      this.assertCurrentRuntimeStart(epoch)
      if (!admitted || (candidate.flags.includes('--spec-type') && this.dependencies.freeMemoryBytes() < required + MEMORY_HEADROOM_BYTES)) {
        lastError ??= memoryFault(this.dependencies.freeMemoryBytes())
        continue
      }
      let handle: LocalServerHandle | undefined
      const usingLearned = learned !== undefined && candidate.flags.includes('--lora')
      if (usingLearned) triedLearned = true
      try {
        this.publishPhase('starting')
        this.assertCurrentRuntimeStart(epoch)
        handle = this.dependencies.spawnServer(candidate.executable, [...args, ...candidate.flags], (processError) => {
          if (handle === undefined || this.server !== handle) return
          this.server = undefined
          if (this.current.phase === 'stopping') return
          // A lost live allocation is a cold start. Keep the plan during
          // startup attempts so fallback candidates honor the prepared turn.
          if (this.current.phase === 'running') this.contextPlan = undefined
          const exitFault = new LocalModelRuntimeFault(
            'runtime-exited',
            processError?.message ?? 'El proceso de Phoenix Local terminó inesperadamente.',
          )
          const publicError: LocalModelRuntimeError = { code: exitFault.code, message: exitFault.message }
          const { pid: _pid, port: _port, baseUrl: _baseUrl, progress: _progress, ...rest } = this.current
          this.publish({ ...rest, phase: 'error', error: publicError })
          if (usingLearned && learned !== undefined) void this.dependencies.rejectLearnedAdapter?.(model.id, learned).catch(() => undefined)
        })
        this.server = handle
        await this.dependencies.probeHealth(base, HEALTH_TIMEOUT_MS)
        this.assertCurrentRuntimeStart(epoch)
        if (this.server !== handle) throw new LocalModelRuntimeFault('runtime-exited', 'El servidor local terminó antes de estar listo.')
        const pid = handle.pid
        const { error: _error, pid: _oldPid, ...rest } = this.current
        this.publish({
          ...rest,
          phase: 'running',
          port,
          baseUrl: `${base}/v1`,
          ...(pid === undefined ? {} : { pid }),
        })
        if (!usingLearned && triedLearned && learned !== undefined) {
          await this.dependencies.rejectLearnedAdapter?.(model.id, learned).catch(() => undefined)
          this.assertCurrentRuntimeStart(epoch)
        }
        return this.snapshot()
      } catch (error) {
        lastError = error
        // A newer stop may already own cleanup. Do not stop its handle twice
        // or launch another candidate for an invalidated startup.
        if (handle !== undefined && this.server === handle) {
          this.server = undefined
          await handle.stop().catch(() => undefined)
        }
        this.assertCurrentRuntimeStart(epoch)
        if (candidate.executable === accelerated && !candidate.flags.includes('--spec-type')) {
          this.accelerationRetryAt = Date.now() + 600000
        }
      }
    }
    const runtimeError = fault(lastError, 'start-failed', 'Phoenix Local no pudo iniciar llama-server.')
    this.publishError(runtimeError)
    throw runtimeError
  }

  async ensureRunning(): Promise<string> {
    if (this.selectedRemoval || (this.installJob !== undefined && this.current.phase !== 'ready' && this.current.phase !== 'running')) throw new LocalModelRuntimeFault('local-model-busy', 'Se está cambiando el modelo local seleccionado.')
    if (this.persistent.mode === 'off') {
      throw new LocalModelRuntimeFault('local-model-disabled', 'Phoenix Local está apagado en Settings.')
    }
    if (this.current.phase === 'running' && this.current.baseUrl !== undefined
      && (this.server !== undefined || getLocalModel(this.persistent.selectedModelId)?.backend === 'ollama')) {
      const selected = getLocalModel(this.persistent.selectedModelId)
      const baseUrl = this.current.baseUrl
      if (selected?.backend !== 'strata') return baseUrl
      const epoch = this.runtimeStartEpoch
      const healthy = await checkStrataHealth(baseUrl, selected)
      this.assertCurrentRuntimeStart(epoch)
      if (healthy) return baseUrl
      this.publish({ ...this.current, strataActive: false })
    }
    if (this.ensureRunningPromise !== undefined) return this.ensureRunningPromise

    const operation = (async (): Promise<string> => {
      if (this.current.phase !== 'running' || this.current.baseUrl === undefined
        || (this.server === undefined && getLocalModel(this.persistent.selectedModelId)?.backend !== 'ollama')
        || getLocalModel(this.persistent.selectedModelId)?.backend === 'strata') {
        await this.start()
      }
      const baseUrl = this.current.baseUrl
      if (baseUrl === undefined) throw new LocalModelRuntimeFault('start-failed', 'Phoenix Local no publicó su endpoint local.')
      return baseUrl
    })()
    this.ensureRunningPromise = operation
    try {
      return await operation
    } finally {
      if (this.ensureRunningPromise === operation) this.ensureRunningPromise = undefined
    }
  }

  async stop(): Promise<LocalModelRuntimeSnapshot> {
    if (getLocalModel(this.persistent.selectedModelId)?.backend === 'strata' && this.inferenceCount > 0) throw new LocalModelRuntimeFault('local-model-busy','Strata está respondiendo; no se detuvo el motor.')
    this.runtimeStartEpoch++
    const handle = this.server
    if (handle === undefined) {
      // Ollama is an external user-owned service: disconnect without killing it.
      const phase = this.persistent.installedModelIds.includes(this.persistent.selectedModelId) ? 'ready' : 'not-installed'
      const { pid: _pid, port: _port, baseUrl: _baseUrl, error: _error, progress: _progress, ...rest } = this.current
      const { strataActive:_active,...stopped } = rest
      this.publish({ ...stopped, phase })
      return this.snapshot()
    }
    const strata = getLocalModel(this.persistent.selectedModelId)?.backend === 'strata'
    this.publishPhase('stopping')
    if (!strata) this.server = undefined
    try {
      await handle.stop()
      this.server = undefined
      // Replan at the next cold start, never resize a live prepared call.
      this.contextPlan = undefined
    } catch (error) {
      if (strata) { this.publish({ ...this.current,phase:'running' }); throw error }
      throw error
    } finally {
      if (!strata || this.server === undefined) {
        const phase = this.persistent.installedModelIds.includes(this.persistent.selectedModelId) ? 'ready' : 'not-installed'
        const { pid: _pid, port: _port, baseUrl: _baseUrl, error: _error, progress: _progress, ...rest } = this.current
        const { strataActive:_active,...stopped } = rest
        this.publish({ ...stopped, phase })
      }
    }
    return this.snapshot()
  }

  acquireInference(modelId: string): () => void {
    const switching = this.installJob !== undefined && !this.backgroundOllamaInstall
    if (switching || this.selectedRemoval || modelId !== this.persistent.selectedModelId) {
      throw new LocalModelRuntimeFault('local-model-busy', 'El modelo local está cambiando. Reintenta la solicitud.')
    }
    this.inferenceCount++
    let released = false
    return () => { if (!released) { released = true; this.inferenceCount-- } }
  }

  private assertNoRemoval(): void {
    if (this.removalInProgress) throw new LocalModelRuntimeFault('local-model-busy', 'Hay una eliminación de modelo en curso.')
  }

  /** Physical removal remains separate from a non-destructive unlink. */
  async deleteOllamaModel(modelId: string): Promise<LocalModelRuntimeSnapshot> {
    return this.removeModel(modelId, true)
  }

  async uninstall(modelId: string): Promise<LocalModelRuntimeSnapshot> {
    return this.removeModel(modelId, false)
  }

  private async removeModel(modelId: string, physicalOllama: boolean): Promise<LocalModelRuntimeSnapshot> {
    this.assertNoRemoval()
    if (this.installJob !== undefined || ['installing', 'starting', 'stopping'].includes(this.current.phase) || this.ensureRunningPromise !== undefined) {
      throw new LocalModelRuntimeFault('local-model-busy', 'Espera a que termine el cambio de estado del motor.')
    }
    const model = getLocalModel(modelId)
    if (model === undefined) throw new LocalModelRuntimeFault('unknown-model', `Modelo local desconocido: ${modelId}`)
    const deleteOllama = this.dependencies.deleteOllamaModel?.bind(this.dependencies)
    if (physicalOllama && (model.backend !== 'ollama' || deleteOllama === undefined)) {
      throw new LocalModelRuntimeFault('invalid-model', 'Solo se puede borrar un modelo Ollama confirmado.')
    }
    const selected = getLocalModel(this.persistent.selectedModelId)
    const sameOllama = physicalOllama && model.backend === 'ollama' && selected?.backend === 'ollama'
      && comparableOllamaTag(model.ollamaModel) === comparableOllamaTag(selected.ollamaModel)
    const removesSelected = modelId === this.persistent.selectedModelId || sameOllama
    if (removesSelected && this.inferenceCount > 0) {
      throw new LocalModelRuntimeFault('local-model-busy', 'El modelo está respondiendo. Espera a que termine la solicitud antes de eliminarlo.')
    }
    const wasRunning = this.current.phase === 'running'
    this.removalInProgress = true
    this.selectedRemoval = removesSelected
    let restart = false
    try {
      if (removesSelected && (wasRunning || this.server !== undefined)) await this.stop()
      if (physicalOllama && model.backend === 'ollama' && deleteOllama !== undefined) {
        await deleteOllama(model.ollamaModel)
        forgetNativePromptCalibration(model.ollamaModel)
        this.ollamaInstalledDigests.delete(comparableOllamaTag(model.ollamaModel))
      } else if (model.backend === 'llama-server') {
        await this.dependencies.remove(assertManagedLocalModelPath(this.dependencies.paths, this.modelPath(modelId)), { force: true })
      }
      const installedModelIds = this.persistent.installedModelIds.filter((id) => {
        if (id === modelId) return false
        const entry = getLocalModel(id)
        return !(physicalOllama && model.backend === 'ollama' && entry?.backend === 'ollama'
          && comparableOllamaTag(entry.ollamaModel) === comparableOllamaTag(model.ollamaModel))
      })
      const nextId = removesSelected ? installedModelIds.find(id => getLocalModel(id) !== undefined) : undefined
      await this.savePersistent({ ...this.persistent, installedModelIds,
        ...(nextId === undefined ? {} : { selectedModelId: nextId, thinking: null }) })
      if (physicalOllama) {
        forgetOllamaCandidate(modelId)
        this.lastOllamaCatalogRead = 0
        await this.refreshCatalog()
      }
      if (model.backend === 'llama-server' && installedModelIds.length === 0) {
        const paths = this.dependencies.paths
        await this.dependencies.remove(assertManagedLocalModelPath(paths, paths.runtimesDir), { recursive: true, force: true })
        await this.dependencies.remove(assertManagedLocalModelPath(paths, paths.downloadsDir), { recursive: true, force: true })
      }
      if (removesSelected) {
        const { thinkingCapabilities: _oldCapabilities, ...rest } = this.current
        this.publish({ ...rest, phase: nextId === undefined ? 'not-installed' : 'ready' })
        restart = wasRunning && nextId !== undefined && this.persistent.mode !== 'off'
      } else {
        // Never demote the live server, lose its URL/PID, or discard its context plan.
        this.publish({ ...this.current })
      }
    } finally {
      this.selectedRemoval = false
      this.removalInProgress = false
    }
    if (restart) return this.start()
    return this.snapshot()
  }

  async setMode(mode: LocalModelMode): Promise<LocalModelRuntimeSnapshot> {
    this.assertNoRemoval()
    if (mode !== 'off' && mode !== 'on-demand' && mode !== 'always-on') {
      throw new LocalModelRuntimeFault('invalid-mode', `Modo local inválido: ${String(mode)}`)
    }
    await this.savePersistent(state => ({ ...state, mode }))
    if (mode === 'off') return this.stop()
    if (mode === 'always-on' && this.persistent.installedModelIds.includes(this.persistent.selectedModelId)) return this.start()
    return this.snapshot()
  }

  private assertNoModelInstall(): void {
    if (this.installJob !== undefined || this.strataInstallPromise !== undefined) {
      throw new LocalModelRuntimeFault('local-model-busy', 'Hay una instalación de modelo en curso.')
    }
  }

  async setDefaultModel(modelId: string, installedOnly = false): Promise<LocalModelRuntimeSnapshot> {
    this.assertNoRemoval()
    this.assertNoModelInstall()
    if (getLocalModel(modelId) === undefined) await this.refreshCatalog()
    const model = getLocalModel(modelId)
    if (model === undefined) throw new LocalModelRuntimeFault('unknown-model', `Modelo local desconocido: ${modelId}`)
    let installedModelIds = this.persistent.installedModelIds
    if (installedOnly) {
      if (this.persistent.mode === 'off') throw new LocalModelRuntimeFault('local-model-disabled', 'Phoenix Local está apagado en Settings.')
      if (this.current.phase === 'installing' || this.current.phase === 'starting' || this.current.phase === 'stopping') {
        throw new LocalModelRuntimeFault('local-model-busy', 'El modelo local está ocupado cambiando de estado.')
      }
      if (model.backend === 'ollama') {
        await this.dependencies.probeOllamaModel(model.ollamaModel)
        installedModelIds = [...new Set([...installedModelIds, modelId])]
      } else if (model.backend === 'strata') {
        const live = await listInstalledStrataModels(true)
        const ids = synchronizeStrataCatalog(live)
        this.publish({ ...this.current,strataInstalledModelIds:ids })
        if (!ids.includes(modelId)) throw new LocalModelRuntimeFault('model-not-installed','Strata no confirmó este modelo instalado y compatible.')
        installedModelIds = [...new Set([...installedModelIds,modelId])]
      } else if (!installedModelIds.includes(modelId)) {
        throw new LocalModelRuntimeFault('model-not-installed', 'El modelo no está instalado.')
      }
      if (modelId === this.persistent.selectedModelId && this.persistent.installedModelIds.includes(modelId)) {
        return this.refreshThinking()
      }
    }
    this.assertNoModelInstall()
    if (this.inferenceCount > 0) throw new LocalModelRuntimeFault('local-model-busy','El modelo local está respondiendo.')
    if (this.current.phase === 'running' || this.server !== undefined) await this.stop()
    await this.savePersistent({ ...this.persistent, selectedModelId: modelId, installedModelIds, thinking: null })
    const phase = this.persistent.installedModelIds.includes(modelId) ? 'ready' : 'not-installed'
    // exactOptionalPropertyTypes: removing an optional capability is not the
    // same as assigning undefined to its property.
    const { thinkingCapabilities: _oldCapabilities, strataActive:_oldStrata, ...withoutCapabilities } = this.current
    this.publish({ ...withoutCapabilities, phase })
    await this.refreshThinking()
    if ((this.persistent.mode === 'always-on' || (model.backend === 'strata' && installedOnly)) && phase === 'ready') { await this.ensureRunning(); return this.snapshot() }
    return this.snapshot()
  }

  async dispose(): Promise<void> {
    await this.stop()
    this.listeners.clear()
  }
}

/**
 * Create a Phoenix Local runtime manager from its injected platform dependencies.
 * @param dependencies - Runtime, filesystem, downloader, and process dependencies.
 * @returns A manager initialized from the durable local-model state.
 */
export async function createLocalModelRuntimeManager(
  dependencies: LocalModelRuntimeManagerDependencies,
): Promise<LocalModelRuntimeManager> {
  const persistent = await dependencies.stateStore.load()
  return new RuntimeManager(dependencies, persistent)
}
