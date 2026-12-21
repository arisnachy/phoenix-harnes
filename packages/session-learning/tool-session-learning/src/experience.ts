import type { MetaFailure } from './metacognition.ts'
/** Evidence-backed task experience aggregation for Phoenix. */

import type { CognitiveMemoryInput, CognitiveMemoryRecord } from '@phoenix-ai/dsh-session-learning'
import { fingerprintTask, taskSimilarity, type TaskFingerprint } from './task-context.ts'
import { assessMetaEvidence } from './metacognition.ts'

const EXPERIENCE_SUBJECT_PREFIX = 'phoenix.learning.experience.'
const STATE_VERSION = 1 as const
const MAX_RECENT_RUNS = 12
const MAX_TASK_SUMMARY = 512

/** How far a repeated task has progressed from novel work toward a trusted habit. */
export type ExperienceMaturity = 'novel' | 'repeated' | 'candidate' | 'validated' | 'habitual'

/** Resource facts for one completed task episode. */
export interface ExperienceRunMetrics {
  readonly occurredAt: number
  readonly wallTimeMs: number
  readonly totalTokens: number
  readonly toolCalls: number
  readonly failedToolCalls: number
  readonly retries: number
  readonly userInterventions: number
  readonly verified: boolean
  readonly qualityPassed: boolean
  /** Sanitized failure operation names, never tool arguments or secrets. */
  readonly uniformFailures?: true
  readonly lastFailure?: MetaFailure
  readonly failedTools?: readonly string[]
}

/** Durable aggregate for one task fingerprint. */
export interface ExperienceAggregate {
  readonly version: typeof STATE_VERSION
  readonly key: string
  readonly taskFingerprint: TaskFingerprint
  readonly taskSummary: string
  readonly projectId?: string
  readonly maturity: ExperienceMaturity
  readonly runs: number
  readonly verifiedSuccesses: number
  readonly failures: number
  readonly totalWallTimeMs: number
  readonly totalTokens: number
  readonly totalToolCalls: number
  readonly totalFailedToolCalls: number
  readonly totalRetries: number
  readonly totalUserInterventions: number
  readonly firstObservedAt: number
  readonly lastObservedAt: number
  readonly recentRuns: readonly ExperienceRunMetrics[]
}

/** Provenance required when publishing one aggregate into cognitive memory. */
export interface ExperienceMemoryProvenance {
  readonly sessionId: string
  readonly eventSeq: number
  readonly occurredAt: number
}

interface ActiveEpisode {
  readonly taskFingerprint: TaskFingerprint
  readonly taskSummary: string
  readonly projectId?: string
  readonly startedAt: number
  totalTokens: number
  toolCalls: number
  failedToolCalls: number
  retries: number
  userInterventions: number
  uniformFailures?: boolean
  lastFailure?: MetaFailure
  failedTools: string[]
}

/**
 * Lightweight experience learner. It records cheap counters during normal work
 * and promotes repetition only after fail-closed verified completion.
 */
export class ExperienceLearningEngine {
  private readonly active = new Map<string, ActiveEpisode>()
  private readonly aggregates = new Map<string, ExperienceAggregate>()

  /**
   * Restore durable experience aggregates without replacing newer in-memory evidence.
   * @param records - records supplied to this public operation.
   */
  restore(records: readonly CognitiveMemoryRecord[]): void {
    for (const record of records) {
      if (record.status !== 'active') continue
      const state = decodeExperienceAggregate(record)
      if (state === undefined) continue
      const current = this.aggregates.get(scopedKey(state.key, state.projectId))
      if (current === undefined || current.lastObservedAt < state.lastObservedAt) {
        this.aggregates.set(scopedKey(state.key, state.projectId), state)
      }
    }
  }

  /**
   * Start measuring one direct user task. Starting a new task replaces only the
   * unfinished in-memory episode; unverified work is never promoted as success.
    * @param input - input supplied to this public operation.
   */
  beginTask(input: {
    readonly sessionId: string
    readonly text: string
    readonly occurredAt: number
    readonly projectId?: string
  }): void {
    const taskFingerprint = fingerprintTask(input.text)
    if (taskFingerprint.tokens.length === 0) return
    const current = this.active.get(input.sessionId)
    if (current !== undefined && taskSimilarity(current.taskFingerprint, taskFingerprint) >= 0.3) {
      current.userInterventions += 1
      return
    }
    this.active.set(input.sessionId, {
      taskFingerprint,
      taskSummary: safeTaskSummary(input.text),
      startedAt: input.occurredAt,
      totalTokens: 0,
      toolCalls: 0,
      failedToolCalls: 0,
      retries: 0,
      userInterventions: 0,
      failedTools: [],
      ...input.projectId === undefined ? {} : { projectId: input.projectId },
    })
  }

