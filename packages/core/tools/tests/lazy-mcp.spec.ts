import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import { createScope, bindScopeParent } from '@phoenix-ai/dsh-scope'
import AgentRegistry, { emitAgentEvent, type Agent } from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import LlmRuntime, { CallId, createUserMessage, createToolResultMessage, LlmAdapter } from '@phoenix-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@phoenix-ai/dsh-llm'
import { CodeRuntime } from '@phoenix-ai/dsh-code-runtime'
import type { CodeRunRequest, CodeRunResult } from '@phoenix-ai/dsh-code-runtime'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime, { type ToolDefinition } from '@phoenix-ai/dsh-tools'
import { parsePublicNavigation, parsePublicReading } from '../src/public-navigation.ts'

const signal = new AbortController().signal

class TestCodeRuntime extends CodeRuntime {
  readonly language = 'typescript'
  readonly isolation = 'test'

  run(_request: CodeRunRequest): Promise<CodeRunResult> {
    return Promise.resolve({ logs: [] })
  }
}

function tool(name: string, description = name): ToolDefinition {
  return {
    name,
    description,
    parameters: { type: 'object', properties: {} },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value as string }],
    },
    execute: () => Promise.resolve(`ran:${name}`),
  }
}

async function mount(): Promise<{ ctx: Context; agent: Agent }> {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime, { mcpToolLazyThreshold: 1 })
  const agent = { id: 'lazy-mcp' as SessionId } as Agent
  await ctx.plugin(Object.assign((inner: Context) => { createScope(inner, agent) }, {
    inject: ['tools', 'systemPrompt'],
  }))
  return { ctx, agent }
}

async function addAgent(ctx: Context, id: string): Promise<Agent> {
  const agent = { id: id as SessionId } as Agent
  await ctx.plugin(Object.assign((inner: Context) => { createScope(inner, agent) }, {
    inject: ['tools', 'systemPrompt'],
  }))
  return agent
}

async function mountCodeMode(): Promise<{ ctx: Context; agent: Agent }> {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(SessionStore)
  await ctx.plugin(ToolRuntime, { mode: 'code', mcpToolLazyThreshold: 1 })
  await ctx.plugin(TestCodeRuntime)
  const session = ctx.sessions.create()
  const agent = { id: session.id, session } as Agent
  await ctx.plugin(Object.assign((inner: Context) => { createScope(inner, agent) }, {
    inject: ['tools', 'systemPrompt'],
  }))
  return { ctx, agent }
}

interface ScriptedResponse {
  readonly text?: string
  readonly tool?: { readonly name: string; readonly arguments?: Record<string, unknown> }
  readonly extraTool?: string
  readonly before?: () => Promise<void> | void
}

/** Drive real inbox claims and tool-result events through AgentLoop. */
class NavigationAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  constructor(private readonly responses: readonly ScriptedResponse[]) {
    super()
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const response = this.responses[this.requests.length - 1]
    if (response === undefined) throw new Error('unexpected model request')
    await response.before?.()
    if (response.tool !== undefined) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: {
        type: 'tool-call',
        id: CallId(`navigation-${this.requests.length}`),
        name: response.tool.name,
        arguments: JSON.stringify(response.tool.arguments ?? {}),
      } }
      if (response.extraTool !== undefined) {
        yield { type: 'block-start', index: 1, blockType: 'tool-call' }
        yield { type: 'block-end', index: 1, block: {
          type: 'tool-call',
          id: CallId('navigation-offered-violation'),
          name: response.extraTool,
          arguments: '{}',
        } }
      }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: response.text ?? 'Done.' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function mountAgentLoop(adapter?: LlmAdapter, maxStepsPerTurn?: number): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime, { mcpToolLazyThreshold: 1 })
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [], ...(maxStepsPerTurn===undefined?{}:{ maxStepsPerTurn }) })
  if (adapter !== undefined) ctx.llm.registerAdapter(['phoenix-local'], adapter)
  return ctx
}

function message(text: string, source: { kind: 'user' } | { kind: 'plugin'; plugin: string }) {
  return createUserMessage({ content: [{ type: 'text', text }], source })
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

describe('lazy MCP tool presentation', () => {
  it('projects native tools and a scoped discovery tool instead of a large MCP catalog', async () => {
    const { ctx, agent } = await mount()
    ctx.tools.register(tool('bash', 'native'))
    ctx.tools.register(tool('mcp__server__alpha', 'alpha MCP'))
    ctx.tools.register(tool('mcp__server__beta', 'beta MCP'))
    ctx.tools.register(tool('mcp__server__gamma', 'gamma MCP'))

    const fullChars = JSON.stringify(ctx.tools.schemas(agent)).length
    const assembly = await ctx.systemPrompt.assemble({ scope: agent })

    expect(assembly.tools.map(item => item.name)).toEqual(['bash', 'tool_search'])
    expect(JSON.stringify(assembly.tools).length).toBeLessThan(fullChars)
  })

  it('executes a discovered MCP tool after discovery', async () => {
    const { ctx, agent } = await mount()
    ctx.tools.register(tool('mcp__server__alpha', 'alpha MCP'))
    ctx.tools.register(tool('mcp__server__beta', 'beta MCP'))

    const hidden = await ctx.tools.execute({
      signal,
      callId: CallId('hidden'),
      name: 'mcp__server__alpha',
      agent,
      arguments: {},
    })
    expect(hidden).toMatchObject({ isError: true, error: { info: { code: 'UNKNOWN_TOOL' } } })

    const search = await ctx.tools.execute({
      signal,
      callId: CallId('search'),
      name: 'tool_search',
      agent,
      arguments: { query: 'alpha' },
    })
    expect(search.isError).toBe(false)
    expect(search.value).toMatchObject({ tools: [{ name: 'mcp__server__alpha' }] })

    const result = await ctx.tools.execute({
      signal,
      callId: CallId('call'),
      name: 'mcp__server__alpha',
      agent,
      arguments: {},
    })
    expect(result).toMatchObject({ isError: false, value: 'ran:mcp__server__alpha' })
  })

  it('returns compact discovery metadata without duplicating the complete MCP schema', async () => {
    const { ctx, agent } = await mount()
    const definition = tool('mcp__server__detailed', 'Detailed external capability')
    definition.parameters = {
      type: 'object',
      properties: { payload: { type: 'string', description: 'x'.repeat(12_000) } },
    }
    ctx.tools.register(definition)
    ctx.tools.register(tool('mcp__server__other', 'other MCP'))

    const complete = ctx.tools.schemas(agent).find(item => item.name === definition.name)
    expect(complete).toBeDefined()
    const discovery = await ctx.tools.execute({
      signal,
      callId: CallId('compact-search'),
      name: 'tool_search',
      agent,
      arguments: { names: [definition.name] },
    })
    expect(discovery).toMatchObject({
      isError: false,
      value: { selected: 1, tools: [{ name: definition.name, schemaDeferred: true }] },
    })
    const resultText = JSON.stringify(discovery.value)
    expect(resultText).not.toContain('x'.repeat(100))
    expect(resultText.length).toBeLessThan(JSON.stringify(complete).length / 20)

    // The schema is still complete in the immediately following model request
    // and its tool remains executable. This must not disable MCP functionality.
    const assembly = await ctx.systemPrompt.assemble({ scope: agent })
    const active = assembly.tools.find(item => item.name === definition.name)
    expect((active?.parameters.properties as Record<string, { description?: string }>).payload?.description)
      .toHaveLength(12_000)
    const executed = await ctx.tools.execute({
      signal,
      callId: CallId('compact-call'),
      name: definition.name,
      agent,
      arguments: { payload: 'test' },
    })
    expect(executed).toMatchObject({ isError: false, value: 'ran:mcp__server__detailed' })
  })

  it('keeps the unscoped registry and host execution complete for a large MCP catalog', async () => {
    const { ctx } = await mount()
    ctx.tools.register(tool('mcp__server__alpha', 'alpha MCP'))
    ctx.tools.register(tool('mcp__server__beta', 'beta MCP'))

    expect(ctx.tools.get('mcp__server__alpha')).toBeDefined()
    expect(ctx.tools.schemas().map(item => item.name)).toEqual([
      'mcp__server__alpha',
      'mcp__server__beta',
    ])
    const result = await ctx.tools.execute({
      signal,
      callId: CallId('unscoped'),
      name: 'mcp__server__alpha',
      arguments: {},
    })
    expect(result).toMatchObject({ isError: false, value: 'ran:mcp__server__alpha' })
  })

  it('matches multiword searches and keeps oversized result summaries bounded while activating the full schema', async () => {
    const { ctx, agent } = await mount()
    const definition = tool('mcp__github__create_issue', 'GitHub create issue')
    definition.parameters = {
      type: 'object',
      properties: { body: { type: 'string', description: 'x'.repeat(40_000) } },
    }
    ctx.tools.register(definition)
    ctx.tools.register(tool('mcp__server__ordinary', 'ordinary MCP'))

    const result = await ctx.tools.execute({
      signal,
      callId: CallId('large-search'),
      name: 'tool_search',
      agent,
      arguments: { query: 'github create issue' },
    })
    expect(result.isError).toBe(false)
    expect(JSON.stringify(result.value).length).toBeLessThanOrEqual(32_000)
    expect(result.value).toMatchObject({ selected: 1, tools: [{ name: 'mcp__github__create_issue', schemaDeferred: true }] })

    const assembly = await ctx.systemPrompt.assemble({ scope: agent })
    const discovered = assembly.tools.find(item => item.name === 'mcp__github__create_issue')
    expect((discovered?.parameters.properties as Record<string, { description?: string }>).body?.description)
      .toHaveLength(40_000)
  })

  it('bounds active discovered schema characters and permits one exact oversized schema', async () => {
    const { ctx, agent } = await mount()
    const largeNames = Array.from({ length: 3 }, (_, index) => `mcp__server__large-${index}`)
    for (const name of largeNames) {
      const definition = tool(name, 'large MCP')
      definition.parameters = {
        type: 'object',
        properties: { payload: { type: 'string', description: 'x'.repeat(30_000) } },
      }
      ctx.tools.register(definition)
    }

    const batch = await ctx.tools.execute({
      signal,
      callId: CallId('schema-budget-batch'),
      name: 'tool_search',
      agent,
      arguments: { query: 'large' },
    })
    expect(batch).toMatchObject({ isError: false, value: { matched: 3, selected: 2 } })
    expect(JSON.stringify(batch.value).length).toBeLessThanOrEqual(32_000)
    const bounded = await ctx.systemPrompt.assemble({ scope: agent })
    const activeBatch = bounded.tools.filter(item => item.name.startsWith('mcp__'))
    expect(activeBatch).toHaveLength(2)
    expect(JSON.stringify(activeBatch).length).toBeLessThanOrEqual(64_000)

    const hugeName = 'mcp__server__huge-exact'
    const huge = tool(hugeName, 'huge exact MCP')
    huge.parameters = {
      type: 'object',
      properties: { payload: { type: 'string', description: 'y'.repeat(70_000) } },
    }
    ctx.tools.register(huge)
    const described = await ctx.tools.execute({
      signal,
      callId: CallId('schema-budget-description'),
      name: 'tool_search',
      agent,
      arguments: { query: 'huge exact' },
    })
    expect(described).toMatchObject({
      isError: false,
      value: { matched: 1, selected: 1, tools: [{ name: hugeName, schemaDeferred: true }] },
    })
    expect(JSON.stringify(described.value).length).toBeLessThanOrEqual(32_000)
    const describedAssembly = await ctx.systemPrompt.assemble({ scope: agent })
    expect(describedAssembly.tools.filter(item => item.name.startsWith('mcp__'))).toHaveLength(1)
    const discovered = describedAssembly.tools.find(item => item.name === hugeName)
    expect((discovered?.parameters.properties as Record<string, { description?: string }>).payload?.description)
      .toHaveLength(70_000)

    const secondHugeName = 'mcp__server__huge-alternate'
    const secondHuge = tool(secondHugeName, 'huge exact alternate MCP')
    secondHuge.parameters = {
      type: 'object',
      properties: { payload: { type: 'string', description: 'z'.repeat(70_000) } },
    }
    ctx.tools.register(secondHuge)
    const broad = await ctx.tools.execute({
      signal,
      callId: CallId('schema-budget-broad'),
      name: 'tool_search',
      agent,
      arguments: { query: 'huge exact' },
    })
    expect(broad).toMatchObject({
      isError: false,
      value: {
        matched: 2,
        selected: 0,
        tools: [
          { name: hugeName, requiresExact: true },
          { name: secondHugeName, requiresExact: true },
        ],
      },
    })
    expect(JSON.stringify(broad.value).length).toBeLessThanOrEqual(32_000)

    const exact = await ctx.tools.execute({
      signal,
      callId: CallId('schema-budget-exact'),
      name: 'tool_search',
      agent,
      arguments: { names: [secondHugeName] },
    })
    expect(exact).toMatchObject({ isError: false, value: { matched: 1, selected: 1 } })
    const exactAssembly = await ctx.systemPrompt.assemble({ scope: agent })
    expect(exactAssembly.tools.filter(item => item.name.startsWith('mcp__'))).toHaveLength(1)
    expect(exactAssembly.tools.map(item => item.name)).toContain(secondHugeName)
  })

  it('bounds the per-agent discovered set so repeated searches do not rebuild a full catalog', async () => {
    const { ctx, agent } = await mount()
    const names = Array.from({ length: 65 }, (_, index) => `mcp__server__tool-${index}`)
    for (const name of names) ctx.tools.register(tool(name, `tool ${name}`))

    for (let offset = 0; offset < names.length; offset += 16) {
      await ctx.tools.execute({
        signal,
        callId: CallId(`batch-${offset}`),
        name: 'tool_search',
        agent,
        arguments: { names: names.slice(offset, offset + 16) },
      })
    }

    const assembly = await ctx.systemPrompt.assemble({ scope: agent })
    expect(assembly.tools.filter(item => item.name.startsWith('mcp__')).length).toBe(64)
    expect(assembly.tools.map(item => item.name)).toContain('mcp__server__tool-64')
    expect(assembly.tools.map(item => item.name)).not.toContain('mcp__server__tool-0')
  })

  it('keeps discovery isolated and applies the scope restriction to search results', async () => {
    const { ctx, agent } = await mount()
    const other = await addAgent(ctx, 'other')
    ctx.tools.register(tool('mcp__server__alpha', 'alpha MCP'))
    ctx.tools.register(tool('mcp__server__beta', 'beta MCP'))
    ctx.tools.register(tool('mcp__server__gamma', 'gamma MCP'))

    // The mask is enforced before discovery, so denied names are not leaked.
    const scope = { id: 'restricted' as SessionId } as Agent
    let restrictedCtx!: Context
    await ctx.plugin(Object.assign((inner: Context) => {
      restrictedCtx = createScope(inner, scope).ctx
      restrictedCtx.tools.restrict({ deny: ['mcp__server__beta'] })
    }, { inject: ['tools', 'systemPrompt'] }))

    await ctx.tools.execute({ signal, callId: CallId('a'), name: 'tool_search', agent, arguments: { query: 'alpha' } })
    const otherAssembly = await ctx.systemPrompt.assemble({ scope: other })
    expect(otherAssembly.tools.map(item => item.name)).toEqual(['tool_search'])

    // The restriction fixture is scoped independently; its search can only
    // select the allowed MCP definition when exercised by its own agent.
    const restrictedSearch = await ctx.tools.execute({
      signal,
      callId: CallId('restricted-search'),
      name: 'tool_search',
      agent: scope,
      arguments: { query: 'beta' },
    })
    expect(restrictedSearch).toMatchObject({ isError: false, value: { matched: 0, selected: 0, tools: [] } })
  })

  it('falls back to eager MCP presentation when a scope denies discovery', async () => {
    const { ctx } = await mount()
    ctx.tools.register(tool('mcp__server__alpha', 'alpha MCP'))
    ctx.tools.register(tool('mcp__server__beta', 'beta MCP'))
    const agent = { id: 'no-discovery' as SessionId } as Agent
    await ctx.plugin(Object.assign((inner: Context) => {
      const restrictedCtx = createScope(inner, agent).ctx
      restrictedCtx.tools.restrict({ deny: ['tool_search'] })
    }, { inject: ['tools', 'systemPrompt'] }))

    const assembly = await ctx.systemPrompt.assemble({ scope: agent })
    expect(assembly.tools.map(item => item.name)).toEqual([
      'mcp__server__alpha',
      'mcp__server__beta',
    ])
    const result = await ctx.tools.execute({
      signal,
      callId: CallId('eager-deny-search'),
      name: 'mcp__server__alpha',
      agent,
      arguments: {},
    })
    expect(result).toMatchObject({ isError: false, value: 'ran:mcp__server__alpha' })
  })

  it('defers Code Mode signatures without removing runtime bindings', async () => {
    const { ctx, agent } = await mountCodeMode()
    const alpha = 'mcp__server__alpha'
    const beta = 'mcp__server__beta'
    ctx.tools.register(tool(alpha, 'alpha MCP'))
    ctx.tools.register(tool(beta, 'beta MCP'))

    const assemble = () => ctx.systemPrompt.assemble({ scope: agent })
    const initial = await assemble()
    expect(initial.tools.map(item => item.name)).toEqual(['run_code'])
    const before = initial.sections.find(section => section.name === 'tools:sdk')?.text
    expect(before).toContain('tool_search:')
    expect(before).not.toContain(alpha + ':')
    expect(before).not.toContain(beta + ':')

    const run = vi.spyOn(ctx.codeRuntime, 'run').mockImplementationOnce(async ({ bindings }) => {
      const functions = bindings.find(binding => binding.global === 'tools')?.functions
      expect(Object.keys(functions ?? {})).toEqual(expect.arrayContaining([alpha, beta, 'tool_search']))
      const discover = functions?.['tool_search']
      if (discover === undefined) throw new Error('missing runtime discovery binding')
      return { logs: [], value: await discover({ names: [alpha] }) }
    })
    agent.session.append('turn/start', { turn: 1 })
    const result = await ctx.tools.execute({
      signal, callId: CallId('code-discovery'), name: 'run_code', agent,
      arguments: { code: 'return tools.tool_search({ names: ["mcp__server__alpha"] })', description: 'Find one tool' },
    })
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(run).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ isError: false, value: { result: { selected: 1, tools: [{ name: alpha }] } } })
    expect(agent.session.events.filter(event => event.type === 'tool/code-dispatch'))
      .toEqual([expect.objectContaining({ data: expect.objectContaining({ name: 'tool_search', isError: false }) as unknown })])

    const next = await assemble()
    expect(next.tools.map(item => item.name)).toEqual(['run_code'])
    const after = next.sections.find(section => section.name === 'tools:sdk')?.text
    expect(after).toContain(alpha + ':')
    expect(after).not.toContain(beta + ':')
    expect(after).toContain('tool_search:')
  })
})


