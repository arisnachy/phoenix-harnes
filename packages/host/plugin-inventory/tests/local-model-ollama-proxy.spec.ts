import { describe, expect, it } from 'vitest'
import { getLocalModel } from '../src/local-model/catalog.js'
import { rewriteOllamaOpenAiBody } from '../src/local-model/proxy.js'
import { toNativeOllamaChat, estimateNativePromptTokens, observeNativePromptTokens } from '../src/local-model/ollama-native-chat.js'

const qwen = getLocalModel('qwen3.5-2b-ollama-q4-k-m')
const native = getLocalModel('gemma-4-e2b-it-q4-0')

function encode(input: Record<string, unknown>): Uint8Array<ArrayBuffer> {
  const raw = Buffer.from(JSON.stringify(input), 'utf8')
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  bytes.set(raw)
  return bytes
}

function decode(body: Uint8Array<ArrayBuffer> | undefined): Record<string, unknown> {
  expect(body).toBeDefined()
  return JSON.parse(Buffer.from(body!).toString('utf8')) as Record<string, unknown>
}

describe('Phoenix Local Ollama proxy', () => {
  it('does not shrink the native context below the admitted harness minimum', () => {
    if (qwen?.backend !== 'ollama') throw Error('Missing Ollama test model')
    const model = { ...qwen, contextWindow: 32768, maxTokens: 2048, residentContextWindow: 8192 }
    const request = encode({ model: 'phoenix-local', messages: [{ role: 'user', content: 'hola' }] })
    const result = toNativeOllamaChat(request, model, false, false, 8192)
    expect((result.payload.options as { num_ctx: number }).num_ctx).toBeGreaterThanOrEqual(8192)
    expect(() => toNativeOllamaChat(request, { ...model, contextWindow: 4096 }, false, false, 8192)).toThrow(/tokens/)
  })

  it('ignores an inflated adapter minimum only for automatic output and retains the complete native payload', () => {
    if (qwen?.backend !== 'ollama') throw Error('Missing Ollama test model')
    const model = { ...qwen, contextWindow: 36864, maxTokens: 2048,
      residentContextWindow: 8192, residentBytes: 2_000_000_000 }
    const messages = [{ role: 'system', content: 'Preserve original identity and policy.' },
      { role: 'user', content: '¿Cuál es tu objetivo?' }]
    const request = encode({ model: 'phoenix-local', messages, max_tokens: 2048 })
    const result = toNativeOllamaChat(request, model, false, false, 77824, true)
    expect(result.requiredContext).toBeLessThanOrEqual(8192)
    expect(result.payload.messages).toEqual(messages)
    expect(result.payload.options).toMatchObject({ num_ctx: 8192 })
    expect(() => toNativeOllamaChat(request, model, false, false, 77824)).toThrow(/tokens/)
    const oversized = encode({ messages: [{ role: 'system', content: 'x'.repeat(200_000) }, messages[1]!] })
    expect(() => toNativeOllamaChat(oversized, model, false, false, 0, true)).toThrow(/tokens/)
  })

  it('keeps identical native tool catalogs in a stable order without dropping definitions', () => {
    if (qwen?.backend !== 'ollama') throw Error('Missing Ollama test model')
    const model = { ...qwen, contextWindow: 32768, capabilities: ['completion', 'tools'] }
    const alpha = { type: 'function', function: { name: 'alpha', description: 'First', parameters: { type: 'object', properties: { a: { type: 'string' } } } } }
    const beta = { type: 'function', function: { name: 'beta', description: 'Second', parameters: { type: 'object', properties: { b: { type: 'number' } } } } }
    const payload = (tools: unknown[]) => toNativeOllamaChat(encode({
      model: 'phoenix-local', messages: [{ role: 'user', content: 'hola' }], tools,
    }), model).payload
    expect(payload([beta, alpha]).tools).toEqual([alpha, beta])
    expect(payload([alpha, beta]).tools).toEqual(payload([beta, alpha]).tools)
    const duplicate = { ...alpha, function: { ...alpha.function, description: 'Different' } }
    expect(payload([beta, duplicate, alpha]).tools).toEqual([beta, duplicate, alpha])
    const unnamed = { type: 'function', function: { name: '', parameters: { type: 'object' } } }
    expect(payload([beta, unnamed, alpha]).tools).toEqual([beta, unnamed, alpha])
  })

  it('honors native off, enabled, model-defined levels and Ollama default', () => {
    if (qwen?.backend !== 'ollama') throw Error('Missing Ollama test model')
    const request = encode({ model: 'phoenix-local', messages: [{ role: 'user', content: 'hola' }] })
    const high = toNativeOllamaChat(request, qwen, false, 'high')
    expect(high.payload.think).toBe('high')
    expect((high.payload.options as { num_ctx: number }).num_ctx).toBeLessThanOrEqual(qwen.contextWindow)
    expect((high.payload.options as { num_ctx: number }).num_ctx).toBeGreaterThanOrEqual(4096)
    expect(toNativeOllamaChat(request, qwen, false, true).payload.think).toBe(true)
    expect(toNativeOllamaChat(request, qwen, false, false).payload.think).toBe(false)
    expect(toNativeOllamaChat(request, qwen, false, null).payload).not.toHaveProperty('think')
  })

  it('honors explicit native thinking per request without changing the configured default', () => {
    if (qwen?.backend !== 'ollama') throw Error('Missing Ollama test model')
    const messages = [{ role: 'user', content: 'Return exactly 417.' }]
    for (const stream of [true, false]) {
      const request = (think: unknown) => encode({ messages, stream, think })
      expect(toNativeOllamaChat(request(true), qwen, false, false).payload.think).toBe(true)
      expect(toNativeOllamaChat(request(false), qwen, false, true).payload.think).toBe(false)
      expect(toNativeOllamaChat(request('high'), qwen, false, false).payload.think).toBe('high')
      expect(toNativeOllamaChat(request(null), qwen, false, true).payload).not.toHaveProperty('think')
      expect(toNativeOllamaChat(request(undefined), qwen, false, true).payload.think).toBe(true)
      expect(() => toNativeOllamaChat(request(42), qwen)).toThrow(/razonamiento/)
      expect(() => toNativeOllamaChat(request(' '), qwen)).toThrow(/razonamiento/)
    }
  })

  it('maps the generic Phoenix model to the installed tag while preserving tool calls and streaming', () => {
    const tools = [{ type: 'function', function: { name: 'sumar', parameters: { type: 'object' } } }]
    const request = encode({
      model: 'phoenix-local', stream: true, max_tokens: 900,
      reasoning_effort: 'high',
      tools, messages: [{ role: 'user', content: 'Suma 17 y 25.' }],
    })
    const result = decode(rewriteOllamaOpenAiBody('/chat/completions', request, qwen))
    expect(result).toMatchObject({
      model: 'qwen3.5:2b-q4_K_M',
      stream: true,
      max_tokens: 768,
      reasoning_effort: 'none',
      tools,
    })
  })

  it('does not forward a competing max_completion_tokens cap to Ollama', () => {
    const result = decode(rewriteOllamaOpenAiBody('/chat/completions', encode({
      model: 'phoenix-local',
      messages: [{ role: 'user', content: 'hola' }],
      max_completion_tokens: 1,
      max_tokens: 256,
      stream: true,
    }), qwen))
    expect(result.max_tokens).toBe(256)
    expect(result).not.toHaveProperty('max_completion_tokens')
    expect(result.reasoning_effort).toBe('none')
  })

  it('maps an OpenAI-only max_completion_tokens setting into the Ollama field', () => {
    const result = decode(rewriteOllamaOpenAiBody('/chat/completions', encode({
      model: 'phoenix-local', messages: [], max_completion_tokens: 96,
    }), qwen))
    expect(result.max_tokens).toBe(96)
    expect(result).not.toHaveProperty('max_completion_tokens')
  })

  it('respects a stricter client limit rather than expanding short responses', () => {
    const response = decode(rewriteOllamaOpenAiBody('/chat/completions', encode({
      model: 'placeholder', max_tokens: 80, messages: [],
    }), qwen))
    expect(response['max_tokens']).toBe(80)
  })

  it('disables thinking for Ollama Responses requests', () => {
    const response = decode(rewriteOllamaOpenAiBody('/responses', encode({
      model: 'placeholder', input: 'Hola', max_output_tokens: 512,
    }), qwen))
    expect(response).toMatchObject({
      model: 'qwen3.5:2b-q4_K_M',
      think: false,
      max_output_tokens: 512,
      reasoning: { effort: 'none' },
    })
  })

  it('does not rewrite native llama-server or unrelated requests', () => {
    const raw = encode({ model: 'native-model', messages: [] })
    expect(rewriteOllamaOpenAiBody('/chat/completions', raw, native)).toBe(raw)
    expect(rewriteOllamaOpenAiBody('/models', raw, qwen)).toBe(raw)
  })

  it('fails loudly before sending an oversized prompt to Ollama instead of silently clipping it', () => {
    if (qwen?.backend !== 'ollama') throw Error('Missing local Ollama model')
    const small = { ...qwen, contextWindow: 4_096, maxTokens: 512 }
    const payload = encode({
      model: 'phoenix-local', max_tokens: 512,
      messages: [{ role: 'user', content: 'This is long. '.repeat(8_000) }],
    })
    expect(() => toNativeOllamaChat(payload, small, false, false)).toThrow(/tokens/)
  })
})

