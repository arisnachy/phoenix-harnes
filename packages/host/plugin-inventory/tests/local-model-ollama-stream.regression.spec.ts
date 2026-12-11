import { once } from 'node:events'
import { requestOllamaChat } from '../src/local-model/ollama-http.ts'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { getLocalModel } from '../src/local-model/catalog.js'
import { createOllamaToolFallback, parseOllamaToolFallback } from '../src/local-model/ollama-tool-fallback.ts'
import { startPhoenixLocalProxy } from '../src/local-model/proxy.js'
import type { LocalModelRuntimeManager } from '../src/local-model/manager.js'
import type { LocalModelCatalogEntry } from '../src/local-model/types.js'

const servers: Server[] = []

function port(server: Server): number {
  return (server.address() as AddressInfo).port
}

async function serve(handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>): Promise<Server> {
  const server = createServer((request, response) => {
    if (request.url === '/api/ps') {
      response.end('{"models":[]}')
      return
    }
    const result = handler(request, response)
    if (result !== undefined) {
      void result.catch((error: unknown) => { response.destroy(new Error('Test HTTP handler failed', { cause: error })) })
    }
  })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}

function manager(url: string, modelId = 'qwen3.5-2b-ollama-q4-k-m', metadata?: LocalModelCatalogEntry): LocalModelRuntimeManager {
  return {
    ensureRunning: async () => url,
    refreshSelectedOllamaContext: async () => {},
    snapshot: () => ({
      selectedModelId: modelId,
      installedModelIds: [modelId],
      mode: 'always-on',
      phase: 'running',
    }),
    ...(metadata === undefined ? {} : { selectedModelMetadata: () => metadata }),
  } as LocalModelRuntimeManager
}

async function startProxy(ollama: Server, deadline = 2_000, metadata?: LocalModelCatalogEntry): Promise<Server> {
  const proxy = await startPhoenixLocalProxy(Promise.resolve(manager(
    `http://127.0.0.1:${port(ollama)}/v1`, metadata?.id, metadata,
  )), { port: 0, ollamaDeadlineMs: deadline })
  servers.push(proxy)
  return proxy
}

async function captureRequest(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer))
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
}

function route(proxy: Server): string {
  return `http://127.0.0.1:${port(proxy)}/v1/chat/completions`
}

function explicitlyNonToolOllama(): LocalModelCatalogEntry {
  const model = getLocalModel('qwen3.5-2b-ollama-q4-k-m')
  if (model?.backend !== 'ollama') throw new Error('Expected installed Ollama fixture')
  return { ...model, capabilities: ['completion'] }
}

describe('Native Ollama loopback transport', () => {
  it('preserves exact bytes and waits for headers within the owned deadline', async () => {
    const payload = JSON.stringify({ model: 'fixture', messages: [{ role: 'system', content: 'Inteligencia completa ⚡' }] })
    let received: unknown
    const server = await serve(async (request, response) => {
      received = await captureRequest(request)
      await new Promise<void>((resolve) => { setTimeout(resolve, 30) })
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      response.write('{"message":{"content":"Hola"}}\n')
      response.end('{"done":true}\n')
    })
    const result = await requestOllamaChat(new URL(`http://127.0.0.1:${port(server)}/api/chat`),
      new Headers({ 'content-type': 'application/json' }), payload, AbortSignal.timeout(1000))
    expect(received).toEqual(JSON.parse(payload))
    expect(result.status).toBe(200)
    expect(await result.text()).toContain('"done":true')
  })

  it('keeps an opted-in Phoenix stream open during prefill without emitting model output', async () => {
    const native = await serve(async (request, response) => {
      await captureRequest(request)
      await new Promise<void>((resolve) => { setTimeout(resolve, 100) })
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      response.write('{"message":{"content":"Hola"}}\n')
      response.end('{"done":true,"done_reason":"stop"}\n')
    })
    const proxy = await startPhoenixLocalProxy(Promise.resolve(manager(
      `http://127.0.0.1:${port(native)}/v1`,
    )), { port: 0, ollamaDeadlineMs: 2000, ollamaPrefillCommentMs: 10 })
    servers.push(proxy)
    const response = await fetch(route(proxy), {
      method: 'POST',
      headers: { authorization: 'Bearer phoenix-local', 'content-type': 'application/json', 'x-phoenix-local-prefill-stream': '1' },
      body: JSON.stringify({ model: 'phoenix-local', stream: true, messages: [{ role: 'user', content: 'Hola' }] }),
    })
    expect(response.status).toBe(200)
    const body = await response.text()
    expect(body).toMatch(/^: phoenix-local prefill\n\n/u)
    expect(body).toContain('"content":"Hola"')
    expect(body).toContain('data: [DONE]')
  })

  it('cancels a silent request and refuses non-loopback destinations', async () => {
    const server = await serve((_request, _response) => {})
    await expect(requestOllamaChat(new URL(`http://127.0.0.1:${port(server)}/api/chat`),
      new Headers(), '{}', AbortSignal.timeout(50))).rejects.toMatchObject({ name: 'AbortError' })
    await expect(requestOllamaChat(new URL('http://example.com/api/chat'), new Headers(), '{}',
      AbortSignal.timeout(50))).rejects.toThrow('loopback')
  })
})

