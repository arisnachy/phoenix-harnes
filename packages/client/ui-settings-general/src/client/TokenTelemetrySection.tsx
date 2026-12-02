/** Live, locally collected token-usage dashboard inside Settings. */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { TokenTelemetrySnapshot } from '@phoenix-ai/dsh-api-remotes/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@phoenix-ai/dsh-client-ui-slots'
import type { SettingsKey } from './locales.ts'
import css from './TokenTelemetrySection.module.css'

/** Trusted Host-only snapshot and mutation methods. */
export interface TokenTelemetrySectionInjected {
  readTelemetry: () => Promise<TokenTelemetrySnapshot>
  setTelemetry: (enabled: boolean) => Promise<TokenTelemetrySnapshot>
  clearTelemetry: () => Promise<TokenTelemetrySnapshot>
}

export type TokenTelemetrySectionProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'settings'>
  & InjectFace<TokenTelemetrySectionInjected>

type Period = '5h' | '24h' | '7d'
type Contribution = {
  readonly key: SettingsKey
  readonly size: number
}

const COMPONENT_KEYS = [
  ['telemetry.system', 'systemChars'],
  ['telemetry.tools', 'schemaChars'],
  ['telemetry.human', 'humanChars'],
  ['telemetry.assistant', 'assistantChars'],
  ['telemetry.toolResults', 'toolResultChars'],
  ['telemetry.memory', 'runtimeContextChars'],
  ['telemetry.other', 'otherHistoryChars'],
] as const satisfies readonly (readonly [SettingsKey, keyof TokenTelemetrySnapshot['records'][number]])[]
const PERIOD_MS: Record<Period, number> = { '5h': 5 * 3_600_000, '24h': 24 * 3_600_000, '7d': 7 * 86_400_000 }

function number(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value)
}

/**
 * Show current provider usage and non-sensitive request composition in Settings.
 * @param props - Host-backed telemetry actions and the current Settings locale.
 * @returns A themed interactive dashboard without any model request.
 */
