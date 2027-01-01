import { describe, expect, it, vi } from 'vitest'
import { createProactivityExecutor, type ProactivityRuntimeConfig } from '../src/proactivity-runtime.ts'
import { MemoryProactivityStore, NATIVE_REMINDER_INSTRUCTION, ProactivityEngine } from '../src/proactivity-engine.ts'
import { calendarReminderText, planCalendarReminder, reconcileCalendarReminder } from '../src/calendar-reminder-binding.ts'

const now = Date.parse('2027-01-05T12:00:00Z')
const accountKey = 'a'.repeat(64)
const event = { id: 'event-1', status: 'confirmed', summary: 'Cita ficticia', start: { dateTime: '2027-01-05T13:00:00Z' }, end: { dateTime: '2027-01-05T13:30:00Z' } }
const base = { ownerAgentId: 'session-a', accountKey, calendarId: 'calendar-a', eventId: event.id, leadMinutes: 30 }

async function fixture(verifyCalendarReminder?: ProactivityRuntimeConfig['verifyCalendarReminder']) {
  const config: ProactivityRuntimeConfig = { pollMs: 1000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000,
    ...(verifyCalendarReminder === undefined ? {} : { verifyCalendarReminder }) }
  // If the event is not freshly verified as due, the runtime must never acquire an agent or deliver a message.
  const agents = new Proxy({}, { get() { throw Error('unexpected agent access') } })
  const engine = new ProactivityEngine(new MemoryProactivityStore(), createProactivityExecutor(agents as never, undefined, config))
  const p = planCalendarReminder({ ...base, event, now })
  if (!p) throw Error('missing plan')
  const task = await engine.create({ title: 'Cita ficticia', instruction: NATIVE_REMINDER_INSTRUCTION,
    createdBy: 'user', delivery: 'chat', targetAgentId: base.ownerAgentId, nativeReminderText: p.text,
    runAt: p.runAt, calendarReminder: p.binding, catchUp: 'latest' })
  return { engine, task }
}

describe('revalidate a calendar notice before native delivery', () => {
  it('never delivers an unverified appointment; retries with a bounded interval', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2027-01-05T12:30:00Z'))
      const { engine, task } = await fixture()
      await engine.runDue(new Date())
      expect(await engine.get(task.id)).toMatchObject({ status: 'scheduled', nextRunAt: '2027-01-05T12:35:00.000Z', history: [] })
    } finally { vi.useRealTimers() }
  })
  it('completes a cancelled appointment without acquiring an agent or sending a message', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2027-01-05T12:30:00Z'))
      const verify = vi.fn(async () => ({ kind: 'cancelled' as const }))
      const { engine, task } = await fixture(verify)
      await engine.runDue(new Date())
      expect(verify).toHaveBeenCalledOnce()
      expect(await engine.get(task.id)).toMatchObject({ status: 'completed', history: [{ summary: 'Calendar event cancelled; no reminder delivered.' }] })
    } finally { vi.useRealTimers() }
  })
  it('persists a changed title before allowing a freshly verified reminder to reach the owner', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2027-01-05T12:30:00Z'))
      const { engine, task } = await fixture(async binding => reconcileCalendarReminder(binding, {
        accountKey, event: { ...event, summary: 'Cita actualizada' }, now: Date.now(),
      }))
      await engine.runDue(new Date())
      expect(await engine.get(task.id)).toMatchObject({ status: 'scheduled', nextRunAt: '2027-01-05T12:30:01.000Z',
        calendarReminder: { title: 'Cita actualizada' }, nativeReminderText: expect.stringContaining('Cita actualizada'), history: [] })
    } finally { vi.useRealTimers() }
  })
  it('persists a verified change of event offset even when the actual instant is unchanged', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2027-01-05T12:30:00Z'))
      const { engine, task } = await fixture(async binding => reconcileCalendarReminder(binding, {
        accountKey, event: { ...event, start: { dateTime: '2027-01-05T09:00:00-04:00' } }, now: Date.now(),
      }))
      await engine.runDue(new Date())
      expect(await engine.get(task.id)).toMatchObject({ status: 'scheduled', nextRunAt: '2027-01-05T12:30:01.000Z', history: [],
        calendarReminder: { startAt: '2027-01-05T13:00:00.000Z', startOffset: '-04:00' },
        nativeReminderText: expect.stringContaining('9:00 a. m. (UTC-04:00)') })
    } finally { vi.useRealTimers() }
  })
  it('cannot substitute another owner or event through a malformed verifier receipt', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2027-01-05T12:30:00Z'))
      const { engine, task } = await fixture(async (binding) => {
        const swapped = { ...binding, ownerAgentId: 'another-session' }
        return { kind: 'due', plan: { binding: swapped, runAt: new Date().toISOString(), text: calendarReminderText(swapped) } }
      })
      await engine.runDue(new Date())
      expect(await engine.get(task.id)).toMatchObject({ status: 'scheduled', nextRunAt: '2027-01-05T12:35:00.000Z',
        calendarReminder: { ownerAgentId: base.ownerAgentId }, history: [] })
    } finally { vi.useRealTimers() }
  })
  it('completes an unavailable expired event without model work or stale notification', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2027-01-05T13:30:00Z'))
      const { engine, task } = await fixture(async () => { throw Error('broker unavailable') })
      await engine.runDue(new Date())
      expect(await engine.get(task.id)).toMatchObject({ status: 'completed', history: [
        { summary: 'Calendar event could not be verified; no reminder delivered.' },
      ] })
    } finally { vi.useRealTimers() }
  })
  it('re-arms the native notice for a freshly verified later appointment without sending stale text', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2027-01-05T12:30:00Z'))
      const { engine, task } = await fixture(async binding => reconcileCalendarReminder(binding, {
        accountKey, event: { ...event, start: { dateTime: '2027-01-05T15:00:00Z' }, end: { dateTime: '2027-01-05T15:30:00Z' } }, now: Date.now(),
      }))
      await engine.runDue(new Date())
      expect(await engine.get(task.id)).toMatchObject({ status: 'scheduled', nextRunAt: '2027-01-05T14:30:00.000Z', history: [] })
    } finally { vi.useRealTimers() }
  })
})
