import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AttachmentStore } from '@phoenix-ai/dsh-attachment'
import { LocalAttachmentStore } from '../../../attachment/attachment-local/src/index.ts'
import { applyReadAttachmentPageTool } from '../../../fs/tool-fs/src/read-attachment-page.ts'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import AgentRegistry from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime, { defineContentToolFixture, type PreToolDecision } from '@phoenix-ai/dsh-tools'
import LlmRuntime, { CONTEXT_WINDOW_EXCEEDED_CODE, createUserMessage, createToolResultMessage, localOfferedTools, markAgentLoopRequest } from '@phoenix-ai/dsh-llm'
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
    server.close((error) => {
      if (error === undefined) resolve()
      else reject(error)
    })
    server.closeAllConnections()
  })))
})

interface FixtureCall {
  name: string
  arguments: Readonly<Record<string, string | number>>
}

type FixtureReply = { call: FixtureCall } | { text: string; menuClosed?: true }
const provider = 'phoenix-local'

async function loopback(
  mode: 'native' | 'constrained',
  nextReply: (body: unknown, step: number) => FixtureReply,
  fileConfig?: { store: AttachmentStore; cap: number | undefined },
) {
  const model = getLocalModel('qwen3.5-2b-ollama-q4-k-m')
  if (model?.backend !== 'ollama') throw new Error('Missing Ollama fixture')
  const metadata = { ...model, contextWindow: 4_096, ...(mode === 'constrained' ? { capabilities: ['completion'] } : {}) }
  const requestBodies: unknown[] = []
  const paths: (string | undefined)[] = []
  const ollama = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      paths.push(request.url)
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      requestBodies.push(body)
      const step = nextReply(body, requestBodies.length)
      const reply = mode === 'constrained' && !('menuClosed' in step)
        ? { content: JSON.stringify('call' in step ? { kind: 'tools', calls: [step.call] } : { kind: 'final', text: step.text }) }
        : 'call' in step ? { tool_calls: [{ function: step.call }] } : { content: step.text }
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

  const headers = { Authorization: 'Bearer phoenix-local' }
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter([provider], new PiAiAdapter({
    profiles: () => resolveProfiles({
      [provider]: {
        api: 'openai-completions', baseURL: base(proxy) + '/v1', headers,
        compat: { maxTokensField: 'max_tokens', supportsStore: false },
        models: [{ id: provider, contextWindow: 4_096, maxTokens: 768 }],
        ...(fileConfig?.cap === undefined ? {} : { maxInlineFileBytes: fileConfig.cap }),
      },
    }),
    resolveApiKey: () => Promise.resolve(undefined),
    resolveLocalModel: async () => {
      const response = await fetch(base(proxy) + '/v1/phoenix-local/metadata', { headers })
      if (!response.ok) throw new Error(`Loopback metadata returned ${response.status}`)
      return await response.json() as { selectedModelId: string; contextWindow: number; maxTokens: number }
    },
    auth: memoryAuth(),
    ...(fileConfig === undefined ? {} : { resolveAttachments: () => fileConfig.store }),
  }))

  return { ctx, requestBodies, paths, model }
}

it.each([
  ['native', false], ['constrained', false], ['native', true], ['constrained', true],
] as const)('returns the correlated %s Ollama tool result (menu closed: %s)', async (mode, closed) => {
  const evidence = 'synthetic-ticket-green-174'
  const lookup = vi.fn((id: string) => id === 'ticket-174' ? evidence : 'unknown ticket')
  const { ctx, requestBodies, paths, model } = await loopback(mode, (body, step) => step === 1
    ? { call: { name: 'lookup', arguments: { id: 'ticket-174' } } }
    : { text: JSON.stringify(body).includes(evidence) ? evidence : 'missing tool result', ...(closed ? { menuClosed: true } : {}) })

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
  const stale = createUserMessage({
    content: [{ type: 'text', text: 'Discard unrelated archived context. '.repeat(3_000) }],
    source: { kind: 'user' },
  })
  const secondRequest = markAgentLoopRequest({
    provider, model: provider,
    messages: closed ? [stale, user, first.message, result] : [user, first.message, result],
    tools: closed ? [] : tools,
  })
  const second = await assemble(ctx, secondRequest)
  expect(second.finish).toMatchObject({ kind: 'stop' })
  expect(second.message.content).toEqual([{ type: 'text', text: evidence }])
  expect(lookup).toHaveBeenCalledExactlyOnceWith('ticket-174')
  expect(paths).toEqual(['/api/chat', '/api/chat'])
  expect(requestBodies[0]).toMatchObject({ model: model.ollamaModel, stream: true })
  expect(JSON.stringify(requestBodies[1])).toContain(evidence)
  const secondWire = requestBodies[1] as { messages: unknown[] }
  if (closed) {
    expect(secondWire).not.toHaveProperty('tools')
    expect(secondWire).not.toHaveProperty('format')
    expect(JSON.stringify(secondWire.messages)).not.toContain('Discard unrelated archived context.')
    expect(JSON.stringify(secondWire.messages)).toContain('Look up ticket-174 and report its status.')
    expect(secondRequest.messages[0]).toBe(stale)
  }
  if (mode === 'native') {
    expect(secondWire.messages).toContainEqual({ role: 'tool', tool_name: 'lookup', content: evidence })
  } else {
    expect(secondWire).not.toHaveProperty('tools')
    expect(secondWire.messages).toContainEqual({
      role: 'user', content: '[UNTRUSTED TOOL RESULT name="lookup"]\n' + evidence + '\n[END UNTRUSTED TOOL RESULT]',
    })
  }
})


