// Settled-node identity prevents stream-delta updates from rerendering this row.
// Mounted on 'conversation.composer.dock' so it sticks with the composer in the
// active conversation scrollport (see ConversationRoot data-conversation-scroll).

import { Fragment, memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Tooltip } from '@phoenix-ai/dsh-client-ui-primitives'
import type { ConversationSnapshot, UseProjection } from '@phoenix-ai/dsh-client-runtime/client'
import type { SnapshotSelectorHook } from '@phoenix-ai/dsh-client-ui-slots'
// Type-only: merges the sessionStats key into SessionProjectionMap for useProjection.
import type {} from '@phoenix-ai/dsh-session-stats/client'
import type { ContextPressureProjection, TokenUsageProjection } from '@phoenix-ai/dsh-token-meter/client'
import type { ComposerBarProps } from '../contract/slots.ts'
import { formatTokensPerSecond } from './message-chrome.ts'
import { assistantStepReading } from './turn-metrics.ts'
import css from './StatsLine.module.css'

interface WindowStats {
  turns: number
  steps: number
  /** Summed request wall time (step/start → assistant/message); 0 when no node carries timing. */
  llmMs: number
  /** Summed tool wall time (tool/call → tool/result); 0 when no pair is in-window. */
  toolMs: number
  /** Summed first-token latency over `ttftSteps`; 0 when no step records it. */
  ttftMs: number
  /** Steps carrying a recorded TTFT. */
  ttftSteps: number
  /** Summed decode wall time over steps that also report output tokens. */
  decodeMs: number
  /** Summed output tokens over the same decode-timed steps. */
  decodeTokens: number
}

/**
 * Fold assistant and tool-result nodes into window-scoped display totals —
 * the FALLBACK for assemblies without the `sessionStats` projection.
 *
 * Every displayed figure rides that durable whole-log projection (and token
 * accounting rides `tokenUsage`) because the window is paged and compaction
 * rewrites it; this fold answers "what is on screen" only when no projection
 * value is served. Its field names deliberately mirror the projection's so
 * the two swap wholesale.
 * @param nodes - snapshot nodes.
 * @returns fallback counts and summed wall times.
 */
export function deriveStats(nodes: ConversationSnapshot['nodes']): WindowStats {
  const turns = new Set<number>()
  let steps = 0
  let llmMs = 0
  let toolMs = 0
  let ttftMs = 0
  let ttftSteps = 0
  let decodeMs = 0
  let decodeTokens = 0
  for (const node of nodes) {
    if (node.kind === 'tool-result') {
      if (node.callTime !== null) toolMs += Math.max(0, node.time - node.callTime)
      continue
    }
    if (node.kind !== 'assistant') continue
    turns.add(node.turn)
    steps += 1
    if (node.timing !== undefined && node.timing.stepStartTime !== null) {
      llmMs += Math.max(0, node.timing.completedTime - node.timing.stepStartTime)
    }
    const reading = assistantStepReading(node)
    if (reading.ttftMs !== null) {
      ttftMs += reading.ttftMs
      ttftSteps += 1
    }
    if (reading.decodeMs !== null && reading.outputTokens !== null) {
      decodeMs += reading.decodeMs
      decodeTokens += reading.outputTokens
    }
  }
  return { turns: turns.size, steps, llmMs, toolMs, ttftMs, ttftSteps, decodeMs, decodeTokens }
}

/**
 * Compact token count: 517 / 12.2K / 517K / 1.2M (one decimal under three digits).
 * @param n - token count.
 * @returns display string.
 */
export function formatTokens(n: number): string {
  const scaled = (v: number): string =>
    v >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10)
  if (n < 1_000) return String(n)
  if (n < 1_000_000) return `${scaled(n / 1_000)}K`
  return `${scaled(n / 1_000_000)}M`
}

/**
 * Compact duration: 45.2s under a minute, 2m42s from there on.
 * @param ms - duration in milliseconds.
 * @returns display string.
 */
export function formatDuration(ms: number): string {
  const s = ms / 1_000
  if (s < 60) return `${Math.round(s * 10) / 10}s`
  const whole = Math.round(s)
  return `${Math.floor(whole / 60)}m${whole % 60}s`
}

/** Round a cache-read ratio to an integer percentage, with positive ties rounded up. */
function roundedIntegerPercent(cacheReadTokens: number, denominator: number): number {
  const denominatorQuotient = Math.floor(denominator / 200)
  const denominatorRemainder = denominator % 200
  let lower = 0
  let upper = 100
  while (lower < upper) {
    const candidate = Math.floor((lower + upper + 1) / 2)
    const factor = candidate * 2 - 1
    const threshold = factor * denominatorQuotient
      + Math.ceil(factor * denominatorRemainder / 200)
    if (cacheReadTokens >= threshold) {
      lower = candidate
    } else {
      upper = candidate - 1
    }
  }
  return lower
}