export function TokenTelemetrySection({
  t, readTelemetry, setTelemetry, clearTelemetry,
}: TokenTelemetrySectionProps): ReactNode {
  const [snapshot, setSnapshot] = useState<TokenTelemetrySnapshot | undefined>()
  const [period, setPeriod] = useState<Period>('5h')
  const [trainingFilter, setTrainingFilter] = useState('')
  const [trainingRun, setTrainingRun] = useState('')
  const [error, setError] = useState<string | undefined>()
  const operationId = useRef(0)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  const refresh = useCallback(async (): Promise<void> => {
    const request = operationId.current
    try {
      const data = await readTelemetry()
      if (request !== operationId.current) return
      setSnapshot(data)
      setNow(Date.now())
      setError(undefined)
    } catch (reason: unknown) {
      if (request !== operationId.current) return
      setError(reason instanceof Error ? reason.message : 'UNAVAILABLE')
    }
  }, [readTelemetry])

  useEffect(() => {
    void refresh()
    const interval = window.setInterval(() => { void refresh() }, 10_000)
    return () => { window.clearInterval(interval) }
  }, [refresh])

  const mutate = async (operation: () => Promise<TokenTelemetrySnapshot>): Promise<void> => {
    if (busy) return
    operationId.current += 1
    setBusy(true)
    try {
      setSnapshot(await operation())
      setNow(Date.now())
      setError(undefined)
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : 'UNAVAILABLE')
    } finally {
      setBusy(false)
    }
  }

  const selected = useMemo(() => (snapshot?.records ?? [])
    .filter(record => record.at >= now - PERIOD_MS[period] && record.at <= now + 60_000), [snapshot, period, now])
  const completed = selected.filter(record => record.inputTokens !== undefined)
  const inputTokens = completed.reduce((sum, record) => sum + (record.inputTokens ?? 0), 0)
  const outputTokens = completed.reduce((sum, record) => sum + (record.outputTokens ?? 0), 0)
  const cacheReported = completed.filter(record => record.cacheReadTokens !== undefined)
  const cacheTokens = cacheReported.reduce((sum, record) => sum + (record.cacheReadTokens ?? 0), 0)
  const prefixSamples = selected.filter(record => record.reusedSystemPrefixChars !== undefined)
  const systemChars = prefixSamples.reduce((sum, record) => sum + record.systemChars, 0)
  const reusedPrefixChars = prefixSamples.reduce((sum, record) => sum + (record.reusedSystemPrefixChars ?? 0), 0)
  const prefixReusePercent = systemChars > 0 ? number(reusedPrefixChars / systemChars * 100) : undefined
  const reasoningTokens = completed.reduce((sum, record) => sum + (record.reasoningTokens ?? 0), 0)
  const contributions: Contribution[] = COMPONENT_KEYS.map(([key, property]) => ({
    key, size: selected.reduce((sum, record) => sum + record[property], 0),
  })).sort((a, b) => b.size - a.size)
  const totalChars = contributions.reduce((sum, item) => sum + item.size, 0)
  const models = useMemo(() => {
    const grouped = new Map<string, { calls: number; input: number; output: number }>()
    for (const item of selected) {
      const key = [item.provider, item.model, item.reasoningEffort].filter(Boolean).join(' / ') || '—'
      const previous = grouped.get(key) ?? { calls: 0, input: 0, output: 0 }
      grouped.set(key, {
        calls: previous.calls + 1,
        input: previous.input + (item.inputTokens ?? 0),
        output: previous.output + (item.outputTokens ?? 0),
      })
    }
    return [...grouped.entries()].sort((a, b) =>
      b[1].input + b[1].output - a[1].input - a[1].output)
  }, [selected])

  const learning = (snapshot?.learning ?? []).filter(item => item.at >= now - PERIOD_MS[period] && item.at <= now + 60_000)
  const history = snapshot?.trainingHistory ?? []
  const trainingModels = [...new Map(history.filter(item => item.model !== undefined)
    .map(item => [item.configId ?? item.model ?? '', item.model ?? ''])).entries()]
  const filteredHistory = history.filter(item => trainingFilter === '' || (item.configId ?? item.model) === trainingFilter)
  const training = filteredHistory.find(item => item.runId === trainingRun)
    ?? filteredHistory[0] ?? (trainingFilter === '' ? snapshot?.training : undefined)
  const lossChange = training?.baselineLoss !== undefined && training.evalLoss !== undefined
    && training.baselineLoss > 0 ? 100 * (training.evalLoss - training.baselineLoss) / training.baselineLoss : undefined
  const trainingRate = training?.trainedTokens !== undefined && training.trainingSeconds !== undefined
    && training.trainingSeconds > 0 ? training.trainedTokens / training.trainingSeconds : undefined
  const curve = training?.curve ?? []
  const maxLoss = Math.max(0.000001, ...curve.map(point => point.loss))
  const bins = Array.from({ length: 10 }, (_, index) => {
    const start = now - PERIOD_MS[period] + PERIOD_MS[period] * index / 10
    const end = now - PERIOD_MS[period] + PERIOD_MS[period] * (index + 1) / 10
    return {
      start,
      requests: selected.filter(item => item.at >= start && (index === 9 ? item.at <= now + 60_000 : item.at < end)).length,
      writes: learning.filter(item => item.at >= start && (index === 9 ? item.at <= now + 60_000 : item.at < end)).length,
    }
  })
  const metric = (value: number | undefined): string => value === undefined ? '—'
    : new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 }).format(value)

  return (
    <section className={css.root} data-phoenix-telemetry="true" aria-label={t('telemetry.nav')}>
      <div className={css.heading}>
        <div>
          <h2>{t('telemetry.heading')}</h2>
          <p>{t('telemetry.description')}</p>
        </div>
        <button className={css.button} type="button" onClick={() => { void refresh() }}>
          {t('telemetry.refresh')}
        </button>
      </div>
      <div className={css.toolbar}>
        <label className={css.toggle}>
          <input
            type="checkbox"
            disabled={busy}
            checked={snapshot?.enabled ?? false}
            onChange={(event) => {
              const enabled = event.currentTarget.checked
              void mutate(() => setTelemetry(enabled))
            }}
          />
          <span>{t('telemetry.enabled')}</span>
        </label>
        <div className={css.periods} role="group" aria-label={t('telemetry.period')}>
          {(['5h', '24h', '7d'] as const).map(value => (
            <button
              key={value}
              type="button"
              className={period === value ? css.active : css.period}
              aria-pressed={period === value}
              onClick={() => { setPeriod(value) }}
            >{value}</button>
          ))}
        </div>
      </div>
      {error !== undefined ? (
        <div className={css.notice} role="alert">
          <p>{error === 'TELEMETRY_HOST_UPDATE_REQUIRED'
            ? t('telemetry.hostUnavailable')
            : t('telemetry.error')}</p>
          <code>{error.replace(/[^a-zA-Z0-9_.:-]/gu, '').slice(0, 64)}</code>
        </div>
      ) : null}
      {snapshot?.enabled === false ? <p className={css.notice}>{t('telemetry.disabled')}</p> : null}
      <div className={css.stats}>
        {([
          [t('telemetry.input'), completed.length > 0 ? number(inputTokens) : '—'],
          [t('telemetry.output'), completed.length > 0 ? number(outputTokens) : '—'],
          [t('telemetry.cache'), cacheReported.length > 0 ? number(cacheTokens) : '—'],
          [t('telemetry.reasoning'),
            completed.some(record => record.reasoningTokens !== undefined) ? number(reasoningTokens) : '—'],
        ] as const).map(([label, amount]) => (
          <div className={css.stat} key={label}>
            <span>{label}</span>
            <strong>{amount}</strong>
          </div>
        ))}
      </div>
      <p className={css.note}>{t('telemetry.actualNote')}</p>
      <div className={css.panel}>
        <h3>{t('telemetry.trend')}</h3>
        {bins.map(bin => (
          <div className={css.breakdownRow} key={bin.start}>
            <div className={css.rowLabel}><span>{new Date(bin.start).toLocaleString()}</span><span>{bin.requests} {t('telemetry.requests')}</span></div>
            <div className={css.track}><div className={css.fill} style={{ width: `${100 * bin.requests / Math.max(1, ...bins.map(value => value.requests))}%` }} /></div>
          </div>
        ))}
      </div>
      <div className={css.panel}>
        <h3>{t('telemetry.learningHeading')}</h3>
        <div className={css.stats}>
          {([
            ['telemetry.learnRecorded', learning.filter(item => item.action === 'recorded').length],
            ['telemetry.learnReinforced', learning.filter(item => item.action === 'reinforced').length],
            ['telemetry.learnProcedural', learning.filter(item => item.procedural).length],
          ] as const).map(([label, value]) => (
            <div className={css.stat} key={label}><span>{t(label)}</span><strong>{snapshot?.learning === undefined ? '—' : number(value)}</strong></div>
          ))}
        </div>
        {learning.length > 0 ? bins.map(bin => (
          <div className={css.breakdownRow} key={bin.start}>
            <div className={css.rowLabel}><span>{new Date(bin.start).toLocaleString()}</span><span>{bin.writes}</span></div>
            <div className={css.track}><div className={css.fill} style={{ width: `${100 * bin.writes / Math.max(1, ...bins.map(value => value.writes))}%` }} /></div>
          </div>
        )) : null}
        <p className={css.note}>{t('telemetry.learnNote')}</p>
      </div>
      {snapshot?.nvidia !== undefined && snapshot.enabled ? (
        <div className={css.panel}>
          <h3>{t('telemetry.nvidiaHeading')}</h3>
          <div className={css.stats}>
            <div className={css.stat}><span>{t('telemetry.nvidiaCatalog')}</span><strong>{snapshot.nvidia.catalogCount === undefined ? '—' : number(snapshot.nvidia.catalogCount)}</strong></div>
            <div className={css.stat}><span>{t('telemetry.nvidiaLatency')}</span><strong>{snapshot.nvidia.elapsedMs === undefined ? '—' : number(snapshot.nvidia.elapsedMs) + ' ms'}</strong></div>
          </div>
          <p className={css.note}>{t('telemetry.nvidiaCatalog')}: {snapshot.nvidia.catalogAt === undefined ? '—' : new Date(snapshot.nvidia.catalogAt).toLocaleString()}</p>
          <p className={css.note}>{t('telemetry.lastReport')}: {snapshot.nvidia.receiptAt === undefined ? '—' : new Date(snapshot.nvidia.receiptAt).toLocaleString()} · {snapshot.nvidia.operation ?? '—'}</p>
          <p className={css.note}>{t('telemetry.nvidiaNote')}</p>
        </div>
      ) : null}
      <div className={css.panel}>
        <h3>{t('telemetry.trainingHeading')}</h3>
        {history.length > 0 ? (
          <div className={css.toolbar}>
            <label>{t('telemetry.trainingModel')}{' '}
              <select value={trainingFilter} onChange={event => { setTrainingFilter(event.currentTarget.value); setTrainingRun('') }}>
                <option value="">{t('telemetry.trainingAll')}</option>
                {trainingModels.map(([id, label]) => <option key={id} value={id}>{label} · {id.slice(0, 8)}</option>)}
              </select>
            </label>
            <label>{t('telemetry.trainingHistory')}{' '}
              <select value={training?.runId ?? ''} onChange={event => { setTrainingRun(event.currentTarget.value) }}>
                {filteredHistory.map(item => <option key={item.runId} value={item.runId}>{item.model ?? '—'} · {new Date(item.at).toLocaleString()}</option>)}
              </select>
            </label>
          </div>
        ) : null}
        {training === undefined ? <p className={css.notice}>{t('telemetry.trainingEmpty')}</p> : (
          <>
            <p className={css.diagnosis}>{t(training.state === 'completed' ? 'telemetry.trainingCompleted' : training.state === 'failed' ? 'telemetry.trainingFailed' : 'telemetry.trainingRunning')} · {t('telemetry.lastReport')}: {new Date(training.at).toLocaleString()}</p>
            <div className={css.rowLabel}><span>{t('telemetry.trainingProgress')}</span><span>{training.step}/{training.totalSteps}</span></div>
            <div className={css.track}><div className={css.fill} style={{ width: `${training.totalSteps > 0 ? 100 * training.step / training.totalSteps : 0}%` }} /></div>
            <div className={css.stats}>
              {([
                ['telemetry.trainingLoss', training.loss],
                ['telemetry.trainingBaseline', training.baselineLoss],
                ['telemetry.trainingEval', training.evalLoss],
                ['telemetry.trainingVram', training.peakVramMiB],
                ['telemetry.trainingExamples', training.trainedExamples],
                ['telemetry.trainingTokens', training.trainedTokens],
                ['telemetry.trainingRate', trainingRate],
                ['telemetry.trainingDuration', training.trainingSeconds],
                ['telemetry.trainingEvalExamples', training.evalExamples],
                ['telemetry.trainingParameters', training.trainableParameters],
              ] as const).map(([label, value]) => (
                <div className={css.stat} key={label}><span>{t(label)}</span><strong>{metric(value)}</strong></div>
              ))}
            </div>
            {lossChange !== undefined ? <p className={css.note}>{t('telemetry.trainingDelta')}: {metric(lossChange)}%</p> : null}
            <p className={css.note}>{t('telemetry.trainingDeltaNote')}</p>
            {training.contractCases !== undefined ? (
              <>
                <div className={css.stats}>
                  <div className={css.stat}><span>{t('telemetry.contractBase')}</span><strong>{training.baselineContractPass ?? '—'} / {training.contractCases}</strong></div>
                  <div className={css.stat}><span>{t('telemetry.contractCandidate')}</span><strong>{training.candidateContractPass ?? '—'} / {training.contractCases}</strong></div>
                </div>
                <p className={css.note}>{t('telemetry.contractNote')}</p>
              </>
            ) : null}
            {training.model !== undefined ? <p className={css.note}>{t('telemetry.trainingModel')}: {training.model} · {t('telemetry.trainingBackend')}: {training.backend ?? '—'} · {t('telemetry.trainingConfig')}: {training.configId?.slice(0, 12) ?? '—'}</p> : null}
            {curve.length > 0 ? (
              <div>
                <h4>{t('telemetry.trainingCurve')}</h4>
                <svg viewBox="0 0 320 100" width="100%" height="100" role="img" aria-label={t('telemetry.trainingCurve')}>
                  <polyline fill="none" stroke="currentColor" strokeWidth="1.5" points={curve.map(point => `${10 + 300 * point.step / Math.max(1, training.totalSteps)},${90 - 80 * point.loss / maxLoss}`).join(' ')} />
                  {curve.map((point, index) => <circle key={index} cx={10 + 300 * point.step / Math.max(1, training.totalSteps)} cy={90 - 80 * point.loss / maxLoss} r="2" fill="currentColor"><title>{point.step}: {metric(point.loss)}</title></circle>)}
                </svg>
                <p className={css.note}>{curve[0]?.step} – {curve[curve.length - 1]?.step} / {training.totalSteps}</p>
              </div>
            ) : null}
          </>
        )}
      </div>
      <div className={css.panel}>
        <h3>{t('telemetry.cachePrefix')}</h3>
        <p className={css.diagnosis}>
          {prefixReusePercent === undefined ? t('telemetry.cachePrefixPending')
            : `${prefixReusePercent}% ${t('telemetry.cachePrefixReused')}`}
        </p>
        <p className={css.note}>{t('telemetry.cachePrefixExplainer')}</p>
        {completed.length > 0 && cacheReported.length === 0
          ? <p className={css.notice}>{t('telemetry.cacheUnknown')}</p>
          : null}
      </div>
      <div className={css.panel}>
        <h3>{t('telemetry.breakdown')}</h3>
        {selected.length === 0 ? <p className={css.notice}>{t('telemetry.empty')}</p> : (
          <>
            {contributions.map(item => (
              <div className={css.breakdownRow} key={item.key}>
                <div className={css.rowLabel}>
                  <span>{t(item.key)}</span>
                  <span>{totalChars > 0 ? number(item.size / totalChars * 100) : '0'}%</span>
                </div>
                <div className={css.track}>
                  <div className={css.fill} style={{ width: `${totalChars > 0 ? item.size / totalChars * 100 : 0}%` }} />
                </div>
              </div>
            ))}
            <p className={css.note}>{t('telemetry.estimateNote')}</p>
            <p className={css.diagnosis} role="status">
              {t('telemetry.top')}: {contributions[0] === undefined ? '—' : t(contributions[0].key)}
            </p>
          </>
        )}
      </div>
      <div className={css.panel}>
        <h3>{t('telemetry.models')}</h3>
        {models.length === 0 ? <p className={css.notice}>{t('telemetry.empty')}</p> : (
          <div className={css.modelList}>
            {models.map(([model, usage]) => (
              <div className={css.model} key={model}>
                <strong>{model}</strong>
                <span>{usage.calls} {t('telemetry.calls')} · {number(usage.input)} ↓ / {number(usage.output)} ↑</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className={css.footer}>
        <span>{selected.length} {t('telemetry.requests')} · {completed.length} {t('telemetry.reported')}</span>
        <button
          className={css.button}
          disabled={busy || snapshot === undefined || (snapshot.records.length === 0 && (snapshot.learning?.length ?? 0) === 0)}
          type="button"
          onClick={() => { void mutate(clearTelemetry) }}
        >{t('telemetry.clear')}</button>
      </div>
      <p className={css.note}>{t('telemetry.privacy')}</p>
    </section>
  )
}