describe('Phoenix Local universal discovery', () => {
  it('offers the same measured native schema sequence regardless of registration order', async () => {
    const first = await mount()
    const second = await mount()
    const names = ['zeta_read', 'alpha_read', 'middle_read']
    for (const fixture of [first, second]) {
      Object.assign(fixture.agent, { options: { provider: 'phoenix-local' } })
      for (const name of fixture === first ? names : [...names].reverse()) {
        fixture.ctx.tools.register(tool(name, 'Read ' + name))
      }
    }
    const budget = { maxTools: 16, maxSchemaChars: 20_000 }
    const a = await first.ctx.systemPrompt.assemble({
      scope: first.agent, requestProvider: 'phoenix-local', localToolBudget: budget,
    })
    const b = await second.ctx.systemPrompt.assemble({
      scope: second.agent, requestProvider: 'phoenix-local', localToolBudget: budget,
    })
    expect(a.tools.map(item => item.name)).toEqual(['alpha_read', 'middle_read', 'tool_search', 'zeta_read'])
    expect(b.tools).toEqual(a.tools)
    expect((await first.ctx.systemPrompt.assemble({
      scope: first.agent, requestProvider: 'phoenix-local',
    })).tools.map(item => item.name)).toEqual(['tool_search'])
  })

  it('eagerly offers only scope-admitted tools inside a measured local budget and restores deferred discovery', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    ctx.tools.register(tool('file_read', 'Read a file'))
    ctx.tools.register(tool('mcp__server__alpha', 'Alpha records'))
    ctx.tools.register(tool('mcp__server__beta', 'Beta records'))
    const restricted = { id: 'measured-restricted' as SessionId, options: { provider: 'phoenix-local' } } as Agent
    await ctx.plugin(Object.assign((inner: Context) => {
      createScope(inner, restricted).ctx.tools.restrict({ deny: ['mcp__server__beta'] })
    }, { inject: ['tools', 'systemPrompt'] }))
    const budget = { maxTools: 16, maxSchemaChars: 20_000 }
    const complete = await ctx.systemPrompt.assemble({ scope: agent, requestProvider: 'phoenix-local', localToolBudget: budget })
    expect(complete.tools.map(item => item.name)).toEqual(expect.arrayContaining(['file_read', 'mcp__server__alpha', 'mcp__server__beta', 'tool_search']))
    const allowed = await ctx.tools.execute({ signal, callId: CallId('measured-alpha'), name: 'mcp__server__alpha', agent, arguments: {} })
    expect(allowed.isError).toBe(false)
    const restrictedAssembly = await ctx.systemPrompt.assemble({ scope: restricted, requestProvider: 'phoenix-local', localToolBudget: budget })
    expect(restrictedAssembly.tools.map(item => item.name)).not.toContain('mcp__server__beta')
    const denied = await ctx.tools.execute({ signal, callId: CallId('measured-denied'), name: 'mcp__server__beta', agent: restricted, arguments: {} })
    expect(denied.isError).toBe(true)
    const deferred = await ctx.systemPrompt.assemble({ scope: agent, requestProvider: 'phoenix-local' })
    expect(deferred.tools.map(item => item.name)).toEqual(['tool_search'])
    const hidden = await ctx.tools.execute({ signal, callId: CallId('measured-hidden'), name: 'mcp__server__alpha', agent, arguments: {} })
    expect(hidden.isError).toBe(true)
  })

  it('keeps discovery usable when measured eager admission cannot fit the full catalog', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    ctx.tools.register(tool('file_read', 'Read a file'))
    ctx.tools.register(tool('spreadsheet_edit', 'Edit cells'))
    ctx.tools.register(tool('browser_inspect', 'Inspect browser'))
    const assemble = (maxTools: number, maxSchemaChars: number) => ctx.systemPrompt.assemble({
      scope: agent, requestProvider: 'phoenix-local', localToolBudget: { maxTools, maxSchemaChars },
    })
    expect((await assemble(1, 20_000)).tools.map(item => item.name)).toEqual(['tool_search'])
    expect((await assemble(16, 1)).tools.map(item => item.name)).toEqual(['tool_search'])
    const full = await assemble(16, 20_000)
    expect(full.tools.map(item => item.name)).toEqual(expect.arrayContaining([
      'file_read', 'spreadsheet_edit', 'browser_inspect', 'tool_search',
    ]))
    const deferred = await assemble(1, 20_000)
    expect(deferred.tools.map(item => item.name)).toEqual(['tool_search'])
    const found = await ctx.tools.execute({ signal, callId: CallId('lightning-budget-search'),
      name: 'tool_search', agent, arguments: { names: ['file_read'] } })
    expect(found.isError).toBe(false)
    expect((await ctx.systemPrompt.assemble({ scope: agent })).tools.map(item => item.name)).toContain('file_read')
  })

  it('retains cloud code transport and SDK on full measured local admission in both mode', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(SessionStore)
    await ctx.plugin(ToolRuntime, { mode: 'both', mcpToolLazyThreshold: 1 })
    await ctx.plugin(TestCodeRuntime)
    const local = await addAgent(ctx, 'local-full-both')
    Object.assign(local, { options: { provider: 'phoenix-local' } })
    const cloud = await addAgent(ctx, 'cloud-full-both')
    ctx.tools.register(tool('file_read', 'Read a file'))
    ctx.tools.register(tool('spreadsheet_edit', 'Edit cells'))
    const cloudAssembly = await ctx.systemPrompt.assemble({ scope: cloud })
    const full = await ctx.systemPrompt.assemble({ scope: local, requestProvider: 'phoenix-local',
      localToolBudget: { maxTools: 16, maxSchemaChars: 20000 } })
    expect(full.tools.map(item => item.name)).toEqual(expect.arrayContaining(cloudAssembly.tools.map(item => item.name)))
    const sdk = full.sections.find(section => section.name === 'tools:sdk')?.text
    expect(sdk).toContain('file_read:')
    expect(sdk).toContain('spreadsheet_edit:')
    const constrained = await ctx.systemPrompt.assemble({ scope: local, requestProvider: 'phoenix-local' })
    expect(constrained.tools.map(item => item.name)).not.toContain('run_code')
    expect(constrained.sections.find(section => section.name === 'tools:sdk')?.text).toBe('')
  })

  it('keeps the admitted human decision tool visible through constrained local discovery without executing it', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    const ask = vi.fn(async () => 'answer')
    ctx.tools.register({ ...tool('ask_user_question', 'Ask only for a human-owned decision'), execute: ask })
    for (const name of ['file_read', 'report_compare', 'spreadsheet_edit', 'mcp__demo__lookup']) ctx.tools.register(tool(name))
    const first = await ctx.systemPrompt.assemble({ scope: agent, requestProvider: 'phoenix-local',
      incomingUserText: 'Prepara las dos opciones; necesito decidir antes de continuar.' })
    expect(first.tools.map(item => item.name)).toContain('ask_user_question')
    const lookup = await ctx.tools.execute({ signal, callId: CallId('ask-separate-lookup'), name: 'tool_search', agent,
      arguments: { names: ['file_read', 'report_compare', 'spreadsheet_edit'], limit: 3 } })
    expect(lookup.isError).toBe(false)
    const later = await ctx.systemPrompt.assemble({ scope: agent, requestProvider: 'phoenix-local' })
    expect(later.tools.map(item => item.name)).toContain('ask_user_question')
    expect(ask).not.toHaveBeenCalled()
    const denied = { id: 'ask-restricted' as SessionId, options: { provider: 'phoenix-local' } } as Agent
    await ctx.plugin(Object.assign((inner: Context) => {
      createScope(inner, denied).ctx.tools.restrict({ deny: ['ask_user_question'] })
    }, { inject: ['tools', 'systemPrompt'] }))
    const restricted = await ctx.systemPrompt.assemble({ scope: denied, requestProvider: 'phoenix-local' })
    expect(restricted.tools.map(item => item.name)).not.toContain('ask_user_question')
    expect(ask).not.toHaveBeenCalled()
  })
  it('offers explicitly requested native and MCP names without discovery', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    for (const name of ['report_compare', 'mcp__demo__lookup', 'report_compare_old']) ctx.tools.register(tool(name))
    const assembly = await ctx.systemPrompt.assemble({ scope: agent,
      incomingUserText: 'Usa mcp__demo__lookup y report_compare para comprobar los resultados.' })
    const names = assembly.tools.map(item => item.name)
    expect(names).toEqual(expect.arrayContaining(['report_compare', 'mcp__demo__lookup']))
    expect(names).not.toContain('report_compare_old')
  })

  it('routes PowerShell by its public name and prepares a subsequent file read', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    for (const name of ['local_image_status', 'local_video_status', 'pwsh', 'read']) ctx.tools.register(tool(name))
    const assembly = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText:
      'Calcula SHA256 con PowerShell. Luego lee revision.json.' })
    expect(assembly.tools.map(item => item.name)).toEqual(expect.arrayContaining(['pwsh', 'read']))
    const search = await ctx.tools.execute({ signal, callId: CallId('shell'), name: 'tool_search', agent,
      arguments: { query: 'run_code ejecutar PowerShell comando local', limit: 1 } })
    expect(search.value).toMatchObject({ tools: [{ name: 'pwsh' }] })
  })

  it('offers scoped Python calculation via the local shell without confusing mathematical toma with video', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    for (const name of ['pwsh', 'local_video_generation', 'local_video_status', 'local_h3_reference_read', 'local_image_status']) {
      ctx.tools.register(tool(name))
    }
    const request = 'Resuelve el problema de optimización funcional. El supremo se toma sobre funciones integrables. '
      + 'Antes de asumir que es única, intenta romper tu hipótesis buscando en Python funciones asimétricas. '
      + 'Comprueba la cota superior. Puedes usar cálculo local en Python, pero no busques el problema en internet.'
    emitAgentEvent(ctx, agent, 'agent/inbox/claimed', { message: message(request, { kind: 'user' }), turn: 1 })
    const assembly = await ctx.systemPrompt.assemble({ scope: agent, requestProvider: 'phoenix-local', incomingUserText: request })
    const names = assembly.tools.map(t => t.name)
    expect(names).toContain('pwsh')
    expect(names).not.toContain('local_video_generation')
    expect(names).not.toContain('local_h3_reference_read')
    const search = await ctx.tools.execute({ signal, callId: CallId('python-local'), name: 'tool_search', agent,
      arguments: { query: 'ejecutar Python cálculo local', limit: 1 } })
    expect(search.value).toMatchObject({ tools: [{ name: 'pwsh' }] })
  })

  it.each([
    'Resuelve este problema matemático sin usar Python, solo análisis.',
    'Explica qué es Python, no lo ejecutes.',
    'Calcula a mano, nunca uses Python.',
  ])('does not eagerly offer native shell for a forbidden or explanatory Python request: %s', async (request) => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    ctx.tools.register(tool('pwsh'))
    const assembly = await ctx.systemPrompt.assemble({ scope: agent, requestProvider: 'phoenix-local', incomingUserText: request })
    expect(assembly.tools.map(t => t.name)).not.toContain('pwsh')
  })

  it('keeps a working tool available across exact lookups and honors caller order', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    const names = ['sheet_edit', 'file_check', 'mcp__demo__lookup', 'audit_log', 'audit_logs', 'audit_log_details']
    for (const name of names) ctx.tools.register(tool(name, 'audit_log details'))
    const invoke = (id: string, name: string, args: Record<string, string | string[]>) =>
      ctx.tools.execute({ signal, callId: CallId(id), name, agent, arguments: args })
    await invoke('start', 'tool_search', { names: names.slice(0, 3) })
    expect((await invoke('edit', 'sheet_edit', {})).isError).toBe(false)
    for (const id of ['lookup', 'again']) {
      const search = await invoke(id, 'tool_search', { query: 'audit_log' })
      expect(search.value).toMatchObject({ selected: 1, tools: [{ name: 'audit_log' }] })
    }
    const offered = (await ctx.systemPrompt.assemble({ scope: agent })).tools.map(item => item.name)
    expect(offered).toContain('sheet_edit')
    expect(offered).toContain('mcp__demo__lookup')
    expect(offered).not.toContain('file_check')
    expect((await invoke('resume', 'sheet_edit', {})).isError).toBe(false)
    const wrapped = await invoke('wrapped', 'tool_search', { query: 'names: ["audit_log", "sheet_edit"]' })
    expect(wrapped.value).toMatchObject({ matched: 2, selected: 2, tools: [{ name: 'audit_log' }, { name: 'sheet_edit' }] })
    const ordered = await invoke('priority', 'tool_search', { names: names.slice().reverse() })
    expect(ordered.value).toMatchObject({ tools: names.slice().reverse().slice(0, 3).map(name => ({ name })) })
  })

  it('reports the current bounded next-request selection and names displaced by a later search', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    const initial = ['mcp__fixture__read_1', 'mcp__fixture__read_2', 'mcp__fixture__read_3']
    const replacement = ['mcp__fixture__mail_1', 'mcp__fixture__mail_2', 'mcp__fixture__mail_3']
    for (const name of [...initial, ...replacement]) ctx.tools.register(tool(name))
    const select = (id: string, names: string[]) =>
      ctx.tools.execute({ signal, callId: CallId(id), name: 'tool_search', agent, arguments: { names } })
    expect((await select('first', initial)).value).toMatchObject({ activeSelection: initial, evictedSelection: [] })
    expect((await select('second', replacement)).value).toMatchObject({
      selected: 3, activeSelection: replacement, evictedSelection: initial,
    })
    const next = (await ctx.systemPrompt.assemble({ scope: agent })).tools.map(item => item.name)
    expect(next).toEqual(expect.arrayContaining(replacement))
    expect(next).not.toEqual(expect.arrayContaining(initial))
    const hostDirect = await ctx.tools.execute({ signal, callId: CallId('host-direct-evicted'),
      name: initial[0]!, agent, arguments: {} })
    expect(hostDirect).toMatchObject({ isError: true, error: { info: { code: 'UNKNOWN_TOOL' } } })
  })
  it('restores the prior authorized workflow after a temporary oversized schema has executed', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    const previous=['phoenix_canvas','phoenix_website_preview','write']
    const removers=previous.map(name=>ctx.tools.register(tool(name)))
    ctx.tools.register({ ...tool('oversized_renderer'), parameters:{ type:'object',properties:{ note:{ type:'string',description:'x'.repeat(25000) } } } })
    const select=(id:string,names:string[])=>ctx.tools.execute({ signal,callId:CallId(id),name:'tool_search',agent,arguments:{ names } })
    expect((await select('seed',previous)).value).toMatchObject({ activeSelection:previous })
    expect((await select('render',['oversized_renderer'])).value).toMatchObject({ activeSelection:['oversized_renderer'] })
    const before=await ctx.systemPrompt.assemble({ scope:agent })
    expect(before.tools.map(t=>t.name)).toContain('oversized_renderer')
    expect((await ctx.tools.execute({ signal,callId:CallId('render-call'),name:'oversized_renderer',agent,arguments:{} })).isError).toBe(false)
    expect((await ctx.tools.execute({ signal,callId:CallId('render-call-2'),name:'oversized_renderer',agent,arguments:{} })).isError).toBe(false)
    removers[1]!()
    const after=(await ctx.systemPrompt.assemble({ scope:agent })).tools.map(t=>t.name)
    expect(after).toEqual(expect.arrayContaining([previous[0],previous[2]]))
    expect(after).not.toContain(previous[1])
    expect(after).not.toContain('oversized_renderer')
  })
  it('retains six discovered tools on a verified large context, without retaining a revoked schema', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' },
      session: { events: [], requestContext: () => ({ contextWindow: 262144 }) } })
    const first = ['research_federated', 'research_investigate', 'web_search']
    const second = ['web_fetch', 'file_read', 'spreadsheet_edit']
    for (const name of [...first, ...second]) ctx.tools.register(tool(name))
    const select = (id: string, names: string[]) =>
      ctx.tools.execute({ signal, callId: CallId(id), name: 'tool_search', agent, arguments: { names } })
    await select('first', first)
    expect((await select('second', second)).value).toMatchObject({ activeSelection: [...first, ...second], evictedSelection: [] })
    const offered = (await ctx.systemPrompt.assemble({ scope: agent })).tools.map(item => item.name)
    expect(offered).toEqual(expect.arrayContaining([...first, ...second]))
    await ctx.plugin(Object.assign((inner: Context) => {
      createScope(inner, agent).ctx.tools.restrict({ deny: ['research_federated'] })
    }, { inject: ['tools'] }))
    expect((await ctx.systemPrompt.assemble({ scope: agent })).tools.map(item => item.name)).not.toContain('research_federated')
  })

  it('retains selected scopes for an explicit continuation but resets them for a new mission', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    ctx.tools.register(tool('research_investigate'))
    const claim = (text: string, turn: number) => emitAgentEvent(ctx, agent, 'agent/inbox/claimed',
      { message: message(text, { kind: 'user' }), turn })
    claim('Investiga un tema.', 1)
    await ctx.tools.execute({ signal, callId: CallId('discovery-continuation'), name: 'tool_search', agent,
      arguments: { names: ['research_investigate'] } })
    claim('Continúa.', 2)
    expect((await ctx.systemPrompt.assemble({ scope: agent })).tools.map(item => item.name)).toContain('research_investigate')
    claim('Ahora escribe un poema.', 3)
    expect((await ctx.systemPrompt.assemble({ scope: agent })).tools.map(item => item.name)).not.toContain('research_investigate')
  })
  it('does not evict a working connector for a batch entry that cannot fit', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    ctx.tools.register(tool('mcp__demo__lookup'))
    for (const name of ['report_read', 'report_edit']) {
      ctx.tools.register({ ...tool(name), parameters: {
        type: 'object', properties: { note: { type: 'string', description: 'x'.repeat(3400) } },
      } })
    }
    const search = (id: string, names: string[]) =>
      ctx.tools.execute({ signal, callId: CallId(id), name: 'tool_search', agent, arguments: { names } })
    await search('first', ['mcp__demo__lookup'])
    expect((await search('next', ['report_read', 'report_edit'])).value).toMatchObject({ selected: 1 })
    const offered = (await ctx.systemPrompt.assemble({ scope: agent })).tools.map(item => item.name)
    expect(offered).toContain('mcp__demo__lookup')
    expect(offered).toContain('report_read')
    expect(offered).not.toContain('report_edit')
  })

  it('discovers native tools and executes them without exposing the full catalog to local models', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    ctx.tools.register(tool('spreadsheet_edit', 'Edit spreadsheet cells'))
    ctx.tools.register(tool('browser_inspect', 'Inspect browser'))
    ctx.tools.register(tool('file_read', 'Read a file'))
    const cloud = await addAgent(ctx, 'cloud')
    const initial = await ctx.systemPrompt.assemble({ scope: agent })
    expect(initial.tools.map(item => item.name)).toEqual(['tool_search'])
    const cloudAssembly = await ctx.systemPrompt.assemble({ scope: cloud })
    expect(cloudAssembly.tools.map(item => item.name)).toContain('spreadsheet_edit')
    expect(cloudAssembly.tools.map(item => item.name)).not.toContain('tool_search')
    const found = await ctx.tools.execute({ signal, callId: CallId('local-search'), name: 'tool_search', agent, arguments: { names: ['spreadsheet_edit'] } })
    expect(found.isError).toBe(false)
    const selected = await ctx.systemPrompt.assemble({ scope: agent })
    expect(selected.tools.map(item => item.name)).toEqual(['spreadsheet_edit', 'tool_search'])
    const result = await ctx.tools.execute({ signal, callId: CallId('local-edit'), name: 'spreadsheet_edit', agent, arguments: {} })
    expect(result.isError).toBe(false)
  })
})

it('projects tools for a resolved local route without changing the configured cloud agent or its permissions', async () => {
  const { ctx, agent } = await mount()
  ctx.tools.register(tool('spreadsheet_edit', 'Edit spreadsheet cells'))
  ctx.tools.register(tool('file_read', 'Read a file'))
  const cloud = await ctx.systemPrompt.assemble({ scope: agent })
  expect(cloud.tools.map(item => item.name)).toContain('spreadsheet_edit')
  const local = await ctx.systemPrompt.assemble({ scope: agent, requestProvider: 'phoenix-local' })
  expect(local.tools.map(item => item.name)).toEqual(['tool_search'])
  const restored = await ctx.systemPrompt.assemble({ scope: agent })
  expect(restored.tools.map(item => item.name)).toContain('spreadsheet_edit')
})


