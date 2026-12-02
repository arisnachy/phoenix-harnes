import { once } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { getLocalModel } from '../src/local-model/catalog.js'
import { parseInstalledStrata } from '../src/local-model/strata-runtime.ts'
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

  it('provides host-owned Strata response evidence only for successful upstream data', async () => {
    const model = parseInstalledStrata(
      { families: [{ title: 'Test', sizes: [{ id: 'test-q3', model: 'Q3', installed: true, on_this_pc: 'fits', memory_gb: 1 }] }] },
      { installed: { models: [{ model: 'test-q3', model_name: 'Test Q3', host: '127.0.0.1', api_key_set: false, ready: true, context: 8192, disk_bytes: 100 }] } },
    )[0]!
    const evidenceId = 'x-phoenix-local-inference-id'
    const engineHeader = 'x-phoenix-local-inference-engine'
    const modelHeader = 'x-phoenix-local-inference-model'
    const timingHeader = 'x-phoenix-local-inference-first-byte-ms'
    let fail = false
    let empty = false
    const backend = await serve((request, response) => {
      expect(request.headers[evidenceId]).toBeUndefined()
      response.setHeader(evidenceId, 'spoofed')
      response.setHeader(engineHeader, 'spoofed')
      response.setHeader(modelHeader, 'spoofed')
      response.setHeader(timingHeader, 'spoofed')
      response.statusCode = fail ? 503 : empty ? 204 : 200
      response.end(empty ? undefined : 'data: [DONE]\n\n')
    })
    const manager = runtimeManager(model.id, async () => `http://127.0.0.1:${port(backend)}/v1`)
    manager.selectedModelMetadata = () => model
    const proxy = await startProxy(manager)
    const send = () => fetch(`http://127.0.0.1:${port(proxy)}/v1/chat/completions`, {
      method: 'POST',
      headers: { [evidenceId]: 'caller-spoof', 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [], stream: true }),
    })
    const first = await send()
    expect(first.status).toBe(200)
    expect(first.headers.get(evidenceId)).toMatch(/^[a-f0-9-]{36}$/)
    expect(first.headers.get(engineHeader)).toBe('strata')
    expect(first.headers.get(modelHeader)).toBe(model.id)
    expect(first.headers.get(timingHeader)).toMatch(/^\d+$/)
    await first.text()
    const second = await send()
    expect(second.headers.get(evidenceId)).not.toBe(first.headers.get(evidenceId))
    await second.text()
    fail = true
    const failed = await send()
    expect(failed.status).toBe(503)
    expect(failed.headers.get(evidenceId)).toBeNull()
    expect(failed.headers.get(engineHeader)).toBeNull()
    await failed.text()
    fail = false
    empty = true
    const noContent = await send()
    expect(noContent.status).toBe(204)
    expect(noContent.headers.get(evidenceId)).toBeNull()
    expect(noContent.headers.get(engineHeader)).toBeNull()
  })

})
