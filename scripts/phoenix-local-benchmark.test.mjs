import test from 'node:test'
import assert from 'node:assert/strict'
import {benchmarkLocal, localEndpoint, profileLocalCapabilities} from './phoenix-local-benchmark.mjs'

function jsonResponse(data, {status = 200, headers = {}} = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {'content-type': 'application/json', ...headers},
  })
}

function streamResponse({text = 'Blue sky', tokens = 10, promptTokens = 25, decodeTokensPerSecond, headers = {}, done = true, finishReason} = {}) {
  const encoder = new TextEncoder()
  const body = encoder.encode([
    ': keepalive\r\n\r\n',
    'data: {"choices":[{"delta":{"role":"assistant","content":""}}]}\r\n\r\n',
    `data: {"choices":[{"delta":{"content":${JSON.stringify(text)}}}]}\r\n\r\n`,
    `data: {"choices":[],"usage":{"completion_tokens":${tokens},"prompt_tokens":${promptTokens}}${decodeTokensPerSecond === undefined ? '' : `,"timings":{"predicted_per_second":${decodeTokensPerSecond}}`}}\r\n\r\n`,
    ...(finishReason === undefined ? [] : [`data: {"choices":[{"finish_reason":${JSON.stringify(finishReason)}}]}\r\n\r\n`]),
    ...(done ? ['data: [DONE]\r\n\r\n'] : []),
  ].join(''))
  const splitA = Math.min(19, body.byteLength)
  const splitB = Math.min(103, body.byteLength)
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(body.slice(0, splitA))
      controller.enqueue(body.slice(splitA, splitB))
      controller.enqueue(body.slice(splitB))
      controller.close()
    },
  }), {headers: {'content-type': 'text/event-stream', ...headers}})
}

test('only literal loopback /v1 endpoints accepted', () => {
  assert.equal(localEndpoint('http://127.0.0.1:8080/v1/'), 'http://127.0.0.1:8080/v1')
  for (const input of ['https://example.com/v1', 'http://localhost:8080/v1', 'http://127.0.0.1:8080/api', 'http://user@127.0.0.1/v1']) {
    assert.throws(() => localEndpoint(input))
  }
})

