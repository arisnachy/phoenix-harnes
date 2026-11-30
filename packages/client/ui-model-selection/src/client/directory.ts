/**
 * Per-session model directory: the ONE state both selection entries share.
 * The /model popup and the composer-seat selector load through the same
 * controller and submit through the same selectModel call, so the host stays
 * the single fact source and the store is one shared echo — a switch made in
 * either entry is what the other shows next.
 */
import type {
  IApiClient, ModelCatalogFailure, ModelProviderGroup, ModelSelection, SessionId, SessionModels,
} from '@phoenix-ai/dsh-api-remotes/client'
import type { SnapshotStore } from '@phoenix-ai/dsh-client-runtime/client'
import { createSnapshotStore } from '@phoenix-ai/dsh-client-runtime/client'
import {
  assertPhoenixLocalSelectable,
  projectPhoenixLocalAvailability,
  PHOENIX_LOCAL_PROVIDER,
  localThinkingValue,
  type PhoenixLocalInstallState,
} from './phoenix-local-visibility.ts'

/** Directory snapshot both entries render from. */
export interface ModelDirectoryState {
  /** Model selection the host reports for the next assembled step; null before the first load. */
  current: ModelSelection | null
  /**
   * Whether an adapter serves the current selection's provider, as the host reports
   * it — null before the first load, which is NOT the same as blocked. Read
   * this rather than "current matches no group": catalog membership is
   * advisory, so a route serving a model it stopped advertising is missing
   * from the groups yet perfectly usable.
   */
  routable: boolean | null
  /** Successfully loaded provider groups (last good load). */
  groups: readonly ModelProviderGroup[]
  /** Provider-local failures from the last load; usable groups stay usable. */
  failures: readonly ModelCatalogFailure[]
  /** Lifecycle of the in-flight operation. */
  status: 'idle' | 'loading' | 'ready' | 'selecting' | 'error'
  /** Whole-request or selection failure text; null when none. */
  error: string | null
}

/** One session's shared directory controller; disposed with the session scope. */
export class ModelDirectory {
  /** The shared snapshot both entries render from (uSES-safe store). */
  readonly store: SnapshotStore<ModelDirectoryState> = createSnapshotStore<ModelDirectoryState>({
    current: null, routable: null, groups: [], failures: [], status: 'idle', error: null,
  })

  /** Latest operation wins; an older response never overwrites a newer one. */
  private generation = 0
  private disposed = false
  private pendingSelection: Promise<void> | undefined

  /**
   * @param sessions - the session wire face (captured from the plugin's root connection).
   * @param sessionId - the owning session.
   * @param available - whether this session may use Agent-bound model RPCs.
   * @param readLocalModelState - optional Host-owned install-state reader used to gate Phoenix Local.
   */
  constructor(
    private readonly sessions: Pick<IApiClient['sessions'], 'models' | 'selectModel'>,
    private readonly sessionId: SessionId,
    private readonly available: () => boolean,
    private readonly readLocalModelState?: () => Promise<PhoenixLocalInstallState | undefined>,
    private readonly selectLocalModel?: (modelId: string) => Promise<PhoenixLocalInstallState>,
    private readonly setLocalThinking?: (thinking: boolean | string | null) => Promise<PhoenixLocalInstallState>,
  ) {}

  /**
   * Refresh the advisory directory (both entries call this on open).
   * Failure preserves the last good groups and current selection.
   * @returns the fresh directory value.
   */
  async load(): Promise<SessionModels> {
    this.assertAvailable()
    // A settings/adapter refresh can arrive while selectModel persists the new route.
    // Read the directory only after that write settles, not from the old selection.
    while (this.pendingSelection !== undefined) {
      const pending = this.pendingSelection
      await pending.catch(() => undefined)
      if (this.pendingSelection === pending) this.pendingSelection = undefined
    }
    this.assertAvailable()
    if (this.disposed) throw new Error('model directory disposed')
    const generation = ++this.generation
    this.store.update((s) => { s.status = 'loading'; s.error = null })
    const { result } = await this.sessions.models({ sessionId: this.sessionId })
    if (!result.ok) {
      if (!this.disposed && generation === this.generation) {
        this.store.update((s) => { s.status = 'error'; s.error = `${result.error.code}: ${result.error.message}` })
      }
      throw new Error(`session.models failed: ${result.error.code}: ${result.error.message}`)
    }

    const localState = await this.safeLocalModelState()
    const projected = {
      ...result.value,
      ...projectPhoenixLocalAvailability(result.value, localState),
    }
    if (this.disposed || generation !== this.generation) return projected

    const { current, routable, groups, failures } = projected
    this.store.update((s) => {
      s.current = current
      s.routable = routable
      s.groups = groups
      s.failures = failures
      s.status = 'ready'
      s.error = null
    })
    return projected
  }

  /**
   * Select the complete provider/model/reasoning selection (both entries submit through here). Success
   * updates the shared current; failure surfaces on the store and throws so
   * each entry's own retry surface engages.
   * @param selection - provider, provider-owned model id, and optional adapter-owned effort.
 */
  async select(selection: ModelSelection): Promise<void> {
    const operation = this.performSelection(selection)
    this.pendingSelection = operation
    try { await operation }
    finally { if (this.pendingSelection === operation) this.pendingSelection = undefined }
  }

