/** Host-owned calendar scheduling and exact, account-bound provider readback. */
import { readNativeCalendarIdentity, type GoogleCalendarReminderScheduler } from '@phoenix-ai/dsh-authorization/google'
import type GoogleApiBroker from '@phoenix-ai/dsh-authorization/google'
import {
  calendarReminderKey, parseCalendarReminderBinding, planCalendarReminder, reconcileCalendarReminder,
  type CalendarReminderBinding, type CalendarReminderRevalidation,
} from './calendar-reminder-binding.ts'
import { NATIVE_REMINDER_INSTRUCTION, type ProactivityEngine } from './proactivity-engine.ts'

function calendarPathId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 1024 && /^[A-Za-z0-9_.@+\-]+$/u.test(value)
    && value !== '.' && value !== '..' && value !== 'primary'
}
function eventPathId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 1024 && /^[A-Za-z0-9_-]+$/u.test(value)
}

/** Link an exactly confirmed event to the owning conversation, never to another session.
 * @param engine - Persistent task ledger.
 * @param ownerActive - Host-owned root agent check.
 * @param clock - Testable current clock.
 * @returns An internal service; not a model tool.
 */
export function createCalendarReminderScheduler(engine: ProactivityEngine, ownerActive: (id: string) => boolean,
  clock: () => number = Date.now): GoogleCalendarReminderScheduler {
  return {
    async link(input) {
      if (!ownerActive(input.ownerAgentId) || !calendarPathId(input.identity.calendarId)) return undefined
      const row = input.event
      if (!row || typeof row !== 'object' || !('id' in row) || !eventPathId(row.id)) return undefined
      const plan = planCalendarReminder({ ...input.identity, ownerAgentId: input.ownerAgentId, leadMinutes: input.leadMinutes,
        eventId: row.id, event: row, now: clock() })
      if (!plan) return undefined
      const task = await engine.create({ title: ('Recordatorio: ' + plan.binding.title).slice(0, 120), instruction: NATIVE_REMINDER_INSTRUCTION,
        createdBy: 'user', targetAgentId: input.ownerAgentId, delivery: 'chat', catchUp: 'latest',
        calendarReminder: plan.binding, nativeReminderText: plan.text, runAt: plan.runAt })
      if ((task.status !== 'scheduled' && task.status !== 'running') || !task.calendarReminder
        || calendarReminderKey(task.calendarReminder) !== calendarReminderKey(plan.binding)) return undefined
      return { taskId: task.id, runAt: task.nextRunAt }
    },
  }
}

/** Prepare a read-only event verification callback; no fallback account or external mutation.
 * @param broker - Resolve the active native Google broker at execution time.
 * @param clock - Current clock for deterministic verification.
 * @returns A callback for the durable reminder runtime.
 */
export function createCalendarReminderVerifier(broker: () => Pick<GoogleApiBroker, 'nativeWorkspaceReadTransaction'> | undefined,
  clock: () => number = Date.now): (binding: CalendarReminderBinding) => Promise<CalendarReminderRevalidation> {
  return async (raw) => {
    const binding = parseCalendarReminderBinding(raw), api = broker()
    if (!binding || !api || !calendarPathId(binding.calendarId) || !eventPathId(binding.eventId)) return { kind: 'unverified' }
    const signal = AbortSignal.timeout(12_000)
    try {
      return await api.nativeWorkspaceReadTransaction(['calendar'], async (request) => {
        // Never query a secondary calendar or event on a different account.
        const identity = await readNativeCalendarIdentity(request, 'primary')
        if (identity.accountKey !== binding.accountKey) return { kind: 'unverified' }
        const fields = new URLSearchParams({ fields: 'id,status,summary,start,end' })
        const path = 'calendars/' + encodeURIComponent(binding.calendarId) + '/events/' + encodeURIComponent(binding.eventId)
          + '?' + fields.toString()
        const response = await request({ service: 'calendar', path })
        if (!response.ok || response.status < 200 || response.status >= 300 || response.body.length > 65_536) return { kind: 'unverified' }
        const event: unknown = JSON.parse(response.body)
        return reconcileCalendarReminder(binding, { accountKey: identity.accountKey, event, now: clock() })
      }, signal)
    } catch {
      return { kind: 'unverified' }
    }
  }
}
