import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { PhoenixLocalKey } from './phoenix-local-locales.ts'
import { LocalMediaSetup, type MediaSetupStatus } from './LocalMediaSetup.tsx'
import { LocalLibraryExplorer } from './LocalLibraryExplorer.tsx'
import type { LocalLibraryRequest, LocalLibrarySnapshot } from './LocalLibraryExplorer.tsx'
import styles from './PhoenixLocalPanel.module.css'
import type { HardwareInventorySnapshot } from './hardware-types.ts'
import { cognitiveTarget, defaultModelFilters, installedEvidence, matchesModelFilters, modelRank } from './model-intelligence.ts'
import { ModelIntelligenceFilters, ModelIntelligenceSummary } from './ModelIntelligence.tsx'

export type PhoenixLocalModelMode = 'off' | 'on-demand' | 'always-on'
export type PhoenixLocalModelPhase =
  | 'not-installed'
  | 'installing'
  | 'ready'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'error'

export interface PhoenixLocalModelCatalogEntry {
  readonly id: string
  readonly displayName: string
  readonly backend?: 'ollama' | 'llama-server' | 'strata' | 'rustingstrata'
  readonly sizeBytes: number
  readonly estimatedRamBytes: number
  readonly contextWindow: number
  readonly runtimeVersion?: string
  readonly nativeContextWindow?: number
  readonly residentBytes?: number
  readonly residentVramBytes?: number
  readonly residentContextWindow?: number
  readonly capabilities?: readonly string[]
  readonly weightGroup?: string
  readonly architecture?: string
  readonly lastRates?: { prefill?: number; decode?: number }
  readonly quantization?: string
  readonly parameterSize?: string
  readonly maxTokens: number
  readonly recommended: boolean
}

export interface PhoenixLocalModelSnapshot {
  /** Last recorded native Ollama pass for the selected tag; not a live benchmark. */
  readonly lastNativePass?: Readonly<Record<string, number>>
  readonly activeRequests?: number
  readonly lastRequiredContext?: number
  readonly contextPreferences?: Readonly<Record<string, 'auto' | 'max' | number>>
  readonly contextCalibration?: {
    readonly workingProbe?: {
      readonly status: 'passed' | 'failed' | 'deferred'
      readonly context: number
      readonly inputTokens: number
      readonly outputTokens: number
      readonly freeRam: number
      readonly checkedAt: string
    }
    readonly nativeContext: number
    readonly maxAllocated: number
    readonly safeContext: number
    readonly checkedAt: string
    readonly stopReason: 'native' | 'memory' | 'unverified' | 'budget' | 'other-resident'
    readonly samples: readonly { context: number; bytes: number; vramBytes: number; freeRam: number }[]
    readonly tools?: {
      readonly status: 'attempted' | 'completed' | 'unsupported'
      readonly maxTools: number
      readonly maxSchemaChars: number
      readonly checkedAt: string
      readonly levels: readonly {
        count: number
        passed: number
        total: number
        promptTokens: number
        schemaChars: number
        elapsedMs: number
      }[]
    }
  }
  readonly calibratingContext?: boolean
  readonly thinking?: boolean | string | null
  readonly thinkingCapabilities?: { readonly values: readonly (boolean | string)[]; readonly default: boolean | string | null }
  readonly mode: PhoenixLocalModelMode
  readonly selectedModelId: string
  readonly installedModelIds: readonly string[]
  readonly strataInstalledModelIds?: readonly string[]
  readonly rustingStrataInstalledModelIds?: readonly string[]
  readonly rustingGatewayFirstAnswerMs?: number
  readonly rustingStrataTelemetry?: {
    readonly backend: 'cuda'
    readonly contextWindow: number
    readonly vramUsedBytes?: number
    readonly vramTotalBytes?: number
    readonly ramCapBytes?: number
    readonly expertHits?: number
    readonly expertMisses?: number
    readonly lastRates?: { readonly prefill?: number; readonly decode?: number }
  }
  readonly ollamaInstalledModelIds?: readonly string[]
  readonly phase: PhoenixLocalModelPhase
  readonly installation?: { readonly modelId: string; readonly stage: 'preparing' | 'runtime-download' | 'runtime-extract' | 'model-download' | 'verifying' | 'strata-setup' | 'activating' | 'complete' | 'failed' }
  readonly progress?: { readonly receivedBytes: number; readonly totalBytes?: number }
  readonly error?: { readonly code: string; readonly message: string }
  readonly catalog: readonly PhoenixLocalModelCatalogEntry[]
}

/** Browser-safe façade over the Host-owned Phoenix Local remote. */
export interface PhoenixLocalModelClient {
  state(): Promise<PhoenixLocalModelSnapshot>
  mediaSetupState?(this: void): Promise<MediaSetupStatus>
  startMediaSetup?(this: void): Promise<MediaSetupStatus>
  hardwareState?(): Promise<HardwareInventorySnapshot>
  searchLibrary?(request: LocalLibraryRequest): Promise<LocalLibrarySnapshot>
  strataMaintenance?(action: 'bootstrap' | 'check' | 'update'): Promise<{ phase: 'idle' | 'running' | 'success' | 'error'; message?: string }>
  strataMaintenanceState?(): Promise<{ phase: 'idle' | 'running' | 'success' | 'error'; message?: string }>
  install(modelId: string): Promise<PhoenixLocalModelSnapshot>
  start(): Promise<PhoenixLocalModelSnapshot>
  stop(): Promise<PhoenixLocalModelSnapshot>
  uninstall(modelId: string): Promise<PhoenixLocalModelSnapshot>
  /** Explicit permanent removal from the Ollama daemon, not a Phoenix unlink. */
  removeFromOllama?(modelId: string): Promise<PhoenixLocalModelSnapshot>
  setMode(mode: PhoenixLocalModelMode): Promise<PhoenixLocalModelSnapshot>
  setDefaultModel(modelId: string): Promise<PhoenixLocalModelSnapshot>
  setThinking(value: boolean | string | null): Promise<PhoenixLocalModelSnapshot>
  setContextPreference?(modelId: string, preference: 'auto' | 'max' | number): Promise<PhoenixLocalModelSnapshot>
  recalibrateContext?(modelId: string): Promise<PhoenixLocalModelSnapshot>
}