describe('PHOENIX Local capability-aware discovery', () => {
  it('offers the close operation immediately after a real publication in this turn, even with charts', async () => {
    const { ctx, agent } = await mount()
    await ctx.plugin(SessionStore)
    Object.assign(agent, { options: { provider: 'phoenix-local' }, session: ctx.sessions.create() })
    const append = agent.session.append.bind(agent.session) as unknown as (type: string, data: unknown) => void
    append('hardness/delivery', { id: 'd1', plan: 'Report with charts', version: 1, deadline: Date.now() + 60000, closed: false })
    append('turn/start', { turn: 1 })
    for (const name of ['ld_status', 'ld_publish', 'ld_done', 'phoenix_visualize']) ctx.tools.register(tool(name))
    const human = 'Corrige el gráfico y cierra la entrega.'
    try {
      const initial = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: human })
      expect(initial.tools.map(item => item.name)).toEqual(expect.arrayContaining(['ld_status', 'ld_publish', 'phoenix_visualize']))
      append('hardness/delivery', { id: 'd1', plan: 'Report with charts', version: 2, deadline: Date.now() + 60000,
        closed: false, snapshot: { title: 'Report', content: 'Updated', sha256: 'digest' } })
      const later = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: human })
      expect(later.tools.map(item => item.name)).toEqual(expect.arrayContaining(['ld_publish', 'phoenix_visualize', 'ld_done']))
    } finally { await ctx.fiber.dispose() }
  })
  it('keeps native chart publishing within the three-schema limit of an active report', async () => {
    const { ctx, agent } = await mount()
    await ctx.plugin(SessionStore)
    Object.assign(agent, { options: { provider: 'phoenix-local' }, session: ctx.sessions.create() })
    const append = agent.session.append.bind(agent.session) as unknown as (type: string, data: unknown) => void
    append('hardness/delivery', { id: 'd1', plan: 'Report with charts', version: 1, deadline: Date.now() + 60000, closed: false })
    for (const name of ['ld_status', 'ld_publish', 'ld_done', 'phoenix_visualize', 'unrelated_tool']) ctx.tools.register(tool(name))
    try {
      const assembly = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: 'Corrige el gráfico.' })
      const offered = assembly.tools.map(item => item.name)
      expect(offered).toEqual(expect.arrayContaining(['ld_status', 'ld_publish', 'phoenix_visualize']))
      expect(offered).not.toContain('unrelated_tool')
    } finally { await ctx.fiber.dispose() }
  })
  it.each([
    [false, 60000, true],
    [true, 60000, false],
    [false, -1, false],
  ] as const)('reoffers scoped tools for an active live delivery, never for closed or expired work', async (closed, delta, expected) => {
    const { ctx, agent } = await mount()
    await ctx.plugin(SessionStore)
    Object.assign(agent, { options: { provider: 'phoenix-local' }, session: ctx.sessions.create() })
    const append = agent.session.append.bind(agent.session) as unknown as (type: string, data: unknown) => void
    append('hardness/delivery', { id: 'd1', plan: 'Report', version: 1, deadline: Date.now() + delta, closed })
    for (const name of ['ld_status', 'ld_publish', 'ld_done', 'phoenix_visualize', 'unrelated_tool']) ctx.tools.register(tool(name))
    try {
      const assembly = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: 'Agrega compostaje y corrige el calendario.' })
      const offered = assembly.tools.map(item => item.name)
      expect(offered.includes('ld_publish')).toBe(expected)
      expect(offered.includes('ld_status')).toBe(expected)
      expect(offered.includes('ld_done')).toBe(expected)
      expect(offered).not.toContain('phoenix_visualize')
      expect(offered).not.toContain('unrelated_tool')
    } finally { await ctx.fiber.dispose() }
  })

  it.each([
    ['Activa entrega en vivo para hacer un informe', true],
    ['Start live delivery for my report', true],
    ['Que es la entrega en vivo?', false],
    ['No actives entrega en vivo', false],
  ] as const)('offers the native delivery tools only for an explicit activation: %s', async (request, expected) => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    for (const name of ['create_goal', 'ld_begin', 'ld_status', 'unrelated_tool']) ctx.tools.register(tool(name))
    try {
      const assembly = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: request })
      const offered = assembly.tools.map(item => item.name)
      expect(offered.includes('ld_begin')).toBe(expected)
      expect(offered.includes('create_goal')).toBe(expected)
      expect(offered).not.toContain('unrelated_tool')
    } finally { await ctx.fiber.dispose() }
  })

  it.each([
    ['Crea una demo jugable original de plataformas tipo SNES en Godot nativo, no uses HTML.', true],
    ['Haz un videojuego de plataformas y usa Godot real.', true],
    ['Arregla el juego que no inicia en Godot.', true],
    ['Create a playable game with Godot.', true],
    ['Crea una demo rapida de aventura tipo NES en Godot.', true],
    ['Crea una imagen de un videojuego de plataformas.', false],
    ['Explica cómo crear un juego en Godot.', false],
    ['No crees un juego; dime qué es Godot.', false],
    ['Crea una página web sobre Godot y videojuegos.', false],
  ] as const)('offers a minimal authorized game workspace starting set only for real game work: %s', async (request, expected) => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    let executions = 0
    for (const name of ['skill', 'phoenix_game', 'pwsh', 'write', 'unrelated_tool']) {
      ctx.tools.register({ ...tool(name), execute: async () => { executions++; return 'ran' } })
    }
    try {
      const assembly = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: request })
      const offered = assembly.tools.map(item => item.name)
      expect(offered.includes('skill')).toBe(expected)
      expect(offered.includes('phoenix_game')).toBe(expected)
      expect(offered.includes('pwsh')).toBe(expected)
      expect(offered).not.toContain('unrelated_tool')
      expect(executions).toBe(0)
    } finally { await ctx.fiber.dispose() }
  })

  it('never seeds a game capability which the scope excludes', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    ctx.tools.register(tool('skill'))
    ctx.tools.register(tool('pwsh'))
    try {
      const assembly = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: 'Crea un juego original en Godot.' })
      expect(assembly.tools.map(item => item.name)).not.toContain('phoenix_game')
    } finally { await ctx.fiber.dispose() }
  })

  it('ranks Spanish capability queries against native English tool names', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    ctx.tools.register(tool('unrelated_tool', 'Unrelated'))
    ctx.tools.register(tool('spreadsheet_edit', 'Edit spreadsheet cells'))
    ctx.tools.register(tool('browser_inspect', 'Inspect browser'))
    const result = await ctx.tools.execute({ signal, callId: CallId('es-sheet'), name: 'tool_search', agent,
      arguments: { query: 'hoja de cálculo', limit: 1 } })
    expect(result).toMatchObject({ isError: false, value: { selected: 1, tools: [{ name: 'spreadsheet_edit' }] } })
    const selected = await ctx.systemPrompt.assemble({ scope: agent })
    expect(selected.tools.map(item => item.name)).toContain('spreadsheet_edit')
    expect(selected.tools.map(item => item.name)).not.toContain('browser_inspect')
    const executed = await ctx.tools.execute({ signal, callId: CallId('es-sheet-call'), name: 'spreadsheet_edit', agent, arguments: {} })
    expect(executed).toMatchObject({ isError: false, value: 'ran:spreadsheet_edit' })
  })

  it.each([
    ['Lee revision-audio-master.json y cuenta cuántas veces aparece una frase', true, true],
    ['Please read the file notes.md', true, false],
    ['Explica cómo leer el archivo notes.md', false, false],
    ['Lee https://example.com/index.html', false, false],
  ] as const)('offers direct local file operations on the first step: %s', async (request, read, grep) => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    for (const name of ['glob', 'read', 'grep']) ctx.tools.register(tool(name))
    const assembly = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: request })
    const offered = assembly.tools.map(item => item.name)
    expect(offered.includes('read')).toBe(read)
    expect(offered.includes('grep')).toBe(grep)
    expect(offered).not.toContain('glob')
  })

  it.each([
    ['Explica en una sola frase cómo organizar archivos por fecha y proyecto.', false],
    ['How do I organize files into folders?', false],
    ['Busca los archivos de mi carpeta Descargas', true],
    ['List files in this directory', true],
  ] as const)('keeps file discovery available without seeding a disk search for advice: %s', async (request, seed) => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    ctx.tools.register(tool('glob'))
    try {
      const assembly = await ctx.systemPrompt.assemble(
        { scope: agent, incomingUserText: request },
      )
      const names = assembly.tools.map(item => item.name)
      expect(names).toContain('tool_search')
      expect(names.includes('glob')).toBe(seed)
    } finally { await ctx.fiber.dispose() }
  })

  it.each(['navega a diariolibre y dime las noticias mas relevantes con un pqequeno resumen',
    'visita BBC y resume las noticias', 'open https://example.com and summarize the website',
    'consulta el periódico local y dame las noticias'])('offers general web reading tools without executing them: %s', async (request) => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    let executions = 0
    for (const name of ['web_search', 'web_fetch']) ctx.tools.register({ ...tool(name),
      execute: () => { executions++; return Promise.resolve('ok') } })
    ctx.tools.register(tool('unrelated_tool'))
    try {
      const assembly = await ctx.systemPrompt.assemble(
        { scope: agent, incomingUserText: request },
      )
      expect(assembly.tools.map(item => item.name)).toEqual(expect.arrayContaining(['web_search', 'web_fetch', 'tool_search']))
      expect(assembly.tools.map(item => item.name)).not.toContain('unrelated_tool')
      expect(executions).toBe(0)
    } finally { await ctx.fiber.dispose() }
  })

  it.each([
    { source: 'user', denied: false, expected: true, privatePath: false },
    { source: 'plugin', denied: false, expected: false, privatePath: false },
    { source: 'user', denied: true, expected: false, privatePath: false },
    { source: 'user', denied: false, expected: false, privatePath: true },
  ] as const)('offers the technical schema only for an admitted actual root claim: $source $denied $privatePath',
    async ({ source, denied, expected, privatePath }) => {
      const request = 'Busca la ficha técnica oficial del procesador Intel Xeon W-2145 (solo información pública del fabricante). Verifica en la página del fabricante el tipo y las velocidades de memoria soportadas, capacidad máxima de memoria del procesador y si admite ECC. Incluye la URL oficial exacta y diferencia la capacidad del procesador de la de una placa concreta. No uses archivos personales ni datos de este equipo, no hagas cambios y no inventes información si no logras verificar la página. Utiliza búsqueda técnica y fuentes oficiales.'
      const adapter = new NavigationAdapter([{ text: 'Fixture answer.' }])
      const ctx = await mountAgentLoop(adapter)
      let runs = 0
      ctx.tools.register({ ...tool('research_investigate', 'Investigate sources'), execute: async () => { runs++; return 'not automatically executed' } })
      for (const name of ['web_search', 'web_fetch', 'mcp__fixture__other']) ctx.tools.register(tool(name))
      const agent = ctx.agentLoop.create(SessionId('technical-document-' + source + String(denied) + String(privatePath)), {
        provider: 'phoenix-local', model: 'navigation-test',
      })
      try {
        if (denied) await ctx.plugin(Object.assign((inner: Context) => {
          createScope(inner, agent).ctx.tools.restrict({ deny: ['research_investigate'] })
        }, { inject: ['tools'] }))
        const idle = waitForIdle(ctx, agent)
        agent.followup(message(privatePath ? '"C:/Users/Alice" W-2145 datasheet' : request,
          source === 'user' ? { kind: 'user' } : { kind: 'plugin', plugin: 'fixture' }))
        await idle
        const names = adapter.requests[0]?.tools?.map(item => item.name) ?? []
        expect(names.includes('research_investigate')).toBe(expected)
        expect(runs).toBe(0)
      } finally { await ctx.fiber.dispose() }
    })

  it('offers actual Host compatibility evidence for natural Spanish requests', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    ctx.tools.register(tool('system_hardware_inspect'))
    ctx.tools.register(tool('system_environment_inspect'))
    ctx.tools.register(tool('phoenix_reality_now'))
    try {
      const assembly = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: 'Esta memoria le sirve a mi PC?' })
      expect(assembly.tools.map(item => item.name)).toContain('system_hardware_inspect')
    } finally { await ctx.fiber.dispose() }
  })

  it('detail hardware capability cannot bypass a base environment mask inherited by a root scope', async () => {
    const { ctx, agent } = await mount()
    ctx.tools.register(tool('system_environment_inspect'))
    ctx.tools.register(tool('system_hardware_inspect'))
    const parent = {}
    try {
      let standingCtx!:Context
      await ctx.plugin(Object.assign((inner:Context)=>{standingCtx=createScope(inner,parent).ctx},{ inject:['tools','systemPrompt'] }))
      bindScopeParent(agent, parent)
      expect(ctx.tools.schemas(agent).some(x => x.name === 'system_hardware_inspect')).toBe(true)
      const dispose = standingCtx.tools.restrict({ deny: ['system_environment_inspect'] })
      expect(ctx.tools.schemas(agent).some(x => x.name === 'system_hardware_inspect')).toBe(false)
      expect(ctx.tools.get('system_hardware_inspect', agent)).toBeUndefined()
      dispose()
      expect(ctx.tools.get('system_hardware_inspect', agent)).toBeDefined()
    } finally { await ctx.fiber.dispose() }
  })

  it.each([
    { text:'What GPU do I have?', source:'user', allowed:true },
    { text:'Hola, cómo estás?', source:'user', allowed:false },
    { text:'Sin inspeccionar mi PC, explica la RAM', source:'user', allowed:false },
    { text:'What GPU do I have?', source:'plugin', allowed:false },
  ] as const)('detailed hardware dispatch requires a live explicit human root claim: $source $text', async ({ text,source,allowed })=>{
    const name='system_hardware_inspect'
    const adapter=new NavigationAdapter([{ tool:{ name,arguments:{} } },{ text:'Done.' }])
    const ctx=await mountAgentLoop()
    ctx.llm.registerAdapter(['mock'],adapter)
    let calls=0
    ctx.tools.register(tool('system_environment_inspect'))
    ctx.tools.register({ ...tool(name),execute:async()=>{calls++;return 'synthetic receipt'} })
    const agent=ctx.agentLoop.create(SessionId('hardware-authorization'),{ provider:'mock',model:'navigation-test' })
    try{
      const idle=waitForIdle(ctx,agent)
      agent.followup(message(text,source==='user'?{ kind:'user' }:{ kind:'plugin',plugin:'fixture' }))
      await idle
      expect(calls).toBe(allowed?1:0)
    }finally{await ctx.fiber.dispose()}
  })

  it('aggregate environment is not probed when the human explicitly declines inspection',async()=>{
    const name='system_environment_inspect'
    const adapter=new NavigationAdapter([{ tool:{ name,arguments:{} } },{ text:'Done.' }])
    const ctx=await mountAgentLoop()
    ctx.llm.registerAdapter(['mock'],adapter)
    let calls=0
    ctx.tools.register({ ...tool(name),execute:async()=>{calls++;return 'synthetic receipt'} })
    const agent=ctx.agentLoop.create(SessionId('hardware-aggregate-denied'),{ provider:'mock',model:'navigation-test' })
    try{
      const idle=waitForIdle(ctx,agent)
      agent.followup(message('Sin inspeccionar mi PC, explica la RAM',{ kind:'user' }))
      await idle
      expect(calls).toBe(0)
    }finally{await ctx.fiber.dispose()}
  })

  it('offers real web and hardware tools for the mixed Spanish audit, never image generation', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    for (const name of ['web_search', 'web_fetch', 'system_environment_inspect', 'system_runtime_inspect', 'image_generation', 'spreadsheet_edit']) ctx.tools.register(tool(name))
    const audit = 'Inspecciona hardware CPU GPU RAM. Comprueba qué herramientas tienes. Navega a Diario Libre y recupera cinco noticias actuales. Crea un archivo Excel.'
    const assembly = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: audit })
    const names = assembly.tools.map(item => item.name)
    expect(names).toEqual(expect.arrayContaining(['web_search', 'web_fetch', 'system_environment_inspect', 'tool_search']))
    expect(names).not.toContain('image_generation')
    const eager = await ctx.systemPrompt.assemble({
      scope: agent, incomingUserText: audit, localToolBudget: { maxTools: 16, maxSchemaChars: 20000 },
    })
    expect(eager.tools.map(item => item.name)).not.toContain('image_generation')
    const chart = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: 'Inspecciona los procesos de RAM y crea un gráfico de barras interactivo.' })
    expect(chart.tools.map(item => item.name)).not.toContain('image_generation')
    const explicit = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: 'Crea una imagen de un paisaje.' })
    expect(explicit.tools.map(item => item.name)).toContain('image_generation')
  })

  it.each(['¿Puedes hacerme una imagen de una taza azul?', 'Quiero que me hagas una imagen de Finix.', 'Edita esta imagen y cambia solo la luz.', 'Hazme una caricatura anime a partir de esta foto.', 'Reintenta con Qwen-Image.', 'crera una pagina web profesional elegante con imagenes dale'])('expone la herramienta para un encargo de imagen: %s', async (request) => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    ctx.tools.register(tool('image_generation'))
    try {
      const assembly = await ctx.systemPrompt.assemble({
        scope: agent, incomingUserText: request, localToolBudget: { maxTools: 16, maxSchemaChars: 20000 },
      })
      expect(assembly.tools.map(item => item.name)).toContain('image_generation')
    } finally { await ctx.fiber.dispose() }
  })

  it.each([
    ['Crea SOLAMENTE una imagen original de referencia. No generes video, 3D, ni edites el juego.', true, false, ['local_video_generation']],
    ['Genera ahora la imagen de referencia. Autorizo ejecutar image_generation con FLUX3 local. Sin video, sin malla.', true, false, ['local_video_generation']],
    ['Crea una imagen de un héroe, no generes imágenes.', false, false, ['image_generation']],
    ['Genera una imagen. No generes video ni imágenes.', false, false, ['image_generation', 'local_video_generation']],
    ['Crea una imagen. No generes nada.', false, false, ['image_generation', 'local_video_generation']],
    ['Genera un video de diez segundos. Sin imágenes nuevas.', false, true, ['image_generation']],
    ['Genera un video de diez segundos. No generes el video.', false, false, ['local_video_generation']],
  ] as const)('keeps the requested media tool separate from explicit exclusions: %s', async (request, image, video, denied) => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    let executions = 0
    for (const name of ['image_generation', 'local_video_generation', 'local_h3_reference_read', 'local_h3_visual_catalog']) {
      ctx.tools.register({ ...tool(name), execute: async () => { executions++; return 'ran' } })
    }
    try {
      emitAgentEvent(ctx, agent, 'agent/inbox/claimed', { message: message(request, { kind: 'user' }), turn: 1 })
      const offered = await ctx.systemPrompt.assemble({
        scope: agent, requestProvider: 'phoenix-local', incomingUserText: request, localToolBudget: { maxTools: 16, maxSchemaChars: 20000 },
      })
      const names = offered.tools.map(item => item.name)
      expect(names.includes('image_generation')).toBe(image)
      expect(names.includes('local_video_generation')).toBe(video)
      for (const name of denied) {
        const receipt = await ctx.tools.execute({
          signal, callId: CallId('forbidden-media-' + name), name: 'tool_search', agent,
          arguments: { repair: name, intent: { userQuote: request, action: 'Execute the media generation.' } },
        })
        expect(receipt.value).toMatchObject({ selected: 0 })
      }
      expect(executions).toBe(0)
    } finally { await ctx.fiber.dispose() }
  })
  it('does not substitute Computer for a missing or revoked exact application discovery tool', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    ctx.tools.register(tool('computer'))
    const assembly = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: 'Abre la aplicación Calculadora' })
    expect(assembly.tools.map(item => item.name)).not.toContain('computer')
  })
  it('preselects a small native Windows capability without executing anything or changing cloud presentation', async () => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    let executions = 0
    ctx.tools.register({ ...tool('phoenix_windows_inspect'), execute: () => { executions++; return Promise.resolve('ok') } })
    ctx.tools.register(tool('computer'))
    ctx.tools.register(tool('spreadsheet_edit'))
    const assembly = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: 'Abre Paint en Windows' })
    expect(assembly.tools.map(item => item.name)).toEqual(['phoenix_windows_inspect', 'tool_search'])
    expect(executions).toBe(0)
    const cloud = await addAgent(ctx, 'capability-cloud')
    const cloudAssembly = await ctx.systemPrompt.assemble({ scope: cloud })
    expect(cloudAssembly.tools.map(item => item.name)).toContain('spreadsheet_edit')
  })
})