  /**
   * Record one model usage sample without storing prompts or model output.
   * @param sessionId - sessionId supplied to this public operation.
   * @param usage - usage supplied to this public operation.
   */
  observeUsage(sessionId: string, usage: {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cacheReadTokens?: number
    readonly cacheWriteTokens?: number
    readonly reasoningTokens?: number
  }): void {
    const episode = this.active.get(sessionId)
    if (episode === undefined) return
    episode.totalTokens += nonNegative(usage.inputTokens)
      + nonNegative(usage.outputTokens)
      + nonNegative(usage.cacheReadTokens)
      + nonNegative(usage.cacheWriteTokens)
      + nonNegative(usage.reasoningTokens)
  }

  /**
   * Count a tool attempt. Raw arguments are deliberately not retained.
   * @param sessionId - sessionId supplied to this public operation.
   */
  observeToolCall(sessionId: string): void {
    const episode = this.active.get(sessionId)
    if (episode !== undefined) episode.toolCalls += 1
  }

  /**
   * Count a failed tool result as evidence of execution friction.
   * @param sessionId - sessionId supplied to this public operation.
   * @param failed - failed supplied to this public operation.
   */
  observeToolResult(sessionId: string, failed: boolean, toolName?: string, failure?: MetaFailure): void {
    const episode = this.active.get(sessionId)
    if (episode === undefined || !failed) return
    const named = toolName !== undefined && /^[a-zA-Z0-9_.:-]{1,96}$/u.test(toolName)
    episode.uniformFailures = named && !!failure && failure !== 'unknown' && failure !== 'cancelled'
      && (episode.failedToolCalls === 0 || (episode.uniformFailures === true
        && episode.failedTools[0] === toolName && episode.lastFailure === failure))
    episode.failedToolCalls += 1
    if (failure && failure !== 'unknown' && failure !== 'cancelled') episode.lastFailure = failure
    if (toolName !== undefined && /^[a-zA-Z0-9_.:-]{1,96}$/u.test(toolName)
      && !episode.failedTools.includes(toolName)) {
      episode.failedTools.push(toolName)
      if (episode.failedTools.length > 8) episode.failedTools.shift()
    }
  }

  /**
   * Count an LLM retry as avoidable resource overhead.
   * @param sessionId - sessionId supplied to this public operation.
   */
  observeRetry(sessionId: string): void {
    const episode = this.active.get(sessionId)
    if (episode !== undefined) episode.retries += 1
  }

  /**
   * Count an explicit human correction/intervention during an active episode.
   * @param sessionId - sessionId supplied to this public operation.
   */
  observeUserIntervention(sessionId: string): void {
    const episode = this.active.get(sessionId)
    if (episode !== undefined) episode.userInterventions += 1
  }

  /**
   * Drop unfinished experience when the governed task is explicitly cleared.
   * @param sessionId - sessionId supplied to this public operation.
   */
  clear(sessionId: string): void {
    this.active.delete(sessionId)
  }

  /**
   * Promote the current episode after Phoenix's verified completion path.
   * End-to-end wall time is intentionally used so analysis and verification
   * cannot disappear from the efficiency accounting.
    * @param sessionId - sessionId supplied to this public operation.
    * @param occurredAt - occurredAt supplied to this public operation.
    * @returns Result produced by this public operation.
   */
  completeVerified(sessionId: string, occurredAt: number): ExperienceAggregate | undefined {
    return this.finishEpisode(sessionId, occurredAt, true, false)
  }

  /**
   * Preserve an ordinary turn or blocked attempt as diagnostic history WITHOUT
   * claiming that its output passed verification or promoting an unsafe habit.
   * @param sessionId - Root session owning the work, including child usage.
   * @param occurredAt - Terminal event time from the append-only session log.
   * @param failed - Whether the attempt was actually blocked or errored.
   * @returns A bounded evidence aggregate, or undefined for tool-free chatter.
   */
  finishUnverified(sessionId: string, occurredAt: number, failed = false): ExperienceAggregate | undefined {
    return this.finishEpisode(sessionId, occurredAt, false, failed)
  }

