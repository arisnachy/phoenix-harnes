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
import ToolRuntime, { defineContentToolFixture } from '@phoenix-ai/dsh-tools'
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

it('discovers a scoped tool, executes it once, and returns its receipt through text-only Ollama', async () => {
  const catalog = getLocalModel('qwen3.5-2b-ollama-q4-k-m')
  if (catalog?.backend !== 'ollama') throw new Error('Ollama fixture missing')
  const model = { ...catalog, capabilities: ['completion'] as const }
  const name = 'inventory_count_read'
  const evidence = 'LOCAL-INVENTORY-RECEIPT: 43'
  const replies = [
    { kind: 'tools', calls: [{ name: 'tool_search', arguments: { names: [name] } }] },
    { kind: 'tools', calls: [{ name, arguments: {} }] },
    { kind: 'final', text: evidence },
  ]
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
      response.end(JSON.stringify({
        message: { role: 'assistant', content: JSON.stringify(reply) },
        done: true, done_reason: 'stop', prompt_eval_count: 70, eval_count: 10,
      }) + '\n')
    })
  })
  daemon.listen(0, '127.0.0.1')
  await once(daemon, 'listening')
  let proxy: Server | undefined
  const ctx = new Context()
  try {
    const manager = {
      ensureRunning: async () => `${loopback(daemon)}/v1`,
      refreshSelectedOllamaContext: async () => {},
      selectedModelMetadata: () => model,
      snapshot: () => ({ selectedModelId: model.id, installedModelIds: [model.id], mode: 'always-on', phase: 'running' }),
    } as LocalModelRuntimeManager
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
    ctx.on('tools/pre-execute', async (execution, next) => {
      permissionCalls.push(execution.name)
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
    expect(seen[0]).not.toHaveProperty('tools')
    const envelopes = seen.map(request => JSON.stringify(request))
    expect(envelopes[0]).not.toContain(`"enum":["${name}"]`)
    expect(envelopes[1]).toContain(`"enum":["${name}"]`)
    expect(envelopes[2]).toContain(evidence)
    expect(permissionCalls).toEqual(['tool_search', name])
    expect(bodyCalls).toBe(1)

    const results = agent.session.events.filter(event => event.type === 'tool/result')
    expect(results).toHaveLength(2)
    expect(results.every(event => event.data.error === undefined)).toBe(true)
    const last = agent.session.events.findLast(event => event.type === 'assistant/message')
    expect(last?.data.message.content).toContainEqual({ type: 'text', text: evidence })
    expect(last?.data.message.source).toMatchObject({ kind: 'model', provider: 'phoenix-local' })
  } finally {
    await ctx.fiber.dispose()
    await close(proxy)
    await close(daemon)
  }
})