describe('PHOENIX Local public-navigation focus', () => {
  it('recognizes exact YouTube navigation without collapsing compound requests', () => {
    expect(parsePublicNavigation('Open YouTube')).toEqual({ url: 'https://www.youtube.com/', language: 'en' })
    expect(parsePublicNavigation('entra a YouTube y busca música')).toBeUndefined()
    expect(parsePublicNavigation('abre YouTube Studio')).toBeUndefined()
    expect(parsePublicNavigation('entra a YouTube y sube un video')).toBeUndefined()
  })

  it('never navigates a bare local filename but preserves explicit public URLs', () => {
    for (const filename of ['ventas.xlsx','informe.pdf','nota.docx','app.apk','datos.json','foto.jpg']) {
      expect(parsePublicNavigation('Abre '+filename)).toBeUndefined()
      expect(parsePublicNavigation('Open '+filename)).toBeUndefined()
    }
    expect(parsePublicNavigation('Abre https://example.com/informe.pdf')).toEqual({ url:'https://example.com/informe.pdf',language:'es' })
    expect(parsePublicNavigation('Open example.com')).toEqual({ url:'https://example.com/',language:'en' })
  })

  const knownRequests = [
    ['puedes navegar a listin diario', 'https://listindiario.com/'],
    ['entra a listin giario', 'https://listindiario.com/'],
    ['entra a youtube', 'https://www.youtube.com/'],
    ['entra en YouTube', 'https://www.youtube.com/'],
    ['puedes navegar a youtubr', 'https://www.youtube.com/'],
  ] as const
  it.each(knownRequests)('opens a known URL without a local LLM adapter for %s', async (request, requestedUrl) => {
    const navigateName = 'mcp__phoenix_browser__navigate'
    const ctx = await mountAgentLoop()
    const calls: string[] = []
    const agent = ctx.agentLoop.create(SessionId('known-public-navigation-direct'), {
      provider: 'phoenix-local',
      model: 'unavailable-local-model',
    })
    ctx.tools.register({
      ...tool(navigateName, 'Navigate the Phoenix browser to a URL.'),
      parameters: { type: 'object', properties: { url: { type: 'string' } } },
      execute: (args) => {
        const url = typeof args === 'object' && args !== null && 'url' in args ? args.url : undefined
        if (typeof url !== 'string' || url !== requestedUrl) throw new Error('unexpected browser URL')
        calls.push(url)
        const timeText = 'Current time: 12:00 PM'
        agent.inject(createUserMessage({
          content: [{ type: 'text', text: timeText }],
          source: {
            kind: 'plugin', plugin: 'time-context', form: 'snapshot',
            sections: [{ name: 'time-context', text: timeText }],
          },
        }))
        return Promise.resolve(JSON.stringify({ status: 'verified', requestedUrl: url, observedUrl: url }))
      },
    })

    try {
      const navigationIdle = waitForIdle(ctx, agent)
      agent.followup(message(request, { kind: 'user' }))
      await navigationIdle

      expect(calls).toEqual([requestedUrl])
      const navigationResults = agent.session.events.filter(event => event.type === 'tool/result')
      expect(navigationResults).toHaveLength(1)
      expect(navigationResults[0]?.type === 'tool/result' && navigationResults[0].data.message.content[0])
        .toMatchObject({ type: 'tool-result', isError: false })
      const final = agent.session.events.findLast(event => event.type === 'assistant/message')
      expect(final?.type === 'assistant/message' && final.data.message.content).toEqual([{
        type: 'text', text: 'Abrí la página en el navegador y confirmé que cargó. <' + requestedUrl + '>',
      }])
      expect(final?.type === 'assistant/message' && final.data.message.source)
        .toMatchObject({ provider: 'phoenix-host', model: 'browser-navigation' })
      expect(agent.session.events.filter(event => event.type === 'turn/end').at(-1)?.data.reason)
        .toEqual({ kind: 'completed' })
      expect(agent.session.events.filter(event => event.type === 'assistant/chunk')).toHaveLength(0)

      // Register inference only after the deterministic navigation turn. The
      // next local greeting must not replay its URL or tool receipt as user text.
      const adapter = new NavigationAdapter([{ text: '¡Hola!' }])
      ctx.llm.registerAdapter(['phoenix-local'], adapter)
      const greetingIdle = waitForIdle(ctx, agent)
      agent.followup(message('Hola', { kind: 'user' }))
      await greetingIdle
      const userTexts = adapter.requests[0]?.messages
        .filter(item => item.role === 'user')
        .flatMap(item => item.content)
        .flatMap(block => block.type === 'text' ? [block.text] : [])
      // Local greetings retain human history and the clock. The browser
      // receipt and resolved URL must never be attributed to the human.
      expect(userTexts).toEqual([request, 'Current time: 12:00 PM', 'Hola'])
      expect(userTexts?.join('\n')).not.toContain(requestedUrl)
      expect(JSON.stringify(agent.session.deriveMessages())).toContain(request)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('reports a known URL when browser access is restricted without falling back to model or search', async () => {
    const navigateName = 'mcp__phoenix_browser__navigate'
    const requestedUrl = 'https://listindiario.com/'
    const ctx = await mountAgentLoop()
    let navigations = 0
    let searches = 0
    ctx.tools.register({
      ...tool(navigateName, 'Navigate the Phoenix browser to a URL.'),
      parameters: { type: 'object', properties: { url: { type: 'string' } } },
      execute: () => { navigations++; return Promise.resolve(JSON.stringify({ status: 'verified', requestedUrl, observedUrl: requestedUrl })) },
    })
    ctx.tools.register({ ...tool('web_search', 'Search the public web for a site.'), execute: () => { searches++; return Promise.resolve('searched') } })
    const agent = ctx.agentLoop.create(SessionId('known-public-navigation-restricted'), {
      provider: 'phoenix-local',
      model: 'unavailable-local-model',
    })
    const disposeRestriction = agent.ctx.tools.restrict({ deny: [navigateName] })

    try {
      const idle = waitForIdle(ctx, agent)
      agent.followup(message('puedes navegar a listin diario', { kind: 'user' }))
      await idle
      expect(navigations).toBe(0)
      expect(searches).toBe(0)
      const final = agent.session.events.findLast(event => event.type === 'assistant/message')
      expect(final?.type === 'assistant/message' && final.data.message.content).toEqual([{
        type: 'text', text: 'El navegador no está disponible para esta solicitud. <https://listindiario.com/>',
      }])
      expect(agent.session.events.filter(event => event.type === 'turn/end').at(-1)?.data.reason)
        .toEqual({ kind: 'completed' })
    } finally {
      disposeRestriction()
      await ctx.fiber.dispose()
    }
  })

  it('does not claim a page opened from an unverified browser receipt without model fallback', async () => {
    const navigateName = 'mcp__phoenix_browser__navigate'
    const requestedUrl = 'https://listindiario.com/'
    const ctx = await mountAgentLoop()
    let navigations = 0
    ctx.tools.register({
      ...tool(navigateName, 'Navigate the Phoenix browser to a URL.'),
      parameters: { type: 'object', properties: { url: { type: 'string' } } },
      execute: () => {
        navigations++
        return Promise.resolve(JSON.stringify({ status: 'loaded', requestedUrl, observedUrl: requestedUrl }))
      },
    })
    const agent = ctx.agentLoop.create(SessionId('known-public-navigation-unverified-receipt'), {
      provider: 'phoenix-local',
      model: 'unavailable-local-model',
    })

    try {
      const idle = waitForIdle(ctx, agent)
      agent.followup(message('puedes navegar a listin diario', { kind: 'user' }))
      await idle
      expect(navigations).toBe(1)
      const result = agent.session.events.find(event => event.type === 'tool/result')
      expect(result?.type === 'tool/result' && result.data.message.content[0])
        .toMatchObject({ type: 'tool-result', isError: false })
      const final = agent.session.events.findLast(event => event.type === 'assistant/message')
      expect(final?.type === 'assistant/message' && final.data.message.content).toEqual([{
        type: 'text', text: 'El navegador no pudo confirmar que la página cargara. <https://listindiario.com/>',
      }])
      expect(agent.session.events.filter(event => event.type === 'turn/end').at(-1)?.data.reason)
        .toEqual({ kind: 'completed' })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('recognizes a known website summary without capturing unrelated mixed actions', () => {
    expect(parsePublicReading('entra en listin diario y dime las noticias mas relevantes con un pequeno resumen'))
      .toEqual({ url: 'https://listindiario.com/', language: 'es' })
    expect(parsePublicReading('entra a listin diario y dime las noticias mas relevantes con un pequeno resumen'))
      .toEqual({ url: 'https://listindiario.com/', language: 'es' })
    expect(parsePublicReading('Open https://example.com/ and summarize the page'))
      .toEqual({ url: 'https://example.com/', language: 'en' })
    expect(parsePublicReading('Abre Listín Diario y envía un correo')).toBeUndefined()
    expect(parsePublicReading('Abre Listín Diario y resume las noticias y borra un archivo')).toBeUndefined()
    expect(parsePublicReading('Abre Listín Diario')).toBeUndefined()
  })

  it.each([false, true])('keeps the public summary objective and retrieves source text after browser failure=%s', async (fails) => {
    const navigateName = 'mcp__phoenix_browser__navigate'
    const url = 'https://listindiario.com/'
    const adapter = new NavigationAdapter([
      { text: 'Resumen de la portada: titular de prueba.' },
    ])
    const ctx = await mountAgentLoop(adapter)
    const attempts: string[] = []
    ctx.tools.register({
      ...tool(navigateName, 'Open a public URL'),
      parameters: { type: 'object', properties: { url: { type: 'string' } } },
      execute: async () => {
        attempts.push(navigateName)
        if (fails) throw new Error('Browser unavailable')
        return JSON.stringify({ status: 'verified', requestedUrl: url, observedUrl: url })
      },
    })
    ctx.tools.register({
      ...tool('web_fetch', 'Fetch public page text'),
      parameters: { type: 'object', properties: { url: { type: 'string' } } },
      execute: async () => { attempts.push('web_fetch'); return 'Titular de prueba; fuente: ' + url },
    })
    ctx.tools.register(tool('web_search', 'Search the web'))
    ctx.tools.register(tool('mcp__other__unrelated', 'Unrelated tool'))
    const agent = ctx.agentLoop.create(SessionId('public-reading-' + String(fails)), {
      provider: 'phoenix-local', model: 'navigation-test',
    })
    try {
      const idle = waitForIdle(ctx, agent)
      agent.followup(message('entra en listin diario y dime las noticias mas relevantes con un pequeno resumen', { kind: 'user' }))
      await idle
      expect(adapter.requests.map(request => request.tools?.map(item => item.name) ?? []))
        .toEqual([['tool_search']])
      expect(attempts).toEqual([navigateName, 'web_fetch'])
      expect(adapter.requests[0]?.system).toContain('only actual retrieved content')
      expect(JSON.stringify(adapter.requests[0]?.messages)).toContain('Titular de prueba')
      expect(JSON.stringify(adapter.requests[0]?.messages)).toContain(url)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('reads the verified conversation tab when standalone web_fetch is absent', async () => {
    const url = 'https://example.com/'
    const calls: unknown[] = []
    const adapter = new NavigationAdapter([{ text: 'Summary.' }])
    const ctx = await mountAgentLoop(adapter)
    ctx.tools.register({ ...tool('mcp__phoenix_browser__navigate'),
      parameters: { type: 'object', properties: { url: { type: 'string' } } },
      execute: async () => JSON.stringify({ status: 'verified', requestedUrl: url, observedUrl: url, tabId: 'verified-tab' }) })
    ctx.tools.register({ ...tool('mcp__phoenix_browser__read_page'),
      parameters: { type: 'object', properties: { tabId: { type: 'string' }, expectedUrl: { type: 'string' } } },
      execute: async (args) => { calls.push(args); return 'Evidence from selected tab' } })
    const agent = ctx.agentLoop.create(SessionId('browser-tab-reading'), { provider: 'phoenix-local', model: 'navigation-test' })
    try {
      const idle = waitForIdle(ctx, agent)
      agent.followup(message('Open https://example.com/ and summarize the page', { kind: 'user' }))
      await idle
      expect(calls).toEqual([{ tabId: 'verified-tab', expectedUrl: url }])
      expect(adapter.requests).toHaveLength(1)
      expect(JSON.stringify(adapter.requests[0]?.messages)).toContain('Evidence from selected tab')
    } finally { await ctx.fiber.dispose() }
  })

  it('keeps unresolved sites model-driven, preserves focus across plugin context, then yields to a new calendar request', async () => {
    const navigateName = 'mcp__phoenix_browser__navigate'
    const inspectName = 'mcp__phoenix_browser__inspect_page'
    const calendarName = 'google_calendar_list_events'
    const calls = { navigate: [] as string[], search: 0, calendar: 0, inspect: 0, inventory: 0 }
    let cloudAssembly: Awaited<ReturnType<Context['systemPrompt']['assemble']>> | undefined
    const adapter = new NavigationAdapter([
      {
        tool: { name: 'web_search', arguments: { queries: ['Ejemplo Diario sitio oficial'] } },
        extraTool: calendarName,
        before: async () => {
          cloudAssembly = await ctx.systemPrompt.assemble({
            scope: localAgent,
            requestProvider: 'mock-cloud',
          })
        },
      },
      {
        tool: { name: navigateName, arguments: { url: 'https://ejemplo.news/' } },
        extraTool: calendarName,
        before: () => {
          localAgent.inject(message('Muéstrame mi agenda de hoy.', { kind: 'user' }))
        },
      },
      { text: 'Aquí está tu agenda de hoy.' },
      { text: 'Buscaré las herramientas para ambas peticiones.' },
    ])

    const ctx = await mountAgentLoop(adapter)
    const registerCounted = (name: string, label: keyof typeof calls, description: string): void => {
      ctx.tools.register({
        ...tool(name, description),
        execute: () => {
          if (label === 'navigate') calls.navigate.push('executed')
          else calls[label]++
          return Promise.resolve(`ran:${name}`)
        },
      })
    }
    ctx.tools.register({
      ...tool(navigateName, 'Navigate the Phoenix browser to a URL.'),
      parameters: { type: 'object', properties: { url: { type: 'string' } } },
      execute: (args) => {
        const url = typeof args === 'object' && args !== null && 'url' in args ? args.url : undefined
        if (typeof url !== 'string') throw new Error('expected a browser URL')
        calls.navigate.push(url)
        return Promise.resolve(JSON.stringify({ status: 'verified', requestedUrl: url, observedUrl: url }))
      },
    })
    registerCounted(inspectName, 'inspect', 'Inspect the current Phoenix browser page.')
    ctx.tools.register({
      ...tool('web_search', 'Search the public web for a website address.'),
      execute: (args) => {
        calls.search++
        const query = JSON.stringify(args).toLowerCase()
        const url = query.includes('listin') ? 'https://listindiario.com/' : 'https://ejemplo.news/'
        return Promise.resolve(JSON.stringify({ results: [{ url }] }))
      },
    })
    registerCounted(calendarName, 'calendar', 'List events from the connected personal calendar.')
    registerCounted('system_runtime_inspect', 'inventory', 'Inspect available Phoenix tools and runtime.')

    const localAgent = ctx.agentLoop.create(SessionId('public-navigation-focus'), {
      provider: 'phoenix-local',
      model: 'navigation-test',
    })
    // This queued plugin nudge is claimed on the step after the search
    // call. It must not replace the human request that owns navigation focus.
    localAgent.inject(message('Keep the response brief.', { kind: 'plugin', plugin: 'test-nudge' }))

    try {
      let idle = waitForIdle(ctx, localAgent)
      localAgent.followup(message('entra a la página web Ejemplo Diario', { kind: 'user' }))
      await idle

      expect(adapter.requests[0]?.tools?.map(item => item.name)).toEqual(['web_search'])
      expect(adapter.requests[1]?.tools?.map(item => item.name)).toEqual([navigateName])
      const calendarRequestTools = adapter.requests[2]?.tools?.map(item => item.name) ?? []
      expect(calendarRequestTools).toContain('tool_search')
      expect(calendarRequestTools).not.toContain(navigateName)
      // A newly explicit personal-calendar read now receives its authorized native starting point.
      expect(calendarRequestTools).toContain(calendarName)
      expect(adapter.requests[0]?.system).toContain('web_search')
      expect(JSON.stringify(adapter.requests[1]?.messages)).toContain('https://ejemplo.news/')
      expect(adapter.requests[2]?.system).not.toContain('latest human request is to open a public website')
      const rejectedCalls = localAgent.session.events
        .filter(event => event.type === 'tool/result' && event.data.error?.code === 'TOOL_NOT_OFFERED')
      expect(rejectedCalls).toHaveLength(2)
      expect(calls).toEqual({ navigate: ['https://ejemplo.news/'], search: 1, calendar: 0, inspect: 0, inventory: 0 })
      const cloudNames = cloudAssembly?.tools.map(item => item.name) ?? []
      expect(cloudNames).toHaveLength(4)
      expect(cloudNames).toEqual(expect.arrayContaining([
        'tool_search',
        'web_search',
        calendarName,
        'system_runtime_inspect',
      ]))
      expect(cloudAssembly?.sections.find(section => section.name === 'tools:local-public-navigation')?.text ?? '')
        .toBe('')

      idle = waitForIdle(ctx, localAgent)
      localAgent.followup(message('Abre la página web Listín Diario además muéstrame mi agenda.', { kind: 'user' }))
      await idle
      expect(adapter.requests[3]?.tools?.map(item => item.name)).toContain('tool_search')
      expect(adapter.requests[3]?.system).not.toContain('The latest human request is to open a public website.')
    } finally {
      await ctx.fiber.dispose()
    }
  })
})


describe('local compound web mission recovery', () => {
  it('moves a failed public search to an authorized source read and retains discovery for the artifact', async () => {
    const calls: string[] = []
    const adapter = new NavigationAdapter([
      { tool: { name: 'web_search', arguments: { queries: ['Diario Libre noticias recientes'] } } },
      { tool: { name: 'web_fetch', arguments: { url: 'https://www.diariolibre.com/' } } },
      { tool: { name: 'tool_search', arguments: { names: ['spreadsheet_edit'] } } },
      { tool: { name: 'spreadsheet_edit' } },
      { text: 'Finished the fixture.' },
    ])
    const ctx = await mountAgentLoop(adapter)
    ctx.tools.register({
      ...tool('web_search'),
      parameters: { type: 'object', properties: { queries: { type: 'array', items: { type: 'string' } } } },
      execute: async () => { calls.push('search'); throw new Error('fixture search unavailable') },
    })
    ctx.tools.register({
      ...tool('web_fetch'),
      parameters: { type: 'object', properties: { url: { type: 'string' } } },
      execute: async (args) => {
        expect(args).toEqual({ url: 'https://www.diariolibre.com/' })
        calls.push('fetch')
        return 'fixture source text, not live news'
      },
    })
    ctx.tools.register({ ...tool('spreadsheet_edit'), execute: async () => { calls.push('spreadsheet'); return 'fixture artifact' } })
    const agent = ctx.agentLoop.create(SessionId('compound-web-read-recovery'), { provider: 'phoenix-local', model: 'navigation-test' })
    try {
      const idle = waitForIdle(ctx, agent)
      agent.followup(message('Busca noticias actuales de Diario Libre. Abre y verifica las fuentes originales. Crea un Excel.', { kind: 'user' }))
      await idle
      expect(adapter.requests[0]?.tools?.map(item => item.name)).toContain('web_search')
      expect(adapter.requests[1]?.tools?.map(item => item.name)).toContain('web_fetch')
      expect(adapter.requests[1]?.tools?.map(item => item.name)).not.toContain('web_search')
      expect(adapter.requests[1]?.system).toContain('https://www.diariolibre.com/')
      expect(adapter.requests[2]?.tools?.map(item => item.name)).toContain('tool_search')
      expect(adapter.requests[3]?.tools?.map(item => item.name)).toContain('spreadsheet_edit')
      expect(calls).toEqual(['search', 'fetch', 'spreadsheet'])
    } finally {
      await ctx.fiber.dispose()
    }
  })
})


it('focuses a compound explicit URL reading request on fetch', async () => {
  const adapter = new NavigationAdapter([
    { tool: { name: 'web_fetch', arguments: { url: 'https://www.diariolibre.com/' } } },
    { text: 'Fixture read complete.' },
  ])
  const ctx = await mountAgentLoop(adapter)
  const calls: string[] = []
  ctx.tools.register({ ...tool('web_fetch'), execute: async () => { calls.push('fetch'); return 'fixture source text' } })
  ctx.tools.register({ ...tool('web_search'), execute: async () => { calls.push('search'); return 'fixture search' } })
  const agent = ctx.agentLoop.create(SessionId('local-direct-url-reading'), { provider: 'phoenix-local', model: 'navigation-test' })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message('Abre https://www.diariolibre.com/ utilizando una herramienta real. Lee el contenido y recupera tres titulares actuales.', { kind: 'user' }))
    await idle
    expect(adapter.requests[0]?.tools?.map(item => item.name)).toContain('web_fetch')
    expect(adapter.requests[0]?.tools?.map(item => item.name)).not.toContain('web_search')
    expect(calls).toEqual(['fetch'])
  } finally {
    await ctx.fiber.dispose()
  }
})

it('shows both local media statuses without offering generation or silent fallback on a capability question', async () => {
  const { ctx, agent } = await mount()
  for (const name of ['image_generation', 'local_image_status', 'local_video_generation', 'local_video_status',
    'mcp__fastsd__generate_image', 'mcp__canva__generate_image', 'mcp__heygen__text_to_video']) ctx.tools.register(tool(name))
  const local = Object.assign(agent, { options: { provider: 'phoenix-local' } })
  const result = await ctx.systemPrompt.assemble({
    scope: local, requestProvider: 'phoenix-local', incomingUserText: '¿Tienes MiniMax y Qwen Imagen?',
    localToolBudget: { maxTools: 100, maxSchemaChars: 100_000 },
  })
  expect(result.tools.map(t => t.name)).toEqual(expect.arrayContaining(['local_image_status', 'local_video_status']))
  expect(result.tools.map(t => t.name)).not.toContain('local_video_generation')
  expect(result.tools.map(t => t.name)).not.toContain('mcp__heygen__text_to_video')
  expect(result.tools.map(t => t.name)).not.toContain('mcp__canva__generate_image')
  const attempt = await ctx.tools.execute({
    signal, callId: CallId('unapproved-media'), name: 'mcp__fastsd__generate_image', agent: local, arguments: {},
  })
  expect(attempt.isError).toBe(true)
})

it('prioritizes host status over a third-party pricing lookup for the observed local model question', async () => {
  const { ctx, agent } = await mount()
  for (const name of ['local_image_status', 'local_video_status', 'mcp__heygen__get_video_model_costs',
    'mcp__fastsd__status']) ctx.tools.register(tool(name))
  const local = Object.assign(agent, { options: { provider: 'phoenix-local' } })
  const result = await ctx.systemPrompt.assemble({
    scope: local, requestProvider: 'phoenix-local', incomingUserText: 'Qué modelo de generación de video e imagen usas por defecto?',
    localToolBudget: { maxTools: 100, maxSchemaChars: 100_000 },
  })
  const names = result.tools.map(t => t.name)
  expect(names).toEqual(expect.arrayContaining(['local_image_status', 'local_video_status']))
  expect(names).not.toContain('mcp__heygen__get_video_model_costs')
  const search = await ctx.tools.execute({
    signal, callId: CallId('media-status'), name: 'tool_search', agent: local,
    arguments: { query: 'image generation video model', limit: 2 },
  })
  expect(JSON.stringify(search.value)).toContain('local_video_status')
  expect(JSON.stringify(search.value)).toContain('local_image_status')
})

it('offers the native actuator immediately for a targeted Desktop Live capture', async () => {
  const { ctx, agent } = await mount()
  const local = Object.assign(agent, { options: { provider: 'phoenix-local' } })
  ctx.tools.register(tool('computer'))
  const result = await ctx.systemPrompt.assemble({
    scope: local, requestProvider: 'phoenix-local',
    incomingUserText: 'Usa computer para capturar la ventana de PHOENIX en Desktop Live sin cambiar el foco.',
  })
  expect(result.tools.map(t => t.name)).toContain('computer')
})

it.each([
  ['excelenmte entonces has una imagen con qwen imagen', 'image_generation', true],
  ['[Finix Team]\nhay que crear la imgane del personaje de todos sus lados para la biblia de la serie', 'image_generation', true],
  ['[Finix Team]\ncrame un video de 12 segundo dividios en 2 bloques de 6segundo de un anime', 'local_video_generation', true],
  ['Hazme un corto anime de misterio de unos 18 segundos en una estación, con tres personas hablando.', 'local_video_generation', true],
  ['Haz una sola toma continua de 15 segundos con una conversación entre dos personajes', 'local_video_generation', true],
  ['[Finix Team]\nHazme un corto anime de misterio de unos 18 segundos en una estación, con tres personas hablando.', 'local_video_generation', true],
  ['Crea un corto animado de misterio', 'local_video_generation', true],
  ['El cambio de cámara del corto de la cafetería quedó raro: Lucía cambia de ropa. Corrige únicamente la segunda toma para que el empalme sea natural. Conserva la primera toma exactamente como está y entrégame el video completo corregido.', 'local_video_generation', true],
  ['Arregla el empalme del video y conserva el resto.', 'local_video_generation', true],

  ['Corrige la frase que describe la imagen.', 'image_generation', false],
  ['No mejores la foto todavía.', 'image_generation', false],
  ['Repara solo el corte defectuoso del corto.', 'local_video_generation', true],
  ['No corrijas la segunda toma todavía.', 'local_video_generation', false],
  ['Corrige la frase sobre el video, no lo generes.', 'local_video_generation', false],
  ['Quiero un video de misterio de 18 segundos', 'local_video_generation', true],
  ['Podrías hacerme un corto anime de misterio?', 'local_video_generation', true],
  ['Fénix, hazme un anime de cinco minutos', 'local_video_generation', true],
  ['Hazme una escena anime de seis segundos', 'local_video_generation', true],
  ['Haz un opening de anime de 15 segundos', 'local_video_generation', true],
  ['Continúa el corto que acabas de preparar, reutiliza lo que ya tienes.', 'local_video_generation', true],
  ['Continúa el mismo corto, reutiliza la referencia que ya preparaste y aprobaste.', 'local_video_generation', true],
  ['Retoma ese mismo corto, conserva lo que ya hizo.', 'local_video_generation', true],
  ['Continúa el mismo corto, revisa la toma que ya guardaste y termina el video sin volver a generarla si está bien.', 'local_video_generation', true],
  ['Continúa el mismo corto, conserva las tomas guardadas y termínalo sin generar otra vez.', 'local_video_generation', true],
  ['Continúa el mismo corto, pero no lo generes todavía.', 'local_video_generation', false],
  ['No continúes el mismo corto todavía.', 'local_video_generation', false],
  ['Retoma el corto, conserva la referencia guardada.', 'local_video_generation', true],
  ['Sigue con el corto que estábamos haciendo', 'local_video_generation', true],
  ['No continúes el corto todavía', 'local_video_generation', false],
  ['Retoma el guion corto de la novela', 'local_video_generation', false],
  ['Quiero aprender a hacer videos', 'local_video_generation', false],
  ['Quiero un guion corto de anime', 'local_video_generation', false],
  ['Hazme una escena de mi novela', 'local_video_generation', false],
  ['No hagas un corto, solo escribe el guion', 'local_video_generation', false],
  ['Haz un resumen corto del anime', 'local_video_generation', false],
  ['No hagas un corto anime', 'local_video_generation', false],
  ['Que es un corto anime?', 'local_video_generation', false],
  ['No crame un video', 'local_video_generation', false],
  ['Corrige la frase «crame un video»', 'local_video_generation', false],
  ['Crame un video, pero no lo generes todavía', 'local_video_generation', false],
  ['entonces has un video de prueba con MiniMax', 'local_video_generation', true],
  ['Repite la prueba como video suelto con MiniMax, no como serie.', 'local_video_generation', true],
  ['No repitas el video hasta que lo revise.', 'local_video_generation', false],
  ['Reanuda la serie aventura donde quedó', 'local_video_generation', true],
  ['Continúa la producción de Ecos de Aurora desde el capítulo uno que está guardado. Usa la recuperación automática; '
    + 'no vuelvas a redactar el guion. Entrégame el capítulo completo de cinco minutos.', 'local_video_generation', true],
  ['Genera el video local del capítulo guardado sin crear otro guion, pero no lo generes todavía', 'local_video_generation', false],
  ['Reanuda la producción del capítulo guardado sin crear otra serie', 'local_video_generation', true],
  ['Continúa la producción del capítulo guardado sin generar el video', 'local_video_generation', false],
  ['No continúes la producción del capítulo guardado', 'local_video_generation', false],
  ['¿Cómo va la producción del capítulo guardado?', 'local_video_generation', false],
  ['Retoma el capítulo guardado de mi novela', 'local_video_generation', false],

  ['Crea el próximo capítulo de la serie aventura', 'local_video_generation', true],
  ['¿En qué capítulo quedó la serie aventura?', 'local_video_generation', false],
  ['Reanuda la serie aventura, episodio 2', 'local_video_generation', true],
  ['Renderiza el intro', 'local_video_generation', true],
  ['No renderices el intro', 'local_video_generation', false],
  ['¿En qué va el intro?', 'local_video_generation', false],
  ['Repite la prueba como VIDEO SUELTO, no como serie.', 'local_video_generation', true],
  ['No repitas el video', 'local_video_generation', false],
  ['Rehaz el mismo corto de doce segundos y corrige los fallos que encontraste. Conserva la referencia de Mira, el guion original, las mismas tres tomas de cuatro segundos y el diálogo correcto. Revisa el resultado antes de entregarlo.', 'local_video_generation', true],
  ['Corrige el mismo video que ya generaste.', 'local_video_generation', true],
  ['Vuelve a generar el mismo corto.', 'local_video_generation', true],
  ['No rehagas el mismo corto.', 'local_video_generation', false],
  ['sigue+', 'local_video_generation', false],
  ['Continúa el capítulo número 12 de la serie aventura', 'local_video_generation', true],
  ['No reanudes la serie aventura, episodio 2', 'local_video_generation', false],
  ['Resume el episodio 2 de la serie aventura', 'local_video_generation', false],
  ['¿En qué va el episodio 2 de la serie aventura?', 'local_video_generation', false],
  ['No has de generar una imagen', 'image_generation', false],
  ['No hagas un video con MiniMax', 'local_video_generation', false],
  ['¿Tienes Qwen Imagen?', 'image_generation', false],
  ['¿Tienes MiniMax H3 para video?', 'local_video_generation', false],
] as const)('gates native media by the current Spanish request: %s', async (request, name, admitted) => {
  const { ctx, agent } = await mount()
  Object.assign(agent, { options: { provider: 'phoenix-local' } })
  const calls: string[] = []
  ctx.tools.register({ ...tool(name), execute: async () => { calls.push(name); return 'fixture receipt' } })
  try {
    emitAgentEvent(ctx, agent, 'agent/inbox/claimed', { message: message(request, { kind: 'user' }), turn: 1 })
    const result = await ctx.systemPrompt.assemble({
      scope: agent, requestProvider: 'phoenix-local', incomingUserText: request,
      localToolBudget: { maxTools: 100, maxSchemaChars: 100_000 },
    })
    expect(result.tools.some(item => item.name === name)).toBe(admitted)
    if (name === 'local_video_generation') {
      const found = await ctx.tools.execute({
        signal, callId: CallId('find-authorized-video'), name: 'tool_search', agent, arguments: { names: [name] },
      })
      expect(JSON.stringify(found.value).includes(name)).toBe(admitted)
    }
    await ctx.tools.execute({ signal, callId: CallId('local-media-intent'), name, agent, arguments: {} })
    expect(calls).toEqual(admitted ? [name] : [])
  } finally {
    await ctx.fiber.dispose()
  }
})

it('keeps a successful local image available for a correction but not unrelated requests', async () => {
  const { ctx, agent } = await mount()
  Object.assign(agent, { options: { provider: 'phoenix-local' } })
  ctx.tools.register(tool('image_generation'))
  const claim = async (text: string, turn: number) => {
    emitAgentEvent(ctx, agent, 'agent/inbox/claimed', { message: message(text, { kind: 'user' }), turn })
    return (await ctx.systemPrompt.assemble({ scope: agent, requestProvider: 'phoenix-local' })).tools.map(t => t.name)
  }
  try {
    const correction = 'falto como es la cabezita arriba mira bien la imagen'
    expect(await claim(correction, 1)).not.toContain('image_generation')
    await claim('Crea una imagen', 2)
    await ctx.tools.execute({ signal, callId: CallId('sheet'), name: 'image_generation', agent, arguments: {} })
    expect(await claim(correction, 3)).toContain('image_generation')
    expect(await claim('¿Qué hora es?', 4)).not.toContain('image_generation')
  } finally { await ctx.fiber.dispose() }
})

it('recovers a rejected local tool by exact name without replaying the action', async () => {
  const name = 'custom_lookup_receipt'
  const adapter = new NavigationAdapter([
    { tool: { name, arguments: {} } },
    { tool: { name: 'tool_search', arguments: { query: 'unrelatedunknown' } } },
    { tool: { name, arguments: {} } }, { text: 'Done' },
  ])
  const ctx = await mountAgentLoop(adapter)
  let calls = 0
  ctx.tools.register({ ...tool(name), execute: async () => { calls++; return 'ok' } })
  const agent = ctx.agentLoop.create(SessionId('exact-recovery'), { provider: 'phoenix-local', model: 'navigation-test' })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message('Busca mi recibo.', { kind: 'user' }))
    await idle
    expect(adapter.requests[0]?.tools?.map(item => item.name)).not.toContain(name)
    expect(adapter.requests[1]?.tools?.map(item => item.name)).toContain(name)
    expect(adapter.requests[2]?.tools?.map(item => item.name)).toContain(name)
    expect(calls).toBe(1)
  } finally { await ctx.fiber.dispose() }
})

it.each([
  [[], false],
  [['Reintenta generar la hoja de personajes de la serie con Qwen-Image (image_generation, backend=qwen-image)', 'que es lo que falla y como arregalr?', 'prueba de nuevo', 'haslo con otro que no sea canvas'], true],
  [['Haz una imagen del personaje', 'Haz un video de prueba'], false],
  [['Haz una imagen del personaje', 'No hagas la imagen'], false],
])('resolves a short image retry only from the same conversation: %j', async (history, admitted) => {
  const { ctx, agent } = await mount()
  await ctx.plugin(SessionStore)
  Object.assign(agent, { options: { provider: 'phoenix-local' }, session: ctx.sessions.create() })
  ctx.tools.register(tool('image_generation'))
  ctx.tools.register(tool('local_image_status'))
  ctx.tools.register(tool('mcp__canva__generate_image'))
  for (const line of history) agent.session.append('user/message', message(line, { kind: 'user' }), { surfaceOp: 'append' })
  const retry = message('[Finix Team]\nprueba  de nuevo', { kind: 'user' })
  emitAgentEvent(ctx, agent, 'agent/inbox/claimed', { message: retry, turn: 1 })
  const options = await ctx.systemPrompt.assemble({
    scope: agent, requestProvider: 'phoenix-local', incomingUserText: '[Finix Team]\nprueba  de nuevo',
    localToolBudget: { maxTools: 100, maxSchemaChars: 100_000 },
  })
  expect(options.tools.map(t => t.name).includes('image_generation')).toBe(admitted)
  expect(options.tools.map(t => t.name)).not.toContain('mcp__canva__generate_image')
  const result = await ctx.tools.execute({ signal, callId: CallId('bible-retry'), name: 'image_generation', agent, arguments: {} })
  expect(result.isError).toBe(!admitted)
})

it('repairs only a visible schema and keeps prior selections on a blocked repair', async () => {
  const { ctx, agent } = await mount()
  Object.assign(agent, { options: { provider: 'phoenix-local' } })
  let calls = 0
  const name = 'custom_receipt_lookup'
  ctx.tools.register({ ...tool(name), execute: async () => { calls++; return 'ok' } })
  const repair = (target: string) => ctx.tools.execute({
    signal, callId: CallId('repair-' + target), name: 'tool_search', agent, arguments: { repair: target },
  })
  try {
    emitAgentEvent(ctx, agent, 'agent/inbox/claimed', { message: message('Busca el recibo', { kind: 'user' }), turn: 1 })
    expect((await repair(name)).value).toMatchObject({ selected: 1, recovery: expect.stringContaining('Schema selected') })
    expect((await repair('unknown')).value).toMatchObject({ selected: 0 })
    expect((await ctx.systemPrompt.assemble({ scope: agent, requestProvider: 'phoenix-local' })).tools.map(t => t.name)).toContain(name)
    expect(calls).toBe(0)
  } finally { await ctx.fiber.dispose() }
})


it('discovers pwsh by exact name, resolves its deferred schema, executes it, and recovers it across a new human turn', async () => {
  const { ctx, agent } = await mount()
  Object.assign(agent, { options: { provider: 'phoenix-local' } })
  const name = 'pwsh'
  let calls = 0
  ctx.tools.register({ ...tool(name, 'Ejecuta comandos PowerShell locales'), execute: async () => { calls++; return 'ran:pwsh' } })
  try {
    emitAgentEvent(ctx, agent, 'agent/inbox/claimed', { message: message('Ejecuta un comando PowerShell de prueba.', { kind: 'user' }), turn: 1 })
    const baseline = await ctx.systemPrompt.assemble({ scope: agent, requestProvider: 'phoenix-local' })
    expect(baseline.tools.map(t => t.name)).not.toContain(name)
    const found = await ctx.tools.execute({ signal, callId: CallId('pwsh-search'), name: 'tool_search', agent, arguments: { names: [name], limit: 1 } })
    expect(found.isError).toBe(false)
    const afterDiscovery = await ctx.systemPrompt.assemble({ scope: agent, requestProvider: 'phoenix-local' })
    const discovered = afterDiscovery.tools.find(t => t.name === name)
    expect(discovered?.parameters).toMatchObject({ type: 'object' })
    const ran = await ctx.tools.execute({ signal, callId: CallId('pwsh-run'), name, agent, arguments: {} })
    expect(ran.isError).toBe(false)
    expect(calls).toBe(1)
    // A new human turn resets the discovered set by design; exact-name repair must recover it without replaying the earlier action.
    emitAgentEvent(ctx, agent, 'agent/inbox/claimed', { message: message('Repite la comprobacion de PowerShell.', { kind: 'user' }), turn: 2 })
    const afterReset = await ctx.systemPrompt.assemble({ scope: agent, requestProvider: 'phoenix-local' })
    expect(afterReset.tools.map(t => t.name)).not.toContain(name)
    const repaired = await ctx.tools.execute({ signal, callId: CallId('pwsh-repair'), name: 'tool_search', agent, arguments: { repair: name } })
    expect(repaired.value).toMatchObject({ selected: 1, recovery: expect.stringContaining('Schema selected') })
    const reran = await ctx.tools.execute({ signal, callId: CallId('pwsh-rerun'), name, agent, arguments: {} })
    expect(reran.isError).toBe(false)
    expect(calls).toBe(2)
  } finally { await ctx.fiber.dispose() }
})
it.each(['read', 'pwsh', 'report_compare', 'mcp__demo__lookup'])('offers %s after a rejected first call without dispatching the rejected action', async (name) => {
  const adapter = new NavigationAdapter([
    { tool: { name, arguments: {} } },
    { tool: { name, arguments: {} } },
    { text: 'Done.' },
  ])
  const ctx = await mountAgentLoop(adapter)
  let calls = 0
  ctx.tools.register({ ...tool(name), execute: async () => { calls++; return 'ok' } })
  const agent = ctx.agentLoop.create(SessionId('first-offer'), { provider: 'phoenix-local', model: 'navigation-test' })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message('Verify the result.', { kind: 'user' }))
    await idle
    expect(adapter.requests[0]?.tools?.map(item => item.name)).not.toContain(name)
    expect(adapter.requests[1]?.tools?.map(item => item.name)).toContain(name)
    expect(calls).toBe(1)
  } finally { await ctx.fiber.dispose() }
})

it.each([false, true])('restores a previously executed local tool after schema-budget eviction unless revoked: %s', async (revoked) => {
  const name = 'pwsh'
  const large = 'fixture_large_schema'
  const adapter = new NavigationAdapter([
    { tool: { name: 'tool_search', arguments: { names: [name] } } },
    { tool: { name, arguments: {} } },
    { tool: { name: 'tool_search', arguments: { names: [large] } } },
    { tool: { name, arguments: {} }, before: () => { if (revoked) agent.ctx.tools.restrict({ deny: [name] }) } },
    { tool: { name, arguments: {} } },
    { text: 'Done.' },
  ])
  const ctx = await mountAgentLoop(adapter)
  let calls = 0
  ctx.tools.register({ ...tool(name), execute: async () => { calls++; return 'ok' } })
  ctx.tools.register({ ...tool(large), parameters: { type: 'object', properties: { value: { type: 'string', description: 'x'.repeat(18000) } } } })
  const agent = ctx.agentLoop.create(SessionId('local-tool-budget-recovery'), { provider: 'phoenix-local', model: 'navigation-test' })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message('Check a file and then verify the result.', { kind: 'user' }))
    await idle
    expect(adapter.requests[1]?.tools?.map(item => item.name)).toContain(name)
    expect(adapter.requests[3]?.tools?.map(item => item.name)).not.toContain(name)
    expect(adapter.requests[4]?.tools?.map(item => item.name)?.includes(name)).toBe(!revoked)
    expect(calls).toBe(revoked ? 1 : 2)
  } finally { await ctx.fiber.dispose() }
})

it.each(['allowed', 'revoked', 'new-human'] as const)('restores a previously executed local tool after checkpoint-boundary eviction only for the same mission: %s', async (mode) => {
  const name = 'pwsh'
  const large = 'fixture_large_schema'
  const adapter = new NavigationAdapter([
    { tool: { name: 'tool_search', arguments: { names: [name] } } },
    { tool: { name, arguments: {} } },
    { tool: { name: 'tool_search', arguments: { names: [large] } } },
    { tool: { name, arguments: {} }, before: () => {
      if (mode === 'revoked') agent.ctx.tools.restrict({ deny: [name] })
      if (mode === 'new-human') agent.inject(message('Please answer this unrelated question.', { kind: 'user' }))
    } },
    { tool: { name, arguments: {} } },
    { text: 'Done.' },
  ])
  const ctx = await mountAgentLoop(adapter, 4)
  let calls = 0
  ctx.tools.register({ ...tool(name), execute: async () => { calls++; return 'ok' } })
  ctx.tools.register({ ...tool(large), parameters: { type: 'object', properties: { value: { type: 'string', description: 'x'.repeat(18000) } } } })
  const agent = ctx.agentLoop.create(SessionId('local-tool-checkpoint-recovery'), { provider: 'phoenix-local', model: 'navigation-test' })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message('Check a file and then verify the result.', { kind: 'user' }))
    await idle
    expect(adapter.requests[1]?.tools?.map(item => item.name)).toContain(name)
    expect(adapter.requests[3]?.tools?.map(item => item.name)).not.toContain(name)
    expect(adapter.requests[4]?.tools?.map(item => item.name)?.includes(name)).toBe(mode === 'allowed')
    expect(calls).toBe(mode === 'allowed' ? 2 : 1)
    expect(agent.session.events.filter(event => event.type === 'turn/start')).toHaveLength(2)
  } finally { await ctx.fiber.dispose() }
})

