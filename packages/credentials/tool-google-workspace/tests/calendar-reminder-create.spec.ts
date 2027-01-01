import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import { AuthorizationError } from '@phoenix-ai/dsh-authorization'
import { installGoogleCalendarReminderScheduler, type GoogleApiRequest } from '@phoenix-ai/dsh-authorization/google'
import { apply } from '../src/index.ts'

const input = { summary: 'Cita QA privada ficticia', start: '2027-01-05T09:00:00-04:00', end: '2027-01-05T09:30:00-04:00' }
const event = { id: 'event-qa', status: 'confirmed', summary: input.summary, start: { dateTime: '2027-01-05T13:00:00Z' },
  end: { dateTime: '2027-01-05T13:30:00Z' } }
const reply = (data: unknown, status = 200) => ({ status, ok: status >= 200 && status < 300, body: JSON.stringify(data) })
type Fault = 'none' | 'native-unavailable' | 'preflight-revoked' | 'account-changed' | 'write-unknown' | 'local-failed' | 'wrong-receipt'
async function mount(approved: boolean, fault: Fault = 'none') {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const dispatch = vi.fn(async (r: GoogleApiRequest) => {
    if (r.method === 'POST') {
      if (fault === 'write-unknown') throw Error('uncertain network write')
      return reply(fault === 'wrong-receipt' ? { ...event, summary: 'Otro evento' } : event)
    }
    return reply({ id: fault === 'account-changed' ? 'different@example.test' : 'owner@example.test' })
  })
  const preflight = vi.fn(async (_services: readonly string[], action: (r: typeof dispatch) => Promise<unknown>) => {
    if (fault === 'native-unavailable') throw new AuthorizationError('native unavailable', 'GOOGLE_NATIVE_REQUIRED')
    if (fault === 'preflight-revoked') throw new AuthorizationError('grant changed', 'GOOGLE_TRANSACTION_CLOSED')
    return action(vi.fn(async () => reply({ id: 'owner@example.test' })))
  })
  const transaction = vi.fn(async (_services: readonly string[], action: (r: typeof dispatch) => Promise<unknown>) => action(dispatch))
  const fallback = vi.fn(async (_r: GoogleApiRequest) => reply(event))
  const link = vi.fn(async (_args: unknown) => {
    if (fault === 'local-failed') throw Error('ledger unavailable')
    return { taskId: 'reminder-qa', runAt: '2027-01-05T12:30:00.000Z' }
  })
  const ask = vi.fn(async (_review: { reason?: string }) => approved ? 'allowed-once' : 'rejected')
  ctx.provide('googleApi', { request: fallback, nativeWorkspaceTransaction: transaction, nativeWorkspaceReadTransaction: preflight } as never)
  installGoogleCalendarReminderScheduler(ctx, { link })
  ctx.provide('approval', { request: ask } as never)
  apply(ctx)
  const execute = (args: Record<string, unknown> = input) => ctx.tools.execute({ name: 'google_calendar_create_event', arguments: args,
    callId: 'qa-create-linked-calendar' as never, signal: new AbortController().signal, agent: { id: 'session-a', ctx, session: { header: {} } } as never })
  return { ctx, dispatch, preflight, transaction, fallback, link, ask, execute }
}

describe('approved exact calendar creation with native reminder', () => {
  it('reviews the default 30-minute notice and links one verified readback to the calling owner', async () => {
    const h = await mount(true)
    try {
      const result = await h.execute()
      expect(result.isError, JSON.stringify(result.content)).toBe(false)
      expect(h.ask.mock.calls[0]?.[0].reason).toContain('30 minutos')
      expect(h.dispatch.mock.calls.filter(([r]) => r.method === 'POST')).toHaveLength(1)
      expect(h.link).toHaveBeenCalledWith({ ownerAgentId: 'session-a', leadMinutes: 30, event,
        identity: { accountKey: expect.stringMatching(/^[a-f0-9]{64}$/u), calendarId: 'owner@example.test' } })
      expect(h.fallback).not.toHaveBeenCalled()
      expect(result.value).toMatchObject({ data: { ...event, phoenixReminder: { status: 'scheduled', runAt: '2027-01-05T12:30:00.000Z' } } })
    } finally { await h.ctx.fiber.dispose() }
  })
  it('honors explicit opt-out, retaining one normal event creation and no native notice', async () => {
    const h = await mount(true)
    try {
      const result = await h.execute({ ...input, remind_in_phoenix: false })
      expect(result.isError).toBe(false)
      expect(h.preflight).not.toHaveBeenCalled()
      expect(h.fallback).toHaveBeenCalledOnce()
      expect(h.link).not.toHaveBeenCalled()
      expect(result.value).toMatchObject({ data: { phoenixReminder: { status: 'not-requested' } } })
    } finally { await h.ctx.fiber.dispose() }
  })
  it('never authorizes by timeout or creates a reminder after approval is denied', async () => {
    const h = await mount(false)
    try {
      expect((await h.execute()).isError).toBe(true)
      expect(h.preflight).not.toHaveBeenCalled()
      expect(h.dispatch).not.toHaveBeenCalled()
      expect(h.fallback).not.toHaveBeenCalled()
      expect(h.link).not.toHaveBeenCalled()
    } finally { await h.ctx.fiber.dispose() }
  })
  it.each(['account-changed', 'preflight-revoked', 'write-unknown', 'wrong-receipt'] as const)('never retries or links an uncertain write: %s', async (fault) => {
    const h = await mount(true, fault)
    try {
      expect((await h.execute()).isError).toBe(true)
      expect(h.fallback).not.toHaveBeenCalled()
      expect(h.link).not.toHaveBeenCalled()
      expect(h.dispatch.mock.calls.filter(([r]) => r.method === 'POST')).toHaveLength(fault === 'account-changed' || fault === 'preflight-revoked' ? 0 : 1)
    } finally { await h.ctx.fiber.dispose() }
  })
  it.each(['native-unavailable', 'local-failed'] as const)('reports confirmed event with unavailable local notice without duplicating it: %s', async (fault) => {
    const h = await mount(true, fault)
    try {
      const result = await h.execute()
      expect(result.isError).toBe(false)
      expect(result.value).toMatchObject({ data: { ...event, phoenixReminder: { status: 'unavailable' } } })
      expect(h.dispatch.mock.calls.filter(([r]) => r.method === 'POST').length + h.fallback.mock.calls.length).toBe(1)
    } finally { await h.ctx.fiber.dispose() }
  })
})