export interface PhoenixLocalPanelProps {
  client: PhoenixLocalModelClient
  t: (key: PhoenixLocalKey) => string
}

const TRANSIENT_PHASES = new Set<PhoenixLocalModelPhase>(['installing', 'starting', 'stopping'])

type OllamaLibraryChoice = { readonly tag: string; readonly name: string }

/** Curated official Ollama tags; the complete, changing directory remains on ollama.com/library. */
const OLLAMA_LIBRARY_CHOICES: readonly OllamaLibraryChoice[] = [
  { tag: 'qwen3.5:2b-q4_K_M', name: 'Qwen 3.5 2B · ligero' },
  { tag: 'qwen3.5:4b', name: 'Qwen 3.5 4B' },
  { tag: 'qwen3.5:9b', name: 'Qwen 3.5 9B' },
  { tag: 'gemma4:e2b', name: 'Gemma 4 E2B' },
  { tag: 'gemma4:e4b', name: 'Gemma 4 E4B' },
  { tag: 'llama3.2:3b', name: 'Llama 3.2 3B' },
  { tag: 'deepseek-r1:7b', name: 'DeepSeek R1 7B' },
]

function formatBytes(value: number): string {
  if (value < 1024) return `${Math.max(0, Math.floor(value))} B`
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`
  const gib = value / (1024 ** 3)
  if (gib >= 1) return `${gib.toFixed(gib >= 10 ? 0 : 1)} GB`
  return `${Math.max(1, Math.round(value / (1024 ** 2)))} MB`
}

function statusCopy(phase: PhoenixLocalModelPhase, t: PhoenixLocalPanelProps['t']): string {
  switch (phase) {
    case 'not-installed': return t('noInstalled')
    case 'installing': return t('installing')
    case 'ready': return t('ready')
    case 'starting': return t('starting')
    case 'running': return t('running')
    case 'stopping': return t('stopping')
    case 'error': return t('error')
  }
}

function progressPercent(snapshot: PhoenixLocalModelSnapshot): number | undefined {
  const total = snapshot.progress?.totalBytes
  if (total === undefined || total <= 0) return undefined
  if (snapshot.progress === undefined) return undefined
  return Math.max(0, Math.min(100, Math.round((snapshot.progress.receivedBytes / total) * 100)))
}

/** Dedicated local-device card mounted inside Settings → Models. */
export function PhoenixLocalPanel({ client, t }: PhoenixLocalPanelProps): ReactNode {
  const [snapshot, setSnapshot] = useState<PhoenixLocalModelSnapshot | undefined>(undefined)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const operationInFlight = useRef(false)
  const refreshGeneration = useRef(0)
  const refreshInFlight = useRef(false)
  const [confirmUninstall, setConfirmUninstall] = useState(false)
  const [confirmOllamaDelete, setConfirmOllamaDelete] = useState(false)
  const [ollamaTag, setOllamaTag] = useState('')
  const [ollamaSearch, setOllamaSearch] = useState('')
  const [ollamaView, setOllamaView] = useState<'suggested' | 'installed'>('suggested')
  const [studioView, setStudioView] = useState<'installed' | 'explore' | 'runtime'>('installed')
  const [installedSearch, setInstalledSearch] = useState('')
  const [modelFilters, setModelFilters] = useState(defaultModelFilters)
  const [hardware, setHardware] = useState<HardwareInventorySnapshot>()
  useEffect(() => {
    if (client.hardwareState === undefined) return
    let active = true
    let pending = false
    const refreshHardware = (): void => {
      if (pending) return
      pending = true
      void client.hardwareState?.().then((value) => { if (active) setHardware(value) })
        .catch(() => { if (active) setHardware(undefined) }).finally(() => { pending = false })
    }
    refreshHardware()
    const timer = window.setInterval(refreshHardware, 30_000)
    return () => { active = false; window.clearInterval(timer) }
  }, [client])
  const [removal, setRemoval] = useState<{ id: string; name: string; kind: 'uninstall' | 'unlink' | 'unlink-rusting' | 'delete' }>()

  const refresh = useCallback(async (clearFailure = true): Promise<void> => {
    if (refreshInFlight.current) return
    refreshInFlight.current = true
    const generation = refreshGeneration.current
    try {
      const next = await client.state()
      if (generation === refreshGeneration.current) {
        setSnapshot(next)
        if (clearFailure) setFailure(undefined)
      }
    } catch (error) {
      if (generation === refreshGeneration.current && clearFailure) setFailure(error instanceof Error ? error.message : String(error))
    } finally { refreshInFlight.current = false }
  }, [client])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    const stage = snapshot?.installation?.stage
    const activeInstall = stage !== undefined && stage !== 'complete' && stage !== 'failed'
    const deferred = snapshot?.contextCalibration?.stopReason === 'other-resident'
    const calibrating = snapshot?.calibratingContext === true
    const linkedOllama = snapshot?.mode !== 'off' && snapshot?.catalog.some(model =>
      model.id === snapshot.selectedModelId && model.backend === 'ollama' && snapshot.installedModelIds.includes(model.id))
    if (!busy && !activeInstall && !deferred && !calibrating && !linkedOllama
      && (snapshot === undefined || !TRANSIENT_PHASES.has(snapshot.phase))) return
    const timer = window.setInterval(() => { void refresh(false) }, busy || activeInstall || calibrating ? 1000 : 5000)
    return () => { window.clearInterval(timer) }
  }, [refresh, busy, snapshot?.phase, snapshot?.installation?.stage, snapshot?.mode, snapshot?.selectedModelId,
    snapshot?.installedModelIds, snapshot?.catalog, snapshot?.calibratingContext, snapshot?.contextCalibration?.stopReason])

  const selected = useMemo(() => {
    if (snapshot === undefined) return undefined
    return snapshot.catalog.find(model => model.id === snapshot.selectedModelId)
      ?? snapshot.catalog.find(model => model.recommended)
      ?? snapshot.catalog[0]
  }, [snapshot])

  const installed = snapshot !== undefined && selected !== undefined
    && snapshot.installedModelIds.includes(selected.id)
  const percent = snapshot === undefined ? undefined : progressPercent(snapshot)
  const [dismissedInstall, setDismissedInstall] = useState<string | undefined>(undefined)
  const receipt = snapshot?.installation
  const receiptKey = receipt === undefined ? undefined : receipt.modelId + ':' + receipt.stage
  const installStageLabels = { preparing: 'installPreparing', 'runtime-download': 'installRuntimeDownload', 'runtime-extract': 'installRuntimeExtract', 'model-download': 'installModelDownload', verifying: 'installVerifying', 'strata-setup': 'installStrataSetup', activating: 'installActivating', complete: 'installComplete', failed: 'installFailed' } as const
  const managedModels = (snapshot?.catalog ?? []).filter(model =>
    model.backend === 'rustingstrata' ? snapshot?.rustingStrataInstalledModelIds?.includes(model.id) === true
      : model.backend === 'strata' && snapshot?.strataInstalledModelIds !== undefined
        ? snapshot.strataInstalledModelIds.includes(model.id) : snapshot?.installedModelIds.includes(model.id))
  const telemetry = snapshot?.phase === 'running' ? snapshot.rustingStrataTelemetry : undefined
  const targetContext = cognitiveTarget(snapshot?.lastRequiredContext)
  const visibleManaged = managedModels.filter(model => [model.displayName, model.id, model.backend, model.quantization, model.architecture].join(' ').toLocaleLowerCase().includes(installedSearch.trim().toLocaleLowerCase())
    && matchesModelFilters(installedEvidence(model), modelFilters, hardware))
  if (modelFilters.ranked) {
    visibleManaged.sort((a, b) => modelRank(installedEvidence(b), targetContext, hardware)
      - modelRank(installedEvidence(a), targetContext, hardware))
  }
  const groups = new Map<string, PhoenixLocalModelCatalogEntry[]>()
  for (const model of visibleManaged) {
    const key = (model.backend ?? '') + ':' + (model.weightGroup ?? model.id)
    const profiles = groups.get(key) ?? []
    profiles.push(model)
    groups.set(key, profiles)
  }
  const removalBlocked = busy || (snapshot !== undefined && TRANSIENT_PHASES.has(snapshot.phase))
  const inOllama = selected?.backend === 'ollama'
    && snapshot?.ollamaInstalledModelIds?.includes(selected.id) === true
  const outputBudget = selected === undefined ? 0
    : Math.min(selected.maxTokens, Math.max(1, Math.floor(selected.contextWindow / 4)))
  const inputBudget = selected === undefined ? 0
    : Math.max(0, selected.contextWindow - outputBudget
      - Math.min(4_096, Math.floor(selected.contextWindow / 4)) - Math.min(512, Math.floor(selected.contextWindow / 8)))
  const modes = snapshot?.thinkingCapabilities?.values ?? []
  const activeThinking = snapshot?.thinking ?? null
  const thinkingKey = activeThinking === null ? 'default'
    : typeof activeThinking === 'boolean' ? `boolean:${String(activeThinking)}` : `level:${activeThinking}`
  const supportedKeys = new Set(modes.map(value => typeof value === 'boolean'
    ? `boolean:${String(value)}` : `level:${value}`))
  const installedOllamaIds = new Set(snapshot?.ollamaInstalledModelIds ?? [])
  const libraryEntries = OLLAMA_LIBRARY_CHOICES.map((choice) => {
    const legacyQwenId = choice.tag === 'qwen3.5:2b-q4_K_M'
      && snapshot?.catalog.some(model => model.id === 'qwen3.5-2b-ollama-q4-k-m')
    const id = legacyQwenId ? 'qwen3.5-2b-ollama-q4-k-m' : `ollama:${choice.tag}`
    return { ...choice, id, installed: installedOllamaIds.has(id) }
  })
  const otherInstalled = (snapshot?.catalog ?? [])
    .filter(model => model.backend === 'ollama' && model.id.startsWith('ollama:')
      && installedOllamaIds.has(model.id)
      && !libraryEntries.some(choice => choice.id === model.id))
    .map(model => ({ name: model.displayName, tag: model.id.slice('ollama:'.length),
      id: model.id, installed: true }))
  const searchTerm = ollamaSearch.trim().toLocaleLowerCase()
  const visibleOllamaEntries = [...libraryEntries, ...otherInstalled]
    .filter(model => ollamaView === 'suggested' || model.installed)
    .filter(model => searchTerm.length === 0
      || model.name.toLocaleLowerCase().includes(searchTerm)
      || model.tag.toLocaleLowerCase().includes(searchTerm))

  const run = useCallback(async (
    operation: () => Promise<PhoenixLocalModelSnapshot>,
    optimistic?: PhoenixLocalModelPhase,
  ): Promise<void> => {
    if (operationInFlight.current) return
    operationInFlight.current = true
    if (optimistic === 'installing') setDismissedInstall(undefined)
    refreshGeneration.current += 1
    setBusy(true)
    setFailure(undefined)
    if (optimistic !== undefined) {
      setSnapshot(current => current === undefined ? current : { ...current, phase: optimistic })
    }
    try {
      const next = await operation()
      refreshGeneration.current += 1
      setSnapshot(next)
    } catch (error) {
      refreshGeneration.current += 1
      try { setSnapshot(await client.state()) } catch { /* preserve the actionable RPC error */ }
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      operationInFlight.current = false
      setBusy(false)
    }
  }, [client])

  if (snapshot === undefined) {
    return (
      <section className={styles['panel']} aria-label={t('title')}>
        <div className={styles['header']}>
          <div><h3 className={styles['title']}>{t('title')}</h3><p className={styles['intro']}>{t('intro')}</p></div>
          <span className={styles['badge']}>{t('offline')}</span>
        </div>
        {failure === undefined ? <p className={styles['muted']}>{t('status')}…</p> : (
          <div className={styles['error']} role="alert">
            <span>{failure || t('unavailable')}</span>
            <button type="button" className={styles['secondary']} onClick={() => { void refresh() }}>{t('retry')}</button>
          </div>
        )}
      </section>
    )
  }

  return (
    <section className={styles['panel']} aria-label={t('title')}>
      <div className={styles['header']}>
        <div>
          <h3 className={styles['title']}>{t('title')}</h3>
          <p className={styles['intro']}>{t('intro')}</p>
        </div>
        <button type="button" className={styles['secondary']} disabled={busy || TRANSIENT_PHASES.has(snapshot.phase)} onClick={() => { void refresh() }}>{t('studioRefresh')}</button>
      </div>

      <div className={styles['statusRow']}>
        <span className={styles['label']}>{t('status')}</span>
        <strong className={styles['status']}>{statusCopy(snapshot.phase, t)}</strong>
      </div>

      {client.mediaSetupState && client.startMediaSetup
        && <LocalMediaSetup status={client.mediaSetupState} install={client.startMediaSetup} t={t} />}

      {failure !== undefined || snapshot.error !== undefined ? (
        <div className={styles['error']} role="alert">
          <span>{failure ?? snapshot.error?.message ?? t('unavailable')}</span>
          <button type="button" className={styles['secondary']} onClick={() => { void refresh() }}>{t('retry')}</button>
        </div>
      ) : null}

      <div className={styles['studioMetrics']}>
        <div className={styles['studioMetric']}><span>{t('studioInstalled')}</span><strong>{snapshot.installedModelIds.length}</strong></div>
        <div className={styles['studioMetric']}>
          <span>{t('studioAllocated')}</span><strong>{selected?.contextWindow.toLocaleString() ?? '—'}</strong>
          {selected?.backend === 'ollama' && (snapshot.contextCalibration?.safeContext ?? 0) === 0 && (
            <span>{t('contextCalibrationPending')}</span>
          )}
        </div>
        {selected?.backend === 'ollama' && snapshot.lastRequiredContext !== undefined && (
          <div className={styles['studioMetric']}>
            <span>{t('contextLastRequired')}</span><strong>{snapshot.lastRequiredContext.toLocaleString()}</strong>
            {selected.contextWindow < snapshot.lastRequiredContext && <span>{t('contextBelowRequired')}</span>}
          </div>
        )}
        <div className={styles['studioMetric']}><span>{t('nativeContext')}</span><strong>{selected?.nativeContextWindow?.toLocaleString() ?? '—'}</strong></div>
      </div>
      {(snapshot.phase === 'installing' || (receipt !== undefined && receiptKey !== dismissedInstall)) && (
        <div className={styles['installCard']} role="status" aria-live="polite">
          <div className={styles['installHeading']}>
            <strong>{t('installActivity')}</strong>
            {receipt !== undefined && (receipt.stage === 'complete' || receipt.stage === 'failed') && <button type="button" className={styles['secondary']} onClick={() => { setDismissedInstall(receiptKey) }}>{t('installDismiss')}</button>}
          </div>
          {receipt !== undefined && <strong className={styles['installName']}>{snapshot.catalog.find(model => model.id === receipt.modelId)?.displayName ?? receipt.modelId}</strong>}
          <span>{receipt === undefined ? t('installing') : t(installStageLabels[receipt.stage])}</span>
          {(receipt === undefined || (receipt.stage !== 'complete' && receipt.stage !== 'failed')) && <>
            <progress aria-label={t('progress')} {...(percent === undefined ? {} : { value:percent, max:100 })} className={styles['progress']} />
            {snapshot.progress !== undefined && <div className={styles['progressLabel']}><span>{formatBytes(snapshot.progress.receivedBytes)}{snapshot.progress.totalBytes === undefined ? '' : ' / ' + formatBytes(snapshot.progress.totalBytes)}</span><span>{percent === undefined ? '' : `${percent}%`}</span></div>}
            {receipt?.stage === 'model-download' && receipt.modelId.startsWith('ollama:') && <span className={styles['muted']}>{t('installLayerProgress')}</span>}
            {percent === undefined && <span className={styles['muted']}>{t('installUnknownProgress')}</span>}
          </>}
          {receipt?.stage === 'failed' && <span>{snapshot.error?.message ?? t('installFailed')}</span>}
        </div>
      )}
      <div className={styles['sectionLinks']} role="group" aria-label={t('title')}>
        {(['installed', 'explore', 'runtime'] as const).map(view => <button key={view} type="button"
          aria-pressed={studioView === view} onClick={() => { setStudioView(view); setRemoval(undefined) }}>
          {t(view === 'installed' ? 'studioTabInstalled' : view === 'explore' ? 'studioTabExplore' : 'studioTabRuntime')}
        </button>)}
      </div>
      <div className={styles['sectionAnchor']} data-studio-hidden={studioView !== 'installed'}>
        <div className={styles['installedList']}>
          <div className={styles['installedToolbar']}>
            <input type="search" value={installedSearch} aria-label={t('studioSearchInstalled')} placeholder={t('studioSearchInstalled')} onChange={(event) => { setInstalledSearch(event.currentTarget.value) }} />
            <button type="button" className={styles['secondary']} onClick={() => { setStudioView('explore'); setRemoval(undefined) }}>{t('studioAddModel')}</button>
          </div>
          <ModelIntelligenceFilters value={modelFilters} onChange={setModelFilters} target={targetContext} hardware={hardware} t={t} />
          {snapshot.phase === 'running' && <div className={styles['runningNote']}><span>{t('studioStopBeforeRemoval')}</span></div>}
          {visibleManaged.length === 0 && <p className={styles['muted']}>{managedModels.length === 0 ? t('studioNoManaged') : t('studioEmpty')}</p>}
          {[...groups.values()].map((profiles) => {
            const model = profiles.find(row => row.id === selected?.id) ?? profiles[0]
            if (!model) return null
            const active = selected?.id === model.id
            const canDeleteOllama = model.backend === 'ollama' && installedOllamaIds.has(model.id) && client.removeFromOllama !== undefined
            return <div key={model.id} className={styles['managedRow']} data-selected={active}>
              <button type="button" className={styles['installedRow']} aria-label={model.displayName} aria-pressed={active}
                disabled={busy || TRANSIENT_PHASES.has(snapshot.phase)}
                onClick={() => {
                  setConfirmUninstall(false)
                  setConfirmOllamaDelete(false)
                  setRemoval(undefined)
                  if (!active) void run(() => client.setDefaultModel(model.id))
                }}>
                <span className={styles['modelGlyph']} aria-hidden="true">{model.displayName.slice(0, 1).toUpperCase()}</span>
                <span className={styles['directoryIdentity']}><strong>{model.displayName}</strong><span>{[model.backend, model.architecture, model.quantization, model.sizeBytes > 0 ? formatBytes(model.sizeBytes) : undefined].filter(Boolean).join(' · ')}</span><ModelIntelligenceSummary evidence={installedEvidence(model)} target={targetContext} hardware={hardware} t={t} /></span>
                {active && <span className={styles['selectedMark']}>{t('studioSelected')}</span>}
              </button>
              <div className={styles['rowActions']}>
                {profiles.length > 1 && <select aria-label={'Strata · ' + model.displayName} value={model.id}
                  style={{ maxWidth: '15em' }} disabled={busy || TRANSIENT_PHASES.has(snapshot.phase)}
                  onChange={(event) => {
                    const id = event.currentTarget.value
                    if (id !== selected?.id) void run(() => client.setDefaultModel(id))
                  }}>
                  {profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.id.slice(7)}</option>)}
                </select>}
                {active && model.lastRates && <small>
                  {model.lastRates.prefill !== undefined && 'Prefill ' + String(model.lastRates.prefill) + ' tok/s '}
                  {model.lastRates.decode !== undefined && 'Decode ' + String(model.lastRates.decode) + ' tok/s'}
                </small>}
                <button type="button" className={styles['secondary']} disabled={busy || TRANSIENT_PHASES.has(snapshot.phase)}
                  aria-label={t('studioConfigureModel').replace('{model}', model.displayName)}
                  onClick={() => {
                    setRemoval(undefined)
                    if (active) { setStudioView('runtime'); return }
                    void run(async () => {
                      const next = await client.setDefaultModel(model.id)
                      if (next.selectedModelId === model.id && next.error === undefined) setStudioView('runtime')
                      return next
                    })
                  }}>{active ? t('studioConfigure') : t('studioSelectConfigure')}</button>
                <button type="button" className={styles['rowDanger']} disabled={removalBlocked}
                  aria-label={t(model.backend === 'rustingstrata' ? 'rustingUnlinkModel' : model.backend === 'ollama' ? 'studioUnlinkModel' : 'studioUninstallModel').replace('{model}', model.displayName)}
                  onClick={() => { setRemoval({ id: model.id, name: model.displayName, kind: model.backend === 'rustingstrata' ? 'unlink-rusting' : model.backend === 'ollama' ? 'unlink' : 'uninstall' }) }}>{t(model.backend === 'rustingstrata' ? 'rustingUnlink' : model.backend === 'ollama' ? 'disconnectOllama' : 'uninstall')}</button>
                {canDeleteOllama && <button type="button" className={styles['rowDanger']} disabled={removalBlocked}
                  aria-label={t('studioDeleteModel').replace('{model}', model.displayName)}
                  onClick={() => { setRemoval({ id: model.id, name: model.displayName, kind: 'delete' }) }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V3h8v3M5 6l1 15h12l1-15M10 10v7m4-7v7" /></svg>
                  {t('ollamaDelete')}</button>}
              </div>
              {removal?.id === model.id && <div role="alertdialog" className={styles['rowConfirm']} aria-label={removal.name}>
                <strong>{removal.name}</strong>
                <p>{removal.kind === 'delete' ? t('ollamaDeleteQuestion').replace('{model}', removal.name) : t(removal.kind === 'unlink-rusting' ? 'rustingUnlinkQuestion' : removal.kind === 'unlink' ? 'disconnectOllamaQuestion' : 'uninstallQuestion')}</p>
                <div className={styles['actions']}>
                  <button type="button" className={styles['secondary']} onClick={() => { setRemoval(undefined) }}>{t('cancel')}</button>
                  <button type="button" className={styles['danger']} disabled={removalBlocked}
                    onClick={() => {
                      const target = removal
                      if (removalBlocked || !(target.kind === 'unlink-rusting'
                        ? snapshot.rustingStrataInstalledModelIds?.includes(target.id)
                        : snapshot.installedModelIds.includes(target.id))) return
                      setRemoval(undefined)
                      if (target.kind === 'delete') {
                        const remove = client.removeFromOllama?.bind(client)
                        if (remove !== undefined && installedOllamaIds.has(target.id)) void run(() => remove(target.id))
                      } else void run(() => client.uninstall(target.id))
                    }}>{t(removal.kind === 'delete' ? 'ollamaDeleteConfirm' : removal.kind === 'unlink-rusting' ? 'rustingUnlink' : removal.kind === 'unlink' ? 'disconnectOllama' : 'uninstallConfirm')}</button>
                </div>
              </div>}
            </div>
          })}
        </div>
      </div>
      <div className={styles['sectionAnchor']} data-studio-hidden={studioView !== 'runtime'}>
        <div className={styles['runtimeIdentity']}><strong>{selected?.displayName ?? t('studioUnknown')}</strong><span>{t('studioSelected')}</span></div>
        <div className={styles['legacyPicker']}>
          <label className={styles['field']}>
            <span className={styles['label']}>{t('model')}</span>
            <select
              value={selected?.id ?? ''}
              disabled={busy || TRANSIENT_PHASES.has(snapshot.phase)}
              onChange={(event) => {
                const modelId = event.currentTarget.value
                setConfirmUninstall(false)
                setConfirmOllamaDelete(false)
                void run(() => client.setDefaultModel(modelId))
              }}
            >
              {snapshot.catalog.map(model => (
                <option key={model.id} value={model.id}>
                  {model.displayName}{model.recommended ? ` · ${t('recommended')}` : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className={styles['field']}>
          <span className={styles['label']}>{t('mode')}</span>
          <select
            value={snapshot.mode}
            disabled={busy}
            onChange={(event) => {
              void run(() => client.setMode(event.currentTarget.value as PhoenixLocalModelMode))
            }}
          >
            <option value="off">{t('modeOff')}</option>
            <option value="on-demand">{t('modeOnDemand')}</option>
            <option value="always-on">{t('modeAlwaysOn')}</option>
          </select>
        </label>

      </div>
      <div className={styles['sectionAnchor']} data-studio-hidden={studioView !== 'explore'}>
        {client.searchLibrary !== undefined && <LocalLibraryExplorer {...(client.strataMaintenance ? { maintenance: client.strataMaintenance.bind(client) } : {})} {...(client.strataMaintenanceState ? { maintenanceState: client.strataMaintenanceState.bind(client) } : {})} search={client.searchLibrary.bind(client)} catalog={snapshot.catalog} target={targetContext} hardware={hardware} install={(id) => { void run(() => client.install(id), 'installing') }} disabled={busy || TRANSIENT_PHASES.has(snapshot.phase)} installedIds={snapshot.ollamaInstalledModelIds ?? []} t={t} />}
        <details className={styles['studioFallback']} open={client.searchLibrary === undefined}><summary>{t('studioQuick')}</summary>
          <div className={styles['ollamaPicker']}>
            <label className={styles['field']}>
              <span className={styles['label']}>{t('ollamaTag')}</span>
              <input type="text" value={ollamaTag} autoComplete="off"
                placeholder="gemma4:e2b"
                disabled={busy || TRANSIENT_PHASES.has(snapshot.phase)}
                onChange={(event) => { setOllamaTag(event.currentTarget.value) }} />
            </label>
            <button type="button" className={styles['secondary']}
              disabled={busy || !/^[a-zA-Z0-9][a-zA-Z0-9._/:-]{0,159}$/u.test(ollamaTag.trim())}
              onClick={() => {
                const tag = ollamaTag.trim()
                void run(() => client.install(`ollama:${tag}`), 'installing')
              }}>{t('ollamaPull')}</button>
            <button type="button" className={styles['secondary']} disabled={busy}
              onClick={() => { void refresh() }}>{t('ollamaRefresh')}</button>
          </div>
          <p className={styles['muted']}>{t('ollamaTagHint')}</p>
          <section className={styles['library']} aria-label={t('ollamaLibrary')}>
            <div className={styles['libraryHeading']}>
              <strong>{t('ollamaLibrary')}</strong>
              <a href="https://ollama.com/library" target="_blank" rel="noopener noreferrer">
                {t('ollamaAllModels')}
              </a>
            </div>
            <div className={styles['libraryControls']}>
              <label className={styles['field']}>
                <span className={styles['label']}>{t('ollamaSearch')}</span>
                <input type="search" value={ollamaSearch} autoComplete="off"
                  onChange={(event) => { setOllamaSearch(event.currentTarget.value) }} />
              </label>
              <label className={styles['field']}>
                <span className={styles['label']}>{t('ollamaFilter')}</span>
                <select value={ollamaView}
                  onChange={(event) => { setOllamaView(event.currentTarget.value as 'suggested' | 'installed') }}>
                  <option value="suggested">{t('ollamaSuggested')}</option>
                  <option value="installed">{t('ollamaInstalled')}</option>
                </select>
              </label>
            </div>
            <div className={styles['libraryGrid']}>
              {visibleOllamaEntries.length === 0 ? <p className={styles['muted']}>{t('ollamaNoMatches')}</p>
                : visibleOllamaEntries.map(entry => (
                  <div key={entry.id} className={styles['libraryCard']}>
                    <div className={styles['libraryDetails']}>
                      <strong>{entry.name}</strong>
                      <span>{entry.tag}</span>
                      {entry.installed ? <span>{t('ollamaExisting')}</span> : null}
                    </div>
                    <button type="button" className={styles['secondary']}
                      disabled={busy || TRANSIENT_PHASES.has(snapshot.phase)}
                      onClick={() => { void run(() => client.install(entry.id), 'installing') }}>
                      {entry.installed ? t('connectOllama') : t('ollamaPull')} · {entry.tag}
                    </button>
                  </div>
                ))}
            </div>
          </section>
        </details>
      </div>
      <div className={styles['sectionAnchor']} data-studio-hidden={studioView !== 'runtime'}>
        {selected === undefined ? null : (
          <div className={styles['facts']}>
            {selected.backend === 'rustingstrata' && <span><b>RustingStrata{selected.runtimeVersion ? ' ' + selected.runtimeVersion : ''}</b> (experimental)</span>}
            {selected.quantization !== undefined && <span><b>{t('studioQuantization')}:</b> {selected.quantization}</span>}
            {selected.parameterSize !== undefined && <span><b>{t('studioParameters')}:</b> {selected.parameterSize}</span>}
            {selected.capabilities !== undefined && <span><b>{t('studioCapabilities')}:</b> {selected.capabilities.length === 0 ? t('studioUnknown') : selected.capabilities.join(' · ')}</span>}
            <span><b>{t('download')}:</b> {selected.backend === 'ollama' ? inOllama ? t('ollamaExisting') : t('ollamaNotDownloaded') : formatBytes(selected.sizeBytes)}</span>
            <span><b>{t('ram')}:</b> {selected.estimatedRamBytes > 0 ? formatBytes(selected.estimatedRamBytes) : t('studioUnknown')}</span>
            <span><b>{t('context')}:</b> {selected.contextWindow.toLocaleString()} tokens</span>
            {selected.residentBytes !== undefined && selected.residentVramBytes !== undefined && (
              <span><b>CPU / GPU:</b>{' '}
                {formatBytes(selected.residentBytes - selected.residentVramBytes)}{' / '}
                {formatBytes(selected.residentVramBytes)}</span>
            )}
            {selected.residentContextWindow !== undefined && (
              <span><b>num_ctx:</b> {selected.residentContextWindow.toLocaleString()} tokens</span>
            )}
            <span><b>{t('inputBudget')}:</b> {inputBudget.toLocaleString()} tokens</span>
            <span><b>{t('outputBudget')}:</b> {outputBudget.toLocaleString()} tokens</span>
            {selected.backend === 'rustingstrata' && telemetry !== undefined && <>
              <span><b>{telemetry.backend.toUpperCase()} · {t('context')}:</b> {telemetry.contextWindow.toLocaleString()} tokens</span>
              {telemetry.vramUsedBytes !== undefined && <span><b>GPU VRAM:</b> {formatBytes(telemetry.vramUsedBytes)}
                {telemetry.vramTotalBytes !== undefined && ' / ' + formatBytes(telemetry.vramTotalBytes)}</span>}
              {telemetry.ramCapBytes !== undefined && <span><b>RAM max:</b> {formatBytes(telemetry.ramCapBytes)}</span>}
              {(telemetry.expertHits !== undefined || telemetry.expertMisses !== undefined) && <span><b>Expert cache (hits / misses):</b>{' '}
                {telemetry.expertHits?.toLocaleString() ?? '-'} / {telemetry.expertMisses?.toLocaleString() ?? '-'}</span>}
              {snapshot.rustingGatewayFirstAnswerMs !== undefined && (
                <span><b>PHOENIX gateway TTFT:</b> {snapshot.rustingGatewayFirstAnswerMs.toLocaleString()} ms</span>
              )}
              {telemetry.lastRates?.prefill !== undefined && <span><b>Prefill:</b>{' '}
                {telemetry.lastRates.prefill.toLocaleString()} tok/s</span>}
              {telemetry.lastRates?.decode !== undefined && <span><b>Decode:</b> {telemetry.lastRates.decode.toLocaleString()} tok/s</span>}
            </>}
          </div>
        )}

        {selected?.backend === 'rustingstrata' && client.setContextPreference !== undefined && (
          <label className={styles['field']}>
            <span className={styles['label']}>{t('contextPreference')}</span>
            <select value={String(snapshot.contextPreferences?.[selected.id] ?? 'max')}
              disabled={busy || TRANSIENT_PHASES.has(snapshot.phase)}
              onChange={(event) => {
                const raw = event.currentTarget.value
                const preference = raw === 'max' ? 'max' : Number(raw)
                const change = client.setContextPreference?.bind(client)
                if (change !== undefined) void run(() => change(selected.id, preference))
              }}>
              {[4096, 8192, 16384, 32768, 65536, 131072].map(tokens => (
                <option key={tokens} value={String(tokens)}>{tokens.toLocaleString()} tokens</option>
              ))}
              <option value="max">{t('contextMax')}</option>
            </select>
          </label>
        )}
        {selected?.backend === 'ollama' ? (
          <>
            {client.setContextPreference !== undefined && selected.nativeContextWindow !== undefined && (
              <>
                <label className={styles['field']}>
                  <span className={styles['label']}>{t('contextPreference')}</span>
                  <select value={String(snapshot.contextPreferences?.[selected.id] ?? 'max')}
                    disabled={busy || TRANSIENT_PHASES.has(snapshot.phase)}
                    onChange={(event) => {
                      const raw = event.currentTarget.value
                      const preference = raw === 'auto' || raw === 'max' ? raw : Number(raw)
                      const change = client.setContextPreference?.bind(client)
                      if (change !== undefined) void run(() => change(selected.id, preference))
                    }}>
                    <option value="auto">{t('contextAuto')}</option>
                    {[4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576, 2097152]
                      .filter(tokens => tokens <= (selected.nativeContextWindow ?? 0)).map(tokens => (
                        <option key={tokens} value={String(tokens)}>{tokens.toLocaleString()} tokens</option>
                      ))}
                    <option value="max">{t('contextMax')} · {selected.nativeContextWindow.toLocaleString()} tokens</option>
                  </select>
                </label>
                <p className={styles['muted']}>{t('contextSafety')}</p>
              </>
            )}
            {client.recalibrateContext !== undefined && (
              <div className={styles['studioMetric']}>
                <strong>{t('contextCalibration')}</strong>
                {snapshot.calibratingContext ? <span>{t('contextCalibrating')}</span> : snapshot.contextCalibration === undefined ? <span>{t('contextCalibrationPending')}</span> : <>
                  <span>{t('contextMeasured')}: {snapshot.contextCalibration.maxAllocated.toLocaleString()} tokens</span>
                  <span>{t('contextSafe')}: {snapshot.contextCalibration.safeContext.toLocaleString()} tokens</span>
                  <span>{new Date(snapshot.contextCalibration.checkedAt).toLocaleString()}</span>
                  {snapshot.contextCalibration.workingProbe?.status === 'passed' ? <>
                    <span>{t('contextFunctionalMinimum')}: {snapshot.contextCalibration.workingProbe.context.toLocaleString()} tokens</span>
                    <span>{t('contextFunctionalInput')}: {snapshot.contextCalibration.workingProbe.inputTokens.toLocaleString()} tokens</span>
                  </> : <span>{t('contextAllocationOnly')}</span>}
                  <span>{t(snapshot.contextCalibration.stopReason === 'other-resident' ? 'contextOtherResident'
                    : snapshot.contextCalibration.stopReason === 'memory' ? 'contextMemoryLimited'
                      : snapshot.contextCalibration.stopReason === 'budget' ? 'contextBudgetLimited'
                        : snapshot.contextCalibration.stopReason === 'native' ? 'contextNativeReached' : 'contextUnverified')}</span>
                  {snapshot.contextCalibration.tools?.status === 'attempted' && <span>{t('toolCalibrationPending')}</span>}
                  {snapshot.contextCalibration.tools !== undefined && snapshot.contextCalibration.tools.status !== 'attempted' && <>
                    <span>{t('toolCalibrationMeasured')}: {snapshot.contextCalibration.tools.maxTools.toLocaleString()}</span>
                    <span>{t('toolCalibrationSynthetic')}</span>
                    {snapshot.contextCalibration.tools.levels.map(level => <span key={level.count}>
                      {level.count}: {level.passed}/{level.total}{' · '}
                      {level.promptTokens.toLocaleString()} tokens · {(level.elapsedMs / 1000).toFixed(1)}s
                    </span>)}
                  </>}
                </>}
                <button type="button" className={styles['secondary']} disabled={busy || snapshot.calibratingContext === true || TRANSIENT_PHASES.has(snapshot.phase) || !snapshot.installedModelIds.includes(selected.id)}
                  onClick={() => { const recalibrate = client.recalibrateContext?.bind(client); if (recalibrate !== undefined) void run(() => recalibrate(selected.id)) }}>{t('contextRecalibrate')}</button>
              </div>
            )}
            <label className={styles['field']}>
              <span className={styles['label']}>{t('thinking')}</span>
              <select
                value={supportedKeys.has(thinkingKey) ? thinkingKey : 'default'}
                disabled={busy || modes.length === 0}
                onChange={(event) => {
                  const key = event.currentTarget.value
                  const value = key === 'default' ? null
                    : key === 'boolean:true' ? true
                      : key === 'boolean:false' ? false : key.slice('level:'.length)
                  void run(() => client.setThinking(value))
                }}
              >
                <option value="default">{t('thinkingDefault')}</option>
                {modes.map(value => (
                  <option key={String(value)} value={typeof value === 'boolean'
                    ? `boolean:${String(value)}` : `level:${value}`}>
                    {value === true ? t('thinkingOn') : value === false ? t('thinkingOff') : value}
                  </option>
                ))}
              </select>
            </label>
            <p className={styles['muted']}>
              {modes.length === 0 ? t('thinkingUnavailable') : t('thinkingDetected')}
            </p>
            {selected.nativeContextWindow !== undefined ? (
              <p className={styles['muted']}>{t('nativeContext')}: {selected.nativeContextWindow.toLocaleString()} tokens</p>
            ) : null}
            <p className={styles['muted']}>{t('ollamaLiteMode')}</p>
          </>
        ) : null}

      </div>

      <div className={styles['actions']} data-runtime-actions={studioView === 'runtime' || (!installed && managedModels.length === 0)}>
        {!installed ? (
          <button
            type="button"
            className={styles['primary']}
            disabled={busy || selected === undefined || snapshot.phase === 'installing'}
            onClick={() => {
              if (selected !== undefined) void run(() => client.install(selected.id), 'installing')
            }}
          >{snapshot.phase === 'installing' ? t('installing') : selected?.backend === 'ollama' ? inOllama ? t('connectOllama') : t('ollamaPull') : t('install')}</button>
        ) : null}

        {installed && snapshot.phase !== 'running' ? (
          <button
            type="button"
            className={styles['primary']}
            disabled={busy || snapshot.mode === 'off' || TRANSIENT_PHASES.has(snapshot.phase)}
            onClick={() => { void run(() => client.start(), 'starting') }}
          >{snapshot.phase === 'starting' ? t('starting') : t('start')}</button>
        ) : null}

        {snapshot.phase === 'running' ? (
          <button
            type="button"
            className={styles['secondary']}
            disabled={busy}
            onClick={() => { void run(() => client.stop(), 'stopping') }}
          >{t('stop')}</button>
        ) : null}

        {installed ? (
          <button
            type="button"
            className={`${styles['danger']} ${styles['legacyRemoval']}`}
            disabled={busy || TRANSIENT_PHASES.has(snapshot.phase)}
            onClick={() => { setConfirmUninstall(true) }}
          >{selected.backend === 'rustingstrata' ? t('rustingUnlink') : selected.backend === 'ollama' ? t('disconnectOllama') : t('uninstall')}</button>
        ) : null}
      </div>

      {selected?.backend === 'ollama' && inOllama && client.removeFromOllama !== undefined ? (
        <div className={`${styles['actions']} ${styles['legacyRemoval']}`}>
          <button type="button" className={styles['danger']}
            disabled={busy || TRANSIENT_PHASES.has(snapshot.phase)}
            onClick={() => { setConfirmOllamaDelete(true) }}>{t('ollamaDelete')}</button>
        </div>
      ) : null}
      {confirmOllamaDelete && selected?.backend === 'ollama' ? (
        <div role="alertdialog" className={styles['confirm']} aria-label={t('ollamaDelete')}>
          <p>{t('ollamaDeleteQuestion').replace('{model}', selected.displayName)}</p>
          <div className={styles['actions']}>
            <button type="button" className={styles['secondary']}
              onClick={() => { setConfirmOllamaDelete(false) }}>{t('cancel')}</button>
            <button type="button" className={styles['danger']} disabled={busy}
              onClick={() => {
                setConfirmOllamaDelete(false)
                const remove = client.removeFromOllama?.bind(client)
                if (remove !== undefined) void run(() => remove(selected.id))
              }}>{t('ollamaDeleteConfirm')}</button>
          </div>
        </div>
      ) : null}
      {confirmUninstall && selected !== undefined ? (
        <div className={styles['confirm']} role="alertdialog" aria-label={t('uninstallQuestion')}>
          <p>{selected.backend === 'rustingstrata' ? t('rustingUnlinkQuestion') : selected.backend === 'ollama' ? t('disconnectOllamaQuestion') : t('uninstallQuestion')}</p>
          <div className={styles['actions']}>
            <button type="button" className={styles['secondary']} onClick={() => { setConfirmUninstall(false) }}>{t('cancel')}</button>
            <button
              type="button"
              className={styles['danger']}
              onClick={() => {
                setConfirmUninstall(false)
                void run(() => client.uninstall(selected.id))
              }}
            >{selected.backend === 'rustingstrata' ? t('rustingUnlink') : selected.backend === 'ollama' ? t('disconnectOllama') : t('uninstallConfirm')}</button>
          </div>
        </div>
      ) : null}
    </section>
  )
}