  private async performSelection(selection: ModelSelection): Promise<void> {
    this.assertAvailable()
    const generation = ++this.generation
    this.store.update((s) => { s.status = 'selecting'; s.error = null })

    let localState = selection.provider === PHOENIX_LOCAL_PROVIDER ? await this.safeLocalModelState() : undefined
    if (this.disposed || generation !== this.generation) return
    try {
      assertPhoenixLocalSelectable(selection, localState)
      const previous = this.store.getSnapshot().current
      if (selection.provider === PHOENIX_LOCAL_PROVIDER && localState !== undefined
        && selection.model === localState.selectedModelId
        && previous?.provider === selection.provider && previous.model === selection.model
        && previous.reasoningEffort !== selection.reasoningEffort) {
        if (this.setLocalThinking === undefined || !localState.thinkingCapabilities?.values.length) {
          throw new Error('Local reasoning is unavailable on this Host.')
        }
        const requested = localThinkingValue(localState, selection.reasoningEffort)
        localState = await this.setLocalThinking(requested)
        if (localState.selectedModelId !== selection.model || (localState.thinking ?? null) !== requested) {
          throw new Error('Host did not confirm the requested local reasoning mode.')
        }
        if (this.disposed || generation !== this.generation) return
        const snapshot = this.store.getSnapshot()
        const projected = projectPhoenixLocalAvailability({
          current: { provider: PHOENIX_LOCAL_PROVIDER, model: PHOENIX_LOCAL_PROVIDER },
          routable: snapshot.routable === true, groups: [...snapshot.groups], failures: [...snapshot.failures],
        }, localState)
        this.store.update(s => {
          s.current = projected.current
          s.groups = projected.groups
          s.routable = projected.routable
          s.status = 'ready'
          s.error = null
        })
        return
      }
      if (selection.provider === PHOENIX_LOCAL_PROVIDER && selection.model !== PHOENIX_LOCAL_PROVIDER) {
        if (this.selectLocalModel === undefined) throw new Error('Local model switching is unavailable on this Host.')
        localState = await this.selectLocalModel(selection.model)
        if (localState.selectedModelId !== selection.model || !localState.installedModelIds.includes(selection.model)) {
          throw new Error('Host did not activate the requested local model.')
        }
        if (this.disposed || generation !== this.generation) return
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.store.update((s) => { s.status = 'error'; s.error = message })
      throw error
    }

    const { result } = await this.sessions.selectModel({
      sessionId: this.sessionId,
      provider: selection.provider,
      model: selection.provider === PHOENIX_LOCAL_PROVIDER ? PHOENIX_LOCAL_PROVIDER : selection.model,
      ...selection.provider === PHOENIX_LOCAL_PROVIDER || selection.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: selection.reasoningEffort },
      ...selection.serviceTier === undefined ? {} : { serviceTier: selection.serviceTier },
    })
    if (this.disposed || generation !== this.generation) {
      if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
      return
    }
    if (!result.ok) {
      this.store.update((s) => { s.status = 'error'; s.error = `${result.error.code}: ${result.error.message}` })
      throw new Error(`session.selectModel failed: ${result.error.code}: ${result.error.message}`)
    }
    // The Host validated the route before accepting it, and Phoenix Local has
    // additionally passed the install-state gate immediately before submission.
    this.store.update((s) => {
      const projected = result.value.selected.provider === PHOENIX_LOCAL_PROVIDER
        ? projectPhoenixLocalAvailability({
          current: result.value.selected, routable: true, groups: [...s.groups], failures: [...s.failures],
        }, localState) : undefined
      s.current = projected?.current ?? result.value.selected
      if (projected !== undefined) s.groups = projected.groups
      s.routable = projected?.routable ?? true
      s.status = 'ready'
      s.error = null
    })
  }

  /**
   * Drop the previous Host generation's projection and repull it. Clearing
   * first prevents an unconsumed process-local selection from being displayed
   * while the restarted Host has restored the last logged model selection.
   */
  resetConnected(): void {
    if (this.disposed) return
    ++this.generation
    this.pendingSelection = undefined
    this.store.update((s) => {
      s.current = null
      s.routable = null
      s.groups = []
      s.failures = []
      s.status = 'idle'
      s.error = null
    })
    if (!this.available()) return
    void this.load().catch(() => { /* the next menu open remains the explicit retry surface */ })
  }

  /** Scope teardown: late settlements lose write access to the store. */
  dispose(): void {
    this.disposed = true
  }

  /** Read local state without letting an optional Host-Remote failure break cloud model selection. */
  async readStrataActive(modelId: string): Promise<boolean> {
    const state = await this.safeLocalModelState()
    return state?.selectedModelId === modelId && state.strataActive === true && state.strataInstalledModelIds?.includes(modelId) === true
  }

  private async safeLocalModelState(): Promise<PhoenixLocalInstallState | undefined> {
    if (this.readLocalModelState === undefined) return undefined
    try {
      return await this.readLocalModelState()
    } catch {
      // Phoenix Local is fail-closed; unrelated cloud providers remain usable.
      return undefined
    }
  }

  private assertAvailable(): void {
    if (!this.available()) {
      throw new Error('model selection is unavailable for addressed subagent sessions')
    }
  }
}
