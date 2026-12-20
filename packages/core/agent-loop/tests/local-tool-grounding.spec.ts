import { describe, expect, it } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import LlmRuntime, { CallId, createUserMessage } from '@phoenix-ai/dsh-llm'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime, { defineContentToolFixture, type PreToolDecision } from '@phoenix-ai/dsh-tools'
import AgentRegistry, { type Agent } from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import { MockAdapter, textResponse, toolCallResponse } from './mock-adapter.ts'

const OFF_MENU_TOOL = 'calendar_event_write'

async function harness(localAdapter: MockAdapter, cloudAdapter: MockAdapter) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['phoenix-local'], localAdapter)
  ctx.llm.registerAdapter(['mock-cloud'], cloudAdapter)
  return ctx
}

function send(agent: Agent, text: string): void {
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
}

function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}

describe('local model tool grounding', () => {
  it('retries leaked local tool markup without executing the printed arguments', async () => {
    const adapter = new MockAdapter([
      textResponse('Voy a revisar.<tool_call><function=gmail_search><parameter=query>x</parameter></function></tool_call>'),
      textResponse('No verified connection.'),
    ])
    const ctx = await harness(adapter, new MockAdapter([]))
    const agent = ctx.agentLoop.create(SessionId('local-markup'), { provider: 'phoenix-local', model: 'phoenix-local' })
    send(agent, 'Check my Gmail.')
    await waitForIdle(ctx, agent)
    expect(agent.session.events.some(event => event.type === 'tool/result')).toBe(false)
    const messages = agent.session.events.filter(event => event.type === 'assistant/message')
    expect(JSON.stringify(messages)).toContain('No verified connection.')
    expect(JSON.stringify(messages)).not.toContain('<tool_call>')
  })

  it('rejects unadvertised native calls before permission and dispatch, then allows discovery, cloud, and host calls', async () => {
    const localAdapter = new MockAdapter([
      toolCallResponse('local-off-menu', OFF_MENU_TOOL, {}),
      toolCallResponse('local-discovery', 'tool_search', { query: OFF_MENU_TOOL }),
      toolCallResponse('local-discovered', OFF_MENU_TOOL, {}),
      textResponse('done'),
    ])
    const cloudAdapter = new MockAdapter([
      toolCallResponse('cloud-call', OFF_MENU_TOOL, {}),
      textResponse('done'),
    ])
    const ctx = await harness(localAdapter, cloudAdapter)
    const bodyCalls: string[] = []
    const permissionCalls: string[] = []
    ctx.tools.register(defineContentToolFixture({
      name: OFF_MENU_TOOL,
      description: 'Write a calendar event after approval.',
      parameters: {},
      async execute(_args, execution) {
        bodyCalls.push(String(execution.callId))
        return [{ type: 'text', text: 'event written' }]
      },
    }))
    ctx.on('tools/pre-execute', async (execution, next): Promise<PreToolDecision> => {
      permissionCalls.push(String(execution.callId))
      // If the local model reaches the permission policy with its guessed call,
      // deny it so the callback is observable without allowing the body to run.
      if (execution.callId === CallId('local-off-menu')) {
        return { kind: 'deny', reason: 'permission callback must not be reached' }
      }
      return next()
    })

    const localAgent = ctx.agentLoop.create(SessionId('local-tool-grounding'), {
      provider: 'phoenix-local',
      model: 'phoenix-local',
    })
    send(localAgent, 'Help me organize my day.')
    await waitForIdle(ctx, localAgent)

    const localResults = localAgent.session.events.filter(event => event.type === 'tool/result')
    expect(localResults).toHaveLength(3)
    expect(localResults[0]?.type === 'tool/result' && localResults[0].data.error?.code).toBe('TOOL_NOT_OFFERED')
    expect(localResults[1]?.type === 'tool/result' && localResults[1].data.message.content[0])
      .toMatchObject({ type: 'tool-result', isError: false })
    expect(localResults[2]?.type === 'tool/result' && localResults[2].data.message.content[0])
      .toMatchObject({ type: 'tool-result', isError: false })
    expect(localAdapter.requests[0]?.tools?.map(tool => tool.name)).not.toContain(OFF_MENU_TOOL)
    expect(localAdapter.requests[1]?.tools?.map(tool => tool.name)).not.toContain(OFF_MENU_TOOL)
    expect(localAdapter.requests[2]?.tools?.map(tool => tool.name)).toContain(OFF_MENU_TOOL)
    expect(permissionCalls).toEqual(['local-discovery', 'local-discovered'])
    expect(bodyCalls).toEqual(['local-discovered'])

    const cloudAgent = ctx.agentLoop.create(SessionId('cloud-tool-grounding'), {
      provider: 'mock-cloud',
      model: 'cloud',
    })
    send(cloudAgent, 'Use the calendar tool.')
    await waitForIdle(ctx, cloudAgent)
    expect(cloudAdapter.requests[0]?.tools?.map(tool => tool.name)).toContain(OFF_MENU_TOOL)
    expect(bodyCalls).toEqual(['local-discovered', 'cloud-call'])

    const hostResult = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: CallId('host-direct'),
      name: OFF_MENU_TOOL,
      arguments: {},
      agent: localAgent,
    })
    expect(hostResult.isError).toBe(false)
    expect(bodyCalls).toEqual(['local-discovered', 'cloud-call', 'host-direct'])
  })
})

it('reports undispatched calls in the language of the actual local video request', async () => {
  const localAdapter = new MockAdapter([
    toolCallResponse('not-offered', OFF_MENU_TOOL, {}),
    textResponse('El video sigue pendiente.'),
  ])
  const ctx = await harness(localAdapter, new MockAdapter([]))
  try {
    const agent = ctx.agentLoop.create(SessionId('local-spanish-recovery'), { provider: 'phoenix-local', model: 'phoenix-local' })
    send(agent, 'Renderiza el intro')
    await waitForIdle(ctx, agent)
    const result = agent.session.events.find(event => event.type === 'tool/result')
    expect(result?.data.error?.code).toBe('TOOL_NOT_OFFERED')
    expect(JSON.stringify(result?.data.message.content)).toContain('PHOENIX no ejecutó')
    expect(JSON.stringify(localAdapter.requests[1])).toContain('Idioma visible de este turno')
  } finally {
    await ctx.fiber.dispose()
  }
})
