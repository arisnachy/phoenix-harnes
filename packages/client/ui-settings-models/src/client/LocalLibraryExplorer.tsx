import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { PhoenixLocalKey } from './phoenix-local-locales.ts'
import styles from './PhoenixLocalPanel.module.css'
import type { HardwareInventorySnapshot } from './hardware-types.ts'
import { cognitiveTarget, defaultModelFilters, installedEvidence, matchesModelFilters, modelRank, publishedEvidence, publishedModels } from './model-intelligence.ts'
import type { InstalledModelEvidence, ModelEvidence, NativeDecodeSample } from './model-intelligence.ts'
import { ModelIntelligenceFilters, ModelIntelligenceSummary } from './ModelIntelligence.tsx'

/** Browser-safe public directory query. */
export interface LocalLibraryRequest {
  readonly source: 'ollama' | 'huggingface' | 'strata'
  readonly query: string
  readonly family?: string
  readonly sort?: 'popular' | 'recent'
}
/** One published directory record; compatibility must be checked after installation. */
export interface LocalLibraryEntry {
  readonly architecture?: 'moe' | 'dense'
  readonly name: string
  readonly url: string
  readonly family?: string
  readonly installId?: string
  readonly downloads?: number
  readonly updatedAt?: string
  readonly strataId?: string
  readonly strataInstalled?: boolean
  readonly strataOffered?: boolean
  readonly strataUpdate?: boolean
  readonly downloadGb?: number
  readonly memoryGb?: number
  readonly fit?: string
}
/** Timestamped directory result. */
export interface LocalLibrarySnapshot {
  readonly entries: readonly LocalLibraryEntry[]
  readonly fetchedAt: string
  readonly stale?: boolean
}
type MaintenanceState = { phase: 'idle' | 'running' | 'success' | 'error'; message?: string }
interface Props {
  maintenance?: (action: 'bootstrap' | 'check' | 'update') => Promise<MaintenanceState>
  maintenanceState?: () => Promise<MaintenanceState>
  search: (request: LocalLibraryRequest) => Promise<LocalLibrarySnapshot>
  install: (id: string) => void
  disabled: boolean
  installedIds: readonly string[]
  catalog?: readonly InstalledModelEvidence[]
  target?: number
  hardware?: HardwareInventorySnapshot | undefined
  nativeSamples?: readonly NativeDecodeSample[]
  t: (key: PhoenixLocalKey) => string
}

/** Search public model sources on demand; never install on search or selection.
 * @param props - Host-backed directory and existing install action.
 * @returns Model library explorer.
 */
