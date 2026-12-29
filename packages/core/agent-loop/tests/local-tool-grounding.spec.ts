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
  it.each(['allow', 'deny', 'revoke'] as const)('honors the exact wire offer and current permissions (%s)', async (policy) => {
    const target = 'mcp__fixture__navigate'
    const first = ['mcp__fixture__read_1', 'mcp__fixture__read_2', 'mcp__fixture__read_3']
    const second = ['mcp__fixture__mail_1', 'mcp__fixture__mail_2', 'mcp__fixture__mail_3']
    const siblings = [
      toolCallResponse('find-first', 'tool_search', { names: first }),
      toolCallResponse('find-second', 'tool_search', { names: second }),
      toolCallResponse('offered-navigation', target, {}),
      toolCallResponse('guessed-mail', second[0]!, {}),
    ].flatMap((chunks, index) => chunks.slice(0, -2).map(chunk => 'index' in chunk ? { ...chunk, index } : chunk))
    const adapter = new MockAdapter([
      toolCallResponse('find-target', 'tool_search', { names: [target] }),
      [...siblings, { type: 'finish', reason: { kind: 'tool-calls' } }],
      textResponse('done'),
    ])
    const ctx = await harness(adapter, new MockAdapter([]))
    const dispatched: string[] = []
    const checked: string[] = []
    try {
      for (const name of [target, ...first, ...second, ...Array.from({ length: 17 }, (_, i) => `mcp__fixture__filler_${i}`)]) ctx.tools.register(defineContentToolFixture({
        name, description: name, parameters: {},
        async execute() { dispatched.push(name); return [{ type: 'text', text: name }] },
      }))
      ctx.on('tools/pre-execute', async (execution, next) => {
        checked.push(String(execution.callId))
        if (execution.callId === CallId('offered-navigation')) {
          if (policy === 'deny') return { kind: 'deny', reason: 'test-permission-denied' }
          if (policy === 'revoke') execution.agent?.ctx.tools.restrict({ deny: [target] })
        }
        return next()
      })
      const agent = ctx.agentLoop.create(SessionId('local-wire-offer'), { provider: 'phoenix-local', model: 'phoenix-local' })
      send(agent, 'Help me organize my tasks.')
      await waitForIdle(ctx, agent)
      expect(adapter.requests[1]?.tools?.map(tool => tool.name)).toContain(target)
      expect(adapter.requests[1]?.tools?.map(tool => tool.name)).not.toContain(second[0])
      expect(dispatched).toEqual(policy === 'allow' ? [target] : [])
      expect(checked).toEqual(expect.arrayContaining(['offered-navigation']))
      expect(checked).not.toContain('guessed-mail')
      const results = agent.session.events.filter(event => event.type === 'tool/result')
      const navigation = results.find(event => event.data.message.source.callId === 'offered-navigation')
      expect(navigation?.data.message.content[0]).toMatchObject({ isError: policy !== 'allow' })
      if (policy === 'deny') expect(JSON.stringify(navigation?.data.message.content)).toContain('test-permission-denied')
      if (policy === 'revoke') expect(navigation?.data.error?.code).toBe('UNKNOWN_TOOL')
      expect(results.find(event => event.data.message.source.callId === 'guessed-mail')?.data.error?.code).toBe('TOOL_NOT_OFFERED')
      expect(JSON.stringify(results.find(event => event.data.message.source.callId === 'guessed-mail')?.data.message.content))
        .toContain('next model request')
      expect(adapter.requests[2]?.tools?.map(tool => tool.name)).toEqual(expect.arrayContaining(second))
      expect(adapter.requests[2]?.tools?.map(tool => tool.name)).not.toContain(target)
    } finally { await ctx.fiber.dispose() }
  })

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

  it('recovers after two malformed tool replies, retains discovery and executes only the native call', async () => {
    const target = 'mcp__fixture__read_public'
    const malformed = textResponse('<tool_call><function=mcp__fixture__read_public><parameter=query>bad</parameter></function></tool_call>')
    const adapter = new MockAdapter([
      toolCallResponse('discover', 'tool_search', { names: [target] }), malformed, malformed,
      toolCallResponse('legitimate', target, {}), textResponse('Verified source.'),
    ])
    const ctx = await harness(adapter, new MockAdapter([]))
    const calls: string[] = []
    try {
      ctx.tools.register(defineContentToolFixture({ name: target, description: 'Public document', parameters: {},
        async execute(_args, execution) { calls.push(String(execution.callId)); return [{ type: 'text', text: 'Verified evidence.' }] },
      }))
      const agent = ctx.agentLoop.create(SessionId('local-markup-repeat'), { provider: 'phoenix-local', model: 'phoenix-local' })
      send(agent, 'Read a public document.')
      await waitForIdle(ctx, agent)
      expect(calls).toEqual(['legitimate'])
      expect(adapter.requests[3]?.tools?.map(tool => tool.name)).toContain(target)
      expect(JSON.stringify(adapter.requests[3]?.messages)).toContain('discover')
      const end = agent.session.events.findLast(event => event.type === 'turn/end')
      expect(end?.data.reason.kind).toBe('completed')
      expect(JSON.stringify(agent.session.events.filter(event => event.type === 'assistant/message'))).not.toContain('<tool_call>')
    } finally { await ctx.fiber.dispose() }
  })

  it('uses one bounded response-only recovery after repeated malformed replies without executing prose', async () => {
    const malformed = textResponse('<tool_call><function=calendar_event_write></function></tool_call>')
    const adapter = new MockAdapter([malformed, malformed, malformed,
      textResponse('I could not verify the source; work remains incomplete.')])
    const ctx = await harness(adapter, new MockAdapter([]))
    try {
      const agent = ctx.agentLoop.create(SessionId('local-markup-fallback'), { provider: 'phoenix-local', model: 'phoenix-local' })
      send(agent, 'Find information from this source.')
      await waitForIdle(ctx, agent)
      expect(adapter.requests).toHaveLength(4)
      expect(adapter.requests[3]?.tools ?? []).toHaveLength(0)
      expect(agent.session.events.filter(event => event.type === 'tool/result')).toHaveLength(0)
      expect(agent.session.events.findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('completed')
      expect(JSON.stringify(agent.session.events.filter(event => event.type === 'assistant/message'))).toContain('work remains incomplete')
    } finally { await ctx.fiber.dispose() }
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
    expect(localAdapter.requests[1]?.tools?.map(tool => tool.name)).toContain(OFF_MENU_TOOL)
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

it('checks permissions on a fresh model call after automatic schema recovery', async () => {
  const adapter = new MockAdapter([
    toolCallResponse('unoffered', OFF_MENU_TOOL, {}),
    toolCallResponse('fresh', OFF_MENU_TOOL, {}),
    textResponse('Permission required.'),
  ])
  const ctx = await harness(adapter, new MockAdapter([]))
  const checked: string[] = []
  let dispatched = false
  try {
    ctx.tools.register(defineContentToolFixture({
      name: OFF_MENU_TOOL, description: 'test permission', parameters: {},
      async execute() { dispatched = true; return [{ type: 'text', text: 'unexpected' }] },
    }))
    ctx.on('tools/pre-execute', async (execution): Promise<PreToolDecision> => {
      checked.push(String(execution.callId))
      return { kind: 'deny', reason: 'test denied' }
    })
    const agent = ctx.agentLoop.create(SessionId('fresh-policy'), { provider: 'phoenix-local', model: 'phoenix-local' })
    send(agent, 'Help me organize my day.')
    await waitForIdle(ctx, agent)
    expect(checked).toEqual(['fresh'])
    expect(dispatched).toBe(false)
  } finally { await ctx.fiber.dispose() }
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

it.each([
  ['The form has already been mapped (name, phone, email).', ['El formulario ya está identificado (nombre, teléfono y correo).']],
  ['Schema confirmed. Fill in the simulated order.', ['Esquema confirmado.', 'Completa el pedido simulado.']],
  ['The 8 fields were filled in and verified, but the submission failed.', ['Se completaron y verificaron los 8 campos, pero el envío falló.']],
] as const)('repairs streamed English after a tool without replaying it: %s', async (english, corrections) => {
  const adapter = new MockAdapter([
    toolCallResponse('inspect', 'tool_search', { query: 'inspect_page' }),
    toolCallResponse('inspect2', 'inspect_page', {}),
    textResponse(english),
    textResponse(JSON.stringify(corrections.map((text, id) => ({ id, text, disposition: 'corrected' })))),
  ])
  const ctx = await harness(adapter, new MockAdapter([]))
  let calls = 0
  ctx.tools.register(defineContentToolFixture({
    name: 'inspect_page', description: 'Inspect a form.', parameters: {},
    async execute() {
      calls++
      return [{ type: 'text', text: 'Form: name, phone, email. Submit button.' }]
    },
  }))
  const agent = ctx.agentLoop.create(SessionId('lang-tool'), { provider: 'phoenix-local', model: 'phoenix-local' })
  send(agent, 'Revisa el formulario de prueba.')
  await waitForIdle(ctx, agent)
  expect(calls).toBe(1)
  expect(adapter.requests).toHaveLength(4)
  for (const request of adapter.requests.slice(3)) expect(request.tools ?? []).toEqual([])
  expect(adapter.requests[2]?.system).toContain('Aplica esta preferencia en silencio')
  const visible = JSON.stringify(agent.session.events.filter(e => e.type === 'assistant/chunk' || e.type === 'assistant/message'))
  expect(visible).not.toContain(english)
  for (const correction of corrections) expect(visible).toContain(correction)
})

it.each([
  ['Revisa el formulario.', '«The form has already been mapped» es el texto original.'],
  ['Revisa el formulario.', 'El botón Submit indica TARGET_NOT_FOUND.'],
  ['Responde en inglés. Revisa el formulario.', 'The form has already been mapped.'],
])('keeps literal text and explicit language changes: %s / %s', async (human, output) => {
  const adapter = new MockAdapter([toolCallResponse('lookup', 'tool_search', { query: 'form' }), textResponse(output)])
  const ctx = await harness(adapter, new MockAdapter([]))
  const agent = ctx.agentLoop.create(SessionId('lang-literal'), { provider: 'phoenix-local', model: 'phoenix-local' })
  send(agent, human)
  await waitForIdle(ctx, agent)
  expect(adapter.requests).toHaveLength(2)
  expect(JSON.stringify(agent.session.events.filter(e => e.type === 'assistant/message'))).toContain(output)
})

it.each([
  '¡Me alegra muchísimo escuchar eso! ¿Algún plan, proyecto o简单 tarea?',
  'Voy a comprobarlo. The form has already been mapped.',
])('repairs mid-message drift in a first-turn stream: %s', async (mixed) => {
  const adapter = new MockAdapter([textResponse(mixed), textResponse(JSON.stringify([
    { id: 0, text: '¿Algún plan para hoy?', disposition: 'corrected' },
  ]))])
  const ctx = await harness(adapter, new MockAdapter([]))
  const agent = ctx.agentLoop.create(SessionId('lang-mid'), { provider: 'phoenix-local', model: 'phoenix-local' })
  send(agent, 'Dime una idea para hoy.')
  await waitForIdle(ctx, agent)
  expect(adapter.requests).toHaveLength(2)
  const messages = agent.session.events.filter(event => event.type === 'assistant/message')
  expect(messages).toHaveLength(1)
  expect(JSON.stringify(messages)).toContain('¿Algún plan para hoy?')
  expect(JSON.stringify(messages)).toContain(mixed.split(/[.!]/u)[0])
})

it('reuses a repeatedly selected schema instead of offering another identical discovery', async () => {
  const name = 'cinema_render_fixture'
  const adapter = new MockAdapter([
    toolCallResponse('discover-1', 'tool_search', { query: name }),
    toolCallResponse('discover-2', 'tool_search', { names: [name] }),
    toolCallResponse('discover-3', 'tool_search', { query: name }),
    toolCallResponse('render-1', name, {}),
    textResponse('Done.'),
  ])
  const ctx = await harness(adapter, new MockAdapter([]))
  let calls = 0
  ctx.tools.register(defineContentToolFixture({ name, description: 'Render cinema fixture.', parameters: {},
    async execute() { calls++; return [{ type: 'text', text: 'render receipt' }] } }))
  try {
    const agent = ctx.agentLoop.create(SessionId('discovery-churn'), { provider: 'phoenix-local', model: 'phoenix-local' })
    send(agent, 'Render the cinema fixture.')
    await waitForIdle(ctx, agent)
    expect(adapter.requests[3]?.tools?.map(tool => tool.name)).toContain(name)
    expect(adapter.requests[3]?.tools?.map(tool => tool.name)).not.toContain('tool_search')
    expect(calls).toBe(1)
    expect(adapter.requests[4]?.tools?.map(tool => tool.name)).toContain('tool_search')
  } finally { await ctx.fiber.dispose() }
})
