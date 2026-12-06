import { isFinixAttemptId } from './proactivity-engine.ts'
import type { CreateProactivityTaskInput, ProactivityRecurrence } from './proactivity-engine.ts'

function record(value: unknown, context: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`invalid ${context}`)
  return value as Record<string, unknown>
}

function exactKeys(value: Record<string, unknown>, names: readonly string[]): void {
  if (Object.keys(value).some(key => !names.includes(key))) throw new Error('unsupported scheduled task field')
}

function boundedString(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.trim().length > max) {
    throw new Error(`invalid ${name}`)
  }
  return value.trim()
}

function positiveInteger(value: unknown, name: string, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(`invalid ${name}`)
  }
  return value
}

function timezone(value: unknown): string {
  const zone = boundedString(value, 'timezone', 100)
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone
  } catch {
    throw new Error('invalid timezone')
  }
}

function parseRecurrence(value: unknown): ProactivityRecurrence | undefined {
  if (value === undefined) return undefined
  const row = record(value, 'recurrence')
  if (row.kind === 'once') {
    exactKeys(row, ['kind'])
    return { kind: 'once' }
  }
  if (row.kind === 'interval') {
    exactKeys(row, ['kind', 'everyMs'])
    const everyMs = positiveInteger(row.everyMs, 'interval', 365 * 24 * 60 * 60 * 1000)
    if (everyMs < 300_000) throw new Error('interval must be at least five minutes')
    return { kind: 'interval', everyMs }
  }
  if (row.kind === 'calendar' && (row.unit === 'week' || row.unit === 'month')) {
    exactKeys(row, ['kind', 'unit', 'every', 'timezone'])
    const every = positiveInteger(row.every, 'calendar interval', row.unit === 'week' ? 52 : 120)
    const zone = row.timezone === undefined ? undefined : timezone(row.timezone)
    return { kind: 'calendar', unit: row.unit, every, ...(zone === undefined ? {} : { timezone: zone }) }
  }
  if (row.kind === 'yearly') {
    exactKeys(row, ['kind', 'everyYears', 'timezone'])
    const everyYears = positiveInteger(row.everyYears, 'yearly interval', 100)
    const zone = row.timezone === undefined ? undefined : timezone(row.timezone)
    return { kind: 'yearly', everyYears, ...(zone === undefined ? {} : { timezone: zone }) }
  }
  throw new Error('invalid recurrence')
}

/**
 * Parse the locally authenticated task form independently of model tool inputs.
 * Never accept caller-selected creator, hidden visibility, agent id or permissions.
 * @param value - Untrusted JSON-RPC input from the browser.
 * @param now - Clock used to reject past scheduling.
 * @returns Safe user-origin task creation values.
 */
export function parseScheduledTaskCreation(value: unknown, now = Date.now()): CreateProactivityTaskInput {
  const raw = record(value, 'scheduled task')
  exactKeys(raw, ['title', 'instruction', 'runAt', 'recurrence', 'catchUp', 'delivery', 'recipient', 'executionPolicy'])
  const title = boundedString(raw.title, 'title', 120)
  const instruction = boundedString(raw.instruction, 'instruction', 6000)
  const runAt = boundedString(raw.runAt, 'runAt', 40)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(runAt)) {
    throw new Error('runAt must include a timezone offset')
  }
  const timestamp = Date.parse(runAt)
  if (!Number.isFinite(timestamp) || timestamp < now - 1000) throw new Error('runAt must be now or in the future')
  const recurrence = parseRecurrence(raw.recurrence)
  const catchUp = raw.catchUp === undefined ? 'latest' : raw.catchUp
  if (catchUp !== 'latest' && catchUp !== 'skip' && catchUp !== 'all') throw new Error('invalid catchUp')
  const delivery = raw.delivery === undefined ? 'chat' : raw.delivery
  if (delivery !== 'chat' && delivery !== 'work' && delivery !== 'email') throw new Error('invalid delivery')
  if (raw.executionPolicy !== undefined && raw.executionPolicy !== 'companion-local') throw new Error('invalid executionPolicy')
  if (raw.executionPolicy === 'companion-local' && delivery !== 'work') throw new Error('companion-local requires work delivery')
  const recipient = raw.recipient === undefined ? undefined : boundedString(raw.recipient, 'recipient', 320)
  if (delivery === 'email' && (recipient === undefined || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient))) {
    throw new Error('email delivery requires an explicit valid recipient')
  }
  if (delivery !== 'email' && recipient !== undefined) throw new Error('recipient is only valid for email delivery')
  return {
    title, instruction, runAt: new Date(timestamp).toISOString(), createdBy: 'user',
    visibility: 'visible', senderIdentity: 'harness', attentionMode: 'auto',
    ...(recurrence === undefined ? {} : { recurrence }),
    catchUp, delivery,
    ...(raw.executionPolicy === 'companion-local' ? { executionPolicy: raw.executionPolicy } : {}),
    ...(recipient === undefined ? {} : { recipient }),
  }
}

