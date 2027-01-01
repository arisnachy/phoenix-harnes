import { createHash } from 'node:crypto'

/** Private Host-owned association; no credentials or executable instructions. */
export interface CalendarReminderBinding {
  readonly accountKey: string
  readonly calendarId: string
  readonly eventId: string
  readonly ownerAgentId: string
  readonly title: string
  readonly startAt: string
  /** Explicit offset from the provider's start dateTime, absent for legacy receipts. */
  readonly startOffset?: string
  readonly endAt: string
  readonly leadMinutes: number
}

/** One exact appointment, including the local time to deliver its literal notice. */
export interface CalendarReminderPlan {
  readonly binding: CalendarReminderBinding
  readonly runAt: string
  readonly text: string
}

interface CalendarReminderInput {
  readonly accountKey: string
  readonly calendarId: string
  readonly eventId: string
  readonly ownerAgentId: string
  readonly leadMinutes: number
  readonly event: unknown
  readonly now: number
}

/** A provider revalidation can deliver, move, cancel, or defer the same notice. */
export type CalendarReminderRevalidation =
  | { readonly kind: 'due'; readonly plan: CalendarReminderPlan }
  | { readonly kind: 'reschedule'; readonly plan: CalendarReminderPlan }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'expired' }
  | { readonly kind: 'unverified' }

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 && !/[\p{Cc}\p{Cf}\s]/u.test(value)
}

function normalizedInstant(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const date = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.exec(value)
  if (!date) return undefined
  const year = Number(date[1]), month = Number(date[2]), day = Number(date[3])
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > (days[month - 1] ?? 0)) return undefined
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
}

const CANONICAL_OFFSET = /^(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u

function verifiedOffset(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const offset = /(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.exec(value)?.[0]
  return offset === '-00:00' || offset === '+00:00' ? 'Z' : offset
}

const MONTHS_ES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

function appointmentWallClock(instant: string, offset: string): string {
  const delta = offset === 'Z' ? 0 : (offset.startsWith('-') ? -1 : 1)
    * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6))) * 60_000
  const date = new Date(Date.parse(instant) + delta)
  const hour = date.getUTCHours()
  const pad = (part: number, length = 2): string => String(part).padStart(length, '0')
  const seconds = date.getUTCSeconds(), ms = date.getUTCMilliseconds()
  const clock = String(hour % 12 || 12) + ':' + pad(date.getUTCMinutes())
    + (seconds || ms ? ':' + pad(seconds) + (ms ? '.' + pad(ms, 3) : '') : '')
  const day = String(date.getUTCDate()) + ' ' + MONTHS_ES[date.getUTCMonth()] + ' ' + String(date.getUTCFullYear())
  return day + ', ' + clock + (hour < 12 ? ' a. m.' : ' p. m.') + ' (' + (offset === 'Z' ? 'UTC' : 'UTC' + offset) + ')'
}

function literalTitle(value: unknown): string | undefined {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}]/u.test(value)) return undefined
  const title = value.trim().normalize('NFC')
  return title && title.length <= 300 ? title : undefined
}

function identityValid(input: Pick<CalendarReminderBinding, 'accountKey' | 'calendarId' | 'eventId' | 'ownerAgentId' | 'leadMinutes'>): boolean {
  return /^[a-f0-9]{64}$/u.test(input.accountKey) && identifier(input.calendarId)
    && identifier(input.eventId) && identifier(input.ownerAgentId)
    && Number.isInteger(input.leadMinutes) && input.leadMinutes >= 0 && input.leadMinutes <= 10_080
}

function bindingFrom(input: Omit<CalendarReminderInput, 'now'>): CalendarReminderBinding | undefined {
  if (!identityValid(input)) return undefined
  const event = record(input.event)
  if (!event || event.id !== input.eventId || event.status !== 'confirmed') return undefined
  const title = literalTitle(event.summary)
  const rawStart = record(event.start)?.dateTime
  const startAt = normalizedInstant(rawStart)
  const startOffset = verifiedOffset(rawStart)
  const endAt = normalizedInstant(record(event.end)?.dateTime)
  if (!title || !startAt || !startOffset || !endAt || Date.parse(endAt) <= Date.parse(startAt)) return undefined
  return {
    accountKey: input.accountKey, calendarId: input.calendarId, eventId: input.eventId,
    ownerAgentId: input.ownerAgentId, title, startAt, startOffset, endAt, leadMinutes: input.leadMinutes,
  }
}

/** Render an approved literal appointment notice, never a model instruction.
 * @param binding - Verified event and owner identity.
 * @returns The bounded text displayed in the owner's chat.
 */