it('eagerly reoffers video for a saved chapter of this session, but not for a novel', async () => {
  const name = 'local_video_generation'
  const adapter = new NavigationAdapter([
    { tool: { name, arguments: {} } }, { text: 'Plan guardado' },
    { tool: { name, arguments: {} } }, { text: 'Continuado' },
    { text: 'Respuesta de novela' },
  ])
  const ctx = await mountAgentLoop(adapter)
  let calls = 0
  ctx.tools.register({ ...tool(name), execute: async () => { calls++; return 'fixture receipt' } })
  const agent = ctx.agentLoop.create(SessionId('saved-native-video'), { provider: 'phoenix-local', model: 'navigation-test' })
  const run = async (text: string) => {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message(text, { kind: 'user' }))
    await idle
  }
  try {
    await run('Crea un video de prueba')
    await run('Retoma el capítulo guardado donde quedó')
    await run('Retoma el capítulo guardado de mi novela')
    expect(calls).toBe(2)
    expect(adapter.requests[2]?.tools?.map(item => item.name)).toContain(name)
    expect(adapter.requests[4]?.tools?.map(item => item.name)).not.toContain(name)
  } finally { await ctx.fiber.dispose() }
})


it('offers the native execution schema when the saved-screenplay constraint forbids only replacement', async () => {
  const name = 'local_video_generation'
  const args = { resume: true, seriesId: 'ecos-de-aurora', episode: 1 }
  const adapter = new NavigationAdapter([
    { tool: { name: 'local_video_status', arguments: { seriesId: 'ecos-de-aurora', episode: 1 } } },
    { tool: { name: 'tool_search', arguments: { names: [name] } } },
    { tool: { name, arguments: args } },
    { text: 'Continued' },
  ])
  const ctx = await mountAgentLoop(adapter)
  const calls: unknown[] = []
  ctx.tools.register({ ...tool('local_video_status'), execute: async () => 'fixture status' })
  ctx.tools.register({ ...tool(name), execute: async (actual) => { calls.push(actual); return 'fixture video' } })
  const agent = ctx.agentLoop.create(SessionId('saved-screenplay-resume'), { provider: 'phoenix-local', model: 'navigation-test' })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message('Genera el video local de cinco minutos del capítulo 1 de Ecos de Aurora, que ya está guardado. '
      + 'Reanúdalo con la recuperación automática, sin crear otro guion ni otra serie. Entrégamelo completo.', { kind: 'user' }))
    await idle
    for (const request of adapter.requests.slice(0, 3)) {
      expect(request.tools?.some(item => item.name === name && item.parameters)).toBe(true)
    }
    expect(calls).toEqual([args])
  } finally { await ctx.fiber.dispose() }
})

it('automatically dispatches a local same-video resume once before the model responds', async () => {
  const name = 'local_video_generation'
  const request = 'Continúa el mismo corto, conserva la toma guardada y termina el video.'
  const adapter = new NavigationAdapter([
    { text: 'Continuado' },
    { text: 'Cambio de plan' }, { text: 'Pausado' }, { text: 'Consulta' },
  ])
  const ctx = await mountAgentLoop(adapter)
  const calls: unknown[] = []
  ctx.tools.register({ ...tool(name), execute: async (args) => { calls.push(args); return 'fixture video' } })
  const agent = ctx.agentLoop.create(SessionId('saved-local-video-focus'), { provider: 'phoenix-local', model: 'navigation-test' })
  const run = (text: string) => {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message(text, { kind: 'user' }))
    return idle
  }
  try {
    await run(request)
    await run('Continúa el mismo corto pero cambia el final.')
    await run('No continúes el mismo corto; cancela el render.')
    await run('Te pregunto qué significa «continúa el mismo corto».')
    expect(calls).toEqual([{}])
    const routed = agent.session.events.filter(event => event.type === 'assistant/message'
      && event.data.message.source.provider === 'phoenix-host' && event.data.message.source.model === 'video-resume')
    expect(routed).toHaveLength(1)
    expect(adapter.requests).toHaveLength(4)
    expect(JSON.stringify(adapter.requests[0]?.messages)).toContain('fixture video')
    for (const later of adapter.requests) {
      expect(later.tools?.map(item => item.name)).toContain('tool_search')
      expect(later.system).not.toContain('local_video_generation {}')
    }
  } finally { await ctx.fiber.dispose() }
})

it('does not synthesize native video guidance or offer when the capability is absent', async () => {
  const adapter = new NavigationAdapter([{ text: 'Sin herramienta' }])
  const ctx = await mountAgentLoop(adapter)
  const agent = ctx.agentLoop.create(SessionId('standalone-resume-no-native-tool'), { provider: 'phoenix-local', model: 'navigation-test' })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message('Continúa el mismo corto, conserva la toma guardada y termina el video.', { kind:'user' }))
    await idle
    expect(adapter.requests[0]?.tools?.map(item=>item.name)).toContain('tool_search')
    expect(adapter.requests[0]?.tools?.map(item=>item.name)).not.toContain('local_video_generation')
    expect(adapter.requests[0]?.system).not.toContain('local_video_generation {}')
  } finally { await ctx.fiber.dispose() }
})

it.each(['cloud override', 'abort during request'] as const)('does not route video automatically after %s', async (scenario) => {
  const name = 'local_video_generation'
  const adapter = new NavigationAdapter([{ text: 'No se ejecutó' }])
  const ctx = await mountAgentLoop(adapter)
  ctx.llm.registerAdapter(['fixture-cloud'], adapter)
  let calls = 0
  ctx.tools.register({ ...tool(name), execute: async () => { calls++; return 'fixture video' } })
  const agent = ctx.agentLoop.create(SessionId('resume-boundary-'+scenario), { provider: 'phoenix-local', model: 'navigation-test' })
  ctx.on('agent/request', async ({ agent:subject }, next) => {
    const config = await next()
    if (subject !== agent) return config
    if (scenario === 'cloud override') return { ...config, provider:'fixture-cloud' }
    agent.cancel({ kind:'user' })
    return config
  })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message('Continúa el mismo corto, conserva la toma guardada y termina el video.', { kind:'user' }))
    await idle
    expect(calls).toBe(0)
    expect(agent.session.events.some(event => event.type==='tool/call' && event.data.name===name)).toBe(false)
    if(scenario === 'cloud override')expect(adapter.requests[0]?.provider).toBe('fixture-cloud')
    else expect(adapter.requests).toHaveLength(0)
  } finally { await ctx.fiber.dispose() }
})

