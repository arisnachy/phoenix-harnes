import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import AgentRegistry from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import LlmRuntime from '@phoenix-ai/dsh-llm'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import { installGoogleCalendarReminderScheduler, type GoogleApiRequest } from '@phoenix-ai/dsh-authorization/google'
import { apply as registerGoogleWorkspace } from '@phoenix-ai/dsh-tool-google-workspace/src/index.ts'
import { MemoryProactivityStore, ProactivityEngine } from '@phoenix-ai/dsh-hardness-adapters/src/proactivity-engine.ts'
import { createProactivityExecutor } from '@phoenix-ai/dsh-hardness-adapters/src/proactivity-runtime.ts'
import { createCalendarReminderScheduler, createCalendarReminderVerifier } from '@phoenix-ai/dsh-hardness-adapters/src/calendar-reminder-provider.ts'

describe('calendar-created native reminder through actual Host and registered tools', () => {
  it('creates one reviewed synthetic appointment, revalidates it, and delivers one local owner notice without inference', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-01-05T12:00:00Z'))
    const ctx = new Context()
    const store = new MemoryProactivityStore()
    const event = { id: 'qa-event', status: 'confirmed', summary: 'Cita QA privada',
      start: { dateTime: '2027-01-05T13:00:00Z' }, end: { dateTime: '2027-01-05T13:30:00Z' } }
    try {
      await ctx.plugin(LlmRuntime); await ctx.plugin(SessionStore); await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime); await ctx.plugin(AgentRegistry); await ctx.plugin(AgentLoop, { agents: [] })
      const owner = ctx.agentLoop.create(SessionId('qa-calendar-owner'), { provider: 'unavailable', model: 'unavailable' })
      const other = ctx.agentLoop.create(SessionId('qa-calendar-other'), { provider: 'unavailable', model: 'unavailable' })
      const dispatch = vi.fn(async (req: GoogleApiRequest) => ({ status: 200, ok: true,
        body: JSON.stringify(req.path.includes('primary?') ? { id: 'owner@example.test' } : event) }))
      const tx = async (_services: unknown, callback: (request: typeof dispatch) => Promise<unknown>) => callback(dispatch)
      const fallback = vi.fn(async () => { throw Error('unexpected fallback') })
      ctx.provide('googleApi', { nativeWorkspaceTransaction: tx, nativeWorkspaceReadTransaction: tx, request: fallback } as never)
      const ask = vi.fn(async () => 'allowed-once')
      ctx.provide('approval', { request: ask } as never)
      const executor = createProactivityExecutor(ctx.agents, undefined, { pollMs: 1000, privateWorkProvider: 'spawn',
        privateWorkResultChars: 1000, verifyCalendarReminder: createCalendarReminderVerifier(() => ctx.get('googleApi')) })
      const engine = new ProactivityEngine(store, executor)
      installGoogleCalendarReminderScheduler(ctx,
        createCalendarReminderScheduler(engine, id => ctx.agents.roots().some(agent => id === agent.id)))
      expect((ctx.get as (key: string) => unknown)('googleCalendarReminderScheduler')).toBeUndefined()
      registerGoogleWorkspace(ctx)
      const result = await ctx.tools.execute({ name: 'google_calendar_create_event', arguments: {
        summary: event.summary, start: event.start.dateTime, end: event.end.dateTime,
      }, callId: 'qa-calendar-create' as never, signal: new AbortController().signal, agent: owner })
      expect(result.isError, JSON.stringify(result.content)).toBe(false)
      expect(result.value).toMatchObject({ data: { phoenixReminder: { status: 'scheduled', runAt: '2027-01-05T12:30:00.000Z' } } })
      expect(ask).toHaveBeenCalledOnce()
      expect(dispatch.mock.calls.filter(([req]) => req.method === 'POST')).toHaveLength(1)
      const tasks = await engine.list()
      expect(tasks).toHaveLength(1)
      expect(tasks[0]).toMatchObject({ targetAgentId: owner.id, status: 'scheduled' })
      vi.setSystemTime(new Date('2027-01-05T12:30:00Z'))
      const resumed = new ProactivityEngine(store, executor)
      await resumed.runDue(new Date()); await owner.whenIdle()
      const visible = () => owner.session.events.filter(e => e.type === 'assistant/message').filter(e => e.data.message.source.model === 'native-reminder')
      expect(visible()).toHaveLength(1)
      expect(visible()[0]?.data.message.content).toEqual([{ type: 'text',
        text: 'Recordatorio: Cita: Cita QA privada | Inicio: 5 ene 2027, 1:00 p. m. (UTC)\nProgramado: 2027-01-05T12:30:00.000Z' }])
      await resumed.runDue(new Date())
      expect(visible()).toHaveLength(1)
      expect(other.session.events.some(e => e.type === 'assistant/message')).toBe(false)
      expect(owner.session.events.some(e => e.type === 'request/header')).toBe(false)
      expect(fallback).not.toHaveBeenCalled()
      expect(await resumed.get(tasks[0]!.id)).toMatchObject({ status: 'completed' })
    } finally { await ctx.fiber.dispose(); vi.useRealTimers() }
  })
})
