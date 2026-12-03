import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@phoenix-ai/cordis'
import AgentRegistry from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import LlmRuntime, { createUserMessage } from '@phoenix-ai/dsh-llm'
import { PiAiAdapter, phoenixLocalProfile } from '@phoenix-ai/dsh-llm-pi-ai'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime, { defineContentToolFixture, type PreToolDecision } from '@phoenix-ai/dsh-tools'
import { expect, it } from 'vitest'
import { getLocalModel } from '../packages/host/plugin-inventory/src/local-model/catalog.ts'
import type { LocalModelRuntimeManager } from '../packages/host/plugin-inventory/src/local-model/manager.ts'
import { startPhoenixLocalProxy } from '../packages/host/plugin-inventory/src/local-model/proxy.ts'
import { resolveProfiles } from '../packages/llm/llm-pi-ai/src/config.ts'
import { memoryAuth } from '../packages/llm/llm-pi-ai/tests/auth-double.ts'

function loopback(server: Server): string {
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

async function close(server: Server | undefined): Promise<void> {
  if (server === undefined) return
  server.closeAllConnections()
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
}

it.each([
  { protocol: 'text-only control envelope', native: false, allowed: true },
  { protocol: 'native tool calls', native: true, allowed: true },
  { protocol: 'text-only control envelope', native: false, allowed: false },
  { protocol: 'native tool calls', native: true, allowed: false },
])('discovers a scoped tool and respects its permission through Ollama $protocol (allowed=$allowed)', async ({ native, allowed }) => {
  const catalog = getLocalModel('qwen3.5-2b-ollama-q4-k-m')
  if (catalog?.backend !== 'ollama') throw new Error('Ollama fixture missing')
  const model = { ...catalog, capabilities: native ? ['completion', 'tools'] : ['completion'] }
  const name = 'inventory_count_read'
  const evidence = 'LOCAL-INVENTORY-RECEIPT: 43'
  const denial = 'Inventory permission was denied.'
  const outcome = allowed ? evidence : denial
  const replies = [
    { kind: 'tools', calls: [{ name: 'tool_search', arguments: { names: [name] } }] },
    { kind: 'tools', calls: [{ name, arguments: {} }] },
    { kind: 'final', text: outcome },
  ] as const
  const seen: unknown[] = []
  const paths: (string | undefined)[] = []
  const daemon = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    request.on('end', () => {
      paths.push(request.url)
      seen.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown)
      const reply = replies[seen.length - 1]
      if (reply === undefined) {
        response.writeHead(500).end()
        return
      }
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      const message = native
        ? reply.kind === 'tools'
          ? { role: 'assistant', content: '', tool_calls: reply.calls.map(call => ({ function: call })) }
          : { role: 'assistant', content: reply.text }
        : { role: 'assistant', content: JSON.stringify(reply) }
      response.end(JSON.stringify({
        message,
        done: true, done_reason: 'stop', prompt_eval_count: 70, eval_count: 10,
      }) + '\n')
    })
  })
  daemon.listen(0, '127.0.0.1')
  await once(daemon, 'listening')
  let proxy: Server | undefined
  const ctx = new Context()
  try {
    const unexpectedLifecycle = async (): Promise<never> => {
      throw new Error('The chat request must not use management operations')
    }
    const manager: LocalModelRuntimeManager = {
      ensureRunning: async () => `${loopback(daemon)}/v1`,
      refreshSelectedOllamaContext: async () => {},
      selectedModelMetadata: () => model,
      snapshot: () => ({ selectedModelId: model.id, installedModelIds: [model.id], mode: 'always-on', phase: 'running' }),
      subscribe: () => () => {},
      install: unexpectedLifecycle,
      start: unexpectedLifecycle,
      stop: unexpectedLifecycle,
      uninstall: unexpectedLifecycle,
      setMode: unexpectedLifecycle,
      setDefaultModel: unexpectedLifecycle,
      refreshThinking: unexpectedLifecycle,
      refreshCatalog: unexpectedLifecycle,
      deleteOllamaModel: unexpectedLifecycle,
      setThinking: unexpectedLifecycle,
      dispose: unexpectedLifecycle,
    }
    proxy = await startPhoenixLocalProxy(Promise.resolve(manager), { port: 0 })
    const profile = { ...phoenixLocalProfile(), baseURL: `${loopback(proxy)}/v1` }
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ 'phoenix-local': profile }),
      resolveApiKey: () => Promise.resolve(undefined),
      resolveLocalModel: () => Promise.resolve({ selectedModelId: model.id, contextWindow: 4_096, maxTokens: 256 }),
      auth: memoryAuth(),
    })
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.llm.registerAdapter(['phoenix-local'], adapter)

    let bodyCalls = 0
    ctx.tools.register(defineContentToolFixture({
      name, description: 'Read the current inventory count.', parameters: {},
      async execute() {
        bodyCalls++
        return [{ type: 'text', text: evidence }]
      },
    }))
    const permissionCalls: string[] = []
    ctx.on('tools/pre-execute', async (execution, next): Promise<PreToolDecision> => {
      permissionCalls.push(execution.name)
      if (!allowed && execution.name === name) return { kind: 'deny', reason: denial }
      return next()
    })
    const agent = ctx.agentLoop.create(SessionId('local-tool-loopback'), { provider: 'phoenix-local', model: 'phoenix-local' })
    const idle = new Promise<void>((resolve) => {
      const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
        if (subject === agent && status === 'idle') {
          dispose()
          resolve()
        }
      })
    })
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Discover the inventory count tool, read the count, and report the receipt.' }],
      source: { kind: 'user' },
    }))
    await idle

    expect(paths).toEqual(['/api/chat', '/api/chat', '/api/chat'])
    const envelopes = seen.map(request => JSON.stringify(request))
    if (native) {
      expect(seen[0]).toMatchObject({
        tools: [expect.objectContaining({ function: expect.objectContaining({ name: 'tool_search' }) })],
      })
      expect(seen[1]).toMatchObject({
        tools: expect.arrayContaining([expect.objectContaining({ function: expect.objectContaining({ name }) })]),
      })
      expect(seen[2]).toMatchObject({
        messages: expect.arrayContaining([{ role: 'tool', tool_name: name, content: expect.stringContaining(outcome) }]),
      })
    } else {
      expect(seen[0]).not.toHaveProperty('tools')
      expect(envelopes[0]).not.toContain(`"enum":["${name}"]`)
      expect(envelopes[1]).toContain(`"enum":["${name}"]`)
    }
    expect(envelopes[2]).toContain(outcome)
    if (!allowed) expect(envelopes[2]).not.toContain(evidence)
    expect(permissionCalls).toEqual(['tool_search', name])
    expect(bodyCalls).toBe(allowed ? 1 : 0)

    const results = agent.session.events.filter(event => event.type === 'tool/result')
    expect(results).toHaveLength(2)
    expect(results.map(event => event.data.message.content[0]?.isError)).toEqual([false, !allowed])
    const last = agent.session.events.findLast(event => event.type === 'assistant/message')
    expect(last?.data.message.content).toContainEqual({ type: 'text', text: outcome })
    expect(last?.data.message.source).toMatchObject({ kind: 'model', provider: 'phoenix-local' })
  } finally {
    await ctx.fiber.dispose()
    await close(proxy)
    await close(daemon)
  }
})
