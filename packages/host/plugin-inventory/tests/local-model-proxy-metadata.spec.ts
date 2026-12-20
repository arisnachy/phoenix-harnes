import { once } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getLocalModel } from '../src/local-model/catalog.js'
import { createInferenceAdmission } from '../src/local-model/inference-admission.ts'
import type { LocalModelRuntimeManager } from '../src/local-model/manager.js'
import {
  PHOENIX_LOCAL_METADATA_PATH,
  PHOENIX_LOCAL_MODEL_HEADER,
  PHOENIX_LOCAL_PROXY_AUTHORIZATION,
  PHOENIX_LOCAL_STRATA_BENCHMARK_PATH,
  PHOENIX_LOCAL_STRATA_STATUS_PATH,
  startPhoenixLocalProxy,
  hasVisualInput,
} from '../src/local-model/proxy.js'

it('routes only actual structured image blocks away from the text-only slot', () => {
  const wire = (content: unknown) => new TextEncoder().encode(JSON.stringify({ messages: [{ role: 'user', content }] }))
  expect(hasVisualInput(wire([{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }]))).toBe(true)
  expect(hasVisualInput(wire([{ type: 'text', text: 'image_url' }]))).toBe(false)
  expect(hasVisualInput(wire('image_url'))).toBe(false)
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

async function startProxy(manager: LocalModelRuntimeManager, virtualCheckpointRoot?: string): Promise<Server> {
  const admission = createInferenceAdmission({ sampleMemory: () => ({ freeBytes: 6 * 1024 ** 3, totalBytes: 16 * 1024 ** 3 }) })
  const proxy = await startPhoenixLocalProxy(Promise.resolve(manager), { port: 0, admission,
    ...(virtualCheckpointRoot === undefined ? {} : {
      virtualCheckpointRoot, virtualMemory: { freeBytes: () => 10, reserveBytes: 5, sampleMs: 10 },
    }),
  })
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
  it.each([true, false])('advertises Strata image input only when its selected profile has vision (%s)', async (vision) => {
    const model = getLocalModel(QWEN_ID)
    if (model === undefined) throw new Error('Missing model fixture')
    const manager = runtimeManager('strata:vision-test')
    manager.selectedModelMetadata = () => ({ ...model, id: 'strata:vision-test', backend: 'strata', strataId: 'vision-test', strataModelName: 'vision-test', vision })
    const proxy = await startProxy(manager)
    const response = await fetch('http://127.0.0.1:' + String(port(proxy)) + '/v1' + PHOENIX_LOCAL_METADATA_PATH,
      { headers: { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION } })
    expect(response.status).toBe(200)
    expect((await response.json() as { supportsImages?: boolean }).supportsImages).toBe(vision ? true : undefined)
  })

  it('reports the calibrated desktop allocation during startup without inventing residency', async () => {
    const root = await mkdtemp(join(tmpdir(), 'phoenix-hearth-start-'))
    try {
      vi.stubEnv('PHOENIX_LOCAL_HEARTH_CONFIG', join(root, 'hearth-live.json'))
      vi.stubEnv('PHOENIX_LOCAL_HEARTH_MODEL', QWEN_ID)
      vi.stubEnv('PHOENIX_LOCAL_HEARTH_CONTEXT', '8192')
      const proxy = await startProxy(runtimeManager(QWEN_ID))
      const response = await fetch('http://127.0.0.1:' + String(port(proxy)) + '/v1' + PHOENIX_LOCAL_METADATA_PATH,
        { headers: { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION } })
      expect(response.status).toBe(200)
      const meta: unknown = await response.json()
      expect(meta).toMatchObject({ contextWindow: 8192, selectedModelId: QWEN_ID, preparing: true })
      expect(meta).not.toHaveProperty('residentContextWindow')
    } finally {
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('keeps same-model metadata usable if the supervised Hearth file is corrupt', async () => {
    const root = await mkdtemp(join(tmpdir(), 'phoenix-hearth-corrupt-'))
    try {
      const config = join(root, 'hearth-live.json')
      await writeFile(config, '{')
      vi.stubEnv('PHOENIX_LOCAL_HEARTH_CONFIG', config)
      vi.stubEnv('PHOENIX_LOCAL_HEARTH_MODEL', QWEN_ID)
      const proxy = await startProxy(runtimeManager(QWEN_ID))
      const response = await fetch('http://127.0.0.1:' + String(port(proxy)) + '/v1' + PHOENIX_LOCAL_METADATA_PATH,
        { headers: { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION } })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ selectedModelId: QWEN_ID })
    } finally {
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('routes explicitly qualified Hearth chat without starting Ollama or changing the request', async () => {
    const root = await mkdtemp(join(tmpdir(), 'phoenix-hearth-proxy-'))
    const config = join(root, 'hearth-live.json')
    const model = getLocalModel(QWEN_ID)
    if (model?.backend !== 'ollama') throw new Error('Expected Ollama fixture')
    const key = 'a'.repeat(64)
    const requests: unknown[] = []
    const backend = await serve((incoming, response) => {
      expect(incoming.headers.authorization).toBe('Bearer ' + key)
      if (incoming.url === '/health') {
        response.end(JSON.stringify({ schema: 1, ready: true, modelTag: model.ollamaModel, context: 8192, prefixTokens: 6000 }))
        return
      }
      void (async () => {
        const chunks: Buffer[] = []
        for await (const chunk of incoming as AsyncIterable<Buffer>) chunks.push(chunk)
        requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown)
        response.writeHead(200, { 'content-type': 'text/event-stream', 'x-phoenix-local-backend': 'hearth-native' })
        response.end('data: [DONE]\\n\\n')
      })()
    })
    await writeFile(config, JSON.stringify({ schema: 1, port: port(backend), key, modelTag: model.ollamaModel, context: 8192 }))
    vi.stubEnv('PHOENIX_LOCAL_HEARTH_CONFIG', config)
    const startOllama = vi.fn(async () => 'http://127.0.0.1:9/v1')
    const manager = runtimeManager(QWEN_ID, startOllama)
    try {
      const proxy = await startProxy(manager)
      const base = 'http://127.0.0.1:' + String(port(proxy)) + '/v1'
      const headers = { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION, [PHOENIX_LOCAL_MODEL_HEADER]: QWEN_ID,
        'content-type': 'application/json' }
      const metadata = await fetch(base + PHOENIX_LOCAL_METADATA_PATH, { headers })
      expect(metadata.status).toBe(200)
      await expect(metadata.json()).resolves.toMatchObject({ backend: 'hearth-native', contextWindow: 8192, recoveryContextWindow: 8192, selectedModelId: QWEN_ID })
      const wire = { model: 'phoenix-local', messages: [{ role: 'system', content: 'complete instructions' },
        { role: 'user', content: 'hello' }], stream: true }
      vi.stubEnv('PHOENIX_LOCAL_HEARTH_MODEL', QWEN_ID)
      vi.stubEnv('PHOENIX_LOCAL_HEARTH_PID', String(process.pid))
      const savedConfig = await readFile(config)
      await rm(config)
      const pending = fetch(base + '/chat/completions', { method: 'POST', headers, body: JSON.stringify(wire) })
      await new Promise(resolve => setTimeout(resolve, 650))
      await writeFile(config, savedConfig)
      const result = await pending
      expect(result.status).toBe(200)
      expect(result.headers.get('x-phoenix-local-backend')).toBe('hearth-native')
      await result.text()
      expect(requests).toEqual([wire])
      const snapshot = manager.snapshot()
      vi.spyOn(manager, 'snapshot').mockReturnValue({ ...snapshot, thinking: false })
      const instant = await fetch(base + '/chat/completions', { method: 'POST', headers, body: JSON.stringify(wire) })
      await instant.text()
      expect(requests[1]).toEqual({ ...wire, chat_template_kwargs: { enable_thinking: false } })
      expect(startOllama).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('continues an encrypted document checkpoint through a new proxy instance', async () => {
    const text = 'BEGIN\n' + 'a'.repeat(5_000) + '\nMIDDLE\n' + 'b'.repeat(5_000) + '\nEND'
    const root = await mkdtemp(join(tmpdir(), 'phoenix-checkpoint-http-'))
    const request = { document: text, question: 'Return all three markers.' }
    const sources: string[] = []
    let stopped = false
    let pageStarted!: () => void
    const reachedSecondPage = new Promise<void>((resolve) => { pageStarted = resolve })
    const backend = await serve((incoming, response) => {
      if (incoming.url === '/api/tags') {
        response.end(JSON.stringify({ models: [{ name: 'qwen3.5:2b-q4_K_M', digest: 'c'.repeat(64) }] }))
        return
      }
      if (incoming.url === '/api/version') { response.end(JSON.stringify({ version: 'test-runtime' })); return }
      void (async () => {
        incoming.setEncoding('utf8')
        let body = ''
        for await (const chunk of incoming as AsyncIterable<string>) body += chunk
        const payload = JSON.parse(body) as { messages: Array<{ content: string }> }
        const source = payload.messages[1]?.content ?? ''
        sources.push(source)
        if (sources.length === 2 && !stopped) { pageStarted(); return }
        const content = source.match(/BEGIN|MIDDLE|END/gu)?.join(' ') ?? 'NONE'
        response.end(JSON.stringify({ done: true, done_reason: 'stop', message: { content }, prompt_eval_count: 100, eval_count: 4 }))
      })()
    })
    const manager = runtimeManager(QWEN_ID, async () => `http://127.0.0.1:${port(backend)}/v1`)
    manager.selectedModelMetadata = () => ({ ...getLocalModel(QWEN_ID)!, contextWindow: 4096 })
    const send = (proxy: Server, signal?: AbortSignal, resume = false) => fetch(`http://127.0.0.1:${port(proxy)}/v1/phoenix-local/virtual-context`, {
      method: 'POST', ...(signal === undefined ? {} : { signal }),
      body: JSON.stringify(resume ? { sourceSha256: createHash('sha256').update(text).digest('hex'), question: request.question } : request),
      headers: { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION, [PHOENIX_LOCAL_MODEL_HEADER]: QWEN_ID,
        'x-phoenix-local-checkpoint': 'b'.repeat(64) },
    })
    try {
      const first = await startProxy(manager, root)
      const ctrl = new AbortController()
      const aborted = expect(send(first, ctrl.signal)).rejects.toMatchObject({ name: 'AbortError' })
      await reachedSecondPage
      ctrl.abort()
      await aborted
      first.closeAllConnections()
      await new Promise<void>((resolve) => { first.close(() => { resolve() }) })
      stopped = true
      const response = await send(await startProxy(manager, root), undefined, true)
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({ answer: 'BEGIN MIDDLE END', coveredCodeUnits: text.length })
      expect(sources.filter(source => source.startsWith('BEGIN\n') && source.length > 500)).toHaveLength(1)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('uses only verified physical residency for automatic encrypted history paging and removes its temporary journal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'phoenix-history-http-'))
    const contexts: number[] = []
    const backend = await serve((incoming, response) => {
      if (incoming.url === '/api/tags') {
        response.end(JSON.stringify({ models: [{ name: 'qwen3.5:2b-q4_K_M', digest: 'c'.repeat(64) }] }))
        return
      }
      if (incoming.url === '/api/version') { response.end(JSON.stringify({ version: 'test-runtime' })); return }
      void (async () => {
        incoming.setEncoding('utf8')
        let body = ''
        for await (const chunk of incoming as AsyncIterable<string>) body += chunk
        const payload = JSON.parse(body) as { options: { num_ctx: number } }
        contexts.push(payload.options.num_ctx)
        response.end(JSON.stringify({ done: true, done_reason: 'stop', message: { content: 'MARKER' },
          prompt_eval_count: 100, eval_count: 2 }))
      })()
    })
    const manager = runtimeManager(QWEN_ID, async () => `http://127.0.0.1:${port(backend)}/v1`)
    let resident = 0
    manager.selectedModelMetadata = () => ({ ...getLocalModel(QWEN_ID)!, contextWindow: 8192,
      ...(resident === 0 ? {} : { residentContextWindow: resident, residentBytes: 2_000_000_000 }) })
    try {
      const proxy = await startProxy(manager, root)
      const document = 'MARKER ' + 'data '.repeat(1500)
      const send = () => fetch(`http://127.0.0.1:${port(proxy)}/v1/phoenix-local/virtual-context`, {
        method: 'POST', headers: { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION,
          [PHOENIX_LOCAL_MODEL_HEADER]: QWEN_ID, 'x-phoenix-local-ephemeral-history': '1' },
        body: JSON.stringify({ document, question: 'Return the marker.' }),
      })
      const cold = await send()
      expect(cold.status).toBe(409)
      await cold.body?.cancel()
      expect(contexts).toEqual([])
      resident = 4096
      const result = await send()
      expect(result.status).toBe(200)
      await expect(result.json()).resolves.toMatchObject({ physicalContextWindow: 4096,
        logicalContextTarget: 65536, coveredCodeUnits: document.length, answer: 'MARKER' })
      expect(contexts.length).toBeGreaterThan(1)
      expect(contexts.every(context => context === 4096)).toBe(true)
      await vi.waitFor(async () => { expect(await readdir(root)).toEqual([]) })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('runs exhaustive text analysis through the selected Ollama route and reports measured usage', async () => {
    const document = 'FIRST\n' + 'a'.repeat(5_000) + '\nMIDDLE\n' + 'b'.repeat(5_000) + '\nLAST'
    const question = 'Return the three markers.'
    const seen: string[] = []
    const nativeRequests: Array<{ url: string | undefined; payload: unknown }> = []
    let finishReason = 'stop'
    const backend = await serve((request, response) => {
      void (async () => {
        request.setEncoding('utf8')
        let body = ''
        for await (const chunk of request as AsyncIterable<string>) body += chunk
        const payload = JSON.parse(body) as { messages?: Array<{ content: string }> }
        nativeRequests.push({ url: request.url, payload })
        const content = payload.messages?.[1]?.content ?? ''
        seen.push(content)
        const markers = content.match(/FIRST|MIDDLE|LAST/gu)?.join(' ') ?? 'No markers.'
        response.end(JSON.stringify({ done: true, done_reason: finishReason, message: { content: markers },
          prompt_eval_count: 100, eval_count: 10 }))
      })()
    })
    const manager = runtimeManager(QWEN_ID, async () => `http://127.0.0.1:${port(backend)}/v1`)
    manager.selectedModelMetadata = () => ({ ...getLocalModel(QWEN_ID)!, contextWindow: 4096 })
    const proxy = await startProxy(manager)
    const url = `http://127.0.0.1:${port(proxy)}/v1/phoenix-local/virtual-context`
    const headers = { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION, [PHOENIX_LOCAL_MODEL_HEADER]: QWEN_ID }
    const send = (overrides: Record<string, string> = {}) => fetch(url, { method: 'POST', headers: { ...headers, ...overrides },
      body: JSON.stringify({ document, question }) })
    expect((await send({ authorization: '' })).status).toBe(401)
    expect((await send({ [PHOENIX_LOCAL_MODEL_HEADER]: GEMMA_ID })).status).toBe(409)
    expect((await fetch(url, { method: 'POST', headers, body: '{' })).status).toBe(400)
    expect(seen).toEqual([])
    const response = await send()
    expect(response.status).toBe(200)
    expect(seen.length).toBeGreaterThan(3)
    const report = await response.json() as { pages: Array<{ start: number; end: number }> }
    expect(report).toMatchObject({ answer: 'FIRST MIDDLE LAST', model: QWEN_ID,
      physicalContextWindow: 4096, logicalContextTarget: 65_536, coveredCodeUnits: document.length,
      usage: { calls: seen.length, inputTokens: seen.length * 100, outputTokens: seen.length * 10 } })
    expect(report.pages[0]?.start).toBe(0)
    expect(report.pages.at(-1)?.end).toBe(document.length)
    expect(JSON.stringify(report)).not.toContain('a'.repeat(80))
    for (const native of nativeRequests) {
      expect(native).toMatchObject({ url: '/api/chat', payload: {
        model: 'qwen3.5:2b-q4_K_M', stream: false, options: { num_ctx: 4096 },
      } })
      expect(native.payload).not.toHaveProperty('tools')
    }
    expect(seen.every(content => Buffer.byteLength(content) < 4096)).toBe(true)

    const small = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ document: 'FIRST', question }) })
    expect(small.status).toBe(200)
    await expect(small.json()).resolves.toMatchObject({ answer: 'FIRST', pages: [{ start: 0, end: 5 }], usage: { calls: 1 } })

    finishReason = 'length'
    const incomplete = await send()
    expect(incomplete.status).toBe(502)
    await expect(incomplete.json()).resolves.toMatchObject({ error: { type: 'virtual_inference_incomplete' } })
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
      maxTokens: Math.max(1, (getLocalModel(QWEN_ID)?.contextWindow ?? 0) - 1),
      outputPlanningTokens: getLocalModel(QWEN_ID)?.maxTokens,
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

  it('admits the native maximum while sizing the full prompt and retaining useful KV residency', async () => {
    const model = getLocalModel(QWEN_ID)
    if (model?.backend !== 'ollama') throw new Error('Missing fixture')
    vi.stubEnv('PHOENIX_LOCAL_NATIVE_MAX_EXPERIMENT', '1')
    try {
      const sent: unknown[] = []
      const backend = await serve((incoming, response) => {
        void (async () => {
          if (incoming.url === '/api/ps') { response.end('{"models":[]}'); return }
          incoming.setEncoding('utf8')
          let raw = ''
          for await (const chunk of incoming as AsyncIterable<string>) raw += chunk
          sent.push(JSON.parse(raw) as unknown)
          response.end(JSON.stringify({ done: true, done_reason: 'stop', message: { content: 'OK' } }))
        })()
      })
      const manager = runtimeManager(QWEN_ID, async () => `http://127.0.0.1:${port(backend)}/v1`)
      manager.selectedModelMetadata = () => ({ ...model, contextWindow: 24576,
        nativeContextWindow: 262144, recoveryContextWindow: 262144,
        residentContextWindow: 12288, residentBytes: 2_000_000_000 })
      const negotiate = vi.fn<NonNullable<LocalModelRuntimeManager['negotiateOllamaContext']>>()
      manager.negotiateOllamaContext = negotiate
      const proxy = await startProxy(manager)
      const base = `http://127.0.0.1:${port(proxy)}/v1`
      const headers = { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION, [PHOENIX_LOCAL_MODEL_HEADER]: QWEN_ID }
      const metadata = await fetch(base + PHOENIX_LOCAL_METADATA_PATH, { headers })
      expect(await metadata.json()).toMatchObject({
        nativeMaxExperiment: true, contextWindow: 262144, residentContextWindow: 12288,
      })
      const requested = await fetch(base + PHOENIX_LOCAL_METADATA_PATH + '?required_context=76969', { method: 'POST', headers })
      expect(requested.status).toBe(200)
      await requested.json()
      const messages = [{ role: 'system', content: 'Complete PHOENIX core.' + ' data'.repeat(50_000) },
        { role: 'user', content: 'Hola' }]
      const response = await fetch(base + '/chat/completions', {
        method: 'POST', headers: { ...headers, 'x-phoenix-local-required-context': '76969' },
        body: JSON.stringify({ model: 'phoenix-local', messages, max_tokens: 32, stream: false }),
      })
      expect(response.status).toBe(200)
      await response.json()
      expect(negotiate).not.toHaveBeenCalled()
      expect(sent).toEqual([expect.objectContaining({ messages, keep_alive: expect.stringMatching(/^(?:2|10|30)m$/u) as unknown,
        options: expect.objectContaining({ num_ctx: 77824, num_predict: 32 }) as unknown })])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.each([QWEN_ID, GEMMA_ID])('exports the first real local chat unchanged for backend model %s', async (modelId) => {
    const root = await mkdtemp(join(tmpdir(), 'phoenix-local-request-'))
    const capture = join(root, 'request.json')
    vi.stubEnv('PHOENIX_LOCAL_CAPTURE_REQUEST', capture)
    try {
      const manager = runtimeManager(modelId)
      const proxy = await startProxy(manager)
      const url = `http://127.0.0.1:${port(proxy)}/v1/chat/completions`
      const headers = { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION, 'content-type': 'application/json' }
      const original = JSON.stringify({ model: 'phoenix-local', messages: [
        { role: 'system', content: 'Full original PHOENIX test instructions' },
        { role: 'user', content: 'Hola' },
      ], stream: false })
      const prewarm = await fetch(url, { method: 'POST', headers: { ...headers,
        'x-phoenix-local-cognitive-prewarm': '1' }, body: original })
      await prewarm.text()
      expect(await readdir(root)).toEqual([])
      const first = await fetch(url, { method: 'POST', headers, body: original })
      await first.text()
      expect(await readFile(capture, 'utf8')).toBe(original)
      const second = await fetch(url, { method: 'POST', headers, body: original.replace('Hola', 'Adiós') })
      await second.text()
      expect(await readFile(capture, 'utf8')).toBe(original)
    } finally {
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('waits for the image GPU handoff before leasing the selected chat model', async () => {
    const entered = Promise.withResolvers<void>()
    const restored = Promise.withResolvers<void>()
    const model = getLocalModel(QWEN_ID)
    if (model === undefined) throw new Error('Missing model fixture')
    const backend = await serve((_request, response) => {
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK' } }] }))
    })
    const id = 'strata:media-restore'
    const manager = runtimeManager(id, async () => `http://127.0.0.1:${port(backend)}/v1`)
    manager.selectedModelMetadata = () => ({
      ...model, id, backend: 'strata', strataId: 'media-restore', strataModelName: 'test',
    })
    manager.waitForMediaRestore = async () => {
      entered.resolve()
      await restored.promise
    }
    let pending = true
    manager.acquireInference = () => {
      if (pending) throw new Error('The chat cannot take the GPU yet')
      return () => {}
    }
    const proxy = await startProxy(manager)
    const reply = fetch(`http://127.0.0.1:${port(proxy)}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION, [PHOENIX_LOCAL_MODEL_HEADER]: id },
      body: JSON.stringify({ model: 'phoenix-local', messages: [{ role: 'user', content: 'Hola' }], stream: false }),
    })
    try {
      expect(await Promise.race([entered.promise.then(() => 'waiting'), reply.then(() => 'returned')])).toBe('waiting')
    } finally {
      pending = false
      restored.resolve()
    }
    expect((await reply).status).toBe(200)
  })

  it('readmits native context overflow before inference without changing the selected model or prompt', async () => {
    const source = 'MARKER ' + 'data '.repeat(48_000)
    const messages = [{ role: 'user', content: source }]
    const model = getLocalModel(QWEN_ID)
    if (model?.backend !== 'ollama') throw new Error('Missing fixture')
    let contextWindow = 73728
    let leases = 0
    const sent: unknown[] = []
    const backend = await serve((incoming, response) => {
      void (async () => {
        if (incoming.url === '/api/ps') { response.end('{"models":[]}'); return }
        incoming.setEncoding('utf8')
        let raw = ''
        for await (const chunk of incoming as AsyncIterable<string>) raw += chunk
        sent.push(JSON.parse(raw) as unknown)
        response.end(JSON.stringify({ done: true, done_reason: 'stop', message: { content: 'OK' } }))
      })()
    })
    const manager = runtimeManager(QWEN_ID, async () => `http://127.0.0.1:${port(backend)}/v1`)
    manager.selectedModelMetadata = () => ({ ...model, ollamaModel: 'fixture:native-readmission',
      contextWindow, nativeContextWindow: 131072, recoveryContextWindow: 131072, maxTokens: 2048,
      residentContextWindow: contextWindow, residentBytes: 2_000_000_000 })
    manager.acquireInference = () => { leases++; return () => { leases-- } }
    const negotiate = vi.fn<NonNullable<LocalModelRuntimeManager['negotiateOllamaContext']>>(async (id, required) => {
      expect(id).toBe(QWEN_ID)
      expect(leases).toBe(0)
      expect(required).toBeGreaterThan(73728)
      contextWindow = Math.ceil(required / 4096) * 4096
      return { status: 'confirmed', reason: 'resident-verified', requested: required,
        freeRamBytes: 6 * 1024 ** 3, phase: 'running', mode: 'always-on', linked: true }
    })
    manager.negotiateOllamaContext = negotiate
    const proxy = await startProxy(manager)
    const response = await fetch(`http://127.0.0.1:${port(proxy)}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION,
        [PHOENIX_LOCAL_MODEL_HEADER]: QWEN_ID },
      body: JSON.stringify({ model: 'phoenix-local', messages, max_tokens: 2048, stream: false }),
    })
    expect(response.status).toBe(200)
    await response.json()
    expect(negotiate).toHaveBeenCalledTimes(1)
    expect(sent).toEqual([expect.objectContaining({ model: 'fixture:native-readmission', messages,
      options: expect.objectContaining({ num_ctx: contextWindow, num_predict: 2048 }) as unknown })])
  })

  it('does not forward an oversized native request when context expansion is denied', async () => {
    const model = getLocalModel(QWEN_ID)
    if (model?.backend !== 'ollama') throw new Error('Missing fixture')
    const start = vi.fn(async () => 'http://127.0.0.1:9/v1')
    const manager = runtimeManager(QWEN_ID, start)
    manager.selectedModelMetadata = () => ({ ...model, contextWindow: 73728,
      nativeContextWindow: 131072, recoveryContextWindow: 131072 })
    const negotiate = vi.fn<NonNullable<LocalModelRuntimeManager['negotiateOllamaContext']>>(async (_id, required) => ({
      status: 'blocked', reason: 'context-recovery-memory-pressure', requested: required,
      freeRamBytes: 2 * 1024 ** 3, phase: 'running', mode: 'always-on', linked: true,
    }))
    manager.negotiateOllamaContext = negotiate
    const proxy = await startProxy(manager)
    const response = await fetch(`http://127.0.0.1:${port(proxy)}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION,
        [PHOENIX_LOCAL_MODEL_HEADER]: QWEN_ID, 'x-phoenix-local-required-context': '74583' },
      body: JSON.stringify({ model: 'phoenix-local', messages: [{ role: 'user', content: 'hello' }] }),
    })
    expect(response.status).toBe(413)
    await expect(response.json()).resolves.toMatchObject({ error: {
      type: 'local_context_exceeded',
      message: expect.stringContaining('context-recovery-memory-pressure') as unknown,
    } })
    expect(negotiate).toHaveBeenCalledExactlyOnceWith(QWEN_ID, 74583, expect.any(AbortSignal))
    expect(start).not.toHaveBeenCalled()
  })

  it('distinguishes a configured context ceiling from native model capacity', async () => {
    const model = getLocalModel(QWEN_ID)
    if (model?.backend !== 'ollama') throw new Error('Missing fixture')
    const start = vi.fn(async () => 'http://127.0.0.1:9/v1')
    const manager = runtimeManager(QWEN_ID, start)
    manager.selectedModelMetadata = () => ({ ...model, contextWindow: 53248,
      nativeContextWindow: 131072, recoveryContextWindow: 65536 })
    const negotiate = vi.fn<NonNullable<LocalModelRuntimeManager['negotiateOllamaContext']>>(async (_id, required) => ({
      status: 'blocked', reason: 'outside-context-ceiling', requested: required,
      freeRamBytes: 2 * 1024 ** 3, phase: 'running', mode: 'always-on', linked: true,
    }))
    manager.negotiateOllamaContext = negotiate
    const proxy = await startProxy(manager)
    const response = await fetch(`http://127.0.0.1:${port(proxy)}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION,
        [PHOENIX_LOCAL_MODEL_HEADER]: QWEN_ID, 'x-phoenix-local-required-context': '76969' },
      body: JSON.stringify({ model: 'phoenix-local', messages: [{ role: 'user', content: 'hola' }] }),
    })
    expect(response.status).toBe(413)
    await expect(response.json()).resolves.toMatchObject({ error: {
      type: 'local_context_exceeded',
      message: expect.stringContaining('máximo configurado es 65536') as unknown,
    } })
    expect(negotiate).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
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