  private finishEpisode(
    sessionId: string, occurredAt: number, verified: boolean, failed: boolean,
  ): ExperienceAggregate | undefined {
    const episode = this.active.get(sessionId)
    if (episode === undefined) return undefined
    this.active.delete(sessionId)
    if (!verified && episode.toolCalls === 0 && episode.retries === 0) return undefined

    const previous = this.bestMatchingAggregate(episode.taskFingerprint, episode.projectId)
    const key = previous?.key ?? fingerprintKey(episode.taskFingerprint)
    const aggregateKey = scopedKey(key, episode.projectId)
    const run: ExperienceRunMetrics = {
      occurredAt,
      wallTimeMs: Math.max(0, occurredAt - episode.startedAt),
      totalTokens: episode.totalTokens,
      toolCalls: episode.toolCalls,
      failedToolCalls: episode.failedToolCalls,
      retries: episode.retries,
      userInterventions: episode.userInterventions,
      verified,
      qualityPassed: verified,
      ...(episode.uniformFailures && episode.failedToolCalls > 1 ? { uniformFailures: true as const } : {}),
      ...(episode.lastFailure ? { lastFailure: episode.lastFailure } : {}),
      ...(episode.failedTools.length === 0 ? {} : { failedTools: [...episode.failedTools] }),
    }
    const runs = (previous?.runs ?? 0) + 1
    const verifiedSuccesses = (previous?.verifiedSuccesses ?? 0) + (verified ? 1 : 0)
    const failures = (previous?.failures ?? 0) + (failed ? 1 : 0)
    const next: ExperienceAggregate = {
      version: STATE_VERSION,
      key,
      taskFingerprint: previous?.taskFingerprint ?? episode.taskFingerprint,
      taskSummary: previous?.taskSummary ?? episode.taskSummary,
      maturity: maturityFor(runs, verifiedSuccesses, failures),
      runs,
      verifiedSuccesses,
      failures,
      totalWallTimeMs: (previous?.totalWallTimeMs ?? 0) + run.wallTimeMs,
      totalTokens: (previous?.totalTokens ?? 0) + run.totalTokens,
      totalToolCalls: (previous?.totalToolCalls ?? 0) + run.toolCalls,
      totalFailedToolCalls: (previous?.totalFailedToolCalls ?? 0) + run.failedToolCalls,
      totalRetries: (previous?.totalRetries ?? 0) + run.retries,
      totalUserInterventions: (previous?.totalUserInterventions ?? 0) + run.userInterventions,
      firstObservedAt: previous?.firstObservedAt ?? episode.startedAt,
      lastObservedAt: occurredAt,
      recentRuns: [...(previous?.recentRuns ?? []), run].slice(-MAX_RECENT_RUNS),
      ...episode.projectId === undefined ? {} : { projectId: episode.projectId },
    }
    this.aggregates.set(aggregateKey, next)
    return next
  }

  /**
   * Find the best prior repeated-task experience for current model guidance.
   * @param text - text supplied to this public operation.
   * @param projectId - projectId supplied to this public operation.
   * @returns Result produced by this public operation.
   */
  matchTask(text: string, projectId?: string): ExperienceAggregate | undefined {
    const fingerprint = fingerprintTask(text)
    if (fingerprint.tokens.length === 0) return undefined
    const state = this.bestMatchingAggregate(fingerprint, projectId)
    return state === undefined ? undefined : structuredClone(state)
  }

  /**
   * Corroborate a recent signal on a single tool across distinct tasks in the same project.
   * @param state - Matched task, never an unrestricted search across owners.
   * @returns Aggregated evidence only. No other task names or stored text leave this engine.
   */
  relatedSignal(state: ExperienceAggregate | undefined): { otherTasks: number; verifiedAfterIssue: number } | undefined {
    const last = state?.recentRuns.at(-1)
    const tool = last?.failedTools?.[0]
    if (!state?.projectId || !last?.lastFailure || !tool || last.failedTools?.length !== 1
      || (last.failedToolCalls !== 1 && !last.uniformFailures)) return
    let otherTasks = 0
    let verifiedAfterIssue = 0
    for (const row of this.aggregates.values()) {
      if (row.key === state.key || row.projectId !== state.projectId) continue
      const sample = row.recentRuns.at(-1)
      if (sample?.lastFailure !== last.lastFailure
        || (sample.failedToolCalls !== 1 && !sample.uniformFailures) || sample.failedTools?.[0] !== tool) continue
      otherTasks++
      if (sample.verified && sample.qualityPassed) verifiedAfterIssue++
    }
    return otherTasks ? { otherTasks, verifiedAfterIssue } : undefined
  }

  private bestMatchingAggregate(fingerprint: TaskFingerprint, projectId?: string): ExperienceAggregate | undefined {
    let best: ExperienceAggregate | undefined
    let bestScore = 0
    for (const state of this.aggregates.values()) {
      if (state.projectId !== projectId) continue
      const score = taskSimilarity(fingerprint, state.taskFingerprint)
      if (score < 0.3 || score <= bestScore) continue
      best = state
      bestScore = score
    }
    return best
  }