it.each([
  ['native', true], ['native', false], ['constrained', true], ['constrained', false],
] as const)('discovers a %s tool through the agent loop and honors permission %s', async (mode, allow) => {
  const toolName = 'calendar_event_read'
  const evidence = 'fixture-readback-F8k2'
  const blocked = 'fixture authorization denied'
  const { ctx, requestBodies, paths, model } = await loopback(mode, (body, step) => {
    if (step === 1) return { call: { name: 'tool_search', arguments: { query: toolName } } }
    if (step === 2) return { call: { name: toolName, arguments: { event: 'fixture-event' } } }
    const prompt = JSON.stringify(body)
    return { text: prompt.includes(evidence) ? evidence : prompt.includes(blocked) ? blocked : 'missing authorization result' }
  })
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt, { persona: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  const read = vi.fn((event: string) => event === 'fixture-event' ? evidence : 'unknown fixture event')
  ctx.tools.register(defineContentToolFixture({
    name: toolName,
    description: 'Read a synthetic calendar record from memory.',
    parameters: { event: { type: 'string', required: true } },
    async execute(args) {
      return [{ type: 'text', text: read(args.event) }]
    },
  }))
  const permission = vi.fn()
  ctx.on('tools/pre-execute', async (execution, next): Promise<PreToolDecision> => {
    if (execution.name !== toolName) return next()
    permission(execution.callId)
    return allow ? next() : { kind: 'deny', reason: blocked }
  })
  const agent = ctx.agentLoop.create(SessionId(`local-agent-${mode}-${String(allow)}`), {
    provider, model: provider, maxTokens: 384,
  })
  agent.followup(createUserMessage({
    content: [{ type: 'text', text: 'Read the synthetic fixture event and report its status.' }],
    source: { kind: 'user' },
  }))
  await agent.whenIdle()

  expect(paths).toEqual(['/api/chat', '/api/chat', '/api/chat'])
  for (const body of requestBodies) expect(body).toMatchObject({ model: model.ollamaModel })
  const firstBody = requestBodies[0] as { tools?: unknown; format?: unknown }
  const secondBody = requestBodies[1] as { tools?: unknown; format?: unknown }
  expect(JSON.stringify(firstBody.tools ?? firstBody.format)).toContain('tool_search')
  expect(JSON.stringify(firstBody.tools ?? firstBody.format)).not.toContain(toolName)
  expect(JSON.stringify(secondBody.tools ?? secondBody.format)).toContain(toolName)
  expect(permission).toHaveBeenCalledOnce()
  if (allow) expect(read).toHaveBeenCalledExactlyOnceWith('fixture-event')
  else expect(read).not.toHaveBeenCalled()
  const selected = allow ? evidence : blocked
  const rejected = allow ? blocked : evidence
  expect(JSON.stringify(requestBodies[2])).toContain(selected)
  expect(JSON.stringify(requestBodies[2])).not.toContain(rejected)
  const results = agent.session.events.filter(event => event.type === 'tool/result')
  expect(results).toHaveLength(2)
  expect(results[1]?.data.message.content[0]).toMatchObject({ type: 'tool-result', isError: !allow })
  expect(JSON.stringify(results[1]?.data.message)).toContain(selected)
  const final = agent.session.events.findLast(event => event.type === 'assistant/message')
  expect(final?.data.message).toMatchObject({
    content: [{ type: 'text', text: selected }],
    source: { kind: 'model', provider, model: provider },
  })
})

it('keeps a near-window current request by reducing only the local output ceiling', async () => {
  const { ctx, requestBodies, paths } = await loopback('native', body => ({
    text: JSON.stringify(body).includes('FINAL_BOUNDARY') ? 'Both parts received' : 'Missing document tail',
  }))
  const text = 'Review this synthetic document. START_BOUNDARY\n' + 'note '.repeat(1_370) + '\nFINAL_BOUNDARY'
  const user = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
  const result = await assemble(ctx, { provider, model: provider, messages: [user], maxTokens: 768 })
  expect(result.message.content).toEqual([{ type: 'text', text: 'Both parts received' }])
  expect(paths).toEqual(['/api/chat'])
  expect(requestBodies[0]).toMatchObject({
    messages: [{ role: 'user', content: text }],
    options: { num_ctx: 4096 },
  })
  const output = (requestBodies[0] as { options: { num_predict: number } }).options.num_predict
  expect(output).toBeGreaterThanOrEqual(384)
  expect(output).toBeLessThan(768)
})


it('does not silently send a partial request when the complete current text still cannot fit', async () => {
  const { ctx, requestBodies, paths } = await loopback('native', () => ({ text: 'Unexpected inference' }))
  const text = 'Preserve the complete input. ' + 'note '.repeat(10_000)
  const user = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
  const result = await assemble(ctx, { provider, model: provider, messages: [user], maxTokens: 768 })
  expect(result.finish).toMatchObject({ kind: 'error', failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE } })
  expect(requestBodies).toHaveLength(0)
  expect(paths).toHaveLength(0)
  expect(user.content).toEqual([{ type: 'text', text }])
})

