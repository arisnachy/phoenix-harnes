import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { ModelsWithLocalSectionProps } from './ModelsWithLocalSection.tsx'
import type { PhoenixLocalBenchmark, PhoenixLocalModelSnapshot } from './PhoenixLocalPanel.tsx'
import type { LocalLibraryRequest, LocalLibrarySnapshot } from './LocalLibraryExplorer.tsx'

type Source = LocalLibraryRequest['source']
const sources: readonly Source[] = ['ollama', 'huggingface', 'strata']
type Catalogs = Partial<Record<Source, LocalLibrarySnapshot>>

function gib(bytes: number): string { return (bytes / 1024 ** 3).toFixed(1) + ' GiB' }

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
  const [benchmark, setBenchmark] = useState<PhoenixLocalBenchmark>()
  const [benchmarkPending, setBenchmarkPending] = useState(false)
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
        const [host, ...results] = await Promise.allSettled([
          Promise.resolve().then(() => localModel.state()),
          ...sources.map(source => Promise.resolve().then(() => {
            if (!localModel.searchLibrary) throw new Error('Discovery unavailable')
            return localModel.searchLibrary({ source, query: '', sort: 'recent' })
          })),
        ] as const)
        if (!active || refreshRef.current !== generation) return
        if (host.status === 'fulfilled') {
          setSnapshot(host.value)
          setHostFailed(false)
        } else setHostFailed(true)
        const next: Catalogs = {}
        const errors: Source[] = []
        sources.forEach((source, index) => {
          const entry = results[index]
          if (entry?.status === 'fulfilled') next[source] = entry.value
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
  const diagnostics = snapshot?.optimizationDiagnostics
  const pass = diagnostics?.lastNativePass
  const runBenchmark = async (): Promise<void> => {
    if (!snapshot || !localModel.benchmark || benchmarkPending || hostFailed || snapshot.phase !== 'running') return
    const modelId = snapshot.selectedModelId
    setBenchmarkPending(true)
    setBenchmark(undefined)
    try { setBenchmark(await localModel.benchmark(modelId)) }
    catch { setBenchmark({ modelId, status: 'failed' }) }
    finally { setBenchmarkPending(false) }
  }
  return <section aria-label={t('optimizationNav')}>
    <h2>{t('optimizationNav')}</h2>
    <p>{t('optimizationIntro')}</p>
    <button type="button" disabled={pending} onClick={() => { setRevision(value => value + 1) }}>{t('studioRefresh')}</button>
    <label><input type="checkbox" checked={automatic} onChange={(event) => { setAutomatic(event.target.checked) }} /> {t('optimizationAuto')}</label>
    {pending && <p role="status">{t('optimizationPending')}</p>}
    <h3>{t('optimizationHardware')}</h3>
    {diagnostics !== undefined && !hostFailed ? <dl>
      <dt>{t('optimizationCpuThreads')}</dt><dd>{diagnostics.cpuThreads.toLocaleString()}</dd>
      <dt>{t('optimizationRam')}</dt><dd>{gib(diagnostics.freeRamBytes)} / {gib(diagnostics.totalRamBytes)}</dd>
      <dt>{t('optimizationObserved')}</dt><dd>{new Date(diagnostics.observedAtMs).toLocaleString()}</dd>
    </dl> : <p>{t('optimizationMeasurementUnavailable')}</p>}
    {diagnostics !== undefined && !hostFailed && <section aria-label={t('optimizationGpuMemory')}>
      <h4>{t('optimizationGpuMemory')}</h4>
      {diagnostics.gpuDevices === undefined || diagnostics.gpuDevices.length === 0
        ? <p>{t('optimizationMeasurementUnavailable')}</p>
        : diagnostics.gpuDevices.map(device => <p key={device.index}>GPU {device.index}: {gib(device.freeVramBytes)} / {gib(device.totalVramBytes)}</p>)}
    </section>}
    <h3>{t('optimizationLastPass')}</h3>
    {pass !== undefined && !hostFailed ? <dl>
      <dt>{t('optimizationObserved')}</dt><dd>{new Date(pass.observedAtMs).toLocaleString()}</dd>
      <dt>TTFT</dt><dd>{pass.ttftMs === undefined ? '—' : pass.ttftMs.toFixed(1) + ' ms'}</dd>
      <dt>{t('optimizationFirstGenerated')}</dt><dd>{pass.firstGeneratedMs === undefined ? '—' : pass.firstGeneratedMs.toFixed(1) + ' ms'}</dd>
      <dt>{t('optimizationLoad')}</dt><dd>{pass.loadMs === undefined ? '—' : pass.loadMs.toFixed(1) + ' ms'}</dd>
      <dt>Prefill</dt><dd>{pass.prefillMs === undefined ? '—' : pass.prefillMs.toFixed(1) + ' ms'}</dd>
      <dt>{t('optimizationDecode')}</dt><dd>{pass.decodeTokensPerSecond === undefined ? '—' : pass.decodeTokensPerSecond.toFixed(1) + ' tok/s'}</dd>
    </dl> : <p>{t('optimizationMeasurementUnavailable')}</p>}
    <h3>{t('optimizationBenchmark')}</h3>
    <p>{t('optimizationBenchmarkNote')}</p>
    <button type="button" disabled={!localModel.benchmark || benchmarkPending || hostFailed || snapshot?.phase !== 'running'}
      onClick={() => { void runBenchmark() }}>{t(benchmarkPending ? 'optimizationPending' : 'optimizationRunBenchmark')}</button>
    {benchmark?.modelId === snapshot?.selectedModelId && benchmark !== undefined && <p role="status">
      {t(benchmark.status === 'completed' ? 'optimizationBenchmarkDone' : benchmark.status === 'not-running' ? 'optimizationBenchmarkStopped' : 'optimizationBenchmarkFailed')}
      {benchmark.elapsedMs === undefined ? '' : ' · ' + String(benchmark.elapsedMs) + ' ms'}
      {benchmark.outputTokens === undefined ? '' : ' · ' + String(benchmark.outputTokens) + ' tokens'}
    </p>}
    <h3>{t('optimizationCatalog')}</h3>
    {hostFailed && <p role="status">{t('optimizationUnavailable')}</p>}
    {snapshot?.catalog.map(model => {
      const estimate = hostFailed ? undefined : diagnostics?.managedCpuEstimates?.find(item => item.modelId === model.id)
      return <article key={model.id}>
      <strong>{model.displayName}</strong>
      <p>{model.backend ?? '—'} · {model.parameterSize ?? '—'} · {model.quantization ?? '—'}</p>
      <p>{t('studioAllocated')}: {model.contextWindow.toLocaleString()} · {t('optimizationNoCertification')}</p>
      <p>{t('optimizationWeights')}: {gib(model.sizeBytes)}{model.residentVramBytes === undefined ? null : <> · {t('optimizationResidentVram')}: {gib(model.residentVramBytes)}</>}</p>
      {estimate === undefined ? <p>{t('optimizationCapacityUnknown')}</p> : <p>
        {t('optimizationCpuEstimate')}: {t(estimate.fits ? 'optimizationCpuFits' : 'optimizationCpuInsufficient')} · {estimate.contextTokens.toLocaleString()} · {gib(estimate.requiredBytes)}
      </p>}
    </article>})}
    <h3>{t('optimizationDiscovery')}</h3>
    {sources.map((source) => {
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