describe('Cognitive prewarming evidence', () => {
  it('preserves native tool framing and separates a one-token prefix probe from user-turn metrics', async () => {
    const payloads: Record<string, unknown>[] = []
    const native = await serve(async (request, response) => {
      expect(request.headers['x-phoenix-local-cognitive-prewarm']).toBeUndefined()
      const payload = await captureRequest(request)
      payloads.push(payload)
      const warm = payloads.length === 2
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      response.write(JSON.stringify({ message: { content: warm ? '{' : 'Hola' } }) + '\n')
      response.end(JSON.stringify({ done: true, done_reason: warm ? 'length' : 'stop',
        prompt_eval_count: warm ? 42 : 18, prompt_eval_cached_count: warm ? 100 : 12, eval_count: 1 }) + '\n')
    })
    const proxy = await startProxy(native, 2_000, explicitlyNonToolOllama())
    const headers = { authorization: 'Bearer phoenix-local', 'content-type': 'application/json' }
    const messages = [{ role: 'system', content: 'Complete original cognitive instructions.' },
      { role: 'user', content: 'Hola' }]
    const real = await fetch(route(proxy), { method: 'POST', headers,
      body: JSON.stringify({ model: 'phoenix-local', messages, stream: true, max_tokens: 1 }) })
    expect(await real.text()).toContain('Hola')
    const probe = await fetch(route(proxy), { method: 'POST',
      headers: { ...headers, 'x-phoenix-local-cognitive-prewarm': '1' },
      body: JSON.stringify({ model: 'phoenix-local', messages, stream: true, max_tokens: 1,
        tools: [{ type: 'function', function: { name: 'tool_search', description: 'Discover tools',
          parameters: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false } } }] }) })
    expect(await probe.text()).toContain('data: [DONE]')
    expect(payloads).toHaveLength(2)
    expect(payloads[1]?.['format']).toBeDefined()
    expect(JSON.stringify(payloads[1]?.['messages'])).toContain('Complete original cognitive instructions.')
    const metadata = await fetch(`http://127.0.0.1:${port(proxy)}/v1/phoenix-local/metadata`, { headers })
    const measured = await metadata.json() as { lastNativePass: Record<string, number>; lastCognitivePrewarm: Record<string, number> }
    expect(measured.lastNativePass).toMatchObject({ inputTokens: 18, cachedPromptTokens: 12 })
    expect(measured.lastCognitivePrewarm).toMatchObject({ inputTokens: 42, nativePasses: 1 })
    expect(measured.lastCognitivePrewarm.cachedPromptTokens).toBeUndefined()
  })
})

describe('Phoenix Local constrained tool schema eligibility', () => {
  it('accepts first-party tool_search, image_generation, skill_search and system_runtime_inspect schemas', () => {
    const tools = [
      { type: 'function', function: { name: 'tool_search', parameters: {
        type: 'object', properties: {
          query: { type: 'string' }, names: { type: 'array', items: { type: 'string' } },
          limit: { type: 'integer', minimum: 1, maximum: 16, default: 16 },
        }, additionalProperties: false,
      } } },
      { type: 'function', function: { name: 'image_generation', parameters: {
        type: 'object', additionalProperties: false, properties: {
          prompt: { type: 'string' }, brief: { type: 'string' }, objective: { type: 'string' },
          size: { type: 'string', enum: ['auto', '1024x1024', '1536x1024', '1024x1536'] },
          quality: { type: 'string', enum: ['auto', 'low', 'medium', 'high'] },
          background: { type: 'string', enum: ['auto', 'opaque', 'transparent'] },
          backend: { type: 'string', enum: ['auto', 'codex', 'local', 'free'] },
        },
      } } },
      { type: 'function', function: { name: 'skill_search', parameters: {
        type: 'object', properties: { query: { type: 'string' }, offset: { type: 'integer' } },
      } } },
      { type: 'function', function: { name: 'system_runtime_inspect', parameters: {
        type: 'object', properties: { query: { type: 'string' }, offset: { type: 'integer' }, limit: { type: 'integer' } },
      } } },
    ]
    const fallback = createOllamaToolFallback(tools)
    expect(fallback?.tools.map(tool => tool.name)).toEqual([
      'tool_search', 'image_generation', 'skill_search', 'system_runtime_inspect',
    ])
    expect((fallback?.format.properties as Record<string, { items?: { anyOf?: unknown[] } }>).calls?.items?.anyOf)
      .toHaveLength(4)
  })

  it('reuses exact compiled validators without reusing tool scope or stale schemas', () => {
    const offer = (name: string, minimum: number) => [{
      type: 'function', function: { name, parameters: {
        type: 'object', properties: { amount: { type: 'integer', minimum } },
        required: ['amount'], additionalProperties: false,
      } },
    }]
    const first = createOllamaToolFallback(offer('lightning_first', 3))!
    const next = createOllamaToolFallback(offer('lightning_second', 3))!
    const changed = createOllamaToolFallback(offer('lightning_second', 8))!
    expect(first.tools[0]?.validator).toBe(next.tools[0]?.validator)
    expect(changed.tools[0]?.validator).not.toBe(next.tools[0]?.validator)
    const call = (name: string, amount: number) => JSON.stringify({
      kind: 'tools', calls: [{ name, arguments: { amount } }],
    })
    expect(parseOllamaToolFallback(call('lightning_first', 4), next)).toBeUndefined()
    expect(parseOllamaToolFallback(call('lightning_second', 4), next)).toMatchObject({ kind: 'tools' })
    expect(parseOllamaToolFallback(call('lightning_second', 4), changed)).toBeUndefined()
    expect(parseOllamaToolFallback(call('lightning_second', 9), changed)).toMatchObject({ kind: 'tools' })
  })

  it('excludes one unsupported tool schema while keeping other safe tools', () => {
    const fallback = createOllamaToolFallback([
      { type: 'function', function: { name: 'safe_tool', parameters: { type: 'object', properties: { query: { type: 'string' } } } } },
      { type: 'function', function: { name: 'pattern_tool', parameters: { type: 'object', properties: { query: { type: 'string', pattern: '^safe' } } } } },
    ])
    expect(fallback?.tools.map(tool => tool.name)).toEqual(['safe_tool'])
  })
})

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  }
})

