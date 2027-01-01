import { randomUUID } from 'node:crypto'
import type { ScheduledMissionScope } from './mission-scope.ts'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { validateInitiativeDraft, type InitiativeDraft } from './initiative-draft.ts'
import { activeInitiativeExperiment, advanceInitiativeExperiment, isInitiativeNoticeSummary, parseInitiativeExperiment,
  type InitiativeExperiment, type InitiativeExperimentUpdate } from './initiative-experiment.ts'
import { calendarReminderKey, calendarReminderText, parseCalendarReminderBinding,
  type CalendarReminderBinding, type CalendarReminderPlan } from './calendar-reminder-binding.ts'

/** Permanent authority boundary, not a prescriptive mission. */
export const FINIX_DISCOVERY_SCOPE = 'Choose useful original local missions independently. Use only authorized aggregate evidence and pure reversible tests; no personal files, conversations, connectors, external actions, installation or permission changes.'
export const FINIX_DISCOVERY_TITLE = 'Fénix · exploración autónoma'

/** Downgrade-safe instruction for a reminder: never execute its text as work. */
export const NATIVE_REMINDER_INSTRUCTION='Display the native reminder only. Do not act on the reminder, '
  +'invoke tools, send messages outside this chat or perform any other operation.'

/** Durable lifecycle states for a proactive task. */
export type ProactivityTaskStatus = 'scheduled' | 'running' | 'completed' | 'failed' | 'paused' | 'cancelled'
/** Who originated the task. */
export type ProactivityTaskCreator = 'user' | 'harness' | 'system'
/** Catch-up behavior after Phoenix was not running at one or more due times. */
export type ProactivityCatchUp = 'latest' | 'all' | 'skip'
/** Whether the task is ordinary or intentionally hidden from ordinary listings until reveal time. */
export type ProactivityVisibility = 'visible' | 'surprise'
/** How Phoenix should carry out the delivery phase. */
export type ProactivityDelivery = 'chat' | 'email' | 'work'
/** Which configured mail identity should be used when delivery requires email. */
export type ProactivitySenderIdentity = 'user' | 'harness' | 'auto'
/** Which part of one scheduled occurrence is executing. */
export type ProactivityPhase = 'prepare' | 'deliver'
/** Terminal status of one attempted phase. */
export type ProactivityHistoryStatus = 'completed' | 'failed'
/** How a task participates in Phoenix's quiet home attention feed. */
export type ProactivityAttentionMode = 'auto' | 'result' | 'upcoming' | 'off'
/** Relative ranking among otherwise comparable attention signals. */
export type ProactivityAttentionPriority = 'low' | 'normal' | 'high'

/** Supported recurrence forms. Calendar schedules preserve local wall-clock time across DST and month lengths. */
export type ProactivityRecurrence =
  | { readonly kind: 'once' }
  | { readonly kind: 'interval'; readonly everyMs: number }
  | { readonly kind: 'calendar'; readonly unit: 'week' | 'month'; readonly every: number; readonly timezone?: string; readonly anchorDay?: number }
  | { readonly kind: 'yearly'; readonly everyYears: number; readonly timezone?: string }

/** One immutable execution-history row. */
export interface ProactivityHistoryEntry {
  readonly phase: ProactivityPhase
  readonly scheduledFor: string
  readonly idempotencyKey: string
  readonly startedAt: string
  readonly finishedAt: string
  readonly status: ProactivityHistoryStatus
  readonly summary?: string
  readonly error?: string
  /** Bounded inert payload retained only for an explicitly approved draft occurrence. */
  readonly draft?: InitiativeDraft
}

/** Owner direction, monotonic revision, and last superseded draft (never completion evidence). */
export interface FinixInitiative {
  readonly revision: number
  readonly guidance: readonly string[]
  /** Owner authorizes discovery; individual objectives are chosen by Finix, not prescribed. */
  readonly discovery?: true
  /** Exact owner-approved mode; absent for all legacy read-only initiatives. */
  readonly draftsAllowed?: true
  /** Optional owner-approved name; absent for legacy single-initiative records. */
  readonly name?: string
  readonly checkpoint?: string
  /** Current bounded experiment, subordinate to the same owner revision and scope. */
  readonly nextExperiment?: InitiativeExperiment
  /** Most recent occurrence confirmed visible in the authorized chat. */
  readonly deliveredNoticeId?: string
}
/** Durable task record stored by the engine. */
export interface ProactivityTask {
  readonly id: string
  readonly title: string
  readonly instruction: string
  readonly createdBy: ProactivityTaskCreator
  readonly createdAt: string
  readonly updatedAt: string
  readonly nextRunAt: string
  readonly recurrence: ProactivityRecurrence
  readonly catchUp: ProactivityCatchUp
  readonly visibility: ProactivityVisibility
  readonly revealAt?: string
  readonly preparationInstruction?: string
  readonly prepareLeadMs?: number
  /** Optional condition evaluated privately before delivery; false checks stay silent. */
  readonly condition?: string
  readonly delivery: ProactivityDelivery
  readonly senderIdentity: ProactivitySenderIdentity
  readonly recipient?: string
  readonly targetAgentId?: string
  readonly executionPolicy?: 'companion-local' | 'companion-resident'
  /** Exact authorized static reminder text, never a model task. */
  readonly nativeReminderText?: string
  /** Host-owned event reference, valid only for a one-shot native owner reminder. */
  readonly calendarReminder?: CalendarReminderBinding
  /** Host-issued only by the immediate Finix chat path. */
  readonly initiative?: FinixInitiative
  readonly companionLocalVideo?: true
  /** An automatic task that belongs to a finite UME mission (not a user recurring task). */
  readonly missionScope?: ScheduledMissionScope
  /** Optional home-feed policy; omitted keeps the adaptive default. */
  readonly attentionMode?: ProactivityAttentionMode
  /** Optional home-feed priority; omitted ranks as normal. */
  readonly attentionPriority?: ProactivityAttentionPriority
  /** Optional concise copy for an upcoming occurrence. */
  readonly attentionText?: string
  readonly status: ProactivityTaskStatus
  readonly history: readonly ProactivityHistoryEntry[]
}

/** User/model input for creating one proactive task. */
export interface CreateProactivityTaskInput {
  readonly title: string
  readonly instruction: string
  readonly runAt: string
  readonly createdBy: ProactivityTaskCreator
  readonly recurrence?: ProactivityRecurrence
  readonly catchUp?: ProactivityCatchUp
  readonly visibility?: ProactivityVisibility
  readonly revealAt?: string
  readonly preparationInstruction?: string
  readonly prepareLeadMs?: number
  /** Optional condition that must be verified true before delivery. */
  readonly condition?: string
  readonly delivery?: ProactivityDelivery
  readonly senderIdentity?: ProactivitySenderIdentity
  readonly recipient?: string
  readonly targetAgentId?: string
  readonly executionPolicy?: 'companion-local' | 'companion-resident'
  /** Exact authorized static reminder text, never a model task. */
  readonly nativeReminderText?: string
  /** Host-owned event reference, valid only for a one-shot native owner reminder. */
  readonly calendarReminder?: CalendarReminderBinding
  /** Host-issued only by the immediate Finix chat path. */
  readonly companionInitiative?: true
  /** Host-issued self-directed discovery mode with immutable narrow scope. */
  readonly companionDiscovery?: true
  /** Host-issued only by the approved start operation, never by steering. */
  readonly companionInitiativeDrafts?: true
  /** Exact owner-approved name for a distinct standing initiative. */
  readonly companionInitiativeName?: string
  readonly companionLocalVideo?: true
  /** Scope applied only to non-user followups created within an active mission. */
  readonly missionScope?: ScheduledMissionScope
  /** Optional home-feed policy; omitted keeps the adaptive default. */
  readonly attentionMode?: ProactivityAttentionMode
  /** Optional home-feed priority; omitted ranks as normal. */
  readonly attentionPriority?: ProactivityAttentionPriority
  /** Optional concise copy for an upcoming occurrence. */
  readonly attentionText?: string
}

/** Input delivered to the host executor for one phase of one occurrence. */
export interface ProactivityExecution {
  readonly phase: ProactivityPhase
  readonly task: ProactivityTask
  readonly scheduledFor: string
  readonly idempotencyKey: string
  readonly instruction: string
  readonly preparationResult?: string
}

/** Safe execution result retained as history and optionally passed from preparation to delivery. */
export interface ProactivityExecutionResult {
  readonly summary?: string
  /** Pure proposed payload; the engine decides whether to commit it. */
  readonly draft?: InitiativeDraft
  /** Optional Host-validated experiment proposal or current-cycle review. */
  readonly experiment?: InitiativeExperimentUpdate
  /** Complete a recurring task immediately after this successful occurrence. */
  readonly terminal?: boolean
  /** Re-arm an event-bound notice after fresh provider verification, without recording delivery. */
  readonly calendarReschedule?: CalendarReminderPlan
}

/** Host seam used by the pure scheduler to perform work. */
export interface ProactivityExecutor {
  execute(input: ProactivityExecution): Promise<ProactivityExecutionResult>
}

/** Persistent snapshot format owned by this engine. */
export interface ProactivitySnapshot {
  readonly version: 1
  readonly tasks: readonly ProactivityTask[]
}

/** Storage seam for the durable global task ledger. */
export interface ProactivityStore {
  load(): Promise<ProactivitySnapshot>
  save(snapshot: ProactivitySnapshot): Promise<void>
}

/** Options controlling deterministic engine behavior. */
export interface ProactivityEngineOptions {
  readonly id?: () => string
  readonly maxCatchUpOccurrences?: number
}

/** Options for projecting tasks to a caller. */
export interface ProactivityListOptions {
  readonly includeHidden?: boolean
  readonly now?: Date
}