  /**
   * Read the latest aggregate for diagnostics and tests.
   * @param key - key supplied to this public operation.
   * @param projectId - projectId supplied to this public operation.
   * @returns Result produced by this public operation.
   */
  snapshot(key: string, projectId?: string): ExperienceAggregate | undefined {
    const state = this.aggregates.get(scopedKey(key, projectId))
    return state === undefined ? undefined : structuredClone(state)
  }
}

/**
 * Convert a verified experience aggregate into one durable cognitive-memory update.
 * @param state - state supplied to this public operation.
 * @param provenance - provenance supplied to this public operation.
 * @returns Result produced by this public operation.
 */
export function experienceMemoryInput(
  state: ExperienceAggregate,
  provenance: ExperienceMemoryProvenance,
): CognitiveMemoryInput {
  const averageMs = state.runs === 0 ? 0 : Math.round(state.totalWallTimeMs / state.runs)
  const averageTokens = state.runs === 0 ? 0 : Math.round(state.totalTokens / state.runs)
  const verified = state.recentRuns.at(-1)?.verified === true
  const failedTools = [...new Set(state.recentRuns.flatMap(run => run.failedTools ?? []))].slice(-5)
  const summary = [
    `${verified ? 'Verified' : 'Unverified'} repeated-task experience [${state.maturity}] for: ${state.taskSummary}`,
    `runs=${state.runs}`,
    `verified=${state.verifiedSuccesses}`,
    `avgWallMs=${averageMs}`,
    `avgTokens=${averageTokens}`,
    `toolFailures=${state.totalFailedToolCalls}`,
    `retries=${state.totalRetries}`,
    `userInterventions=${state.totalUserInterventions}`,
    ...(state.recentRuns.at(-1)?.lastFailure ? ['observedFailure=' + state.recentRuns.at(-1)?.lastFailure] : []),
    ...(failedTools.length > 0 ? [`failedTools=${failedTools.join(',')}`] : []),
  ].join(' · ')
  return {
    sessionId: provenance.sessionId,
    eventSeq: provenance.eventSeq,
    kind: 'lesson',
    layers: ['autobiographical', 'episodic', 'semantic', 'procedural', 'temporal'],
    content: summary,
    summary,
    sourceEventType: verified ? 'experience/verified-completion' : 'experience/unverified-attempt',
    occurredAt: provenance.occurredAt,
    subject: `${EXPERIENCE_SUBJECT_PREFIX}${state.key}`,
    value: JSON.stringify(state),
    confidence: verified ? confidenceFor(state) : 0.45,
    importance: verified
      ? (state.maturity === 'habitual' ? 0.96 : state.maturity === 'validated' ? 0.9 : 0.76)
      : 0.45,
    ...state.projectId === undefined ? {} : { projectId: state.projectId },
  }
}

/**
 * Decode one durable aggregate without trusting arbitrary JSON.
 * @param record - record supplied to this public operation.
 * @returns Result produced by this public operation.
 */
export function decodeExperienceAggregate(record: Pick<CognitiveMemoryRecord, 'subject' | 'value'>): ExperienceAggregate | undefined {
  if (record.subject === undefined || !record.subject.startsWith(EXPERIENCE_SUBJECT_PREFIX) || record.value === undefined) return undefined
  let raw: unknown
  try { raw = JSON.parse(record.value) } catch { return undefined }
  if (!isRecord(raw) || raw.version !== STATE_VERSION) return undefined
  if (typeof raw.key !== 'string' || typeof raw.taskSummary !== 'string') return undefined
  if (!isTaskFingerprint(raw.taskFingerprint) || !isMaturity(raw.maturity)) return undefined
  if (!isCount(raw.runs) || !isCount(raw.verifiedSuccesses) || !isCount(raw.failures)) return undefined
  if (raw.verifiedSuccesses + raw.failures > raw.runs) return undefined
  if (!isCount(raw.totalWallTimeMs) || !isCount(raw.totalTokens) || !isCount(raw.totalToolCalls)) return undefined
  if (!isCount(raw.totalFailedToolCalls) || !isCount(raw.totalRetries) || !isCount(raw.totalUserInterventions)) return undefined
  if (!isCount(raw.firstObservedAt) || !isCount(raw.lastObservedAt)) return undefined
  if (raw.projectId !== undefined && typeof raw.projectId !== 'string') return undefined
  if (!Array.isArray(raw.recentRuns) || raw.recentRuns.length > MAX_RECENT_RUNS || !raw.recentRuns.every(isRunMetrics)) return undefined
  return {
    version: STATE_VERSION,
    key: raw.key,
    taskFingerprint: raw.taskFingerprint,
    taskSummary: raw.taskSummary,
    maturity: raw.maturity,
    runs: raw.runs,
    verifiedSuccesses: raw.verifiedSuccesses,
    failures: raw.failures,
    totalWallTimeMs: raw.totalWallTimeMs,
    totalTokens: raw.totalTokens,
    totalToolCalls: raw.totalToolCalls,
    totalFailedToolCalls: raw.totalFailedToolCalls,
    totalRetries: raw.totalRetries,
    totalUserInterventions: raw.totalUserInterventions,
    firstObservedAt: raw.firstObservedAt,
    lastObservedAt: raw.lastObservedAt,
    recentRuns: raw.recentRuns,
    ...raw.projectId === undefined ? {} : { projectId: raw.projectId },
  }
}