export function LocalLibraryExplorer({
  search, install, disabled, installedIds, catalog = [], target = cognitiveTarget(undefined),
  hardware, t, nativeSamples = [], maintenance, maintenanceState,
}: Props): ReactNode {
  const [source, setSource] = useState<LocalLibraryRequest['source']>('ollama')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<'popular' | 'recent'>('popular')
  const [filters, setFilters] = useState(defaultModelFilters)
  const [family, setFamily] = useState<string>()
  const [result, setResult] = useState<LocalLibrarySnapshot>()
  const [error, setError] = useState(false)
  const [pending, setPending] = useState(false)
  const [choice, setChoice] = useState<LocalLibraryEntry>()
  const confirmRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (choice !== undefined) {
      const dialog = confirmRef.current
      if (dialog === null) return
      if (typeof dialog.scrollIntoView === 'function') dialog.scrollIntoView({ block: 'nearest' })
      dialog.focus()
    }
  }, [choice])
  const [quant, setQuant] = useState('')
  const quantHintId = useId()
  const [job, setJob] = useState<MaintenanceState>({ phase: 'idle' })
  useEffect(() => {
    if (source !== 'strata' || !maintenanceState) return
    let active = true
    const refresh = (): void => { void maintenanceState().then((value) => { if (active) setJob(value) }).catch(() => undefined) }
    refresh(); const timer = setInterval(refresh, 2500)
    return () => { active = false; clearInterval(timer) }
  }, [source, maintenanceState])
  const maintain = (action: 'bootstrap' | 'check' | 'update'): void => {
    if (!maintenance || job.phase === 'running') return
    setJob({ phase: 'running' })
    void maintenance(action).then(setJob).catch(() => { setJob({ phase: 'error' }) })
  }
  const generation = useRef(0)
  useEffect(() => () => { generation.current += 1 }, [])
  const reset = (): void => { generation.current += 1; setPending(false); setResult(undefined); setError(false); setChoice(undefined); setQuant(''); setFamily(undefined) }
  const lookup = async (nextFamily?: string, nextSource = source): Promise<void> => {
    const requestId = ++generation.current
    setFamily(nextFamily); setPending(true); setError(false); setChoice(undefined); setResult(undefined)
    try {
      const response = await search({ source:nextSource, query, sort, ...(nextFamily === undefined ? {} : { family: nextFamily }) })
      if (generation.current === requestId) setResult(response)
    } catch { if (generation.current === requestId) setError(true) }
    finally { if (generation.current === requestId) setPending(false) }
  }
  const installChoice = (): void => {
    if (choice?.installId === undefined || disabled) return
    const suffix = source === 'huggingface' && quant !== '' ? ':' + quant : ''
    install(choice.installId + suffix); setChoice(undefined)
  }
  const evidenceFor = (entry: LocalLibraryEntry): ModelEvidence => {
    const local = catalog.find(model => model.id === entry.installId)
    const known = local === undefined ? publishedEvidence(entry.installId) : installedEvidence(local)
    return entry.architecture === undefined ? known : {
      ...known, architectures: [...new Set([...(known.architectures ?? []), entry.architecture])],
    }
  }
  // Curated exact variants are suggestions, not inferred metadata for arbitrary
  // family names. The ordinary directory remains accessible in every source.
  const showingSuggestions = source === 'ollama' && result === undefined && !pending && !error
  const entries: readonly LocalLibraryEntry[] = result?.entries ?? (showingSuggestions ? publishedModels.map(model => ({
    name: model.name, installId: model.id, url: model.evidence.publishedUrl ?? 'https://ollama.com/library/' + model.name,
  })) : [])
  const visibleEntries = entries.filter(entry => matchesModelFilters(evidenceFor(entry), filters, hardware))
  if (filters.ranked || showingSuggestions) {
    visibleEntries.sort((a, b) => modelRank(evidenceFor(b), target, hardware) - modelRank(evidenceFor(a), target, hardware))
  }
  return <section className={styles['studio']} aria-label={t('studioLibrary')}>
    <div className={styles['studioHeader']}><div><strong>{t('studioLibrary')}</strong><p className={styles['muted']}>{t('studioLibraryHint')}</p></div><span className={styles['badge']} >{source === 'strata' ? 'Strata' : 'GGUF'}</span></div>
    <div className={styles['sourceTabs']} role="group" aria-label={t('studioSource')}>
      <button type="button" aria-pressed={source === 'ollama'} onClick={() => { if (source !== 'ollama') { reset(); setSource('ollama') } }}>Ollama</button>
      <button type="button" aria-pressed={source === 'huggingface'} onClick={() => { if (source !== 'huggingface') { reset(); setSource('huggingface') } }}>Hugging Face</button>
      <button type="button" aria-pressed={source === 'strata'} onClick={() => { if (source !== 'strata') { reset(); setSource('strata'); void lookup(undefined,'strata') } }}>Strata</button>
    </div>
    {source === 'strata' && maintenance && <div className={styles['actions']}>
      <button type="button" className={styles['secondary']} disabled={disabled || job.phase === 'running'} onClick={() => { maintain('bootstrap') }}>Install Strata Terminal</button>
      <button type="button" className={styles['secondary']} disabled={disabled || job.phase === 'running'} onClick={() => { maintain('check') }}>Check updates</button>
      <button type="button" className={styles['secondary']} disabled={disabled || job.phase === 'running'} onClick={() => { maintain('update') }}>Update Strata</button>
      <span role="status">{job.phase === 'idle' ? '' : job.phase}{job.message ? ' · ' + job.message : ''}</span>
    </div>}
    <form className={styles['studioSearch']} onSubmit={(event) => { event.preventDefault(); void lookup() }}>
      <label className={styles['field']}><span className={styles['label']}>{t('studioSearch')}</span><input type="search" maxLength={100} value={query} placeholder="Qwen, Gemma, Llama…" onChange={(event) => { setQuery(event.currentTarget.value) }} /></label>
      {source === 'huggingface' && <label className={styles['field']}><span className={styles['label']}>{t('studioSort')}</span><select value={sort} onChange={(event) => { setSort(event.currentTarget.value as 'popular' | 'recent') }}><option value="popular">{t('studioPopular')}</option><option value="recent">{t('studioRecent')}</option></select></label>}
      <button type="submit" className={styles['primary']} disabled={pending}>{t('studioSearchAction')}</button>
    </form>
    <ModelIntelligenceFilters value={filters} onChange={(next) => {
      setFilters(next)
      setChoice(undefined)
    }} target={target} hardware={hardware} t={t} nativeSamples={nativeSamples} />
    <p className={styles['muted']}>{t('studioArchitectureHint')}</p>
    {family !== undefined && <button type="button" className={styles['secondary']} disabled={pending} onClick={() => { void lookup() }}>← {t('studioFamilies')} · {family}</button>}
    {pending && <p role="status" className={styles['muted']}>{t('studioSearching')}</p>}
    {error && <p role="alert" className={styles['muted']}>{t('studioSearchError')}</p>}
    {choice !== undefined && <div ref={confirmRef} tabIndex={-1} role="alertdialog" aria-label={t('studioConfirm')} className={styles['confirm']}><strong>{t('studioConfirm')} · {choice.name}</strong><ModelIntelligenceSummary evidence={evidenceFor(choice)} target={target} hardware={hardware} t={t} nativeSamples={nativeSamples} /><p>{source === 'strata' ? 'Strata will verify this exact variant, prepare it if needed and activate it. ' + (choice.downloadGb === undefined ? '' : `Download: up to ${choice.downloadGb} GB.`) : t('studioConfirmHint')}</p>
      {source === 'huggingface' && <label className={styles['field']}><span className={styles['label']}>{t('studioQuant')}</span><input aria-label={t('studioQuant')} aria-describedby={quantHintId} maxLength={40} value={quant} placeholder="Q4_K_M" onChange={(event) => { setQuant(event.currentTarget.value) }} /><span id={quantHintId} className={styles['muted']}>{t('studioQuantHint')}</span></label>}
      <div className={styles['actions']}><button type="button" className={styles['secondary']} onClick={() => { setChoice(undefined) }}>{t('cancel')}</button><button type="button" className={styles['primary']} disabled={disabled || (quant !== '' && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,39}$/u.test(quant))} onClick={installChoice}>{t('studioConfirm')}</button></div></div>}
    {(result !== undefined || showingSuggestions) && <><div className={styles['directoryMeta']}><span>{visibleEntries.length} / {entries.length} · {t(showingSuggestions ? 'intelSuggested' : 'studioResults')}{result?.stale ? ' · Offline / stale' : ''}</span>{result !== undefined && <time dateTime={result.fetchedAt}>{new Date(result.fetchedAt).toLocaleString()}</time>}</div>
      {showingSuggestions && <p className={styles['muted']}>{t('intelSuggestedHint')}</p>}
      {visibleEntries.length === 0 && <p className={styles['muted']}>{t('studioEmpty')}</p>}
      <div className={styles['directoryRows']}>{visibleEntries.map(entry => <div className={styles['directoryRow']} key={entry.strataId ?? entry.name}>
        <div className={styles['modelGlyph']} aria-hidden="true">{entry.name.split('/').at(-1)?.slice(0,1).toUpperCase()}</div>
        <div className={styles['directoryIdentity']}><strong>{entry.name}</strong><span>{source === 'strata' ? 'Strata' : source === 'ollama' ? 'Ollama' : 'Hugging Face · GGUF'}{entry.downloads === undefined ? '' : ' · ↓ ' + entry.downloads.toLocaleString()}{entry.strataInstalled ? ' · Installed' : ''}{entry.strataUpdate ? ' · Update available' : ''}{entry.strataOffered === false ? ' · Retired' : ''}{entry.downloadGb === undefined ? '' : ` · ${entry.downloadGb} GB`}{entry.fit ? ' · ' + entry.fit : ''}</span><a href={entry.url} target="_blank" rel="noopener noreferrer">{t('studioDetails')}</a><ModelIntelligenceSummary evidence={evidenceFor(entry)} target={target} hardware={hardware} t={t} nativeSamples={nativeSamples} /></div>
        {entry.family !== undefined ? <button type="button" className={styles['secondary']} disabled={pending} onClick={() => { void lookup(entry.family) }}>{t('studioVariants')} ›</button>
          : entry.installId !== undefined && <button type="button" className={styles['secondary']} disabled={disabled || (source === 'strata' && result?.stale === true)} onClick={() => { setChoice(entry); setQuant('') }}>{source === 'strata' && entry.strataInstalled ? 'Activate' : installedIds.includes(entry.installId) ? t('connectOllama') : t('install')}</button>}
      </div>)}</div></>}

  </section>
}