export function calendarReminderText(binding: CalendarReminderBinding): string {
  if (binding.startOffset === undefined) return 'Cita: ' + binding.title + ' | Inicio (UTC): ' + binding.startAt
  return 'Cita: ' + binding.title + ' | Inicio: ' + appointmentWallClock(binding.startAt, binding.startOffset)
}

/** Strictly parse the durable binding after restoring a local ledger.
 * @param raw - Untrusted persisted value.
 * @returns A canonical independent association or undefined if invalid.
 */
export function parseCalendarReminderBinding(raw: unknown): CalendarReminderBinding | undefined {
  const row = record(raw)
  if (!row || Object.keys(row).some(key => !['accountKey', 'calendarId', 'eventId', 'ownerAgentId', 'title', 'startAt', 'startOffset', 'endAt', 'leadMinutes'].includes(key))
    || typeof row.accountKey !== 'string' || !identifier(row.calendarId) || !identifier(row.eventId) || !identifier(row.ownerAgentId)
    || typeof row.title !== 'string' || typeof row.startAt !== 'string' || typeof row.endAt !== 'string'
    || typeof row.leadMinutes !== 'number' || (row.startOffset !== undefined && (typeof row.startOffset !== 'string'
      || verifiedOffset(row.startOffset) !== row.startOffset || !CANONICAL_OFFSET.test(row.startOffset)))) return undefined
  const binding = { accountKey: row.accountKey, calendarId: row.calendarId, eventId: row.eventId,
    ownerAgentId: row.ownerAgentId, title: row.title, startAt: row.startAt, endAt: row.endAt, leadMinutes: row.leadMinutes,
    ...(typeof row.startOffset === 'string' ? { startOffset: row.startOffset } : {}) }
  if (!identityValid(binding) || literalTitle(binding.title) !== binding.title
    || normalizedInstant(binding.startAt) !== binding.startAt || normalizedInstant(binding.endAt) !== binding.endAt
    || Date.parse(binding.endAt) <= Date.parse(binding.startAt)) return undefined
  return binding
}

function noticePlan(binding: CalendarReminderBinding, now: number): CalendarReminderPlan {
  const runAt = new Date(Math.max(now, Date.parse(binding.startAt) - binding.leadMinutes * 60_000)).toISOString()
  return { binding, runAt, text: calendarReminderText(binding) }
}

/** Stable identity for one owner's notice, independent of appointment edits.
 * @param binding - A validated provider and owner association.
 * @returns A non-secret, collision-resistant identity for the local ledger.
 */
export function calendarReminderKey(binding: CalendarReminderBinding): string {
  return createHash('sha256').update(JSON.stringify([binding.accountKey, binding.calendarId, binding.eventId, binding.ownerAgentId])).digest('hex')
}

/** Prepare a literal notice only for a future confirmed provider event.
 * @param input - Verified provider identity, owner, event data and current time.
 * @returns A bounded local notice plan or undefined if the event is not qualified.
 */
export function planCalendarReminder(input: CalendarReminderInput): CalendarReminderPlan | undefined {
  if (!Number.isSafeInteger(input.now) || input.now < 0 || input.now > 8_640_000_000_000_000) return undefined
  const binding = bindingFrom(input)
  if (!binding || Date.parse(binding.startAt) <= input.now) return undefined
  return noticePlan(binding, input.now)
}

/** Re-evaluate the bound event using a fresh exact provider receipt; never infer a different account or event.
 * @param binding - Existing durable notice identity.
 * @param receipt - Current trusted account fingerprint and literal event readback.
 * @returns A bounded disposition without any external mutation.
 */
export function reconcileCalendarReminder(binding: CalendarReminderBinding,
  receipt: { readonly accountKey: string; readonly event: unknown; readonly now: number }): CalendarReminderRevalidation {
  if (!Number.isSafeInteger(receipt.now) || receipt.now < 0 || receipt.now > 8_640_000_000_000_000
    || receipt.accountKey !== binding.accountKey || !identityValid(binding)) return { kind: 'unverified' }
  const event = record(receipt.event)
  if (!event || event.id !== binding.eventId) return { kind: 'unverified' }
  if (event.status === 'cancelled') return { kind: 'cancelled' }
  const updated = bindingFrom({ ...binding, event })
  if (!updated) return { kind: 'unverified' }
  if (Date.parse(updated.endAt) <= receipt.now) return { kind: 'expired' }
  const plan = noticePlan(updated, receipt.now)
  return { kind: Date.parse(plan.runAt) > receipt.now ? 'reschedule' : 'due', plan }
}
