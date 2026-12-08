import { useCallback, useEffect, useRef, useState } from 'react'
import type { HardwareInventorySnapshot } from './hardware-types.ts'
import type { PhoenixLocalModelSnapshot } from './PhoenixLocalPanel.tsx'
import type { PhoenixLocalKey } from './phoenix-local-locales.ts'
import styles from './PhoenixLocalPanel.module.css'

interface HardwarePanelProps {
  readHardware: () => Promise<HardwareInventorySnapshot>
  readRuntime: () => Promise<PhoenixLocalModelSnapshot>
  t: (key: PhoenixLocalKey) => string
}

/** Display independent hardware inventory and actual runtime calibration.
 * @param props - Read-only callbacks provided by the settings plugin.
 * @returns Hardware settings page.
 */
export function HardwarePanel({ readHardware, readRuntime, t }: HardwarePanelProps) {
  const [hardware, setHardware] = useState<HardwareInventorySnapshot>()
  const [runtime, setRuntime] = useState<PhoenixLocalModelSnapshot>()
  const [busy, setBusy] = useState(true)
  const generation = useRef(0)
  const refresh = useCallback(async () => {
    const request = ++generation.current
    setBusy(true)
    const [h, r] = await Promise.allSettled([readHardware(), readRuntime()])
    if (request !== generation.current) return
    setHardware(h.status === 'fulfilled' ? h.value : undefined)
    setRuntime(r.status === 'fulfilled' ? r.value : undefined)
    setBusy(false)
  }, [readHardware, readRuntime])
  useEffect(() => {
    void refresh()
    return () => { generation.current += 1 }
  }, [refresh])
  const selected = runtime?.catalog.find(model => model.id === runtime.selectedModelId)
  const calibration = runtime?.contextCalibration
  const unknown = t('hardwareUnknown')
  const bytes = (value: number | null | undefined): string => value == null ? unknown : (value / 1024 ** 3).toFixed(2) + ' GiB'
  const count = (value: number | undefined): string => value === undefined ? unknown : value.toLocaleString()
  const probe = calibration?.workingProbe
  return (
    <section className={styles.panel} aria-busy={busy}>
      <div className={styles.header}>
        <div><h2 className={styles.title}>{t('hardwareNav')}</h2><p className={styles.intro}>{t('hardwareIntro')}</p></div>
        <button type="button" className={styles.secondary} disabled={busy} onClick={() => { void refresh() }}>{t('hardwareRefresh')}</button>
      </div>
      {busy && <p role="status">{t('hardwareLoading')}</p>}
      <h3 className={styles.title}>{t('hardwareInventory')}</h3>
      {hardware === undefined ? (!busy && <p role="status">{t('hardwareFailure')}</p>) : (
        <dl className={styles.facts}>
          <div><dt>{t('hardwareCpu')}</dt><dd>{hardware.cpuModel ?? unknown}</dd></div>
          <div><dt>{t('hardwareCores')}</dt><dd>{hardware.logicalCores} / {hardware.availableParallelism}</dd></div>
          <div><dt>{t('hardwareRam')}</dt><dd>{bytes(hardware.freeRamBytes)} / {bytes(hardware.totalRamBytes)}</dd></div>
          <div><dt>{t('hardwareGpu')}</dt><dd>{hardware.gpuNames?.join(', ') || unknown}</dd></div>
          <div><dt>{t('hardwareDisk')}</dt><dd>{bytes(hardware.freeDiskBytes)} / {bytes(hardware.fixedDiskBytes)}</dd></div>
          <div><dt>{t('hardwareHost')}</dt><dd>{hardware.platform} · {hardware.architecture}</dd></div>
          <div><dt>{t('hardwareTime')}</dt><dd>{new Date(hardware.observedAt).toLocaleString()}</dd></div>
        </dl>
      )}
      <h3 className={styles.title}>{t('hardwareRuntime')}</h3>
      {runtime === undefined ? (!busy && <p role="status">{t('hardwareFailure')}</p>) : (
        <>
          <dl className={styles.facts}>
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
      <p className={styles.muted}>{t('hardwareLimits')}</p>
      <button type="button" className={styles.secondary} onClick={() => {
        window.dispatchEvent(new CustomEvent('phoenix:open-settings-section', { detail: 'models-local' }))
      }}>{t('hardwareModelSettings')}</button>
    </section>
  )
}
