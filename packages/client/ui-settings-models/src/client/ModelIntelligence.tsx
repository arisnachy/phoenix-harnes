import type { ReactNode } from 'react'
import type { HardwareInventorySnapshot } from './hardware-types.ts'
import type { PhoenixLocalKey } from './phoenix-local-locales.ts'
import { contextChoices, historicalDecodeMean, modelDecodeReference, modelHardwareFit, modelPlacementHint, modelRecommendation } from './model-intelligence.ts'
import type { ModelArchitectureFilter, ModelEvidence, ModelFilters, NativeDecodeSample, PlacementHint, Recommendation } from './model-intelligence.ts'
import styles from './PhoenixLocalPanel.module.css'

type Translate = (key: PhoenixLocalKey) => string
const recommendationKeys = {
  nativeShort: 'intelNativeShort', workingShort: 'intelWorkingShort', memoryPressure: 'intelMemoryPressure',
  candidate: 'intelCandidate', publishedCandidate: 'intelPublishedCandidate', review: 'intelReview',
} as const satisfies Record<Recommendation, PhoenixLocalKey>

/** Non-destructive filters, all disabled by default. */
export function ModelIntelligenceFilters({ value, onChange, target, hardware, t }: {
  value: ModelFilters
  onChange: (next: ModelFilters) => void
  target: number
  hardware: HardwareInventorySnapshot | undefined
  t: Translate
}): ReactNode {
  const architectures: readonly { value: ModelArchitectureFilter; label: string }[] = [
    { value: 'all', label: t('studioArchitectureAll') }, { value: 'moe', label: 'MoE' },
    { value: 'dense', label: t('studioArchitectureDense') }, { value: 'hybrid', label: t('intelHybrid') },
    { value: 'ternary', label: t('intelTernary') }, { value: 'unknown', label: t('studioArchitectureUnknown') },
  ]
  return <section className={styles['intelPanel']} aria-label={t('intelTitle')}>
    <div className={styles['studioHeader']}><strong>{t('intelTitle')}</strong><span className={styles['badge']}>{target.toLocaleString()} tokens</span></div>
    <p className={styles['muted']}>{t('intelTargetHint')}</p>
    <div className={styles['studioSearch']}>
      <label className={styles['field']}><span className={styles['label']}>{t('intelContextFilter')}</span>
        <select value={value.minimum} onChange={(event) => {
          const minimum = Number(event.currentTarget.value)
          if (contextChoices.some(choice => choice === minimum)) onChange({ ...value, minimum })
        }}>{contextChoices.map(choice => <option key={choice} value={choice}>{choice === 0 ? t('intelAllContexts') : choice === 1048576 ? '1M+' : String(choice / 1024) + 'K+'}</option>)}</select>
      </label>
      <label className={styles['field']}><span className={styles['label']}>{t('studioArchitecture')}</span>
        <select value={value.architecture} onChange={(event) => {
          const architecture = architectures.find(choice => choice.value === event.currentTarget.value)?.value
          if (architecture !== undefined) onChange({ ...value, architecture })
        }}>{architectures.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select>
      </label>
    </div>
    <div className={styles['intelChecks']}>
      <label><input type="checkbox" checked={value.tools} onChange={(event) => { onChange({ ...value, tools: event.currentTarget.checked }) }} /> {t('intelToolsFilter')}</label>
      <label><input type="checkbox" checked={value.hardware} disabled={hardware === undefined} onChange={(event) => { onChange({ ...value, hardware: event.currentTarget.checked }) }} /> {t('intelHardwareFilter')}</label>
      <label><input type="checkbox" checked={value.ranked} onChange={(event) => { onChange({ ...value, ranked: event.currentTarget.checked }) }} /> {t('intelRank')}</label>
    </div>
    <p className={styles['muted']}>{hardware === undefined ? t('intelHardwareUnknown') : t('intelDetectedRam').replace('{ram}', (hardware.totalRamBytes / 1024 ** 3).toFixed(1))} · {hardware?.nvidiaGpus?.map(gpu => 'VRAM ' + (gpu.freeVramBytes / 1024 ** 3).toFixed(1) + '/' + (gpu.totalVramBytes / 1024 ** 3).toFixed(1) + ' GiB').join(' · ')} · {t('intelFilterHint')}</p>
  </section>
}

const placementKeys = { gpuWeights: 'intelGpuWeights', hybridWeights: 'intelHybridWeights',
  cpuWeights: 'intelCpuWeights', unknown: 'intelPlacementUnknown' } as const satisfies Record<PlacementHint, PhoenixLocalKey>

/** Explain the evidence on the exact row before the user selects or installs it. */
export function ModelIntelligenceSummary({ evidence, target, hardware, t, nativeSamples = [] }: {
  evidence: ModelEvidence
  target: number
  hardware: HardwareInventorySnapshot | undefined
  t: Translate
  nativeSamples?: readonly NativeDecodeSample[]
}): ReactNode {
  const recommendation = modelRecommendation(evidence, target, hardware)
  const fit = modelHardwareFit(evidence, hardware)
  const placement = modelPlacementHint(evidence, hardware)
  const reference = modelDecodeReference(evidence, hardware)
  const history = historicalDecodeMean(evidence.modelId, nativeSamples)
  return <span className={styles['intelSummary']} data-recommendation={recommendation}>
    <span>{t('intelNative')}: {evidence.native?.toLocaleString() ?? t('studioUnknown')}{evidence.contextSource === 'publisher' ? ' (' + t('intelPublisher') + ')' : ''}</span>
    <span>{t('studioArchitecture')}: {evidence.architectures?.map(value => value === 'moe' ? 'MoE' : value === 'dense' ? t('studioArchitectureDense') : value === 'hybrid' ? t('intelHybrid') : t('intelTernary')).join(' · ') || t('studioArchitectureUnknown')}</span>
    {evidence.operational !== undefined && <span>{t('studioAllocated')}: {evidence.operational.toLocaleString()}</span>}
    {evidence.resident !== undefined && <span>{t('hardwareResident')}: {evidence.resident.toLocaleString()}</span>}
    <span>{t(evidence.tools === true ? 'intelToolsReported' : 'intelToolsUnknown')} · {t(fit === 'estimated' ? 'intelRamEstimated' : fit === 'pressure' ? 'intelRamPressure' : 'intelHardwareUnknown')}</span>
    <span>{t(placementKeys[placement])}{evidence.weightsBytes === undefined ? '' : ' · ' + (evidence.weightsBytes / 1024 ** 3).toFixed(1) + ' GiB'}</span>
    {history !== undefined && <span>{t('intelHistoricalSpeed')}: {history.mean.toLocaleString(undefined, { maximumFractionDigits: 1 })} tok/s · n={history.count}</span>}
    {reference !== undefined
      ? <span>{t('intelExternalSpeed')}: {(reference.samples.reduce((sum, value) => sum + value, 0) / reference.samples.length).toLocaleString(undefined, { maximumFractionDigits: 1 })} tok/s · n={reference.samples.length} · {reference.setup} · <a href={reference.source} target="_blank" rel="noopener noreferrer">{t('studioDetails')}</a></span>
      : history === undefined && <span>{t('intelSpeedUnknown')}</span>}
    <span className={styles['intelStatus']}>{t(recommendationKeys[recommendation])}</span>
  </span>
}