test('repeated short and long SSE chats measure TTFT and optional backend decode metrics', async () => {
  const calls = []
  const result = await benchmarkLocal({
    baseURL: 'http://127.0.0.1:8080/v1',
    model: 'test-model',
    apiKey: 'local-test-key',
    fetcher: async (url, options) => {
      calls.push({url, options})
      if (options.method === 'GET') {
        assert.equal(url, 'http://127.0.0.1:8080/v1/phoenix-local/metadata')
        assert.equal(options.headers.authorization, 'Bearer phoenix-local')
        return jsonResponse({lastNativePass: {decodeTokensPerSecond: 42.5, observedAtMs: Date.now() + 1000}})
      }
      const request = JSON.parse(options.body)
      assert.equal(options.redirect, 'error')
      assert.equal(options.headers.authorization, 'Bearer local-test-key')
      if (request.stream === true) {
        const isFirstStream = calls.filter(call => call.options.method === 'POST' && call.options.body
          && JSON.parse(call.options.body).stream === true).length === 1
        const isSecondStream = calls.filter(call => call.options.method === 'POST' && call.options.body
          && JSON.parse(call.options.body).stream === true).length === 2
        const long = request.messages[0].content.length > 1000
        const missedMiddle = long && calls.filter(call => call.options.method === 'POST'
          && JSON.parse(call.options.body).messages[0]?.content.length > 1000).length === 3
        return streamResponse({
          text: long ? (missedMiddle ? 'PL-817 | FN-593' : 'PL-817 | MD-264 | FN-593') : 'Blue sky',
          promptTokens: long ? 2342 : 25,
          decodeTokensPerSecond: isSecondStream ? 55.5 : undefined,
          headers: isFirstStream ? {'x-phoenix-local-backend': 'ollama-native'} : {},
        })
      }
      if (request.tools) {
        if (request.messages.at(-1)?.role === 'tool') {
          assert.equal(request.messages.at(-1).tool_call_id, 'probe')
          return jsonResponse({choices: [{message: {content: 'PHOENIX_PROBE_731'}}]})
        }
        return jsonResponse({choices: [{message: {
          content: null,
          tool_calls: [{id: 'probe', type: 'function', function: {name: 'phoenix_probe', arguments: '{"value":7}'}}],
        }}]})
      }
      throw new Error('Unexpected benchmark request')
    },
  })

  assert.equal(result.synthetic, true)
  assert.equal(result.samples.length, 3)
  assert.deepEqual(Object.keys(result.samples[0]).sort(), ['elapsedMs', 'endToEndTokensPerSecond', 'outputTokens', 'visibleText'])
  assert.equal(result.shortChat.samples.length, 3)
  assert.equal(result.longChat.samples.length, 3)
  assert.deepEqual(result.longChat.summary.promptTokens, {p50: 2342, p95: 2342})
  assert.deepEqual(result.longChat.summary.contextEvidence, {passed: 2, attempted: 3})
  assert.deepEqual(result.longChat.samples.map(sample => sample.contextEvidence), [true, true, false])
  assert.equal(result.shortChat.summary.contextEvidence, null)
  assert.ok(!JSON.stringify(result).includes('PL-817'))
  assert.ok(result.longChat.samples.every(sample => sample.visibleText))
  assert.ok(Number.isFinite(result.shortChat.samples[0].ttftMs))
  assert.equal(result.shortChat.samples[0].lastNativePassDecodeTokensPerSecond, 42.5)
  assert.equal(result.shortChat.samples[1].decodeMetricSource, 'response-timings')
  assert.deepEqual(result.shortChat.summary.backendDecodeTokensPerSecond, {p50: 55.5, p95: 55.5})
  assert.deepEqual(result.shortChat.summary.lastNativePassDecodeTokensPerSecond, {p50: 42.5, p95: 42.5})
  assert.ok(result.shortChat.summary.elapsedMs.p50 <= result.shortChat.summary.elapsedMs.p95)
  assert.ok(result.longChat.summary.ttftMs.p50 <= result.longChat.summary.ttftMs.p95)
  assert.equal(result.toolRoundTrip, true)
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 8)
  assert.equal(calls.filter(call => call.options.method === 'GET').length, 1)
  const streamed = calls.filter(call => call.options.method === 'POST' && JSON.parse(call.options.body).stream === true)
  assert.equal(streamed.length, 6)
  const longText = JSON.parse(streamed[3].options.body).messages[0].content
  assert.ok(longText.length > 1000)
  assert.ok(longText.indexOf('PL-817') < longText.indexOf('MD-264'))
  assert.ok(longText.indexOf('MD-264') < longText.indexOf('FN-593'))
  assert.equal(longText.match(/PL-817/g).length, 1)
  assert.equal(longText.match(/MD-264/g).length, 1)
  assert.equal(longText.match(/FN-593/g).length, 1)
})

test('context evidence requires a completed stream, not just the three codes', async () => {
  const endings = [{done: false}, {finishReason: 'length'}, {done: false, finishReason: 'stop'}]
  const result = await benchmarkLocal({
    baseURL: 'http://127.0.0.1:8080/v1', model: 'test-model', repeats: 3,
    fetcher: async (_url, options) => {
      const body = JSON.parse(options.body)
      if (!body.stream) return jsonResponse({choices: []})
      if (body.messages[0].content.length < 1000) return streamResponse()
      return streamResponse({text: 'PL-817 | MD-264 | FN-593', ...endings.shift()})
    },
  })
  assert.deepEqual(result.longChat.samples.map(sample => sample.contextEvidence), [false, false, true])
  assert.deepEqual(result.longChat.summary.contextEvidence, {passed: 1, attempted: 3})
})

test('tool probe remains synthetic and does not execute the named tool', async () => {
  const bodies = []
  const responses = [
    {choices: [{message: {tool_calls: [{id: 'probe', type: 'function', function: {name: 'phoenix_probe', arguments: '{"value":7}'}}]}}]},
    {choices: [{message: {content: 'PHOENIX_PROBE_731'}}]},
  ]
  let streamed = 0
  const result = await benchmarkLocal({
    baseURL: 'http://127.0.0.1:8080/v1',
    model: 'test-model',
    repeats: 2,
    fetcher: async (_url, options) => {
      const body = JSON.parse(options.body)
      bodies.push(body)
      if (body.stream === true) {
        streamed++
        return streamResponse()
      }
      return jsonResponse(responses.shift())
    },
  })
  assert.equal(result.toolRoundTrip, true)
  assert.equal(streamed, 4)
  const toolCalls = bodies.filter(body => body.tools)
  assert.equal(toolCalls.length, 2)
  assert.equal(toolCalls[1].messages[2].tool_call_id, 'probe')
})

