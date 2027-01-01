import { describe, expect, it } from 'vitest'
import { planCalendarReminder, reconcileCalendarReminder, calendarReminderKey, calendarReminderText, parseCalendarReminderBinding, type CalendarReminderBinding } from '../src/calendar-reminder-binding.ts'

const now = Date.parse('2027-01-05T12:00:00Z')
const accountKey = 'a'.repeat(64)
const event = { id: 'event-1', status: 'confirmed', summary: 'Cita ficticia', start: { dateTime: '2027-01-05T09:00:00-04:00' }, end: { dateTime: '2027-01-05T09:30:00-04:00' } }
const base = { accountKey, calendarId: 'calendar-1', eventId: event.id, ownerAgentId: 'session-a', leadMinutes: 30 }

function plan(): CalendarReminderBinding {
  const result = planCalendarReminder({ ...base, event, now })
  if (!result) throw Error('expected future reminder')
  return result.binding
}

describe('owner-bound native calendar reminder', () => {
  it('uses the exact verified future appointment, lead time and identity', () => {
    const p = planCalendarReminder({ ...base, event, now })
    expect(p).toMatchObject({ runAt: '2027-01-05T12:30:00.000Z', binding: {
      accountKey, calendarId: base.calendarId, eventId: event.id, ownerAgentId: base.ownerAgentId, leadMinutes: 30,
      title: event.summary, startAt: '2027-01-05T13:00:00.000Z', endAt: '2027-01-05T13:30:00.000Z',
    } })
    expect(p?.text).toContain('Cita ficticia')
  })
  it('presents the verified wall-clock appointment in Spanish, without using the Host timezone', () => {
    const p = planCalendarReminder({ ...base, event, now })
    expect(p?.text).toBe('Cita: Cita ficticia | Inicio: 5 ene 2027, 9:00 a. m. (UTC-04:00)')
    expect(p?.binding.startOffset).toBe('-04:00')
    expect(parseCalendarReminderBinding(p?.binding)).toEqual(p?.binding)
    const midnight = { ...event, start: { dateTime: '2027-01-06T00:15:00+05:30' }, end: { dateTime: '2027-01-06T01:00:00+05:30' } }
    expect(planCalendarReminder({ ...base, event: midnight, now })?.text)
      .toContain('6 ene 2027, 12:15 a. m. (UTC+05:30)')
  })
  it('does not change the stored format of a legacy association without offset evidence', () => {
    const { startOffset: _, ...legacy } = plan()
    expect(parseCalendarReminderBinding(legacy)).toEqual(legacy)
    expect(calendarReminderText(legacy)).toBe('Cita: Cita ficticia | Inicio (UTC): 2027-01-05T13:00:00.000Z')
    expect(parseCalendarReminderBinding({ ...legacy, startOffset: 'invalid' })).toBeUndefined()
  })
  it('never schedules an absent, cancelled, mismatched or already-started appointment', () => {
    for (const value of [null, { ...event, id: 'other' }, { ...event, status: 'cancelled' },
      { ...event, start: { dateTime: '2027-01-05T11:00:00Z' } }, { ...event, start: { dateTime: '2027-01-05T13:00:00' } }])
      expect(planCalendarReminder({ ...base, event: value, now })).toBeUndefined()
  })
  it('notifies soon instead of creating a past-due scheduled timestamp when lead time is shorter', () => {
    expect(planCalendarReminder({ ...base, event, now: now + 45 * 60_000 })?.runAt).toBe('2027-01-05T12:45:00.000Z')
  })
  it('keeps one stable identity across edits and isolates accounts, calendars and owner conversations', () => {
    const p = plan()
    expect(calendarReminderKey(p)).toBe(calendarReminderKey({ ...p, title: 'Nueva hora', startAt: '2027-01-05T14:00:00.000Z' }))
    for (const variant of [{ ...p, accountKey: 'b'.repeat(64) }, { ...p, calendarId: 'calendar-2' },
      { ...p, ownerAgentId: 'session-b' }, { ...p, eventId: 'event-2' }]) expect(calendarReminderKey(variant)).not.toBe(calendarReminderKey(p))
  })
  it('defers unverified account identity without posting an appointment reminder', () => {
    expect(reconcileCalendarReminder(plan(), { accountKey: 'b'.repeat(64), event, now: now + 30 * 60_000 }))
      .toMatchObject({ kind: 'unverified' })
    expect(reconcileCalendarReminder(plan(), { accountKey, event: { ...event, id: 'different' }, now }))
      .toMatchObject({ kind: 'unverified' })
  })
  it('honors cancellation and moves the same appointment to a new future notice time', () => {
    const p = plan()
    expect(reconcileCalendarReminder(p, { accountKey, event: { id: event.id, status: 'cancelled' }, now }))
      .toEqual({ kind: 'cancelled' })
    const moved = { ...event, start: { dateTime: '2027-01-05T15:00:00Z' }, end: { dateTime: '2027-01-05T15:30:00Z' } }
    const revised = reconcileCalendarReminder(p, { accountKey, event: moved, now: now + 30 * 60_000 })
    expect(revised).toMatchObject({ kind: 'reschedule', plan: { runAt: '2027-01-05T14:30:00.000Z' } })
    if (revised.kind === 'reschedule') expect(calendarReminderKey(revised.plan.binding)).toBe(calendarReminderKey(p))
  })
  it('only delivers after verified revalidation and skips expired appointments', () => {
    const p = plan()
    expect(reconcileCalendarReminder(p, { accountKey, event, now: now + 30 * 60_000 }))
      .toMatchObject({ kind: 'due', plan: { binding: p } })
    expect(reconcileCalendarReminder(p, { accountKey, event, now: now + 91 * 60_000 })).toEqual({ kind: 'expired' })
  })
})