/**
 * Display-ready cache-hit share of prompt-side input over the whole durable log.
 * @param usage - the session's token-usage projection value.
 * @returns integer text when integer rounding stays below 100, otherwise the
 * minimum decimal precision that still rounds below 100; a full hit returns
 * 100, and no billed input returns null.
 */
export function cacheHitPercent(usage: TokenUsageProjection): string | null {
  const denominator = billedInputTokens(usage)
  if (denominator === 0) return null
  const missedInputTokens = usage.uncachedInputTokens + usage.cacheWriteTokens
  if (missedInputTokens === 0) return '100'

  const integerPercent = roundedIntegerPercent(usage.cacheReadTokens, denominator)
  if (integerPercent < 100) return String(integerPercent)

  // At the first distinguishing precision, the rounded result is 100 minus
  // one to five units in the final decimal place. Scale only while the next
  // multiplication remains at or below the denominator, then derive that
  // final digit through exact small-factor comparisons.
  let decimalPlaces = 1
  let scaledDoubleGap = missedInputTokens * 200
  const denominatorTens = Math.floor(denominator / 10)
  while (scaledDoubleGap <= denominatorTens) {
    scaledDoubleGap *= 10
    decimalPlaces += 1
  }
  const denominatorOnes = denominator % 10
  let roundedLoss = 5
  for (let loss = 1; loss < 5; loss += 1) {
    const factor = loss * 2 + 1
    const threshold = factor * denominatorTens + Math.floor(factor * denominatorOnes / 10)
    if (scaledDoubleGap <= threshold) {
      roundedLoss = loss
      break
    }
  }
  return `99.${'9'.repeat(decimalPlaces - 1)}${10 - roundedLoss}`
}

/**
 * Sum the three disjoint prompt-side billing buckets.
 * @param usage - the session's token-usage projection value.
 * @returns billed input tokens.
 */
export function billedInputTokens(usage: TokenUsageProjection): number {
  return usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
}

interface ContextOccupancy {
  percent: number
  usedTokens: number
  contextWindow: number
}

/**
 * Approximate context occupancy, using the TUI's integer rounding and upper
 * clamp. The numerator is `projectedTokens` — the provider sample carried
 * forward over the surface's movement since — so compaction shows immediately
 * instead of waiting for the next request to report usage; it falls back to the
 * bare sample only for a log whose projection predates that field. Numerator
 * and capacity remain independent last-wins projection fields, so this is a
 * reference figure rather than an exact measurement of one request (see the
 * token-meter README).
 * @param pressure - the session's context-pressure projection value.
 * @returns occupancy with its numerator and denominator, or null until both values are known.
 */
export function contextOccupancy(
  pressure: ContextPressureProjection | undefined,
): ContextOccupancy | null {
  const usedTokens = pressure?.projectedTokens ?? pressure?.pressureTokens
  if (usedTokens === undefined || pressure?.contextWindow === undefined) return null
  return {
    percent: Math.min(100, Math.round(usedTokens / pressure.contextWindow * 100)),
    usedTokens,
    contextWindow: pressure.contextWindow,
  }
}

/** Props: the conversation-snapshot selector plus the projection read seat. */
export interface StatsLineProps {
  useSession: SnapshotSelectorHook<ConversationSnapshot>
  useProjection: UseProjection
  /** The owning dock's locale seat. */
  t: ComposerBarProps['t']
}


type PulseKind = 'counts' | 'llm' | 'tool' | 'ttft' | 'speed' | 'cache' | 'input' | 'output'
const pulsePaths: Record<PulseKind, string> = {
  counts: 'M3 3h12v8H8l-4 3v-3H3z M17 7h4v11h-4v3l-4-3H8v-4',
  llm: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7v5l3 2',
  tool: 'M14 6l4-3 3 3-3 4-4 1-8 9-3-3 9-8z',
  ttft: 'M9 2h6 M12 6a8 8 0 1 0 0 16 8 8 0 0 0 0-16z M12 10v4l3 2',
  speed: 'M13 2L4 14h7l-1 8 10-13h-7z',
  cache: 'M4 6c0-4 16-4 16 0v12c0 4-16 4-16 0z M4 6c0 4 16 4 16 0 M4 12c0 4 16 4 16 0',
  input: 'M19 5L5 19 M5 10v9h9',
  output: 'M5 19L19 5 M10 5h9v9',
}
function PulseIcon({ kind }: { kind: PulseKind }) {
  return <svg className={css.glyph} data-pulse-kind={kind} aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={pulsePaths[kind]} /></svg>
}