function finixSessionId(raw: unknown): string {
  const sessionId = boundedString(raw, 'sessionId', 128)
  if (!/^[a-zA-Z0-9_-]+$/u.test(sessionId)) throw new Error('invalid sessionId')
  return sessionId
}

/**
 * Parse the Finix feed scope separately from scheduled task mutations.
 * @param input - Loopback feed request; absent session selects unbound work.
 * @returns Explicit conversation identity or undefined for the unbound feed.
 */
export function parseFinixFeedScope(input: unknown): string | undefined {
  const row = record(input, 'Finix feed scope')
  exactKeys(row, ['sessionId'])
  return row.sessionId === undefined ? undefined : finixSessionId(row.sessionId)
}

/**
 * Parse immediate companion chat separately from the general task form.
 * @param input - Loopback submission from the current conversation.
 * @param now - Host clock for immediate execution.
 * @returns A session-addressed local-only companion mission.
 */
export function parseFinixChat(input: unknown, now = Date.now()): CreateProactivityTaskInput & { readonly finixAttemptId?: string } {
  const row = record(input, 'Finix message')
  exactKeys(row, ['sessionId', 'instruction', 'attemptId'])
  const attemptId = row.attemptId
  if (attemptId !== undefined && !isFinixAttemptId(attemptId)) throw new Error('invalid Finix attempt ID')
  const sessionId = finixSessionId(row.sessionId)
  const message = boundedString(row.instruction, 'instruction', 6000)
  // Explicit syntax: no implicit scheduling from model output or ordinary chat.
  const mission = /^misi[oó]n(?:\s+cada\s+(\d{1,3})\s+horas?)?\s*:\s*(.*)$/isu.exec(message)
  const hours = mission ? Number(mission[1] ?? 1) : 0
  if (mission && (!Number.isSafeInteger(hours) || hours < 1 || hours > 168)) throw new Error('Finix mission interval must be 1–168 hours')
  const instruction = mission ? boundedString(mission[2], 'mission instruction', 6000) : message
  return { ...(mission ? { recurrence: { kind: 'interval' as const, everyMs: hours * 3600_000 } } : {}), title: instruction.replace(/\s+/gu, ' ').slice(0, 110), instruction,
    runAt: new Date(now).toISOString(), createdBy: 'user', targetAgentId: sessionId,
    executionPolicy: 'companion-local', delivery: 'work', attentionMode: 'result',
    visibility: 'visible', catchUp: 'latest',
    ...(mission || attemptId === undefined ? {} : { finixAttemptId: attemptId }) }
}

/**
 * Validate a browser-visible task id before a state transition.
 * @param input - RPC control payload.
 * @returns Validated task identifier.
 */
export function parseScheduledTaskId(input: unknown): string {
  const row = record(input, 'task action')
  exactKeys(row, ['id'])
  const id = boundedString(row.id, 'id', 128)
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('invalid task id')
  return id
}

/** Validate an ordinary task edit without accepting permission or delivery changes. */
export function parseScheduledTaskUpdate(input: unknown): { id: string; patch: { title?: string; instruction?: string; runAt?: string; catchUp?: 'latest' | 'all' | 'skip' } } {
  const row = record(input, 'task edit')
  exactKeys(row, ['id', 'title', 'instruction', 'runAt', 'catchUp'])
  const id = parseScheduledTaskId({ id: row.id })
  const catchUp = row.catchUp
  if (catchUp !== undefined && catchUp !== 'latest' && catchUp !== 'all' && catchUp !== 'skip') throw new Error('invalid catchUp')
  const runAt = row.runAt === undefined ? undefined : boundedString(row.runAt, 'runAt', 40)
  if (runAt !== undefined && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(runAt)) throw new Error('runAt must be UTC ISO-8601')
  return { id, patch: {
    ...(row.title === undefined ? {} : { title: boundedString(row.title, 'title', 120) }),
    ...(row.instruction === undefined ? {} : { instruction: boundedString(row.instruction, 'instruction', 6000) }),
    ...(runAt === undefined ? {} : { runAt }),
    ...(catchUp === undefined ? {} : { catchUp }),
  } }
}
