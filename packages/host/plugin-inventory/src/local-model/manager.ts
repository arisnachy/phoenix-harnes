import { runGpuTurn, runGpuTurnEarly } from './image-gpu-turn.js'
import { saveRelayCheckpoint, restoreRelayCheckpoint, discardRelayCheckpoint, wrapRelayCheckpointHooks } from './strata-relay-checkpoint.ts'
import { holdStrataLifecycle, waitForStrataMaintenance } from './strata-manager.ts'
import { prismFiles, prismModel } from './prism-runtime.ts'
import path from 'node:path'
import { listRustingStrataModels, startInstalledRustingStrata } from './rustingstrata-runtime.js'

import { synchronizeRustingStrataCatalog, synchronizeStrataCatalog } from './catalog.js'
import { checkStrataHealth, listInstalledStrataModels, startInstalledStrata, installStrataArtifact, recoverOwnedStrata, configuredStrataRelayRoot } from './strata-runtime.ts'
import { managedRequiredMemory } from './context-plan.js'
import { applyLocalContextPreference, isLocalContextPreference } from './context-preference.js'
import { admitCalibratedContext, isContextCalibration, needsContextCalibration } from './context-calibration.js'
import { attemptedToolCalibration, isToolCalibration } from './tool-calibration.js'
import { availableParallelism } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { canRetryColdMemory } from './resource-plan.js'
import { DEFAULT_LOCAL_MODEL_ID, comparableOllamaTag, getLocalModelCatalog, forgetOllamaCandidate, getLocalModel, getRuntimeManifest, registerOllamaCandidate, synchronizeOllamaCatalog, validOllamaTag, type OllamaDiscoveredModel } from './catalog.js'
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
  LocalContextPreference,
  LocalContextCalibration,
  LocalToolCalibration,
  LocalThinkingCapabilities,
} from './types.js'

export { LocalModelRuntimeFault } from './download.js'

/** Handle for a running local inference server process. */
export interface LocalServerHandle {
  readonly pid?: number
  releaseIfExited?(): boolean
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
  inspectOllamaModel?(modelTag: string, sizeBytes: number): Promise<OllamaDiscoveredModel | undefined>
  warmOllamaContext?(model: LocalModelCatalogEntry, target: number, signal: AbortSignal,
    minimum?: number): Promise<OllamaDiscoveredModel | undefined>
  /** Request release of previously Phoenix-warmed, unselected Ollama runners. */
  reclaimIdleOllama?(selectedTag: string, signal: AbortSignal): Promise<void>
  /** Enable the idle calibration scan in the production runtime. */
  automaticContextCalibration?: boolean
  contextCalibrationKey?(tag: string, signal?: AbortSignal): Promise<string | undefined>
  calibrateOllamaContext?(model: LocalModelCatalogEntry, key: string, signal: AbortSignal): Promise<LocalContextCalibration | undefined>
  calibrateOllamaTools?(model: LocalModelCatalogEntry, profile: LocalContextCalibration, signal: AbortSignal): Promise<LocalToolCalibration>
  enableStrata?: boolean
  enableRustingStrata?: boolean
  rustingStrataGpuFreeBytes?(): Promise<number | undefined>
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
  /** Optional verified staged CPU runtime, evaluated before the pinned CPU fallback. */
  prepareStagedCpuRuntime?(): Promise<string | undefined>
  /** Synthetic exact-model/context validation before exposing a staged runtime. */
  probeStagedRuntime?(base: string, modelPath: string, context: number): Promise<boolean>
  /** Available logical CPUs, honoring OS affinity where supported. */
  availableCpuThreads?(): number
}

/** Sanitized outcome of a request-sized context negotiation, not a benchmark. */
export interface LocalContextNegotiation {
  status: 'confirmed' | 'blocked'
  reason: string
  requested: number
  freeRamBytes: number
  phase: LocalModelRuntimeSnapshot['phase']
  mode: LocalModelMode
  linked: boolean
  detail?: string
}

export interface OwnedMemoryTurnOptions {
  /** Required available physical RAM, including the caller's safety margin. */
  minimumAvailableBytes: number
  /** Maximum time waiting for an idle manager, 0 means fail immediately. */
  waitMs?: number
}

/** Lifecycle API for installing, starting, stopping, and configuring Phoenix Local. */
export interface LocalModelRuntimeManager {
  /** Render-only jobs must settle their owned child processes before returning or throwing. */
  withOwnedMemoryTurn?<T>(render: () => Promise<T>, signal: AbortSignal, options: OwnedMemoryTurnOptions): Promise<T>
  withImageGpuTurn?<T>(render: () => Promise<T>, signal: AbortSignal, options?: { publishBeforeRestore: boolean }): Promise<T>
  /** Internal only: access to the owned RustingStrata process. Never serialized. */
  rustingStrataAuthorization?(baseUrl: string, modelId: string): string | undefined
  /** Retain only timing from the exact owned gateway that finished a streamed turn. */
  recordRustingGatewayTiming?(modelId: string, baseUrl: string, firstAnswerMs: number): void
  snapshot(): LocalModelRuntimeSnapshot
  /** Effective selected model metadata, pinned for the Host's selected model. */
  selectedModelMetadata?(): LocalModelCatalogEntry | undefined
  subscribe(listener: (snapshot: LocalModelRuntimeSnapshot) => void): () => void
  install(modelId: string): Promise<LocalModelRuntimeSnapshot>
  /** Accept a long download without holding the client RPC open. */
  beginInstall?(modelId: string): LocalModelRuntimeSnapshot
  start(): Promise<LocalModelRuntimeSnapshot>
  ensureRunning(): Promise<string>
  waitForMediaRestore?(signal: AbortSignal): Promise<void>
  /** Hold a lease until the proxy finishes forwarding a request. */
  acquireInference?(modelId: string): () => void
  /** Yield an idle benchmark to an incoming inference request. */
  interruptAutomaticCalibration?(signal: AbortSignal): Promise<void>
  stop(): Promise<LocalModelRuntimeSnapshot>
  uninstall(modelId: string): Promise<LocalModelRuntimeSnapshot>
  setMode(mode: LocalModelMode): Promise<LocalModelRuntimeSnapshot>
  setDefaultModel(modelId: string, installedOnly?: boolean): Promise<LocalModelRuntimeSnapshot>
  refreshThinking(): Promise<LocalModelRuntimeSnapshot>
  refreshCatalog(): Promise<LocalModelRuntimeSnapshot>
  /** Refresh capacity for the selected Ollama model without starting it. */
  refreshSelectedOllamaContext(signal?: AbortSignal): Promise<void>
  negotiateOllamaContext?(modelId: string, minimum: number, signal: AbortSignal): Promise<LocalContextNegotiation | void>
  deleteOllamaModel(modelId: string): Promise<LocalModelRuntimeSnapshot>
  setThinking(thinking: LocalThinking): Promise<LocalModelRuntimeSnapshot>
  setContextPreference?(modelId: string, preference: LocalContextPreference): Promise<LocalModelRuntimeSnapshot>
  refreshContextCalibration?(force?: boolean, modelId?: string): Promise<LocalModelRuntimeSnapshot>
  /** Scan linked models and benchmark at most one due profile while idle. */
  scanContextCalibrations?(): Promise<void>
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
  private accelerationRetryAt = 0
  private readonly rejectedStagedRuntimes = new Set<string>()
  private contextPlan: { modelId: string; contextWindow: number } | undefined
  private ensureRunningPromise: Promise<string> | undefined
  private startJob: Promise<LocalModelRuntimeSnapshot> | undefined
  private inferenceCount = 0
  private imageGpuTurn = false
  private persistentWrites = 0
  private imageGpuRestore: Promise<void> | undefined
  private lastInteractiveOllamaUseAt: number | undefined
  private readonly requestedContextByModel = new Map<string, number>()
  private readonly coldMemoryFailures = new Map<string, { freeBytes: number; atMs: number }>()
  private contextCalibrationController: AbortController | undefined
  private automaticCalibrationDone: Promise<void> | undefined
  private activeCalibration: { modelId: string; key: string } | undefined
  private lastCalibrationIdentityCheck = 0
  private calibrationScanTimer: ReturnType<typeof setInterval> | undefined
  private calibrationScanRunning = false
  private calibrationScanCursor = 0
  private disposed = false
  private rustingServer: Awaited<ReturnType<typeof startInstalledRustingStrata>> | undefined
  private strataInstallPromise: Promise<void> | undefined
  private installJob: Promise<void> | undefined
  private backgroundOllamaInstall = false
  private runningProfileHash: string | undefined
  private selectionInProgress = false
  private selectionDone?: Promise<void> | undefined
  private removalInProgress = false
  private selectedRemoval = false
  private lastOllamaCatalogRead = 0
  private ollamaCatalogInflight: Promise<LocalModelRuntimeSnapshot> | undefined

  constructor(
    private readonly dependencies: LocalModelRuntimeManagerDependencies,
    persistent: LocalModelPersistentState,
  ) {
    this.persistent = structuredClone(persistent)
    this.current = {
      ...structuredClone(persistent),
      phase: persistent.installedModelIds.includes(persistent.selectedModelId) ? 'ready' : 'not-installed',
    }
    if (dependencies.automaticContextCalibration === true) {
      this.calibrationScanTimer = setInterval(() => { void this.scanContextCalibrations() }, 30_000)
      this.calibrationScanTimer.unref()
    }
  }

  snapshot(): LocalModelRuntimeSnapshot {
    const snapshot = cloneSnapshot(this.current)
    if (this.inferenceCount > 0) snapshot.activeRequests = this.inferenceCount
    const required = this.requestedContextByModel.get(snapshot.selectedModelId)
    if (required !== undefined) snapshot.lastRequiredContext = required
    const active = this.activeCalibration
    const profile = active?.modelId === snapshot.selectedModelId
      ? this.persistent.contextCalibrations?.[snapshot.selectedModelId]
      : undefined
    if (profile !== undefined && profile.key === active?.key) {
      const { key: _key, ...publicProfile } = profile
      snapshot.contextCalibration = publicProfile
      const selected = this.selectedModelMetadata()
      if (selected?.backend === 'ollama') snapshot.calibratedContextWindow = selected.contextWindow
    }
    snapshot.calibratingContext = this.contextCalibrationController !== undefined
    return this.installJob !== undefined && !this.backgroundOllamaInstall
      && snapshot.phase !== 'installing' && snapshot.phase !== 'starting' && snapshot.phase !== 'stopping'
      ? { ...snapshot, phase: 'installing' } : snapshot
  }

