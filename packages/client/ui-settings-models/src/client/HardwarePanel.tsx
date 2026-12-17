import { useCallback, useEffect, useRef, useState } from 'react'
import type { HardwareInventorySnapshot } from './hardware-types.ts'
import type { PhoenixUpdateSnapshot, TokenTelemetrySnapshot } from '@phoenix-ai/dsh-api-remotes/client'
import { buildPerformanceReport, downloadPerformanceReport } from './performance-export.ts'
import type { PhoenixLocalModelSnapshot } from './PhoenixLocalPanel.tsx'
import type { PhoenixLocalKey } from './phoenix-local-locales.ts'
import styles from './PhoenixLocalPanel.module.css'

interface HardwarePanelProps {
  readHardware: () => Promise<HardwareInventorySnapshot>
  readRuntime: () => Promise<PhoenixLocalModelSnapshot>
  readTelemetry?: () => Promise<TokenTelemetrySnapshot>
  readUpdate?: () => Promise<PhoenixUpdateSnapshot>
  t: (key: PhoenixLocalKey) => string
}

/** Display independent hardware inventory and actual runtime calibration.
 * @param props - Read-only callbacks provided by the settings plugin.
 * @returns Hardware settings page.
 */
export function HardwarePanel({ readHardware, readRuntime, readTelemetry, readUpdate, t }: HardwarePanelProps) {
  const [hardware, setHardware] = useState<HardwareInventorySnapshot>()
  const [runtime, setRuntime] = useState<PhoenixLocalModelSnapshot>()
  const [telemetry, setTelemetry] = useState<TokenTelemetrySnapshot>()
  const [update, setUpdate] = useState<PhoenixUpdateSnapshot>()
  const [diagnosticReadError, setDiagnosticReadError] = useState(false)
  const [downloadError, setDownloadError] = useState(false)
  const [busy, setBusy] = useState(true)
  const generation = useRef(0)
  const inFlight = useRef(false)
  const refresh = useCallback(async () => {
    if (inFlight.current) return
    inFlight.current = true
    const request = ++generation.current
    setBusy(true)
    const [h, r, history, version] = await Promise.allSettled([
      readHardware(), readRuntime(), readTelemetry?.(), readUpdate?.(),
    ])
    if (request !== generation.current) return
    setHardware(h.status === 'fulfilled' ? h.value : undefined)
    setRuntime(r.status === 'fulfilled' ? r.value : undefined)
    if (history.status === 'fulfilled') setTelemetry(history.value)
    setDiagnosticReadError(history.status === 'rejected')
    setUpdate(version.status === 'fulfilled' ? version.value : undefined)
    inFlight.current = false
    setBusy(false)
  }, [readHardware, readRuntime, readTelemetry, readUpdate])
  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void refresh()
    }, 30_000)
    return () => { window.clearInterval(timer); generation.current += 1; inFlight.current = false }
  }, [refresh])
  const selected = runtime?.catalog.find(model => model.id === runtime.selectedModelId)
  const calibration = runtime?.contextCalibration
  const unknown = t('hardwareUnknown')
  const bytes = (value: number | null | undefined): string => value == null ? unknown : (value / 1024 ** 3).toFixed(2) + ' GiB'
  const count = (value: number | undefined): string => value === undefined ? unknown : value.toLocaleString()
  const probe = calibration?.workingProbe
  const metrics = runtime?.lastNativePass
  const metric = (key: string, suffix: string): string => {
    const value = metrics?.[key]
    return value === undefined || !Number.isFinite(value) ? unknown : value.toLocaleString(undefined, { maximumFractionDigits: 2 }) + suffix
  }
  const backendCount = (backend: 'ollama' | 'llama-server' | 'strata' | 'rustingstrata'): string =>
    runtime === undefined ? unknown : count(runtime.catalog.filter(model =>
      model.backend === backend && (backend === 'rustingstrata'
        ? runtime.rustingStrataInstalledModelIds?.includes(model.id) === true : runtime.installedModelIds.includes(model.id))).length)
  const localRecords = telemetry?.records.filter(record => record.provider === 'phoenix-local') ?? []
  const nativeRecords = telemetry?.nativeRequests ?? []
  const observed = (value: number | undefined): string => value === undefined || !Number.isFinite(value)
    ? unknown : value.toLocaleString(undefined, { maximumFractionDigits: 2 })
  const exportDiagnostics = (format: 'json' | 'csv'): void => {
    if (telemetry === undefined) return
    setDownloadError(false)
    try {
      downloadPerformanceReport(buildPerformanceReport(telemetry, hardware, runtime, update), format)
    } catch {
      setDownloadError(true)
    }
  }
  const openSettings = (id: string): void => {
    window.dispatchEvent(new CustomEvent('phoenix:open-settings-section', { detail: id }))
  }
  const capacityMeter = (label: string, free: number | null | undefined, total: number | null | undefined) => {
    if (free == null || total == null || !Number.isFinite(free) || !Number.isFinite(total) || total <= 0
      || free < 0 || free > total) return null
    return <meter className={styles.hardwareMeter} aria-label={label} min={0} max={total} value={free} />
  }
  return (
    <section className={`${styles.panel} ${styles.hardwarePanel}`} aria-busy={busy}>
      <div className={styles.hardwareHeader}>
        <div><h2 className={styles.hardwareTitle}>{t('hardwareNav')}</h2><p className={styles.intro}>{t('hardwareIntro')}</p></div>
        <button type="button" className={styles.secondary} disabled={busy} onClick={() => { void refresh() }}>{t('hardwareRefresh')}</button>
      </div>
      {busy && <p className={styles.hardwareLoading} role="status">{t('hardwareLoading')}</p>}
      <section className={styles.hardwareSection}>
        <h3 className={styles.hardwareHeading}><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7h18v10H3z M7 3v4m5-4v4m5-4v4M7 17v4m5-4v4m5-4v4M7 11h10v2H7z" /></svg>{t('hardwareInventory')}</h3>
        {hardware === undefined ? (!busy && <p role="status">{t('hardwareFailure')}</p>) : (
          <dl className={styles.hardwareFacts}>
            <div><dt>{t('hardwareCpu')}</dt><dd>{hardware.cpuModel ?? unknown}</dd></div>
            <div><dt>{t('hardwareCores')}</dt><dd>{hardware.logicalCores} / {hardware.availableParallelism}</dd></div>
            <div><dt>{t('hardwareRam')}</dt><dd>{bytes(hardware.freeRamBytes)} / {bytes(hardware.totalRamBytes)}{capacityMeter(t('hardwareRam'), hardware.freeRamBytes, hardware.totalRamBytes)}</dd></div>
            <div><dt>{t('hardwareGpu')}</dt><dd>{hardware.gpuNames?.join(', ') || unknown}</dd></div>
            <div><dt>{t('hardwareDisk')}</dt><dd>{bytes(hardware.freeDiskBytes)} / {bytes(hardware.fixedDiskBytes)}{capacityMeter(t('hardwareDisk'), hardware.freeDiskBytes, hardware.fixedDiskBytes)}</dd></div>
            <div><dt>{t('hardwareHost')}</dt><dd>{hardware.platform} · {hardware.architecture}</dd></div>
            <div><dt>{t('hardwareTime')}</dt><dd>{new Date(hardware.observedAt).toLocaleString()}</dd></div>
          </dl>
        )}
      </section>
      <section className={styles.hardwareSection}>
        <h3 className={styles.hardwareHeading}><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3 5h18v13H3z M7 9h10v5H7z M7 18v3m5-3v3m5-3v3" /></svg>{t('hardwareDedicatedVram')}</h3>
        {hardware?.nvidiaGpus == null ? <p>{unknown}</p> : (
          <dl className={styles.hardwareFacts}>
            {hardware.nvidiaGpus.map(gpu => (
              <div key={gpu.index}>
                <dt>NVIDIA GPU {gpu.index} · {t('hardwareFreeTotal')}</dt>
                <dd>{bytes(gpu.freeVramBytes)} / {bytes(gpu.totalVramBytes)}{capacityMeter(`NVIDIA GPU ${gpu.index} · ${t('hardwareFreeTotal')}`, gpu.freeVramBytes, gpu.totalVramBytes)}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>
      <section className={styles.hardwareSection}>
        <h3 className={styles.hardwareHeading}><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M13 2 4 14h7l-1 8 10-12h-7z" /></svg>{t('hardwareAccelerators')}</h3>
        <dl className={styles.hardwareFacts}>
          <div data-policy={hardware?.ollamaDevicePolicy}><dt>{t('hardwareGpuPolicy')}</dt><dd>{hardware?.ollamaDevicePolicy === undefined ? unknown : t(hardware.ollamaDevicePolicy === 'cpu-only' ? 'hardwareCpuOnly' : 'hardwareBackendAuto')}</dd></div>
          <div><dt>{t('hardwareGpuResidencyStatus')}</dt><dd>{selected?.backend !== 'ollama' || selected.residentVramBytes === undefined || (selected.residentBytes ?? 0) <= 0 ? unknown : t(selected.residentVramBytes > 0 ? 'hardwareGpuResident' : 'hardwareCpuResident')}</dd></div>
          <div><dt>{t('hardwareActiveRequests')}</dt><dd>{count(runtime?.activeRequests)}</dd></div>
        </dl>
        <p className={styles.muted}>{t('hardwareAcceleratorHint')}</p>
      </section>
      <section className={styles.hardwareSection}>
        <h3 className={styles.hardwareHeading}><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M4 4h16v6H4z M4 14h16v6H4z M7 7h.01M7 17h.01M11 7h6m-6 10h6" /></svg>{t('intelEngines')}</h3>
        <p className={styles.muted}>{t('intelEngineHint')}</p>
        <dl className={styles.hardwareFacts}>
          <div><dt>Ollama · {t('intelLinked')}</dt><dd>{backendCount('ollama')}</dd></div>
          <div><dt>llama.cpp · {t('intelLinked')}</dt><dd>{backendCount('llama-server')}</dd></div>
          <div><dt>Strata · {t('intelLinked')}</dt><dd>{backendCount('strata')}</dd></div>
          <div><dt>RustingStrata · {t('intelLinked')}</dt><dd>{backendCount('rustingstrata')}</dd></div>
          <div><dt>{t('intelCloud')}</dt><dd>{unknown}</dd></div>
          <div><dt>{t('intelSelectedBackend')}</dt><dd>{selected?.backend === 'llama-server' ? 'llama.cpp' : selected?.backend ?? unknown}</dd></div>
        </dl>
      </section>
      <section className={styles.hardwareSection}>
        <h3 className={styles.hardwareHeading}><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3 3 8l9 5 9-5-9-5z M3 12l9 5 9-5M3 16l9 5 9-5" /></svg>{t('hardwareRuntime')}</h3>
        {runtime === undefined ? (!busy && <p role="status">{t('hardwareFailure')}</p>) : (
          <>
            <dl className={styles.hardwareFacts}>
              <div><dt>{t('hardwareSelected')}</dt><dd>{selected?.displayName ?? unknown}</dd></div>
              <div><dt>{t('hardwareResident')}</dt><dd>{count(selected?.residentContextWindow)}</dd></div>
              <div><dt>{t('hardwareAllocation')}</dt><dd>{count(calibration?.maxAllocated)}</dd></div>
              <div><dt>{t('hardwareSafe')}</dt><dd>{count(calibration?.safeContext)}</dd></div>
              <div><dt>{t('hardwareFunctional')}</dt><dd>{probe === undefined ? unknown : t(probe.status === 'passed' ? 'hardwarePassed' : probe.status === 'failed' ? 'hardwareFailed' : 'hardwareDeferred') + ' · ' + count(probe.context)}</dd></div>
              {selected?.residentBytes !== undefined && selected.residentVramBytes !== undefined && (
                <div><dt>{t('hardwareResidency')}</dt><dd>{bytes(Math.max(0, selected.residentBytes - selected.residentVramBytes))} / {bytes(selected.residentVramBytes)}</dd></div>
              )}
              {calibration !== undefined && <div><dt>{t('hardwareTime')}</dt><dd>{new Date(calibration.checkedAt).toLocaleString()}</dd></div>}
            </dl>
            {runtime.calibratingContext === true ? <p role="status">{t('hardwareCalibrating')}</p> : calibration === undefined && <p>{t('hardwareNoProfile')}</p>}
          </>
        )}
      </section>
      <section className={styles.hardwareSection}>
        <h3 className={styles.hardwareHeading}><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3 19V5m0 14h18M6 15l4-5 4 3 6-7" /></svg>{t('hardwarePerformance')}</h3>
        <p className={styles.muted}>{t('hardwarePerformanceHint')}</p>
        {metrics === undefined ? <p>{unknown}</p> : (
          <dl className={styles.hardwareFacts}>
            <div><dt>{t('hardwareFirstVisible')}</dt><dd>{metric('firstVisibleMs', ' ms')}</dd></div>
            <div><dt>{t('hardwareDecodeRate')}</dt><dd>{metric('decodeTokensPerSecond', ' tok/s')}</dd></div>
            <div><dt>{t('hardwareLoad')}</dt><dd>{metric('loadMs', ' ms')}</dd></div>
            <div><dt>{t('hardwarePrefill')}</dt><dd>{metric('prefillMs', ' ms')}</dd></div>
            <div><dt>{t('hardwareCached')}</dt><dd>{metric('cachedPromptTokens', ' tokens')}</dd></div>
            <div><dt>{t('hardwareInput')}</dt><dd>{metric('inputTokens', ' tokens')}</dd></div>
            <div><dt>{t('hardwareTime')}</dt><dd>{metrics['observedAtMs'] === undefined ? unknown : new Date(metrics['observedAtMs']).toLocaleString()}</dd></div>
          </dl>
        )}
        {calibration !== undefined && calibration.samples.length > 0 && (
          <details className={styles.hardwareDetails}>
            <summary>{t('hardwareSamples')} · {calibration.samples.length}</summary>
            <div className={styles.hardwareTable}><table>
              <thead><tr>
                <th scope="col">{t('hardwareSampleContext')}</th>
                <th scope="col">{t('hardwareSampleMemory')}</th>
                <th scope="col">{t('hardwareSampleVram')}</th>
                <th scope="col">{t('hardwareSampleFreeRam')}</th>
              </tr></thead>
              <tbody>{calibration.samples.map(sample => (
                <tr key={sample.context}>
                  <td>{count(sample.context)}</td><td>{bytes(sample.bytes)}</td>
                  <td>{bytes(sample.vramBytes)}</td><td>{bytes(sample.freeRam)}</td>
                </tr>
              ))}</tbody>
            </table></div>
          </details>
        )}
      </section>
      <section className={styles.hardwareSection}>
        <h3 className={styles.hardwareHeading}><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M9 3h6v6H9z M3 15h6v6H3z M15 15h6v6h-6z M12 9v3M6 15v-3h12v3" /></svg>{t('intelModules')}</h3>
        <p className={styles.muted}>{t('intelEvidence')}</p>
        <dl className={styles.hardwareFacts}>
          <div><dt>{t('intelCompiler')}</dt><dd>{unknown}</dd></div>
          <div><dt>{t('intelHotBrain')}</dt><dd>{metric('cachedPromptTokens', '')}</dd></div>
          <div><dt>{t('intelLightning')}</dt><dd>{metric('firstVisibleMs', '')}</dd></div>
          <div><dt>{t('intelTools')}</dt><dd>{calibration?.tools === undefined ? unknown : count(calibration.tools.maxTools) + ' · ' + t('intelSynthetic')}</dd></div>
          <div><dt>{t('intelAdaptive')}</dt><dd>{count(calibration?.safeContext)}</dd></div>
          <div><dt>{t('intelLab')}</dt><dd>{unknown}</dd></div>
          <div><dt>{t('intelGate')}</dt><dd>{unknown}</dd></div>
        </dl>
      </section>
      <section className={styles.hardwareSection}>
        <h3 className={styles.hardwareHeading}>{t('diagnosticTitle')}</h3>
        <p className={styles.muted}>{t('diagnosticPrivacy')}</p>
        {diagnosticReadError && <p role="status">{t('diagnosticReadError')}</p>}
        {telemetry?.enabled === false && <p role="status">{t('diagnosticDisabled')}</p>}
        {telemetry !== undefined ? (
          <>
            <dl className={styles.hardwareFacts}>
              <div><dt>{t('diagnosticRequests')}</dt><dd>{localRecords.length}</dd></div>
              <div><dt>{t('diagnosticNative')}</dt><dd>{nativeRecords.length}</dd></div>
            </dl>
            {localRecords.length === 0 && nativeRecords.length === 0 && <p>{t('diagnosticEmpty')}</p>}
            {localRecords.length > 0 && <details className={styles.hardwareDetails}>
              <summary>{t('diagnosticRecent')}</summary>
              <div className={styles.hardwareTable}><table>
                <thead><tr>
                  <th scope="col">{t('hardwareTime')}</th><th scope="col">{t('hardwareSelected')}</th>
                  <th scope="col">{t('diagnosticTimings')}</th><th scope="col">{t('diagnosticCache')}</th>
                  <th scope="col">{t('diagnosticOutcome')}</th>
                </tr></thead>
                <tbody>{localRecords.slice(0, 12).map((record, index) => <tr key={index}>
                  <td>{new Date(record.at).toLocaleString()}</td><td>{record.model}</td>
                  <td>{observed(record.stepPreparationMs)} / {observed(record.requestBuildMs)} /{' '}
                    {observed(record.firstTextMs)} / {observed(record.streamMs)}</td>
                  <td>{observed(record.cacheReadTokens)} / {observed(record.inputTokens)}</td>
                  <td>{record.streamOutcome ?? t('diagnosticUnknown')}{record.failureCode === undefined ? '' : ' · ' + record.failureCode}</td>
                </tr>)}</tbody>
              </table></div>
            </details>}
            {nativeRecords.length > 0 && <details className={styles.hardwareDetails}>
              <summary>{t('diagnosticNative')} · {nativeRecords.length}</summary>
              <div className={styles.hardwareTable}><table>
                <thead><tr>
                  <th scope="col">{t('hardwareTime')}</th><th scope="col">{t('hardwareSelected')}</th>
                  <th scope="col">{t('diagnosticNativeTiming')}</th><th scope="col">{t('diagnosticNativeCache')}</th>
                </tr></thead>
                <tbody>{nativeRecords.slice(0, 12).map((record, index) => <tr key={index}>
                  <td>{new Date(record.at).toLocaleString()}</td><td>{record.model}</td>
                  <td>{observed(record.metrics['prefillMs'])} / {observed(record.metrics['loadMs'])}</td>
                  <td>{observed(record.metrics['cachedPromptTokens'])} / {observed(record.metrics['inputTokens'])}</td>
                </tr>)}</tbody>
              </table></div>
            </details>}
          </>
        ) : <p>{unknown}</p>}
        <div className={styles.hardwareActions}>
          <button type="button" className={styles.secondary} disabled={busy || telemetry === undefined}
            onClick={() => { exportDiagnostics('json') }}>{t('diagnosticJson')}</button>
          <button type="button" className={styles.secondary} disabled={busy || telemetry === undefined}
            onClick={() => { exportDiagnostics('csv') }}>{t('diagnosticCsv')}</button>
        </div>
        {downloadError && <p role="alert">{t('diagnosticExportError')}</p>}
      </section>
      <section className={styles.hardwareSection}>
        <h3 className={styles.hardwareHeading}><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3 4 6v6c0 4 3 7 8 9 5-2 8-5 8-9V6z M9 12l2 2 4-4" /></svg>{t('hardwareDiagnostic')}</h3>
        <p>{calibration?.stopReason === 'memory' ? t('hardwareMemoryConstraint')
          : calibration?.stopReason === 'other-resident' ? t('hardwareOtherResident')
            : calibration?.stopReason === 'native' ? t('hardwareNativeConstraint') : t('hardwareNoDiagnosis')}</p>
        <p className={styles.muted}>{t('hardwareLimits')}</p>
        <div className={styles.hardwareActions}>
          <button type="button" className={styles.secondary} onClick={() => { openSettings('models-local') }}>{t('hardwareModelSettings')}</button>
          <button type="button" className={styles.secondary} onClick={() => { openSettings('models') }}>{t('intelCloudSettings')}</button>
          <button type="button" className={styles.secondary} onClick={() => { openSettings('telemetry') }}>{t('intelTelemetry')}</button>
        </div>
      </section>
    </section>
  )
}