it('calibrates native admission per exact tag using only real numeric usage', () => {
  const tag = 'calibration-test:latest'
  expect(estimateNativePromptTokens(tag, 3500)).toBe(1000)
  observeNativePromptTokens(tag, 3500, 2100)
  expect(estimateNativePromptTokens(tag, 3500)).toBeGreaterThanOrEqual(2300)
  expect(estimateNativePromptTokens('other:latest', 3500)).toBe(1000)
  observeNativePromptTokens(tag, 10, 1)
  expect(estimateNativePromptTokens(tag, 3500)).toBeGreaterThanOrEqual(2300)
})

describe('native Ollama structured output', () => {
  it('preserves explicit JSON constraints without changing normal text requests', () => {
    if (qwen?.backend !== 'ollama') throw Error('Missing Ollama test model')
    const model = { ...qwen, contextWindow: 32768, maxTokens: 2048 }
    const messages = [{ role: 'user', content: 'Return JSON' }]
    const request = (response_format?: unknown) => encode({ messages, response_format })
    expect(toNativeOllamaChat(request(), model, true).payload).not.toHaveProperty('format')
    expect(toNativeOllamaChat(request({ type: 'text' }), model, true).allowContinuation).toBe(true)
    const json = toNativeOllamaChat(request({ type: 'json_object' }), model, true)
    expect(json.payload.format).toBe('json')
    expect(json.allowContinuation).toBe(false)
    const schema = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] }
    const constrained = toNativeOllamaChat(request({ type: 'json_schema', json_schema: { name: 'answer', schema } }), model, true)
    expect(constrained.payload.format).toEqual(schema)
    expect(constrained.allowContinuation).toBe(false)
    expect(constrained.promptChars).toBeGreaterThan(json.promptChars)
  })
  it('rejects malformed, oversized, or competing format constraints instead of silently ignoring them', () => {
    if (qwen?.backend !== 'ollama') throw Error('Missing Ollama test model')
    const model = { ...qwen, contextWindow: 32768, maxTokens: 2048, capabilities: ['completion'] }
    const messages = [{ role: 'user', content: 'Return JSON' }]
    for (const response_format of [null, { type: 'unknown' }, { type: 'json_schema' },
      { type: 'json_schema', json_schema: { schema: {} } },
      { type: 'json_schema', json_schema: { schema: { description: 'x'.repeat(33_000) } } }]) {
      expect(() => toNativeOllamaChat(encode({ messages, response_format }), model)).toThrow(/Formato/)
    }
    const tools = [{ type: 'function', function: { name: 'example', parameters: { type: 'object', properties: {} } } }]
    expect(() => toNativeOllamaChat(encode({ messages, tools, response_format: { type: 'json_object' } }), model)).toThrow()
    expect(toNativeOllamaChat(encode({ messages, tools, tool_choice: 'none', response_format: { type: 'json_object' } }), model).payload.format).toBe('json')
  })
})

