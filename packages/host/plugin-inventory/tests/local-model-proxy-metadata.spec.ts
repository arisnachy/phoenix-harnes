import { once } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getLocalModel } from '../src/local-model/catalog.js'
import { localInferenceAdmission } from '../src/local-model/inference-admission.js'
import { getStrataRuntimeStatus, parseInstalledStrata } from '../src/local-model/strata-runtime.ts'
import type { LocalModelRuntimeManager } from '../src/local-model/manager.js'
import {
  PHOENIX_LOCAL_METADATA_PATH,
  PHOENIX_LOCAL_MODEL_HEADER,
  PHOENIX_LOCAL_PROXY_AUTHORIZATION,
  PHOENIX_LOCAL_STRATA_BENCHMARK_PATH,
  PHOENIX_LOCAL_STRATA_STATUS_PATH,
  startPhoenixLocalProxy,
} from '../src/local-model/proxy.js'

const mockedMemory = vi.hoisted(() => ({ free: undefined as number | undefined }))

vi.mock('../src/local-model/strata-runtime.ts', async original => ({
  ...await original<typeof import('../src/local-model/strata-runtime.ts')>(),
  getStrataRuntimeStatus: vi.fn(),
}))


vi.mock('node:os', async (original) => {
  const os = await original<typeof import('node:os')>()
  return {
    ...os,
    freemem: () => mockedMemory.free ?? os.freemem(),
    totalmem: () => mockedMemory.free === undefined ? os.totalmem() : 32 * 1024 ** 3,
  }
})

const servers: Server[] = []
const QWEN_ID = 'qwen3.5-2b-ollama-q4-k-m'
const GEMMA_ID = 'gemma-4-e2b-it-q4-0'

function port(server: Server): number {
  return (server.address() as AddressInfo).port
}

async function serve(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<Server> {
  const server = createServer(handler)
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}

function runtimeManager(
  selectedModelId = QWEN_ID,
  ensureRunning: () => Promise<string> = async () => 'http://127.0.0.1:9/v1',
): LocalModelRuntimeManager {
  return {
    ensureRunning,
    refreshSelectedOllamaContext: async () => {},
    snapshot: () => ({
      selectedModelId,
      installedModelIds: [selectedModelId],
      mode: 'always-on',
      phase: 'running',
    }),
  } as LocalModelRuntimeManager
}

function strataFixture() {
  const model = parseInstalledStrata(
    { families: [{ title: 'Qwen', sizes: [{ id: 'q2_0', model: 'Q2', installed: true, on_this_pc: 'fits' }] }] },
    { installed: { models: [{
      model: 'q2_0', model_name: 'Qwen Q2', host: '127.0.0.1', api_key_set: false, ready: true, context: 8192,
    }] } },
  )[0]
  if (model === undefined) throw new Error('Missing installed Strata fixture')
  return model
}

async function startProxy(manager: LocalModelRuntimeManager): Promise<Server> {
  const proxy = await startPhoenixLocalProxy(Promise.resolve(manager), { port: 0 })
  servers.push(proxy)
  return proxy
}

afterEach(async () => {
  mockedMemory.free = undefined
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  }
})

