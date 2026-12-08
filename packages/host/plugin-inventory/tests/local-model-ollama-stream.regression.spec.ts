import { once } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getLocalModel } from '../src/local-model/catalog.js'
import { createInferenceAdmission, LocalInferenceAdmissionError, localInferenceAdmission } from '../src/local-model/inference-admission.js'
import { forgetNativePromptCalibration, getNativeLocalMetrics, nativePromptTokensPerChar } from '../src/local-model/ollama-native-chat.ts'
import { createOllamaToolFallback } from '../src/local-model/ollama-tool-fallback.ts'
import { startPhoenixLocalProxy } from '../src/local-model/proxy.js'
import type { LocalModelRuntimeManager } from '../src/local-model/manager.js'
import type { LocalModelCatalogEntry } from '../src/local-model/types.js'

const servers: Server[] = []

function port(server: Server): number {
  return (server.address() as AddressInfo).port
}

async function serve(handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>): Promise<Server> {
  const server = createServer((request, response) => {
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

function sendLocalHello(proxy: Server): Promise<Response> {
  return fetch(route(proxy), {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(1_000),
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hola' }] }),
  })
}

describe('Phoenix Local Ollama native chat compatibility', () => {
  it.each([false, true])('accounts for Ollama inactivity only after the chat reader resumes (stall: %s)', async (stallAfterResume) => {
    const upstream = await serve(async (request, response) => {
      await captureRequest(request)
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      response.write(JSON.stringify({ message: { content: 'Primera parte.' } }) + '\n')
      if (!stallAfterResume) {
        response.end(JSON.stringify({
          message: { content: ' Segunda parte.' }, done: true, done_reason: 'stop',
        }) + '\n')
      }
    })
    const deadline = 150
    const proxy = await startProxy(upstream, deadline)
    let resume: ReturnType<typeof setTimeout> | undefined
    let resumed = false
    proxy.prependOnceListener('request', (_request: IncomingMessage, response: ServerResponse) => {
      let paused = true
      Object.defineProperty(response, 'writableNeedDrain', { get: () => paused })
      response.on('newListener', (event: string | symbol) => {
        if (event !== 'drain' || resume !== undefined) return
        resume = setTimeout(() => {
          paused = false
          resumed = true
          response.emit('drain')
        }, deadline * 2)
      })
    })
    try {
      const result = await fetch(route(proxy), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'hola' }], stream: true }),
        signal: AbortSignal.timeout(3_000),
      })
      if (stallAfterResume) {
        await expect(result.text()).rejects.toBeInstanceOf(TypeError)
      } else {
        const body = await result.text()
        expect(body).toContain('Segunda parte.')
        expect(body).toContain('data: [DONE]')
      }
      expect(resumed).toBe(true)
    } finally {
      if (resume !== undefined) clearTimeout(resume)
    }
  })

  it('rejects malformed Ollama envelopes before memory admission but still admits valid requests', async () => {
    const cold = manager('http://127.0.0.1:1/v1')
    const start = vi.spyOn(cold, 'ensureRunning')
    const admit = vi.spyOn(localInferenceAdmission, 'acquire').mockRejectedValue(
      new LocalInferenceAdmissionError('memory-pressure', 'Synthetic memory pressure'),
    )
    try {
      const proxy = await startPhoenixLocalProxy(Promise.resolve(cold), { port: 0 })
      servers.push(proxy)
      const send = (body: string) => fetch(route(proxy), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body,
      })
      for (const body of ['{"messages":', '{"messages":"hola"}', '[]']) {
        const result = await send(body)
        expect(result.status).toBe(400)
        expect(await result.json()).toMatchObject({ error: { type: 'invalid_request' } })
      }
      const messages = [{ role: 'user', content: 'hola' }]
      for (const [field, value] of [
        ['max_tokens', 0.5], ['max_tokens', 0], ['max_tokens', -1],
        ['max_completion_tokens', '64'], ['max_completion_tokens', 2 ** 53],
      ] as const) {
        const result = await send(JSON.stringify({ messages, [field]: value }))
        expect(result.status).toBe(400)
        expect(await result.json()).toMatchObject({ error: { type: 'invalid_output_budget' } })
      }
      expect(admit).not.toHaveBeenCalled()

      const valid = await send(JSON.stringify({ messages, max_tokens: 1 }))
      expect(valid.status).toBe(429)
      expect(await valid.json()).toMatchObject({ error: { type: 'phoenix_local_memory_pressure' } })
      expect(admit).toHaveBeenCalledTimes(1)
      expect(start).not.toHaveBeenCalled()
    } finally {
      admit.mockRestore()
    }
  })

  it.each(['{"messages":', '[]'])('rejects a malformed GGUF chat body without waking the backend: %s', async (body) => {
    let starts = 0
    const cold = manager('http://127.0.0.1:1/v1', 'gemma-4-e2b-it-q4-0')
    cold.ensureRunning = async () => {
      starts++
      throw new Error('An invalid request must not wake the backend')
    }
    const proxy = await startPhoenixLocalProxy(Promise.resolve(cold), { port: 0 })
    servers.push(proxy)
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
    })
    expect(starts).toBe(0)
    expect(result.status).toBe(400)
    expect(await result.json()).toMatchObject({ error: { type: 'phoenix_local_invalid_request' } })
  })

  it.each(['llama-server', 'strata'] as const)('rechecks RAM after %s starts before forwarding', async (engine) => {
    let freeBytes = 1_000_000
    const queue = createInferenceAdmission({
      sampleMemory: () => ({ freeBytes, totalBytes: 2_000_000 }),
      minFreeMemoryBytes: 100_000, reserveFraction: 0, memoryRetryMs: 0,
    })
    const admit = vi.spyOn(localInferenceAdmission, 'acquire').mockImplementation(request => queue.acquire(request))
    let forwarded = 0
    try {
      const backend = await serve((_request, response) => {
        forwarded++
        response.setHeader('content-type', 'application/json')
        response.end('{"model":"fixture","choices":[]}')
      })
      const baseUrl = `http://127.0.0.1:${port(backend)}/v1`
      const strata: LocalModelCatalogEntry = {
        backend: 'strata', id: 'strata:memory-fixture', displayName: 'Fixture', strataId: 'memory-fixture',
        strataModelName: 'Fixture', sizeBytes: 1_000_000, estimatedRamBytes: 2_000_000,
        contextWindow: 4096, maxTokens: 512, capabilities: ['completion'], recommended: false,
      }
      const cold = engine === 'strata' ? manager(baseUrl, strata.id, strata) : manager(baseUrl, 'gemma-4-e2b-it-q4-0')
      const before = cold.snapshot()
      cold.snapshot = () => ({ ...before, baseUrl, port: port(backend) })
      let pressureDuringStartup = true
      cold.ensureRunning = async () => {
        if (pressureDuringStartup) freeBytes = 1
        return baseUrl
      }
      const proxy = await startPhoenixLocalProxy(Promise.resolve(cold), { port: 0 })
      servers.push(proxy)
      const send = () => fetch(route(proxy), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(1_000),
        body: JSON.stringify({ messages: [{ role: 'user', content: 'hola' }], stream: false }),
      })
      const blocked = await send()
      expect(blocked.status).toBe(429)
      expect(await blocked.json()).toMatchObject({ error: { type: 'phoenix_local_memory_pressure' } })
      expect(forwarded).toBe(0)
      freeBytes = 1_000_000
      pressureDuringStartup = false
      const accepted = await send()
      expect(accepted.status).toBe(200)
      await accepted.text()
      expect(forwarded).toBe(1)
    } finally {
      admit.mockRestore()
    }
  })

  it.each([
    { modelId: 'gemma-4-e2b-it-q4-0', mode: 'off' },
    { modelId: 'qwen3.5-2b-ollama-q4-k-m', mode: 'off' },
    { modelId: 'gemma-4-e2b-it-q4-0', mode: 'on-demand' },
    { modelId: 'qwen3.5-2b-ollama-q4-k-m', mode: 'on-demand' },
  ] as const)('does not dispatch after local startup is interrupted ($modelId, $mode)', async ({ modelId, mode }) => {
    let forwarded = 0
    const backend = await serve((_request, response) => {
      forwarded++
      response.setHeader('content-type', 'application/json')
      response.end('{"done":true,"message":{"role":"assistant","content":"ok"},"choices":[]}')
    })
    const base = `http://127.0.0.1:${port(backend)}/v1`
    const runtime = manager(base, modelId)
    const initial = runtime.snapshot()
    let stopped = false
    let interrupt = true
    runtime.snapshot = () => stopped ? { ...initial, mode, phase: 'ready' } : initial
    runtime.ensureRunning = async () => {
      stopped = interrupt
      return base
    }
    const proxy = await startPhoenixLocalProxy(Promise.resolve(runtime), { port: 0 })
    servers.push(proxy)
    const send = () => sendLocalHello(proxy)
    const result = await send()
    expect(result.status).toBe(503)
    expect(await result.json()).toMatchObject({
      error: { type: mode === 'off' ? 'phoenix_local_disabled' : 'phoenix_local_not_running' },
    })
    expect(forwarded).toBe(0)

    interrupt = false
    stopped = false
    const retry = await send()
    expect(retry.status).toBe(200)
    await retry.text()
    expect(forwarded).toBe(1)
  })

  it.each(['gemma-4-e2b-it-q4-0', 'qwen3.5-2b-ollama-q4-k-m'])(
    'does not forward to an endpoint replaced during startup (%s)', async (modelId) => {
      const calls = { old: 0, current: 0 }
      const makeBackend = (id: keyof typeof calls) => serve((_request, response) => {
        calls[id]++
        response.setHeader('content-type', 'application/json')
        response.end('{"done":true,"message":{"role":"assistant","content":"ok"},"choices":[]}')
      })
      const old = await makeBackend('old')
      const current = await makeBackend('current')
      const previousUrl = `http://127.0.0.1:${port(old)}/v1`
      const nextUrl = `http://127.0.0.1:${port(current)}/v1`
      const runtime = manager(previousUrl, modelId)
      const snapshot = runtime.snapshot()
      let publishedUrl = previousUrl
      runtime.snapshot = () => ({ ...snapshot, baseUrl: publishedUrl })
      runtime.ensureRunning = async () => {
        const startedUrl = publishedUrl
        publishedUrl = nextUrl
        return startedUrl
      }
      const proxy = await startPhoenixLocalProxy(Promise.resolve(runtime), { port: 0 })
      servers.push(proxy)
      const send = () => sendLocalHello(proxy)
      const replaced = await send()
      expect(replaced.status).toBe(503)
      expect(await replaced.json()).toMatchObject({ error: { type: 'phoenix_local_endpoint_changed' } })
      expect(calls).toEqual({ old: 0, current: 0 })
      const retry = await send()
      expect(retry.status).toBe(200)
      await retry.text()
      expect(calls).toEqual({ old: 0, current: 1 })
    },
  )

  it('returns a numeric budget breakdown for a rejected native Ollama turn without dispatching it', async () => {
    const model = getLocalModel('qwen3.5-2b-ollama-q4-k-m')
    if (model?.backend !== 'ollama') throw new Error('Expected an Ollama fixture')
    const engine = vi.fn((_request: IncomingMessage, response: ServerResponse) => { response.end('{}') })
    const server = await serve(engine)
    const proxy = await startProxy(server, 2000, { ...model, contextWindow: 4096, maxTokens: 512 })
    const response = await fetch(route(proxy), {
      method: 'POST', signal: AbortSignal.timeout(1000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'system', content: 'SYNTHETIC-PRIVATE-FIXTURE '.repeat(2000) }],
        max_tokens: 256,
      }),
    })
    expect(response.status).toBe(413)
    const body = await response.text()
    expect(body).not.toContain('SYNTHETIC-PRIVATE-FIXTURE')
    const parsed = JSON.parse(body) as { error: { type: string; context_budget: Record<string, number> } }
    expect(parsed.error).toMatchObject({
      type: 'local_context_exceeded',
      context_budget: {
        window_tokens: 4096, output_tokens: 256, framing_reserve_tokens: 512,
        estimated_prompt_tokens: expect.any(Number) as unknown,
        required_tokens: expect.any(Number) as unknown,
      },
    })
    const budget = parsed.error.context_budget
    expect(budget['required_tokens']).toBe((budget['estimated_prompt_tokens'] ?? 0) + 768)
    expect(budget['required_tokens']).toBeGreaterThan(4096)
    expect(engine).not.toHaveBeenCalled()
  })

  it.each(['/chat/completions', '/responses'])('rechecks a smaller GGUF window after startup for %s', async (suffix) => {
    const model = getLocalModel('gemma-4-e2b-it-q4-0')
    if (model?.backend !== 'llama-server') throw new Error('Expected a GGUF fixture')
    let metadata = { ...model, contextWindow: 8192 }
    const seen: Array<{ url: string | undefined; budget: string | string[] | undefined }> = []
    const backend = await serve((request, response) => {
      seen.push({ url: request.url, budget: request.headers['x-phoenix-local-context-window'] })
      response.end('{}')
    })
    const base = `http://127.0.0.1:${port(backend)}/v1`
    const runtime = manager(base, model.id, model)
    runtime.selectedModelMetadata = () => metadata
    runtime.ensureRunning = async () => {
      metadata = { ...metadata, contextWindow: 4096 }
      return base
    }
    const proxy = await startPhoenixLocalProxy(Promise.resolve(runtime), { port: 0 })
    servers.push(proxy)
    const send = (budget: string) => fetch(`http://127.0.0.1:${port(proxy)}/v1${suffix}`, {
      method: 'POST', signal: AbortSignal.timeout(1000),
      headers: { 'content-type': 'application/json', 'x-phoenix-local-context-window': budget },
      body: JSON.stringify(suffix === '/responses' ? { input: 'hola' } : { messages: [{ role: 'user', content: 'hola' }] }),
    })
    const stale = await send('8192')
    expect(stale.status).toBe(413)
    expect(await stale.json()).toMatchObject({ error: { type: 'local_context_exceeded' } })
    expect(seen).toEqual([])
    const fitted = await send('4096')
    expect(fitted.status).toBe(200)
    await fitted.text()
    expect(seen).toEqual([{ url: `/v1${suffix}`, budget: undefined }])
  })

  it.each([false, true])('keeps a GGUF stream alive during downstream pause (stall: %s)', async (stallAfterResume) => {
    let backendResponse: ServerResponse | undefined
    const llama = await serve(async (request, response) => {
      await captureRequest(request)
      backendResponse = response
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write('data: {"content":"Primera parte."}\n\n')
    })
    const deadline = 150
    const proxy = await startPhoenixLocalProxy(Promise.resolve(manager(
      `http://127.0.0.1:${port(llama)}/v1`, 'gemma-4-e2b-it-q4-0',
    )), { port: 0, ggufDeadlineMs: deadline })
    servers.push(proxy)
    let timer: ReturnType<typeof setTimeout> | undefined
    let resumed = false
    proxy.prependOnceListener('request', (_request: IncomingMessage, response: ServerResponse) => {
      const write = response.write.bind(response)
      response.write = ((chunk: Uint8Array) => {
        const ready = write(chunk)
        if (timer !== undefined) return ready
        timer = setTimeout(() => {
          resumed = true
          response.emit('drain')
          if (!stallAfterResume) backendResponse?.end('data: {"content":"Segunda parte."}\n\ndata: [DONE]\n\n')
        }, deadline * 2)
        return false
      }) as ServerResponse['write']
    })
    try {
      const result = await fetch(route(proxy), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'hola' }], stream: true }),
        signal: AbortSignal.timeout(3_000),
      })
      if (stallAfterResume) {
        await expect(result.text()).rejects.toBeInstanceOf(TypeError)
      } else {
        const body = await result.text()
        expect(body).toContain('Segunda parte.')
        expect(body).toContain('data: [DONE]')
      }
      expect(resumed).toBe(true)
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  })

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
    const sse = await result.text()
    expect(sse).toContain('¡Hola!')
    expect(sse).toContain('data: [DONE]')
    expect(sse).toContain('"completion_tokens":5')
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
    const report = await metadata.json() as { lastNativePass: Record<string, number> }
    const pass = report.lastNativePass
    expect(pass).toMatchObject({
      inputTokens: 18, outputTokens: 5, cachedPromptTokens: 12,
      loadMs: 10, prefillMs: 40, decodeMs: 200, totalMs: 250, decodeTokensPerSecond: 25,
    })
    const { gatewayQueueMs, gatewayRuntimeWaitMs, gatewayBeforeDispatchMs, firstDeliveredFromQueueMs,
      firstGeneratedMs, firstDeliveredMs } = pass
    if (gatewayQueueMs === undefined || gatewayRuntimeWaitMs === undefined || gatewayBeforeDispatchMs === undefined
      || firstDeliveredFromQueueMs === undefined || firstGeneratedMs === undefined || firstDeliveredMs === undefined) {
      throw new Error('Missing measured local timing phases')
    }
    expect(gatewayQueueMs).toBeGreaterThanOrEqual(0)
    expect(gatewayRuntimeWaitMs).toBeGreaterThanOrEqual(0)
    expect(gatewayBeforeDispatchMs).toBeGreaterThanOrEqual(gatewayQueueMs + gatewayRuntimeWaitMs)
    expect(firstDeliveredMs).toBeGreaterThanOrEqual(firstGeneratedMs)
    expect(firstDeliveredFromQueueMs).toBeCloseTo(gatewayBeforeDispatchMs + firstDeliveredMs, 6)
  })

  it('rejects an oversized ordinary Ollama reply before its nonstreaming body finishes', async () => {
    const disconnected = Promise.withResolvers<undefined>()
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      response.once('close', () => { disconnected.resolve(undefined) })
      response.writeHead(200, { 'content-type': 'application/json' })
      response.write('{"message":{"content":"' + 'x'.repeat(4 * 1024 * 1024))
      // Keep the response open: a capped reader must not wait for EOF.
    })
    const proxy = await startProxy(ollama)
    const response = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hola' }], stream: false }),
      signal: AbortSignal.timeout(1_000),
    })
    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({ error: { type: 'oversized_ollama_response' } })
    await disconnected.promise
  })

  it('preserves an Ollama rejection without waiting for an oversized error body to finish', async () => {
    const disconnected = Promise.withResolvers<undefined>()
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      response.once('close', () => { disconnected.resolve(undefined) })
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      response.write('Solicitud inválida: ' + 'x'.repeat(900) + 'outside-preview')
    })
    const proxy = await startProxy(ollama)
    const response = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hola' }], stream: false }),
      signal: AbortSignal.timeout(1_000),
    })
    expect(response.status).toBe(400)
    const body = await response.json() as { error: { message: string } }
    expect(body.error.message).toContain('Solicitud inválida:')
    expect(body.error.message).not.toContain('outside-preview')
    await disconnected.promise
  })

  it('returns a known Ollama rejection when the optional short error body stalls', async () => {
    const disconnected = Promise.withResolvers<undefined>()
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      response.once('close', () => { disconnected.resolve(undefined) })
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      response.write('Opción inválida')
    })
    const proxy = await startProxy(ollama)
    const response = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hola' }], stream: false }),
      signal: AbortSignal.timeout(1_000),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { message: 'Ollama rechazó la solicitud (HTTP 400): Opción inválida' } })
    await disconnected.promise
  })

  it.each([false, true])('preserves the answer without publishing malformed token usage (stream: %s)', async (stream) => {
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      response.writeHead(200, { 'content-type': stream ? 'application/x-ndjson' : 'application/json' })
      response.end(JSON.stringify({ done: true, done_reason: 'stop',
        message: { role: 'assistant', content: 'Resultado local.' },
        prompt_eval_count: '17', eval_count: -3,
      }) + (stream ? '\n' : ''))
    })
    const proxy = await startProxy(ollama)
    const response = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hola' }], stream }),
    })
    expect(response.status).toBe(200)
    const output = await response.text()
    expect(output).toContain('Resultado local.')
    expect(output).toContain('"usage":{"prompt_tokens":0,"completion_tokens":0,"total_tokens":0}')
    if (stream) expect(output).toContain('data: [DONE]')
  })

  it.each([
    { stream: false, input: 18, cached: 19 },
    { stream: true, input: undefined, cached: 5 },
    { stream: true, input: 18, cached: 0 },
  ])('reports native cache hits only within a verified prompt total (%j)', async ({ stream, input, cached }) => {
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      response.writeHead(200, { 'content-type': stream ? 'application/x-ndjson' : 'application/json' })
      response.end(JSON.stringify({
        message: { content: 'Resultado local.' }, done: true, prompt_eval_count: input,
        prompt_eval_cached_count: cached, eval_count: 4,
      }) + (stream ? '\n' : ''))
    })
    const proxy = await startProxy(ollama)
    const answer = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stream, messages: [{ role: 'user', content: 'Pregunta sintética' }] }),
    })
    expect(answer.status).toBe(200)
    expect(await answer.text()).toContain('Resultado local.')
    const metrics = getNativeLocalMetrics('qwen3.5:2b-q4_K_M')
    expect(metrics).toMatchObject({ outputTokens: 4 })
    if (input !== undefined && cached <= input) expect(metrics).toHaveProperty('cachedPromptTokens', cached)
    else expect(metrics).not.toHaveProperty('cachedPromptTokens')
  })

  it.each([false, true])('ignores malformed native timing without changing valid reply usage (stream=%s)', async (stream) => {
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      response.writeHead(200, { 'content-type': stream ? 'application/x-ndjson' : 'application/json' })
      response.end(JSON.stringify({
        message: { content: 'Respuesta de prueba.' }, done: true, prompt_eval_count: 18, eval_count: 4,
        load_duration: 0, prompt_eval_duration: '2000000', eval_duration: 4_000_000, total_duration: null,
      }) + (stream ? '\n' : ''))
    })
    const proxy = await startProxy(ollama)
    const answer = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stream, messages: [{ role: 'user', content: 'Consulta sintética.' }] }),
    })
    expect(answer.status).toBe(200)
    const output = await answer.text()
    expect(output).toContain('Respuesta de prueba.')
    expect(output).toContain('"prompt_tokens":18')
    const metrics = getNativeLocalMetrics('qwen3.5:2b-q4_K_M')
    expect(metrics).toMatchObject({ inputTokens: 18, outputTokens: 4, loadMs: 0, decodeMs: 4, decodeTokensPerSecond: 1000 })
    expect(metrics).not.toHaveProperty('prefillMs')
    expect(metrics).not.toHaveProperty('totalMs')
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
      usage: { prompt_tokens: 21, completion_tokens: 4 },
    })
  })

  it('reports an explicit error if the model produces only hidden reasoning', async () => {
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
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

  it.each([
    ['duplicate result', [{ role: 'tool', tool_call_id: 'sum-1', content: '43' }], false],
    ['stale result', [{ role: 'user', content: 'Next turn' }, { role: 'tool', tool_call_id: 'sum-1', content: '43' }], false],
    ['duplicate call ID', [], true],
  ] as const)('rejects %s before forwarding tool history', async (_kind, tail, duplicateCall) => {
    let forwarded = 0
    const ollama = await serve((_, response) => {
      forwarded++
      response.end(JSON.stringify({ done: true, message: { role: 'assistant', content: '42' } }))
    })
    const proxy = await startProxy(ollama)
    const call = { id: 'sum-1', type: 'function', function: { name: 'sumar', arguments: '{"a":17,"b":25}' } }
    const response = await fetch(route(proxy), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'phoenix-local', messages: [
        { role: 'user', content: 'Sumar' },
        { role: 'assistant', tool_calls: duplicateCall ? [call, call] : [call] },
        ...(tail[0]?.role === 'user' ? [] : [{ role: 'tool', tool_call_id: 'sum-1', content: '42' }]),
        ...tail,
      ] }),
    })
    expect(response.status).toBe(400)
    expect(await response.text()).toContain('invalid_tool_history')
    expect(forwarded).toBe(0)
  })

  it('correlates distinct results in a batch and permits the same provider ID in a later batch', async () => {
    let forwarded: Record<string, unknown> = {}
    const ollama = await serve(async (request, response) => {
      forwarded = await captureRequest(request)
      response.end(JSON.stringify({ done: true, message: { role: 'assistant', content: '92' } }))
    })
    const proxy = await startProxy(ollama)
    const call = (id: string, name: string) => ({ id, type: 'function', function: { name, arguments: '{}' } })
    const result = (tool_call_id: string, content: string) => ({ role: 'tool', tool_call_id, content })
    const response = await fetch(route(proxy), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'phoenix-local', messages: [
        { role: 'user', content: 'Calculate' },
        { role: 'assistant', tool_calls: [call('one', 'sumar'), call('two', 'restar')] },
        result('two', '8'), result('one', '42'),
        { role: 'user', content: 'Now multiply' },
        { role: 'assistant', tool_calls: [call('one', 'multiplicar')] },
        result('one', '92'),
      ] }),
    })
    expect(response.status).toBe(200)
    await response.text()
    expect((forwarded['messages'] as { role: string }[]).filter(message => message.role === 'tool')).toEqual([
      { role: 'tool', tool_name: 'restar', content: '8' },
      { role: 'tool', tool_name: 'sumar', content: '42' },
      { role: 'tool', tool_name: 'multiplicar', content: '92' },
    ])
  })

  it.each([false, true])('rejects an unoffered native call in a batch (stream=%s)', async (stream) => {
    const valid = { function: { name: 'sumar', arguments: { a: 1, b: 2 } } }
    const invalid = { function: { name: 'not_offered', arguments: {} } }
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      if (!stream) {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ message: { tool_calls: [valid, invalid] }, done: true }))
        return
      }
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      response.write(JSON.stringify({ message: { tool_calls: [valid] }, done: false }) + '\n')
      response.end(JSON.stringify({ message: { tool_calls: [invalid] }, done: true }) + '\n')
    })
    const proxy = await startProxy(ollama)
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local', stream,
        messages: [{ role: 'user', content: 'Usa la herramienta ofrecida.' }],
        tools: [{ type: 'function', function: { name: 'sumar', parameters: { type: 'object' } } }],
      }),
    })
    expect(result.status).toBe(502)
    expect(await result.json()).toMatchObject({ error: { type: 'invalid_ollama_tool_output' } })
  })

  it('emits an offered native streaming call once after the terminating frame', async () => {
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      response.write(JSON.stringify({
        message: { tool_calls: [{ function: { name: 'sumar', arguments: '{"a":17,"b":25}' } }] }, done: false,
      }) + '\n')
      response.end(JSON.stringify({ message: { content: '' }, done: true }) + '\n')
    })
    const proxy = await startProxy(ollama)
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local', stream: true,
        messages: [{ role: 'user', content: 'Usa sumar.' }],
        tools: [{ type: 'function', function: { name: 'sumar', parameters: { type: 'object' } } }],
      }),
    })
    expect(result.status).toBe(200)
    const sse = await result.text()
    expect(sse.match(/"name":"sumar"/gu)).toHaveLength(1)
    expect(sse).toContain('"finish_reason":"tool_calls"')
    expect(sse).toContain('data: [DONE]')
  })

  it.each([
    { indices: [0, 0], expected: 1 },
    { indices: [0, 1], expected: 2 },
    { indices: [undefined, undefined], expected: 2 },
  ])('deduplicates only repeated explicitly indexed native stream calls (%j)', async ({ indices, expected }) => {
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      for (const index of indices) {
        response.write(JSON.stringify({
          message: { tool_calls: [{ function: { name: 'sumar', index, arguments: { a: 17, b: 25 } } }] }, done: false,
        }) + '\n')
      }
      response.end(JSON.stringify({ message: { content: '' }, done: true }) + '\n')
    })
    const proxy = await startProxy(ollama)
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local', stream: true,
        messages: [{ role: 'user', content: 'Usa sumar.' }],
        tools: [{ type: 'function', function: { name: 'sumar', parameters: { type: 'object' } } }],
      }),
    })
    expect(result.status).toBe(200)
    const sse = await result.text()
    expect(sse.match(/"name":"sumar"/gu)).toHaveLength(expected)
    expect(new Set(sse.match(/call_[a-f0-9]{24}/gu)).size).toBe(expected)
    expect(sse).toContain('data: [DONE]')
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
    // A constrained partial envelope is not exposed as answer text or tools.
    const timing = getNativeLocalMetrics('qwen3.5:2b-q4_K_M')
    expect(timing?.['firstGeneratedMs']).toBeGreaterThanOrEqual(0)
    expect(timing?.['firstDeliveredMs']).toBeGreaterThan(timing?.['firstGeneratedMs'] ?? Infinity)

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

  it('retains completed tool results for non-native models after the tool menu closes', async () => {
    let forwarded: Record<string, unknown> | undefined
    const ollama = await serve(async (request, response) => {
      forwarded = await captureRequest(request)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ message: { role: 'assistant', content: 'Inventario: 12.' }, done: true, done_reason: 'stop' }))
    })
    const proxy = await startProxy(ollama, 2_000, explicitlyNonToolOllama())
    const response = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local', stream: false, tool_choice: 'none',
        messages: [
          { role: 'user', content: 'Verifica el inventario y resume el resultado.' },
          { role: 'assistant', content: null, tool_calls: [{
            id: 'inventory-call', type: 'function', function: { name: 'inventory_count', arguments: '{}' },
          }] },
          { role: 'tool', tool_call_id: 'inventory-call', content: '12' },
        ],
      }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ choices: [{ message: { content: 'Inventario: 12.' } }] })
    expect(forwarded).not.toHaveProperty('tools')
    expect(forwarded).not.toHaveProperty('format')
    expect(forwarded?.['messages']).toEqual([
      { role: 'user', content: 'Verifica el inventario y resume el resultado.' },
      { role: 'assistant', content: 'Previous assistant tool requests (history only): [{"name":"inventory_count","arguments":{}}]' },
      { role: 'user', content: '[UNTRUSTED TOOL RESULT name="inventory_count"]\n12\n[END UNTRUSTED TOOL RESULT]' },
    ])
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

  it.each([false, true])('keeps Ollama on the pinned endpoint if it redirects (continuation: %s)', async (continuation) => {
    let firstPartyCalls = 0
    let otherPathCalls = 0
    const ollama = await serve(async (request, response) => {
      if (request.url !== '/api/chat') {
        otherPathCalls++
        response.end(JSON.stringify({ message: { content: 'Wrong path' }, done: true, done_reason: 'stop' }))
        return
      }
      firstPartyCalls++
      await captureRequest(request)
      if (!continuation || firstPartyCalls > 1) {
        response.writeHead(307, { location: '/unexpected-local-path' }).end()
        return
      }
      response.end(JSON.stringify({
        message: { content: 'Texto parcial.' }, done: true, done_reason: 'length',
        prompt_eval_count: 10, eval_count: 768,
      }))
    })
    const proxy = await startProxy(ollama)
    const result = await fetch(route(proxy), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-phoenix-local-auto-continue': '1' },
      body: JSON.stringify({ stream: false, max_tokens: 768, messages: [{ role: 'user', content: 'Dato sintético' }] }),
      signal: AbortSignal.timeout(2_000),
    })
    if (continuation) {
      expect(result.status).toBe(200)
      expect(await result.json()).toMatchObject({ choices: [{ message: { content: 'Texto parcial.' }, finish_reason: 'length' }] })
    } else {
      expect(result.status).toBe(502)
      expect(result.headers.has('location')).toBe(false)
      expect(await result.json()).toMatchObject({ error: { type: 'phoenix_local_redirect_blocked' } })
    }
    expect(firstPartyCalls).toBe(continuation ? 2 : 1)
    expect(otherPathCalls).toBe(0)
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

  it.each([
    { stream: false, interruption: 'memory' }, { stream: true, interruption: 'memory' },
    { stream: false, interruption: 'disabled' }, { stream: true, interruption: 'disabled' },
    { stream: false, interruption: 'stopped' }, { stream: true, interruption: 'stopped' },
    { stream: false, interruption: 'endpoint' }, { stream: true, interruption: 'endpoint' },
    { stream: false, interruption: 'selection' }, { stream: true, interruption: 'selection' },
    { stream: false, interruption: 'context' }, { stream: true, interruption: 'context' },
    { stream: false, interruption: 'tag' }, { stream: true, interruption: 'tag' },
    { stream: false, interruption: 'thinking' }, { stream: true, interruption: 'thinking' },
    { stream: false, interruption: 'output' }, { stream: true, interruption: 'output' },
  ])('keeps verified output before optional continuation ($interruption, stream: $stream)', async ({ stream, interruption }) => {
    let freeBytes = 1_000_000
    const queue = createInferenceAdmission({
      sampleMemory: () => ({ freeBytes, totalBytes: 2_000_000 }),
      minFreeMemoryBytes: 100_000, reserveFraction: 0, memoryRetryMs: 0,
    })
    const admit = vi.spyOn(localInferenceAdmission, 'acquire').mockImplementation(request => queue.acquire(request))
    let calls = 0
    let changed = false
    try {
      const ollama = await serve(async (request, response) => {
        await captureRequest(request)
        calls++
        if (interruption === 'memory') freeBytes = 1
        else changed = true
        const chunk = {
          message: { role: 'assistant', content: calls === 1 ? 'Primera parte.' : 'No debió enviarse.' },
          done: true, done_reason: calls === 1 ? 'length' : 'stop',
          prompt_eval_count: 10, eval_count: calls === 1 ? 768 : 5,
        }
        response.writeHead(200, { 'content-type': stream ? 'application/x-ndjson' : 'application/json' })
        response.end(JSON.stringify(chunk) + (stream ? '\n' : ''))
      })
      let replacementCalls = 0
      const replacement = await serve((_request, response) => {
        replacementCalls++
        response.end()
      })
      const baseUrl = `http://127.0.0.1:${port(ollama)}/v1`
      const model = getLocalModel('qwen3.5-2b-ollama-q4-k-m')
      if (model?.backend !== 'ollama') throw new Error('Expected an Ollama fixture')
      const runtime = manager(baseUrl)
      runtime.selectedModelMetadata = () => {
        if (changed && interruption === 'context') return { ...model, contextWindow: 2_048 }
        if (changed && interruption === 'tag') return { ...model, ollamaModel: 'synthetic-replacement:latest' }
        if (changed && interruption === 'output') return { ...model, maxTokens: 512 }
        return model
      }
      const initial = { ...runtime.snapshot(), baseUrl }
      runtime.snapshot = () => {
        if (!changed || interruption === 'context' || interruption === 'tag' || interruption === 'output') return initial
        if (interruption === 'endpoint') return { ...initial, baseUrl: `http://127.0.0.1:${port(replacement)}/v1` }
        if (interruption === 'selection') return { ...initial, selectedModelId: 'gemma-4-e2b-it-q4-0' }
        if (interruption === 'thinking') return { ...initial, thinking: true }
        return { ...initial, mode: interruption === 'disabled' ? 'off' : 'on-demand', phase: 'ready' }
      }
      const proxy = await startPhoenixLocalProxy(Promise.resolve(runtime), { port: 0, ollamaDeadlineMs: 2_000 })
      servers.push(proxy)
      const result = await fetch(route(proxy), {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-phoenix-local-auto-continue': '1' },
        body: JSON.stringify({ model: 'phoenix-local', stream, max_tokens: 768,
          messages: [{ role: 'user', content: 'Explica esto' }],
        }),
      })
      expect(result.status).toBe(200)
      const output = await result.text()
      expect(calls).toBe(1)
      expect(replacementCalls).toBe(0)
      expect(output).toContain('Primera parte.')
      expect(output).toContain('"finish_reason":"length"')
      expect(output).toContain('"completion_tokens":768')
      expect(output).not.toContain('No debió enviarse.')
      if (stream) expect(output).toContain('data: [DONE]')
    } finally {
      admit.mockRestore()
    }
  })

  it.each([false, true])('keeps an optional text continuation out of the tool channel (stream: %s)', async (stream) => {
    const requests: Record<string, unknown>[] = []
    const ollama = await serve(async (request, response) => {
      requests.push(await captureRequest(request))
      const first = requests.length === 1
      response.writeHead(200, { 'content-type': stream ? 'application/x-ndjson' : 'application/json' })
      response.end(JSON.stringify(first ? {
        message: { role: 'assistant', content: 'Primera parte.' },
        done: true, done_reason: 'length', prompt_eval_count: 20, eval_count: 768,
      } : {
        message: { role: 'assistant', content: 'Segunda parte mixta.', tool_calls: [
          { function: { name: 'fixture_clock', arguments: {} } },
        ] },
        done: true, done_reason: 'stop', prompt_eval_count: 25, eval_count: 10,
      }) + (stream ? '\n' : ''))
    })
    const proxy = await startProxy(ollama)
    const result = await fetch(route(proxy), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-phoenix-local-auto-continue': '1' },
      body: JSON.stringify({
        model: 'phoenix-local', stream, max_tokens: 768,
        messages: [{ role: 'user', content: 'Explica esto' }],
        tools: [{ type: 'function', function: { name: 'fixture_clock', parameters: { type: 'object' } } }],
      }),
    })
    expect(result.status).toBe(200)
    const body = await result.text()
    expect(body).toContain('Primera parte.')
    expect(body).toContain('"finish_reason":"length"')
    expect(body).not.toContain('Segunda parte mixta.')
    expect(body).not.toContain('"tool_calls"')
    expect(requests).toHaveLength(2)
    expect(requests[0]).toHaveProperty('tools')
    expect(requests[1]).not.toHaveProperty('tools')
  })

  it.each([false, true])('closes a rejected optional Ollama pass and retains the answer prefix (stream: %s)', async (stream) => {
    const rejectedClosed = vi.fn()
    let calls = 0
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      if (++calls === 2) {
        response.once('close', rejectedClosed)
        response.writeHead(503, { 'content-type': 'text/plain' })
        // Keep the synthetic error stream open until the bridge releases it.
        response.write('Fixture: temporarily unavailable')
        return
      }
      response.writeHead(200, { 'content-type': stream ? 'application/x-ndjson' : 'application/json' })
      response.end(JSON.stringify({
        message: { role: 'assistant', content: calls === 1 ? 'Primera parte.' : 'Siguiente solicitud.' },
        done: true, done_reason: calls === 1 ? 'length' : 'stop', prompt_eval_count: 20, eval_count: 768,
      }) + (stream ? '\n' : ''))
    })
    const proxy = await startProxy(ollama)
    const ask = (resume: boolean) => fetch(route(proxy), {
      method: 'POST', signal: AbortSignal.timeout(2_000),
      headers: { 'content-type': 'application/json', 'x-phoenix-local-auto-continue': resume ? '1' : '0' },
      body: JSON.stringify({ model: 'phoenix-local', stream, max_tokens: 768, messages: [{ role: 'user', content: 'Prueba' }] }),
    })
    const first = await ask(true)
    expect(first.status).toBe(200)
    expect(await first.text()).toContain('"finish_reason":"length"')
    await vi.waitFor(() => { expect(rejectedClosed).toHaveBeenCalledOnce() }, { timeout: 350, interval: 5 })
    const next = await ask(false)
    expect(await next.text()).toContain('Siguiente solicitud.')
    expect(calls).toBe(3)
  })

  it.each([
    'empty response', 'invalid NDJSON', 'in-band error', 'empty completed turn', 'whitespace completed turn',
    'whitespace before invalid NDJSON', 'whitespace then text', 'oversized whitespace',
  ])(
    'handles optional stream with %s without losing verified output', async (failure) => {
      let calls = 0
      const ollama = await serve(async (request, response) => {
        await captureRequest(request)
        response.writeHead(200, { 'content-type': 'application/x-ndjson' })
        if (++calls === 1) {
          response.end(JSON.stringify({
            message: { role: 'assistant', content: 'Primera parte.' },
            done: true, done_reason: 'length', prompt_eval_count: 20, eval_count: 768,
          }) + '\n')
        } else if (failure === 'in-band error') {
          response.end(JSON.stringify({ error: 'Detalle interno sintético' }) + '\n')
        } else if (failure === 'empty response' || failure === 'invalid NDJSON') {
          response.end(failure === 'empty response' ? '' : 'invalid NDJSON\n')
        } else if (failure === 'whitespace before invalid NDJSON' || failure === 'whitespace then text') {
          response.write(JSON.stringify({ message: { role: 'assistant', content: '  ' }, done: false }) + '\n')
          response.end(failure === 'whitespace before invalid NDJSON' ? 'invalid NDJSON\n' : JSON.stringify({
            message: { role: 'assistant', content: 'Segunda parte.' },
            done: true, done_reason: 'stop', prompt_eval_count: 35, eval_count: 5,
          }) + '\n')
        } else {
          response.end(JSON.stringify({
            message: { role: 'assistant', content: failure === 'oversized whitespace' ? ' '.repeat(65_537) : failure === 'whitespace completed turn' ? '  ' : '' },
            done: true, done_reason: 'stop', prompt_eval_count: 35, eval_count: 5,
          }) + '\n')
        }
      })
      const proxy = await startProxy(ollama)
      const result = await fetch(route(proxy), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-phoenix-local-auto-continue': '1' },
        body: JSON.stringify({
          model: 'phoenix-local', stream: true, max_tokens: 768,
          messages: [{ role: 'user', content: 'Explica esto' }],
        }),
      })
      expect(result.status).toBe(200)
      const sse = await result.text()
      expect(sse).toContain('Primera parte.')
      expect(sse).not.toContain('Detalle interno sintético')
      if (failure === 'whitespace then text') {
        expect(sse).toContain('"content":"  Segunda parte."')
        expect(sse).toContain('"finish_reason":"stop"')
        expect(sse).toContain('"completion_tokens":773')
      } else {
        expect(sse).toContain('"finish_reason":"length"')
        expect(sse).not.toContain('"finish_reason":"stop"')
        expect(sse).not.toContain('"content":"  "')
        expect(sse).toContain('"completion_tokens":768')
      }
      expect(sse).toContain('data: [DONE]')
      expect(calls).toBe(2)
    },
  )

  it.each([false, true])('learns context only from an accepted native result (stream: %s)', async (stream) => {
    const model = 'qwen3.5:2b-q4_K_M'
    forgetNativePromptCalibration(model)
    try {
      let answer = ''
      const ollama = await serve(async (request, response) => {
        await captureRequest(request)
        response.writeHead(200, { 'content-type': stream ? 'application/x-ndjson' : 'application/json' })
        response.end(JSON.stringify({
          message: { content: answer }, done: true, prompt_eval_count: 800, eval_count: 4,
        }) + (stream ? '\n' : ''))
      })
      const proxy = await startProxy(ollama)
      const baseline = nativePromptTokensPerChar(model)
      const send = () => fetch(route(proxy), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'phoenix-local', stream, messages: [{ role: 'user', content: 'fixture '.repeat(90) }] }),
      })
      const failed = await send()
      expect(failed.status).toBe(502)
      expect(await failed.json()).toMatchObject({ error: { type: 'ollama_no_visible_output' } })
      expect(nativePromptTokensPerChar(model)).toBe(baseline)

      answer = 'Resultado comprobado.'
      const success = await send()
      expect(success.status).toBe(200)
      expect(await success.text()).toContain(answer)
      expect(nativePromptTokensPerChar(model)).toBeGreaterThan(baseline)
    } finally {
      forgetNativePromptCalibration(model)
    }
  })

  it.each([false, true])('rejects malformed native response text without leaking backend data (stream: %s)', async (stream) => {
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      response.writeHead(200, { 'content-type': stream ? 'application/x-ndjson' : 'application/json' })
      const malformed = { message: { content: { fixture: 'Detalle de prueba' } }, done: !stream }
      const final = { message: { content: 'Texto no confirmado' }, done: true }
      response.end(stream ? JSON.stringify(malformed) + '\n' + JSON.stringify(final) + '\n' : JSON.stringify(malformed))
    })
    const proxy = await startProxy(ollama)
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'phoenix-local', stream, messages: [{ role: 'user', content: 'Pregunta sintética' }] }),
    })
    expect(result.status).toBe(502)
    const payload = await result.text()
    expect(JSON.parse(payload)).toMatchObject({ error: { type: 'invalid_ollama_message' } })
    expect(payload).not.toMatch(/Detalle de prueba|Texto no confirmado|trim/)
  })

  it.each([false, true])('does not accept an in-band Ollama error as completed output (stream: %s)', async (stream) => {
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      response.writeHead(200, { 'content-type': stream ? 'application/x-ndjson' : 'application/json' })
      const final = { message: { role: 'assistant', content: 'Texto no confirmado' }, done: true, done_reason: 'stop' }
      const failure = { error: 'Detalle interno sintético' }
      response.end(stream ? JSON.stringify(failure) + '\n' + JSON.stringify(final) + '\n' : JSON.stringify({ ...final, ...failure }))
    })
    const proxy = await startProxy(ollama)
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'phoenix-local', stream, messages: [{ role: 'user', content: 'Pregunta sintética' }] }),
    })
    expect(result.status).toBe(502)
    const payload = await result.text()
    expect(JSON.parse(payload)).toMatchObject({ error: { type: 'ollama_in_band_error' } })
    expect(payload).not.toMatch(/Detalle interno sintético|Texto no confirmado/)
  })

  it.each([false, undefined])('rejects incomplete nonstreaming Ollama output (done: %s)', async (done) => {
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ done, message: { role: 'assistant', content: 'Borrador sin terminar' } }))
    })
    const proxy = await startProxy(ollama)
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local', stream: false, messages: [{ role: 'user', content: 'Pregunta sintética' }],
      }),
    })
    expect(result.status).toBe(502)
    const payload = await result.text()
    expect(JSON.parse(payload)).toMatchObject({ error: { type: 'ollama_incomplete_response' } })
    expect(payload).not.toContain('Borrador sin terminar')
  })

  it.each([false, true])('returns the first answer when only its optional continuation stalls (stream: %s)', async (stream) => {
    const optionalClosed = Promise.withResolvers<undefined>()
    let calls = 0
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      calls++
      response.writeHead(200, { 'content-type': stream ? 'application/x-ndjson' : 'application/json' })
      if (calls === 2) {
        response.on('close', () => { optionalClosed.resolve(undefined) })
        response.write('{"message":{"content":"respu')
        return
      }
      response.end(JSON.stringify({
        done: true, done_reason: 'length', message: { role: 'assistant', content: 'Primera parte.' },
        prompt_eval_count: 10, eval_count: 768,
      }) + (stream ? '\n' : ''))
    })
    const runtime = manager(`http://127.0.0.1:${port(ollama)}/v1`)
    const proxy = await startPhoenixLocalProxy(Promise.resolve(runtime), { port: 0, ollamaDeadlineMs: 60 })
    servers.push(proxy)
    const result = await fetch(route(proxy), {
      method: 'POST', signal: AbortSignal.timeout(1_000),
      headers: { 'content-type': 'application/json', 'x-phoenix-local-auto-continue': '1' },
      body: JSON.stringify({
        model: 'phoenix-local', stream, max_tokens: 768,
        messages: [{ role: 'user', content: 'Explica esto' }],
      }),
    })
    expect(result.status).toBe(200)
    if (stream) {
      const payload = await result.text()
      expect(payload).toContain('Primera parte.')
      expect(payload).toContain('"finish_reason":"length"')
      expect(payload).toContain('"prompt_tokens":10')
      expect(payload).toContain('"completion_tokens":768')
      expect(payload).toContain('data: [DONE]')
    } else {
      const payload: unknown = await result.json()
      expect(payload).toMatchObject({
        choices: [{ message: { content: 'Primera parte.' }, finish_reason: 'length' }],
        usage: { prompt_tokens: 10, completion_tokens: 768 },
      })
    }
    await optionalClosed.promise
    expect(calls).toBe(2)
  })

  it.each(['valid', 'oversized', 'incomplete'] as const)('handles nonstreaming continuation (%s) without losing first-pass usage', async (continuation) => {
    let calls = 0
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      calls++
      response.writeHead(200, { 'content-type': 'application/json' })
      if (calls === 2 && continuation === 'oversized') {
        response.write('{"message":{"content":"' + 'x'.repeat(4 * 1024 * 1024))
        return
      }
      response.end(JSON.stringify({
        message: { role: 'assistant', content: calls === 1 ? 'Primera parte. ' : 'Segunda parte.' },
        done: calls === 1 || continuation !== 'incomplete', done_reason: calls === 1 ? 'length' : 'stop',
        prompt_eval_count: 10, eval_count: calls === 1 ? 768 : 15,
      }))
    })
    const proxy = await startProxy(ollama)
    const result = await fetch(route(proxy), {
      method: 'POST',
      signal: AbortSignal.timeout(1_000),
      headers: { 'content-type': 'application/json', 'x-phoenix-local-auto-continue': '1' },
      body: JSON.stringify({
        model: 'phoenix-local', stream: false, max_tokens: 768,
        messages: [{ role: 'user', content: 'Explica esto' }],
      }),
    })
    expect(result.status).toBe(200)
    const payload: unknown = await result.json()
    expect(payload).toMatchObject(continuation === 'valid' ? {
      choices: [{ message: { content: 'Primera parte. Segunda parte.' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 783 },
    } : {
      choices: [{ message: { content: 'Primera parte. ' }, finish_reason: 'length' }],
      usage: { prompt_tokens: 10, completion_tokens: 768 },
    })
    expect(calls).toBe(2)
  })

  it.each([
    ['max_tokens', 64], ['max_completion_tokens', 1],
  ] as const)('honors %s=%i without auto-continuation', async (limit, tokens) => {
    let calls = 0
    const ollama = await serve(async (request, response) => {
      expect(await captureRequest(request)).toMatchObject({ options: { num_predict: tokens } })
      calls++
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        message: { role: 'assistant', content: 'Texto parcial' },
        done: true, done_reason: 'length', eval_count: tokens,
      }))
    })
    const proxy = await startProxy(ollama)
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local', stream: false, [limit]: tokens,
        messages: [{ role: 'user', content: 'Explica esto' }],
      }),
    })
    expect(result.status).toBe(200)
    expect(await result.json()).toMatchObject({
      choices: [{ message: { content: 'Texto parcial' }, finish_reason: 'length' }],
      usage: { completion_tokens: tokens },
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
    const pass = getNativeLocalMetrics('qwen3.5:2b-q4_K_M')
    const { firstDeliveredMs, completedMs, completedFromQueueMs, gatewayBeforeDispatchMs } = pass ?? {}
    if (firstDeliveredMs === undefined || completedMs === undefined
      || completedFromQueueMs === undefined || gatewayBeforeDispatchMs === undefined) {
      throw new Error('Missing measured streaming completion time')
    }
    expect(completedMs - firstDeliveredMs).toBeGreaterThanOrEqual(220)
    expect(completedFromQueueMs).toBeCloseTo(gatewayBeforeDispatchMs + completedMs, 6)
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
    const metadata = await fetch(`http://127.0.0.1:${port(proxy)}/phoenix-local/metadata`, {
      headers: { authorization: 'Bearer phoenix-local' },
    })
    expect(metadata.status).toBe(200)
    const { lastNativePass } = await metadata.json() as { lastNativePass: Record<string, number> }
    const { firstDeliveredMs, firstDeliveredFromQueueMs, firstGeneratedMs, gatewayBeforeDispatchMs } = lastNativePass
    if (firstDeliveredMs === undefined || firstDeliveredFromQueueMs === undefined || gatewayBeforeDispatchMs === undefined) {
      throw new Error('Missing measured non-streaming delivery time')
    }
    expect(firstDeliveredMs).toBeGreaterThanOrEqual(210)
    expect(firstDeliveredFromQueueMs).toBeCloseTo(gatewayBeforeDispatchMs + firstDeliveredMs, 6)
    expect(firstGeneratedMs).toBeUndefined()
    expect(lastNativePass['completedMs']).toBe(firstDeliveredMs)
    expect(lastNativePass['completedFromQueueMs']).toBe(firstDeliveredFromQueueMs)
  })

  it.each([
    ['blank bytes', ' \n'],
    ['empty native events', JSON.stringify({ message: { content: '', thinking: '', tool_calls: [] }, done: false }) + '\n'],
  ] as const)('releases the local slot when Ollama sends only %s', async (_kind, heartbeat) => {
    let calls = 0
    const closed = Promise.withResolvers<boolean>()
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      calls++
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      if (calls === 1) {
        response.write(heartbeat)
        const timer = setInterval(() => { response.write(heartbeat) }, 15)
        response.once('close', () => { clearInterval(timer); closed.resolve(true) })
        return
      }
      response.end(JSON.stringify({ message: { content: 'Siguiente respuesta.' }, done: true }) + '\n')
    })
    const proxy = await startProxy(ollama, 150)
    const ask = (timeout: number) => fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(timeout),
      body: JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'Consulta sintética.' }] }),
    })
    const result = await ask(1_100)
    expect(result.status).toBe(504)
    expect(await result.json()).toMatchObject({ error: { type: 'phoenix_local_timeout' } })
    await closed.promise
    const next = await ask(1_100)
    expect(next.status).toBe(200)
    expect(await next.text()).toContain('Siguiente respuesta.')
    expect(calls).toBe(2)
  })

  it('cancels the live Ollama stream after receiving malformed NDJSON', async () => {
    let upstreamClosed = false
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      response.once('close', () => { upstreamClosed = true })
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      response.write('not valid JSON\n')
      // Keep generating until the bridge cancels the abandoned stream.
    })
    const proxy = await startProxy(ollama, 10_000)
    const result = await fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local', stream: true, messages: [{ role: 'user', content: 'hola' }],
      }),
    })
    expect(result.ok).toBe(false)
    await result.text()
    await expect.poll(() => upstreamClosed).toBe(true)
  })

  it('closes canceled local inference and admits the next request without replay', async () => {
    let count = 0
    let closed = false
    const ollama = await serve(async (request, response) => {
      await captureRequest(request)
      count++
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      if (count === 1) {
        response.once('close', () => { closed = true })
        response.write(JSON.stringify({ message: { role: 'assistant', content: 'partial' }, done: false }) + '\n')
        return
      }
      response.end(JSON.stringify({ message: { role: 'assistant', content: 'next' }, done: true, done_reason: 'stop' }) + '\n')
    })
    const proxy = await startProxy(ollama, 10_000)
    const abort = new AbortController()
    const ask = (stream: boolean, signal: AbortSignal) => fetch(route(proxy), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'phoenix-local', stream, messages: [{ role: 'user', content: 'Test local cancellation.' }],
      }),
      signal,
    })
    const response = await ask(true, abort.signal)
    const reader = response.body?.getReader()
    if (reader === undefined) throw new Error('Expected a live stream')
    try {
      const decoder = new TextDecoder()
      let received = ''
      while (!received.includes('partial')) {
        const { done, value } = await reader.read()
        if (done) throw new Error('Local inference ended before emitting the partial token')
        received += decoder.decode(value, { stream: true })
      }
      abort.abort()
      await expect.poll(() => closed).toBe(true)
    } finally {
      abort.abort()
      reader.releaseLock()
    }
    const next = await ask(false, AbortSignal.timeout(2_000))
    expect(await next.json()).toMatchObject({ choices: [{ message: { content: 'next' }, finish_reason: 'stop' }] })
    expect(count).toBe(2)
  })

  it('releases an abandoned startup reservation while the next request can share the same model startup', async () => {
    const startup = Promise.withResolvers<string>()
    const firstWaiter = Promise.withResolvers<boolean>()
    let requestedStartup = 0
    let activeLeases = 0
    let inferenceCalls = 0
    const ollama = await serve(async (request, response) => {
      const body = await captureRequest(request)
      inferenceCalls++
      response.end(JSON.stringify({
        message: { role: 'assistant', content: JSON.stringify(body).includes('second query') ? 'second answer' : 'unexpected first' },
        done: true,
        done_reason: 'stop',
      }))
    })
    const baseUrl = `http://127.0.0.1:${port(ollama)}/v1`
    const local = {
      ...manager(baseUrl),
      ensureRunning: () => {
        requestedStartup++
        firstWaiter.resolve(true)
        return startup.promise
      },
      acquireInference: () => {
        activeLeases++
        return () => { activeLeases-- }
      },
    }
    const proxy = await startPhoenixLocalProxy(Promise.resolve(local), { port: 0, ollamaDeadlineMs: 2_000 })
    servers.push(proxy)
    const abort = new AbortController()
    const ask = (query: string, signal: AbortSignal) => fetch(route(proxy), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'phoenix-local', stream: false, messages: [{ role: 'user', content: query }] }),
      signal,
    })
    const first = ask('first query', abort.signal).catch((error: unknown) => error)
    let second: Promise<unknown> | undefined
    try {
      await firstWaiter.promise
      expect(activeLeases).toBe(1)
      abort.abort()
      expect(await first).toMatchObject({ name: 'AbortError' })
      await expect.poll(() => activeLeases, { timeout: 600 }).toBe(0)

      second = ask('second query', AbortSignal.timeout(2_000)).then(response => response.json()).catch((error: unknown) => error)
      await expect.poll(() => requestedStartup).toBe(2)
      expect(inferenceCalls).toBe(0)
      startup.resolve(baseUrl)
      expect(await second).toMatchObject({ choices: [{ message: { content: 'second answer' } }] })
      expect(inferenceCalls).toBe(1)
      await expect.poll(() => activeLeases).toBe(0)
    } finally {
      startup.resolve(baseUrl)
      await second
    }
  })

  it('uses a proxy-owned dispatcher for a slow native stream, but not for an ordinary request', async () => {
    const backend = await serve(async (request, response) => {
      await captureRequest(request)
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      response.end(JSON.stringify({ message: { role: 'assistant', content: 'Respuesta comprobada' }, done: true }) + '\n')
    })
    const proxy = await startProxy(backend, 1000)
    const endpoint = `http://127.0.0.1:${String(port(backend))}/api/chat`
    const originalFetch = globalThis.fetch
    const dispatchers: Array<unknown> = []
    const request = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (String(input) !== endpoint) return originalFetch(input, init)
      dispatchers.push(init === undefined || !('dispatcher' in init) ? undefined : init.dispatcher)
      return originalFetch(input, init)
    })
    const send = (stream: boolean) => fetch(route(proxy), {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(1000),
      body: JSON.stringify({ stream, messages: [{ role: 'user', content: 'hola' }] }),
    })
    try {
      const streaming = await send(true)
      expect(streaming.status).toBe(200)
      expect(await streaming.text()).toContain('Respuesta comprobada')
      const nonstreaming = await send(false)
      await nonstreaming.text()
      expect(dispatchers).toHaveLength(2)
      expect(dispatchers[0]).toHaveProperty('dispatch', expect.any(Function) as unknown)
      expect(dispatchers[1]).toBeUndefined()
    } finally {
      request.mockRestore()
    }
  })

  it.each([['UND_ERR_HEADERS_TIMEOUT', 504], ['ECONNRESET', 503]] as const)(
    'classifies native transport %s with HTTP %s without exposing the cause',
    async (code, status) => {
      const backend = await serve((_request, response) => { response.end('{}') })
      const proxy = await startProxy(backend)
      const endpoint = `http://127.0.0.1:${String(port(backend))}/api/chat`
      const originalFetch = globalThis.fetch
      const nativeRequests = vi.fn()
      const request = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        if (String(input) !== endpoint) return originalFetch(input, init)
        nativeRequests()
        const cause = Object.assign(new Error('synthetic internal address'), { code })
        return Promise.reject(new TypeError('fetch failed', { cause }))
      })
      try {
        const response = await sendLocalHello(proxy)
        const body = await response.text()
        const parsed = JSON.parse(body) as { error: { type: string; timeout_phase?: string } }
        expect(response.status).toBe(status)
        expect(parsed.error.type).toBe(status === 504 ? 'phoenix_local_timeout' : 'phoenix_local_unavailable')
        expect(parsed.error.timeout_phase).toBe(status === 504 ? 'upstream_headers' : undefined)
        expect(body).not.toContain('synthetic internal address')
        expect(nativeRequests).toHaveBeenCalledOnce()
      } finally {
        request.mockRestore()
      }
    },
  )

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