test('bad repeat counts and failed local inference are rejected', async () => {
  await assert.rejects(() => benchmarkLocal({baseURL: 'http://127.0.0.1:8080/v1', model: 'test', repeats: 1}), /Repeats/)
  await assert.rejects(() => benchmarkLocal({
    baseURL: 'http://127.0.0.1:8080/v1',
    model: 'test',
    repeats: 2,
    fetcher: async () => new Response('unavailable', {status: 503}),
  }), /HTTP 503/)
})

test('profile mode retains its quick non-streaming output contract', async () => {
  const calls = []
  const result = await benchmarkLocal({
    baseURL: 'http://127.0.0.1:8080/v1',
    model: 'test-model',
    profile: true,
    fetcher: async (_url, options) => {
      const request = JSON.parse(options.body)
      calls.push(request)
      assert.equal(request.stream, undefined)
      if (request.tools && request.messages.at(-1)?.role === 'tool') {
        return jsonResponse({choices: [{message: {content: 'PHOENIX_PROBE_731'}}]})
      }
      if (request.tools) {
        return jsonResponse({choices: [{message: {
          content: null,
          tool_calls: [{id: 'probe', type: 'function', function: {name: 'phoenix_probe', arguments: '{"value":7}'}}],
        }}]})
      }
      return jsonResponse({choices: [{message: {content: 'Blue sky'}}], usage: {completion_tokens: 10}})
    },
  })
  assert.deepEqual(Object.keys(result).sort(), ['endpoint', 'metricNote', 'model', 'samples', 'synthetic', 'toolRoundTrip'])
  assert.equal(calls.length, 4)
  assert.equal(result.samples.length, 2)
  assert.equal(result.toolRoundTrip, true)
})

test('cancels an SSE response when event parsing fails', async () => {
  let cancelled = false
  const badStream = () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('data: not-json\n\n')) },
    cancel() { cancelled = true },
  }), {headers: {'content-type': 'text/event-stream'}})
  await assert.rejects(() => benchmarkLocal({
    baseURL: 'http://127.0.0.1:8080/v1',
    model: 'test-model',
    repeats: 2,
    fetcher: async () => badStream(),
  }), /Invalid local SSE event/)
  assert.equal(cancelled, true)
})


test('capability probes classify synthetic quality and transport separately', async () => {
  const responses = ['316', '{"count":"3","ready":true}', null, '3', 'UNKNOWN']
  const calls = []
  const report = await profileLocalCapabilities({
    baseURL: 'http://127.0.0.1:8080/v1', model: 'test', apiKey: 'test-secret',
    fetcher: async (url, options) => {
      calls.push(url)
      assert.equal(options.redirect, 'error')
      assert.equal(JSON.parse(options.body).model, 'test')
      assert.equal(options.headers.authorization, 'Bearer test-secret')
      const answer = responses.shift()
      if (answer === null) throw new Error('unavailable')
      return jsonResponse({choices:[{message:{content:answer}}]})
    },
  })
  assert.equal(report.passed, 2)
  assert.equal(report.failed, 2)
  assert.equal(report.unavailable, 1)
  assert.deepEqual(report.suggestedAssistance, ['deterministic-calculation', 'schema-validation'])
  assert.equal(calls.length, 5)
  assert.ok(calls.every(url => url === 'http://127.0.0.1:8080/v1/chat/completions'))
  assert.ok(!JSON.stringify(report).includes('test-secret'))
})

test('capability probes accept correct answers and reject cloud endpoints', async () => {
  const answers = ['315', '{"ready":true,"count":3}', '73', '3', 'UNKNOWN']
  const report = await profileLocalCapabilities({
    baseURL: 'http://127.0.0.1:8080/v1', model: 'test',
    fetcher: async () => jsonResponse({choices:[{message:{content:answers.shift()}}]}),
  })
  assert.equal(report.passed, 5)
  assert.deepEqual(report.suggestedAssistance, [])
  await assert.rejects(profileLocalCapabilities({baseURL:'https://example.com/v1', model:'test'}), /loopback/)
})