  /** Effective metadata before either model fitting or managed server startup.
   * @returns Selected catalog model, with the same pinned runtime context.
   */
  selectedModelMetadata(): LocalModelCatalogEntry | undefined {
    const model = getLocalModel(this.persistent.selectedModelId)
    if (model?.backend === 'ollama') {
      const compatible = prismModel(model)
      if (compatible) return compatible
      const active = this.activeCalibration
      const profile = active?.modelId === model.id ? this.persistent.contextCalibrations?.[model.id] : undefined
      const measured = profile?.key === active?.key && profile !== undefined
        ? admitCalibratedContext(model, profile, this.dependencies.freeMemoryBytes()) : model
      const tools = profile?.key === active?.key ? profile?.tools : undefined
      const calibrated = tools?.status === 'completed' && tools.maxTools > 0
        ? { ...measured, localToolCapacity: { maxTools: tools.maxTools, maxSchemaChars: tools.maxSchemaChars } } : measured
      const preference = this.persistent.contextPreferences?.[model.id]
      const effective = applyLocalContextPreference(calibrated, preference)
      const native = model.nativeContextWindow
      if (native === undefined) return effective
      // A partial benchmark is not a hard limit: available RAM may have been
      // lower during calibration. The native/user ceiling is only a candidate;
      // the measured profile and fresh resource planner still gate allocation.
      const recoveryContextWindow = Math.min(native, typeof preference === 'number' ? preference : native)
      const probe = profile?.key === active?.key ? profile?.workingProbe : undefined
      const verifiedBootstrapBytes = profile?.key === active?.key
        ? profile?.samples.find(sample => sample.context === 4096 && sample.vramBytes === 0)?.bytes : undefined
      return { ...effective, recoveryContextWindow,
        ...(verifiedBootstrapBytes === undefined ? {} : { verifiedBootstrapBytes }),
        ...(probe?.status === 'passed' ? { minimumWorkingContext: probe.context } : {}) }
    }
    if (model?.backend === 'rustingstrata') return applyLocalContextPreference(model, this.persistent.contextPreferences?.[model.id])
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

  async refreshSelectedOllamaContext(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    if (this.dependencies.inspectOllamaModel === undefined) return
    const selectedId = this.persistent.selectedModelId
    const selected = getLocalModel(selectedId)
    const tag = selected?.backend === 'ollama' ? selected.ollamaModel
      : selected === undefined && selectedId.startsWith('ollama:') && this.persistent.installedModelIds.includes(selectedId)
        ? selectedId.slice('ollama:'.length) : undefined
    if (tag === undefined || !validOllamaTag(tag)) return
    const observed = await this.dependencies.inspectOllamaModel(tag, selected?.sizeBytes ?? 0)
    signal?.throwIfAborted()
    if (observed?.nativeContextWindow === undefined || this.persistent.selectedModelId !== selectedId
      || comparableOllamaTag(observed.tag) !== comparableOllamaTag(tag)) return
    registerOllamaCandidate(tag, observed)
    // Cheap fingerprint checks never execute a calibration inside a chat turn.
    if (this.persistent.contextCalibrations?.[selectedId] !== undefined && this.dependencies.contextCalibrationKey !== undefined
      && (this.activeCalibration?.modelId !== selectedId || Date.now() - this.lastCalibrationIdentityCheck > 30_000)) {
      const key = await this.dependencies.contextCalibrationKey(tag, signal).catch(() => undefined)
      signal?.throwIfAborted()
      if (this.persistent.selectedModelId === selectedId) {
        this.activeCalibration = key === undefined ? undefined : { modelId: selectedId, key }
        if (key !== undefined) this.lastCalibrationIdentityCheck = Date.now()
      }
    }
  }

  /**
   * Keep recently used Ollama runners available between chats. An idle
   * calibration may resize or replace a runner and invalidate its prefix.
   * Manual recalibration and live memory admission retain their own guards.
   * @returns Whether the production idle scheduler should defer its benchmark.
   */
  private protectRecentOllamaPrefix(): boolean {
    const last = this.lastInteractiveOllamaUseAt
    return this.dependencies.automaticContextCalibration === true && last !== undefined
      && Date.now() - last < 5 * 60_000
  }

  /** Inspect all linked models in rotation; never switch the user's selected model. */
  async scanContextCalibrations(): Promise<void> {
    if (this.disposed || this.selectionInProgress || this.calibrationScanRunning || this.protectRecentOllamaPrefix() || this.persistent.mode === 'off'
      || this.contextCalibrationController !== undefined || this.inferenceCount > 0
      || this.installJob !== undefined || this.startJob !== undefined || this.ensureRunningPromise !== undefined
      || this.removalInProgress || this.strataInstallPromise !== undefined) return
    if (prismFiles(this.persistent.selectedModelId)) return
    this.calibrationScanRunning = true
    try {
      await this.refreshCatalog()
      const ids = this.persistent.installedModelIds.filter(id => getLocalModel(id)?.backend === 'ollama')
      if (ids.length === 0) return
      for (let offset = 0; offset < ids.length; offset++) {
        const index = (this.calibrationScanCursor + offset) % ids.length
        const id = ids[index]
        if (id === undefined || this.disposed || this.inferenceCount > 0 || this.installJob !== undefined
          || this.startJob !== undefined || this.ensureRunningPromise !== undefined
          || this.contextCalibrationController !== undefined) return
        const before = this.persistent.contextCalibrations?.[id]?.checkedAt
        await this.refreshContextCalibration(false, id)
        if (before !== this.persistent.contextCalibrations?.[id]?.checkedAt) {
          this.calibrationScanCursor = (index + 1) % ids.length
          return
        }
      }
    } catch {
      // Daemon or hardware discovery is temporarily unavailable. Retry next scan.
    } finally {
      this.calibrationScanRunning = false
    }
  }

  // Background calibration is subordinate to the selected model. A second
  // runner must not consume the RAM needed for the next conversational turn.
  private canCalibrateUnselected(model: LocalModelCatalogEntry): boolean {
    const selected = this.selectedModelMetadata()
    if (selected === undefined || selected.id === model.id
      || !this.persistent.installedModelIds.includes(selected.id)) return true
    if ((selected.residentContextWindow ?? 0) > 0 || this.server !== undefined) return false
    const free = this.dependencies.freeMemoryBytes()
    const selectedBytes = Math.max(selected.sizeBytes, selected.estimatedRamBytes)
    const candidateBytes = Math.max(model.sizeBytes, model.estimatedRamBytes)
    return Number.isFinite(free) && Number.isFinite(selectedBytes) && selectedBytes > 0
      && Number.isFinite(candidateBytes) && candidateBytes > 0
      && free >= selectedBytes + candidateBytes + 2 * 1024 ** 3
  }

  /** Reuse one durable profile per exact model/hardware, or explicitly recalibrate.
   * @param force - Explicit user request to rerun a completed calibration.
   * @param modelId - Expected selected model, if supplied by Settings.
   * @returns Current snapshot; busy/unsupported automatic requests do not probe.
   */
  async refreshContextCalibration(force = false, modelId = this.persistent.selectedModelId): Promise<LocalModelRuntimeSnapshot> {
    const keyFor = this.dependencies.contextCalibrationKey?.bind(this.dependencies)
    const calibrate = this.dependencies.calibrateOllamaContext?.bind(this.dependencies)
    if (keyFor === undefined || calibrate === undefined || this.disposed
      || (force && modelId !== this.persistent.selectedModelId)
      || this.persistent.mode === 'off' || !this.persistent.installedModelIds.includes(modelId)) return this.snapshot()
    const selectedId = this.persistent.selectedModelId
    const selected = modelId === selectedId
    const busy = (): boolean => this.disposed || this.selectionInProgress || (!force && this.protectRecentOllamaPrefix())
      || this.persistent.selectedModelId !== selectedId || this.persistent.mode === 'off'
      || this.contextCalibrationController !== undefined || this.inferenceCount > 0 || this.strataInstallPromise !== undefined
      || this.installJob !== undefined || this.removalInProgress || this.ensureRunningPromise !== undefined
      || ['installing', 'starting', 'stopping'].includes(this.current.phase)
    const busyResult = (): LocalModelRuntimeSnapshot => {
      if (force) throw new LocalModelRuntimeFault('local-model-busy', 'Espera a que termine la operación local.')
      return this.snapshot()
    }
    if (busy()) return busyResult()
    let model = getLocalModel(modelId)
    if (model?.backend !== 'ollama') {
      if (!selected) return this.snapshot()
      await this.refreshSelectedOllamaContext()
      model = getLocalModel(modelId)
      if (model?.backend !== 'ollama') return this.snapshot()
    }
    if (!selected && !this.canCalibrateUnselected(model)) return this.snapshot()
    // Read-only fingerprint checks do not fence ordinary inference. Recheck
    // the selected model and ownership after the await before any allocation.
    const key = await keyFor(model.ollamaModel).catch(() => undefined)
    if (busy() || !this.persistent.installedModelIds.includes(modelId)) return busyResult()
    if (key === undefined) {
      if (selected) this.activeCalibration = undefined
      if (force) throw new LocalModelRuntimeFault('context-calibration-unavailable', 'No se pudo identificar el modelo y el hardware.')
      return this.snapshot()
    }
    if (selected) {
      this.activeCalibration = { modelId, key }
      this.lastCalibrationIdentityCheck = Date.now()
    }
    const saved = this.persistent.contextCalibrations?.[modelId]
    const reclaim = model.residentVramBytes === 0 ? (model.residentBytes ?? 0) : 0
    const available = this.dependencies.freeMemoryBytes() + reclaim
    const due = needsContextCalibration(saved, key, model.nativeContextWindow, available, Date.now(),
      this.dependencies.automaticContextCalibration === true)
    const reuseContext = !force && !due
    if (reuseContext && (saved?.tools !== undefined || saved?.safeContext === 0 || saved === undefined
      || saved.stopReason === 'other-resident' || saved.stopReason === 'unverified' || saved.stopReason === 'budget'
      || !selected || this.dependencies.calibrateOllamaTools === undefined)) return this.snapshot()
    if (busy()) return busyResult()
    if (!selected && !this.canCalibrateUnselected(model)) return this.snapshot()
    const controller = new AbortController()
    const settled = Promise.withResolvers<void>()
    this.contextCalibrationController = controller
    if (!force) this.automaticCalibrationDone = settled.promise
    try {
      this.publish(this.current)
      if (selected) await this.refreshSelectedOllamaContext(controller.signal)
      else {
        const observed = await this.dependencies.inspectOllamaModel?.(model.ollamaModel, model.sizeBytes)
        if (observed !== undefined && comparableOllamaTag(observed.tag) === comparableOllamaTag(model.ollamaModel)) {
          registerOllamaCandidate(model.ollamaModel, observed)
        }
      }
      const actual = getLocalModel(modelId)
      // A verified resident runner may contain useful conversation checkpoints
      // even before the first Host inference or after the recent-use grace period.
      // Background benchmarks must not replace it. Explicit recalibration and
      // request-sized admission retain their existing independent paths.
      if (!force && this.dependencies.automaticContextCalibration === true && selected
        && actual?.backend === 'ollama' && (actual.residentContextWindow ?? 0) > 0
        && (actual.residentBytes ?? 0) > 0) return this.snapshot()
      if (actual?.backend === 'ollama' && actual.nativeContextWindow !== undefined && actual.nativeContextWindow > 0
        && Number.isSafeInteger(actual.nativeContextWindow) && actual.sizeBytes > 0 && !controller.signal.aborted) {
        // Persist an attempted profile before reserving memory. A Host crash or
        // interruption is subject to the retry cooldown.
        const previous = this.persistent.contextCalibrations?.[modelId]
        if (previous?.key !== key) {
          const attempted: LocalContextCalibration = { key, nativeContext: actual.nativeContextWindow,
            maxAllocated: 0, safeContext: 0, samples: [], stopReason: 'unverified', checkedAt: new Date().toISOString(),
            ...(this.dependencies.calibrateOllamaTools === undefined ? {} : { tools: attemptedToolCalibration() }) }
          await this.savePersistent({
            ...this.persistent,
            contextCalibrations: { ...this.persistent.contextCalibrations, [modelId]: attempted } })
        }
        const profile = controller.signal.aborted ? undefined : reuseContext ? saved : await calibrate(actual, key, controller.signal)
        if (isContextCalibration(profile)
          && !controller.signal.aborted
          && this.persistent.selectedModelId === selectedId
          && this.persistent.installedModelIds.includes(modelId)
          && profile.key === key
          && await keyFor(actual.ollamaModel, controller.signal) === key && !controller.signal.aborted) {
          // Save context independently; older profiles migrate without re-probing allocation.
          const toolProbe = selected && profile.safeContext > 0 && profile.stopReason !== 'other-resident'
            ? this.dependencies.calibrateOllamaTools?.bind(this.dependencies) : undefined
          // Temporary RAM pressure cannot erase a stronger verified profile.
          // Live admission still checks the current free memory before reuse.
          const stronger = saved?.key === key && saved.nativeContext === profile.nativeContext
            && saved.maxAllocated >= profile.maxAllocated && saved.safeContext > profile.safeContext
            ? { ...saved, stopReason: profile.stopReason, checkedAt: profile.checkedAt } : profile
          // Keep the latest passing workload evidence independent of allocation.
          const probe = profile.workingProbe?.status === 'passed' ? profile.workingProbe
            : saved?.key === key && saved.workingProbe?.status === 'passed'
              && saved.workingProbe.context <= stronger.safeContext ? saved.workingProbe : profile.workingProbe ?? stronger.workingProbe
          const retained = probe === undefined ? stronger : { ...stronger, workingProbe: probe }
          const attempted = toolProbe === undefined ? retained : { ...retained, tools: attemptedToolCalibration() }
          await this.savePersistent({
            ...this.persistent, contextCalibrations: { ...this.persistent.contextCalibrations, [modelId]: attempted },
          })
          if (selected) this.activeCalibration = { modelId, key }
          if (toolProbe !== undefined && !controller.signal.aborted) {
            const tools = await toolProbe(actual, profile, controller.signal)
            if (isToolCalibration(tools)
              && !controller.signal.aborted
              && await keyFor(actual.ollamaModel, controller.signal) === key
              && !controller.signal.aborted) {
              await this.savePersistent({
                ...this.persistent,
                contextCalibrations: { ...this.persistent.contextCalibrations, [modelId]: { ...retained, tools } } })
            }
          }
          if (selected && !controller.signal.aborted) await this.refreshSelectedOllamaContext(controller.signal)
        } else if (force && !controller.signal.aborted) {
          throw new LocalModelRuntimeFault('context-calibration-unavailable', 'El motor no pudo comprobar el contexto en este momento.')
        }
      }
    } catch (error) {
      // A failed retry must not cause a new benchmark every inventory tick.
      // Keep prior verified measurements and record the failure for backoff.
      const last = this.persistent.contextCalibrations?.[modelId]
      if (!controller.signal.aborted && last?.key === key && this.persistent.installedModelIds.includes(modelId)) {
        await this.savePersistent({ ...this.persistent, contextCalibrations: {
          ...this.persistent.contextCalibrations,
          [modelId]: { ...last, stopReason: 'unverified', checkedAt: new Date().toISOString() },
        } }).catch(() => undefined)
      }
      // Calibration is additive; never turn an otherwise usable installation into an error.
      if (force && !controller.signal.aborted) throw fault(error, 'context-calibration-failed', 'No se pudo verificar el contexto. Se conserva el perfil anterior.')
    } finally {
      this.contextCalibrationController = undefined
      this.automaticCalibrationDone = undefined
      settled.resolve()
      this.publish(this.current)
    }
    return this.snapshot()
  }

  /** Negotiate a request-sized context without changing model or user preference.
   * @param modelId - Expected selected model identity.
   * @param minimum - Required full context including output and framing.
   * @param signal - Caller cancellation.
   */
  async negotiateOllamaContext(modelId: string, minimum: number, signal: AbortSignal): Promise<LocalContextNegotiation> {
    signal.throwIfAborted()
    const outcome = (reason: string, status: LocalContextNegotiation['status'] = 'blocked', detail?: string): LocalContextNegotiation => ({
      status, reason, requested: minimum, freeRamBytes: this.dependencies.freeMemoryBytes(),
      phase: this.current.phase, mode: this.persistent.mode,
      linked: this.persistent.installedModelIds.includes(modelId),
      ...(detail === undefined ? {} : { detail }),
    })
    if (this.persistent.selectedModelId !== modelId) return outcome('model-mismatch')
    if (this.persistent.mode === 'off') return outcome('local-disabled')
    if (!this.persistent.installedModelIds.includes(modelId)) return outcome('model-not-linked')
    if (Number.isSafeInteger(minimum) && minimum >= 4096) this.requestedContextByModel.set(modelId, minimum)
    await this.interruptAutomaticCalibration(signal)
    if (this.contextCalibrationController !== undefined) return outcome('calibration-running')
    if (this.selectionInProgress) return outcome('lifecycle-busy')
    if (this.inferenceCount > 0) return outcome('inference-running')
    if ((this.installJob !== undefined && !this.backgroundOllamaInstall) || this.selectedRemoval
      || ['installing', 'starting', 'stopping'].includes(this.current.phase)) return outcome('lifecycle-busy')
    const release = this.acquireInference(modelId)
    let coldAttemptFree: number | undefined
    let attemptedModel: LocalModelCatalogEntry | undefined
    try {
      await this.refreshSelectedOllamaContext(signal)
      signal.throwIfAborted()
      let model = this.selectedModelMetadata()
      if (model?.backend !== 'ollama' || model.id !== modelId) return outcome('not-ollama')
      let reclamationAttempted = false
      const reclaim = async (tag: string): Promise<boolean> => {
        if (reclamationAttempted || this.dependencies.reclaimIdleOllama === undefined) return false
        reclamationAttempted = true
        const before = this.dependencies.freeMemoryBytes()
        try {
          await this.dependencies.reclaimIdleOllama(tag, signal)
        } catch {
          signal.throwIfAborted()
        }
        signal.throwIfAborted()
        return this.dependencies.freeMemoryBytes() >= before + 256 * 1024 ** 2
      }
      const ceiling = model.recoveryContextWindow ?? model.contextWindow
      if (!Number.isSafeInteger(minimum) || minimum < 4096 || minimum > ceiling) return outcome('outside-context-ceiling')
      // Interactive admission proves only the allocation this turn needs.
      // Idle calibration owns the preferred 64K+ capacity; do not reload a
      // warm runner to chase an estimated ceiling or optional preference.
      const target = Math.min(ceiling, Math.ceil(minimum / 4096) * 4096)
      if ((model.residentContextWindow ?? 0) >= 4096) this.coldMemoryFailures.delete(modelId)
      else {
        coldAttemptFree = this.dependencies.freeMemoryBytes()
        const prior = this.coldMemoryFailures.get(modelId)
        if (prior !== undefined && !canRetryColdMemory(prior.freeBytes, coldAttemptFree, prior.atMs, Date.now())) {
          if (!await reclaim(model.ollamaModel)) {
            return outcome('context-recovery-memory-pressure', 'blocked', 'Cold recovery already reached the RAM reserve; automatic reclamation did not recover enough headroom.')
          }
          await this.refreshSelectedOllamaContext(signal)
          model = this.selectedModelMetadata()
          if (model?.backend !== 'ollama' || model.id !== modelId) return outcome('not-ollama')
          coldAttemptFree = this.dependencies.freeMemoryBytes()
        }
      }
      if (model.contextWindow >= minimum && (model.residentContextWindow ?? 0) >= minimum
        && (model.residentBytes ?? 0) > 0) return outcome('already-resident', 'confirmed')
      if (this.dependencies.warmOllamaContext === undefined || model.nativeContextWindow === undefined) return outcome('metadata-unavailable')
      let observed: OllamaDiscoveredModel | undefined
      try {
        attemptedModel = model
        observed = await this.dependencies.warmOllamaContext(model, target, signal, minimum)
      } catch (error) {
        signal.throwIfAborted()
        // Admission can also fail while the selected model is already warm.
        // Reclaim only other idle Phoenix-owned runners, preserving the selected
        // model, full request, and physical RAM reserve. Retry once only after
        // measured headroom improves; never unload the selected runner here.
        if (!(error instanceof LocalModelRuntimeFault)
          || (error.code !== 'context-recovery-memory-pressure' && error.code !== 'context-recovery-admission')
          || !await reclaim(model.ollamaModel)) throw error
        await this.refreshSelectedOllamaContext(signal)
        const fresh = this.selectedModelMetadata()
        if (fresh?.backend !== 'ollama' || fresh.id !== modelId || fresh.nativeContextWindow === undefined) throw error
        if (coldAttemptFree !== undefined) coldAttemptFree = this.dependencies.freeMemoryBytes()
        if ((fresh.residentContextWindow ?? 0) >= minimum && fresh.contextWindow >= minimum
          && (fresh.residentBytes ?? 0) > 0) return outcome('already-resident', 'confirmed')
        attemptedModel = fresh
        observed = await this.dependencies.warmOllamaContext(fresh, target, signal, minimum)
      }
      signal.throwIfAborted()
      if (observed?.nativeContextWindow === undefined || this.persistent.selectedModelId !== modelId
        || comparableOllamaTag(observed.tag) !== comparableOllamaTag(model.ollamaModel)
        || (observed.residentContextWindow ?? 0) < 4096) return outcome('allocation-unverified')
      // A smaller real allocation is valuable even when it cannot satisfy the
      // original request. Publish it so the adapter can refit without fiction.
      const resident = observed.residentContextWindow ?? 0
      this.coldMemoryFailures.delete(modelId)
      registerOllamaCandidate(model.ollamaModel, resident < minimum
        ? { ...observed, contextWindow: resident, maxTokens: Math.min(observed.maxTokens, Math.max(1, Math.floor(resident / 8))) }
        : observed)
      this.publish(this.current)
      return resident < minimum ? outcome('resident-below-request') : outcome('resident-verified', 'confirmed')
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof LocalModelRuntimeFault && error.code.startsWith('context-recovery-')) {
        if (error.code === 'context-recovery-memory-pressure' && coldAttemptFree !== undefined) {
          if (this.coldMemoryFailures.size >= 128) this.coldMemoryFailures.clear()
          this.coldMemoryFailures.set(modelId, { freeBytes: coldAttemptFree, atMs: Date.now() })
        }
        return outcome(error.code, 'blocked', error.message)
      }
      const timeout = error instanceof Error && error.name === 'TimeoutError'
      const transport = error instanceof TypeError && error.message === 'fetch failed'
      // A timed-out or disconnected HTTP caller does not prove that the daemon
      // failed to allocate its runner. Read live residency once, without a
      // second load or a second inference. Never recover explicit RAM failures.
      if ((timeout || transport) && attemptedModel?.backend === 'ollama'
        && this.dependencies.inspectOllamaModel !== undefined) {
        const fresh = await this.dependencies.inspectOllamaModel(attemptedModel.ollamaModel, attemptedModel.sizeBytes)
          .catch(() => undefined)
        signal.throwIfAborted()
        if (this.persistent.selectedModelId === modelId && fresh?.nativeContextWindow !== undefined
          && fresh.nativeContextWindow >= minimum
          && comparableOllamaTag(fresh.tag) === comparableOllamaTag(attemptedModel.ollamaModel)
          && (fresh.residentContextWindow ?? 0) >= minimum && (fresh.residentBytes ?? 0) > 0) {
          registerOllamaCandidate(attemptedModel.ollamaModel, fresh)
          const effective = this.selectedModelMetadata()
          if (effective?.id === modelId && effective.contextWindow >= minimum
            && (effective.residentContextWindow ?? 0) >= minimum) {
            this.coldMemoryFailures.delete(modelId)
            this.publish(this.current)
            return outcome('resident-verified', 'confirmed')
          }
        }
      }
      if (timeout) return outcome('context-recovery-timeout', 'blocked', 'Ollama did not confirm context before the negotiation deadline.')
      if (transport) return outcome('context-recovery-transport', 'blocked', 'The loopback Ollama connection failed during context negotiation.')
      return outcome('negotiation-failed', 'blocked', 'Unexpected context negotiation failure.')
    } finally {
      release()
    }
  }

