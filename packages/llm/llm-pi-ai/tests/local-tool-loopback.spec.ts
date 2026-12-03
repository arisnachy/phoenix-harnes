import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import LlmRuntime, { createUserMessage, createToolResultMessage, localOfferedTools, markAgentLoopRequest } from '@phoenix-ai/dsh-llm'
import { getLocalModel } from '../../../host/plugin-inventory/src/local-model/catalog.ts'
import type { LocalModelRuntimeManager } from '../../../host/plugin-inventory/src/local-model/manager.ts'
import { startPhoenixLocalProxy } from '../../../host/plugin-inventory/src/local-model/proxy.ts'
import { PiAiAdapter } from '../src/adapter.ts'
import { resolveProfiles } from '../src/config.ts'
import { assemble } from './assemble.ts'
import { memoryAuth } from './auth-double.ts'

const servers: Server[] = []
const base = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`

afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
    server.close(error => error === undefined ? resolve() : reject(error))
    server.closeAllConnections()
  })))
})

it.each(['native', 'constrained'] as const)('streams one %s Ollama tool call and returns its correlated result', async (mode) => {
  const model = getLocalModel('qwen3.5-2b-ollama-q4-k-m')
  if (model?.backend !== 'ollama') throw new Error('Missing Ollama fixture')
  const metadata = { ...model, contextWindow: 4_096, ...(mode === 'constrained' ? { capabilities: ['completion'] } : {}) }
  const evidence = 'synthetic-ticket-green-174'
  const requestBodies: unknown[] = []
  const paths: (string | undefined)[] = []
  const lookup = vi.fn((id: string) => id === 'ticket-174' ? evidence : 'unknown ticket')
  const ollama = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      paths.push(request.url)
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      requestBodies.push(body)
      const first = requestBodies.length === 1
      const call = { name: 'lookup', arguments: { id: 'ticket-174' } }
      const observed = JSON.stringify(body).includes(evidence) ? evidence : 'missing tool result'
      const reply = mode === 'constrained'
        ? { content: JSON.stringify(first ? { kind: 'tools', calls: [call] } : { kind: 'final', text: observed }) }
        : first ? { tool_calls: [{ function: call }] } : { content: observed }
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      response.end(JSON.stringify({ message: { role: 'assistant', ...reply }, done: true, done_reason: 'stop', prompt_eval_count: 40, eval_count: 8 }) + '\n')
    })
  })
  await new Promise<void>((resolve, reject) => {
    ollama.once('error', reject)
    ollama.listen(0, '127.0.0.1', resolve)
  })
  servers.push(ollama)
  const manager = {
    ensureRunning: async () => base(ollama) + '/v1',
    refreshSelectedOllamaContext: async () => {},
    snapshot: () => ({ selectedModelId: model.id, installedModelIds: [model.id], mode: 'always-on', phase: 'running' }),
    selectedModelMetadata: () => metadata,
  } as LocalModelRuntimeManager
  const proxy = await startPhoenixLocalProxy(Promise.resolve(manager), { port: 0, ollamaDeadlineMs: 2_000 })
  servers.push(proxy)

  // Only the two in-process listeners may receive inference or metadata.
  const realFetch = globalThis.fetch
  const allowed = new Set([base(ollama), base(proxy)])
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (!allowed.has(url.origin)) throw new Error('Loopback fixture rejected an external request')
    return realFetch(input, { ...init, redirect: 'error' })
  })

  const provider = 'phoenix-local'
  const headers = { Authorization: 'Bearer phoenix-local' }
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter([provider], new PiAiAdapter({
    profiles: () => resolveProfiles({
      [provider]: {
        api: 'openai-completions', baseURL: base(proxy) + '/v1', headers,
        compat: { maxTokensField: 'max_tokens', supportsStore: false },
        models: [{ id: provider, contextWindow: 4_096, maxTokens: 768 }],
      },
    }),
    resolveApiKey: () => Promise.resolve(undefined),
    resolveLocalModel: async () => {
      const response = await fetch(base(proxy) + '/v1/phoenix-local/metadata', { headers })
      if (!response.ok) throw new Error('Loopback metadata returned ' + response.status)
      return await response.json() as { selectedModelId: string; contextWindow: number; maxTokens: number }
    },
    auth: memoryAuth(),
  }))

  const user = createUserMessage({ content: [{ type: 'text', text: 'Look up ticket-174 and report its status.' }], source: { kind: 'user' } })
  const tools = [{
    name: 'lookup', description: 'Read a synthetic ticket by ID.',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
  }]
  const firstRequest = markAgentLoopRequest({ provider, model: provider, messages: [user], tools })
  // Use the same stream and block assembly as the production agent loop.
  const first = await assemble(ctx, firstRequest)
  expect(first.finish).toMatchObject({ kind: 'tool-calls' })
  const calls = first.message.content.filter(block => block.type === 'tool-call')
  expect(calls).toHaveLength(1)
  const [call] = calls
  if (!call || !localOfferedTools(firstRequest)?.has(call.name)) throw new Error('Call was not authorized by the fixture')
  expect(call.name).toBe('lookup')
  const args = JSON.parse(call.arguments) as { id: string }
  expect(args).toEqual({ id: 'ticket-174' })
  const result = createToolResultMessage({
    callId: call.id, content: [{ type: 'text', text: lookup(args.id) }], isError: false,
  })
  const second = await assemble(ctx, markAgentLoopRequest({ provider, model: provider, messages: [user, first.message, result], tools }))
  expect(second.finish).toMatchObject({ kind: 'stop' })
  expect(second.message.content).toEqual([{ type: 'text', text: evidence }])
  expect(lookup).toHaveBeenCalledExactlyOnceWith('ticket-174')
  expect(paths).toEqual(['/api/chat', '/api/chat'])
  expect(requestBodies[0]).toMatchObject({ model: model.ollamaModel, stream: true })
  expect(JSON.stringify(requestBodies[1])).toContain(evidence)
  if (mode === 'native') {
    expect(requestBodies[1]).toMatchObject({ messages: expect.arrayContaining([{ role: 'tool', tool_name: 'lookup', content: evidence }]) })
  } else {
    expect(requestBodies[1]).not.toHaveProperty('tools')
    expect(requestBodies[1]).toMatchObject({ messages: expect.arrayContaining([{
      role: 'user', content: '[UNTRUSTED TOOL RESULT name="lookup"]\n' + evidence + '\n[END UNTRUSTED TOOL RESULT]',
    }]) })
  }
})
