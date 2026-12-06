import { once } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { getLocalModel } from '../src/local-model/catalog.js'
import type { LocalModelRuntimeManager } from '../src/local-model/manager.js'
import {
  PHOENIX_LOCAL_METADATA_PATH,
  PHOENIX_LOCAL_MODEL_HEADER,
  PHOENIX_LOCAL_PROXY_AUTHORIZATION,
  PHOENIX_LOCAL_STRATA_BENCHMARK_PATH,
  PHOENIX_LOCAL_STRATA_STATUS_PATH,
  startPhoenixLocalProxy,
} from '../src/local-model/proxy.js'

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

async function startProxy(manager: LocalModelRuntimeManager): Promise<Server> {
  const proxy = await startPhoenixLocalProxy(Promise.resolve(manager), { port: 0 })
  servers.push(proxy)
  return proxy
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  }
})

describe('Phoenix Local proxy metadata and model fencing', () => {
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

  it('negotiates a larger context only for the authenticated exact selected model', async () => {
    const model = getLocalModel(QWEN_ID)!
    const manager = runtimeManager(QWEN_ID, async () => { throw new Error('Unexpected generic startup') })
    let contextWindow = 4096
    let calls = 0
    manager.selectedModelMetadata = () => ({ ...model, contextWindow })
    manager.negotiateOllamaContext = async (id, minimum) => {
      expect(id).toBe(QWEN_ID)
      expect(minimum).toBe(16384)
      calls++
      contextWindow = minimum
      return { status: 'confirmed', reason: 'resident-verified', requested: minimum,
        freeRamBytes: 5_000_000_000, phase: 'ready', mode: 'on-demand', linked: true }
    }
    const proxy = await startProxy(manager)
    const url = `http://127.0.0.1:${port(proxy)}/v1${PHOENIX_LOCAL_METADATA_PATH}?required_context=16384`
    const headers = { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION, [PHOENIX_LOCAL_MODEL_HEADER]: QWEN_ID }
    expect((await fetch(url, { method: 'POST' })).status).toBe(401)
    expect((await fetch(url, { method: 'POST', headers: { ...headers, [PHOENIX_LOCAL_MODEL_HEADER]: GEMMA_ID } })).status).toBe(409)
    const response = await fetch(url, { method: 'POST', headers })
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ selectedModelId: QWEN_ID, contextWindow: 16384,
      contextNegotiation: { status: 'confirmed', reason: 'resident-verified' } })
    expect(calls).toBe(1)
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