/**
 * Stable key for one bounded task fingerprint.
 * @param fingerprint - fingerprint supplied to this public operation.
 * @returns Result produced by this public operation.
 */
export function fingerprintKey(fingerprint: TaskFingerprint): string {
  const source = fingerprint.tokens.length === 0 ? fingerprint.normalized : fingerprint.tokens.join('\n')
  let hash = 0x811c9dc5
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

function maturityFor(runs: number, verifiedSuccesses: number, failures: number): ExperienceMaturity {
  const evidence = assessMetaEvidence({ runs, verifiedSuccesses, failures })
  if (evidence.sufficientForReuse && verifiedSuccesses >= 5 && (evidence.verifiedFraction ?? 0) >= 0.9) return 'habitual'
  if (evidence.sufficientForReuse) return 'validated'
  if (runs >= 3) return 'candidate'
  if (runs >= 2) return 'repeated'
  return 'novel'
}

function confidenceFor(state: ExperienceAggregate): number {
  if (state.maturity === 'habitual') return 0.97
  if (state.maturity === 'validated') return 0.92
  if (state.maturity === 'candidate') return 0.82
  if (state.maturity === 'repeated') return 0.72
  return 0.62
}

function safeTaskSummary(value: string): string {
  return value
    .replace(/\bbearer\s+\S+/giu, 'Bearer [REDACTED]')
    .replace(/\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)\s*[:=]\s*\S+/giu, '[REDACTED]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/gu, '[REDACTED]')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, MAX_TASK_SUMMARY)
}

function scopedKey(key: string, projectId?: string): string {
  return `${projectId ?? 'global'}:${key}`
}

function nonNegative(value: number | undefined): number {
  return value === undefined || !Number.isFinite(value) ? 0 : Math.max(0, Math.trunc(value))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isMaturity(value: unknown): value is ExperienceMaturity {
  return value === 'novel' || value === 'repeated' || value === 'candidate' || value === 'validated' || value === 'habitual'
}

function isTaskFingerprint(value: unknown): value is TaskFingerprint {
  if (!isRecord(value) || typeof value.normalized !== 'string' || !Array.isArray(value.tokens)) return false
  return value.tokens.length <= 64 && value.tokens.every(token => typeof token === 'string' && token.length <= 160)
}

function isRunMetrics(value: unknown): value is ExperienceRunMetrics {
  if (!isRecord(value)) return false
  return isCount(value.occurredAt)
    && isCount(value.wallTimeMs)
    && isCount(value.totalTokens)
    && isCount(value.toolCalls)
    && isCount(value.failedToolCalls)
    && isCount(value.retries)
    && isCount(value.userInterventions)
    && typeof value.verified === 'boolean'
    && typeof value.qualityPassed === 'boolean'
    // A verified episode is emitted only after the quality gate passes.
    && value.qualityPassed === value.verified
    && (value.lastFailure === undefined || (isCount(value.failedToolCalls) && value.failedToolCalls > 0
      && typeof value.lastFailure === 'string'
      && ['unconfirmed', 'target', 'context', 'transport', 'quota', 'permission', 'invalid-input', 'output-limit'].includes(value.lastFailure)))
    && (value.uniformFailures === undefined || (value.uniformFailures === true && value.lastFailure !== undefined
      && value.failedToolCalls > 1 && Array.isArray(value.failedTools) && value.failedTools.length === 1))
    && (value.failedTools === undefined || (Array.isArray(value.failedTools)
      && value.failedTools.length <= 8
      && value.failedTools.every(name => typeof name === 'string' && /^[a-zA-Z0-9_.:-]{1,96}$/u.test(name))))
}