  /** Rate-limited live inventory: avoid flooding the daemon during a model pull. */
  async refreshCatalog(): Promise<LocalModelRuntimeSnapshot> {
    const tasks: Promise<void>[] = []
    if (this.dependencies.enableStrata) {
      tasks.push((async () => {
        try {
          const strataInstalledModelIds = synchronizeStrataCatalog(await listInstalledStrataModels())
          this.publish({ ...this.current, strataInstalledModelIds })
        } catch { /* Discovery failure leaves the previous catalog intact. */ }
      })())
    }
    if (this.dependencies.enableRustingStrata) {
      tasks.push((async () => {
        try {
          const discovered = await listRustingStrataModels(this.dependencies.paths)
          const rustingStrataInstalledModelIds = synchronizeRustingStrataCatalog(
            discovered.filter(model => !this.persistent.rustingStrataExcludedIds?.includes(model.id)))
          const phase = this.current.phase === 'not-installed' && rustingStrataInstalledModelIds.includes(this.current.selectedModelId)
            ? 'ready'
            : this.current.phase
          this.publish({ ...this.current, rustingStrataInstalledModelIds, phase })
        } catch { /* Discovery failure leaves the previous catalog intact. */ }
      })())
    }
    await Promise.allSettled(tasks)
    if (this.dependencies.listOllamaModels === undefined) return this.snapshot()
    if (this.ollamaCatalogInflight !== undefined) return this.ollamaCatalogInflight
    if (Date.now() - this.lastOllamaCatalogRead < 15_000) return this.snapshot()
    this.ollamaCatalogInflight = (async () => {
      try {
        const models = await this.dependencies.listOllamaModels?.()
        if (models === undefined) return this.snapshot()
        const ollamaInstalledModelIds = synchronizeOllamaCatalog(models)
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

  /** Discover native reasoning controls for the selected local runtime. */
  async refreshThinking(): Promise<LocalModelRuntimeSnapshot> {
    const selectedModelId = this.persistent.selectedModelId
    const model = getLocalModel(selectedModelId)
    if (model?.backend === 'rustingstrata') {
      const owned = this.rustingServer
      if (this.current.phase !== 'running' || owned === undefined) return this.snapshot()
      const live = await owned.readTelemetry()
      if (this.persistent.selectedModelId === selectedModelId && this.rustingServer === owned && this.snapshot().phase === 'running') {
        const { rustingStrataTelemetry: _old, ...rest } = this.current
        this.publish({ ...rest, ...(live === undefined ? {} : { rustingStrataTelemetry: live }) })
      }
      return this.snapshot()
    }
    if (model?.backend === 'strata') {
      const base = this.current.baseUrl
      const active = this.current.phase === 'running' && base !== undefined && await checkStrataHealth(base,model)
      if (this.persistent.selectedModelId === selectedModelId) this.publish({ ...this.current,strataActive:active })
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

  /** Persist a context target without bypassing live memory admission.
   * @param modelId - Selected model identity from the settings snapshot.
   * @param preference - Automatic, native maximum or explicit token count.
   * @returns Updated local runtime snapshot.
   */
  async setContextPreference(modelId: string, preference: LocalContextPreference): Promise<LocalModelRuntimeSnapshot> {
    this.assertNoRemoval()
    if (this.inferenceCount > 0 || this.installJob !== undefined || ['installing', 'starting', 'stopping'].includes(this.current.phase)) {
      throw new LocalModelRuntimeFault('local-model-busy', 'El modelo local está ocupado.')
    }
    const model = getLocalModel(this.persistent.selectedModelId)
    if (model?.id === modelId && model.backend === 'rustingstrata') {
      if (!isLocalContextPreference(preference) || preference === 'auto'
        || (typeof preference === 'number' && preference > model.contextWindow)) {
        throw new LocalModelRuntimeFault('invalid-context', 'Contexto no admitido para este perfil RustingStrata.')
      }
      if (this.persistent.contextPreferences?.[modelId] === preference) return this.snapshot()
      const settled = Promise.withResolvers<void>()
      this.selectionDone = settled.promise
      this.selectionInProgress = true
      try {
        if (this.rustingServer !== undefined) await this.stop()
        await this.savePersistent({ ...this.persistent,
          contextPreferences: { ...this.persistent.contextPreferences, [modelId]: preference } })
        this.publish(this.current)
        return this.snapshot()
      } finally {
        this.selectionInProgress = false
        this.selectionDone = undefined
        settled.resolve()
      }
    }
    if (model?.id !== modelId || model.backend !== 'ollama' || !isLocalContextPreference(preference)
      || (preference !== 'auto' && (model.nativeContextWindow === undefined
        || (typeof preference === 'number' && preference > model.nativeContextWindow)))) {
      throw new LocalModelRuntimeFault('invalid-context', 'Contexto no admitido para el modelo local seleccionado.')
    }
    await this.savePersistent({ ...this.persistent, contextPreferences: { ...this.persistent.contextPreferences, [modelId]: preference } })
    await this.refreshSelectedOllamaContext()
    this.publish(this.current)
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
    this.assertNoRemoval()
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
    await this.savePersistent({ ...this.persistent, thinking })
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

  private async savePersistent(next: LocalModelPersistentState): Promise<void> {
    this.persistentWrites++
    try {
      await this.dependencies.stateStore.save(next)
      if (this.persistent.selectedModelId !== next.selectedModelId) this.contextPlan = undefined
      this.persistent = structuredClone(next)
      this.current = { ...this.current, ...structuredClone(next) }
    } finally {
      this.persistentWrites--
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

  beginInstall(modelId: string): LocalModelRuntimeSnapshot {
    this.assertNoRemoval()
    const selected = getLocalModel(this.persistent.selectedModelId)
    const requested = getLocalModel(modelId)
    const targetTag = requested?.backend === 'ollama' ? requested.ollamaModel
      : modelId.startsWith('ollama:') ? modelId.slice('ollama:'.length) : undefined
    // A pull of a different Ollama artifact is a disk/network operation, not
    // permission to replace the selected model or its resident context.
    const background = selected?.backend === 'ollama' && targetTag !== undefined && validOllamaTag(targetTag)
      && comparableOllamaTag(targetTag) !== comparableOllamaTag(selected.ollamaModel)
      && this.persistent.installedModelIds.includes(selected.id)
      && (this.current.phase === 'running' || this.current.phase === 'ready')
    const reason = this.installJob !== undefined || this.strataInstallPromise !== undefined
      ? 'Hay una instalación de modelo en curso.'
      : this.startJob !== undefined || this.ensureRunningPromise !== undefined || this.current.phase === 'starting'
        ? 'El motor local se está iniciando. Reintenta cuando termine.'
        : !background && this.inferenceCount > 0
          ? `Hay ${String(this.inferenceCount)} solicitud(es) local(es) en curso. Espera a que finalicen o cancélalas desde el chat.`
          : this.current.phase === 'stopping'
            ? 'El motor local se está deteniendo. Reintenta cuando termine.'
            : this.current.phase === 'installing'
              ? 'El motor local está instalando un modelo.'
              : undefined
    if (reason !== undefined) throw new LocalModelRuntimeFault('local-model-busy', reason)
    const { error: _error, progress: _progress, ...clean } = this.current
    this.current = { ...clean, installation: { modelId, stage: 'preparing' } }
    this.backgroundOllamaInstall = background
    const operation = background && targetTag !== undefined
      ? this.installBackgroundOllama(targetTag) : this.install(modelId)
    const job = operation.then(() => {
      if (!modelId.startsWith('strata:')) this.installStage(this.current.phase === 'error' ? 'failed' : 'complete')
    }, (error: unknown) => {
      const failure = fault(error, 'install-failed', 'No se pudo instalar el modelo local.')
      if (background) this.publish({ ...this.current, error: { code: failure.code, message: failure.message } })
      else this.publishError(failure)
      this.installStage('failed')
    }).finally(() => {
      if (this.installJob === job) {
        this.installJob = undefined
        this.backgroundOllamaInstall = false
        this.publish(this.current)
      }
    })
    this.installJob = job
    this.publish(this.current)
    return this.snapshot()
  }

  private async installBackgroundOllama(tag: string): Promise<LocalModelRuntimeSnapshot> {
    try {
      await this.dependencies.probeOllamaModel(tag)
    } catch (error) {
      if (!(error instanceof LocalModelRuntimeFault) || error.code !== 'ollama-model-missing'
        || this.dependencies.pullOllamaModel === undefined) throw error
      this.installStage('model-download')
      await this.dependencies.pullOllamaModel(tag, (progress) => {
        this.publish({ ...this.current, progress })
      })
      this.installStage('verifying')
      await this.dependencies.probeOllamaModel(tag)
    }
    this.installStage('verifying')
    this.lastOllamaCatalogRead = 0
    await this.refreshCatalog()
    const actual = getLocalModelCatalog().find(entry => entry.backend === 'ollama'
      && comparableOllamaTag(entry.ollamaModel) === comparableOllamaTag(tag))
      ?? registerOllamaCandidate(tag)
    if (actual === undefined) throw new LocalModelRuntimeFault('unknown-model', 'No se pudo registrar el modelo descargado.')
    await this.savePersistent({
      ...this.persistent,
      installedModelIds: [...new Set([...this.persistent.installedModelIds, actual.id])],
    })
    this.publish(this.current)
    return this.snapshot()
  }

  async install(modelId: string): Promise<LocalModelRuntimeSnapshot> {
    this.assertNoRemoval()
    if (this.installJob !== undefined || this.startJob !== undefined || this.ensureRunningPromise !== undefined || this.inferenceCount > 0 || ['installing', 'starting', 'stopping'].includes(this.current.phase)) throw new LocalModelRuntimeFault('local-model-busy', 'El motor local está ocupado.')
    if (this.strataInstallPromise) throw new LocalModelRuntimeFault('local-model-busy','Strata ya está preparando un modelo.')
    if (modelId.startsWith('strata:')) return this.installStrata(modelId)
    const requested = getLocalModel(modelId)
    const model = requested ?? (modelId.startsWith('ollama:')
      ? registerOllamaCandidate(modelId.slice('ollama:'.length)) : undefined)
    if (model === undefined) throw new LocalModelRuntimeFault('unknown-model', `Modelo local desconocido: ${modelId}`)
    modelId = model.id
    if (model.backend === 'rustingstrata') throw new LocalModelRuntimeFault('invalid-model', 'Selecciona el perfil experimental de RustingStrata para activarlo.')
    if (model.backend === 'strata') throw new LocalModelRuntimeFault('invalid-model','Selecciona la variante exacta de Strata.')
    if (model.backend === 'ollama') {
      if (this.current.phase === 'running') await this.stop()
      this.publishPhase('installing')
      try {
        if (!model.ollamaModel) throw new LocalModelRuntimeFault('invalid-model', 'Falta el identificador de Ollama.')
        try {
          await this.dependencies.probeOllamaModel(model.ollamaModel)
        } catch (error) {
          if (!(error instanceof LocalModelRuntimeFault)
            || error.code !== 'ollama-model-missing'
            || this.dependencies.pullOllamaModel === undefined) throw error
          this.installStage('model-download')
          await this.dependencies.pullOllamaModel(model.ollamaModel, (progress) => {
            if (this.current.phase === 'installing') this.publish({ ...this.current, progress })
          })
          this.installStage('verifying')
          await this.dependencies.probeOllamaModel(model.ollamaModel)
        }
        this.installStage('verifying')
        this.lastOllamaCatalogRead = 0
        await this.refreshCatalog()
        const actual = getLocalModelCatalog().find(entry => entry.backend === 'ollama'
          && comparableOllamaTag(entry.ollamaModel) === comparableOllamaTag(model.ollamaModel))
        if (actual !== undefined) modelId = actual.id
        const installedModelIds = [...new Set([...this.persistent.installedModelIds, modelId])]
        await this.savePersistent({ ...this.persistent, selectedModelId: modelId, installedModelIds })
        this.publishPhase('ready')
        await this.refreshThinking()
        await this.refreshContextCalibration()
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
    if (this.imageGpuTurn || !this.dependencies.enableStrata || this.inferenceCount > 0 || ['installing','starting','stopping'].includes(this.current.phase)) {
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

  start(): Promise<LocalModelRuntimeSnapshot> {
    if (this.imageGpuTurn) return Promise.reject(new LocalModelRuntimeFault('local-model-busy', 'El generador multimedia está usando la GPU.'))
    if (this.startJob !== undefined) return this.startJob
    const job = this.startInternal().catch((error: unknown) => {
      if (this.current.phase === 'starting') {
        this.publishError(fault(error, 'start-failed', 'Phoenix Local no pudo iniciar el motor.'))
      }
      throw error
    }).finally(() => {
      if (this.startJob === job) this.startJob = undefined
    })
    this.startJob = job
    return job
  }

  private async startInternal(expectedProfile?: { id: string; hash: string }): Promise<LocalModelRuntimeSnapshot> {
    if (this.contextCalibrationController !== undefined || this.selectedRemoval) throw new LocalModelRuntimeFault('local-model-busy', 'Se está cambiando o calibrando el modelo local seleccionado.')
    // Refresh even the pinned Ollama model before its first request so the
    // effective runtime window reflects the installed tag and host memory.
    const selected = getLocalModel(this.persistent.selectedModelId)
    if (selected === undefined || selected.backend === 'ollama' || selected.backend === 'strata' || selected.backend === 'rustingstrata') await this.refreshCatalog()
    // Production Ollama calibration belongs to the idle scheduler, not the
    // first visible request or explicit startup. Refresh measured metadata
    // instead of delaying startup with synthetic multi-allocation inference.
    if (this.ensureRunningPromise === undefined) {
      if (this.dependencies.automaticContextCalibration === true
        && getLocalModel(this.persistent.selectedModelId)?.backend === 'ollama') {
        await this.refreshSelectedOllamaContext()
      } else await this.refreshContextCalibration()
    }
    if (this.current.phase === 'running' && (this.server !== undefined || getLocalModel(this.persistent.selectedModelId)?.backend === 'ollama')) {
      if (selected?.backend === 'rustingstrata') {
        if (!this.rustingServer?.releaseIfExited()) return this.snapshot()
        this.server = this.rustingServer = undefined
        const { pid: _pid, port: _port, baseUrl: _url, ...rest } = this.current
        this.publish({ ...rest, phase: 'ready' })
      } else {
        if (selected?.backend !== 'strata') return this.snapshot()
        if (this.current.baseUrl && this.runningProfileHash === selected.profileHash
          && await checkStrataHealth(this.current.baseUrl, selected)) return this.snapshot()
        // The proxy already holds a lease. Never stop a possibly busy server
        // or replay a request. Only a confirmed dead owner can be discarded.
        if (this.server?.releaseIfExited?.()) {
          this.server = undefined
          const { pid: _pid, port: _port, baseUrl: _url, ...rest } = this.current
          this.publish({ ...rest, phase: 'ready', strataActive: false })
        } else if (this.runningProfileHash === selected.profileHash && this.current.port !== undefined) {
          if (await recoverOwnedStrata(selected, this.current.port)) {
            this.publish({ ...this.current, strataActive:true })
            return this.snapshot()
          }
          throw new LocalModelRuntimeFault('strata-start-failed', 'Strata no pudo recargar el modelo seleccionado sin interrumpir su servidor.')
        } else {
          await this.stop()
        }
      }
    }
    if (this.persistent.mode === 'off') {
      throw new LocalModelRuntimeFault('local-model-disabled', 'Phoenix Local está apagado en Settings.')
    }
    const model = this.selectedModelMetadata()
    if (expectedProfile !== undefined && (model?.backend !== 'strata' || model.id !== expectedProfile.id || model.profileHash !== expectedProfile.hash)) {
      throw new LocalModelRuntimeFault('strata-profile-changed', 'El perfil exacto de Strata cambió durante el relevo; no se inició otro perfil.')
    }
    if (model === undefined) throw new LocalModelRuntimeFault('unknown-model', 'El modelo local seleccionado ya no existe en el catálogo.')
    const installed = model.backend === 'rustingstrata'
      ? Boolean(this.current.rustingStrataInstalledModelIds?.includes(model.id))
      : model.backend === 'strata'
        ? Boolean(this.current.strataInstalledModelIds?.includes(model.id)) || this.persistent.installedModelIds.includes(model.id)
        : model.backend === 'ollama'
          ? Boolean(this.current.ollamaInstalledModelIds?.includes(model.id)) || this.persistent.installedModelIds.includes(model.id)
          : this.persistent.installedModelIds.includes(model.id)
    if (!installed) {
      throw new LocalModelRuntimeFault('model-not-installed', 'Phoenix Local no está instalado. Instálalo desde Settings → Models.')
    }
    if (model.backend === 'ollama') {
      this.publishPhase('starting')
      try {
        if (!model.ollamaModel) throw new LocalModelRuntimeFault('invalid-model', 'Falta el identificador de Ollama.')
        await this.dependencies.probeOllamaModel(model.ollamaModel)
        this.publish({
          ...this.current,
          phase: 'running',
          port: 11_434,
          baseUrl: 'http://127.0.0.1:11434/v1',
        })
        await this.refreshThinking()
        return this.snapshot()
      } catch (error) {
        const runtimeError = fault(error, 'ollama-unavailable', 'Ollama no está disponible en 127.0.0.1:11434.')
        this.publishError(runtimeError)
        throw runtimeError
      }
    }
    if (model.backend === 'strata') {
      this.publish({ ...this.current,phase:'starting',strataActive:false })
      try {
        const port = await this.dependencies.allocatePort()
        const started = await startInstalledStrata(model,port,this.persistent.mode === 'always-on')
        this.runningProfileHash = model.profileHash
        this.server = started
        const { error:_staleError, ...healthy } = this.current
        this.publish({ ...healthy,phase:'running',port:Number(new URL(started.baseUrl).port),baseUrl:started.baseUrl,strataActive:true,...(started.pid === undefined ? {} : { pid:started.pid }) })
        return this.snapshot()
      } catch (error) {
        const e = fault(error,'strata-start-failed','Strata no pudo iniciar el modelo exacto; revisa su compatibilidad y diagnóstico.')
        this.publishError(e)
        throw e
      }
    }
    if (model.backend === 'rustingstrata') {
      this.publishPhase('starting')
      try {
        if (this.server) {
          await this.server.stop().catch(() => undefined)
          this.server = undefined
        }
        const port = await this.dependencies.allocatePort()
        const started = await startInstalledRustingStrata(model, this.dependencies.paths, port,
          this.dependencies.freeMemoryBytes(), await this.dependencies.rustingStrataGpuFreeBytes?.(),
          async () => ({ ram: this.dependencies.freeMemoryBytes(), vram: await this.dependencies.rustingStrataGpuFreeBytes?.() }))
        this.server = this.rustingServer = started
        const { rustingGatewayFirstAnswerMs: _previousTiming, rustingStrataTelemetry: _previousRates, ...fresh } = this.current
        this.publish({ ...fresh, phase: 'running', port, baseUrl: started.baseUrl,
          ...(started.pid === undefined ? {} : { pid: started.pid }) })
        return this.snapshot()
      } catch (error) {
        const e = fault(error, 'rustingstrata-start-failed', 'RustingStrata no pudo iniciar el perfil experimental en la GPU.')
        this.publishError(e)
        throw e
      }
    }
    const prism = prismFiles(model.id)
    const executablePath = prism?.executable ?? this.runtimePaths().executablePath
    const modelPath = prism?.model ?? this.modelPath(model.id)
    if (!await this.dependencies.pathExists(executablePath) || !await this.dependencies.pathExists(modelPath)) {
      throw new LocalModelRuntimeFault('installation-incomplete', 'La instalación de Phoenix Local está incompleta. Vuelve a instalarla desde Settings.')
    }
    // Keep the prepared context pinned. A smaller allocated window can need less
    // than the catalog estimate for the full model; use the existing conservative
    // managed planner's weight and KV assumptions, not virtual memory as RAM.
    const legacyRequired = model.estimatedRamBytes + MEMORY_HEADROOM_BYTES
    // Verified PQ2_0 geometry: 16 full layers x 4 KV heads x 256 x K/V at Q8_0
    // needs 34 KiB/token. Reserve 64 KiB plus recurrent and compute buffers.
    const plannedRequired = prism
      ? managedRequiredMemory(model.sizeBytes, 0) + 1024 ** 3 + model.contextWindow * 65536
      : managedRequiredMemory(model.sizeBytes, model.contextWindow, model.id)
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
    const base = `http://127.0.0.1:${String(port)}`
    const logicalCpus = this.dependencies.availableCpuThreads?.() ?? availableParallelism()
    const defaultCpu = localCpuThreadProfile(logicalCpus)
    const learnedThreads = await this.dependencies.resolveLearnedThreads?.(model.id, modelPath, logicalCpus).catch(() => undefined)
    const cpu = learnedThreads !== undefined && Number.isSafeInteger(learnedThreads) && learnedThreads >= 1
      && learnedThreads <= Math.min(16, Math.max(1, logicalCpus - 1))
      ? { generation: learnedThreads, prefill: learnedThreads } : defaultCpu
    const args = [
      '--model', modelPath,
      ...(prism ? ['--mmproj', prism.vision, '--flash-attn', 'on', '--reasoning', this.persistent.thinking ? 'on' : 'off'] : []),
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
    let accelerated: string | undefined = prism?.executable
    if (!prism && Date.now() >= this.accelerationRetryAt && this.dependencies.prepareAcceleratedRuntime !== undefined) {
      try { accelerated = await this.dependencies.prepareAcceleratedRuntime() } catch { accelerated = undefined }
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
    const roomForSpeculation = !prism && this.dependencies.freeMemoryBytes() >= required + MEMORY_HEADROOM_BYTES
    if (roomForSpeculation) {
      try { draft = await this.dependencies.prepareDflashDraft?.(model.id) } catch { draft = undefined }
    }
    const speculativeFlags = draft !== undefined ? ['--spec-type', 'draft-dflash', '--spec-draft-model', draft]
      : roomForSpeculation && this.dependencies.speculativeNgram === true ? ['--spec-type', 'ngram-simple'] : []
    const ordinaryCandidates = speculativeFlags.length > 0
      ? candidates.flatMap(candidate => [
        { ...candidate, flags: [...candidate.flags, ...speculativeFlags] }, candidate,
      ]) : candidates
    const learned = prism ? undefined : await this.dependencies.resolveLearnedAdapter?.(model.id, modelPath).catch(() => undefined)
    // LoRA and speculative decoding are not assumed interoperable. Try the
    // evaluated candidate without speculation, then the unmodified base.
    const launchCandidates = learned === undefined ? ordinaryCandidates : [
      ...candidates.map(candidate => ({ ...candidate, flags: [...candidate.flags, '--lora', learned] })),
      ...ordinaryCandidates,
    ]
    // Existing accelerated/speculative/learned candidates retain their priority.
    // A staged CPU candidate is opt-in and only precedes the ordinary pinned CPU fallback.
    const staged = prism || this.dependencies.probeStagedRuntime === undefined ? undefined
      : await this.dependencies.prepareStagedCpuRuntime?.().catch(() => undefined)
    const stagedKey = staged === undefined ? undefined : JSON.stringify([staged, model.id, model.contextWindow])
    if (staged !== undefined && stagedKey !== undefined && !this.rejectedStagedRuntimes.has(stagedKey)) {
      const fallback = launchCandidates.indexOf(cpuCandidate)
      if (fallback >= 0) launchCandidates.splice(fallback, 0, { ...cpuCandidate, executable: staged })
    }
    const rejectStaged = (): void => {
      if (stagedKey === undefined) return
      if (this.rejectedStagedRuntimes.size >= 64) this.rejectedStagedRuntimes.clear()
      this.rejectedStagedRuntimes.add(stagedKey)
    }
    let triedLearned = false
    let lastError: unknown
    for (const candidate of launchCandidates) {
      if (!await admit(candidate) || (candidate.flags.includes('--spec-type') && this.dependencies.freeMemoryBytes() < required + MEMORY_HEADROOM_BYTES)) {
        lastError ??= memoryFault(this.dependencies.freeMemoryBytes())
        continue
      }
      let handle: LocalServerHandle | undefined
      const usingLearned = learned !== undefined && candidate.flags.includes('--lora')
      if (usingLearned) triedLearned = true
      try {
        this.publishPhase('starting')
        handle = this.dependencies.spawnServer(candidate.executable, [...args, ...candidate.flags], (processError) => {
          if (handle === undefined || this.server !== handle) return
          if (candidate.executable === staged && this.current.phase !== 'stopping') rejectStaged()
          this.server = undefined
          if (this.current.phase === 'stopping') return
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
        if (candidate.executable === staged
          && await this.dependencies.probeStagedRuntime?.(base, modelPath, model.contextWindow) !== true) {
          throw new LocalModelRuntimeFault('candidate-validation-failed', 'El runtime candidato no superó la prueba funcional.')
        }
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
        }
        return this.snapshot()
      } catch (error) {
        lastError = error
        if (candidate.executable === staged) rejectStaged()
        if (this.server === handle) this.server = undefined
        if (handle !== undefined) await handle.stop().catch(() => undefined)
        if (candidate.executable === accelerated && !candidate.flags.includes('--spec-type')) {
          this.accelerationRetryAt = Date.now() + 600000
        }
      }
    }
    const runtimeError = fault(lastError, 'start-failed', 'Phoenix Local no pudo iniciar llama-server.')
    this.publishError(runtimeError)
    throw runtimeError
  }

  private mediaTurnBusy(): boolean {
    return this.imageGpuTurn || this.disposed || this.inferenceCount > 0 || this.selectionInProgress
      || this.startJob !== undefined || this.ensureRunningPromise !== undefined
      || this.contextCalibrationController !== undefined || this.removalInProgress
      || this.installJob !== undefined || this.strataInstallPromise !== undefined
      || this.persistentWrites > 0 || this.current.phase !== 'running' || this.server === undefined
  }

  private exactMemoryOwner(id: string, hash: string): boolean {
    const model = getLocalModel(id)
    return !this.disposed && this.persistent.mode !== 'off' && this.persistent.selectedModelId === id
      && model?.backend === 'strata' && model.profileHash === hash
  }

  /**
   * Reserve the existing exclusive media turn for a heavy CPU render, not live TTS.
   * The lease covers release, measured physical admission, child completion and restoration.
   */
  async withOwnedMemoryTurn<T>(
    render: () => Promise<T>,
    signal: AbortSignal,
    options: OwnedMemoryTurnOptions,
  ): Promise<T> {
    const waitMs = options.waitMs ?? 30_000
    const required = options.minimumAvailableBytes
    if (!Number.isSafeInteger(required) || required <= 0 || !Number.isSafeInteger(waitMs)
      || waitMs < 0 || waitMs > 120_000) throw new Error('Presupuesto de memoria o espera inválido.')
    signal.throwIfAborted()
    const selected = getLocalModel(this.persistent.selectedModelId)
    if (selected?.backend !== 'strata' || !selected.profileHash || this.disposed || this.persistent.mode === 'off') {
      throw new Error('El relevo de memoria requiere un perfil Strata administrado y verificable.')
    }
    const expected = { id: selected.id, hash: selected.profileHash }
    const deadline = performance.now() + waitMs
    while (true) {
      signal.throwIfAborted()
      if (!this.exactMemoryOwner(expected.id, expected.hash)) {
        throw new Error('El perfil Strata cambió mientras se esperaba el relevo de memoria.')
      }
      if (!this.mediaTurnBusy()) break
      const left = deadline - performance.now()
      if (left <= 0) throw new LocalModelRuntimeFault('local-model-busy', 'Strata está ocupado: venció la espera de memoria multimedia.')
      // No busy spin, no repeated shutdown requests.
      await sleep(Math.min(100, left), undefined, { signal })
    }
    if (this.runningProfileHash !== expected.hash) throw new Error('No se confirmó el perfil Strata residente.')
    return await this.withImageGpuTurn(async () => {
      const available = this.dependencies.freeMemoryBytes()
      if (!Number.isSafeInteger(available) || available < required) {
        throw new LocalModelRuntimeFault('insufficient-memory', 'Memoria física insuficiente después de liberar Strata.')
      }
      signal.throwIfAborted()
      const value = await render()
      signal.throwIfAborted()
      return value
    }, signal, undefined, expected)
  }

  /** Reserve the selected Strata runtime for a local image turn without changing its profile. */
  async withImageGpuTurn<T>(
    render: () => Promise<T>,
    signal: AbortSignal,
    options?: { publishBeforeRestore: boolean },
    expectedProfile?: { id: string; hash: string },
  ): Promise<T> {
    const selected = this.persistent.selectedModelId
    if (getLocalModel(selected)?.backend !== 'strata') throw new Error('FLUX GPU por turnos requiere Strata administrado.')
    if (this.mediaTurnBusy()) {
      throw new Error('Strata está ocupado o todavía no está listo para ceder la GPU.')
    }
    this.imageGpuTurn = true
    // An idle-looking phase during media rendering must not permit a control update.
    const releaseLifecycle = holdStrataLifecycle()
    const baseHooks = {
      stop: () => this.stopInternal(),
      resume: async () => {
        if (this.disposed || this.persistent.mode === 'off' || this.persistent.selectedModelId !== selected) return
        // startInternal is owned by this reservation; public starts remain fenced.
        await this.startInternal(expectedProfile)
      },
    }
    try {
      signal.throwIfAborted()
      await waitForStrataMaintenance(180_000)
      signal.throwIfAborted()
      const model=this.selectedModelMetadata()
      const cacheRoot=expectedProfile&&model?.backend==='strata'&&model.id===expectedProfile.id&&model.profileHash===expectedProfile.hash
        ?await configuredStrataRelayRoot(model):undefined
      const hooks=cacheRoot&&expectedProfile?wrapRelayCheckpointHooks({
        ...baseHooks,
        current:()=>this.current.phase==='running'&&this.current.baseUrl&&this.runningProfileHash===expectedProfile.hash
          &&this.exactMemoryOwner(expectedProfile.id,expectedProfile.hash)
          ?{ baseUrl:this.current.baseUrl,owner:expectedProfile }:undefined,
        save:async(current,jobSignal)=>{
          const saved=await saveRelayCheckpoint(cacheRoot,current.baseUrl,current.owner,jobSignal)
          if(saved)console.info('[PHOENIX Strata relay] saved '+saved.tokens+' tokens in '+Math.round(saved.saveMs)+' ms')
          return saved
        },
        restore:async(saved,current,jobSignal)=>{
          const ms=await restoreRelayCheckpoint(saved,current.baseUrl,current.owner,jobSignal)
          console.info('[PHOENIX Strata relay] restored '+saved.tokens+' tokens in '+Math.round(ms)+' ms')
        },
        discard:discardRelayCheckpoint,
        notice:phase=>console.warn('[PHOENIX Strata relay] '+phase+'; native cold-prefix recovery remains available'),
      },signal):baseHooks
      if (options?.publishBeforeRestore !== true) return await runGpuTurn(hooks, render, signal)
      const finished = await runGpuTurnEarly(hooks, render, signal)
      const pending = finished.restored.finally(() => {
        this.imageGpuRestore = undefined
        this.imageGpuTurn = false
        releaseLifecycle()
      })
      this.imageGpuRestore = pending
      // The image is already verified. An inference request joins this promise
      // and receives any restoration error through the ordinary runtime path.
      void pending.catch(() => {})
      return finished.value
    } finally {
      if (this.imageGpuRestore === undefined) {
        this.imageGpuTurn = false
        releaseLifecycle()
      }
    }
  }

  /** Wait only for a finished render's GPU handoff, never for a new render. */
  async waitForMediaRestore(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    const restored = this.imageGpuRestore
    if (restored === undefined) return
    const cancelled = Promise.withResolvers<never>()
    const onAbort = (): void => { cancelled.reject(signal.reason) }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      await Promise.race([restored, cancelled.promise])
      signal.throwIfAborted()
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  async ensureRunning(): Promise<string> {
    if (this.imageGpuRestore !== undefined) await this.imageGpuRestore
    if (this.imageGpuTurn) throw new LocalModelRuntimeFault('local-model-busy', 'El generador multimedia está usando la GPU; el chat retomará cuando termine.')
    if (this.selectedRemoval || (this.installJob !== undefined && !this.backgroundOllamaInstall
      && this.current.phase !== 'ready' && this.current.phase !== 'running')) {
      throw new LocalModelRuntimeFault('local-model-busy', 'Se está cambiando el modelo local seleccionado.')
    }
    if (this.persistent.mode === 'off') {
      throw new LocalModelRuntimeFault('local-model-disabled', 'Phoenix Local está apagado en Settings.')
    }
    if (this.current.phase === 'running' && this.current.baseUrl !== undefined
      && (this.server !== undefined || getLocalModel(this.persistent.selectedModelId)?.backend === 'ollama')) {
      const selected = getLocalModel(this.persistent.selectedModelId)
      if (selected?.backend === 'rustingstrata') {
        if (!this.rustingServer?.releaseIfExited()) return this.current.baseUrl
        this.server = this.rustingServer = undefined
        const { pid: _pid, port: _port, baseUrl: _url, ...rest } = this.current
        this.publish({ ...rest, phase: 'ready' })
      } else {
        if (selected?.backend !== 'strata' || (this.runningProfileHash === selected.profileHash && await checkStrataHealth(this.current.baseUrl, selected))) return this.current.baseUrl
        this.publish({ ...this.current,strataActive:false })
      }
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

  /** Bind the process credential to this exact selected model and owned endpoint. */
  rustingStrataAuthorization(baseUrl: string, modelId: string): string | undefined {
    const owned = this.rustingServer
    if (owned === undefined || this.server !== owned || owned.baseUrl !== baseUrl
      || this.current.phase !== 'running' || this.persistent.selectedModelId !== modelId) return undefined
    return 'Bearer ' + owned.apiKey
  }

  /** Record PHOENIX proxy latency, not desktop paint or engine-only decode.
   * @param modelId - Model pinned for the completed inference lease.
   * @param baseUrl - Endpoint used for the response.
   * @param firstAnswerMs - Milliseconds from request admission entry to the first visible SSE answer.
   */
  recordRustingGatewayTiming(modelId: string, baseUrl: string, firstAnswerMs: number): void {
    if (this.rustingStrataAuthorization(baseUrl, modelId) === undefined
      || !Number.isSafeInteger(firstAnswerMs) || firstAnswerMs < 0) return
    this.publish({ ...this.current, rustingGatewayFirstAnswerMs: firstAnswerMs })
  }

  async stop(): Promise<LocalModelRuntimeSnapshot> {
    if (this.imageGpuTurn && this.imageGpuRestore === undefined) throw new LocalModelRuntimeFault('local-model-busy', 'Hay un relevo multimedia en curso.')
    return this.stopInternal()
  }

  private async stopInternal(): Promise<LocalModelRuntimeSnapshot> {
    if (this.imageGpuRestore !== undefined) await this.imageGpuRestore.catch(() => {})
    this.contextCalibrationController?.abort()
    if (this.rustingServer && this.inferenceCount > 0) throw new LocalModelRuntimeFault('local-model-busy', 'RustingStrata está respondiendo; no se detuvo el motor.')
    if (getLocalModel(this.persistent.selectedModelId)?.backend === 'strata' && this.inferenceCount > 0) throw new LocalModelRuntimeFault('local-model-busy','Strata está respondiendo; no se detuvo el motor.')
    const handle = this.server
    if (handle === undefined) {
      // Ollama is an external user-owned service: disconnect without killing it.
      const phase = this.persistent.installedModelIds.includes(this.persistent.selectedModelId) ? 'ready' : 'not-installed'
      const { pid: _pid, port: _port, baseUrl: _baseUrl, error: _error, progress: _progress, ...rest } = this.current
      const { strataActive: _active, rustingStrataTelemetry: _telemetry, rustingGatewayFirstAnswerMs: _timing, ...stopped } = rest
      this.publish({ ...stopped, phase })
      return this.snapshot()
    }
    const strata = this.rustingServer !== undefined || getLocalModel(this.persistent.selectedModelId)?.backend === 'strata'
    this.publishPhase('stopping')
    if (!strata) this.server = undefined
    try {
      await handle.stop()
      this.server = this.rustingServer = undefined
      // Replan at the next cold start, never resize a live prepared call.
      this.contextPlan = undefined
    } catch (error) {
      if (strata) { this.publish({ ...this.current,phase:'running' }); throw error }
      throw error
    } finally {
      if (!strata || this.server === undefined) {
        const phase = this.persistent.installedModelIds.includes(this.persistent.selectedModelId) ? 'ready' : 'not-installed'
        const { pid: _pid, port: _port, baseUrl: _baseUrl, error: _error, progress: _progress, ...rest } = this.current
        const { strataActive: _active, rustingStrataTelemetry: _telemetry, rustingGatewayFirstAnswerMs: _timing, ...stopped } = rest
        this.publish({ ...stopped, phase })
      }
    }
    return this.snapshot()
  }

  /** Release a background benchmark before the proxy takes an inference lease.
   * @param signal - Caller cancellation.
   */
  async interruptAutomaticCalibration(signal: AbortSignal): Promise<void> {
    // The selector publishes the new identity before its runner has settled.
    // Wait outside the lease. The proxy rechecks identity after this barrier.
    while (this.selectionDone) {
      signal.throwIfAborted()
      const cancelled = Promise.withResolvers<never>()
      const abort = (): void => { cancelled.reject(signal.reason) }
      signal.addEventListener('abort', abort, { once:true })
      try { await Promise.race([this.selectionDone, cancelled.promise]) }
      finally { signal.removeEventListener('abort', abort) }
    }
    await this.cancelIdleCalibration(signal)
  }

  private async cancelIdleCalibration(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    // Interactive admission has started even if the inference lease is not
    // acquired yet. Fence background calibration through startup and recovery.
    if (getLocalModel(this.persistent.selectedModelId)?.backend === 'ollama') {
      this.lastInteractiveOllamaUseAt = Date.now()
    }
    const finished = this.automaticCalibrationDone
    if (finished === undefined) return
    this.contextCalibrationController?.abort()
    // Cancel the waiting request immediately, but never release the benchmark's
    // actual inference exclusion before its cleanup settles.
    const cancelled = Promise.withResolvers<never>()
    const onAbort = (): void => { cancelled.reject(signal.reason) }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      if (signal.aborted) onAbort()
      await Promise.race([finished, cancelled.promise])
      signal.throwIfAborted()
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  acquireInference(modelId: string): () => void {
    if (this.imageGpuTurn) throw new LocalModelRuntimeFault('local-model-busy', 'El generador multimedia está usando la GPU.')
    if (this.selectionInProgress || this.contextCalibrationController !== undefined
      || (this.installJob !== undefined && !this.backgroundOllamaInstall)
      || this.selectedRemoval || modelId !== this.persistent.selectedModelId) {
      throw new LocalModelRuntimeFault('local-model-busy', 'El modelo local está cambiando. Reintenta la solicitud.')
    }
    this.inferenceCount++
    const ollama = getLocalModel(modelId)?.backend === 'ollama'
    if (ollama) this.lastInteractiveOllamaUseAt = Date.now()
    let released = false
    return () => {
      if (released) return
      released = true
      this.inferenceCount--
      if (ollama) this.lastInteractiveOllamaUseAt = Date.now()
    }
  }

  private assertNoRemoval(ownsSelection = false): void {
    if (this.imageGpuTurn) throw new LocalModelRuntimeFault('local-model-busy', 'El generador multimedia está usando la GPU.')
    if (this.selectionInProgress && !ownsSelection) {
      throw new LocalModelRuntimeFault('local-model-busy', 'Se está seleccionando otro modelo local.')
    }
    if (this.contextCalibrationController !== undefined) {
      throw new LocalModelRuntimeFault('local-model-busy', 'Hay una calibración del modelo en curso.')
    }
    if (this.removalInProgress || this.backgroundOllamaInstall) {
      throw new LocalModelRuntimeFault('local-model-busy', 'Hay una instalación o eliminación de modelo en curso.')
    }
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
      const unlinksRusting = model.backend === 'rustingstrata'
      const fallback = unlinksRusting && removesSelected ? nextId ?? DEFAULT_LOCAL_MODEL_ID : nextId
      await this.savePersistent({ ...this.persistent, installedModelIds,
        ...(unlinksRusting ? {
          rustingStrataExcludedIds: [...new Set([...(this.persistent.rustingStrataExcludedIds ?? []), modelId])],
        } : {}),
        ...(fallback === undefined ? {} : { selectedModelId: fallback, thinking: null }) })
      if (unlinksRusting) {
        const rustingStrataInstalledModelIds = synchronizeRustingStrataCatalog(getLocalModelCatalog()
          .filter(entry => entry.backend === 'rustingstrata' && !this.persistent.rustingStrataExcludedIds?.includes(entry.id)))
        this.current = { ...this.current, rustingStrataInstalledModelIds }
      }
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
    await this.savePersistent({ ...this.persistent, mode })
    if (mode === 'off') return this.stop()
    if (mode === 'always-on' && this.persistent.installedModelIds.includes(this.persistent.selectedModelId)) return this.start()
    return this.snapshot()
  }

  async setDefaultModel(modelId: string, installedOnly = false): Promise<LocalModelRuntimeSnapshot> {
    if (this.selectionInProgress) throw new LocalModelRuntimeFault('local-model-busy', 'Se está seleccionando otro modelo local.')
    if (this.removalInProgress || this.installJob !== undefined || this.strataInstallPromise !== undefined) {
      throw new LocalModelRuntimeFault('local-model-busy', 'Hay una instalación o eliminación de modelo en curso.')
    }
    // An automatic benchmark is subordinate to interactive model selection.
    // Hold the selection fence until benchmark cleanup and the switch settle;
    // never clear the real calibration exclusion while its runner is active.
    const settled = Promise.withResolvers<void>()
    this.selectionDone = settled.promise
    this.selectionInProgress = true
    try {
      if (this.automaticCalibrationDone !== undefined) {
        await this.cancelIdleCalibration(new AbortController().signal)
      }
      return await this.selectDefaultModel(modelId, installedOnly)
    } finally {
      this.selectionInProgress = false
      this.selectionDone = undefined
      settled.resolve()
    }
  }

  private async selectDefaultModel(modelId: string, installedOnly: boolean): Promise<LocalModelRuntimeSnapshot> {
    this.assertNoRemoval(true)
    if (this.strataInstallPromise || this.installJob) throw new LocalModelRuntimeFault('local-model-busy','Hay una instalación de modelo en curso.')
    if (getLocalModel(modelId) === undefined) await this.refreshCatalog()
    const model = getLocalModel(modelId)
    if (model === undefined) throw new LocalModelRuntimeFault('unknown-model', `Modelo local desconocido: ${modelId}`)
    let installedModelIds = this.persistent.installedModelIds
    if (model.backend === 'rustingstrata') {
      await this.refreshCatalog()
      if (!this.current.rustingStrataInstalledModelIds?.includes(modelId)) {
        throw new LocalModelRuntimeFault('model-not-installed', 'RustingStrata no confirmó los archivos compartidos de este perfil.')
      }
      installedModelIds = [...new Set([...installedModelIds, modelId])]
    }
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
    if (this.inferenceCount > 0) throw new LocalModelRuntimeFault('local-model-busy','El modelo local está respondiendo.')
    const previousSelection = this.persistent
    if (this.current.phase === 'running' || this.server !== undefined) await this.stop()
    await this.savePersistent({ ...this.persistent, selectedModelId: modelId, installedModelIds, thinking: null })
    const phase = this.persistent.installedModelIds.includes(modelId) ? 'ready' : 'not-installed'
    // Remove stale metadata from the old engine.
    const { thinkingCapabilities: _oldCapabilities, strataActive: _oldStrata, error: _oldError,
      rustingStrataTelemetry: _oldTelemetry, rustingGatewayFirstAnswerMs: _oldTiming, ...withoutCapabilities } = this.current
    this.publish({ ...withoutCapabilities, phase })
    await this.refreshThinking()
    const interactiveEngine = model.backend === 'strata' || model.backend === 'rustingstrata'
    if (phase === 'ready' && (this.persistent.mode === 'always-on' || interactiveEngine && installedOnly)) {
      try {
        await this.ensureRunning()
      } catch (error) {
        if (model.backend === 'rustingstrata' && previousSelection.selectedModelId !== modelId && this.server === undefined) {
          // Restore the previous choice, not the failed request. No turn is replayed or rerouted.
          await this.savePersistent(previousSelection)
          const { error: _candidateError, ...restored } = this.current
          this.publish({ ...restored,
            phase: previousSelection.installedModelIds.includes(previousSelection.selectedModelId) ? 'ready' : 'not-installed' })
        }
        throw error
      }
    }
    return this.snapshot()
  }

  async dispose(): Promise<void> {
    this.disposed = true
    if (this.calibrationScanTimer !== undefined) clearInterval(this.calibrationScanTimer)
    this.contextCalibrationController?.abort()
    await this.stopInternal()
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
  let persistent: LocalModelPersistentState
  try {
    persistent = await dependencies.stateStore.load()
  } catch (error) {
    throw error
  }
  const manager = new RuntimeManager(dependencies, persistent)
  await manager.refreshCatalog()
  if (persistent.mode === 'always-on' && manager.snapshot().phase === 'ready') {
    setImmediate(() => {
      void manager.ensureRunning().catch(() => {})
    })
  }
  return manager
}
