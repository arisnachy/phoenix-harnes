import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import { getGoogleCalendarReminderScheduler, installGoogleCalendarReminderScheduler, readNativeCalendarIdentity, type GoogleApiRequest } from '../src/google-broker.ts'
const response = (id: string) => ({ status: 200, ok: true, body: JSON.stringify({ id }) })

describe('calendar identity from native authorized provider', () => {
  it('shares the private scheduler only within its Host graph and removes it on disposal', async () => {
    const root = new Context(), other = new Context()
    try {
      const scheduler = { link: vi.fn(async () => undefined) }
      const dispose = installGoogleCalendarReminderScheduler(root, scheduler)
      expect(getGoogleCalendarReminderScheduler(root.extend({}))).toBe(scheduler)
      expect(getGoogleCalendarReminderScheduler(other)).toBeUndefined()
      expect((root.get as (key: string) => unknown)('googleCalendarReminderScheduler')).toBeUndefined()
      expect(() => installGoogleCalendarReminderScheduler(root, scheduler)).toThrow('already installed')
      dispose()
      expect(getGoogleCalendarReminderScheduler(root)).toBeUndefined()
      const disposeNext = installGoogleCalendarReminderScheduler(root, scheduler)
      dispose()
      expect(getGoogleCalendarReminderScheduler(root)).toBe(scheduler)
      disposeNext()
    } finally { await root.fiber.dispose(); await other.fiber.dispose() }
  })

  it('binds an actual primary calendar without returning its raw identity as the account key', async () => {
    const dispatch = vi.fn(async (_: GoogleApiRequest) => response('owner@example.test'))
    const identity = await readNativeCalendarIdentity(dispatch, 'primary')
    expect(identity).toMatchObject({ calendarId: 'owner@example.test', accountKey: expect.stringMatching(/^[a-f0-9]{64}$/u) })
    expect(dispatch.mock.calls.map(([request]) => request)).toEqual([{ service: 'calendar', path: 'calendars/primary?fields=id' }])
  })
  it('verifies the actual requested secondary calendar and a distinct account identity', async () => {
    const dispatch = vi.fn(async (request: GoogleApiRequest) =>
      response(request.path.includes('primary') ? 'owner@example.test' : 'secondary@group.calendar.google.com'))
    const own = await readNativeCalendarIdentity(dispatch, 'primary')
    const secondary = await readNativeCalendarIdentity(dispatch, 'secondary@group.calendar.google.com')
    expect(secondary).toEqual({ accountKey: own.accountKey, calendarId: 'secondary@group.calendar.google.com' })
    expect(dispatch.mock.calls[2]?.[0]?.path).toBe('calendars/secondary%40group.calendar.google.com?fields=id')
    expect((await readNativeCalendarIdentity(async () => response('another@example.test'), 'primary')).accountKey).not.toBe(own.accountKey)
  })
  it('rejects wrong calendar IDs, malformed responses and path-like inputs instead of guessing', async () => {
    const dispatch = vi.fn(async (_: GoogleApiRequest) => response('wrong@example.test'))
    await expect(readNativeCalendarIdentity(dispatch, '../calendar')).rejects.toThrow()
    expect(dispatch).not.toHaveBeenCalled()
    await expect(readNativeCalendarIdentity(dispatch, 'expected@example.test')).rejects.toThrow()
    await expect(readNativeCalendarIdentity(async () => ({ status: 200, ok: true, body: '{}' }), 'primary')).rejects.toThrow()
  })
})