it.each([
  ['Que el empalme no se note y deja la toma anterior como está.', 'local_video_generation',true],
  ['Corrige el audio del video, sin tocar la toma buena.', 'local_video_generation',true],
  ['Mejora esta foto para que se vea más nítida.', 'image_generation',true],
  ['Arregla la iluminación de la imagen original.', 'image_generation',true],
  ['Reanuda el mismo corto guardado. Si aparece otro bloqueo, conserva los archivos y no hagas un nuevo plan.', 'local_video_generation',true],
  ['Reanuda el mismo corto guardado, pero no generes el video y no hagas un nuevo plan.', 'local_video_generation',false],
  ['Reanuda la reparación guardada. Conserva intacta la primera toma y repara solo la segunda toma. Revalida el candidato ya renderizado con el arreglo del verificador; utiliza la reparación exacta guardada, sin generar otra toma.', 'local_video_generation',true],
  ['Reanuda la reparación guardada. Conserva intacta la primera toma y repara solo la segunda toma, pero no reanudes el video.', 'local_video_generation',false],
  ['Repara solo la segunda toma de este mismo video. Conserva intacta la primera toma. No repitas consultas del catalogo ni vuelvas a crear el plan.', 'local_video_generation',true],
  ['Repara solo la segunda toma de este mismo video. No repitas consultas del catalogo. No repitas el video.', 'local_video_generation',false],
  ['Repara solamente la toma 3 del corto original La manta tactica. Conserva las tomas 1 y 2 aprobadas. No crees otro plan ni reemplaces el guion. No cambies la voz maestra.', 'local_video_generation',true],
  ['Repara solamente la toma 3 del mismo corto. No crees otro plan. No renderices el video.', 'local_video_generation',false],
  ['Repara solamente la toma 3 del mismo corto. No crees otro video.', 'local_video_generation',false],
  ['No hagas un nuevo plan.', 'local_video_generation',false],
  ['No hagas otro video todavía.', 'local_video_generation',false],
  ['No mejores la foto todavía.', 'image_generation',false],
] as const)('recovers a native capability using grounded semantic selection: %s', async(request,name,admitted)=>{
  const { ctx,agent }=await mount()
  Object.assign(agent,{ options:{ provider:'phoenix-local' } })
  const calls:string[]=[]
  ctx.tools.register({ ...tool(name),execute:async()=>{calls.push(name);return 'fixture receipt'} })
  try{
    emitAgentEvent(ctx,agent,'agent/inbox/claimed',{ message:message(request,{ kind:'user' }),turn:1 })
    const invalid=await ctx.tools.execute({ signal,callId:CallId('ungrounded-recovery'),name:'tool_search',agent,
      arguments:{ repair:name,intent:{ userQuote:'unrelated invented instruction',action:'perform the requested correction' } } })
    expect(JSON.stringify(invalid.value).includes('Schema selected only')).toBe(false)
    expect(invalid.value).toMatchObject({ selected:0,recovery:expect.stringContaining(request) })
    expect(JSON.stringify(invalid.value)).not.toContain('unrelated invented instruction')
    expect(calls).toEqual([])
    const selected=await ctx.tools.execute({ signal,callId:CallId('semantic-recovery'),name:'tool_search',agent,
      arguments:{ repair:name,intent:{ userQuote:request,action:'perform the requested correction' } } })
    expect(JSON.stringify(selected.value).includes('Schema selected only')).toBe(admitted)
    if(admitted)expect(selected.value).toMatchObject({ recovery:expect.stringContaining('before discovering another') })
    const result=await ctx.systemPrompt.assemble({ scope:agent,requestProvider:'phoenix-local',incomingUserText:request,
      localToolBudget:{ maxTools:100,maxSchemaChars:100_000 } })
    expect(result.tools.some(t=>t.name===name)).toBe(admitted)
    await ctx.tools.execute({ signal,callId:CallId('semantic-run'),name,agent,arguments:{} })
    expect(calls).toEqual(admitted?[name]:[])
    emitAgentEvent(ctx,agent,'agent/inbox/claimed',{ message:message('Cuéntame un chiste.',{ kind:'user' }),turn:2 })
    await ctx.tools.execute({ signal,callId:CallId('later-run'),name,agent,arguments:{} })
    expect(calls).toEqual(admitted?[name]:[])
  }finally{await ctx.fiber.dispose()}
})
it.each([{ request:'Que el empalme no se note y deja la toma anterior como está.',admitted:true },
  { request:'No hagas otro video todavía.',admitted:false }])('ordinary semantic search shares repair admission: $request',async({ request,admitted })=>{
  const { ctx,agent }=await mount()
  Object.assign(agent,{ options:{ provider:'phoenix-local' } })
  const name='local_video_generation',status='local_video_status'
  let calls=0
  ctx.tools.register({ ...tool(name),execute:async()=>{calls++;return 'fixture receipt'} })
  ctx.tools.register(tool(status))
  try{
    emitAgentEvent(ctx,agent,'agent/inbox/claimed',{ message:message(request,{ kind:'user' }),turn:1 })
    const search=await ctx.tools.execute({ signal,callId:CallId('media-both'),name:'tool_search',agent,arguments:{ names:[status,name] } })
    expect(JSON.stringify(search.value)).toContain('repair')
    const result=await ctx.tools.execute({ signal,callId:CallId('normal-semantic'),name:'tool_search',agent,arguments:{ names:[name],intent:{ userQuote:request,action:'perform the requested video correction' } } })
    expect(JSON.stringify(result.value).includes('Schema selected only')).toBe(admitted)
    await ctx.tools.execute({ signal,callId:CallId('normal-semantic-run'),name,agent,arguments:{} })
    expect(calls).toBe(admitted?1:0)
  }finally{await ctx.fiber.dispose()}
})
it('keeps the director directly callable for an immediate visual correction after a rejected plan', async () => {
  const name = 'local_video_generation'
  const adapter = new NavigationAdapter([
    { tool: { name, arguments: {} } }, { text: 'Revisa el plan' },
    { tool: { name, arguments: {} } }, { text: 'Corregido' },
    { tool: { name, arguments: {} } }, { text: 'Sin cambio' },
  ])
  const ctx = await mountAgentLoop(adapter)
  let calls = 0
  ctx.tools.register({ ...tool(name), execute: async () => {
    calls++
    if (calls === 1) throw Error('SINGULARITY_SHOT_LIMIT')
    return 'fixture receipt'
  } })
  for (const status of ['local_image_status', 'local_video_status']) ctx.tools.register(tool(status))
  const agent = ctx.agentLoop.create(SessionId('director-followup'), { provider: 'phoenix-local', model: 'navigation-test' })
  const run = async (text: string) => {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message(text, { kind: 'user' }))
    await idle
    expect(adapter.requests.length).toBeGreaterThan(0)
  }
  try {
    await run('Crea un video de 15 segundos de 2 tomas de Ken')
    await run('Ken es un muñeco sin cabello de color azul haslo tipo caricatura')
    expect(calls).toBe(2)
    expect(adapter.requests[2]?.tools).toEqual(adapter.requests[0]?.tools)
    await run('No generes otro video')
    expect(calls).toBe(2)
  } finally { await ctx.fiber.dispose() }
})

it('recovers the exact previously used native video capability from the model selection without keyword matching',async()=>{
  const name='local_video_generation'
  const adapter=new NavigationAdapter([
    { tool:{ name,arguments:{} } },{ text:'Video guardado' },
    { tool:{ name:'tool_search',arguments:{ query:name } } },{ tool:{ name,arguments:{} } },{ text:'Revisado' },
    { tool:{ name:'tool_search',arguments:{ query:name } } },{ text:'No solicitado ahora' },
  ])
  const ctx=await mountAgentLoop(adapter)
  let calls=0
  ctx.tools.register({ ...tool(name),execute:async()=>{calls++;return 'fixture receipt'} })
  const agent=ctx.agentLoop.create(SessionId('semantic-continuity-native-video'),{ provider:'phoenix-local',model:'navigation-test' })
  const run=async(text:string)=>{const idle=waitForIdle(ctx,agent);agent.followup(message(text,{ kind:'user' }));await idle}
  try{
    await run('Crea un video de prueba')
    await run('Deja la primera toma exactamente igual. En la segunda, que no se note el giro de cámara. Entrégame el corto completo ya arreglado, solo esa parte nueva.')
    expect(calls).toBe(2)
    await run('No hagas otro video todavía.')
    expect(calls).toBe(2)
  }finally{await ctx.fiber.dispose()}
})

it('directly dispatches retained native review with a negative generation clause and scoped last-cut repair, without discovering inspectors',async()=>{
  const review='Revisa de nuevo el mismo corto de 16 segundos usando el candidato guardado. No generes un video nuevo ni cambies el guion.'
  const repair='Corrige únicamente la última toma.'
  const ordinal='Repara únicamente la toma 4 del mismo video. Conserva las tomas 1 a 3 aprobadas y continúa el plan original hasta finalizarlo; no empieces otro video.'
  const adapter=new NavigationAdapter([{ text:'Revisado' },{ text:'Retoma' },{ text:'Toma reparada' },{ text:'Otro archivo' },{ text:'Sin cambio' }])
  const ctx=await mountAgentLoop(adapter),calls:unknown[]=[]
  ctx.tools.register({ ...tool('local_video_generation'),execute:async(args)=>{calls.push(args);return 'fixture retained candidate'} })
  const agent=ctx.agentLoop.create(SessionId('saved-local-video-review-focus'),{ provider:'phoenix-local',model:'navigation-test' })
  try{
    for(const text of [review,repair,ordinal,'Revisa el archivo de video externo','No corrijas la ultima toma']){
      const idle=waitForIdle(ctx,agent)
      agent.followup(message(text,{ kind:'user' }))
      await idle
    }
    expect(calls).toEqual([{},{},{ standaloneRepair:{ ordinal:4,direction:expect.any(String) } }])
    expect(JSON.stringify(adapter.requests[0]?.messages)).toContain('fixture retained candidate')
    expect(JSON.stringify(adapter.requests[1]?.messages)).toContain('fixture retained candidate')
    expect(JSON.stringify(adapter.requests[2]?.messages)).toContain('fixture retained candidate')
    expect(adapter.requests[3]?.tools?.map(t=>t.name)).toContain('tool_search')
    expect(adapter.requests[4]?.tools?.map(t=>t.name)).not.toContain('local_video_generation')
  }finally{await ctx.fiber.dispose()}
})

it('native saved-candidate receipt leaves a final answer-only step, not redundant tool discovery',async()=>{
  const review='Revisa el mismo corto guardado sin generar otro video.'
  const adapter=new NavigationAdapter([{ text:'Informe final' },{ text:'Nueva consulta' }])
  const ctx=await mountAgentLoop(adapter),calls:unknown[]=[]
  const name='local_video_generation'
  ctx.tools.register({ ...tool(name),output:{
    schema:{ type:'object',required:['reviewComplete'],properties:{ reviewComplete:{ type:'boolean',const:true } } },
    render:()=>[{ type:'text',text:'Informe nativo: area pendiente en empalme.' }],
  },execute:async(args)=>{calls.push(args);return { reviewComplete:true }} })
  const agent=ctx.agentLoop.create(SessionId('native-review-complete'),{ provider:'phoenix-local',model:'navigation-test' })
  try{
    const idle=waitForIdle(ctx,agent)
    agent.followup(message(review,{ kind:'user' }))
    await idle
    expect(calls).toEqual([{}])
    expect(adapter.requests[0]?.tools??[]).toHaveLength(0)
    expect(adapter.requests[0]?.system).toContain('areas pendientes')
    const later=waitForIdle(ctx,agent)
    agent.followup(message('Consulta otro archivo de video',{ kind:'user' }))
    await later
    expect(adapter.requests[1]?.tools?.map(t=>t.name)).toContain('tool_search')
  }finally{await ctx.fiber.dispose()}
})


it('keeps the native media capability executable across repeated low-budget local requests without paid fallback',async()=>{
  const { ctx,agent }=await mount()
  await ctx.plugin(SessionStore)
  Object.assign(agent,{ options:{ provider:'phoenix-local' },session:ctx.sessions.create() })
  const calls:string[]=[]
  const video='local_video_generation',image='image_generation'
  const paid='mcp__heygen__create_video',paidImage='mcp__canva__generate_image'
  for(const name of [video,image,paid,paidImage,'local_image_status','local_video_status']){
    ctx.tools.register({ ...tool(name),execute:async()=>{calls.push(name);return 'local receipt'} })
  }
  // A long existing conversation does not become the latest request when the
  // active human message is compacted out of the model-facing assembly input.
  for(let i=0;i<550;i++){
    agent.session.append('user/message',message('Previous unrelated turn '+String(i),{ kind:'user' }),{ surfaceOp:'append' })
  }
  try{
    const budget={ maxTools:1,maxSchemaChars:1 }
    for(const [index,request,name,alternative] of [
      [1,'Haz una sola toma continua de 15 segundos con una conversación entre dos personajes',video,paid],
      [2,'Crea una imagen de la protagonista de esa escena',image,paidImage],
    ] as const){
      emitAgentEvent(ctx,agent,'agent/inbox/claimed',{ message:message(request,{ kind:'user' }),turn:index })
      for(let revision=0;revision<8;revision++){
        const offer=await ctx.systemPrompt.assemble({ scope:agent,requestProvider:'phoenix-local',localToolBudget:budget })
        expect(offer.tools.map(t=>t.name)).toContain(name)
        expect(offer.tools.map(t=>t.name)).not.toContain(alternative)
      }
      const search=await ctx.tools.execute({
        signal,callId:CallId('native-keep-'+String(index)),name:'tool_search',agent,arguments:{ names:[name] },
      })
      // Image-first can hide the discovery gateway; its direct native schema
      // is already present and must remain callable.
      if(name===video)expect(JSON.stringify(search.value)).toContain(name)
      const denied=await ctx.tools.execute({
        signal,callId:CallId('paid-denied-'+String(index)),name:alternative,agent,arguments:{},
      })
      expect(denied.isError).toBe(true)
      const result=await ctx.tools.execute({ signal,callId:CallId('native-run-'+String(index)),name,agent,arguments:{} })
      expect(result.isError).toBe(false)
    }
    expect(calls).toEqual([video,image])
  }finally{await ctx.fiber.dispose()}
})

it('keeps exact original H3 reference reader reachable in natural video production without adding a write capability', async()=>{
  const { ctx,agent }=await mount()
  const local=Object.assign(agent,{ options:{ provider:'phoenix-local' } })
  for(const name of ['local_video_generation','local_video_status','local_h3_reference_read','local_h3_visual_catalog'])ctx.tools.register(tool(name))
  const result=await ctx.systemPrompt.assemble({ scope:local,requestProvider:'phoenix-local',incomingUserText:'Haz una sola toma continua de 15 segundos en video con una conversacion entre dos personajes',localToolBudget:{ maxTools:100,maxSchemaChars:100_000 } })
  expect(result.tools.map(t=>t.name)).toEqual(expect.arrayContaining(['local_video_generation','local_h3_reference_read','local_h3_visual_catalog']))
  const search=await ctx.tools.execute({ signal,callId:CallId('h3-reference'),name:'tool_search',agent:local,arguments:{ query:'local_h3_reference_read',limit:1 } })
  expect(JSON.stringify(search.value)).toContain('local_h3_reference_read')
})


it('offers the authorized native-media inspector on audiovisual review without offering generation',async()=>{
  const { ctx,agent }=await mount()
  const local=Object.assign(agent,{ options:{ provider:'phoenix-local' } })
  const inspect='mcp__chrome__video_media_inspect'
  ctx.tools.register(tool(inspect));ctx.tools.register(tool('local_video_generation'))
  const result=await ctx.systemPrompt.assemble({ scope:local,requestProvider:'phoenix-local',incomingUserText:'Inspecciona el audio y fotogramas del video mp4 que ya generaste',localToolBudget:{ maxTools:100,maxSchemaChars:100_000 } })
  expect(result.tools.map(t=>t.name)).toContain(inspect)
  expect(result.tools.map(t=>t.name)).not.toContain('local_video_generation')
  const verdict=await ctx.tools.execute({ signal,callId:CallId('actual-inspect-offered'),name:inspect,agent:local,arguments:{} })
  expect(verdict.isError).toBe(false)
})


it('offers exact local expert schemas up front under a small catalog and does not substitute video for music',async()=>{
  const { ctx,agent }=await mount()
  try{
    for(const name of ['local_expert_status','local_medical_expert','local_ecg_expert','local_ecg_image_expert','local_anatomy_segmentation','local_music_generation','local_video_generation'])ctx.tools.register(tool(name))
    const local=Object.assign(agent,{ options:{ provider:'phoenix-local' } })
    const assemble=(text:string)=>ctx.systemPrompt.assemble({ scope:local,requestProvider:'phoenix-local',incomingUserText:text,
      localToolBudget:{ maxTools:2,maxSchemaChars:800 } })
    const music=(await assemble('Crea una pista musical original para mi video')).tools.map(t=>t.name)
    expect(music).toContain('local_music_generation')
    expect(music).not.toContain('local_video_generation')
    expect((await assemble('Analiza esta radiografia')).tools.map(t=>t.name)).not.toContain('local_medical_expert')
    expect((await assemble('Analiza esta señal digital de ECG')).tools.map(t=>t.name)).toContain('local_ecg_expert')
    expect((await assemble('Segmenta esta TC')).tools.map(t=>t.name)).toContain('local_anatomy_segmentation')
    expect((await assemble('Hola')).tools.map(t=>t.name)).not.toContain('local_music_generation')
  }finally{await ctx.fiber.dispose()}
})


it('never reoffers retired MedGemma even when a stale schema remains registered',async()=>{
  const { ctx,agent }=await mount()
  try{
    for(const name of ['local_medical_expert','local_ecg_expert','local_ecg_image_expert','local_anatomy_segmentation','local_expert_status','image_generation'])ctx.tools.register(tool(name))
    const local=Object.assign(agent,{ options:{ provider:'phoenix-local' } })
    const image={ type:'image',attachment:{ attachmentId:'current-image',mediaType:'image/webp',bytes:500,width:64,height:64 } }
    const claim=async(text:string,turn:number,attachment?:unknown)=>{
      const msg=createUserMessage({ source:{ kind:'user' },content:[{ type:'text',text },...(attachment?[attachment as never]:[])] })
      emitAgentEvent(ctx,local,'agent/inbox/claimed',{ message:msg,turn })
      return (await ctx.systemPrompt.assemble({ scope:local,requestProvider:'phoenix-local',incomingUserText:text,localToolBudget:{ maxTools:2,maxSchemaChars:800 } })).tools.map(t=>t.name)
    }
    const generic=await claim('Que ves aqui?',1,image)
    expect(generic).not.toContain('local_medical_expert')
    expect(generic).toContain('local_ecg_image_expert')
    expect(await claim('Hola',2)).not.toContain('local_medical_expert')
    expect(await claim('Que significa hemoglobina 10 g/dL?',3)).not.toContain('local_medical_expert')
    expect(await claim('Que es MedGemma?',4)).not.toContain('local_medical_expert')
    expect(await claim('Crea una imagen de un medico',5,image)).not.toContain('local_medical_expert')
    expect(await claim('No analices esta imagen',6,image)).not.toContain('local_medical_expert')
    const ecg=await claim('Analiza este EKG',7,image)
    expect(ecg).toContain('local_ecg_image_expert')
    expect(ecg).not.toContain('local_ecg_expert')
    expect(await claim('Crea una imagen de un medico',8,image)).not.toContain('local_ecg_image_expert')
    expect(await claim('No analices esta imagen',9,image)).not.toContain('local_ecg_image_expert')
  }finally{await ctx.fiber.dispose()}
})

it.each([
  ['Comprueba si existe Vera-720p-v9.mp4 y dime su tamaño exacto en bytes.', true],
  ['Check the size of report.csv', true],
  ['Check the size of https://example.org/a.mp4', false],
  ['Gracias por el reporte.', false],
] as const)('selects file metadata without a discovery round trip for %s',async (text,expected)=>{
  const adapter=new NavigationAdapter([{ text:'Done.' }])
  const ctx=await mountAgentLoop(adapter)
  ctx.tools.register(tool('fs_status'))
  const agent=ctx.agentLoop.create(SessionId('first-stat'),{ provider:'phoenix-local',model:'navigation-test' })
  try {
    const idle=waitForIdle(ctx,agent)
    agent.followup(message(text,{ kind:'user' }))
    await idle
    expect(adapter.requests[0]?.tools?.some(item=>item.name==='fs_status')).toBe(expected)
  } finally { await ctx.fiber.dispose() }
})

it.each([
  ['Revisa el CSV local C:\\Temp\\ventas.csv y dime el total. No modifiques nada.', true],
  ['¿Puedes analizar el documento /tmp/report.txt?', true],
  ['Please summarize ./samples/annual report.md', true],
  ['Review https://example.org/report.csv', false],
  ['No revises C:\\Temp\\ventas.csv', false],
  ['Analiza el problema sin abrir /tmp/private.txt', false],
  ['Revisa el diseño de example.com', false],
] as const)('seeds only an authorized local reader for document analysis: %s', async (text, expected) => {
  const adapter = new NavigationAdapter([{ text: 'Done.' }])
  const ctx = await mountAgentLoop(adapter)
  for (const name of ['read', 'pwsh', 'mcp__supabase__run_notebook']) ctx.tools.register(tool(name))
  const agent = ctx.agentLoop.create(SessionId('local-analysis'), { provider: 'phoenix-local', model: 'navigation-test' })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message(text, { kind: 'user' }))
    await idle
    const names = adapter.requests[0]?.tools?.map(item => item.name) ?? []
    expect(names.includes('read')).toBe(expected)
    expect(names).not.toContain('mcp__supabase__run_notebook')
    expect(names).not.toContain('pwsh')
  } finally { await ctx.fiber.dispose() }
})

it('offers a complete authorized no-overwrite file workflow on the first step', async () => {
  const adapter = new NavigationAdapter([{ text: 'Done.' }])
  const ctx = await mountAgentLoop(adapter)
  const names = ['fs_status', 'write', 'read']
  for (const name of names) ctx.tools.register(tool(name))
  const agent = ctx.agentLoop.create(SessionId('file-workflow'), { provider: 'phoenix-local', model: 'navigation-test' })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message('Guarda el total en resultado.json sin sobrescribir y verifica.', { kind: 'user' }))
    await idle
    expect(adapter.requests[0]?.tools?.map(item => item.name)).toEqual(expect.arrayContaining(names))
  } finally { await ctx.fiber.dispose() }
})

