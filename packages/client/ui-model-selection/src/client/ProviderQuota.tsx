/** Route-scoped, read-only quota projection. A catalog listing is not a quota grant. */
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { IApiClient } from '@phoenix-ai/dsh-api-remotes/client'
import type { SnapshotStore } from '@phoenix-ai/dsh-client-runtime/client'
import type { ModelDirectoryState } from './directory.ts'
import { formatResetCountdown } from './CodexQuotaRemaining.tsx'
import { modelBrandMark } from './presentation.ts'
import { BrandGlyph } from './BrandGlyph.tsx'
import css from './ModelSelect.module.css'

export type QuotaAuthorization = IApiClient['authorization']
type Window = { usedPercent: number; windowDurationMins?: number; resetsAt?: number; observedAt?: number }
type Bucket = { id: string; remainingPercent?: number; durationMinutes?: number; resetsAt?: number; observedAt?: number; disabled?: boolean }
export interface QuotaEntry {
  key: string
  stored?: { kind: string }
  telemetry?: {
    provider: string
    accountType?: string
    primaryLimit?: Window
    secondaryLimit?: Window
    quotaGroups?: Array<{ name: string; buckets: Bucket[] }>
  }
}
type Meter = { label: string; percent: number; resetsAt?: number }
type Projection = { scope: string; meters: Meter[]; groups: string[]; local: boolean }
const canonicalRoute = (id: string): string => id === 'google-account' ? 'google-antigravity' : id
const labelFor = (minutes: number | undefined, fallback: string): string =>
  minutes === undefined || !Number.isFinite(minutes) || minutes <= 0 ? fallback
    : minutes % 1440 === 0 ? `${minutes / 1440}d` : minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`
const valid = (percent: number | undefined, reset: number | undefined, observed: number | undefined, now: number): percent is number =>
  percent !== undefined && Number.isFinite(percent) && percent >= 0 && percent <= 100
  && (reset === undefined || Number.isFinite(reset) && reset * 1000 > now)
  && (observed === undefined || Number.isFinite(observed) && now - observed <= 180000 && observed <= now + 60000)

/** Only exact credential-route matches may supply percentages; never borrow another provider's account. */
export function projectProviderQuota(entries: readonly QuotaEntry[], provider: string, model = '', now = Date.now()): Projection {
  const route = canonicalRoute(provider)
  const result: Projection = { scope: 'Account', meters: [], groups: [], local: route === 'phoenix-local' }
  if (result.local) return result
  const nativeCodex = route === 'openai-codex' ? entries.find(entry => entry.key === 'subagent-codex/account' && entry.telemetry !== undefined) : undefined
  const matches = nativeCodex === undefined
    ? entries.filter(entry => canonicalRoute(entry.key.split('/').at(-1) ?? '') === route && entry.telemetry !== undefined)
    : [nativeCodex]
  if (matches.length !== 1) return result
  const telemetry = matches[0]?.telemetry
  if (telemetry === undefined) return result
  const groups = telemetry.quotaGroups ?? []
  if (groups.length > 0) {
    result.scope = 'Reported quota groups'
    result.groups = groups.map(group => group.name)
    // The native API exposes group names, not an exact model-to-bucket map.
    // Show a group only when it explicitly identifies the selected family.
    const family = model.toLowerCase().match(/(?:^|[\s./_-])(gemini|claude)(?:$|[\s./_-])/u)?.[1]
    const matching = family === undefined ? [] : groups.filter(group => group.name.toLowerCase().split(/[^a-z0-9]+/u).includes(family))
    if (matching.length !== 1) return result
    const group = matching[0]!
    result.scope = group.name
    for (const bucket of group.buckets) {
      if (bucket.disabled === true || !valid(bucket.remainingPercent, bucket.resetsAt, bucket.observedAt, now)) continue
      result.meters.push({ label: labelFor(bucket.durationMinutes, bucket.id), percent: Math.floor(bucket.remainingPercent), ...(bucket.resetsAt === undefined ? {} : { resetsAt: bucket.resetsAt }) })
    }
    return result
  }
  for (const [index, window] of [telemetry.primaryLimit, telemetry.secondaryLimit].entries()) {
    if (window === undefined) continue
    const percent = 100 - window.usedPercent
    if (!valid(percent, window.resetsAt, window.observedAt, now)) continue
    result.meters.push({ label: labelFor(window.windowDurationMins, index === 0 ? '1' : '2'), percent: Math.floor(percent), ...(window.resetsAt === undefined ? {} : { resetsAt: window.resetsAt }) })
  }
  return result
}

/** Read the existing sanitized authorization catalog only while the UI needs it. */
export function useProviderQuota(authorization: QuotaAuthorization | undefined, enabled: boolean) {
  const [entries, setEntries] = useState<readonly QuotaEntry[]>([])
  const [clock, setClock] = useState(Date.now)
  useEffect(() => {
    setEntries([])
    if (authorization === undefined || !enabled) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async (): Promise<void> => {
      try {
        const response = await authorization.list({})
        if (live) setEntries(response.result.ok ? response.result.value.entries : [])
      } catch {
        if (live) setEntries([])
      } finally {
        if (live) timer = setTimeout(() => { void refresh() }, 15000)
      }
    }
    void refresh()
    const tick = setInterval(() => setClock(Date.now()), 1000)
    return () => { live = false; clearTimeout(timer); clearInterval(tick) }
  }, [authorization, enabled])
  return { entries, clock }
}

export function QuotaHint({ quota }: { quota: Projection }) {
  if (quota.local) return <span className={css.quotaHint} title="Local inference · no cloud quota">Local</span>
  const percent = quota.meters.length ? Math.min(...quota.meters.map(meter => meter.percent)) : undefined
  const detail = quota.meters.map(meter => `${meter.label}: ${meter.percent}%`).join(' · ')
  return <span className={css.quotaHint} data-quota={percent === 0 ? 'empty' : undefined}
    title={percent === undefined ? quota.groups.join(' · ') || 'Quota not reported' : `${quota.scope} · ${detail} · minimum reported remaining`}>
    {percent === undefined ? quota.groups.length ? `${quota.groups.length} groups` : '—' : `${percent}%`}
  </span>
}

const emptySubscribe = () => () => undefined
const emptySnapshot = () => null

/** Session-scoped sidebar. Never show Codex counters for a different selected route. */
export function ActiveProviderQuota({ wide, directory, authorization }: {
  wide: boolean
  directory?: SnapshotStore<ModelDirectoryState>
  authorization: QuotaAuthorization
}) {
  const state = useSyncExternalStore(
    directory === undefined ? emptySubscribe : listener => directory.subscribe(listener),
    directory === undefined ? emptySnapshot : () => directory.getSnapshot(),
  )
  const route = state?.current
  const { entries, clock } = useProviderQuota(authorization, route !== null && route !== undefined && route.provider !== 'phoenix-local')
  if (!route) return null
  const group = state?.groups.find(candidate => candidate.id === route.provider)
  const name = group?.name ?? route.provider
  const mark = modelBrandMark(route.provider, name, route.model, group?.models.find(model => model.id === route.model)?.name)
  const quota = projectProviderQuota(entries, route.provider, route.model, clock)
  const detail = `${name} · ${route.model} · ${quota.scope}${quota.groups.length ? ' · ' + quota.groups.join(', ') : ''}`
  return <span className={wide ? css.activeQuotaWide : css.activeQuotaRail} title={detail} role="group" aria-label={detail}>
    <span className={css.activeQuotaIdentity}>
      <span className={css.compactLogo} aria-hidden="true"><BrandGlyph mark={mark} name={name} /></span>
      <span>{wide ? name : route.provider === 'google-antigravity' || route.provider === 'google-account' ? 'AGY' : route.provider === 'openai-codex' ? 'Codex' : route.provider === 'phoenix-local' ? 'Local' : name.split(/[\s-]+/u)[0]}</span>
    </span>
    {quota.meters.length === 0 ? <QuotaHint quota={quota} /> : <span className={css.activeQuotaMeters}>
      {quota.meters.map((meter, index) => <span key={index} className={css.activeQuotaMeter} title={`${detail} · ${meter.label}: ${meter.percent}% remaining`}>
        <span>{meter.label} <strong>{meter.percent}%</strong></span>
        <progress max={100} value={meter.percent} aria-label={`${meter.label} remaining`} />
        {meter.resetsAt !== undefined && <small>↻ {formatResetCountdown(meter.resetsAt, clock)}</small>}
      </span>)}
    </span>}
  </span>
}