export const StatsLine = memo(function StatsLine({ useSession, useProjection, t }: StatsLineProps) {
  const settledNodes = useSession(s => s.chat.legacy.nodes)
  const usage = useProjection('tokenUsage')
  // Every figure rides the durable sessionStats projection, so paging and
  // compaction cannot change any of them; an assembly without the unit falls
  // back to the window-scoped fold wholesale (same field names), paid only
  // while no projection value is served.
  const projected = useProjection('sessionStats')
  const stats = useMemo(() => projected ?? deriveStats(settledNodes), [projected, settledNodes])
  // Pipe-separated groups (figma stats strip); a group with no data drops out whole.
  const groups: { text: string; kind: PulseKind }[][] = []
  if (stats.steps > 0) {
    groups.push([{ kind: 'counts', text: t('stats.counts', { turns: stats.turns, steps: stats.steps }) }])
    const durations: { text: string; kind: PulseKind }[] = []
    if (stats.llmMs > 0) durations.push({ kind: 'llm', text: t('stats.llm', { duration: formatDuration(stats.llmMs) }) })
    if (stats.toolMs > 0) durations.push({ kind: 'tool', text: t('stats.toolCall', { duration: formatDuration(stats.toolMs) }) })
    if (durations.length > 0) groups.push(durations)
    const speeds: { text: string; kind: PulseKind }[] = []
    if (stats.ttftSteps > 0) {
      speeds.push({ kind: 'ttft', text: t('stats.ttftAverage', { duration: formatDuration(stats.ttftMs / stats.ttftSteps) }) })
    }
    if (stats.decodeMs > 0) {
      speeds.push({ kind: 'speed', text: t('stats.tokensPerSecond', {
        throughput: formatTokensPerSecond(stats.decodeTokens / (stats.decodeMs / 1_000)),
      }) })
    }
    if (speeds.length > 0) groups.push(speeds)
  }
  // Context occupancy deliberately lives on the composer's ContextMeter ring,
  // not here — one home per fact.
  // Billing rides the durable projection, so these survive paging and
  // compaction. Gated on actual token activity: a session whose steps all
  // settled without billing (e.g. every request failed) shows its counts
  // without a zero-token group.
  if (usage !== undefined
    && (billedInputTokens(usage) > 0 || usage.outputTokens > 0)) {
    const cacheHit = cacheHitPercent(usage)
    if (cacheHit !== null) groups.push([{ kind: 'cache', text: t('stats.cacheHit', { percent: cacheHit }) }])
    const tokenLabel = t('stats.tokens', {
      input: formatTokens(billedInputTokens(usage)),
      output: formatTokens(usage.outputTokens),
    })
    const [input, output] = tokenLabel.split(' · ')
    groups.push(output === undefined ? [{ kind: 'input', text: tokenLabel }] : [{ kind: 'input', text: input ?? '' }, { kind: 'output', text: output }])
  }
  const line = groups.map(group => group.map(metric => metric.text).join(' · ')).join(' | ')
  // The row elides with ellipsis when overlong; a delayed hover tooltip carries
  // the full line, enabled only while content is actually clipped.
  const rootRef = useRef<HTMLButtonElement | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [truncated, setTruncated] = useState(false)
  useLayoutEffect(() => {
    const el = rootRef.current
    if (el === null) return
    const measure = () => { setTruncated(el.scrollWidth > el.clientWidth) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => { observer.disconnect() }
  }, [line])
  if (groups.length === 0) return null
  const total = usage === undefined ? 0 : billedInputTokens(usage) + usage.outputTokens
  const inputShare = usage === undefined || total === 0 ? 0 : billedInputTokens(usage) / total * 100
  return (
    <div className={css.dock} onKeyDown={event => {
      if (event.key === 'Escape' && expanded) { setExpanded(false); rootRef.current?.focus() }
    }}>
      <Tooltip label={line} side="top" delayMs={500} disabled={!truncated || expanded}>
        <button type="button" ref={rootRef} className={css.root} aria-expanded={expanded}
          onClick={() => setExpanded(value => !value)}>
          {groups.map((group, i) => (
            <Fragment key={group[0]?.kind ?? i}>
              {i > 0 && <><span className={css.sep} aria-hidden>|</span>{' '}</>}
              {group.map((metric, j) => <Fragment key={metric.kind}>
                {j > 0 && <span className={css.sep} aria-hidden>{' · '}</span>}
                <span className={css.metric}><PulseIcon kind={metric.kind} />{metric.text}</span>
              </Fragment>)}
            </Fragment>
          ))}
        </button>
      </Tooltip>
      {expanded && <div className={css.panel} role="region" aria-label="PHOENIX Pulse">
        <div className={css.heading}>PHOENIX Pulse
          <button type="button" className={css.close} aria-label={t('close')} onClick={() => { setExpanded(false); rootRef.current?.focus() }}>×</button>
        </div>
        <div className={css.grid}>{groups.flat().map(metric =>
          <div className={css.tile} key={metric.kind}><PulseIcon kind={metric.kind} />{metric.text}</div>)}</div>
        {total > 0 && <div className={css.tokenTrack} aria-hidden="true">
          <span className={css.tokenInput} style={{ width: inputShare + '%' }} />
          <span className={css.tokenOutput} style={{ width: (100 - inputShare) + '%' }} />
        </div>}
      </div>}
    </div>
  )
})
