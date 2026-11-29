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
      cachePolicy: { backend: 'ollama', nativePrefixReuse: 'backend-managed', persistent: false },
    })
    expect(startCalls).toBe(0)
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

  it('reports managed GGUF policy and preserves full requests across sequential cache reuse', async () => {
    const seen: Record<string, unknown>[] = []
    const backend = await serve(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer))
      seen.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
      response.setHeader('content-type', 'text/event-stream')
      response.end('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n')
    })
    const proxy = await startProxy(runtimeManager(GEMMA_ID, async () => `http://127.0.0.1:${port(backend)}/v1`))
    const base = `http://127.0.0.1:${port(proxy)}/v1`
    const metadata = await fetch(base + PHOENIX_LOCAL_METADATA_PATH, {
      headers: { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION },
    })
    await expect(metadata.json()).resolves.toMatchObject({
      cachePolicy: { backend: 'llama-server', nativePrefixReuse: true, sharedRamCache: false, persistent: false },
    })
    const messages = [{ role: 'system', content: 'stable system' }, { role: 'user', content: 'unique first' }]
    const tools = [{ type: 'function', function: { name: 'inspect', parameters: { type: 'object' } } }]
    const payload = { model: 'phoenix-local', messages, tools, stream: true, max_tokens: 42 }
    const send = async (body: Record<string, unknown>) => {
      const response = await fetch(base + '/chat/completions', {
        method: 'POST',
        headers: { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      expect(response.status).toBe(200)
      expect(response.headers.get('x-phoenix-local-first-byte-ms')).toMatch(/^\d+$/)
      expect(await response.text()).toContain('[DONE]')
    }
    await send(payload)
    const second = { ...payload, messages: [messages[0], { role: 'user', content: 'unique second' }] }
    await send(second)
    await send({ ...second, cache_prompt: false })
    expect(seen).toEqual([{ ...payload, cache_prompt: true }, { ...second, cache_prompt: true }, { ...second, cache_prompt: false }])
  })

  it('retries only the automatically added cache field on an explicit upstream rejection', async () => {
    const seen: Record<string, unknown>[] = []
    const backend = await serve(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer))
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
      seen.push(payload)
      response.setHeader('content-type', 'application/json')
      if ('cache_prompt' in payload) {
        response.statusCode = 400
        response.end(JSON.stringify({ error: { param: 'cache_prompt', message: 'unsupported parameter' } }))
      } else {
        response.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }))
      }
    })
    const proxy = await startProxy(runtimeManager(GEMMA_ID, async () => `http://127.0.0.1:${port(backend)}/v1`))
    const url = `http://127.0.0.1:${port(proxy)}/v1/chat/completions`
    const payload = { model: 'phoenix-local', messages: [{ role: 'user', content: 'test' }], max_tokens: 16 }
    const send = (input: Record<string, unknown>) => fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
    })
    const recovered = await send(payload)
    expect(recovered.status).toBe(200)
    expect(recovered.headers.get('x-phoenix-local-cache-fallback')).toBe('explicit-field-rejection')
    await recovered.json()
    const explicit = await send({ ...payload, cache_prompt: false })
    expect(explicit.status).toBe(400)
    await explicit.json()
    expect(seen).toEqual([{ ...payload, cache_prompt: true }, payload, { ...payload, cache_prompt: false }])
  })

  it('does not retry unrelated upstream errors even with automatic caching', async () => {
    let calls = 0
    const backend = await serve((_request, response) => {
      calls++
      response.statusCode = 400
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ error: { param: 'messages', message: 'invalid messages' } }))
    })
    const proxy = await startProxy(runtimeManager(GEMMA_ID, async () => `http://127.0.0.1:${port(backend)}/v1`))
    const response = await fetch(`http://127.0.0.1:${port(proxy)}/v1/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'phoenix-local', messages: [] }),
    })
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: { param: 'messages' } })
    expect(calls).toBe(1)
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