describe('Phoenix Local Ollama native chat compatibility', () => {
  it('returns a backend-specific timeout for a silent GGUF stream', async () => {
    const llama = await serve((_request, _response) => undefined)
    const proxy = await startPhoenixLocalProxy(Promise.resolve(manager(
      `http://127.0.0.1:${port(llama)}/v1`, 'gemma-4-e2b-it-q4-0',
    )), { port: 0, ggufDeadlineMs: 75 })
    servers.push(proxy)
    const response = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'phoenix-local', messages: [{ role: 'user', content: 'hola' }], stream: true }),
    })
    expect(response.status).toBe(504)
    const payload = await response.json() as { error: { type: string; message: string } }
    expect(payload.error.type).toBe('phoenix_local_timeout')
    expect(payload.error.message).toContain('llama-server')
  })

  it('uses freshly verified residency after startup while preserving the complete native request', async () => {
    const cold = { ...explicitlyNonToolOllama(), contextWindow: 49_152, maxTokens: 2048 }
    if (cold.backend !== 'ollama') throw new Error('Expected Ollama model')
    const warm = { ...cold, residentContextWindow: 49_152, residentBytes: 3_600_000_000, residentVramBytes: 0 }
    let metadata: LocalModelCatalogEntry = cold
    let forwarded: Record<string, unknown> | undefined
    const ollama = await serve(async (request, response) => {
      if (request.url === '/api/ps') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ models: [{ name: cold.ollamaModel, size: 3_600_000_000,
          size_vram: 0, context_length: 49_152 }] }))
        return
      }
      forwarded = await captureRequest(request)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ message: { role: 'assistant', content: 'Hola' },
        done: true, done_reason: 'stop', prompt_eval_count: 12, eval_count: 2 }))
    })
    const url = `http://127.0.0.1:${port(ollama)}/v1`
    const runtime = manager(url, cold.id, cold)
    runtime.selectedModelMetadata = () => metadata
    runtime.ensureRunning = async () => {
      metadata = warm
      return url
    }
    const proxy = await startPhoenixLocalProxy(Promise.resolve(runtime), { port: 0 })
    servers.push(proxy)
    const messages = [{ role: 'system', content: 'Complete cognitive instructions' }, { role: 'user', content: 'Hola' }]
    const response = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'phoenix-local', messages, max_tokens: 64, stream: false }),
    })
    expect(response.status).toBe(200)
    await response.json()
    expect(forwarded).toMatchObject({ messages, options: { num_ctx: 49_152, num_predict: 64 } })
  })

  it('uses the warm physical context for automatic output instead of the old 2048-token planning reserve', async () => {
    const model = { ...explicitlyNonToolOllama(), contextWindow: 49_152, residentContextWindow: 49_152,
      residentBytes: 3_600_000_000, maxTokens: 2048 }
    const requests: Record<string, unknown>[] = []
    const ollama = await serve(async (request, response) => {
      requests.push(await captureRequest(request))
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ message: { role: 'assistant', content: 'Hola' },
        done: true, done_reason: 'stop', prompt_eval_count: 12, eval_count: 2 }))
    })
    const proxy = await startProxy(ollama, 2_000, model)
    const body = JSON.stringify({ model: 'phoenix-local', messages: [{ role: 'user', content: 'Hola' }],
      max_tokens: 2048, stream: false })
    for (const automatic of [true, false]) {
      const response = await fetch(route(proxy), { method: 'POST',
        headers: { 'content-type': 'application/json', ...(automatic ? { 'x-phoenix-local-adaptive-output': '1' } : {}) },
        body })
      expect(response.status).toBe(200)
      await response.json()
    }
    const options = requests[0]?.['options'] as { num_ctx: number; num_predict: number }
    expect(options.num_ctx).toBe(49_152)
    expect(options.num_predict).toBeGreaterThan(2048)
    expect(options.num_predict).toBeLessThan(options.num_ctx)
    expect(requests[1]).toMatchObject({ options: { num_predict: 2048 } })
  })

  it('streams a visible hola from native Ollama and never spends 64 tokens on hidden thinking', async () => {
    let forwarded: Record<string, unknown> | undefined
    let path: string | undefined
    const ollama = await serve(async (request, response) => {
      path = request.url
      forwarded = await captureRequest(request)
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      response.write(JSON.stringify({
        message: { role: 'assistant', content: '¡Hola!' },
        done: false,
      }) + '\n')
      response.end(JSON.stringify({
        message: { role: 'assistant', content: '' },
        done: true,
        done_reason: 'stop',
        prompt_eval_count: 18,
        eval_count: 5,
        prompt_eval_cached_count: 12,
        load_duration: 10_000_000,
        prompt_eval_duration: 40_000_000,
        eval_duration: 200_000_000,
        total_duration: 250_000_000,
      }) + '\n')
    })
    const proxy = await startProxy(ollama)
    const result = await fetch(route(proxy), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local',
        messages: [{ role: 'user', content: 'hola' }],
        stream: true,
        max_tokens: 64,
        reasoning_effort: 'high',
      }),
    })
    expect(result.status).toBe(200)
    expect(result.headers.get('content-type')).toContain('text/event-stream')
    expect(result.headers.get('x-phoenix-local-backend')).toBe('ollama-native')
    const firstVisibleHeader = result.headers.get('x-phoenix-local-first-visible-ms')
    expect(firstVisibleHeader).not.toBeNull()
    expect(Number(firstVisibleHeader)).toBeGreaterThanOrEqual(0)
    const sse = await result.text()
    expect(sse).toContain('¡Hola!')
    expect(sse).toContain('data: [DONE]')
    expect(sse).toContain('"completion_tokens":5')
    expect(sse).toContain('"prompt_tokens_details":{"cached_tokens":12}')
    expect(path).toBe('/api/chat')
    expect(forwarded).toMatchObject({
      model: 'qwen3.5:2b-q4_K_M',
      think: false,
      stream: true,
      options: { num_ctx: 4096, num_predict: 64 },
    })
    expect(forwarded).not.toHaveProperty('reasoning_effort')
    const metadata = await fetch(`http://127.0.0.1:${port(proxy)}/phoenix-local/metadata`, {
      headers: { authorization: 'Bearer phoenix-local' },
    })
    expect(metadata.status).toBe(200)
    const measured = await metadata.json() as { lastNativePass: Record<string, number> }
    expect(measured).toMatchObject({
      lastNativePass: {
        firstNativeEventMs: expect.any(Number), firstVisibleMs: Number(firstVisibleHeader),
        nativeRequestMs: expect.any(Number), nativePasses: 1,
        inputTokens: 18, outputTokens: 5, cachedPromptTokens: 12,
        loadMs: 10, prefillMs: 40, decodeMs: 200, totalMs: 250,
        decodeTokensPerSecond: 25,
      },
    })
    expect(measured.lastNativePass.firstNativeEventMs).toBeLessThanOrEqual(Number(firstVisibleHeader))
    expect(measured.lastNativePass.nativeRequestMs).toBeGreaterThanOrEqual(Number(firstVisibleHeader))
  })

  it.each([true, false])('forwards explicit thinking without changing later requests (stream=%s)', async (stream) => {
    const seen: unknown[] = []
    const ollama = await serve(async (request, response) => {
      const forwarded = await captureRequest(request)
      seen.push(forwarded['think'])
      response.writeHead(200, { 'content-type': stream ? 'application/x-ndjson' : 'application/json' })
      response.end(JSON.stringify({
        message: { role: 'assistant', content: '417', thinking: forwarded['think'] === true ? 'PRIVATE_ANALYSIS' : '' },
        done: true, done_reason: 'stop', prompt_eval_count: 49, eval_count: forwarded['think'] === true ? 197 : 4,
      }) + (stream ? '\n' : ''))
    })
    const proxy = await startProxy(ollama)
    for (const think of [true, false, undefined]) {
      const result = await fetch(route(proxy), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'phoenix-local', stream, think, max_tokens: 512,
          messages: [{ role: 'user', content: 'Return exactly 417.' }] }),
      })
      expect(result.status).toBe(200)
      const body = await result.text()
      expect(body).toContain('417')
      expect(body).not.toContain('PRIVATE_ANALYSIS')
    }
    expect(seen).toEqual([true, false, false])
  })

  it('translates a nonstreaming native reply into a complete OpenAI response', async () => {
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        message: { role: 'assistant', content: 'Hola.' },
        done: true,
        done_reason: 'stop',
        prompt_eval_count: 21,
        prompt_eval_cached_count: 16,
        eval_count: 4,
      }))
    })
    const proxy = await startProxy(ollama)
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local',
        messages: [{ role: 'user', content: 'Responde solo Hola' }],
        stream: false,
        max_tokens: 64,
      }),
    })
    expect(result.status).toBe(200)
    const data = await result.json() as Record<string, unknown>
    expect(data).toMatchObject({
      object: 'chat.completion',
      choices: [{ message: { content: 'Hola.' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 21, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 16 } },
    })
  })

  it('reports an explicit error after exactly one recovery if the model still produces only hidden reasoning', async () => {
    let attempts = 0
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      attempts++
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        message: { role: 'assistant', content: '', thinking: 'invisible analysis' },
        done: true,
        done_reason: 'length',
        eval_count: 64,
      }))
    })
    const proxy = await startProxy(ollama)
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local', stream: false, max_tokens: 64,
        messages: [{ role: 'user', content: 'hola' }],
      }),
    })
    expect(result.status).toBe(502)
    const data = await result.json() as { error: { type: string } }
    expect(data.error.type).toBe('ollama_no_visible_output')
    expect(attempts).toBe(2)
  })

  it.each([true, false])('recovers an empty generation without losing tools or leaking hidden thinking (stream=%s)', async (stream) => {
    const seen: Record<string, unknown>[] = []
    const ollama = await serve(async (request, response) => {
      seen.push(await captureRequest(request))
      const chunk = seen.length === 1 ? {
        message: { role: 'assistant', content: '', thinking: 'PRIVATE_ANALYSIS' },
        done: true, done_reason: 'length', prompt_eval_count: 20, eval_count: 64,
      } : {
        message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'tool_search', arguments: { query: 'diagram' } } }] },
        done: true, done_reason: 'stop', prompt_eval_count: 30, eval_count: 8,
      }
      response.writeHead(200, { 'content-type': stream ? 'application/x-ndjson' : 'application/json' })
      response.end(JSON.stringify(chunk) + (stream ? '\n' : ''))
    })
    const proxy = await startProxy(ollama)
    const tools = [{ type: 'function', function: { name: 'tool_search', parameters: { type: 'object' } } }]
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'phoenix-local', stream, max_tokens: 64, tools,
        messages: [{ role: 'user', content: 'crea un diagrama de flujo' }] }),
    })
    expect(result.status).toBe(200)
    expect(result.headers.get('x-phoenix-local-recovery')).toBe('empty-output')
    const text = await result.text()
    expect(text).toContain('tool_search')
    expect(text).not.toContain('PRIVATE_ANALYSIS')
    expect(text).toContain('"completion_tokens":72')
    if (stream) {
      const header = result.headers.get('x-phoenix-local-first-visible-ms')
      expect(header).not.toBeNull()
      const metadata = await fetch(`http://127.0.0.1:${port(proxy)}/phoenix-local/metadata`, {
        headers: { authorization: 'Bearer phoenix-local' },
      })
      const measured = await metadata.json() as { lastNativePass: Record<string, number> }
      expect(measured.lastNativePass).toMatchObject({
        nativePasses: 2, firstVisibleMs: Number(header),
        inputTokens: 20, outputTokens: 64,
      })
      expect(measured.lastNativePass.firstNativeEventMs).toBeLessThanOrEqual(Number(header))
    }
    expect(seen).toHaveLength(2)
    expect(seen[1]).toMatchObject({ model: seen[0]?.['model'], think: false, tools, options: seen[0]?.['options'] })
    expect((seen[1]?.['messages'] as unknown[]).at(-1)).toEqual({ role: 'user', content: 'crea un diagrama de flujo' })
  })

  it('bridges native tool calls and maps the next OpenAI tool result back by call ID', async () => {
    const seen: Record<string, unknown>[] = []
    const ollama = await serve(async (request, response) => {
      const body = await captureRequest(request)
      seen.push(body)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify(seen.length === 1 ? {
        message: {
          role: 'assistant', content: '',
          tool_calls: [{ function: { name: 'sumar', arguments: { a: 17, b: 25 } } }],
        },
        done: true,
        done_reason: 'stop',
        prompt_eval_count: 40, eval_count: 15,
      } : {
        message: { role: 'assistant', content: '17 + 25 = 42' },
        done: true, done_reason: 'stop', prompt_eval_count: 60, eval_count: 10,
      }))
    })
    const proxy = await startProxy(ollama)
    const headers = { 'content-type': 'application/json' }
    const first = await fetch(route(proxy), {
      method: 'POST', headers,
      body: JSON.stringify({
        model: 'phoenix-local', stream: false,
        messages: [{ role: 'user', content: 'Usa sumar para 17 y 25' }],
        tools: [{ type: 'function', function: { name: 'sumar', parameters: { type: 'object' } } }],
      }),
    })
    expect(first.status).toBe(200)
    const data = await first.json() as { choices: Array<{
      finish_reason: string
      message: { tool_calls: Array<{ id: string; function: { name: string; arguments: string } }> }
    }> }
    expect(data.choices[0]?.finish_reason).toBe('tool_calls')
    const call = data.choices[0]?.message.tool_calls[0]
    expect(call?.function.name).toBe('sumar')
    expect(JSON.parse(call?.function.arguments ?? '{}')).toEqual({ a: 17, b: 25 })
    const second = await fetch(route(proxy), {
      method: 'POST', headers,
      body: JSON.stringify({
        model: 'phoenix-local', stream: false,
        messages: [
          { role: 'user', content: 'Usa sumar para 17 y 25' },
          { role: 'assistant', content: null, tool_calls: data.choices[0]?.message.tool_calls },
          { role: 'tool', tool_call_id: call?.id, content: '42' },
        ],
      }),
    })
    expect(second.status).toBe(200)
    expect((await second.json() as { choices: Array<{ message: { content: string } }> }).choices[0]?.message.content)
      .toBe('17 + 25 = 42')
    expect(seen[1]).toMatchObject({
      messages: [
        { role: 'user' },
        { role: 'assistant', tool_calls: [{ function: { name: 'sumar', arguments: { a: 17, b: 25 } } }] },
        { role: 'tool', tool_name: 'sumar', content: '42' },
      ],
      think: false,
    })
  })

  it('buffers a constrained fallback and emits only a schema-valid offered tool call', async () => {
    let forwarded: Record<string, unknown> | undefined
    const ollama = await serve(async (request, response) => {
      forwarded = await captureRequest(request)
      const envelope = JSON.stringify({ kind: 'tools', calls: [{ name: 'sumar', arguments: { a: 17, b: 25 } }] })
      const split = Math.floor(envelope.length / 2)
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      response.write(JSON.stringify({ message: { content: envelope.slice(0, split) }, done: false }) + '\n')
      response.end(JSON.stringify({
        message: { content: envelope.slice(split) }, done: true, done_reason: 'stop', prompt_eval_count: 30, eval_count: 20,
      }) + '\n')
    })
    const proxy = await startProxy(ollama, 2_000, explicitlyNonToolOllama())
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local', stream: true, max_tokens: 64,
        messages: [{ role: 'user', content: 'Suma 17 y 25.' }],
        tools: [{ type: 'function', function: {
          name: 'sumar', description: 'Sum two integers.',
          parameters: { type: 'object', properties: { a: { type: 'integer' }, b: { type: 'integer' } }, required: ['a', 'b'], additionalProperties: false },
        } }],
      }),
    })
    expect(result.status).toBe(200)
    const sse = await result.text()
    expect(sse).toContain('"finish_reason":"tool_calls"')
    expect(sse).toContain('"name":"sumar"')
    expect(sse).toContain('"arguments":"{\\"a\\":17,\\"b\\":25}"')
    expect(sse).not.toContain('kind')
    expect(forwarded).not.toHaveProperty('tools')
    expect(forwarded).toMatchObject({
      format: { properties: { calls: { items: { anyOf: [{ properties: { name: { enum: ['sumar'] } } }] } } } },
    })
    const forwardedMessages = forwarded?.['messages'] as Array<{ role?: string; content?: string }> | undefined
    expect(forwardedMessages?.[0]).toMatchObject({ role: 'system' })
    expect(forwardedMessages?.[0]?.content).toContain('sumar')
  })

  it('rejects fallback calls whose arguments do not satisfy the offered schema', async () => {
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ message: {
        role: 'assistant', content: JSON.stringify({ kind: 'tools', calls: [{ name: 'sumar', arguments: { a: '17', b: 25 } }] }),
      }, done: true, done_reason: 'stop' }))
    })
    const proxy = await startProxy(ollama, 2_000, explicitlyNonToolOllama())
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local', stream: false, messages: [{ role: 'user', content: 'Suma 17 y 25.' }],
        tools: [{ type: 'function', function: {
          name: 'sumar', parameters: { type: 'object', properties: { a: { type: 'integer' }, b: { type: 'integer' } }, required: ['a', 'b'], additionalProperties: false },
        } }],
      }),
    })
    expect(result.status).toBe(502)
    expect((await result.json() as { error: { type: string } }).error.type).toBe('invalid_tool_fallback')
  })

  it('returns validated structured final text without treating it as a tool call', async () => {
    let forwarded: Record<string, unknown> | undefined
    const ollama = await serve(async (request, response) => {
      forwarded = await captureRequest(request)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ message: {
        role: 'assistant', content: JSON.stringify({ kind: 'final', text: '17 + 25 = 42' }),
      }, done: true, done_reason: 'stop', prompt_eval_count: 30, eval_count: 8 }))
    })
    const proxy = await startProxy(ollama, 2_000, explicitlyNonToolOllama())
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'phoenix-local', stream: false, messages: [{ role: 'user', content: 'Suma 17 y 25.' }],
        tools: [{ type: 'function', function: { name: 'sumar', parameters: { type: 'object' } } }] }),
    })
    expect(result.status).toBe(200)
    expect(await result.json()).toMatchObject({ choices: [{ message: { content: '17 + 25 = 42' }, finish_reason: 'stop' }] })
    expect(forwarded).not.toHaveProperty('tools')
  })

  it('keeps tool_choice none out of the fallback and reports unsupported forced choices', async () => {
    let forwarded: Record<string, unknown> | undefined
    let calls = 0
    const ollama = await serve(async (request, response) => {
      calls++
      forwarded = await captureRequest(request)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ message: { role: 'assistant', content: 'Respuesta normal.' }, done: true, done_reason: 'stop' }))
    })
    const proxy = await startProxy(ollama, 2_000, explicitlyNonToolOllama())
    const tools = [{ type: 'function', function: { name: 'sumar', parameters: { type: 'object' } } }]
    const none = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'phoenix-local', stream: false, tool_choice: 'none', tools,
        messages: [{ role: 'user', content: 'Hola.' }] }),
    })
    expect(none.status).toBe(200)
    expect(forwarded).not.toHaveProperty('tools')
    expect(forwarded).not.toHaveProperty('format')
    const forced = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'phoenix-local', stream: false, tool_choice: 'required', tools,
        messages: [{ role: 'user', content: 'Usa sumar.' }] }),
    })
    expect(forced.status).toBe(400)
    expect((await forced.json() as { error: { type: string } }).error.type).toBe('tool_choice_unsupported')
    expect(calls).toBe(1)
  })

  it('continues a normal local streaming answer once without changing the other providers', async () => {
    const requests: Record<string, unknown>[] = []
    const ollama = await serve(async (request, response) => {
      const body = await captureRequest(request)
      requests.push(body)
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      const first = requests.length === 1
      response.write(JSON.stringify({
        message: { role: 'assistant', content: first ? 'La respuesta ' : 'continúa.' },
        done: false,
      }) + '\n')
      response.end(JSON.stringify({
        message: { role: 'assistant', content: '' },
        done: true,
        done_reason: first ? 'length' : 'stop',
        prompt_eval_count: first ? 20 : 30,
        prompt_eval_cached_count: first ? 10 : 25,
        eval_count: first ? 768 : 12,
      }) + '\n')
    })
    const proxy = await startProxy(ollama)
    const result = await fetch(route(proxy), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-phoenix-local-auto-continue': '1',
      },
      body: JSON.stringify({
        model: 'phoenix-local',
        stream: true,
        max_tokens: 768,
        messages: [{ role: 'user', content: 'Explica esto' }],
      }),
    })
    expect(result.status).toBe(200)
    const sse = await result.text()
    expect(sse).toContain('La respuesta ')
    expect(sse).toContain('continúa.')
    expect(sse).toContain('"finish_reason":"stop"')
    expect(sse).not.toContain('"finish_reason":"length"')
    expect(sse).toContain('"completion_tokens":780')
    expect(sse).toContain('"prompt_tokens":50')
    expect(sse).toContain('"prompt_tokens_details":{"cached_tokens":35}')
    expect(requests).toHaveLength(2)
    expect(requests[0]).toMatchObject({ think: false, options: { num_predict: 768 } })
    expect(requests[1]).toMatchObject({
      think: false,
      messages: [
        { role: 'user', content: 'Explica esto' },
        { role: 'assistant', content: 'La respuesta ' },
        { role: 'user' },
      ],
    })
  })

  it('continues a nonstreaming local response and reports combined usage', async () => {
    let calls = 0
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      calls++
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        message: { role: 'assistant', content: calls === 1 ? 'Primera parte. ' : 'Segunda parte.' },
        done: true, done_reason: calls === 1 ? 'length' : 'stop',
        prompt_eval_count: 10, eval_count: calls === 1 ? 768 : 15,
      }))
    })
    const proxy = await startProxy(ollama)
    const result = await fetch(route(proxy), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-phoenix-local-auto-continue': '1' },
      body: JSON.stringify({
        model: 'phoenix-local', stream: false, max_tokens: 768,
        messages: [{ role: 'user', content: 'Explica esto' }],
      }),
    })
    expect(result.status).toBe(200)
    expect(await result.json()).toMatchObject({
      choices: [{ message: { content: 'Primera parte. Segunda parte.' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 783 },
    })
    expect(calls).toBe(2)
  })

  it('honors an explicit 64-token limit and does not auto-continue', async () => {
    let calls = 0
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      calls++
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        message: { role: 'assistant', content: 'Texto parcial' },
        done: true, done_reason: 'length', eval_count: 64,
      }))
    })
    const proxy = await startProxy(ollama)
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local', stream: false, max_tokens: 64,
        messages: [{ role: 'user', content: 'Explica esto' }],
      }),
    })
    expect(result.status).toBe(200)
    expect(await result.json()).toMatchObject({
      choices: [{ message: { content: 'Texto parcial' }, finish_reason: 'length' }],
      usage: { completion_tokens: 64 },
    })
    expect(calls).toBe(1)
  })

  it('keeps a slow but active Ollama stream open beyond the previous 90-second-style absolute deadline', async () => {
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      for (let part = 0; part < 4; part++) {
        response.write(JSON.stringify({
          message: { role: 'assistant', content: String(part) },
          done: false,
        }) + '\n')
        await new Promise<void>((resolve) => { setTimeout(resolve, 75) })
      }
      response.end(JSON.stringify({
        message: { role: 'assistant', content: '' },
        done: true, done_reason: 'stop', prompt_eval_count: 20, eval_count: 4,
      }) + '\n')
    })
    // Each chunk arrives within 180 ms, but the complete answer takes >300 ms.
    const proxy = await startProxy(ollama, 180)
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local', stream: true, max_tokens: 768,
        messages: [{ role: 'user', content: 'Responde en varias partes' }],
      }),
    })
    expect(result.status).toBe(200)
    const sse = await result.text()
    expect(sse).toContain('"content":"0"')
    expect(sse).toContain('"content":"3"')
    expect(sse).toContain('"finish_reason":"stop"')
    expect(sse).toContain('data: [DONE]')
  })

  it('allows slow non-streaming Ollama inference to exceed the streaming idle threshold', async () => {
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      await new Promise<void>((resolve) => { setTimeout(resolve, 220) })
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        message: { role: 'assistant', content: 'Respuesta completa.' },
        done: true, done_reason: 'stop', prompt_eval_count: 20, eval_count: 50,
      }))
    })
    const proxy = await startProxy(ollama, 80)
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local', stream: false, max_tokens: 768,
        messages: [{ role: 'user', content: 'Explica RAM y memoria virtual' }],
      }),
    })
    expect(result.status).toBe(200)
    expect(await result.json()).toMatchObject({
      choices: [{ message: { content: 'Respuesta completa.' }, finish_reason: 'stop' }],
    })
  })

  it.each([false, true])('releases a timed-out inference lease and accepts the next request (prefill=%s)', async (prefill) => {
    const model = explicitlyNonToolOllama()
    if (model.backend !== 'ollama') throw new Error('Expected Ollama model')
    const seen: Record<string, unknown>[] = []
    const ollama = await serve(async (request, response) => {
      seen.push(await captureRequest(request))
      if (seen.length === 1) return
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      response.end(JSON.stringify({ message: { role: 'assistant', content: 'Recuperado' },
        done: true, done_reason: 'stop', prompt_eval_count: 18, eval_count: 3 }) + '\n')
    })
    const runtime = manager(`http://127.0.0.1:${port(ollama)}/v1`, model.id, model)
    let active = 0
    runtime.acquireInference = () => {
      expect(active).toBe(0)
      active++
      return () => { active-- }
    }
    const proxy = await startPhoenixLocalProxy(Promise.resolve(runtime), { port: 0, ollamaDeadlineMs: 300, ollamaPrefillCommentMs: 10 })
    servers.push(proxy)
    const messages = [{ role: 'system', content: 'Complete cognitive instructions' }, { role: 'user', content: 'Hola' }]
    const send = () => fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json', ...(prefill ? { 'x-phoenix-local-prefill-stream': '1' } : {}) },
      body: JSON.stringify({ model: 'phoenix-local', stream: true, max_tokens: 64, messages }),
    })
    const first = await send()
    expect(first.status).toBe(prefill ? 200 : 504)
    expect(await first.text()).toContain('phoenix_local_timeout')
    expect(active).toBe(0)
    const second = await send()
    expect(second.status).toBe(200)
    expect(await second.text()).toContain('Recuperado')
    expect(seen).toHaveLength(2)
    expect(seen[1]?.messages).toEqual(messages)
    expect(seen[0]?.messages).toEqual(seen[1]?.messages)
    expect(active).toBe(0)
  })

  it('returns a bounded timeout error rather than waiting five minutes on a hung native service', async () => {
    const ollama = await serve((_request, _response) => {
      // Simulate an Ollama daemon accepting a request without returning headers.
    })
    const proxy = await startProxy(ollama, 100)
    const result = await fetch(route(proxy), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local', messages: [{ role: 'user', content: 'hola' }],
      }),
    })
    expect(result.status).toBe(504)
    const error = await result.json() as { error: { type: string } }
    expect(error.error.type).toBe('phoenix_local_timeout')
  })
})