it.each([
  ['busca en Gmail', 'gmail_send', 'gmail_search'],
  ['lista los eventos del calendario', 'calendar_delete_event', 'calendar_list_events'],
  ['leer hoja de calculo', 'spreadsheet_edit', 'spreadsheet_read'],
  ['estado de la impresora', 'printer_reset', 'printer_status'],
  ['buscar facturas en acme', 'mcp__acme__delete_invoice', 'mcp__acme__search_invoices'],
  ['atlas list projects', 'mcp__atlas__delete_project', 'mcp__atlas__list_projects'],
  ['listar proyectos de atlas', 'mcp__atlas__delete_project', 'mcp__atlas__list_projects'],
  ['inspect somenewservice', 'somenewservice_update', 'somenewservice_inspect'],
] as const)('matches operation and service in the admitted registry: %s', async (query, other, expected) => {
  const { ctx, agent } = await mount()
  Object.assign(agent, { options: { provider: 'phoenix-local' } })
  for (const name of [other, expected]) ctx.tools.register(tool(name))
  const result = await ctx.tools.execute({ signal, callId: CallId('operation-search'), name: 'tool_search', agent,
    arguments: { query, limit: 1 } })
  expect(result).toMatchObject({ isError: false, value: { selected: 1, tools: [{ name: expected }] } })
})

it.each([
  ['Lista proyectos de Atlas', true],
  ['No listes nada. No listar proyectos de Atlas', false],
  ['Explica cómo listar proyectos de Atlas', false],
  ['Lista proyectos de Atlas y elimina uno', false],
] as const)('offers an unambiguous new MCP read on step one without executing: %s', async (request, expected) => {
  const { ctx, agent } = await mount()
  Object.assign(agent, { options: { provider: 'phoenix-local' } })
  for (const name of ['mcp__atlas__list_projects', 'mcp__atlas__delete_project']) ctx.tools.register(tool(name))
  const assembly = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: request })
  const names = assembly.tools.map(item => item.name)
  expect(names.includes('mcp__atlas__list_projects')).toBe(expected)
  expect(names).not.toContain('mcp__atlas__delete_project')
})

it('resolves late catalog entries and leaves ambiguous MCP reads to discovery', async () => {
  const { ctx, agent } = await mount()
  Object.assign(agent, { options: { provider: 'phoenix-local' } })
  for (let i = 0; i < 500; i++) {
    ctx.tools.register(tool('mcp__vendor' + String(i) + '__delete_project'))
    ctx.tools.register(tool('mcp__vendor' + String(i) + '__list_projects'))
  }
  const ambiguous = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: 'Lista proyectos' })
  expect(ambiguous.tools.some(item => item.name.startsWith('mcp__vendor'))).toBe(false)
  for (const vendor of [499, 312, 40, 218, 78]) {
    const result = await ctx.tools.execute({ signal, callId: CallId('lookup-' + String(vendor)), name: 'tool_search', agent,
      arguments: { query: 'Lista proyectos de vendor' + String(vendor), limit: 1 } })
    expect(result).toMatchObject({ value: { tools: [{ name: 'mcp__vendor' + String(vendor) + '__list_projects' }] } })
  }
})

it('distinguishes Phoenix schedules from team tasks while respecting output privacy', async () => {
  const { ctx, agent } = await mount()
  Object.assign(agent, { options: { provider: 'phoenix-local' } })
  for (const name of ['team_task_list', 'phoenix_task_list']) ctx.tools.register(tool(name))
  const assembly = await ctx.systemPrompt.assemble({ scope: agent,
    incomingUserText: 'Lista las tareas programadas de PHOENIX, sin nombres ni detalles.' })
  const offered = assembly.tools.map(item => item.name)
  expect(offered).toContain('phoenix_task_list')
  expect(offered).not.toContain('team_task_list')
})

describe('Native game artwork capability', () => {
  it.each([
    ['Crea un juego de plataformas SNES en Godot con sprites originales y tilesets detallados.', true],
    ['Repara el juego en Godot: mejora el arte, personajes y escenografía de calidad consola.', true],
    ['Build a platform game with detailed original character sprites and parallax backgrounds.', true],
    ['Crea un juego de Pong en Godot.', false],
    ['Crea un juego de plataformas sin imágenes, solo geometría.', false],
    ['Crea un juego de plataformas con sprites ya existentes, no generes imágenes.', false],
    ['No crees un videojuego ni sprites; explica Godot.', false],
    ['Explica cómo crear sprites para un juego en Godot.', false],
  ] as const)('presents authorized native art only for concrete representational game work: %s', async (request, expected) => {
    const { ctx, agent } = await mount()
    Object.assign(agent, { options: { provider: 'phoenix-local' } })
    let executions = 0
    for (const name of ['skill', 'phoenix_game', 'pwsh', 'write', 'image_generation']) {
      ctx.tools.register({ ...tool(name), execute: async () => { executions++; return 'ran' } })
    }
    try {
      const initial = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: request })
      expect(initial.tools.map(item => item.name).includes('image_generation')).toBe(expected)
      const assembly = await ctx.systemPrompt.assemble({
        scope: agent, incomingUserText: request, localToolBudget: { maxTools: 16, maxSchemaChars: 20000 },
      })
      expect(assembly.tools.map(item => item.name).includes('image_generation')).toBe(expected)
      expect(executions).toBe(0)
      if (expected) expect(assembly.tools.map(item => item.name)).toContain('phoenix_game')
    } finally { await ctx.fiber.dispose() }
  })
})

it('keeps a new Python calculation independent of an earlier video mission in the actual agent loop', async () => {
  const adapter = new NavigationAdapter([{ text: 'Done.' }, { text: 'Done.' }])
  const ctx = await mountAgentLoop(adapter)
  for (const name of ['pwsh', 'local_video_generation', 'local_video_status', 'local_h3_reference_read', 'local_h3_visual_catalog']) {
    ctx.tools.register(tool(name))
  }
  const agent = ctx.agentLoop.create(SessionId('python-after-video'), { provider: 'phoenix-local', model: 'navigation-test' })
  try {
    let idle = waitForIdle(ctx, agent)
    agent.followup(message('Crea un video de una escena de 5 segundos.', { kind: 'user' }))
    await idle
    idle = waitForIdle(ctx, agent)
    agent.followup(message('Resuelve el problema matemático. El supremo se toma sobre funciones integrables. '
      + 'Puedes usar cálculo local en Python, pero no busques la solución en internet.', { kind: 'user' }))
    await idle
    const tools = adapter.requests.at(-1)?.tools?.map(t => t.name)
    expect(tools).toContain('pwsh')
    expect(tools).not.toContain('local_video_generation')
    expect(tools).not.toContain('local_h3_reference_read')
  } finally { await ctx.fiber.dispose() }
})

it('does not expose a shell excluded by the current agent scope for local Python work', async () => {
  const adapter = new NavigationAdapter([{ text: 'Done.' }])
  const ctx = await mountAgentLoop(adapter)
  ctx.tools.register(tool('pwsh'))
  const agent = ctx.agentLoop.create(SessionId('python-restricted'), { provider: 'phoenix-local', model: 'navigation-test' })
  const dispose = agent.ctx.tools.restrict({ deny: ['pwsh'] })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message('Calcula el resultado usando Python local.', { kind: 'user' }))
    await idle
    expect(adapter.requests.at(-1)?.tools?.map(t => t.name)).not.toContain('pwsh')
  } finally { dispose(); await ctx.fiber.dispose() }
})

it('normalizes misplaced local discovery fields inside intent without selecting unrelated tools', async () => {
  const { ctx, agent } = await mount()
  Object.assign(agent, { options: { provider: 'phoenix-local' } })
  let runs = 0
  ctx.tools.register({ ...tool('phoenix_visualize'), execute: async () => { runs++; return 'chart' } })
  ctx.tools.register(tool('phoenix_network_intelligence', 'Network diagnostics'))
  ctx.tools.register(tool('image_generation'))
  emitAgentEvent(ctx, agent, 'agent/inbox/claimed', { message: message('Crea un gráfico de ejemplo', { kind: 'user' }), turn: 1 })
  const search = (id:string, args:unknown) => ctx.tools.execute({
    signal,callId:CallId(id),name:'tool_search',agent,arguments:args,
  })
  const found=await search('nested-names',{ intent:{ action:'Crear un gráfico',names:['phoenix_visualize'],query:'grafico chart' },limit:5 })
  expect(found.value).toMatchObject({ matched:1,selected:1,tools:[expect.objectContaining({ name:'phoenix_visualize' })] })
  expect((await search('nested-repair',{ intent:{ action:'Crear un gráfico',names:['phoenix_visualize'],repair:'phoenix_visualize',query:'phoenix_visualize' } })).value)
    .toMatchObject({ selected:1,tools:[expect.objectContaining({ name:'phoenix_visualize' })] })
  expect((await search('nested-unauthorized-media',{ intent:{ action:'Generate image',names:['image_generation'],repair:'image_generation' } })).value)
    .toMatchObject({ selected:0 })
  expect(runs).toBe(0)
})

it.each([
  ['y una imagen créala',true],
  ['y una imagen no la crees',false],
])('recognizes an explicit object-first Spanish image request without trusting nested intent: %s',async(userText,admitted)=>{
  const { ctx,agent }=await mount()
  Object.assign(agent,{ options:{ provider:'phoenix-local' } })
  ctx.tools.register(tool('image_generation'))
  ctx.tools.register(tool('phoenix_network_intelligence'))
  emitAgentEvent(ctx,agent,'agent/inbox/claimed',{ message:message(userText,{ kind:'user' }),turn:1 })
  const result=await ctx.tools.execute({ signal,callId:CallId('object-first'),name:'tool_search',agent,
    arguments:{ intent:{ action:'Generar imagen',names:['image_generation'],query:'image_generation' } } })
  const options=await ctx.systemPrompt.assemble({ scope:agent,requestProvider:'phoenix-local' })
  expect(options.tools.map(t=>t.name).includes('image_generation')).toBe(admitted)
  if(!admitted)expect(result.value).toMatchObject({ selected:0 })
})

it.each([
  ['Abre directamente en el visor web nativo de PHOENIX el archivo local ya terminado Web-QA/Bruma-Cafe.html. Quiero comprobar si es legible para agentes de IA. No consultes internet ni generes imágenes nuevas.', true, false],
  ['Abre Web-QA/Bruma-Cafe.html en el visor local sin usar internet.', true, false],
  ['Previsualiza el archivo local index.html.', true, false],
  ['Abre el archivo local index.html en PHOENIX, no abras el navegador.', true, false],
  ['Abre index.html en el visor local y no muestres el código fuente.', true, false],
  ['Abre index.html, pero no lo previsualices.', false, false],
  ['Comprueba la legibilidad para agentes del HTML local index.html.', true, false],
  ['Preview the local file Web-QA/Bruma-Cafe.html in PHOENIX. Do not search online.', true, false],
  ['No abras el archivo local index.html en el visor.', false, false],
  ['Explícame cómo abrir el archivo local index.html en el visor.', false, false],
  ['Lee el código fuente de index.html, no abras una vista previa.', false, false],
  ['Abre https://example.invalid/index.html en el navegador.', false, true],
] as const)('offers the native local website viewer rather than public web navigation: %s', async (text, preview, remote) => {
  const adapter = new NavigationAdapter([{ text: 'Done.' }])
  const ctx = await mountAgentLoop(adapter)
  for (const name of ['phoenix_website_preview', 'phoenix_canvas', 'web_search', 'web_fetch',
    'mcp__phoenix_browser__navigate', 'mcp__phoenix_browser__read_page', 'read', 'write', 'glob']) ctx.tools.register(tool(name))
  const agent = ctx.agentLoop.create(SessionId('local-website-preview'), { provider: 'phoenix-local', model: 'navigation-test' })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message(text, { kind: 'user' }))
    await idle
    const names = adapter.requests[0]?.tools?.map(item => item.name) ?? []
    expect(names.includes('phoenix_website_preview')).toBe(preview)
    if (preview) {
      expect(names).not.toContain('web_search')
      expect(names).not.toContain('web_fetch')
      expect(names).not.toContain('mcp__phoenix_browser__navigate')
      expect(names).not.toContain('phoenix_canvas')
      expect(names).not.toContain('write')
    }
    if (remote) expect(names).toContain('mcp__phoenix_browser__navigate')
  } finally { await ctx.fiber.dispose() }
})

it('does not restore a revoked local website preview or replace it with public navigation', async () => {
  const adapter = new NavigationAdapter([{ text: 'Done.' }])
  const ctx = await mountAgentLoop(adapter)
  for (const name of ['phoenix_website_preview', 'web_search', 'web_fetch', 'mcp__phoenix_browser__navigate']) ctx.tools.register(tool(name))
  const agent = ctx.agentLoop.create(SessionId('local-website-preview-scope'), { provider: 'phoenix-local', model: 'navigation-test' })
  const disposeRestriction = agent.ctx.tools.restrict({ deny: ['phoenix_website_preview'] })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message('Abre el archivo local index.html en el visor de PHOENIX, no uses internet.', { kind: 'user' }))
    await idle
    const names = adapter.requests[0]?.tools?.map(item => item.name) ?? []
    for (const name of ['phoenix_website_preview', 'web_search', 'web_fetch', 'mcp__phoenix_browser__navigate']) expect(names).not.toContain(name)
  } finally { disposeRestriction(); await ctx.fiber.dispose() }
})

it.each([
  ['Crea un simulador con controles para cambiar parámetros.', true],
  ['Explícame la energía con una demostración interactiva.', true],
  ['Build an interactive finance simulator with editable assumptions.', true],
  ['¿Qué es un simulador?', false],
  ['Haz un gráfico interactivo de ventas.', false],
  ['Crea un flujograma con ramas.', false],
  ['Crea una calculadora pero solo código.', false],
  ['No crees una interfaz interactiva.', false],
] as const)('offers only the scoped mini-app schema for a real interactive request: %s', async (text, interactive) => {
  const adapter = new NavigationAdapter([{ text: 'Done.' }])
  const ctx = await mountAgentLoop(adapter)
  for (const name of ['phoenix_canvas', 'phoenix_website_preview', 'phoenix_visualize', 'read', 'write', 'pwsh']) {
    ctx.tools.register(tool(name))
  }
  const agent = ctx.agentLoop.create(SessionId('local-interactive-mini-app'), { provider: 'phoenix-local', model: 'navigation-test' })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message(text, { kind: 'user' }))
    await idle
    const names = adapter.requests[0]?.tools?.map(item => item.name) ?? []
    expect(names.includes('phoenix_canvas')).toBe(interactive)
    if (interactive) {
      for (const name of ['phoenix_website_preview', 'phoenix_visualize', 'read', 'write', 'pwsh']) expect(names).not.toContain(name)
    }
    expect(agent.session.events.filter(event => event.type === 'tool/call')).toHaveLength(0)
  } finally { await ctx.fiber.dispose() }
})

it('keeps a genuine native conversion request out of HTML tools even with a full local catalog', async () => {
  const request = 'Crea una interfaz inteligente interactiva dentro del chat, no una p\u00e1gina HTML ni una respuesta de texto. Quiero convertir longitudes de metros a kil\u00f3metros y cent\u00edmetros en tiempo real. Control deslizante de 0 a 250 metros, paso 1, inicial 10 metros, reiniciar y mostrar los resultados de forma exacta, no redondeada. Debe seguir funcionando sin conexi\u00f3n y sin otra llamada al modelo al mover el control. Datos ficticios. Usa los componentes nativos del chat.'
  let fullCatalogError: unknown
  const nativeBlock = ['```generative-ui', JSON.stringify({
    component: 'smart_form', version: 1,
    props: {
      id: 'longitudes', title: 'Conversor de longitudes', kind: 'calculator',
      fields: [{ id: 'metros', label: 'Metros', type: 'range', unit: 'm' }],
      unitConversion: {
        version: 1, domain: { min: '0', max: '250', step: '1', default: '10' },
        outputs: [
          { id: 'km', label: 'Kilómetros', unit: 'km', display: { mode: 'exact_decimal' } },
          { id: 'cm', label: 'Centímetros', unit: 'cm', display: { mode: 'exact_decimal' } },
        ],
      },
    },
  }), '```'].join('\n')
  const adapter = new NavigationAdapter([{ text: nativeBlock, before: async () => {
    try {
      await checkFullCatalog()
    } catch (error) { fullCatalogError = error }
  } }])
  const ctx = await mountAgentLoop(adapter)
  for (const name of ['phoenix_canvas', 'phoenix_website_preview', 'read', 'write']) ctx.tools.register(tool(name))
  const agent = ctx.agentLoop.create(SessionId('native-length-form-routing'), { provider: 'phoenix-local', model: 'navigation-test' })
  const checkFullCatalog = async () => {
    const assembly = await ctx.systemPrompt.assemble({ scope: agent, requestProvider: 'phoenix-local',
      incomingUserText: request, localToolBudget: { maxTools: 100, maxSchemaChars: 100_000 } })
    const names = assembly.tools.map(item => item.name)
    expect(names).not.toContain('phoenix_canvas')
    expect(names).not.toContain('phoenix_website_preview')
    expect(ctx.tools.get('phoenix_canvas', agent)).toBeDefined()
    expect(ctx.tools.isCurrentNativeLengthFormClaim(agent, request, 'phoenix-local')).toBe(true)
    expect(ctx.tools.isCurrentNativeLengthFormClaim(agent, 'different request', 'phoenix-local')).toBe(false)
  }
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message(request, { kind: 'user' }))
    await idle
    expect(fullCatalogError).toBeUndefined()
    expect(adapter.requests).toHaveLength(1)
    expect(adapter.requests[0]?.system).toContain('props.unitConversion')
    expect(adapter.requests[0]?.system).toContain('do not call phoenix_canvas')
    expect(ctx.tools.isCurrentNativeLengthFormClaim(agent, request, 'phoenix-local')).toBe(false)
    expect(adapter.requests[0]?.tools?.map(item => item.name)).not.toContain('phoenix_canvas')
    expect(agent.session.events.filter(event => event.type === 'tool/call')).toHaveLength(0)
    const ordinary = await ctx.systemPrompt.assemble({ scope: agent, requestProvider: 'phoenix-local',
      incomingUserText: 'Crea un simulador de pendulo interactivo.', localToolBudget: { maxTools: 100, maxSchemaChars: 100_000 } })
    expect(ordinary.tools.map(item => item.name)).toContain('phoenix_canvas')
  } finally { await ctx.fiber.dispose() }
})

it('never offers a hidden mini-app tool or executes a substitute', async () => {
  const adapter = new NavigationAdapter([{ text: 'Done.' }])
  const ctx = await mountAgentLoop(adapter)
  for (const name of ['phoenix_canvas', 'phoenix_website_preview', 'write']) ctx.tools.register(tool(name))
  const agent = ctx.agentLoop.create(SessionId('local-interactive-scope'), { provider: 'phoenix-local', model: 'navigation-test' })
  const disposeRestriction = agent.ctx.tools.restrict({ deny: ['phoenix_canvas'] })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message('Crea una interfaz con controles interactivos para explorar valores.', { kind: 'user' }))
    await idle
    const names = adapter.requests[0]?.tools?.map(item => item.name) ?? []
    expect(names).not.toContain('phoenix_canvas')
    expect(names).not.toContain('phoenix_website_preview')
    expect(agent.session.events.filter(event => event.type === 'tool/call')).toHaveLength(0)
  } finally { disposeRestriction(); await ctx.fiber.dispose() }
})