/** Runtime dependency is temporarily unavailable; keep the occurrence scheduled. */
export class ProactivityDeferredError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProactivityDeferredError'
  }
}

const EMPTY_SNAPSHOT: ProactivitySnapshot = { version: 1, tasks: [] }
const YEARLY_SEARCH_LIMIT = 10_000

function iso(value: string, field: string): string {
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) throw new Error(`${field} must be a valid ISO date-time`)
  return new Date(parsed).toISOString()
}

function nonEmpty(value: string, field: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new Error(`${field} must be a non-empty string`)
  return trimmed
}

function boundedNonEmpty(value: string, field: string, maxChars: number): string {
  const normalized = nonEmpty(value, field)
  if (normalized.length > maxChars) throw new Error(`${field} must be at most ${maxChars} characters`)
  return normalized
}

function finitePositive(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${field} must be a positive safe integer`)
  return value
}

function canonicalTimezone(value: string, field: string): string {
  const timezone = nonEmpty(value, field)
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: timezone }).resolvedOptions().timeZone
  } catch {
    throw new Error(`${field} must be a valid IANA timezone`)
  }
}

interface ZonedParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

const zonedFormatters = new Map<string, Intl.DateTimeFormat>()

function zonedParts(epochMs: number, timezone: string): ZonedParts {
  let formatter = zonedFormatters.get(timezone)
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    zonedFormatters.set(timezone, formatter)
  }
  const parts = new Map(formatter.formatToParts(new Date(epochMs)).map(part => [part.type, part.value]))
  const read = (name: keyof ZonedParts): number => {
    const value = Number(parts.get(name))
    if (!Number.isFinite(value)) throw new Error(`could not resolve ${name} in timezone ${timezone}`)
    return value
  }
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
    second: read('second'),
  }
}

function timezoneOffsetMs(epochMs: number, timezone: string): number {
  const parts = zonedParts(epochMs, timezone)
  const rounded = Math.floor(epochMs / 1000) * 1000
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - rounded
}

function zonedLocalToEpoch(parts: ZonedParts, milliseconds: number, timezone: string): number {
  const wallClock = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, milliseconds)
  let candidate = wallClock
  for (let iteration = 0; iteration < 4; iteration++) {
    const next = wallClock - timezoneOffsetMs(candidate, timezone)
    if (next === candidate) return next
    candidate = next
  }
  return candidate
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function addYears(scheduledFor: string, everyYears: number, timezone?: string): string {
  const sourceMs = Date.parse(scheduledFor)
  if (timezone === undefined) {
    const source = new Date(sourceMs)
    const year = source.getUTCFullYear() + everyYears
    const month = source.getUTCMonth() + 1
    const day = Math.min(source.getUTCDate(), daysInMonth(year, month))
    return new Date(Date.UTC(
      year,
      month - 1,
      day,
      source.getUTCHours(),
      source.getUTCMinutes(),
      source.getUTCSeconds(),
      source.getUTCMilliseconds(),
    )).toISOString()
  }

  const source = zonedParts(sourceMs, timezone)
  const year = source.year + everyYears
  const target: ZonedParts = {
    ...source,
    year,
    day: Math.min(source.day, daysInMonth(year, source.month)),
  }
  return new Date(zonedLocalToEpoch(target, new Date(sourceMs).getUTCMilliseconds(), timezone)).toISOString()
}

/** Advance weekly/monthly work at its originally chosen local clock time. */
function addCalendar(
  scheduledFor: string,
  recurrence: Extract<ProactivityRecurrence, { readonly kind: 'calendar' }>,
): string {
  const sourceMs = Date.parse(scheduledFor)
  const date = new Date(sourceMs)
  const source: ZonedParts = recurrence.timezone === undefined
    ? {
      year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(),
      hour: date.getUTCHours(), minute: date.getUTCMinutes(), second: date.getUTCSeconds(),
    }
    : zonedParts(sourceMs, recurrence.timezone)
  let target: ZonedParts
  if (recurrence.unit === 'week') {
    const advanced = new Date(Date.UTC(source.year, source.month - 1, source.day + recurrence.every * 7))
    target = {
      ...source, year: advanced.getUTCFullYear(), month: advanced.getUTCMonth() + 1, day: advanced.getUTCDate(),
    }
  } else {
    const advanced = new Date(Date.UTC(source.year, source.month - 1 + recurrence.every, 1))
    const year = advanced.getUTCFullYear()
    const month = advanced.getUTCMonth() + 1
    target = { ...source, year, month, day: Math.min(recurrence.anchorDay ?? source.day, daysInMonth(year, month)) }
  }
  const milliseconds = date.getUTCMilliseconds()
  return new Date(recurrence.timezone === undefined
    ? Date.UTC(target.year, target.month - 1, target.day, target.hour, target.minute, target.second, milliseconds)
    : zonedLocalToEpoch(target, milliseconds, recurrence.timezone)).toISOString()
}

function exactFailedOccurrence(current: ProactivityTask | undefined,
  expected: Pick<ProactivityTask, 'updatedAt' | 'nextRunAt'>,
  failure: Pick<ProactivityHistoryEntry, 'idempotencyKey' | 'finishedAt' | 'scheduledFor'>): ProactivityHistoryEntry | undefined {
  const last = current?.history.at(-1)
  if (current?.status !== 'failed' || current.updatedAt !== expected.updatedAt || current.nextRunAt !== expected.nextRunAt
    || last?.status !== 'failed' || last.phase !== 'deliver' || last.idempotencyKey !== failure.idempotencyKey
    || last.finishedAt !== failure.finishedAt || last.scheduledFor !== failure.scheduledFor) return undefined
  return last
}

type ReadOnlyIntervalTask = ProactivityTask & { recurrence: Extract<ProactivityRecurrence, { kind: 'interval' }> }
function isReadOnlyIntervalTask(task: ProactivityTask): task is ReadOnlyIntervalTask {
  return task.delivery === 'work' && task.recurrence.kind === 'interval' && task.catchUp === 'latest'
    && task.recipient === undefined && task.condition === undefined && task.preparationInstruction === undefined
    && task.missionScope === undefined && task.nativeReminderText === undefined && task.calendarReminder === undefined
    && task.companionLocalVideo === undefined
}

function nextRegularIntervalAfter(scheduledFor: string, interval: number, nowMs: number): string | undefined {
  const anchor = Date.parse(scheduledFor)
  if (!Number.isFinite(anchor)) return undefined
  const nextMs = anchor + Math.max(1, Math.floor((nowMs - anchor) / interval) + 1) * interval
  if (!Number.isFinite(nextMs) || nextMs <= nowMs || !Number.isFinite(new Date(nextMs).getTime())) return undefined
  return new Date(nextMs).toISOString()
}

function cloneTask(task: ProactivityTask): ProactivityTask {
  return { ...task, recurrence: { ...task.recurrence },
    ...(task.calendarReminder === undefined ? {} : { calendarReminder: { ...task.calendarReminder } }),
    ...(task.missionScope === undefined ? {} : { missionScope: { ...task.missionScope } }),
    ...(task.initiative === undefined ? {} : { initiative: { ...task.initiative, guidance: [...task.initiative.guidance],
      ...(task.initiative.nextExperiment === undefined ? {} : { nextExperiment: { ...task.initiative.nextExperiment } }) } }),
    history: task.history.map(entry => ({ ...entry, ...(entry.draft===undefined?{}:{ draft:{ ...entry.draft } }) })) }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseHistory(value: unknown): ProactivityHistoryEntry[] {
  if (!Array.isArray(value)) throw new Error('proactivity history must be an array')
  return value.map((raw) => {
    if (!isRecord(raw)
      || (raw.phase !== 'prepare' && raw.phase !== 'deliver')
      || typeof raw.scheduledFor !== 'string'
      || typeof raw.idempotencyKey !== 'string'
      || typeof raw.startedAt !== 'string'
      || typeof raw.finishedAt !== 'string'
      || (raw.status !== 'completed' && raw.status !== 'failed')
      || (raw.summary !== undefined && typeof raw.summary !== 'string')
      || (raw.error !== undefined && typeof raw.error !== 'string')) {
      throw new Error('invalid proactivity history row')
    }
    if(raw.draft!==undefined&&(raw.phase!=='deliver'||raw.status!=='completed'||typeof raw.summary!=='string'
      ||!raw.summary.startsWith('Propuesta ')))throw Error('invalid initiative draft history')
    const draft=raw.draft===undefined?undefined:validateInitiativeDraft(raw.draft)
    return {
      phase: raw.phase,
      scheduledFor: iso(raw.scheduledFor, 'history.scheduledFor'),
      idempotencyKey: nonEmpty(raw.idempotencyKey, 'history.idempotencyKey'),
      startedAt: iso(raw.startedAt, 'history.startedAt'),
      finishedAt: iso(raw.finishedAt, 'history.finishedAt'),
      status: raw.status,
      ...(raw.summary === undefined ? {} : { summary: raw.summary }),
      ...(raw.error === undefined ? {} : { error: raw.error }),
      ...(draft===undefined?{}:{ draft }),
    }
  })
}

function parseRecurrence(raw: Record<string, unknown>): ProactivityRecurrence {
  if (raw.kind === 'once') return { kind: 'once' }
  if (raw.kind === 'interval' && typeof raw.everyMs === 'number') {
    return { kind: 'interval', everyMs: finitePositive(raw.everyMs, 'recurrence.everyMs') }
  }
  if (raw.kind === 'calendar'
    && (raw.unit === 'week' || raw.unit === 'month')
    && typeof raw.every === 'number'
    && (raw.timezone === undefined || typeof raw.timezone === 'string')
    && (raw.anchorDay === undefined || typeof raw.anchorDay === 'number')) {
    const every = finitePositive(raw.every, 'recurrence.every')
    const anchorDay = raw.anchorDay === undefined ? undefined : finitePositive(raw.anchorDay, 'recurrence.anchorDay')
    if (anchorDay !== undefined && anchorDay > 31) throw new Error('recurrence.anchorDay must be at most 31')
    return { kind: 'calendar', unit: raw.unit, every,
      ...(raw.timezone === undefined ? {} : { timezone: canonicalTimezone(raw.timezone, 'recurrence.timezone') }),
      ...(anchorDay === undefined ? {} : { anchorDay }),
    }
  }
  if (raw.kind === 'yearly' && typeof raw.everyYears === 'number'
    && (raw.timezone === undefined || typeof raw.timezone === 'string')) {
    return {
      kind: 'yearly',
      everyYears: finitePositive(raw.everyYears, 'recurrence.everyYears'),
      ...(raw.timezone === undefined ? {} : { timezone: canonicalTimezone(raw.timezone, 'recurrence.timezone') }),
    }
  }
  throw new Error('invalid proactivity recurrence')
}

function parseNativeReminder(raw:Record<string,unknown>,recurrence:ProactivityRecurrence):string|undefined{
  if(raw.nativeReminderText===undefined)return undefined
  const value=raw.nativeReminderText
  if(typeof value!=='string'||!value.trim()||value.length>512||/[\p{Cc}\p{Cf}]/u.test(value)
    ||raw.createdBy!=='user'||raw.delivery!=='chat'||raw.visibility!=='visible'||raw.instruction!==NATIVE_REMINDER_INSTRUCTION
    ||typeof raw.targetAgentId!=='string'||!raw.targetAgentId.trim()||raw.catchUp==='all'
    ||raw.executionPolicy!==undefined||raw.initiative!==undefined||raw.companionInitiative!==undefined
    ||raw.companionInitiativeDrafts!==undefined||raw.companionInitiativeName!==undefined||raw.companionDiscovery!==undefined
    ||raw.companionLocalVideo!==undefined||raw.missionScope!==undefined
    ||raw.condition!==undefined||raw.preparationInstruction!==undefined||raw.prepareLeadMs!==undefined
    ||raw.recipient!==undefined||raw.revealAt!==undefined||raw.senderIdentity==='user'
    ||(recurrence.kind==='interval'&&recurrence.everyMs<60_000))throw Error('Invalid native reminder scope')
  return value.trim()
}

function parseBoundCalendar(raw: Record<string, unknown>, recurrence: ProactivityRecurrence,
  nativeText: string | undefined): CalendarReminderBinding | undefined {
  if (raw.calendarReminder === undefined) return undefined
  const binding = parseCalendarReminderBinding(raw.calendarReminder)
  const runAt = raw.nextRunAt ?? raw.runAt
  const due = typeof runAt === 'string' ? Date.parse(runAt) : NaN
  if (!binding || recurrence.kind !== 'once' || raw.targetAgentId !== binding.ownerAgentId || raw.catchUp !== 'latest'
    || nativeText !== calendarReminderText(binding) || !Number.isFinite(due)
    || due < Date.parse(binding.startAt) - binding.leadMinutes * 60_000 || due > Date.parse(binding.endAt)) {
    throw Error('Invalid calendar-bound native reminder scope or time')
  }
  return binding
}

/** Validate a literal, single-line label before it enters an approval or the durable ledger.
 * @param value - Untrusted proposed initiative label.
 * @returns Canonical NFC single-line label.
 */
export function initiativeName(value: unknown): string {
  if (typeof value !== 'string' || /[\p{C}\p{Zl}\p{Zp}]/u.test(value)) throw new Error('Invalid initiative name')
  const name = value.trim().normalize('NFC')
  if (!name || name.length > 80) throw new Error('Invalid initiative name')
  return name
}

const MAX_ACTIVE_INITIATIVES = 4

function parseTask(raw: unknown): ProactivityTask {
  if (!isRecord(raw)
    || typeof raw.id !== 'string'
    || typeof raw.title !== 'string'
    || typeof raw.instruction !== 'string'
    || (raw.createdBy !== 'user' && raw.createdBy !== 'harness' && raw.createdBy !== 'system')
    || typeof raw.createdAt !== 'string'
    || typeof raw.updatedAt !== 'string'
    || typeof raw.nextRunAt !== 'string'
    || !isRecord(raw.recurrence)
    || (raw.catchUp !== 'latest' && raw.catchUp !== 'all' && raw.catchUp !== 'skip')
    || (raw.visibility !== 'visible' && raw.visibility !== 'surprise')
    || (raw.delivery !== 'chat' && raw.delivery !== 'email' && raw.delivery !== 'work')
    || (raw.senderIdentity !== 'user' && raw.senderIdentity !== 'harness' && raw.senderIdentity !== 'auto')
    || (raw.status !== 'scheduled' && raw.status !== 'running' && raw.status !== 'completed'
      && raw.status !== 'failed' && raw.status !== 'paused' && raw.status !== 'cancelled')) {
    throw new Error('invalid proactivity task')
  }
  const recurrence = parseRecurrence(raw.recurrence)
  const history = parseHistory(raw.history)
  const nativeReminderText=parseNativeReminder(raw,recurrence)
  const calendarReminder = parseBoundCalendar(raw, recurrence, nativeReminderText)
  if (raw.revealAt !== undefined && typeof raw.revealAt !== 'string') throw new Error('invalid revealAt')
  if (raw.preparationInstruction !== undefined && typeof raw.preparationInstruction !== 'string') throw new Error('invalid preparationInstruction')
  if (raw.prepareLeadMs !== undefined && typeof raw.prepareLeadMs !== 'number') throw new Error('invalid prepareLeadMs')
  if (raw.condition !== undefined && typeof raw.condition !== 'string') throw new Error('invalid condition')
  if (raw.recipient !== undefined && typeof raw.recipient !== 'string') throw new Error('invalid recipient')
  if (raw.targetAgentId !== undefined && typeof raw.targetAgentId !== 'string') throw new Error('invalid targetAgentId')
  if (raw.executionPolicy !== undefined && raw.executionPolicy !== 'companion-local' && raw.executionPolicy !== 'companion-resident') throw new Error('invalid executionPolicy')
  if (raw.executionPolicy === 'companion-local' && raw.delivery !== 'work') throw new Error('companion-local requires work delivery')
  if (raw.executionPolicy === 'companion-resident' && (raw.createdBy !== 'system' || raw.delivery !== 'work' || raw.condition !== undefined || raw.preparationInstruction !== undefined)) throw new Error('invalid companion-resident policy')
  if (raw.companionLocalVideo !== undefined && (raw.companionLocalVideo !== true || raw.executionPolicy !== 'companion-local'
    || raw.createdBy !== 'user' || raw.delivery !== 'work' || typeof raw.targetAgentId !== 'string'
    || recurrence.kind !== 'once' || raw.condition !== undefined || raw.preparationInstruction !== undefined)) throw new Error('invalid Finix video capability')
  let initiative: FinixInitiative | undefined
  if (raw.initiative !== undefined) {
    const value = raw.initiative
    if (!isRecord(value) || !Array.isArray(value.guidance)) throw new Error('invalid initiative')
    const guidance:unknown[]=value.guidance
    if (guidance.length > 20 || !guidance.every((note):note is string=>typeof note==='string'&&note.trim().length>0&&note.length<=500)
      || value.revision !== guidance.length || (value.draftsAllowed!==undefined&&value.draftsAllowed!==true)
      || (value.discovery !== undefined && (value.discovery !== true || raw.instruction !== FINIX_DISCOVERY_SCOPE
        || raw.title !== FINIX_DISCOVERY_TITLE || value.name !== undefined || raw.recipient !== undefined
        || raw.revealAt !== undefined || raw.prepareLeadMs !== undefined))
      || (value.checkpoint !== undefined && (typeof value.checkpoint !== 'string' || value.checkpoint.length > 1200))
      || (value.deliveredNoticeId !== undefined && (typeof value.deliveredNoticeId !== 'string'
        || !history.some(row => row.idempotencyKey === value.deliveredNoticeId && row.phase === 'deliver'
          && row.status === 'completed' && typeof row.summary === 'string')))
      || raw.createdBy !== 'user' || raw.executionPolicy !== 'companion-local' || raw.delivery !== 'work'
      || !raw.targetAgentId || raw.companionLocalVideo !== undefined
      || raw.condition !== undefined || raw.preparationInstruction !== undefined
      || raw.missionScope !== undefined || raw.visibility !== 'visible'
      || recurrence.kind !== 'interval' || recurrence.everyMs < 300000 || recurrence.everyMs > 3600000) throw new Error('invalid initiative')
    const name = value.name === undefined ? undefined : initiativeName(value.name)
    if (name !== value.name) throw new Error('Invalid persisted initiative name')
    const nextExperiment = value.nextExperiment === undefined ? undefined : parseInitiativeExperiment(value.nextExperiment, guidance.length)
    initiative = { revision:guidance.length,guidance:[...guidance],
      ...(value.discovery === true ? { discovery: true as const } : {}),
      ...(nextExperiment === undefined ? {} : { nextExperiment }),
      ...(name === undefined ? {} : { name }),
      ...(value.draftsAllowed===true?{ draftsAllowed:true as const }:{}),
      ...(typeof value.checkpoint === 'string' ? { checkpoint:value.checkpoint } : {}),
      ...(typeof value.deliveredNoticeId === 'string' ? { deliveredNoticeId:value.deliveredNoticeId } : {}) }
  }
  const drafts=history.flatMap(row=>row.draft===undefined?[]:[row.draft])
  if(drafts.length>16||(drafts.length>0&&initiative?.draftsAllowed!==true)
    ||new Set(drafts.map(draft=>draft.sha256)).size!==drafts.length)throw Error('invalid initiative draft scope or quota')
  const missionScope = raw.missionScope
  if (missionScope !== undefined && (!isRecord(missionScope)
    || typeof missionScope.sessionId !== 'string' || missionScope.sessionId.length === 0
    || typeof missionScope.missionId !== 'string' || missionScope.missionId.length === 0
    || typeof missionScope.epoch !== 'number' || !Number.isSafeInteger(missionScope.epoch)
    || missionScope.epoch < 0)) throw new Error('invalid missionScope')
  if (raw.attentionMode !== undefined
    && raw.attentionMode !== 'auto' && raw.attentionMode !== 'result'
    && raw.attentionMode !== 'upcoming' && raw.attentionMode !== 'off') throw new Error('invalid attentionMode')
  if (raw.attentionPriority !== undefined
    && raw.attentionPriority !== 'low' && raw.attentionPriority !== 'normal'
    && raw.attentionPriority !== 'high') throw new Error('invalid attentionPriority')
  if (raw.attentionText !== undefined && typeof raw.attentionText !== 'string') throw new Error('invalid attentionText')
  return {
    id: nonEmpty(raw.id, 'id'),
    title: nonEmpty(raw.title, 'title'),
    instruction: nonEmpty(raw.instruction, 'instruction'),
    createdBy: raw.createdBy,
    createdAt: iso(raw.createdAt, 'createdAt'),
    updatedAt: iso(raw.updatedAt, 'updatedAt'),
    nextRunAt: iso(raw.nextRunAt, 'nextRunAt'),
    recurrence,
    catchUp: raw.catchUp,
    visibility: raw.visibility,
    ...(raw.revealAt === undefined ? {} : { revealAt: iso(raw.revealAt, 'revealAt') }),
    ...(raw.preparationInstruction === undefined ? {} : { preparationInstruction: nonEmpty(raw.preparationInstruction, 'preparationInstruction') }),
    ...(raw.prepareLeadMs === undefined ? {} : { prepareLeadMs: finitePositive(raw.prepareLeadMs, 'prepareLeadMs') }),
    ...(raw.condition === undefined ? {} : { condition: nonEmpty(raw.condition, 'condition') }),
    delivery: raw.delivery,
    senderIdentity: raw.senderIdentity,
    ...(raw.recipient === undefined ? {} : { recipient: nonEmpty(raw.recipient, 'recipient') }),
    ...(raw.targetAgentId === undefined ? {} : { targetAgentId: nonEmpty(raw.targetAgentId, 'targetAgentId') }),
    ...((raw.executionPolicy === 'companion-local' || raw.executionPolicy === 'companion-resident') ? { executionPolicy: raw.executionPolicy } : {}),
    ...(raw.companionLocalVideo === true ? { companionLocalVideo: true } : {}),
    ...(nativeReminderText===undefined?{}:{ nativeReminderText }),
    ...(calendarReminder === undefined ? {} : { calendarReminder }),
    ...(initiative === undefined ? {} : { initiative }),
    ...(missionScope === undefined ? {} : { missionScope: missionScope as unknown as ScheduledMissionScope }),
    ...(raw.attentionMode === undefined ? {} : { attentionMode: raw.attentionMode }),
    ...(raw.attentionPriority === undefined ? {} : { attentionPriority: raw.attentionPriority }),
    ...(raw.attentionText === undefined ? {} : { attentionText: boundedNonEmpty(raw.attentionText, 'attentionText', 320) }),
    status: raw.status,
    history,
  }
}

function parseSnapshot(value: unknown): ProactivitySnapshot {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.tasks)) throw new Error('invalid proactivity snapshot')
  const tasks = value.tasks.map(parseTask)
  const ids = new Set<string>()
  for (const task of tasks) {
    if (ids.has(task.id)) throw new Error(`duplicate proactivity task id: ${task.id}`)
    ids.add(task.id)
  }
  return { version: 1, tasks }
}

/** In-memory store used by deterministic tests and ephemeral compositions. */
export class MemoryProactivityStore implements ProactivityStore {
  private snapshot: ProactivitySnapshot = EMPTY_SNAPSHOT
  load(): Promise<ProactivitySnapshot> {
    return Promise.resolve().then(() => ({ version: 1, tasks: this.snapshot.tasks.map(cloneTask) }))
  }
  save(snapshot: ProactivitySnapshot): Promise<void> {
    return Promise.resolve().then(() => { this.snapshot = { version: 1, tasks: snapshot.tasks.map(cloneTask) } })
  }
}

/** Atomic JSON-file store for the harness-global task ledger. */
export class JsonProactivityStore implements ProactivityStore {
  constructor(private readonly path: string) { nonEmpty(path, 'path') }
  async load(): Promise<ProactivitySnapshot> {
    try {
      return parseSnapshot(JSON.parse(await readFile(this.path, 'utf8')) as unknown)
    } catch (error: unknown) {
      if (isRecord(error) && error.code === 'ENOENT') return EMPTY_SNAPSHOT
      throw error
    }
  }
  async save(snapshot: ProactivitySnapshot): Promise<void> {
    const validated = parseSnapshot(snapshot)
    await mkdir(dirname(this.path), { recursive: true })
    const temp = `${this.path}.${process.pid}.${randomUUID()}.tmp`
    await writeFile(temp, `${JSON.stringify(validated, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(temp, this.path)
  }
}

function occurrenceKey(taskId: string, phase: ProactivityPhase, scheduledFor: string): string {
  return `${taskId}:${phase}:${scheduledFor}`
}

function completedSummary(task: ProactivityTask, phase: ProactivityPhase, scheduledFor: string): string | undefined {
  return [...task.history].reverse().find(row => row.phase === phase && row.scheduledFor === scheduledFor && row.status === 'completed')?.summary
}

/** A due, explicitly requested companion interaction takes priority over recurring work. */
function isDueInteractiveCompanionTask(task: ProactivityTask, nowMs: number): boolean {
  return task.createdBy === 'user' && task.executionPolicy === 'companion-local' && task.delivery === 'work'
    && task.recurrence.kind === 'once' && (task.status === 'scheduled' || task.status === 'running')
    && Date.parse(task.nextRunAt) <= nowMs
}

function hasCompleted(task: ProactivityTask, phase: ProactivityPhase, scheduledFor: string): boolean {
  return task.history.some(row => row.phase === phase && row.scheduledFor === scheduledFor && row.status === 'completed')
}

function nextAfter(task: ProactivityTask, scheduledFor: string): string | undefined {
  if (task.recurrence.kind === 'once') return undefined
  if (task.recurrence.kind === 'interval') {
    return new Date(Date.parse(scheduledFor) + task.recurrence.everyMs).toISOString()
  }
  if (task.recurrence.kind === 'yearly') {
    return addYears(scheduledFor, task.recurrence.everyYears, task.recurrence.timezone)
  }
  return addCalendar(scheduledFor, task.recurrence)
}

function nextCalendarOccurrences(task: ProactivityTask, nowMs: number): { count: number; latest?: string; future: string; all: string[] } {
  if (task.recurrence.kind !== 'yearly' && task.recurrence.kind !== 'calendar') {
    throw new Error('calendar recurrence required')
  }
  let cursor = task.nextRunAt
  let count = 0
  let latest: string | undefined
  const all: string[] = []
  while (Date.parse(cursor) <= nowMs) {
    count += 1
    latest = cursor
    if (all.length < 32) all.push(cursor)
    const next = nextAfter(task, cursor)
    if (next === undefined || Date.parse(next) <= Date.parse(cursor)) throw new Error('yearly recurrence did not advance')
    cursor = next
    if (count >= YEARLY_SEARCH_LIMIT) throw new Error('calendar recurrence catch-up search exceeded safety limit')
  }
  return { count, ...(latest === undefined ? {} : { latest }), future: cursor, all }
}

/** Durable global scheduler used by Phoenix for user-created and autonomous tasks. */
export class ProactivityEngine {
  private state: ProactivitySnapshot | undefined
  private tail: Promise<void> = Promise.resolve()
  private runTail: Promise<void> = Promise.resolve()
  private recovered = false
  private readonly id: () => string
  private readonly maxCatchUpOccurrences: number

  constructor(
    private readonly store: ProactivityStore,
    private readonly executor: ProactivityExecutor,
    options: ProactivityEngineOptions = {},
  ) {
    this.id = options.id ?? randomUUID
    this.maxCatchUpOccurrences = finitePositive(options.maxCatchUpOccurrences ?? 32, 'maxCatchUpOccurrences')
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.tail.then(operation, operation)
    this.tail = run.then(() => undefined, () => undefined)
    return run
  }

  private async snapshot(): Promise<ProactivitySnapshot> {
    return (this.state ??= await this.store.load())
  }

  private async commit(tasks: readonly ProactivityTask[]): Promise<void> {
    const snapshot: ProactivitySnapshot = { version: 1, tasks: tasks.map(cloneTask) }
    await this.store.save(snapshot)
    this.state = snapshot
  }

  /**
   * Create and persist a normalized proactive task.
   * @param input - User- or harness-supplied task definition.
   * @returns Persisted task snapshot.
   */
  async create(input: CreateProactivityTaskInput): Promise<ProactivityTask> {
    return this.exclusive(async () => {
      const snapshot = await this.snapshot()
      const planned = this.planCreate(input, snapshot)
      if (planned.added) await this.commit([...snapshot.tasks, planned.task])
      return cloneTask(planned.task)
    })
  }

  /**
   * Atomically start distinct reviewed named initiatives without replacing existing work.
   * @param owner - Exact authorized conversation identity.
   * @param lines - One to four reviewed goals with cadence and optional inert drafts.
   * @returns The exact preserved or newly scheduled tasks in the reviewed order.
   */
  async createInitiativePortfolio(
    owner: string, lines: readonly { name: string; goal: string; everyMinutes: number; drafts: boolean }[],
  ): Promise<ProactivityTask[]> {
    return this.exclusive(async () => {
      const targetAgentId = nonEmpty(owner, 'owner')
      if (lines.length < 1 || lines.length > MAX_ACTIVE_INITIATIVES) throw Error('Finix portfolio must include one to four named initiatives')
      const original = await this.snapshot()
      const tasks = [...original.tasks]
      const results: ProactivityTask[] = []
      const names = new Set<string>()
      const now = new Date().toISOString()
      for (const line of lines) {
        const name = initiativeName(line.name)
        if (names.has(name.toLowerCase())) throw Error('Finix portfolio names must be distinct')
        names.add(name.toLowerCase())
        const goal = boundedNonEmpty(line.goal, 'goal', 1500)
        if (!Number.isSafeInteger(line.everyMinutes) || line.everyMinutes < 5 || line.everyMinutes > 60 || typeof line.drafts !== 'boolean') {
          throw Error('Finix initiative cadence or draft scope invalid')
        }
        const planned = this.planCreate({
          title: name, instruction: goal, createdBy: 'user', runAt: now, targetAgentId,
          recurrence: { kind: 'interval', everyMs: line.everyMinutes * 60_000 }, catchUp: 'latest',
          delivery: 'work', executionPolicy: 'companion-local', visibility: 'visible',
          companionInitiative: true, companionInitiativeName: name,
          ...(line.drafts ? { companionInitiativeDrafts: true as const } : {}), attentionMode: 'result',
        }, { version: 1, tasks })
        if (planned.added) tasks.push(planned.task)
        results.push(planned.task)
      }
      // One store commit after all validation, capacity and conflict checks. No intermediate state is visible.
      if (tasks.length !== original.tasks.length) await this.commit(tasks)
      return results.map(cloneTask)
    })
  }

  private planCreate(input: CreateProactivityTaskInput, snapshot: ProactivitySnapshot): { task: ProactivityTask; added: boolean } {
    const now = new Date().toISOString()
    const recurrence = input.recurrence ?? { kind: 'once' as const }
    if (recurrence.kind === 'interval') finitePositive(recurrence.everyMs, 'recurrence.everyMs')
    if (recurrence.kind === 'calendar') {
      finitePositive(recurrence.every, 'recurrence.every')
      if (recurrence.timezone !== undefined) canonicalTimezone(recurrence.timezone, 'recurrence.timezone')
    }
    if (recurrence.kind === 'yearly') {
      finitePositive(recurrence.everyYears, 'recurrence.everyYears')
      if (recurrence.timezone !== undefined) canonicalTimezone(recurrence.timezone, 'recurrence.timezone')
    }
    if ((input.prepareLeadMs === undefined) !== (input.preparationInstruction === undefined)) {
      throw new Error('preparationInstruction and prepareLeadMs must be supplied together')
    }
    if (input.missionScope !== undefined
      && (!Number.isSafeInteger(input.missionScope.epoch) || input.missionScope.epoch < 0)) {
      throw new Error('invalid missionScope.epoch')
    }
    const normalizedRecurrence: ProactivityRecurrence = recurrence.kind === 'yearly'
      ? {
        kind: 'yearly',
        everyYears: recurrence.everyYears,
        ...(recurrence.timezone === undefined ? {} : { timezone: canonicalTimezone(recurrence.timezone, 'recurrence.timezone') }),
      }
      : recurrence.kind === 'calendar'
        ? {
          kind: 'calendar',
          unit: recurrence.unit,
          every: recurrence.every,
          ...(recurrence.timezone === undefined ? {} : { timezone: canonicalTimezone(recurrence.timezone, 'recurrence.timezone') }),
          ...(recurrence.unit === 'month' ? {
            anchorDay: recurrence.timezone === undefined
              ? new Date(iso(input.runAt, 'runAt')).getUTCDate()
              : zonedParts(Date.parse(input.runAt), recurrence.timezone).day,
          } : {}),
        }
        : { ...recurrence }
    if (input.executionPolicy === 'companion-local' && (input.delivery !== 'work' || input.condition !== undefined)) throw new Error('companion-local requires private work without a condition watch')
    if (input.executionPolicy === 'companion-resident' && (input.createdBy !== 'system' || input.delivery !== 'work' || input.condition !== undefined || input.preparationInstruction !== undefined)) throw new Error('invalid companion-resident policy')
    const nativeReminderText=parseNativeReminder({ ...input,delivery:input.delivery??'chat',
      visibility:input.visibility??'visible',catchUp:input.catchUp??'latest' },normalizedRecurrence)
    const calendarReminder = parseBoundCalendar({ ...input, catchUp: input.catchUp ?? 'latest' }, normalizedRecurrence, nativeReminderText)
    const initiativeRequest:unknown=input.companionInitiative
    const discoveryRequest: unknown = input.companionDiscovery
    if (discoveryRequest !== undefined && (discoveryRequest !== true || initiativeRequest !== true
      || input.title !== FINIX_DISCOVERY_TITLE || input.instruction !== FINIX_DISCOVERY_SCOPE
      || input.companionInitiativeName !== undefined || input.revealAt !== undefined
      || input.prepareLeadMs !== undefined)) throw new Error('invalid autonomous discovery scope')
    const draftsRequest:unknown=input.companionInitiativeDrafts
    const rawName: unknown = input.companionInitiativeName
    if (rawName !== undefined && initiativeRequest !== true) throw new Error('invalid initiative name scope')
    const name = rawName === undefined ? undefined : initiativeName(rawName)
    if(draftsRequest!==undefined&&(draftsRequest!==true||initiativeRequest!==true))throw Error('invalid initiative draft scope')
    if (initiativeRequest !== undefined) {
      if (initiativeRequest !== true || input.createdBy !== 'user' || input.executionPolicy !== 'companion-local'
        || input.delivery !== 'work' || !input.targetAgentId || input.companionLocalVideo !== undefined
        || input.condition !== undefined || input.preparationInstruction !== undefined || input.missionScope !== undefined
        || input.recipient !== undefined || (input.visibility !== undefined && input.visibility !== 'visible')
        || normalizedRecurrence.kind !== 'interval' || normalizedRecurrence.everyMs < 300000 || normalizedRecurrence.everyMs > 3600000) {
        throw new Error('invalid initiative scope or recurrence')
      }
      const active = snapshot.tasks.filter(item => item.initiative !== undefined && item.status !== 'cancelled' && item.status !== 'completed')
      const existing = active.find(item => discoveryRequest === true
        ? item.initiative?.discovery === true && item.targetAgentId === input.targetAgentId
        : item.initiative?.discovery !== true && (name === undefined ? item.initiative?.name === undefined
          : item.targetAgentId === input.targetAgentId && item.initiative?.name?.toLowerCase() === name.toLowerCase()))
      if (existing !== undefined) {
        if (existing.targetAgentId === input.targetAgentId && existing.instruction === input.instruction
          && (existing.initiative?.draftsAllowed===true)===(draftsRequest===true)
          && JSON.stringify(existing.recurrence) === JSON.stringify(normalizedRecurrence)) {
          return { task: cloneTask(existing), added: false }
        }
        throw new Error('A standing Finix initiative already exists; steer or pause it instead')
      }
      if (active.length >= MAX_ACTIVE_INITIATIVES) throw new Error('Finix initiative capacity reached; cancel an existing initiative first')
    }
    const task: ProactivityTask = {
      id: nonEmpty(this.id(), 'id'),
      title: nonEmpty(input.title, 'title'),
      instruction: nonEmpty(input.instruction, 'instruction'),
      createdBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
      nextRunAt: iso(input.runAt, 'runAt'),
      recurrence: normalizedRecurrence,
      catchUp: input.catchUp ?? 'latest',
      visibility: input.visibility ?? 'visible',
      ...(input.revealAt === undefined ? {} : { revealAt: iso(input.revealAt, 'revealAt') }),
      ...(input.preparationInstruction === undefined ? {} : { preparationInstruction: nonEmpty(input.preparationInstruction, 'preparationInstruction') }),
      ...(input.prepareLeadMs === undefined ? {} : { prepareLeadMs: finitePositive(input.prepareLeadMs, 'prepareLeadMs') }),
      ...(input.condition === undefined ? {} : { condition: nonEmpty(input.condition, 'condition') }),
      delivery: input.delivery ?? 'chat',
      senderIdentity: input.senderIdentity ?? 'auto',
      ...(input.recipient === undefined ? {} : { recipient: nonEmpty(input.recipient, 'recipient') }),
      ...(input.targetAgentId === undefined ? {} : { targetAgentId: nonEmpty(input.targetAgentId, 'targetAgentId') }),
      ...(input.executionPolicy === undefined ? {} : { executionPolicy: input.executionPolicy }),
      ...(input.companionLocalVideo === true ? { companionLocalVideo: true } : {}),
      ...(nativeReminderText===undefined?{}:{ nativeReminderText }),
      ...(calendarReminder === undefined ? {} : { calendarReminder }),
      ...(input.companionInitiative === true ? { initiative: { revision:0, guidance:[],
        ...(discoveryRequest === true ? { discovery: true as const } : {}),
        ...(name === undefined ? {} : { name }),
        ...(draftsRequest===true?{ draftsAllowed:true as const }:{}) } } : {}),
      ...(input.missionScope === undefined || input.createdBy === 'user' ? {} : {
        missionScope: {
          sessionId: nonEmpty(input.missionScope.sessionId, 'missionScope.sessionId'),
          missionId: nonEmpty(input.missionScope.missionId, 'missionScope.missionId'),
          epoch: input.missionScope.epoch,
        },
      }),
      ...(input.attentionMode === undefined ? {} : { attentionMode: input.attentionMode }),
      ...(input.attentionPriority === undefined ? {} : { attentionPriority: input.attentionPriority }),
      ...(input.attentionText === undefined ? {} : { attentionText: boundedNonEmpty(input.attentionText, 'attentionText', 320) }),
      status: 'scheduled',
      history: [],
    }
    // Phoenix-created follow-ups are idempotent while the same mission is
    // active. User-requested copies remain deliberate and are not collapsed.
    if (task.createdBy !== 'user') {
      const equivalent = snapshot.tasks.find(candidate =>
        candidate.createdBy !== 'user'
        && (candidate.status === 'scheduled' || candidate.status === 'running' || candidate.status === 'paused')
        && candidate.title === task.title
        && candidate.instruction === task.instruction
        && candidate.condition === task.condition
        && candidate.delivery === task.delivery
        && candidate.recipient === task.recipient
        && candidate.targetAgentId === task.targetAgentId
        && candidate.executionPolicy === task.executionPolicy
        && candidate.missionScope?.missionId === task.missionScope?.missionId
        && candidate.missionScope?.epoch === task.missionScope?.epoch
        && JSON.stringify(candidate.recurrence) === JSON.stringify(task.recurrence))
      if (equivalent !== undefined) return { task: cloneTask(equivalent), added: false }
    }
    if (task.calendarReminder !== undefined) {
      const key = calendarReminderKey(task.calendarReminder)
      const same = snapshot.tasks.find(candidate => candidate.calendarReminder !== undefined
        && calendarReminderKey(candidate.calendarReminder) === key)
      if (same !== undefined) return { task: cloneTask(same), added: false }
    }
    if(task.nativeReminderText!==undefined && task.calendarReminder === undefined){
      const same=snapshot.tasks.find(candidate=>candidate.calendarReminder === undefined
        &&candidate.nativeReminderText===task.nativeReminderText
        &&candidate.targetAgentId===task.targetAgentId&&candidate.nextRunAt===task.nextRunAt&&candidate.catchUp===task.catchUp
        &&JSON.stringify(candidate.recurrence)===JSON.stringify(task.recurrence)
        &&['scheduled','running','paused'].includes(candidate.status))
      if(same!==undefined)return { task: cloneTask(same), added: false }
    }
    if (snapshot.tasks.some(candidate => candidate.id === task.id)) throw new Error(`duplicate proactivity task id: ${task.id}`)
    return { task, added: true }
  }

  /**
   * Read one proactive task by identifier.
   * @param id - Durable task identifier.
   * @returns Detached task snapshot, or undefined when absent.
   */
  async get(id: string): Promise<ProactivityTask | undefined> {
    return this.exclusive(async () => {
      const task = (await this.snapshot()).tasks.find(candidate => candidate.id === id)
      return task === undefined ? undefined : cloneTask(task)
    })
  }

  /**
   * List proactive tasks visible under the requested projection rules.
   * @param options - Visibility and time projection options.
   * @returns Detached task snapshots visible to the caller.
   */
  async list(options: ProactivityListOptions = {}): Promise<ProactivityTask[]> {
    return this.exclusive(async () => {
      const now = (options.now ?? new Date()).getTime()
      return (await this.snapshot()).tasks
        .filter(task => options.includeHidden === true || task.visibility !== 'surprise' || now >= Date.parse(task.revealAt ?? task.nextRunAt))
        .map(cloneTask)
    })
  }

  /** Check a bounded foreground reservation without copying task instructions or history.
   * @param now - Observation clock for due interactive work.
   * @returns Whether a foreground companion request currently reserves priority.
   */
  hasForegroundCompanionRequest(now = new Date()): boolean {
    const nowMs = now.getTime()
    return this.state?.tasks.some(task => isDueInteractiveCompanionTask(task, nowMs)
      && (task.status === 'running' || nowMs - Date.parse(task.nextRunAt) <= 60_000)) ?? false
  }

  /**
   * Read the already-loaded task snapshot without filesystem I/O or queueing.
   * This is intentionally best-effort: before the host runtime has loaded the
   * ledger it returns an empty list rather than delaying a model request.
   * @param options - Visibility/time projection rules, identical to {@link list}.
   * @returns Detached visible tasks from the in-memory snapshot.
   */
  peek(options: ProactivityListOptions = {}): ProactivityTask[] {
    const snapshot = this.state
    if (snapshot === undefined) return []
    const now = (options.now ?? new Date()).getTime()
    return snapshot.tasks
      .filter(task => options.includeHidden === true || task.visibility !== 'surprise' || now >= Date.parse(task.revealAt ?? task.nextRunAt))
      .map(cloneTask)
  }

  private async setStatus(id: string, status: 'paused' | 'cancelled' | 'scheduled', failedAt?: string): Promise<ProactivityTask> {
    return this.exclusive(async () => {
      const snapshot = await this.snapshot()
      const index = snapshot.tasks.findIndex(task => task.id === id)
      const current = snapshot.tasks[index]
      if (current === undefined) throw new Error(`unknown proactivity task: ${id}`)
      if (failedAt !== undefined && (current.status !== 'failed' || current.history.at(-1)?.finishedAt !== failedAt)) {
        throw Error('Scheduled retry superseded')
      }
      if ((current.status === 'completed' || current.status === 'cancelled') && status !== 'cancelled') {
        throw new Error(`task ${id} is terminal: ${current.status}`)
      }
      const next: ProactivityTask = { ...current, status, updatedAt: new Date().toISOString() }
      const tasks = [...snapshot.tasks]
      tasks[index] = next
      await this.commit(tasks)
      return cloneTask(next)
    })
  }

  /**
   * Pause a scheduled proactive task.
   * @param id - Durable task identifier.
   * @returns Updated paused task snapshot.
   */
  pause(id: string): Promise<ProactivityTask> { return this.setStatus(id, 'paused') }
  /**
   * Resume a paused proactive task.
   * @param failedAt - Automatic retries require the original failure to remain current.
   * @param id - Durable task identifier.
   * @returns Updated scheduled task snapshot.
   */
  resume(id: string, failedAt?: string): Promise<ProactivityTask> { return this.setStatus(id, 'scheduled', failedAt) }
  /**
   * Cancel a proactive task permanently.
   * @param id - Durable task identifier.
   * @returns Updated terminal task snapshot.
   */
  cancel(id: string): Promise<ProactivityTask> { return this.setStatus(id, 'cancelled') }


  /**
   * A failed system-only resident observation must not disable its entire
   * lifelong cadence. Advance past the exhausted occurrence, retaining every
   * failed receipt; no effect-bearing task or user pause can use this path.
   * @param expected - Snapshot from the retry pass.
   * @param failure - Exact last failed occurrence receipt.
   * @param now - Clock after the retry backoff.
   * @returns Whether the next future resident observation was durably armed.
   */
  async rearmExhaustedResident(
    expected: Pick<ProactivityTask, 'id' | 'updatedAt' | 'nextRunAt'>,
    failure: Pick<ProactivityHistoryEntry, 'idempotencyKey' | 'finishedAt' | 'scheduledFor'>,
    now: Date,
  ): Promise<boolean> {
    const nowMs = now.getTime()
    if (!Number.isFinite(nowMs)) return false
    return this.exclusive(async () => {
      const snapshot = await this.snapshot()
      const current = snapshot.tasks.find(task => task.id === expected.id)
      const last = exactFailedOccurrence(current, expected, failure)
      if (current === undefined || last === undefined || !isReadOnlyIntervalTask(current)
        || current.createdBy !== 'system' || current.executionPolicy !== 'companion-resident'
        || current.recurrence.everyMs < 60_000 || current.targetAgentId !== undefined || current.initiative !== undefined) return false
      const nextRunAt = nextRegularIntervalAfter(last.scheduledFor, current.recurrence.everyMs, nowMs)
      if (nextRunAt === undefined) return false
      const next: ProactivityTask = { ...current, status: 'scheduled', nextRunAt, updatedAt: now.toISOString() }
      await this.commit(snapshot.tasks.map(task => task.id === current.id ? next : task))
      return true
    })
  }

  /** Skip an exhausted transient failure only for an already-approved standing Finix initiative.
   * The old occurrence stays failed, and a pending experiment is visibly blocked rather than replayed forever.
   * @param expected - Exact task snapshot and owner revision at retry admission.
   * @param failure - Exact exhausted persisted failure receipt.
   * @param now - Clock after the bounded retry backoff.
   * @returns Whether the next regular cycle was safely rearmed.
   */
  async rearmExhaustedInitiative(
    expected: Pick<ProactivityTask, 'id' | 'updatedAt' | 'nextRunAt' | 'initiative' | 'targetAgentId'>,
    failure: Pick<ProactivityHistoryEntry, 'idempotencyKey' | 'finishedAt' | 'scheduledFor'>,
    now: Date,
  ): Promise<boolean> {
    const nowMs = now.getTime()
    if (!Number.isFinite(nowMs)) return false
    return this.exclusive(async () => {
      const snapshot = await this.snapshot()
      const current = snapshot.tasks.find(task => task.id === expected.id)
      const last = exactFailedOccurrence(current, expected, failure)
      if (current === undefined || last === undefined || !isReadOnlyIntervalTask(current)
        || current.createdBy !== 'user' || current.executionPolicy !== 'companion-local' || current.initiative === undefined
        || current.initiative.revision !== expected.initiative?.revision || !current.targetAgentId
        || current.targetAgentId !== expected.targetAgentId
        || current.recurrence.everyMs < 300_000 || current.recurrence.everyMs > 3_600_000
        || !/^Finix \[LOCAL_(?:TIMEOUT|CONNECTION|LIMIT)\]:/u.test(last.error ?? '')) return false
      const nextRunAt = nextRegularIntervalAfter(last.scheduledFor, current.recurrence.everyMs, nowMs)
      if (nextRunAt === undefined) return false
      const pending = activeInitiativeExperiment(current.initiative.nextExperiment, current.initiative.revision)
      const transition = pending === undefined ? undefined : advanceInitiativeExperiment(pending, current.initiative.revision,
        last.idempotencyKey, now.toISOString(), { kind: 'review', id: pending.id, outcome: 'blocked',
          observation: 'El motor local agotó los intentos de esta ocurrencia. La iniciativa se conserva y puede buscar otra prueba en el siguiente ciclo.' })
      const next: ProactivityTask = { ...current, status: 'scheduled', nextRunAt, updatedAt: now.toISOString(),
        ...(transition?.experiment === undefined ? {} : { initiative: { ...current.initiative, nextExperiment: transition.experiment } }) }
      await this.commit(snapshot.tasks.map(task => task.id === current.id ? next : task))
      return true
    })
  }

  /** Capture a real owner correction even while a read-only initiative runs.
   * The original objective and all completed evidence remain intact.
   * @param id - Exact initiative task identifier.
   * @param owner - Authorized original target agent identifier.
   * @param guidance - Owner's bounded new direction.
   * @returns The durably updated task with preserved objective and evidence.
   */
  async steerInitiative(id: string, owner: string, guidance: string): Promise<ProactivityTask> {
    return this.exclusive(async () => {
      const snapshot = await this.snapshot()
      const current = snapshot.tasks.find(task => task.id === id)
      if (!current?.initiative || current.targetAgentId !== owner || current.createdBy !== 'user'
        || !['scheduled','running','paused','failed'].includes(current.status)) throw new Error('initiative scope unavailable')
      const note = boundedNonEmpty(guidance, 'initiative guidance', 500)
      if (current.initiative.guidance.at(-1) === note) return cloneTask(current)
      if (current.initiative.guidance.length >= 20) throw new Error('Consolidate the approved steering notes before adding more')
      const next: ProactivityTask = { ...current, updatedAt:new Date().toISOString(),
        initiative:{ ...current.initiative, revision:current.initiative.revision+1, guidance:[...current.initiative.guidance,note] } }
      await this.commit(snapshot.tasks.map(task => task.id === id ? next : task))
      return cloneTask(next)
    })
  }

  /** Persist acknowledgement only after the native assistant receipt exists in the owner session.
   * @param id Durable initiative identity.
   * @param owner Exact original session.
   * @param occurrence Completed material occurrence.
   */
  async recordInitiativeNotice(id: string, owner: string, occurrence: string): Promise<void> {
    await this.exclusive(async () => {
      const snapshot = await this.snapshot()
      const task = snapshot.tasks.find(item => item.id === id)
      if (!task?.initiative || task.targetAgentId !== owner || task.createdBy !== 'user'
        || task.initiative.deliveredNoticeId === occurrence) return
      const latest = task.history.findLast(row => row.phase === 'deliver' && row.status === 'completed'
        && isInitiativeNoticeSummary(row.summary))
      if (latest?.idempotencyKey !== occurrence) return
      const next: ProactivityTask = { ...task, initiative: { ...task.initiative, deliveredNoticeId:occurrence } }
      await this.commit(snapshot.tasks.map(item => item.id === id ? next : item))
    })
  }

  /** Edit an ordinary visible task in place, preserving its identity and history.
   * @param id - Existing task identifier.
   * @param patch - User-authorized editable fields.
   * @param requireScheduled - Reject paused tasks when the caller requires an active schedule.
   * @returns Persisted task snapshot.
   */
  async update(
    id: string,
    patch: { title?: string; instruction?: string; runAt?: string; catchUp?: ProactivityCatchUp },
    requireScheduled = false,
  ): Promise<ProactivityTask> {
    return this.exclusive(async () => {
      const snapshot = await this.snapshot()
      const current = snapshot.tasks.find(task => task.id === id)
      const now = new Date()
      if (current === undefined || current.visibility !== 'visible' || current.createdBy === 'system'
        || current.calendarReminder !== undefined || current.condition !== undefined
        || current.preparationInstruction !== undefined || current.missionScope !== undefined
        || current.executionPolicy === 'companion-resident' || current.initiative !== undefined || current.companionLocalVideo === true || (current.status !== 'scheduled' && current.status !== 'paused')
        || (requireScheduled && current.status !== 'scheduled')
        || (current.status === 'scheduled' && Date.parse(current.nextRunAt) <= now.getTime())) {
        throw new Error('only ordinary future or paused tasks can be edited')
      }
      if(current.nativeReminderText!==undefined&&patch.catchUp==='all')
        throw Error('Native reminder catch-up cannot generate a backlog burst.')
      const nextRunAt = patch.runAt === undefined ? current.nextRunAt : iso(patch.runAt, 'runAt')
      if (patch.runAt !== undefined && Date.parse(nextRunAt) < now.getTime() - 1000) throw new Error('runAt must be now or in the future')
      if (patch.catchUp !== undefined && !['latest', 'all', 'skip'].includes(patch.catchUp)) throw new Error('invalid catchUp')
      const recurrence = current.recurrence.kind === 'calendar' && current.recurrence.unit === 'month' && patch.runAt !== undefined
        ? { ...current.recurrence, anchorDay: current.recurrence.timezone === undefined
          ? new Date(nextRunAt).getUTCDate() : zonedParts(Date.parse(nextRunAt), current.recurrence.timezone).day }
        : current.recurrence
      const next: ProactivityTask = {
        ...current,
        title: patch.title === undefined ? current.title : boundedNonEmpty(patch.title, 'title', 120),
        instruction: current.nativeReminderText!==undefined||patch.instruction===undefined
          ? current.instruction : boundedNonEmpty(patch.instruction,'instruction',6000),
        ...(current.nativeReminderText===undefined?{}:{
          nativeReminderText:boundedNonEmpty(patch.instruction??current.nativeReminderText,'reminder',512),
        }),
        nextRunAt, recurrence, catchUp: patch.catchUp ?? current.catchUp, updatedAt: now.toISOString(),
      }
      parseNativeReminder({ ...next },recurrence)
      await this.commit(snapshot.tasks.map(task => task.id === id ? next : task))
      return cloneTask(next)
    })
  }

  /** Bring the next occurrence forward; subsequent recurrence is anchored to now.
   * @param id - Existing visible scheduled task.
   * @returns Persisted schedule, not an execution success receipt.
   */
  async runNow(id: string): Promise<ProactivityTask> {
    return this.update(id, { runAt: new Date().toISOString() }, true)
  }

  private dueOccurrences(task: ProactivityTask, nowMs: number): string[] {
    const nextMs = Date.parse(task.nextRunAt)
    if (nowMs < nextMs) return []
    const recurrence = task.recurrence
    if (recurrence.kind === 'once') return [task.nextRunAt]
    if (recurrence.kind === 'yearly' || recurrence.kind === 'calendar') {
      const scan = nextCalendarOccurrences(task, nowMs)
      if (task.catchUp === 'skip' && scan.count > 1) return []
      if (task.catchUp === 'latest') return scan.latest === undefined ? [] : [scan.latest]
      return scan.all.slice(0, this.maxCatchUpOccurrences)
    }
    const everyMs = recurrence.everyMs
    const missed = Math.floor((nowMs - nextMs) / everyMs)
    if (task.catchUp === 'skip' && missed > 0) return []
    if (task.catchUp === 'latest') return [new Date(nextMs + missed * everyMs).toISOString()]
    const count = Math.min(missed + 1, this.maxCatchUpOccurrences)
    return Array.from({ length: count }, (_, index) => new Date(nextMs + index * everyMs).toISOString())
  }

  private skippedNextRun(task: ProactivityTask, nowMs: number): string | undefined {
    if (task.catchUp !== 'skip') return undefined
    const recurrence = task.recurrence
    if (recurrence.kind === 'once') return undefined
    if (recurrence.kind === 'yearly' || recurrence.kind === 'calendar') {
      const scan = nextCalendarOccurrences(task, nowMs)
      return scan.count > 1 ? scan.future : undefined
    }
    const nextMs = Date.parse(task.nextRunAt)
    const missed = Math.floor((nowMs - nextMs) / recurrence.everyMs)
    if (missed <= 0) return undefined
    return new Date(nextMs + (missed + 1) * recurrence.everyMs).toISOString()
  }

  private async recoverInterrupted(now: Date): Promise<void> {
    if (this.recovered) return
    await this.exclusive(async () => {
      if (this.recovered) return
      const snapshot = await this.snapshot()
      const recovered = snapshot.tasks.map(task => task.status === 'running'
        ? { ...task, status: 'scheduled' as const, updatedAt: now.toISOString() }
        : task)
      if (recovered.some((task, index) => task !== snapshot.tasks[index])) await this.commit(recovered)
      this.recovered = true
    })
  }

  private async executePhase(taskId: string, phase: ProactivityPhase, scheduledFor: string): Promise<ProactivityTask> {
    const startedAt = new Date().toISOString()
    const idempotencyKey = occurrenceKey(taskId, phase, scheduledFor)
    const leased = await this.exclusive(async () => {
      const state = await this.snapshot()
      const current = state.tasks.find(task => task.id === taskId)
      if (current === undefined) throw new Error(`unknown proactivity task: ${taskId}`)
      if (current.status !== 'scheduled' || hasCompleted(current, phase, scheduledFor)) return cloneTask(current)
      const running: ProactivityTask = { ...current, status: 'running', updatedAt: startedAt }
      await this.commit(state.tasks.map(item => item.id === taskId ? running : item))
      return cloneTask(running)
    })

    if (leased.status !== 'running') return leased
    const preparationResult = phase === 'deliver' ? completedSummary(leased, 'prepare', scheduledFor) : undefined

    try {
      const instruction = phase === 'prepare' ? leased.preparationInstruction : leased.instruction
      if (instruction === undefined) throw new Error(`missing preparation instruction for proactivity task: ${taskId}`)
      const result = await this.executor.execute({
        phase,
        task: cloneTask(leased),
        scheduledFor,
        idempotencyKey,
        instruction,
        ...(preparationResult === undefined ? {} : { preparationResult }),
      })
      const finishedAt = new Date().toISOString()
      return await this.exclusive(async () => {
        const state = await this.snapshot()
        const current = state.tasks.find(task => task.id === taskId)
        if (current === undefined) throw new Error(`unknown proactivity task: ${taskId}`)
        if (leased.initiative && current.initiative && leased.initiative.revision !== current.initiative.revision) {
          const keep = result.summary && result.summary !== 'NO_MATERIAL_UPDATE' ? result.summary.slice(0,1200) : current.initiative.checkpoint
          const next: ProactivityTask = { ...current, status:current.status === 'running' ? 'scheduled' : current.status,
            updatedAt:finishedAt, initiative:{ ...current.initiative, ...(keep === undefined ? {} : { checkpoint:keep }) } }
          await this.commit(state.tasks.map(item => item.id === taskId ? next : item))
          return cloneTask(next)
        }
        const externallyStopped = current.status === 'cancelled' || current.status === 'paused'
        if (result.calendarReschedule !== undefined) {
          if (externallyStopped) return cloneTask(current)
          const plan = result.calendarReschedule
          const binding = parseBoundCalendar({ ...current, calendarReminder: plan.binding,
            nextRunAt: plan.runAt }, current.recurrence, plan.text)
          if (phase !== 'deliver' || current.status !== 'running' || !current.calendarReminder || !binding
            || calendarReminderKey(binding) !== calendarReminderKey(current.calendarReminder)
            || binding.leadMinutes !== current.calendarReminder.leadMinutes || Date.parse(plan.runAt) <= Date.parse(scheduledFor)) {
            throw Error('Invalid calendar reminder reschedule')
          }
          const next: ProactivityTask = { ...current, calendarReminder: binding, nativeReminderText: plan.text,
            title: ('Recordatorio: ' + binding.title).slice(0, 120), nextRunAt: iso(plan.runAt, 'calendar reschedule'),
            status: 'scheduled', updatedAt: finishedAt }
          await this.commit(state.tasks.map(item => item.id === taskId ? next : item))
          return cloneTask(next)
        }
        const eligible = !externallyStopped && current.status === 'running' && phase === 'deliver' && current.initiative !== undefined
        const pending = eligible
          ? activeInitiativeExperiment(current.initiative.nextExperiment, current.initiative.revision) : undefined
        const proposed = pending === undefined && result.experiment?.kind === 'proposal' && result.summary?.startsWith('Propuesta ')
        const transition = eligible && (pending !== undefined || proposed)
          ? advanceInitiativeExperiment(current.initiative.nextExperiment, current.initiative.revision, idempotencyKey, finishedAt,
            pending === undefined ? result.experiment : result.experiment?.kind === 'review' ? result.experiment : undefined)
          : undefined
        const summary = transition?.summary ?? (pending === undefined ? result.summary : 'NO_MATERIAL_UPDATE')
        let draft:InitiativeDraft|undefined
        if(!externallyStopped&&current.status==='running'&&phase==='deliver'&&pending===undefined
          &&leased.initiative?.draftsAllowed===true&&current.initiative?.draftsAllowed===true
          &&result.draft!==undefined&&summary?.startsWith('Propuesta ')){
          try{
            const candidate=validateInitiativeDraft(result.draft)
            const prior=current.history.flatMap(row=>row.draft===undefined?[]:[row.draft])
            if(prior.length<16&&!prior.some(item=>item.sha256===candidate.sha256))draft=candidate
          }catch{/* Invalid payload remains a proposal, never a saved artifact. */}
        }
        const next: ProactivityTask = {
          ...current,
          status: externallyStopped ? current.status : result.terminal === true ? 'completed' : 'scheduled',
          updatedAt: finishedAt,
          ...(transition?.experiment === undefined || current.initiative === undefined ? {} : {
            initiative: { ...current.initiative, nextExperiment: transition.experiment },
          }),
          history: [...current.history, {
            phase, scheduledFor, idempotencyKey, startedAt, finishedAt, status: 'completed',
            ...(summary === undefined ? {} : { summary }), ...(draft===undefined?{}:{ draft }),
          }],
        }
        await this.commit(state.tasks.map(item => item.id === taskId ? next : item))
        return cloneTask(next)
      })
    } catch (error: unknown) {
      if (error instanceof ProactivityDeferredError) {
        return this.exclusive(async () => {
          const state = await this.snapshot()
          const current = state.tasks.find(task => task.id === taskId)
          if (current === undefined) throw new Error(`unknown proactivity task: ${taskId}`)
          if (current.status !== 'running') return cloneTask(current)
          const next: ProactivityTask = { ...current, status: 'scheduled', updatedAt: new Date().toISOString() }
          await this.commit(state.tasks.map(item => item.id === taskId ? next : item))
          return cloneTask(next)
        })
      }
      const finishedAt = new Date().toISOString()
      const message = error instanceof Error ? error.message : String(error)
      return this.exclusive(async () => {
        const state = await this.snapshot()
        const current = state.tasks.find(task => task.id === taskId)
        if (current === undefined) throw new Error(`unknown proactivity task: ${taskId}`)
        if (leased.initiative && current.initiative && leased.initiative.revision !== current.initiative.revision) {
          const next: ProactivityTask = { ...current, status:current.status === 'running' ? 'scheduled' : current.status, updatedAt:finishedAt }
          await this.commit(state.tasks.map(item => item.id === taskId ? next : item))
          return cloneTask(next)
        }
        const externallyStopped = current.status === 'cancelled' || current.status === 'paused'
        const next: ProactivityTask = {
          ...current,
          status: externallyStopped ? current.status : 'failed',
          updatedAt: finishedAt,
          history: [...current.history, {
            phase, scheduledFor, idempotencyKey, startedAt, finishedAt, status: 'failed', error: message,
          }],
        }
        await this.commit(state.tasks.map(item => item.id === taskId ? next : item))
        return cloneTask(next)
      })
    }
  }

  private async advanceAfterDelivery(taskId: string, scheduledFor: string, now: Date): Promise<ProactivityTask> {
    return this.exclusive(async () => {
      const state = await this.snapshot()
      const current = state.tasks.find(task => task.id === taskId)
      if (current === undefined) throw new Error(`unknown proactivity task: ${taskId}`)
      if (current.status !== 'scheduled' || !hasCompleted(current, 'deliver', scheduledFor)) return cloneTask(current)
      const nextRunAt = nextAfter(current, scheduledFor)
      const next: ProactivityTask = nextRunAt === undefined
        ? { ...current, status: 'completed', updatedAt: now.toISOString() }
        : { ...current, nextRunAt, updatedAt: now.toISOString() }
      await this.commit(state.tasks.map(item => item.id === taskId ? next : item))
      return cloneTask(next)
    })
  }

  private async skipMissed(taskId: string, nextRunAt: string, now: Date): Promise<void> {
    await this.exclusive(async () => {
      const state = await this.snapshot()
      const current = state.tasks.find(task => task.id === taskId)
      if (current === undefined || current.status !== 'scheduled') return
      const next: ProactivityTask = { ...current, nextRunAt, updatedAt: now.toISOString() }
      await this.commit(state.tasks.map(item => item.id === taskId ? next : item))
    })
  }

  private async prepareIfDue(task: ProactivityTask, scheduledFor: string, nowMs: number): Promise<ProactivityTask> {
    if (task.preparationInstruction === undefined || task.prepareLeadMs === undefined) return task
    if (nowMs < Date.parse(scheduledFor) - task.prepareLeadMs) return task
    return this.executePhase(task.id, 'prepare', scheduledFor)
  }

  private async runDuePass(now: Date): Promise<void> {
    const nowMs = now.getTime()
    if (!Number.isFinite(nowMs)) throw new Error('now must be a valid date')
    await this.recoverInterrupted(now)
    const ids = await this.exclusive(async () => [...(await this.snapshot()).tasks]
      .sort((a, b) => Number(isDueInteractiveCompanionTask(b, nowMs)) - Number(isDueInteractiveCompanionTask(a, nowMs)))
      .map(task => task.id))

    for (const id of ids) {
      let task = await this.get(id)
      if (task === undefined || task.status !== 'scheduled') continue

      const skipped = this.skippedNextRun(task, nowMs)
      if (skipped !== undefined) {
        await this.skipMissed(id, skipped, now)
        continue
      }

      const due = this.dueOccurrences(task, nowMs)
      if (due.length === 0) {
        await this.prepareIfDue(task, task.nextRunAt, nowMs)
        continue
      }

      for (const scheduledFor of due) {
        task = await this.get(id)
        if (task === undefined || task.status !== 'scheduled') break
        task = await this.prepareIfDue(task, scheduledFor, nowMs)
        if (task.status !== 'scheduled') break
        if (task.preparationInstruction !== undefined && task.prepareLeadMs !== undefined
          && !hasCompleted(task, 'prepare', scheduledFor)) break
        task = await this.executePhase(id, 'deliver', scheduledFor)
        if (task.status !== 'scheduled' || !hasCompleted(task, 'deliver', scheduledFor)) break
        task = await this.advanceAfterDelivery(id, scheduledFor, now)
        if (task.status === 'completed') break
      }
    }
  }

  /**
   * Execute currently due work. Due-pass serialization is separate from the
   * ledger mutex, so active agents can safely list/create/cancel tasks while a
   * scheduled execution is awaiting model/tool work.
   * @param now - Clock value used to evaluate due and catch-up occurrences.
   */
  runDue(now: Date = new Date()): Promise<void> {
    const run = this.runTail.then(() => this.runDuePass(now), () => this.runDuePass(now))
    this.runTail = run.then(() => undefined, () => undefined)
    return run
  }
}