test('reads and pins the Phoenix model and reports native, operating and resident context separately', async () => {
  const snapshot = {selectedModelId: 'ollama:test:latest', contextWindow: 8192,
    nativeContextWindow: 262144, residentContextWindow: 4096, maxTokens: 512, responseContent: 'private'}
  let metadataReads = 0
  let inferenceCalls = 0
  const result = await benchmarkLocal({
    baseURL: 'http://127.0.0.1:17842/v1', model: 'phoenix-local', verifyPhoenixContext: true, repeats: 2,
    fetcher: async (url, options) => {
      assert.equal(options.redirect, 'error')
      assert.equal(options.headers.authorization, 'Bearer phoenix-local')
      if (options.method === 'GET') {
        assert.equal(url, 'http://127.0.0.1:17842/v1/phoenix-local/metadata')
        metadataReads++
        return jsonResponse(snapshot)
      }
      inferenceCalls++
      assert.equal(options.headers['x-phoenix-local-model-id'], snapshot.selectedModelId)
      assert.equal(options.headers['x-phoenix-local-context-window'], '8192')
      const request = JSON.parse(options.body)
      if (request.stream) return streamResponse()
      return jsonResponse({choices: [{message: {content: 'No tool call'}}]})
    },
  })
  assert.equal(metadataReads, 2)
  assert.equal(inferenceCalls, 5)
  assert.deepEqual(result.phoenixContext.before, {
    selectedModelId: 'ollama:test:latest', contextWindow: 8192,
    nativeContextWindow: 262144, residentContextWindow: 4096, maxTokens: 512,
  })
  assert.deepEqual(result.phoenixContext.before, result.phoenixContext.after)
  assert.equal(result.phoenixContext.sameOperatingWindow, true)
  assert.ok(!JSON.stringify(result).includes('private'))
})

test('does not make an inference call if Phoenix context metadata is unavailable or invalid', async () => {
  let requests = 0
  await assert.rejects(() => benchmarkLocal({
    baseURL: 'http://127.0.0.1:17842/v1', model: 'phoenix-local', verifyPhoenixContext: true,
    fetcher: async (_url, options) => {
      requests++
      assert.equal(options.method, 'GET')
      return jsonResponse({selectedModelId: 'wrong model ID', contextWindow: 8192, maxTokens: 512})
    },
  }), /Invalid Phoenix context metadata/)
  assert.equal(requests, 1)
})

test('discards a Phoenix benchmark if the selected model changed', async () => {
  let reads = 0
  await assert.rejects(() => benchmarkLocal({
    baseURL: 'http://127.0.0.1:17842/v1', model: 'phoenix-local', verifyPhoenixContext: true, repeats: 2,
    fetcher: async (_url, options) => {
      if (options.method === 'GET') return jsonResponse({
        selectedModelId: ++reads === 1 ? 'ollama:test:latest' : 'ollama:changed:latest',
        contextWindow: 8192, maxTokens: 512,
      })
      assert.equal(options.headers['x-phoenix-local-model-id'], 'ollama:test:latest')
      return JSON.parse(options.body).stream ? streamResponse() : jsonResponse({choices: []})
    },
  }), /changed the selected model/)
  assert.equal(reads, 2)
})

test('the opt-in 280 record workload checks evidence across the pinned local window', async () => {
  const selectedModelId = 'ollama:qwen-9b:latest'
  const longInputs = []
  const result = await benchmarkLocal({
    baseURL: 'http://127.0.0.1:17842/v1', model: 'phoenix-local', verifyPhoenixContext: true,
    extendedContext: true, repeats: 2,
    fetcher: async (_url, options) => {
      if (options.method === 'GET') return jsonResponse({selectedModelId, contextWindow: 8192, maxTokens: 512})
      const {messages, stream} = JSON.parse(options.body)
      assert.equal(options.headers['x-phoenix-local-model-id'], selectedModelId)
      assert.equal(options.headers['x-phoenix-local-context-window'], '8192')
      if (!stream) return jsonResponse({choices: []})
      const input = messages.at(-1).content
      if (!input.includes('Record 001:')) return streamResponse()
      longInputs.push(input)
      return streamResponse({text: 'PL-817 | MD-264 | FN-593', promptTokens: 6176})
    },
  })
  assert.equal(result.longChat.recordCount, 280)
  assert.equal(longInputs.length, 2)
  for (const input of longInputs) {
    assert.equal(input.match(/^Record \d+:/gmu)?.length, 280)
    assert.match(input, /^Record 001:.*PL-817/mu)
    assert.match(input, /^Record 140:.*MD-264/mu)
    assert.match(input, /^Record 280:.*FN-593/mu)
  }
  assert.deepEqual(result.longChat.summary.contextEvidence, {passed: 2, attempted: 2})
  assert.deepEqual(result.longChat.summary.promptTokens, {p50: 6176, p95: 6176})
})

