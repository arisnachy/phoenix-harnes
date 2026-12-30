import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import SessionStore from '@phoenix-ai/dsh-session'
import AgentRegistry, { type Agent } from '@phoenix-ai/dsh-agent'
import UserQuestionService from '@phoenix-ai/dsh-user-questions'
import TypertRegistry from '@phoenix-ai/dsh-typert-registry'
import { createApiProxy } from '../src/api-proxy.ts'
import type { SessionEvent, SessionHeader, SessionId } from '@phoenix-ai/dsh-session'
import { pendingLiveDelivery, recoverColdDeliveries } from '../src/live-delivery-recovery.ts'

const now = 10000
const sid = (id: string) => id as SessionId
const header = (id: string): SessionHeader => ({ id: sid(id), version: 0, createdAt: 1, cwd: '/workspace' })
const event = (seq: number, type: string, data: unknown) => ({ seq, type, data }) as SessionEvent
const goal = (phase = 'active') => event(2, 'goal/change', { operation: 'create', goal: { id: 'g', phase } })
const delivery = (data = {}) => event(3, 'hardness/delivery', { id: 'd', goalId: 'g', deadline: now + 1000, version: 1, closed: false, ...data })
const log = () => [
  event(0, 'turn/start', {}), event(1, 'user/message', { source: { kind: 'user' } }), goal(), delivery(),
]

describe('cold recovery of explicitly linked live delivery', () => {
  it('requires a live authorization, a matching unexpired delivery and this session lineage', () => {
    const meta = header('valid')
    expect(pendingLiveDelivery(meta, log(), now)).toBe(true)
    expect(pendingLiveDelivery(meta, [goal(), delivery()], now)).toBe(false)
    expect(pendingLiveDelivery(meta, [...log(), event(4, 'goal/change', { operation: 'clear' })], now)).toBe(false)
    expect(pendingLiveDelivery(meta, [...log(), event(4, 'goal/change', { goal: { id: 'g', phase: 'blocked' } })], now)).toBe(false)
    expect(pendingLiveDelivery(meta, [...log(), event(4, 'hardness/delivery', { id: 'd', goalId: 'g', deadline: now, closed: false })], now)).toBe(false)
    expect(pendingLiveDelivery(meta, [...log(), event(4, 'hardness/delivery', { id: 'd', goalId: 'g', deadline: now + 1, closed: true })], now)).toBe(false)
    const stop = event(4, 'turn/end', { reason: { kind: 'aborted', reason: { kind: 'user' } } })
    expect(pendingLiveDelivery(meta, [...log(), stop], now)).toBe(false)
    const steer = event(4, 'turn/end', { steering: true, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    expect(pendingLiveDelivery(meta, [...log(), steer], now)).toBe(true)
    expect(pendingLiveDelivery({ ...meta, origin: 'subagent' }, log(), now)).toBe(false)
    expect(pendingLiveDelivery({ ...meta, parentSession: sid('parent'), seedLength: 4 }, log(), now)).toBe(false)
  })
  it('resumes a cold delivery once, skips unrelated and live sessions, retries a transient failure', async () => {
    const rows = ['active', 'ordinary', 'live', 'retry'].map(id => ({ header: header(id), revision: 'r1' }))
    const live = new Set([sid('live')])
    const resume = vi.fn(async (id: SessionId) => {
      if (id === 'retry' && resume.mock.calls.filter(([id]) => id === 'retry').length === 1) return false
      live.add(id)
      return true
    })
    const inspect = vi.fn(async (id: SessionId) => ({ meta: header(id), events: id === 'ordinary' ? [goal()] : log() }))
    const deps = {
      snapshots: async () => rows, inspect, resume, isLive: (id: SessionId) => live.has(id),
      isDeleting: () => false, now: () => now, onError: () => {}, signal: new AbortController().signal,
    }
    const scanned = new Map()
    await recoverColdDeliveries(deps, scanned)
    await recoverColdDeliveries(deps, scanned)
    await recoverColdDeliveries(deps, scanned)
    expect(resume.mock.calls.map(([id]) => id)).toEqual(['active', 'retry', 'retry'])
    expect(inspect.mock.calls.filter(([id]) => id === 'ordinary')).toHaveLength(1)
    expect(inspect.mock.calls.some(([id]) => id === 'live')).toBe(false)
  })
})
it('starts a cold recovery sweep from the Host itself without any client request', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(UserQuestionService)
    const meta = header('unfinished-durable-delivery')
    const stopped = header('stopped-delivery')
    const deadline = Date.now() + 60000
    const events = [...log().slice(0, 3), delivery({ deadline })]
    const cancelled = [...events, event(4, 'turn/end', { reason: { kind: 'aborted', reason: { kind: 'user' } } })]
    const snapshots = vi.fn(async () => [meta, stopped].map(header => ({ header, revision: 'revision' })))
    const inspect = vi.fn(async (id: SessionId) => id === meta.id ? { meta, events } : { meta: stopped, events: cancelled })
    ctx.provide('sessionPersistence', { list: async () => [meta, stopped], listSnapshots: snapshots, inspect } as never)
    const resume = vi.spyOn(ctx.agents, 'resume').mockImplementation(async ({ resumeSessionId }) => {
      const session = ctx.sessions.create(resumeSessionId, { meta: { cwd: '/workspace' } })
      return { agent: { id: resumeSessionId, session, ctx } as Agent, dispose: async () => {} }
    })
    createApiProxy(ctx, { defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }), cwd: '/workspace' })
    await vi.waitFor(() => expect(snapshots).toHaveBeenCalledTimes(1), { timeout: 4000, interval: 30 })
    await vi.waitFor(() => expect(inspect).toHaveBeenCalled(), { timeout: 1000, interval: 30 })
    await vi.waitFor(() => expect(resume).toHaveBeenCalledTimes(1), { timeout: 1000, interval: 30 })
    expect(resume.mock.calls[0]?.[0].resumeSessionId).toBe(meta.id)
  } finally {
    await ctx.fiber.dispose()
  }
})
