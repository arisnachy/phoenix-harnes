import { describe, expect, it } from 'vitest'
import { MemoryProactivityStore, NATIVE_REMINDER_INSTRUCTION, ProactivityEngine, type CreateProactivityTaskInput } from '../src/proactivity-engine.ts'
import { planCalendarReminder, calendarReminderKey, reconcileCalendarReminder } from '../src/calendar-reminder-binding.ts'

const now = Date.parse('2027-01-05T12:00:00Z')
const base = { ownerAgentId: 'session-a', accountKey: 'a'.repeat(64), calendarId: 'calendar-1', eventId: 'event-1', leadMinutes: 30 }
const event = { id: 'event-1', status: 'confirmed', summary: 'Cita ficticia', start: { dateTime: '2027-01-05T13:00:00Z' }, end: { dateTime: '2027-01-05T13:30:00Z' } }
function input(): CreateProactivityTaskInput {
  const plan = planCalendarReminder({ ...base, event, now })
  if (!plan) throw Error('calendar plan unavailable')
  return { title: 'Cita ficticia', instruction: NATIVE_REMINDER_INSTRUCTION, createdBy: 'user', delivery: 'chat',
    nativeReminderText: plan.text, targetAgentId: base.ownerAgentId, runAt: plan.runAt, catchUp: 'latest', calendarReminder: plan.binding }
}

describe('calendar-bound reminder persistence', () => {
  it('deduplicates one appointment across restarts and does not revive a cancelled notice', async () => {
    const store = new MemoryProactivityStore()
    let engine = new ProactivityEngine(store, { execute: async () => ({}) })
    const first = await engine.create(input())
    engine = new ProactivityEngine(store, { execute: async () => ({}) })
    const restored = await engine.get(first.id)
    expect(restored?.calendarReminder).toEqual(first.calendarReminder)
    expect(restored?.calendarReminder).toBeDefined()
    expect((await engine.create(input())).id).toBe(first.id)
    await engine.cancel(first.id)
    expect(await engine.create(input())).toMatchObject({ id: first.id, status: 'cancelled' })
    expect(await engine.list()).toHaveLength(1)
  })
  it('separates different actual events even when titles and due timestamps match', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
    const first = await engine.create(input())
    const secondBinding = planCalendarReminder({ ...base, eventId: 'event-2', event: { ...event, id: 'event-2' }, now })?.binding
    if (!secondBinding) throw Error('missing second binding')
    const second = await engine.create({ ...input(), calendarReminder: secondBinding })
    expect(second.id).not.toBe(first.id)
    expect(await engine.list()).toHaveLength(2)
  })
  it('rejects a mismatched owner, non-native execution and recurring event notice', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
    await expect(engine.create({ ...input(), targetAgentId: 'session-b' })).rejects.toThrow(/calendar/i)
    const { nativeReminderText: _, ...notNative } = input()
    await expect(engine.create({ ...notNative, instruction: 'run a task' })).rejects.toThrow(/calendar/i)
    await expect(engine.create({ ...input(), recurrence: { kind: 'interval', everyMs: 60_000 } })).rejects.toThrow(/calendar/i)
    expect(await engine.list()).toEqual([])
  })
  it('moves the same persisted notice when the verified appointment changes, without a fake delivery', async () => {
    const store = new MemoryProactivityStore()
    const moved = { ...event, start: { dateTime: '2027-01-05T15:00:00Z' }, end: { dateTime: '2027-01-05T15:30:00Z' } }
    let delivered = 0
    const engine = new ProactivityEngine(store, { execute: async (work) => {
      const binding = work.task.calendarReminder
      if (!binding) throw Error('missing binding')
      if (Date.parse(work.scheduledFor) < Date.parse('2027-01-05T14:30:00Z')) {
        const result = reconcileCalendarReminder(binding, { accountKey: base.accountKey, event: moved, now: Date.parse(work.scheduledFor) })
        if (result.kind !== 'reschedule') throw Error('expected moved appointment')
        return { calendarReschedule: result.plan }
      }
      delivered++
      return { summary: 'Verified local notice' }
    } })
    const task = await engine.create(input())
    await engine.runDue(new Date('2027-01-05T12:30:00Z'))
    const pending = await engine.get(task.id)
    expect(pending).toMatchObject({ id: task.id, nextRunAt: '2027-01-05T14:30:00.000Z', status: 'scheduled' })
    expect(pending?.history).toEqual([])
    expect(delivered).toBe(0)
    expect(calendarReminderKey(pending!.calendarReminder!)).toBe(calendarReminderKey(task.calendarReminder!))
    await engine.runDue(new Date('2027-01-05T14:30:00Z'))
    expect(delivered).toBe(1)
    expect(await engine.get(task.id)).toMatchObject({ status: 'completed' })
  })
})
