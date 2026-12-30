import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import LlmRuntime, { createUserMessage } from '@phoenix-ai/dsh-llm'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime, { type ToolRunContext } from '@phoenix-ai/dsh-tools'
import AgentRegistry, { type Agent } from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import JsonlSessionPersistence from '@phoenix-ai/dsh-session-persistence-jsonl'
import GoalService from '@phoenix-ai/dsh-goal'
import * as GoalRoundDriver from '../packages/goal/goal-round-driver/src/index.ts'
import { MockAdapter, toolCallResponse, textResponse } from '../packages/core/agent-loop/tests/mock-adapter.ts'
import TypertRegistry from '@phoenix-ai/dsh-typert-registry'
import UserQuestionService from '@phoenix-ai/dsh-user-questions'
import { createApiProxy } from '../packages/host/apiproxy/src/api-proxy.ts'
import { liveDeliveryTools } from '../packages/hardness/adapters/src/live-delivery.ts'
import { pendingLiveDelivery } from '../packages/host/apiproxy/src/live-delivery-recovery.ts'

const tools = liveDeliveryTools()
async function call(agent: Agent, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const tool = tools.find(t => t.name === name)
  if (!tool) throw Error('Missing native delivery tool')
  const result: unknown = await tool.execute(args, { agent, signal: new AbortController().signal } as ToolRunContext)
  if (typeof result !== 'object' || result === null || Array.isArray(result)) throw Error('Invalid delivery receipt')
  return result as Record<string, unknown>
}
async function host(root: string): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(GoalService)
  await ctx.plugin(UserQuestionService)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(JsonlSessionPersistence, { root })
  return ctx
}

async function seed(ctx: Context, lab: string, id: SessionId, stopped: boolean): Promise<string> {
  const { agent } = await ctx.agents.create({
    sessionId: id, meta: { cwd: lab }, agentOptions: { provider: 'mock', model: 'mock' },
  })
  agent.session.append('turn/start', { turn: 1 })
  agent.session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: 'Authorize an original QA delivery and staged revisions.' }],
  }), { surfaceOp: 'append' })
  const goal = ctx.goals.create(agent, { objective: 'QA report', maxGoalRounds: 4 })
  const start = await call(agent, 'ld_begin', { plan: 'QA document', minutes: 10, goal_id: goal.id })
  if (typeof start['id'] !== 'string') throw Error('Missing delivery identity')
  const first = await call(agent, 'ld_publish', { id: start['id'], version: 0, title: 'QA', content: '# Original v1' })
  expect(first['version']).toBe(1)
  agent.session.append('turn/end', {
    turn: 1, reason: stopped ? { kind: 'aborted', reason: { kind: 'user' } } : { kind: 'completed' },
  })
  expect(await ctx.sessions.flush(agent.session)).toBe(true)
  return start['id']
}

describe('native live delivery cold boot with durable JSONL', () => {
  it('resumes one authorized agent, publishes V2 once, and never awakens a stopped or closed delivery', async () => {
    const temp = await realpath(tmpdir())
    const lab = await mkdtemp(join(temp, 'phoenix-live-delivery-cold-'))
    const root = join(lab, 'sessions')
    const active = SessionId('qa-live-active'), stopped = SessionId('qa-live-stopped')
    let ctx = await host(root)
    try {
      const delivery = await seed(ctx, lab, active, false)
      await seed(ctx, lab, stopped, true)
      await ctx.fiber.dispose()
      ctx = await host(root)

      const a = await ctx.sessionPersistence.inspect(active), s = await ctx.sessionPersistence.inspect(stopped)
      expect(pendingLiveDelivery(a.meta, a.events, Date.now())).toBe(true)
      expect(pendingLiveDelivery(s.meta, s.events, Date.now())).toBe(false)
      expect(ctx.agents.list()).toHaveLength(0)

      // Script only the provider response. The Host, agent loop, tools, goal driver and storage are real.
      const adapter = new MockAdapter([
        toolCallResponse('qa-publish-v2', 'ld_publish', { id: delivery, version: 1, content: '# Corrected v2', plan: 'Updated' }),
        toolCallResponse('qa-close', 'ld_done', { id: delivery, version: 2 }),
        textResponse('Version two delivered and closed.'),
      ])
      ctx.llm.registerAdapter(['mock'], adapter)
      for (const tool of tools) ctx.tools.register(tool)
      await ctx.plugin(GoalRoundDriver)
      createApiProxy(ctx, { defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }), cwd: lab })
      await vi.waitFor(() => expect(ctx.agents.get(active)?.session.events.some(e =>
        e.type === 'hardness/delivery' && e.data.closed)).toBe(true), { timeout: 15_000, interval: 50 })
      const agent = ctx.agents.get(active)
      if (!agent) throw Error('Cold agent not found')
      await agent.whenIdle()
      expect(ctx.agents.get(stopped)).toBeUndefined()
      expect(ctx.agents.list()).toHaveLength(1)
      expect(adapter.requests).toHaveLength(3)
      const deliveries = agent.session.events.filter(e => e.type === 'hardness/delivery')
      expect(deliveries.map(e => e.data.version)).toEqual([0, 1, 2, 2])
      expect(deliveries[1]?.data.snapshot?.content).toBe('# Original v1')
      expect(deliveries[2]?.data.snapshot?.content).toBe('# Corrected v2')
      expect(deliveries.at(-1)?.data.closed).toBe(true)
      expect(await ctx.sessions.flush(agent.session)).toBe(true)
      await ctx.fiber.dispose()
      ctx = await host(root)
      const closed = await ctx.sessionPersistence.inspect(active)
      expect(pendingLiveDelivery(closed.meta, closed.events, Date.now())).toBe(false)
      const inspected = vi.spyOn(ctx.sessionPersistence, 'inspect')
      createApiProxy(ctx, { defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }), cwd: lab })
      await vi.waitFor(() => expect(inspected).toHaveBeenCalledTimes(2), { timeout: 8_000, interval: 50 })
      expect(ctx.agents.list()).toHaveLength(0)
    } finally {
      await ctx.fiber.dispose()
      const child = relative(temp, await realpath(lab))
      if (!child || child === '..' || child.startsWith('..' + sep) || isAbsolute(child)) throw Error('Unsafe QA cleanup target')
      await rm(lab, { recursive: true, force: true })
    }
  }, 30_000)
})
