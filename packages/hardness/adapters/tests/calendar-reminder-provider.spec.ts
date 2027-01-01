import { describe, expect, it, vi } from 'vitest'
import { createCalendarReminderScheduler, createCalendarReminderVerifier } from '../src/calendar-reminder-provider.ts'
import { MemoryProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
import { planCalendarReminder } from '../src/calendar-reminder-binding.ts'
import { readNativeCalendarIdentity, type GoogleApiRequest } from '@phoenix-ai/dsh-authorization/google'
const now = Date.parse('2027-01-05T12:00:00Z')
const event = { id: 'event-1', status: 'confirmed', summary: 'Cita ficticia', start: { dateTime: '2027-01-05T13:00:00Z' },
  end: { dateTime: '2027-01-05T13:30:00Z' } }
const reply = (data: unknown) => ({ status: 200, ok: true, body: JSON.stringify(data) })
async function identity() { return readNativeCalendarIdentity(async () => reply({ id: 'owner@example.test' }), 'primary') }
async function bound() {
  const plan = planCalendarReminder({ ...await identity(), ownerAgentId: 'session-a', eventId: event.id, leadMinutes: 30, now, event })
  if (!plan) throw Error('missing appointment')
  return plan.binding
}

describe('authorized calendar scheduler and fresh readback', () => {
  it('links only an active owner and returns one durable schedule after retry', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
    const scheduler = createCalendarReminderScheduler(engine, id => id === 'session-a', () => now)
    const input = { identity: await identity(), ownerAgentId: 'session-a', leadMinutes: 30, event }
    const first = await scheduler.link(input)
    expect(first).toMatchObject({ taskId: expect.any(String), runAt: '2027-01-05T12:30:00.000Z' })
    expect(await scheduler.link(input)).toEqual(first)
    expect(await scheduler.link({ ...input, ownerAgentId: 'other-session' })).toBeUndefined()
    expect(await engine.list()).toHaveLength(1)
    if (!first) throw Error('missing first notice')
    await engine.cancel(first.taskId)
    expect(await scheduler.link(input)).toBeUndefined()
  })
  it('revalidates the exact event in a pinned background transaction before delivery', async () => {
    const dispatch = vi.fn(async (request: GoogleApiRequest) => reply(request.path.includes('primary?') ? { id: 'owner@example.test' } : event))
    const read = vi.fn(async (_services: readonly string[], callback: (request: typeof dispatch) => Promise<unknown>) => callback(dispatch))
    const verifier = createCalendarReminderVerifier(() => ({ nativeWorkspaceReadTransaction: read }) as never, () => now + 30 * 60_000)
    await expect(verifier(await bound())).resolves.toMatchObject({ kind: 'due' })
    expect(dispatch.mock.calls.map(([request]) => request.path)).toEqual([
      'calendars/primary?fields=id', 'calendars/owner%40example.test/events/event-1?fields=id%2Cstatus%2Csummary%2Cstart%2Cend',
    ])
    expect(read).toHaveBeenCalledOnce()
  })
  it('never queries the event when primary account changed or when the native connection is missing', async () => {
    const dispatch = vi.fn(async (_: GoogleApiRequest) => reply({ id: 'different@example.test' }))
    const read = vi.fn(async (_services: readonly string[], callback: (request: typeof dispatch) => Promise<unknown>) => callback(dispatch))
    const verifier = createCalendarReminderVerifier(() => ({ nativeWorkspaceReadTransaction: read }) as never, () => now)
    expect(await verifier(await bound())).toEqual({ kind: 'unverified' })
    expect(dispatch).toHaveBeenCalledOnce()
    expect(await createCalendarReminderVerifier(() => undefined, () => now)(await bound())).toEqual({ kind: 'unverified' })
  })
})
