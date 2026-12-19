import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createInferenceAdmission } from '../src/local-model/inference-admission.js'
import type { LocalModelRuntimeManager } from '../src/local-model/manager.js'
import { PHOENIX_LOCAL_PROXY_AUTHORIZATION, startPhoenixLocalProxy } from '../src/local-model/proxy.js'

import { describe, expect, it } from 'vitest'
import { rewriteOllamaOpenAiBody } from '../src/local-model/proxy.js'
import type { LocalModelCatalogEntry } from '../src/local-model/types.js'

const model: LocalModelCatalogEntry = {
  id: 'rustingstrata:qwen4', backend: 'rustingstrata', rustingStrataId: 'qwen4',
  rustingStrataModelName: 'qwen4-loaded', displayName: 'Qwen4', contextWindow: 200000,
  maxTokens: 199999, sizeBytes: 1, estimatedRamBytes: 1, recommended: false,
}

describe('RustingStrata OpenAI transport', () => {
  it('only maps model identity and explicit output field, preserving the original cognitive payload', () => {
    const payload = {
      model: model.id, messages: [{ role: 'system', content: 'Keep all of this.' }, { role: 'user', content: 'hola' }],
      tools: [{ type: 'function', function: { name: 'read', parameters: { type: 'object' } } }],
      reasoning_effort: 'high', stream: true, max_completion_tokens: 500,
    }
    const bytes = rewriteOllamaOpenAiBody('/chat/completions', new TextEncoder().encode(JSON.stringify(payload)), model, false, true)
    const { max_completion_tokens: _alias, ...original } = payload
    expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual({ ...original, model: 'qwen4-loaded', max_tokens: 500 })
  })

  it('does not add a cap or lower reasoning when neither was requested', () => {
    const payload = { model: model.id, messages: [{ role: 'user', content: 'hola' }] }
    const bytes = rewriteOllamaOpenAiBody('/chat/completions', new TextEncoder().encode(JSON.stringify(payload)), model, false, true)
    expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual({ ...payload, model: 'qwen4-loaded' })
    expect(() => rewriteOllamaOpenAiBody('/responses', new Uint8Array(), model)).toThrow('RustingStrata')
  })
})

it('never exposes the RustingStrata admin surface or forwards the caller token', async () => {
  const hits: { path: string | undefined; auth: string | undefined; forwarded: string | undefined }[] = []
  const upstream = createServer((request, response) => {
    hits.push({ path: request.url, auth: request.headers.authorization, forwarded: request.headers['x-forwarded-for'] as string | undefined })
    request.resume()
    response.setHeader('content-type', 'text/event-stream')
    response.end('data: {"choices":[{"delta":{"reasoning_content":"checking"}},{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n')
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const endpoint = 'http://127.0.0.1:' + String((upstream.address() as AddressInfo).port) + '/v1'
  const manager = {
    snapshot: () => ({ mode:'on-demand', phase:'running', selectedModelId:model.id, baseUrl:endpoint }),
    selectedModelMetadata: () => model,
    ensureRunning: async () => endpoint,
    rustingStrataAuthorization: () => 'Bearer engine-only',
  } as unknown as LocalModelRuntimeManager
  const admission = createInferenceAdmission({ sampleMemory: () => ({ freeBytes: 8 * 1024 ** 3, totalBytes: 16 * 1024 ** 3 }) })
  const proxy = await startPhoenixLocalProxy(Promise.resolve(manager), { port:0, admission })
  try {
    const base = 'http://127.0.0.1:' + String((proxy.address() as AddressInfo).port)
    const init = { method:'POST', headers: { authorization:PHOENIX_LOCAL_PROXY_AUTHORIZATION, 'x-forwarded-for':'10.0.0.1' },
      body:JSON.stringify({ model:model.id, messages:[{ role:'user', content:'hola' }], stream:true }) }
    await (await fetch(base + '/v1/api/load', init)).body?.cancel()
    await (await fetch(base + '/v1/chat/completions?admin=true', init)).body?.cancel()
    await (await fetch(base + '/v1/chat/completions', { ...init, headers:{ authorization:'Bearer untrusted' } })).body?.cancel()
    expect(hits).toEqual([])
    const response = await fetch(base + '/v1/chat/completions', init)
    expect(await response.text()).toContain('reasoning_content')
    expect(hits).toEqual([{ path:'/v1/chat/completions', auth:'Bearer engine-only', forwarded:undefined }])
  } finally {
    for (const server of [proxy, upstream]) {
      server.closeAllConnections()
      await new Promise<void>((resolve) => {server.close(() => {resolve()})})
    }
  }
})