it.each([
  ['Activa la autonomía de Finix 24/7 para trabajar por iniciativa propia.', ['phoenix_finix_autonomy'], ['gmail_send','pwsh']],
  ['Ajusta la tarea autónoma de Finix y prioriza mis archivos.', ['phoenix_finix_autonomy'], ['gmail_send','write']],
  ['No actives la autonomía 24/7.', [], ['phoenix_finix_autonomy']],
  ['Lista mis iniciativas autónomas de Finix.', ['phoenix_finix_autonomy'], ['gmail_send', 'pwsh']],
  ['Crea una nueva iniciativa autónoma de Finix llamada Investigación.', ['phoenix_finix_autonomy'], ['gmail_send', 'write']],
  ['Cancela la iniciativa autónoma de Finix llamada Investigación.', ['phoenix_finix_autonomy'], ['gmail_send', 'write']],
  ['Crea un portafolio de trabajo autónomo para Finix.', ['phoenix_finix_autonomy'], ['gmail_send', 'pwsh']],
  ['Create an autonomous work portfolio for Finix.', ['phoenix_finix_autonomy'], ['gmail_send', 'pwsh']],
  ['No crees un portafolio de trabajo autónomo.', [], ['phoenix_finix_autonomy']],
  ['Explica cómo crear un portafolio de trabajo autónomo.', [], ['phoenix_finix_autonomy']],
  ['Crea un portafolio de inversiones.', [], ['phoenix_finix_autonomy']],
  ['List Finix autonomous initiatives.', ['phoenix_finix_autonomy'], ['gmail_send', 'pwsh']],
  ['No canceles la iniciativa autónoma de Finix.', [], ['phoenix_finix_autonomy']],
  ['Lista autos autónomos existentes.', [], ['phoenix_finix_autonomy']],
  ['Puedes revisar si Bestia está reproduciendo algo y silenciar mis bocinas?', ['phoenix_audio_control'], ['pwsh','computer','gmail_send']],
  ['Revisa cuáles dispositivos están conectados al router de mi casa.', ['phoenix_network_intelligence'], ['pwsh','computer','gmail_send']],
  ['No silencies mis bocinas.', [], ['phoenix_audio_control']],
  ['Explícame cómo reiniciar mi router.', [], ['phoenix_network_intelligence']],
  ['Revisa mi correo y mi calendario de mañana.', ['gmail_search','google_calendar_list_events'], ['gmail_send','google_calendar_create_event']],
  ['Revisa mi correo y silencia mis bocinas.', ['gmail_search','phoenix_audio_control'], ['gmail_send','pwsh']],
  ['Revisa mi correo y revisa mi calendario de manana.', ['gmail_search','google_calendar_list_events'], ['gmail_send','google_calendar_create_event']],
  ['Busca una foto en Descargas y crea una hoja Excel.', ['glob','phoenix_office_create'], ['gmail_send','pwsh']],
  ['Revisa mi correo y busca a Juan en mis contactos.', ['gmail_search','google_contacts_search'], ['gmail_send']],
  ['Revisa mi correo y crea un archivo notas.txt.', ['gmail_search','fs_status'], ['gmail_send','pwsh']],
  ['Revisa mi correo pero no revises mi calendario.', ['gmail_search'], ['google_calendar_list_events','gmail_send']],
  ['Verifica mi correo y dime qué mensajes nuevos tengo.', ['gmail_search', 'gmail_read'], ['gmail_send', 'computer', 'web_search']],
  ['Búscame una foto que tengo en la carpeta Descargas.', ['glob', 'read_image'], ['image_generation', 'computer', 'web_search']],
  ['Ve a mi computadora y créame un archivo llamado notas.txt.', ['fs_status', 'write', 'read'], ['computer', 'pwsh', 'gmail_send']],
  ['Revisa mi calendario de mañana.', ['google_calendar_list_events'], ['google_calendar_create_event', 'gmail_send']],
  ['Búscame el informe en Google Drive.', ['google_drive_search'], ['glob', 'write', 'gmail_send']],
  ['Avisame cuando llegue un correo nuevo a mi Gmail.', ['phoenix_gmail_watch_create','phoenix_gmail_watch_status'], ['gmail_send']],
  ['Avisame cuando aparezca el archivo informe.pdf en mi carpeta.', ['phoenix_local_file_watch_create','phoenix_local_file_watch_status'], ['gmail_send','write']],
  ['Recuerdame mañana enviar el correo con el informe.', ['phoenix_reminder_create'], ['gmail_send','gmail_search','phoenix_office_create']],
  ['Recuérdame mañana llevar las llaves.', ['phoenix_reminder_create'], ['write']],
  ['Recuérdame cuando llegue un correo nuevo.', ['phoenix_gmail_watch_create'], ['phoenix_reminder_create','gmail_send']],
  ['Recuérdame cuando cambie el archivo informe.pdf.', ['phoenix_local_file_watch_create'], ['phoenix_reminder_create']],
  ['Recuérdame cuando baje el precio del café.', ['phoenix_watch_create'], ['phoenix_reminder_create']],
  ['Recuérdame cuando sean las 9 mañana.', ['phoenix_reminder_create'], ['phoenix_watch_create']],
  ['No me recuerdes enviar el correo.', [], ['phoenix_reminder_create','gmail_send']],
  ['Revisa el estado de los avisos locales de archivos en esta conversación.', ['phoenix_local_file_watch_status'], ['phoenix_local_file_watch_create','write']],
  ['Revisa los avisos activos de Gmail.', ['phoenix_gmail_watch_status'], ['phoenix_gmail_watch_create','gmail_send','gmail_search']],
  ['No me avises cuando cambie el archivo informe.pdf.', [], ['phoenix_local_file_watch_create','write']],
  ['Cuando reciba un correo nuevo, prepara un borrador.', ['phoenix_gmail_watch_create'], ['gmail_send']],
  ['No me avises cuando llegue correo.', [], ['phoenix_gmail_watch_create','gmail_send']],
  ['No revises mi correo.', [], ['gmail_search', 'gmail_read', 'gmail_send']],
  ['Explícame cómo revisar mi correo.', [], ['gmail_search', 'gmail_read', 'gmail_send']],
  ['Busca una foto de la ciudad en internet.', [], ['glob', 'read_image', 'image_generation']],
  ['No crees un archivo llamado notas.txt.', [], ['write', 'computer', 'pwsh']],
  ['Redacta un correo para Juan sin enviarlo.', [], ['gmail_send', 'google_workspace_request']],
  ['Responde al correo de Juan.', ['gmail_reply','gmail_read'], ['gmail_send']],
  ['Responde al correo de Juan pero no lo envies.', ['gmail_read'], ['gmail_reply','gmail_send']],
  ['No respondas ese correo.', [], ['gmail_reply','gmail_send']],
  ['Mándale un correo a Juan sobre la reunión.', ['google_contacts_search', 'gmail_send'], ['google_workspace_request']],
  ['Envía un correo a qa@example.invalid con el asunto prueba.', ['gmail_send'], ['google_workspace_request']],
  ['No envíes un correo a Juan.', [], ['gmail_send']],
  ['Busca a Juan en mis contactos.', ['google_contacts_search'], ['gmail_send']],
  ['Busca mi foto en Descargas, no crees ninguna imagen.', ['glob', 'read_image'], ['image_generation', 'write']],
  ['Búscame las fotos que tengo en la carpeta Fotos-QA. No consultes internet ni generes imágenes nuevas.', ['glob', 'read_image'], ['image_generation', 'web_search', 'write']],
  ['Busca mi documento en Descargas, sin usar la web.', ['glob', 'read'], ['web_search', 'write']],
  ['Find my photos in Downloads. Do not search online.', ['glob', 'read_image'], ['web_search', 'image_generation']],
  ['Find my photos in Downloads without using the web.', ['glob', 'read_image'], ['web_search', 'image_generation']],
  ['Busca una foto de la ciudad en internet, no mires mi carpeta Descargas.', [], ['glob','read_image']],
  ['Buscar una imagen en https://example.invalid y sin consultar la web.', [], ['glob','read_image']],
  ['Revisa mi correo, no mandes nada.', ['gmail_search', 'gmail_read'], ['gmail_send']],
  ['Revisa mi agenda y no programes ninguna cita.', ['google_calendar_list_events'], ['google_calendar_create_event']],
  ['Crea un documento Word (.docx) titulado Agenda de Bruma Café, con una tabla de tres tareas y responsables ficticios: 08:00 abrir con Ana, 09:00 revisar inventario con Luis, 10:00 limpiar con Rosa. Adjunta el archivo Word final. Además, revisa si las bocinas de Bestia están silenciadas y dime su volumen actual. Solo consulta el estado de audio y conserva sus ajustes. Todo es una prueba con datos ficticios; trabaja localmente en este espacio, sin correos ni servicios web.', ['phoenix_office_create','phoenix_audio_control'], ['gmail_search','gmail_send','google_calendar_list_events','phoenix_audio_status']],
  ['Revisa mi correo. Después, revisa mi calendario de mañana.', ['gmail_search','google_calendar_list_events'], ['gmail_send','google_calendar_create_event']],
  ['Crea un Word titulado Agenda del equipo con tareas para revisar. Sin correos.', ['phoenix_office_create'], ['gmail_search','google_calendar_list_events']],
  ['Revisa mi calendario de mañana sin correos.', ['google_calendar_list_events'], ['gmail_search','gmail_send']],
  ['Create a Word document called Meeting agenda. Also, check the computer speakers; retain the current settings.', ['phoenix_office_create','phoenix_audio_control'], ['gmail_search','google_calendar_list_events','phoenix_audio_status']],
  ['Crea una hoja Excel con cantidades y precios.', ['phoenix_office_create'], ['write', 'pwsh']],
  ['Agrega una página nueva a mi sección OneNote adjunta.', ['phoenix_onenote_append_copy'], ['phoenix_onenote_create', 'pwsh', 'write']],
  ['Crea una nota nueva en el archivo Agenda.one adjunto.', ['phoenix_onenote_append_copy'], ['phoenix_onenote_create', 'pwsh', 'write']],
  ['Append a page to the attached OneNote section.', ['phoenix_onenote_append_copy'], ['phoenix_onenote_create', 'pwsh', 'write']],
  ['No agregues una página a mi OneNote adjunto.', [], ['phoenix_onenote_append_copy']],
  ['Agrega una página a mi OneNote de OneDrive.', [], ['phoenix_onenote_append_copy']],
  ['Crea un informe profesional en Google Docs titulado Bruma Cafe.', ['google_docs_create_styled'], ['google_workspace_request','web_search','pwsh']],
  ['Create a new styled Google Docs report.', ['google_docs_create_styled'], ['google_workspace_request','web_search','pwsh']],
  ['Explica como crear un documento Google Docs.', [], ['google_docs_create_styled']],
  ['Crea un Word local, no Google Docs.', [], ['google_docs_create_styled']],
  ['Crea un documento Google Docs sin internet.', [], ['google_docs_create_styled']],
  ['Crea un documento Google Docs. No uses servicios de nube.', [], ['google_docs_create_styled']],
  ['Edita mi documento existente en Google Docs.', [], ['google_docs_create_styled']],
  ['Agrega un texto al final de una copia privada de Google Docs.', ['google_docs_copy_append','google_docs_read'], ['google_workspace_request','web_search','phoenix_office_edit_path']],
  ['Append this text to a private copy of https://docs.google.com/document/d/synthetic_ID1234/edit.', ['google_docs_copy_append','google_docs_read'], ['google_workspace_request','web_search']],
  ['No agregues texto a una copia de Google Docs.', [], ['google_docs_copy_append']],
  ['Agrega texto a una copia de Google Docs. No crees ninguna copia.', [], ['google_docs_copy_append']],
  ['Agrega texto a una copia de Google Docs sin internet.', [], ['google_docs_copy_append']],
  ['Edita el original de Google Docs, sin crear copia.', [], ['google_docs_copy_append']],
  ['Lee el documento de Google Docs con ID synthetic_ID1234.', ['google_docs_read'], ['phoenix_office_read', 'google_workspace_request', 'web_search']],
  ['Lee las celdas de Google Sheets Ventas!A1:B20.', ['google_sheets_metadata', 'google_sheets_read_range'], ['phoenix_office_read', 'google_workspace_request']],
  ['Revisa una presentación de Google Slides.', ['google_slides_metadata', 'google_slides_read_page'], ['phoenix_office_read', 'google_workspace_request']],
  ['Abre https://docs.google.com/document/d/synthetic_ID1234/edit.', ['google_docs_read'], ['web_search', 'google_workspace_request']],
  ['No leas Google Docs.', [], ['google_docs_read']],
  ['Lee Google Docs sin internet.', [], ['google_docs_read']],
  ['Crea un documento de Google Docs.', ['google_docs_create_styled'], ['google_docs_read']],
  ['Crea una nota en OneNote local titulada Agenda del equipo.', ['phoenix_onenote_create'], ['phoenix_office_create', 'pwsh', 'google_workspace_request']],
  ['Crea una nota nueva en OneNote local titulada Agenda de Bruma Café. Nombre de la sección Agenda-Bruma-QA.one. Incluye solo estos datos ficticios: 08:00 Ana abre la cafetería; 09:00 Luis revisa inventario; 10:00 Rosa verifica limpieza; total 3 tareas. Adjunta el archivo editable .one real. No uses TXT ni Markdown como sustituto, no abras notas existentes, no uses internet, correo ni servicios cloud. Esta es una prueba local de una sola nota nueva.', ['phoenix_onenote_create'], ['phoenix_office_create', 'gmail_read', 'gmail_search', 'pwsh', 'google_workspace_request']],
  ['Crea una nota en OneNote local, sin correo ni nube.', ['phoenix_onenote_create'], ['gmail_read', 'gmail_search', 'google_workspace_request']],
  ['Crea una nota OneNote. Guárdala en OneDrive.', [], ['phoenix_onenote_create']],
  ['No crees una nota en OneNote.', [], ['phoenix_onenote_create']],
  ['Crea una nota OneNote en OneDrive.', [], ['phoenix_onenote_create']],
  ['Crea una nota local llamada Agenda.one.', ['phoenix_onenote_create'], ['phoenix_office_create','pwsh']],
  ['Hazme una hoja de prueba en Excel con ingresos y gastos.', ['phoenix_office_create'], ['write','pwsh']],
  ['Edita el archivo Excel adjunto y cambia la celda B2 a 10.', ['phoenix_office_edit_xlsx','phoenix_office_read'], ['pwsh','write']],
  ['Edita el archivo Excel de mi carpeta de trabajo y cambia B2 a 10.', ['phoenix_office_read_path','phoenix_office_edit_path'], ['pwsh','write']],
  ['Lee el documento Word de mi carpeta local.', ['phoenix_office_read_path'], ['phoenix_office_edit_path','write']],
  ['Abre ventas.xlsx', ['phoenix_office_read_path'], ['phoenix_office_edit_path']],
  ['Abre la Calculadora.', ['system_app_search', 'computer'], ['pwsh', 'gmail_read', 'phoenix_office_read']],
  ['¿Cuántas ventanas de Chrome de PHOENIX hay abiertas?', ['phoenix_desktop_presence'], ['computer', 'pwsh', 'web_search']],
  ['Cuenta las pestañas duplicadas de Phoenix.', ['phoenix_desktop_presence'], ['computer', 'pwsh']],
  ['Abre la aplicación Blender. No uses correo ni nube.', ['system_app_search', 'computer'], ['pwsh', 'gmail_read', 'gmail_search']],
  ['Open Notepad.', ['system_app_search', 'computer'], ['pwsh', 'phoenix_office_read']],
  ['¿Tengo instalada la Calculadora?', ['system_app_search'], ['computer', 'pwsh']],
  ['¿Está instalada la aplicación Bloc de notas?', ['system_app_search'], ['computer', 'pwsh']],
  ['No abras la aplicación Calculadora.', [], ['computer', 'pwsh']],
  ['Lee el Word adjunto que tenia en mi carpeta local.', ['phoenix_office_read'], ['phoenix_office_read_path']],
  ['No modifiques la hoja Excel.', [], ['phoenix_office_edit_xlsx','phoenix_office_edit_path']],
  ['Genera una presentación PowerPoint sobre ventas.', ['phoenix_office_create'], ['write']],
  ['Puedes crear un PDF de instrucciones para el equipo.', ['phoenix_office_create'], ['write']],
  ['Lee el documento Word adjunto.', ['phoenix_office_read'], ['phoenix_office_create']],
  ['No generes un documento Word.', [], ['phoenix_office_create']],
  ['Explícame cómo usar Excel.', [], ['phoenix_office_create']],
  ['Crea un informe científico PDF.', [], ['phoenix_office_create']],
] as const)('offers the authorized personal workflow on step one: %s', async (text, expected, excluded) => {
  const adapter = new NavigationAdapter([{ text: 'Done.' }])
  const ctx = await mountAgentLoop(adapter)
  const operations = ['gmail_search', 'gmail_read', 'gmail_send', 'connector_list', 'glob', 'read_image',
    'phoenix_gmail_watch_create', 'phoenix_gmail_watch_status', 'gmail_reply', 'phoenix_local_file_watch_create', 'phoenix_local_file_watch_status', 'phoenix_reminder_create', 'phoenix_watch_create',
    'fs_status', 'write', 'read', 'computer', 'system_app_search', 'phoenix_desktop_presence', 'pwsh', 'web_search', 'image_generation', 'google_calendar_list_events',
    'google_contacts_search', 'google_docs_read', 'google_docs_copy_append', 'google_docs_create_styled', 'google_sheets_metadata', 'google_sheets_read_range',
    'google_slides_metadata', 'google_slides_read_page', 'phoenix_office_create', 'phoenix_office_read', 'phoenix_office_edit_xlsx',
    'phoenix_office_read_path', 'phoenix_office_edit_path', 'phoenix_onenote_create', 'phoenix_onenote_append_copy',
    'google_calendar_create_event', 'google_drive_search', 'google_workspace_request', 'phoenix_audio_control', 'phoenix_audio_status', 'phoenix_network_intelligence', 'phoenix_finix_autonomy', 'phoenix_finix_status']
  for (const name of operations) ctx.tools.register(tool(name))
  const agent = ctx.agentLoop.create(SessionId('personal-assistant'), { provider: 'phoenix-local', model: 'navigation-test' })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message(text, { kind: 'user' }))
    await idle
    const names = adapter.requests[0]?.tools?.map(item => item.name) ?? []
    for (const name of expected) expect(names).toContain(name)
    for (const name of excluded) expect(names).not.toContain(name)
  } finally { await ctx.fiber.dispose() }
})
it('never restores a revoked personal read or file write merely because a request matches the workflow', async () => {
  const adapter = new NavigationAdapter([{ text: 'Done.' }, { text: 'Done.' }])
  const ctx = await mountAgentLoop(adapter)
  for (const name of ['gmail_search', 'gmail_read', 'connector_list', 'fs_status', 'write', 'read']) ctx.tools.register(tool(name))
  const agent = ctx.agentLoop.create(SessionId('personal-scope'), { provider: 'phoenix-local', model: 'navigation-test' })
  const disposeRestriction = agent.ctx.tools.restrict({ deny: ['gmail_search', 'gmail_read', 'write'] })
  try {
    let idle = waitForIdle(ctx, agent)
    agent.followup(message('Verifica mi correo.', { kind: 'user' }))
    await idle
    const first = adapter.requests[0]?.tools?.map(item => item.name) ?? []
    expect(first).not.toContain('gmail_search')
    expect(first).not.toContain('gmail_read')
    idle = waitForIdle(ctx, agent)
    agent.followup(message('Créame un archivo llamado notas.txt.', { kind: 'user' }))
    await idle
    const second = adapter.requests[1]?.tools?.map(item => item.name) ?? []
    expect(second).not.toContain('write')
  } finally { disposeRestriction(); await ctx.fiber.dispose() }
})


it.each([
  ['Prueba privada y ficticia. Crea una herramienta numérica original, reutilizable y temporal para calcular cuántas unidades reponer. No instales nada.', true],
  ['Create a temporary numerical tool for a local calculation.', true],
  ['Crea una herramienta tabular temporal para limpiar un catálogo ficticio.', true],
  ['Crea una herramienta temporal para limpiar tablas de texto.', true],
  ['Create a temporary table tool for cleaning sample rows.', true],
  ['No crees una herramienta tabular temporal.', false],
  ['Crea una herramienta tabular temporal. No la crees.', false],
  ['Explica cómo crear una herramienta tabular temporal.', false],
  ['Crea una herramienta tabular persistente.', false],
  ['Crea una herramienta de metal temporal para mi mesa.', false],
  ["Create a temporary numerical tool. Don't create files.", true],
  ['No crees una herramienta numérica temporal.', false],
  ['Crea una herramienta numérica temporal. No la crees.', false],
  ['Explícame cómo crear una herramienta numérica temporal.', false],
  ['Crea una herramienta de metal para mi casa.', false],
  ['Crea una herramienta numérica persistente para la biblioteca.', false],
] as const)('offers only the temporary tool schema for a direct bounded request: %s', async (text, expected) => {
  const { ctx, agent } = await mount()
  Object.assign(agent, { options: { provider: 'phoenix-local' } })
  for (const name of ['phoenix_tool_factory', 'phoenix_self_tool_library', 'pwsh', 'write']) ctx.tools.register(tool(name))
  try {
    const assembly = await ctx.systemPrompt.assemble({ scope: agent, incomingUserText: text, requestProvider: 'phoenix-local' })
    const names = assembly.tools.map(item => item.name)
    expect(names.includes('phoenix_tool_factory')).toBe(expected)
    expect(names).not.toContain('phoenix_self_tool_library')
  } finally { await ctx.fiber.dispose() }
})

it.each([
  [true, 'Ahora usa esa misma herramienta temporal que acabas de crear, sin volver a crearla, para calcular 30 y 17.', true],
  [false, 'Ahora usa esa misma herramienta temporal que acabas de crear, sin volver a crearla, para calcular 30 y 17.', false],
  [true, 'Usa restock para calcular 30 y 17.', true],
  [true, 'Usa esa misma herramienta temporal. No la uses.', false],
  [true, 'Usa esa misma herramienta temporal. No uses internet.', true],
  [true, 'Explica cómo usar esa misma herramienta temporal.', false],
  [false, 'Usa restock para calcular 30 y 17.', false],
] as const)('reoffers a temporary numeric tool only with an actual same-session creation: %s / %s', async (proof, text, expected) => {
  const { ctx, agent } = await mount()
  await ctx.plugin(SessionStore)
  Object.assign(agent, { options: { provider: 'phoenix-local' }, session: ctx.sessions.create() })
  for (const name of ['phoenix_tool_factory', 'phoenix_self_tool_library', 'system_runtime_inspect']) ctx.tools.register(tool(name))
  if (proof) {
    const callId = CallId('made')
    agent.session.append('tool/call', { turn: 1, step: 1, name: 'phoenix_tool_factory', callId,
      arguments: JSON.stringify({ operation: 'create', payload: { id: 'restock' } }) })
    agent.session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId, isError: false,
      content: [{ type: 'text', text: JSON.stringify({ id: 'restock', fixturesPassed: 3, deterministic: true,
        persistent: false, externalPermissions: false }) }] }) }, { surfaceOp: 'append' })
  }
  try {
    const assembly = await ctx.systemPrompt.assemble({ scope: agent, requestProvider: 'phoenix-local',
      incomingUserText: text })
    const names = assembly.tools.map(item => item.name)
    expect(names.includes('phoenix_tool_factory')).toBe(expected)
    expect(names).not.toContain('phoenix_self_tool_library')
  } finally { await ctx.fiber.dispose() }
})


it('never restores a temporary numeric tool denied by the active scope', async () => {
  const adapter = new NavigationAdapter([{ text: 'Done.' }])
  const ctx = await mountAgentLoop(adapter)
  for (const name of ['phoenix_tool_factory', 'phoenix_self_tool_library']) ctx.tools.register(tool(name))
  const agent = ctx.agentLoop.create(SessionId('temporary-numeric-denied'), { provider: 'phoenix-local', model: 'navigation-test' })
  const disposeRestriction = agent.ctx.tools.restrict({ deny: ['phoenix_tool_factory'] })
  try {
    const idle = waitForIdle(ctx, agent)
    agent.followup(message('Crea una herramienta numérica temporal para una prueba local.', { kind: 'user' }))
    await idle
    const names = adapter.requests[0]?.tools?.map(item => item.name) ?? []
    expect(names).not.toContain('phoenix_tool_factory')
    expect(names).not.toContain('phoenix_self_tool_library')
  } finally { disposeRestriction(); await ctx.fiber.dispose() }
})
