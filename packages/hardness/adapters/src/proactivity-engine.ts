import { randomUUID } from 'node:crypto'
import type { ScheduledMissionScope } from './mission-scope.ts'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { awaitsLocalAdmissionRetry } from './proactivity-retry.ts'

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
  /** Host-stamped source distinguishing direct messages from Kira handoffs. */
  readonly finixOrigin?: 'direct' | 'delegated'
  /** An automatic task that belongs to a finite UME mission (not a user recurring task). */
  readonly missionScope?: ScheduledMissionScope
  /** Optional home-feed policy; omitted keeps the adaptive default. */
  readonly attentionMode?: ProactivityAttentionMode
  /** Optional home-feed priority; omitted ranks as normal. */
  readonly attentionPriority?: ProactivityAttentionPriority
  /** Optional concise copy for an upcoming occurrence. */
  readonly attentionText?: string
  /** Internal lease for a local interval delivery already admitted but not advanced. */
  readonly pendingLocalDeliveryAt?: string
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
  /** Manual-stop signal for isolated read-only companion work. */
  readonly signal?: AbortSignal
}

/** Safe execution result retained as history and optionally passed from preparation to delivery. */
export interface ProactivityExecutionResult {
  readonly summary?: string
  /** Complete a recurring task immediately after this successful occurrence. */
  readonly terminal?: boolean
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

function cloneTask(task: ProactivityTask): ProactivityTask {
  return { ...task, recurrence: { ...task.recurrence },
    ...(task.missionScope === undefined ? {} : { missionScope: { ...task.missionScope } }),
    history: task.history.map(entry => ({ ...entry })) }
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
    return {
      phase: raw.phase,
      scheduledFor: iso(raw.scheduledFor, 'history.scheduledFor'),
      idempotencyKey: nonEmpty(raw.idempotencyKey, 'history.idempotencyKey'),
      startedAt: iso(raw.startedAt, 'history.startedAt'),
      finishedAt: iso(raw.finishedAt, 'history.finishedAt'),
      status: raw.status,
      ...(raw.summary === undefined ? {} : { summary: raw.summary }),
      ...(raw.error === undefined ? {} : { error: raw.error }),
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
  const nextRunAt = iso(raw.nextRunAt, 'nextRunAt')
  let pendingLocalDeliveryAt: string | undefined
  if (raw.pendingLocalDeliveryAt !== undefined) {
    if (typeof raw.pendingLocalDeliveryAt !== 'string' || raw.executionPolicy !== 'companion-local'
      || recurrence.kind !== 'interval' || raw.preparationInstruction !== undefined) {
      throw new Error('invalid pendingLocalDeliveryAt')
    }
    pendingLocalDeliveryAt = iso(raw.pendingLocalDeliveryAt, 'pendingLocalDeliveryAt')
    const offset = Date.parse(pendingLocalDeliveryAt) - Date.parse(nextRunAt)
    if (offset < 0 || offset % recurrence.everyMs !== 0) throw new Error('invalid pendingLocalDeliveryAt interval')
  }
  if (raw.revealAt !== undefined && typeof raw.revealAt !== 'string') throw new Error('invalid revealAt')
  if (raw.preparationInstruction !== undefined && typeof raw.preparationInstruction !== 'string') throw new Error('invalid preparationInstruction')
  if (raw.prepareLeadMs !== undefined && typeof raw.prepareLeadMs !== 'number') throw new Error('invalid prepareLeadMs')
  if (raw.condition !== undefined && typeof raw.condition !== 'string') throw new Error('invalid condition')
  if (raw.recipient !== undefined && typeof raw.recipient !== 'string') throw new Error('invalid recipient')
  if (raw.targetAgentId !== undefined && typeof raw.targetAgentId !== 'string') throw new Error('invalid targetAgentId')
  if (raw.executionPolicy !== undefined && raw.executionPolicy !== 'companion-local' && raw.executionPolicy !== 'companion-resident') throw new Error('invalid executionPolicy')
  if (raw.executionPolicy === 'companion-local' && raw.delivery !== 'work') throw new Error('companion-local requires work delivery')
  if (raw.executionPolicy === 'companion-resident' && (raw.createdBy !== 'system' || raw.delivery !== 'work' || raw.condition !== undefined || raw.preparationInstruction !== undefined)) throw new Error('invalid companion-resident policy')
  if (raw.finixOrigin !== undefined && ((raw.finixOrigin !== 'direct' && raw.finixOrigin !== 'delegated')
    || raw.executionPolicy !== 'companion-local' || raw.createdBy !== 'user' || raw.visibility !== 'visible'
    || typeof raw.targetAgentId !== 'string' || raw.targetAgentId.length === 0
    || (raw.finixOrigin === 'delegated' && recurrence.kind !== 'once'))) throw new Error('invalid finixOrigin')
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
    nextRunAt,
    ...(pendingLocalDeliveryAt === undefined ? {} : { pendingLocalDeliveryAt }),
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
    ...(raw.finixOrigin === undefined ? {} : { finixOrigin: raw.finixOrigin }),
    ...(missionScope === undefined ? {} : { missionScope: missionScope as unknown as ScheduledMissionScope }),
    ...(raw.attentionMode === undefined ? {} : { attentionMode: raw.attentionMode }),
    ...(raw.attentionPriority === undefined ? {} : { attentionPriority: raw.attentionPriority }),
    ...(raw.attentionText === undefined ? {} : { attentionText: boundedNonEmpty(raw.attentionText, 'attentionText', 320) }),
    status: raw.status,
    history: parseHistory(raw.history),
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
  async load(): Promise<ProactivitySnapshot> {
    return { version: 1, tasks: this.snapshot.tasks.map(cloneTask) }
  }
  async save(snapshot: ProactivitySnapshot): Promise<void> {
    this.snapshot = { version: 1, tasks: snapshot.tasks.map(cloneTask) }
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

function isFinixInteractiveTask(task: ProactivityTask, now: number): boolean {
  return task.createdBy === 'user' && task.finixOrigin === 'direct' && task.executionPolicy === 'companion-local'
    && task.visibility === 'visible' && task.recurrence.kind === 'once' && task.preparationInstruction === undefined
    && task.targetAgentId !== undefined && task.status === 'scheduled' && Date.parse(task.nextRunAt) <= now
}

function isYieldableFinixMission(task: ProactivityTask): boolean {
  return task.createdBy === 'user' && task.finixOrigin === 'direct' && task.executionPolicy === 'companion-local'
    && task.recurrence.kind === 'interval' && task.preparationInstruction === undefined && task.visibility === 'visible'
}

/** Durable global scheduler used by Phoenix for user-created and autonomous tasks. */
export class ProactivityEngine {
  private state: ProactivitySnapshot | undefined
  private tail: Promise<void> = Promise.resolve()
  private runTail: Promise<void> = Promise.resolve()
  private recovered = false
  private readonly companionRuns = new Map<string, AbortController>()
  private readonly finixDelegationListeners = new Set<() => void>()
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
    return this.persistTask(input, 'ordinary')
  }

  /**
   * Observe scheduled local handoffs so the Host need not wait for its poll.
   * @param listener - Advisory wake after durable admission.
   * @returns Listener disposer.
   */
  onFinixDelegation(listener: () => void): () => void {
    this.finixDelegationListeners.add(listener)
    return () => { this.finixDelegationListeners.delete(listener) }
  }

  /**
   * Queue one private, local handoff or return the matching active handoff in this session.
   * @param input - The bounded title, instruction and current caller's session.
   * @returns The persisted, possibly existing, local task.
   */
  async createFinixDelegation(input: { title: string; instruction: string; targetAgentId: string }): Promise<ProactivityTask> {
    const task = await this.persistTask({
      title: input.title, instruction: input.instruction, targetAgentId: input.targetAgentId,
      createdBy: 'user', runAt: new Date().toISOString(), delivery: 'work',
      executionPolicy: 'companion-local', attentionMode: 'result',
    }, 'finix-delegation')
    if (task.status === 'scheduled') {
      // Admission is already durable. A broken observer must not turn an
      // accepted handoff into a failed tool receipt; periodic recovery remains.
      for (const listener of this.finixDelegationListeners) {
        try { listener() } catch { /* The periodic pump remains authoritative. */ }
      }
    }
    return task
  }

  /**
   * Admit a browser submission in the same transaction as the visibility, quota, and retry checks.
   * @param input - The validated browser task definition.
   * @param submission - Whether this is a task-form submission or a direct Finix message.
   * @returns Persisted task or an active matching Finix occurrence.
   */
  async createBrowserTask(input: CreateProactivityTaskInput, submission: 'form' | 'finix'): Promise<ProactivityTask> {
    return this.persistTask(input, submission === 'finix' ? 'finix-browser' : 'browser-form')
  }

  private async persistTask(input: CreateProactivityTaskInput,
    mode: 'ordinary' | 'finix-delegation' | 'finix-browser' | 'browser-form'): Promise<ProactivityTask> {
    return this.exclusive(async () => {
      const snapshot = await this.snapshot()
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
        ...(mode === 'finix-browser' ? { finixOrigin: 'direct' as const } : {}),
        ...(mode === 'finix-delegation' ? { finixOrigin: 'delegated' as const } : {}),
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
      if (mode === 'finix-delegation') {
        const existing = snapshot.tasks.findLast(candidate =>
          candidate.visibility === 'visible'
          && candidate.recurrence.kind === 'once'
          && candidate.finixOrigin === 'delegated'
          && candidate.executionPolicy === 'companion-local'
          && candidate.targetAgentId === task.targetAgentId
          && candidate.title === task.title
          && candidate.instruction === task.instruction)
        // A Host rejection before inference can already be waiting for its
        // bounded retry. A repeated handoff must not start a second run early.
        if (existing !== undefined && (existing.status === 'scheduled' || existing.status === 'running'
          || (existing.status === 'failed' && awaitsLocalAdmissionRetry(existing.history)))) return cloneTask(existing)
      }
      if (mode === 'finix-browser' || mode === 'browser-form') {
        const nowMs = Date.parse(now)
        const visible = snapshot.tasks.filter(candidate => candidate.visibility !== 'surprise'
          || nowMs >= Date.parse(candidate.revealAt ?? candidate.nextRunAt))
        if (mode === 'finix-browser') {
          const existing = visible.find(candidate => candidate.executionPolicy === 'companion-local'
            && candidate.finixOrigin === 'direct'
            && candidate.targetAgentId === task.targetAgentId
            && candidate.instruction === task.instruction
            && (candidate.status === 'scheduled' || candidate.status === 'running'
              || (task.recurrence.kind === 'interval' && candidate.status === 'paused')
              || (task.recurrence.kind === 'once' && candidate.status === 'failed'
                && awaitsLocalAdmissionRetry(candidate.history)))
            && JSON.stringify(candidate.recurrence) === JSON.stringify(task.recurrence))
          if (existing !== undefined) return cloneTask(existing)
        }
        if (visible.filter(candidate => candidate.createdBy === 'user'
          && (candidate.status === 'scheduled' || candidate.status === 'paused' || candidate.status === 'running')).length >= 200) {
          throw new Error('scheduled task limit reached; archive or cancel an existing task')
        }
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
        if (equivalent !== undefined) return cloneTask(equivalent)
      }
      if (snapshot.tasks.some(candidate => candidate.id === task.id)) throw new Error(`duplicate proactivity task id: ${task.id}`)
      // Only a newly admitted direct turn may yield a running local mission of
      // the same session. Commit the message and requeue together before aborting
      // inference; a failed write must not interrupt the existing task.
      const interrupted = isFinixInteractiveTask(task, Date.parse(now))
        ? snapshot.tasks.filter(candidate => isYieldableFinixMission(candidate)
          && candidate.targetAgentId === task.targetAgentId && candidate.status === 'running'
          && candidate.pendingLocalDeliveryAt !== undefined && this.companionRuns.has(candidate.id))
        : []
      const interruptedIds = new Set(interrupted.map(candidate => candidate.id))
      const queue = interruptedIds.size === 0 ? snapshot.tasks : snapshot.tasks.map(candidate => interruptedIds.has(candidate.id)
        ? { ...candidate, status: 'scheduled' as const, updatedAt: now }
        : candidate)
      await this.commit([...queue, task])
      for (const id of interruptedIds) this.companionRuns.get(id)?.abort(new ProactivityDeferredError('Finix is yielding to direct chat'))
      return cloneTask(task)
    })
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

  private async setStatus(id: string, status: 'paused' | 'cancelled' | 'scheduled'): Promise<ProactivityTask> {
    return this.exclusive(async () => {
      const snapshot = await this.snapshot()
      const index = snapshot.tasks.findIndex(task => task.id === id)
      const current = snapshot.tasks[index]
      if (current === undefined) throw new Error(`unknown proactivity task: ${id}`)
      if ((current.status === 'completed' || current.status === 'cancelled') && status !== 'cancelled') {
        throw new Error(`task ${id} is terminal: ${current.status}`)
      }
      const { pendingLocalDeliveryAt, ...rest } = current
      const next: ProactivityTask = {
        ...rest, status, updatedAt: new Date().toISOString(),
        ...(status === 'cancelled' || pendingLocalDeliveryAt === undefined ? {} : { pendingLocalDeliveryAt }),
      }
      const tasks = [...snapshot.tasks]
      tasks[index] = next
      await this.commit(tasks)
      if (status !== 'scheduled') this.companionRuns.get(id)?.abort(new Error(`Finix task ${status}`))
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
   * @param id - Durable task identifier.
   * @returns Updated scheduled task snapshot.
   */
  resume(id: string): Promise<ProactivityTask> { return this.setStatus(id, 'scheduled') }
  /**
   * Requeue only the failed revision whose persisted backoff was evaluated.
   * @param expected - Failed snapshot read by the retry policy.
   * @returns Whether that exact failed revision was requeued.
   */
  async resumeFailedRevision(expected: Pick<ProactivityTask, 'id' | 'updatedAt' | 'history'>): Promise<boolean> {
    return this.exclusive(async () => {
      const state = await this.snapshot()
      const current = state.tasks.find(task => task.id === expected.id)
      if (current?.status !== 'failed' || current.updatedAt !== expected.updatedAt
        || current.history.length !== expected.history.length) return false
      const next: ProactivityTask = { ...current, status: 'scheduled', updatedAt: new Date().toISOString() }
      await this.commit(state.tasks.map(task => task.id === current.id ? next : task))
      return true
    })
  }

  /**
   * Cancel a proactive task permanently.
   * @param id - Durable task identifier.
   * @returns Updated terminal task snapshot.
   */
  cancel(id: string): Promise<ProactivityTask> { return this.setStatus(id, 'cancelled') }

  /** Edit an ordinary visible task in place, preserving its identity and history.
   * @param id - Existing task identifier.
   * @param patch - User-authorized editable fields.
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
        || current.condition !== undefined || current.preparationInstruction !== undefined || current.missionScope !== undefined
        || current.executionPolicy === 'companion-resident' || (current.status !== 'scheduled' && current.status !== 'paused')
        || (requireScheduled && current.status !== 'scheduled')
        || (current.status === 'scheduled' && Date.parse(current.nextRunAt) <= now.getTime())) {
        throw new Error('only ordinary future or paused tasks can be edited')
      }
      const nextRunAt = patch.runAt === undefined ? current.nextRunAt : iso(patch.runAt, 'runAt')
      if (patch.runAt !== undefined && Date.parse(nextRunAt) < now.getTime() - 1000) throw new Error('runAt must be now or in the future')
      if (patch.catchUp !== undefined && !['latest', 'all', 'skip'].includes(patch.catchUp)) throw new Error('invalid catchUp')
      const recurrence = current.recurrence.kind === 'calendar' && current.recurrence.unit === 'month' && patch.runAt !== undefined
        ? { ...current.recurrence, anchorDay: current.recurrence.timezone === undefined
          ? new Date(nextRunAt).getUTCDate() : zonedParts(Date.parse(nextRunAt), current.recurrence.timezone).day }
        : current.recurrence
      const { pendingLocalDeliveryAt, ...rest } = current
      const next: ProactivityTask = {
        ...rest,
        ...(patch.runAt === undefined && pendingLocalDeliveryAt !== undefined ? { pendingLocalDeliveryAt } : {}),
        title: patch.title === undefined ? current.title : boundedNonEmpty(patch.title, 'title', 120),
        instruction: patch.instruction === undefined ? current.instruction : boundedNonEmpty(patch.instruction, 'instruction', 6000),
        nextRunAt, recurrence, catchUp: patch.catchUp ?? current.catchUp, updatedAt: now.toISOString(),
      }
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
    if (task.pendingLocalDeliveryAt !== undefined) {
      return nowMs < Date.parse(task.pendingLocalDeliveryAt) ? [] : [task.pendingLocalDeliveryAt]
    }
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
    if (task.catchUp !== 'skip' || task.pendingLocalDeliveryAt !== undefined) return undefined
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
    const controller = new AbortController()
    const leased = await this.exclusive(async () => {
      const state = await this.snapshot()
      const current = state.tasks.find(task => task.id === taskId)
      if (current === undefined) throw new Error(`unknown proactivity task: ${taskId}`)
      if (current.status !== 'scheduled' || hasCompleted(current, phase, scheduledFor)) return cloneTask(current)
      // A direct turn may have arrived after this pass captured the queue.
      // Do not start another same-session local mission ahead of it.
      if (phase === 'deliver' && isYieldableFinixMission(current) && state.tasks.some(task =>
        task.targetAgentId === current.targetAgentId && isFinixInteractiveTask(task, Date.parse(startedAt)))) return cloneTask(current)
      const pinLocalInterval = phase === 'deliver' && current.executionPolicy === 'companion-local'
        && current.recurrence.kind === 'interval' && current.preparationInstruction === undefined
      const running: ProactivityTask = {
        ...current, status: 'running', updatedAt: startedAt,
        ...(pinLocalInterval ? { pendingLocalDeliveryAt: scheduledFor } : {}),
      }
      await this.commit(state.tasks.map(item => item.id === taskId ? running : item))
      if (running.executionPolicy === 'companion-local') this.companionRuns.set(taskId, controller)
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
        ...(leased.executionPolicy === 'companion-local' ? { signal: controller.signal } : {}),
        ...(preparationResult === undefined ? {} : { preparationResult }),
      })
      const finishedAt = new Date().toISOString()
      return await this.exclusive(async () => {
        const state = await this.snapshot()
        const current = state.tasks.find(task => task.id === taskId)
        if (current === undefined) throw new Error(`unknown proactivity task: ${taskId}`)
        if (controller.signal.aborted) return cloneTask(current)
        const externallyStopped = current.status === 'cancelled' || current.status === 'paused'
        const { pendingLocalDeliveryAt, ...rest } = current
        const next: ProactivityTask = {
          ...rest,
          ...(result.terminal === true || pendingLocalDeliveryAt === undefined ? {} : { pendingLocalDeliveryAt }),
          status: externallyStopped ? current.status : result.terminal === true ? 'completed' : 'scheduled',
          updatedAt: finishedAt,
          history: [...current.history, {
            phase, scheduledFor, idempotencyKey, startedAt, finishedAt, status: 'completed',
            ...(result.summary === undefined ? {} : { summary: result.summary }),
          }],
        }
        await this.commit(state.tasks.map(item => item.id === taskId ? next : item))
        return cloneTask(next)
      })
    } catch (error: unknown) {
      if (error instanceof ProactivityDeferredError) {
        return await this.exclusive(async () => {
          const state = await this.snapshot()
          const current = state.tasks.find(task => task.id === taskId)
          if (current === undefined) throw new Error(`unknown proactivity task: ${taskId}`)
          if (controller.signal.aborted || current.status !== 'running') return cloneTask(current)
          const next: ProactivityTask = { ...current, status: 'scheduled', updatedAt: new Date().toISOString() }
          await this.commit(state.tasks.map(item => item.id === taskId ? next : item))
          return cloneTask(next)
        })
      }
      const finishedAt = new Date().toISOString()
      const message = error instanceof Error ? error.message : String(error)
      return await this.exclusive(async () => {
        const state = await this.snapshot()
        const current = state.tasks.find(task => task.id === taskId)
        if (current === undefined) throw new Error(`unknown proactivity task: ${taskId}`)
        if (controller.signal.aborted) return cloneTask(current)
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
    } finally {
      if (this.companionRuns.get(taskId) === controller) this.companionRuns.delete(taskId)
    }
  }

  private async advanceAfterDelivery(taskId: string, scheduledFor: string, now: Date): Promise<ProactivityTask> {
    return this.exclusive(async () => {
      const state = await this.snapshot()
      const current = state.tasks.find(task => task.id === taskId)
      if (current === undefined) throw new Error(`unknown proactivity task: ${taskId}`)
      if (current.status !== 'scheduled' || !hasCompleted(current, 'deliver', scheduledFor)) return cloneTask(current)
      const { pendingLocalDeliveryAt, ...rest } = current
      const nextRunAt = pendingLocalDeliveryAt === scheduledFor && current.recurrence.kind === 'interval' && current.catchUp !== 'all'
        ? new Date(Date.parse(scheduledFor) + current.recurrence.everyMs
          * (Math.floor((now.getTime() - Date.parse(scheduledFor)) / current.recurrence.everyMs) + 1)).toISOString()
        : nextAfter(current, scheduledFor)
      const next: ProactivityTask = nextRunAt === undefined
        ? { ...rest, status: 'completed', updatedAt: now.toISOString() }
        : { ...rest, nextRunAt, updatedAt: now.toISOString() }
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
    const ids = await this.exclusive(async () => (await this.snapshot()).tasks
      .map(task => ({ id: task.id, interactive: isFinixInteractiveTask(task, nowMs) }))
      .sort((a, b) => Number(b.interactive) - Number(a.interactive))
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
        task = await this.executePhase(id, 'deliver', scheduledFor)
        if (task.status !== 'scheduled') break
        if ((task.pendingLocalDeliveryAt !== undefined || isYieldableFinixMission(task))
          && !hasCompleted(task, 'deliver', scheduledFor)) break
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