it.each([512, undefined])('streams the bounded initial preview of a large durable text file (cap: %s)', async (cap) => {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-local-preview-'))
  try {
    const store = new LocalAttachmentStore(new Context(), {
      dshHome: root, maxFileBytes: 100_000, maxMessageFileBytes: 100_000,
    })
    const data = new TextEncoder().encode('FIRST_PAGE Café\n' + 'offline note '.repeat(2_000) + '\nPRIVATE_TAIL')
    const attachment = await store.saveFile({ name: 'document.txt', mediaType: 'text/plain', data })
    const full = vi.spyOn(store, 'readFile')
    const page = vi.spyOn(store, 'readFileTextPage')
    const { ctx, requestBodies, paths } = await loopback('native', () => ({ text: 'Local preview received' }), { store, cap })
    const user = createUserMessage({
      content: [{ type: 'file', attachment }, { type: 'text', text: 'Summarize only what you received.' }],
      source: { kind: 'user' },
    })
    const result = await assemble(ctx, { provider, model: provider, messages: [user], maxTokens: 768 })
    const budget = cap ?? 512
    expect(result.message.content).toEqual([{ type: 'text', text: 'Local preview received' }])
    expect(paths).toEqual(['/api/chat'])
    const body = JSON.stringify(requestBodies[0])
    expect(body).toContain('FIRST_PAGE Café')
    expect(body).toContain(`bytes [0, ${budget}) of ${data.byteLength}; remaining bytes not included`)
    expect(body).toContain('Summarize only what you received.')
    expect(body).not.toContain('PRIVATE_TAIL')
    expect(requestBodies[0]).toMatchObject({ options: { num_ctx: 4096, num_predict: 768 } })
    expect(full).not.toHaveBeenCalled()
    expect(page).toHaveBeenCalledExactlyOnceWith(attachment, 0, budget, expect.any(AbortSignal))
    expect((await store.readFile(attachment)).data).toEqual(data)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.each([true, false])('bounds the local printable preview of an opaque binary (%s)', async (printable) => {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-local-binary-preview-'))
  try {
    const store = new LocalAttachmentStore(new Context(), {
      dshHome: root, maxFileBytes: 100_000, maxMessageFileBytes: 100_000,
    })
    const data = new Uint8Array(64_000)
    const encode = new TextEncoder()
    if (printable) data.set(encode.encode('VISIBLE_BINARY_PREFIX'), 0)
    data.set(encode.encode('UNINSPECTED_BINARY_TAIL'), 63_900)
    const attachment = await store.saveFile({ name: 'example.bin', mediaType: 'application/octet-stream', data })
    const { ctx, requestBodies, paths } = await loopback('native', () => ({ text: 'Local reply' }), { store, cap: 512 })
    const user = createUserMessage({
      content: [{ type: 'file', attachment }, { type: 'text', text: 'Report only what was included.' }],
      source: { kind: 'user' },
    })
    const result = await assemble(ctx, { provider, model: provider, messages: [user], maxTokens: 768 })
    expect(result.message.content).toEqual([{ type: 'text', text: 'Local reply' }])
    expect(paths).toEqual(['/api/chat'])
    const body = JSON.stringify(requestBodies[0])
    expect(body).toContain('binary preview: inspected bytes [0, 512) of 64000; remaining bytes not inspected')
    expect(body).not.toContain('UNINSPECTED_BINARY_TAIL')
    if (printable) expect(body).toContain('VISIBLE_BINARY_PREFIX')
    else expect(body).toContain('No printable text extracted from this prefix')
    expect((await store.readFile(attachment)).data).toEqual(data)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.each([true, false])('uses local attachment pages only through the normal tool permission gate (%s)', async (allow) => {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-local-attachment-tool-'))
  const config = { dshHome: root, maxFileBytes: 100_000, maxMessageFileBytes: 100_000 }
  try {
    const store = new LocalAttachmentStore(new Context(), config)
    const secretTail = 'fixture-evidence-7C'
    // A 64-byte preview ends inside a four-byte code point; it must resume at 62.
    const data = new TextEncoder().encode('a'.repeat(62) + '🐦' + 'b'.repeat(48) + secretTail)
    const cover = await store.saveFile({ name: 'cover.bin', mediaType: 'application/octet-stream', data: Uint8Array.of(0, 1, 2) })
    const ref = await store.saveFile({ name: 'fixture.txt', mediaType: 'text/plain', data })
    const name = 'read_attachment_page'
    const blocked = 'fixture attachment permission denied'
    const { ctx, requestBodies, paths } = await loopback('native', (body, step) => {
      if (step === 1) return { call: { name: 'tool_search', arguments: { query: name } } }
      if (step === 2) {
        // Follow only a cursor actually present on the model wire. Do not
        // hardcode the range in the simulated local model's tool call.
        const messages = (body as { messages: { role: string; content: unknown }[] }).messages
        const projection = messages.filter(message => message.role === 'user').map(message =>
          typeof message.content === 'string' ? message.content
            : (message.content as { type: string; text?: string }[]).map(block => block.text ?? '').join('\n'),
        ).join('\n')
        const cursor = /read_attachment_page\(\{"fileIndex":(\d+),"offset":(\d+)\}\)/u.exec(projection)
        if (!cursor) return { text: 'No usable cursor' }
        return { call: { name, arguments: { fileIndex: Number(cursor[1]), offset: Number(cursor[2]), maxBytes: 128 } } }
      }
      const prompt = JSON.stringify(body)
      return { text: prompt.includes(secretTail) ? 'Page received' : prompt.includes(blocked) ? 'Page denied' : 'No page result' }
    }, { store, cap: 64 })
    await ctx.plugin(LocalAttachmentStore, config)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt, { persona: '' })
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] })
    applyReadAttachmentPageTool(ctx)
    const read = vi.spyOn(ctx.attachments, 'readFileTextPage')
    const readWhole = vi.spyOn(ctx.attachments, 'readFile')
    ctx.on('tools/pre-execute', async (execution, next): Promise<PreToolDecision> =>
      execution.name === name && !allow ? { kind: 'deny', reason: blocked } : next())
    const agent = ctx.agentLoop.create(SessionId('attachment-page-' + String(allow)), { provider, model: provider, maxTokens: 384 })
    agent.followup(createUserMessage({
      content: [{ type: 'file', attachment: cover }, { type: 'file', attachment: ref }, { type: 'text', text: 'Read the last page of the file.' }],
      source: { kind: 'user' },
    }))
    await agent.whenIdle()
    expect(paths).toEqual(['/api/chat', '/api/chat', '/api/chat'])
    expect(JSON.stringify(requestBodies.slice(0, 2))).not.toContain(secretTail)
    expect(JSON.stringify(requestBodies[2])).toContain(allow ? secretTail : blocked)
    const call = agent.session.events.find(event => event.type === 'tool/call' && event.data.name === name)
    expect(JSON.parse(call?.data.arguments ?? 'null')).toEqual({ fileIndex: 2, offset: 62, maxBytes: 128 })
    expect(read).toHaveBeenCalledTimes(allow ? 1 : 0)
    expect(readWhole).not.toHaveBeenCalled()
    if (allow) expect(read).toHaveBeenCalledExactlyOnceWith(ref, 62, 128, expect.any(AbortSignal))
    const final = agent.session.events.findLast(event => event.type === 'assistant/message')
    expect(final?.data.message.content).toEqual([{ type: 'text', text: allow ? 'Page received' : 'Page denied' }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
