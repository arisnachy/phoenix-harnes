import { useEffect, useRef, useState } from 'react'
import type { IApiClient } from '@phoenix-ai/dsh-api-remotes/client'
import { AuthorizationAttemptProgress, useAuthorizationAttempt } from './authorization-attempt.tsx'
import type { en } from './locales.ts'
import styles from './ModelsSection.module.css'
import css from './CliAccountsSection.module.css'

type Flow = { key: string; label: string; methods: readonly { id: string; label: string }[]; stored?: { kind: string } | undefined; cliRuntime?: 'installed' | 'missing' | 'unknown' | undefined; telemetry?: { accountType?: string | undefined } | undefined }
export interface CliAccountsSectionProps {
  api: IApiClient['authorization']
  t: (key: keyof typeof en) => string
}

/** Host-backed CLI account routes, not an inferred executable inventory. */
export function CliAccountsSection({ api, t }: CliAccountsSectionProps) {
  const [flows, setFlows] = useState<readonly Flow[]>([])
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [revision, setRevision] = useState(0)
  const retries = useRef(0)
  const [manage, setManage] = useState<string | undefined>(undefined)
  const auth = useAuthorizationAttempt(api, () => setRevision(value => value + 1))
  useEffect(() => {
    let current = true
    setPhase('loading')
    void api.list({ includeCliRuntime: true }).then(response => {
      if (!current) return
      if (!response.result.ok) { setFlows([]); setPhase('error'); return }
      setFlows(response.result.value.entries.filter(entry => entry.key === 'subagent-codex/account'
        || entry.methods.some(method => method.id === 'cli')))
      setPhase('ready')
    }, () => { if (current) { setFlows([]); setPhase('error') } })
    return () => { current = false }
  }, [api, revision])
  const busy = auth.preparingKey !== undefined || auth.attempt?.status === 'pending'
  useEffect(() => {
    if (phase !== 'ready' || busy || retries.current >= 4 || !flows.some(flow =>
      (flow.key === 'subagent-codex/account' || flow.key === 'llm-pi-ai/google-account') && flow.cliRuntime === undefined)) return
    const timer = setTimeout(() => { retries.current++; setRevision(value => value + 1) }, 3_000)
    return () => clearTimeout(timer)
  }, [phase, flows, busy])
  return <section className={css.root}>
    <div className={css.head}><h2 className={styles['title']}>{t('cliNav')}</h2>
      <button type="button" className={css.button} disabled={phase === 'loading' || busy} onClick={() => { retries.current = 0; setRevision(value => value + 1) }}>{t('cliRefresh')}</button></div>
    <p className={css.description}>{t('cliIntro')}</p>
    {phase === 'loading' && <p role="status">{t('cliLoading')}</p>}
    {phase === 'error' && <p role="alert">{t('cliError')}</p>}
    {phase === 'ready' && flows.length === 0 && <p role="status">{t('cliEmpty')}</p>}
    {phase === 'ready' && flows.map(flow => {
      const authorized = flow.stored?.kind === 'grant'
        || (flow.key === 'subagent-codex/account' && flow.telemetry?.accountType === 'chatgpt')
      const runtime = flow.cliRuntime
      return <div className={css.row} key={flow.key}>
        <span className={css.glyph} aria-hidden="true">{flow.label.slice(0, 1).toUpperCase()}</span>
        <div className={css.copy}><strong>{flow.label}</strong><small>{flow.key}</small>
          <div className={css.states}>
            <span className={authorized ? css.success : css.neutral}><span className={css.dot} />{t(authorized ? 'cliStored' : 'cliMissing')}</span>
            <span className={runtime === 'installed' ? css.success : css.neutral}><span className={css.dot} />{t(runtime === 'installed' ? 'cliInstalled' : runtime === 'missing' ? 'cliNotInstalled' : 'cliInstallUnknown')}</span>
          </div>
        </div>
        <div className={css.actions}>
          {authorized && <button type="button" className={css.button} disabled={busy} aria-expanded={manage === flow.key}
            onClick={() => setManage(value => value === flow.key ? undefined : flow.key)}>{t('cliManageAccount')}</button>}
          {(!authorized || manage === flow.key || runtime === 'missing') && flow.methods.map(method => <button type="button" className={css.button} key={method.id}
            disabled={busy} onClick={() => auth.begin(flow.key, method.id)}>
            {authorized && runtime !== 'missing' ? t('cliReconnect') : method.id === 'cli' && runtime === 'installed' ? t('cliConnect') : method.label}
          </button>)}
        </div>
      </div>
    })}
    {auth.failure !== undefined && <p role="alert">{auth.failure}</p>}
    <AuthorizationAttemptProgress attempt={auth.attempt} answer={auth.answer} setAnswer={auth.setAnswer}
      submitAnswer={auth.submitAnswer} cancel={auth.cancel} t={t} />
    <button type="button" className={css.button} disabled={busy} onClick={() => window.dispatchEvent(new CustomEvent('phoenix:open-settings-section', { detail: 'connectors' }))}>{t('cliManage')}</button>
  </section>
}