describe('native Ollama vision bridge', () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR3sAAAAASUVORK5CYII='
  const image = (url: string) => ({ type: 'image_url', image_url: { url } })
  it('preserves verified local images and text without charging base64 as text tokens', () => {
    if (qwen?.backend !== 'ollama') throw Error('Missing Ollama test model')
    const model = { ...qwen, capabilities: ['completion', 'vision'], contextWindow: 32768, maxTokens: 1024 }
    const payload = encode({ messages: [{ role: 'user', content: [
      { type: 'text', text: 'Describe' }, image('data:image/png;base64,' + png),
    ] }] })
    const result = toNativeOllamaChat(payload, model, true)
    expect(result.payload.messages).toEqual([{ role: 'user', content: 'Describe', images: [png] }])
    expect(result.promptChars).toBe(0)
    expect(result.allowContinuation).toBe(false)
    expect((result.payload.options as { num_ctx: number }).num_ctx).toBeGreaterThanOrEqual(8192)
    expect(() => toNativeOllamaChat(payload, { ...model, contextWindow: 4096 })).toThrow(/tokens/)
    expect(() => toNativeOllamaChat(payload, { ...model, capabilities: ['completion'] })).toThrow(/visual/)
  })
  it('rejects URLs, malformed image data, and excessive image counts before forwarding', () => {
    if (qwen?.backend !== 'ollama') throw Error('Missing Ollama test model')
    const model = { ...qwen, capabilities: ['completion', 'vision'], contextWindow: 65536, maxTokens: 1024 }
    for (const url of ['https://example.com/image.png', 'file:///secret.png', 'data:image/png;base64,AAAA',
      'data:image/jpeg;base64,' + png]) {
      expect(() => toNativeOllamaChat(encode({ messages: [{ role: 'user', content: [image(url)] }] }), model)).toThrow()
    }
    const content = Array.from({ length: 5 }, () => image('data:image/png;base64,' + png))
    expect(() => toNativeOllamaChat(encode({ messages: [{ role: 'user', content }] }), model)).toThrow()
  })
})
