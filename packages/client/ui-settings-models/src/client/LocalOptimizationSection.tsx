import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { ModelsWithLocalSectionProps } from './ModelsWithLocalSection.tsx'
import type { PhoenixLocalModelSnapshot } from './PhoenixLocalPanel.tsx'
import type { LocalLibraryRequest, LocalLibrarySnapshot } from './LocalLibraryExplorer.tsx'

type Source = LocalLibraryRequest['source']
const sources: readonly Source[] = ['ollama', 'huggingface', 'strata']
type Catalogs = Partial<Record<Source, LocalLibrarySnapshot>>

/** Read-only optimization workspace. Never starts an engine or installs weights.
 * @param props - Existing Host-owned local model façade and localized copy.
 * @returns Independent model discovery settings section.
 */
export function LocalOptimizationSection({ localModel, localT }: ModelsWithLocalSectionProps): ReactNode {
  const [snapshot, setSnapshot] = useState<PhoenixLocalModelSnapshot>()
  const [catalogs, setCatalogs] = useState<Catalogs>({})
  const [failed, setFailed] = useState<readonly Source[]>([])
  const [hostFailed, setHostFailed] = useState(false)
  const [pending, setPending] = useState(false)
  const [automatic, setAutomatic] = useState(true)
  const [revision, setRevision] = useState(0)
  const refreshRef = useRef(0)
  useEffect(() => {
    if (!localModel) return
    let active = true
    let busy = false
    const refresh = async (): Promise<void> => {
      if (busy) return
      busy = true
      const generation = ++refreshRef.current
      setPending(true)
      try {
        const state = localModel.state()
        const search = localModel.searchLibrary
        const results = await Promise.allSettled([
          state,
          ...sources.map(source => search
            ? search({ source, query: '', sort: 'recent' })
            : Promise.reject(new Error('Discovery unavailable'))),
        ])
        if (!active || refreshRef.current !== generation) return
        const host = results[0]
        if (host?.status === 'fulfilled') {
          setSnapshot(host.value as PhoenixLocalModelSnapshot)
          setHostFailed(false)
        } else setHostFailed(true)
        const next: Catalogs = {}
        const errors: Source[] = []
        sources.forEach((source, index) => {
          const entry = results[index + 1]
          if (entry?.status === 'fulfilled') next[source] = entry.value as LocalLibrarySnapshot
          else errors.push(source)
        })
        setCatalogs(previous => ({ ...previous, ...next }))
        setFailed(errors)
      } finally {
        busy = false
        if (active && refreshRef.current === generation) setPending(false)
      }
    }
    void refresh()
    const interval = automatic ? setInterval(() => { void refresh() }, 15 * 60 * 1000) : undefined
    return () => { active = false; if (interval !== undefined) clearInterval(interval) }
  }, [localModel, automatic, revision])

  if (!localModel || !localT) return null
  const t = localT
  return <section aria-label={t('optimizationNav')}>
    <h2>{t('optimizationNav')}</h2>
    <p>{t('optimizationIntro')}</p>
    <button type="button" disabled={pending} onClick={() => setRevision(value => value + 1)}>{t('studioRefresh')}</button>
    <label><input type="checkbox" checked={automatic} onChange={event => setAutomatic(event.target.checked)} /> {t('optimizationAuto')}</label>
    {pending && <p role="status">{t('optimizationPending')}</p>}
    <h3>{t('optimizationCatalog')}</h3>
    {hostFailed && <p role="status">{t('optimizationUnavailable')}</p>}
    {snapshot?.catalog.map(model => <article key={model.id}>
      <strong>{model.displayName}</strong>
      <p>{model.backend ?? '—'} · {model.parameterSize ?? '—'} · {model.quantization ?? '—'}</p>
      <p>{t('studioAllocated')}: {model.contextWindow.toLocaleString()} · {t('optimizationNoCertification')}</p>
    </article>)}
    <h3>{t('optimizationDiscovery')}</h3>
    {sources.map(source => {
      const catalog = catalogs[source]
      return <section key={source} aria-label={source}>
        <h4>{source}</h4>
        {catalog && <time dateTime={catalog.fetchedAt}>{catalog.fetchedAt}</time>}
        {(catalog?.stale === true || failed.includes(source)) && <p role="status">{t(catalog ? 'optimizationStale' : 'optimizationUnavailable')}</p>}
        <ul>{catalog?.entries.slice(0, 20).map(entry => <li key={entry.name}>{entry.name} · {t('optimizationNoCertification')}</li>)}</ul>
      </section>
    })}
  </section>
}