test('the extended workload refuses to send inference below the verified operating window', async () => {
  for (const verifyPhoenixContext of [true, false]) {
    let posts = 0
    await assert.rejects(benchmarkLocal({
      baseURL: 'http://127.0.0.1:17842/v1', model: 'phoenix-local', verifyPhoenixContext, extendedContext: true,
      fetcher: async (_url, options) => {
        if (options.method === 'POST') posts++
        return jsonResponse({selectedModelId:'ollama:qwen-9b:latest', contextWindow:4096, nativeContextWindow:262144, maxTokens:512})
      },
    }), /verified operating window|verify-phoenix-context/u)
    assert.equal(posts, 0)
  }
})

test('requires measured long-input coverage and normally completed answers for the opt-in 64K window test', async () => {
  const longInputs = []
  const counts = [52_001, 8_192, 52_001]
  const result = await benchmarkLocal({
    baseURL: 'http://127.0.0.1:17842/v1', model: 'phoenix-local',
    verifyPhoenixContext: true, context64k: true, repeats: 3,
    fetcher: async (_url, options) => {
      if (options.method === 'GET') return jsonResponse({selectedModelId: 'ollama:qwen-test:latest', contextWindow: 65_536, maxTokens: 512})
      const {messages, stream} = JSON.parse(options.body)
      assert.equal(options.headers['x-phoenix-local-context-window'], '65536')
      if (!stream) return jsonResponse({choices: []})
      const input = messages.at(-1).content
      if (!input.includes('Record 0001:')) return streamResponse()
      longInputs.push(input)
      const markers = [...input.matchAll(/ Code: ([A-Z]{2}-[0-9]{3})\./gu)].map(match => match[1])
      return streamResponse({text: markers.slice(0, longInputs.length < 3 ? 3 : 2).join(' | '),
        promptTokens: counts[longInputs.length - 1]})
    },
  })
  assert.equal(result.longChat.recordCount, 3600)
  assert.equal(longInputs.length, 3)
  for (const input of longInputs) {
    for (const ordinal of ['0001', '1800', '3600']) {
      assert.match(input, new RegExp('^Record ' + ordinal + ':.* Code: [A-Z]{2}-[0-9]{3}\\.$', 'mu'))
    }
  }
  assert.deepEqual(result.longChat.measuredCoverage, {minimumPromptTokens: 49_152, passed: 1, attempted: 3})
})

test('refuses the 64K window test when only the advertised ceiling reaches it', async () => {
  let posts = 0
  await assert.rejects(benchmarkLocal({
    baseURL: 'http://127.0.0.1:17842/v1', model: 'phoenix-local', verifyPhoenixContext: true, context64k: true,
    fetcher: async (_url, options) => {
      if (options.method === 'POST') posts++
      return jsonResponse({selectedModelId: 'ollama:qwen-test:latest', contextWindow: 32_768, nativeContextWindow: 262_144, maxTokens: 512})
    },
  }), /verified operating window of at least 65536/u)
  assert.equal(posts, 0)
})


test('the 64K evidence test rejects a cached answer to an earlier sample', async () => {
  let previousAnswer
  const seenMarkers = new Set()
  const result = await benchmarkLocal({
    baseURL: 'http://127.0.0.1:17842/v1', model: 'phoenix-local',
    verifyPhoenixContext: true, context64k: true, repeats: 2,
    fetcher: async (_url, options) => {
      if (options.method === 'GET') return jsonResponse({selectedModelId: 'ollama:qwen-test:latest', contextWindow: 65_536, maxTokens: 512})
      const {messages, stream} = JSON.parse(options.body)
      if (!stream) return jsonResponse({choices: []})
      const input = messages.at(-1).content
      if (!input.includes('Record 0001:')) return streamResponse()
      const markers = [...input.matchAll(/ Code: ([A-Z]{2}-[0-9]{3})\./gu)].map(match => match[1])
      assert.equal(markers.length, 3)
      for (const marker of markers) seenMarkers.add(marker)
      previousAnswer ??= markers.join(' | ')
      return streamResponse({text: previousAnswer, promptTokens: 52_000})
    },
  })
  assert.deepEqual(result.longChat.measuredCoverage, {minimumPromptTokens: 49_152, passed: 1, attempted: 2})
  assert.equal(seenMarkers.size, 6)
})