describe('Phoenix Local proxy metadata and model fencing', () => {
  it('bounds the wait for a cold runtime without forwarding the expired turn', async () => {
    mockedMemory.free = 16 * 1024 ** 3
    const startup = Promise.withResolvers<string>()
    const enterStartup = Promise.withResolvers<undefined>()
    const backend = await serve((_request, response) => {
      dispatched += 1
      response.end('fresh turn')
    })
    let dispatched = 0
    const manager = runtimeManager(GEMMA_ID, () => {
      enterStartup.resolve(undefined)
      return startup.promise
    })
    const release = vi.fn()
    manager.acquireInference = () => release
    const proxy = await startPhoenixLocalProxy(Promise.resolve(manager), { port: 0, requestDeadlineMs: 250 })
    servers.push(proxy)
    const send = () => fetch(`http://127.0.0.1:${port(proxy)}/v1/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Turno sintético' }] }),
      signal: AbortSignal.timeout(1200),
    })

    try {
      const first = send()
      // Attach the rejection handler before awaiting so a failure cannot leak.
      void first.catch(() => undefined)
      await enterStartup.promise
      const expired = await first
      expect(expired.status).toBe(504)
      await expect(expired.json()).resolves.toMatchObject({ error: { type: 'phoenix_local_timeout' } })
      expect(dispatched).toBe(0)
      expect(release).toHaveBeenCalledOnce()

      startup.resolve(`http://127.0.0.1:${port(backend)}/v1`)
      await expect((await send()).text()).resolves.toBe('fresh turn')
      expect(dispatched).toBe(1)
      expect(release).toHaveBeenCalledTimes(2)
    } finally {
      startup.resolve(`http://127.0.0.1:${port(backend)}/v1`)
    }
  })

  it('expires a queued request without starting a backend after admission opens', async () => {
    mockedMemory.free = 16 * 1024 ** 3
    const held = await localInferenceAdmission.acquire({
      profile: { key: GEMMA_ID, reservationBytes: 0 }, signal: new AbortController().signal,
    })
    const start = vi.fn(async () => 'http://127.0.0.1:9/v1')
    try {
      const proxy = await startPhoenixLocalProxy(Promise.resolve(runtimeManager(GEMMA_ID, start)), {
        port: 0, requestDeadlineMs: 100,
      })
      servers.push(proxy)
      const reply = await fetch(`http://127.0.0.1:${port(proxy)}/v1/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({ messages: [{ role: 'user', content: 'Turno en cola' }] }),
        signal: AbortSignal.timeout(1200),
      })
      expect(reply.status).toBe(504)
      await expect(reply.json()).resolves.toMatchObject({ error: { type: 'phoenix_local_timeout' } })
    } finally {
      held.release()
    }
    expect(start).not.toHaveBeenCalled()
  })

  it('rejects a managed GGUF prompt fitted for a larger window before dispatch after startup', async () => {
    const model = getLocalModel(GEMMA_ID)!
    expect(model.backend).toBe('llama-server')
    let window = 16_384
    let dispatched = 0
    let forwardedWindow: string | string[] | undefined
    const backend = await serve((request, response) => {
      dispatched += 1
      forwardedWindow = request.headers['x-phoenix-local-context-window']
      response.end('{}')
    })
    const manager = runtimeManager(model.id, async () => {
      window = 4_096
      return `http://127.0.0.1:${port(backend)}/v1`
    })
    manager.selectedModelMetadata = () => ({ ...model, contextWindow: window })
    const proxy = await startProxy(manager)
    const send = (contextWindow: string) => fetch(`http://127.0.0.1:${port(proxy)}/v1/chat/completions`, {
      method: 'POST', headers: {
        [PHOENIX_LOCAL_MODEL_HEADER]: model.id, 'x-phoenix-local-context-window': contextWindow,
      },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Fixture' }], stream: false }),
    })
    const stale = await send('16384')
    expect(stale.status).toBe(413)
    await expect(stale.json()).resolves.toMatchObject({ error: { type: 'local_context_exceeded' } })
    expect(dispatched).toBe(0)
    const refitted = await send('4096')
    expect(refitted.status).toBe(200)
    await refitted.text()
    expect(dispatched).toBe(1)
    expect(forwardedWindow).toBeUndefined()
  })

  it('refuses a stale Strata context and applies the refreshed output cap after startup', async () => {
    const model = strataFixture()
    let contextWindow = model.contextWindow
    const dispatched: unknown[] = []
    const backend = await serve(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      dispatched.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown)
      response.end('{}')
    })
    const baseUrl = `http://127.0.0.1:${port(backend)}/v1`
    const manager = runtimeManager(model.id, async () => {
      contextWindow = 4096
      return baseUrl
    })
    const snapshot = manager.snapshot
    manager.snapshot = () => ({ ...snapshot(), baseUrl, port: port(backend) })
    manager.selectedModelMetadata = () => ({ ...model, contextWindow, maxTokens: contextWindow / 4 })
    const proxy = await startProxy(manager)
    const send = (window: number) => fetch(`http://127.0.0.1:${port(proxy)}/v1/chat/completions`, {
      method: 'POST',
      headers: { [PHOENIX_LOCAL_MODEL_HEADER]: model.id, 'x-phoenix-local-context-window': String(window) },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Prueba sintética' }], max_tokens: 2048 }),
    })
    const stale = await send(model.contextWindow)
    expect(stale.status).toBe(413)
    await expect(stale.json()).resolves.toMatchObject({ error: { type: 'local_context_exceeded' } })
    expect(dispatched).toEqual([])
    // The turn does fit, but it must still use the newly observed output cap.
    contextWindow = model.contextWindow
    const refitted = await send(4096)
    expect(refitted.status).toBe(200)
    await refitted.text()
    expect(dispatched).toEqual([expect.objectContaining({ model: model.strataModelName, max_tokens: 1024 })])
  })

  it('publishes the refreshed Ollama allocation before fitting the next request', async () => {
    const model = getLocalModel(QWEN_ID)!
    let contextWindow = 4096
    const manager = runtimeManager(QWEN_ID, async () => { throw new Error('Backend must stay idle') })
    manager.selectedModelMetadata = () => ({ ...model, contextWindow })
    manager.refreshSelectedOllamaContext = async () => {
      contextWindow = 12_288
    }
    const proxy = await startProxy(manager)
    const response = await fetch(`http://127.0.0.1:${port(proxy)}/v1${PHOENIX_LOCAL_METADATA_PATH}`, {
      headers: { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION },
    })
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ selectedModelId: QWEN_ID, contextWindow: 12_288 })
  })

  it('rejects an oversized Ollama turn before waking the model and admits the next valid turn', async () => {
    const model = getLocalModel(QWEN_ID)
    if (model?.backend !== 'ollama') throw new Error('Missing Ollama fixture')
    let starts = 0
    let dispatches = 0
    let outbound: unknown
    let thinking = false
    const backend = await serve((request, response) => {
      dispatches += 1
      let body = ''
      request.setEncoding('utf8')
      request.on('data', (chunk: string) => { body += chunk })
      request.on('end', () => {
        outbound = JSON.parse(body) as unknown
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify({ message: { role: 'assistant', content: 'Listo' }, done: true, done_reason: 'stop' }))
      })
    })
    const manager = runtimeManager(QWEN_ID, async () => {
      starts += 1
      thinking = true
      return `http://127.0.0.1:${port(backend)}/v1`
    })
    const snapshot = manager.snapshot
    manager.snapshot = () => ({ ...snapshot(), thinking })
    manager.selectedModelMetadata = () => ({ ...model, contextWindow: 4096, maxTokens: 512 })
    const proxy = await startProxy(manager)
    const url = `http://127.0.0.1:${port(proxy)}/v1/chat/completions`
    const send = (content: string) => fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content }], stream: false, max_tokens: 64 }),
    })

    const rejected = await send('oversized history '.repeat(2500))
    expect(rejected.status).toBe(413)
    await expect(rejected.json()).resolves.toMatchObject({ error: { type: 'local_context_exceeded' } })
    expect(starts).toBe(0)
    expect(dispatches).toBe(0)

    const valid = await send('Hola')
    expect(valid.status).toBe(200)
    await expect(valid.json()).resolves.toMatchObject({ choices: [{ message: { content: 'Listo' } }] })
    expect(starts).toBe(1)
    expect(dispatches).toBe(1)
    expect(outbound).toMatchObject({ think: true })
  })

  it('does not dispatch an Ollama turn if host RAM falls below the reserve during startup', async () => {
    const ample = 8 * 1024 ** 3
    mockedMemory.free = ample
    let starts = 0
    let dispatches = 0
    const backend = await serve((_, response) => {
      dispatches += 1
      response.end(JSON.stringify({ message: { role: 'assistant', content: 'Respuesta local' }, done: true }))
    })
    const manager = runtimeManager(QWEN_ID, async () => {
      if (++starts === 1) mockedMemory.free = 512 * 1024 ** 2
      return `http://127.0.0.1:${port(backend)}/v1`
    })
    const proxy = await startProxy(manager)
    const send = () => fetch(`http://127.0.0.1:${port(proxy)}/v1/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Prueba sintética' }], stream: false, max_tokens: 64 }),
    })

    const pressured = await send()
    expect(pressured.status).toBe(429)
    await expect(pressured.json()).resolves.toMatchObject({ error: { type: 'phoenix_local_memory_pressure' } })
    expect(dispatches).toBe(0)
    mockedMemory.free = ample
    const recovered = await send()
    expect(recovered.status).toBe(200)
    await expect(recovered.json()).resolves.toMatchObject({ choices: [{ message: { content: 'Respuesta local' } }] })
    expect(dispatches).toBe(1)
  })

  it('rechecks the same Ollama model allocation if its context shrinks during startup', async () => {
    const model = getLocalModel(QWEN_ID)
    if (model?.backend !== 'ollama') throw new Error('Missing Ollama fixture')
    let contextWindow = 65_536
    let dispatches = 0
    const backend = await serve((_, response) => {
      dispatches += 1
      response.end(JSON.stringify({ message: { role: 'assistant', content: 'Listo' }, done: true }))
    })
    const manager = runtimeManager(QWEN_ID, async () => {
      contextWindow = 4_096
      return `http://127.0.0.1:${port(backend)}/v1`
    })
    manager.selectedModelMetadata = () => ({ ...model, contextWindow })
    const proxy = await startProxy(manager)
    const send = (content: string) => fetch(`http://127.0.0.1:${port(proxy)}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content }], stream: false, max_tokens: 64 }),
    })

    const first = await send('historia larga '.repeat(1500))
    expect(first.status).toBe(413)
    await expect(first.json()).resolves.toMatchObject({ error: { type: 'local_context_exceeded' } })
    expect(dispatches).toBe(0)
    const second = await send('Hola')
    expect(second.status).toBe(200)
    await expect(second.json()).resolves.toMatchObject({ choices: [{ message: { content: 'Listo' } }] })
    expect(dispatches).toBe(1)
  })

  it('returns selected model metadata without starting the backend', async () => {
    let startCalls = 0
    const proxy = await startProxy(runtimeManager(QWEN_ID, async () => {
      startCalls += 1
      return 'http://127.0.0.1:9/v1'
    }))

    const response = await fetch(`http://127.0.0.1:${port(proxy)}/v1${PHOENIX_LOCAL_METADATA_PATH}`, {
      headers: { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION },
    })
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      selectedModelId: QWEN_ID,
      contextWindow: getLocalModel(QWEN_ID)?.contextWindow,
      maxTokens: getLocalModel(QWEN_ID)?.maxTokens,
    })
    expect(startCalls).toBe(0)
  })

  it('keeps Strata diagnostics authenticated and never wakes a backend for them', async () => {
    let startCalls = 0
    const proxy = await startProxy(runtimeManager(QWEN_ID, async () => {
      startCalls += 1
      return 'http://127.0.0.1:9/v1'
    }))
    const base = `http://127.0.0.1:${port(proxy)}/v1`
    const headers = { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION }
    expect((await fetch(base + PHOENIX_LOCAL_STRATA_STATUS_PATH)).status).toBe(401)
    expect((await fetch(base + PHOENIX_LOCAL_STRATA_BENCHMARK_PATH, { headers })).status).toBe(405)
    expect((await fetch(base + PHOENIX_LOCAL_STRATA_STATUS_PATH, { headers })).status).toBe(409)
    expect((await fetch(base + PHOENIX_LOCAL_STRATA_BENCHMARK_PATH, { method: 'POST', headers })).status).toBe(409)
    expect(startCalls).toBe(0)
  })

  it.each([false, true])('reads Strata status without locking inference (stops during read: %s)', async (stops) => {
    const model = strataFixture()
    const entered = Promise.withResolvers<undefined>()
    const measured = Promise.withResolvers<Awaited<ReturnType<typeof getStrataRuntimeStatus>>>()
    const measure = vi.mocked(getStrataRuntimeStatus).mockImplementationOnce(() => {
      entered.resolve(undefined)
      return measured.promise
    })
    const manager = runtimeManager(model.id)
    let running = true
    manager.selectedModelMetadata = () => model
    manager.snapshot = () => ({
      selectedModelId: model.id, installedModelIds: [model.id], mode: running ? 'always-on' : 'off',
      phase: running ? 'running' : 'stopped', port: 8123, baseUrl: 'http://127.0.0.1:8123/v1',
    })
    const acquire = vi.fn(() => () => {})
    manager.acquireInference = acquire
    const proxy = await startProxy(manager)
    const request = fetch(`http://127.0.0.1:${port(proxy)}/v1${PHOENIX_LOCAL_STRATA_STATUS_PATH}`, {
      headers: { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION },
    })
    await entered.promise
    if (stops) running = false
    measured.resolve({ backend: 'strata', status: 'running', port: 8123,
      model: { id: model.id, name: model.strataModelName, contextWindow: model.contextWindow } })
    const result = await request
    expect(acquire).not.toHaveBeenCalled()
    expect(measure).toHaveBeenLastCalledWith(model, 8123)
    expect(result.status).toBe(stops ? 409 : 200)
    if (stops) await expect(result.json()).resolves.toMatchObject({ error: { type: 'phoenix_local_strata_not_running' } })
    else await expect(result.json()).resolves.toMatchObject({ status: 'running' })
  })

  it('rejects unsupported and malformed Strata inference before waking the backend', async () => {
    const model = strataFixture()
    let starts = 0
    let dispatches = 0
    let leases = 0
    let payload: unknown
    const backend = await serve(async (request, response) => {
      dispatches += 1
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Listo' } }] }))
    })
    const baseUrl = `http://127.0.0.1:${port(backend)}/v1`
    const manager = runtimeManager(model.id, async () => {
      starts += 1
      return baseUrl
    })
    const snapshot = manager.snapshot
    manager.snapshot = () => ({ ...snapshot(), baseUrl })
    manager.selectedModelMetadata = () => model
    manager.acquireInference = () => {
      leases += 1
      return () => {}
    }
    const proxy = await startProxy(manager)
    const request = (route: string, body: unknown) => fetch(`http://127.0.0.1:${port(proxy)}/v1${route}`, {
      method: 'POST', headers: { [PHOENIX_LOCAL_MODEL_HEADER]: model.id },
      body: JSON.stringify(body),
    })
    const messages = [{ role: 'user', content: 'Hola' }]
    for (const [route, body, status, errorType] of [
      ['/responses', { input: 'Hola' }, 404, 'phoenix_local_unsupported_route'],
      ['/chat/completions', {}, 400, 'phoenix_local_invalid_request'],
      ['/chat/completions', { messages: 'Hola' }, 400, 'phoenix_local_invalid_request'],
      ['/chat/completions', { messages: [] }, 400, 'phoenix_local_invalid_request'],
      ['/chat/completions', { messages, stream: 'true' }, 400, 'phoenix_local_invalid_request'],
    ] as const) {
      const rejected = await request(route, body)
      expect(rejected.status, route + ': ' + JSON.stringify(body)).toBe(status)
      await expect(rejected.json()).resolves.toMatchObject({ error: { type: errorType } })
    }
    expect({ starts, dispatches, leases }).toEqual({ starts: 0, dispatches: 0, leases: 0 })
    const tools = [{ type: 'function', function: { name: 'clock' } }]
    const accepted = await request('/chat/completions', { messages, tools })
    expect(accepted.status).toBe(200)
    await expect(accepted.json()).resolves.toMatchObject({ choices: [{ message: { content: 'Listo' } }] })
    expect(payload).toMatchObject({ model: model.strataModelName, messages, tools })
    expect({ starts, dispatches, leases }).toEqual({ starts: 1, dispatches: 1, leases: 1 })
  })

  it('lets Strata repair its own stale backend before leasing the stream', async () => {
    const model = strataFixture()
    let active = 0
    let repairs = 0
    let ready = false
    let reply: ServerResponse | undefined
    let modelOnWire: string | undefined
    let leaseAtDispatch: number | undefined
    const backend = await serve((request, response) => {
      leaseAtDispatch = active
      let encoded = ''
      request.setEncoding('utf8')
      request.on('data', (chunk: string) => { encoded += chunk })
      request.on('end', () => {
        const payload: { model?: string } = JSON.parse(encoded)
        modelOnWire = payload.model
        reply = response
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write('data: {"choices":[]}\n\n')
      })
    })
    const baseUrl = `http://127.0.0.1:${port(backend)}/v1`
    const manager = runtimeManager(model.id, async () => {
      // Real manager.stop() refuses to stop Strata with any active inference.
      if (active !== 0) throw new Error('Strata cannot recover while inference is active')
      repairs += 1
      ready = true
      return baseUrl
    })
    const snapshot = manager.snapshot
    manager.snapshot = () => ({ ...snapshot(), ...(ready ? { baseUrl } : {}) })
    manager.selectedModelMetadata = () => model
    manager.acquireInference = (id) => {
      expect(id).toBe(model.id)
      active += 1
      return () => { active -= 1 }
    }
    const proxy = await startProxy(manager)
    const response = await fetch(`http://127.0.0.1:${port(proxy)}/v1/chat/completions`, {
      method: 'POST', headers: { [PHOENIX_LOCAL_MODEL_HEADER]: model.id },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hola' }], stream: true }),
    })
    expect(response.status).toBe(200)
    expect(repairs).toBe(1)
    expect(leaseAtDispatch).toBe(1)
    expect(active).toBe(1)
    expect(modelOnWire).toBe(model.strataModelName)
    reply?.end('data: [DONE]\n\n')
    expect(await response.text()).toContain('[DONE]')
    expect(active).toBe(0)
  })

  it.each(['selection', 'mode', 'endpoint'] as const)('does not dispatch after Strata %s changes while starting', async (change) => {
    const model = strataFixture()
    let dispatched = 0
    const backend = await serve((_request, response) => {
      dispatched += 1
      response.end('Unexpected completion')
    })
    const baseUrl = `http://127.0.0.1:${port(backend)}/v1`
    let ready = false
    const manager = runtimeManager(model.id, async () => {
      ready = true
      return baseUrl
    })
    const snapshot = manager.snapshot
    manager.snapshot = () => {
      const original = { ...snapshot(), baseUrl }
      if (!ready) return original
      if (change === 'selection') return { ...original, selectedModelId: GEMMA_ID }
      if (change === 'mode') return { ...original, mode: 'off' }
      return { ...original, baseUrl: 'http://127.0.0.1:9/v1' }
    }
    manager.selectedModelMetadata = () => model
    let leases = 0
    manager.acquireInference = () => {
      leases += 1
      return () => {}
    }
    const proxy = await startProxy(manager)
    const response = await fetch(`http://127.0.0.1:${port(proxy)}/v1/chat/completions`, {
      method: 'POST', headers: { [PHOENIX_LOCAL_MODEL_HEADER]: model.id },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hola' }], stream: false }),
    })
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ error: {
      type: change === 'selection' ? 'phoenix_local_model_mismatch' : 'phoenix_local_strata_not_running',
    } })
    expect(dispatched).toBe(0)
    expect(leases).toBe(0)
  })

  it('holds a second completion at the proxy until the first stream ends', async () => {
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    let firstResponse: ServerResponse | undefined
    let requestCount = 0
    const backend = await serve((_req, response) => {
      if (++requestCount === 1) {
        firstResponse = response
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write('data: {"choices":[]}\n\n')
        markStarted()
        return
      }
      response.end('second request')
    })
    const proxy = await startProxy(runtimeManager(GEMMA_ID, async () => `http://127.0.0.1:${port(backend)}/v1`))
    const url = `http://127.0.0.1:${port(proxy)}/v1/chat/completions`
    const send = () => fetch(url, {
      method: 'POST',
      body: JSON.stringify({ messages: [], stream: true }),
    })
    const first = send()
    await started
    const second = send()
    const active = await first
    await new Promise(resolve => setTimeout(resolve, 40))
    expect(requestCount).toBe(1)
    firstResponse?.end('data: [DONE]\n\n')
    await active.text()
    await expect((await second).text()).resolves.toBe('second request')
    expect(requestCount).toBe(2)
  })

  it('returns 409 for an unknown selected model in metadata', async () => {
    const proxy = await startProxy(runtimeManager('missing-local-model'))
    const response = await fetch(`http://127.0.0.1:${port(proxy)}/v1${PHOENIX_LOCAL_METADATA_PATH}`, {
      headers: { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION },
    })
    expect(response.status).toBe(409)
  })

  it('rejects a stale model header before starting the backend', async () => {
    let startCalls = 0
    const proxy = await startProxy(runtimeManager(QWEN_ID, async () => {
      startCalls += 1
      return 'http://127.0.0.1:9/v1'
    }))

    const response = await fetch(`http://127.0.0.1:${port(proxy)}/v1/responses`, {
      method: 'POST',
      headers: {
        authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION,
        [PHOENIX_LOCAL_MODEL_HEADER]: GEMMA_ID,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'phoenix-local', input: 'hola' }),
    })
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ error: { type: 'phoenix_local_model_mismatch' } })
    expect(startCalls).toBe(0)
  })

  it('rechecks the model after backend startup before forwarding', async () => {
    let selectedModelId = QWEN_ID
    let startCalls = 0
    const backend = await serve((_request, response) => { response.end('{}') })
    const manager = runtimeManager(QWEN_ID, async () => {
      startCalls += 1
      selectedModelId = GEMMA_ID
      return `http://127.0.0.1:${port(backend)}/v1`
    })
    manager.snapshot = () => ({
      selectedModelId,
      installedModelIds: [selectedModelId],
      mode: 'always-on',
      phase: 'running',
    })
    const proxy = await startProxy(manager)

    const response = await fetch(`http://127.0.0.1:${port(proxy)}/v1/responses`, {
      method: 'POST',
      headers: {
        authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION,
        [PHOENIX_LOCAL_MODEL_HEADER]: QWEN_ID,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'phoenix-local', input: 'hola' }),
    })
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ error: { type: 'phoenix_local_model_mismatch' } })
    expect(startCalls).toBe(1)
  })

  it('strips the internal model header before forwarding', async () => {
    let forwardedHeader: IncomingMessage['headers'][string]
    const backend = await serve((request, response) => {
      forwardedHeader = request.headers[PHOENIX_LOCAL_MODEL_HEADER]
      response.statusCode = 200
      response.setHeader('content-type', 'application/json')
      response.end('{}')
    })
    const proxy = await startProxy(runtimeManager(GEMMA_ID, async () => `http://127.0.0.1:${port(backend)}/v1`))

    const response = await fetch(`http://127.0.0.1:${port(proxy)}/v1/responses`, {
      method: 'POST',
      headers: {
        authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION,
        [PHOENIX_LOCAL_MODEL_HEADER]: GEMMA_ID,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'phoenix-local', input: 'hola' }),
    })
    expect(response.status).toBe(200)
    expect(forwardedHeader).toBeUndefined()
  })
})
