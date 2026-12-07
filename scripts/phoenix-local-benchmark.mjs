#!/usr/bin/env node
import { randomInt } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'

const DEFAULT_REPEATS = 3
const MAX_REPEATS = 10
const MAX_STREAM_BYTES = 4_000_000
const REQUEST_TIMEOUT_MS = 180_000

/** Only literal loopback addresses are accepted; redirects are forbidden. */
export function localEndpoint(input) {
  const url = new URL(input)
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.search || url.hash) throw new Error('Use a literal loopback HTTP /v1 endpoint')
  if (!/^\/v1\/?$/.test(url.pathname)) throw new Error('Endpoint must end in /v1')
  return url.href.replace(/\/$/, '')
}

function percentile(values, fraction) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (sorted.length === 0) return null
  const position = (sorted.length - 1) * fraction
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  return Math.round((sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower)) * 10) / 10
}

function responseHeader(response, name) {
  return typeof response.headers?.get === 'function' ? response.headers.get(name) : null
}

function finiteMetric(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function decodeMetricFrom(value) {
  const timings = value?.timings ?? value?.metrics?.timings
  for (const candidate of [timings?.predicted_per_second, timings?.decode_tokens_per_second, timings?.decodeTokensPerSecond]) {
    const metric = finiteMetric(candidate)
    if (metric !== null) return metric
  }
  return null
}

function visibleDelta(event) {
  if (!Array.isArray(event?.choices)) return ''
  return event.choices.map(choice => choice?.delta?.content)
    .filter(value => typeof value === 'string')
    .join('')
}

/** Read OpenAI-compatible SSE events and measure the first visible text delta. */
async function readCompletionStream(response, started) {
  if (response.body === null || response.body === undefined) throw new Error('Local SSE response has no body')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let bytes = 0
  let pendingData = []
  let ttftMs = null
  let outputTokens = null
  let promptTokens = null
  let visibleText = ''
  let decodeTokensPerSecond = null
  let reportedDone = false
  let reportedStop = false
  let reportedFailure = false

  const dispatch = () => {
    if (pendingData.length === 0) return
    const data = pendingData.join('\n')
    pendingData = []
    if (data.length === 0) return
    if (data === '[DONE]') { reportedDone = true; return }
    let event
    try { event = JSON.parse(data) } catch { throw new Error('Invalid local SSE event') }
    if (event?.error != null) reportedFailure = true
    if (Array.isArray(event?.choices)) {
      for (const choice of event.choices) {
        if (choice?.finish_reason === 'stop') reportedStop = true
        else if (choice?.finish_reason != null) reportedFailure = true
      }
    }
    const delta = visibleDelta(event)
    if (delta.length > 0) {
      ttftMs ??= performance.now() - started
      visibleText += delta
    }
    outputTokens = finiteMetric(event?.usage?.completion_tokens) ?? outputTokens
    promptTokens = finiteMetric(event?.usage?.prompt_tokens) ?? promptTokens
    decodeTokensPerSecond = decodeMetricFrom(event) ?? decodeTokensPerSecond
  }

  const line = value => {
    const current = value.endsWith('\r') ? value.slice(0, -1) : value
    if (current === '') { dispatch(); return }
    if (current.startsWith(':')) return
    if (current.startsWith('data:')) {
      const data = current.slice(5)
      pendingData.push(data.startsWith(' ') ? data.slice(1) : data)
    }
  }

  let completed = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) { completed = true; break }
      bytes += value.byteLength
      if (bytes > MAX_STREAM_BYTES) throw new Error('Local SSE response exceeded 4 MiB')
      buffer += decoder.decode(value, { stream: true })
      for (;;) {
        const newline = buffer.indexOf('\n')
        if (newline < 0) break
        line(buffer.slice(0, newline))
        buffer = buffer.slice(newline + 1)
      }
    }
    buffer += decoder.decode()
    if (buffer.length > 0) line(buffer)
    dispatch()
  } finally {
    if (!completed) {
      try { await reader.cancel() } catch { /* The stream source may already be errored. */ }
    }
    reader.releaseLock()
  }

  return {ttftMs, outputTokens, promptTokens, visibleText, decodeTokensPerSecond,
    completedNormally: (reportedDone || reportedStop) && !reportedFailure}
}

async function backendDecodeMetric({base, response, fetcher, requestStartedAtMs}) {
  const rawHeaderMetric = responseHeader(response, 'x-phoenix-local-decode-tokens-per-second')
  const headerMetric = rawHeaderMetric === null || rawHeaderMetric.trim() === ''
    ? null : finiteMetric(Number(rawHeaderMetric))
  if (headerMetric !== null) return {value: headerMetric, source: 'response-header'}
  if (responseHeader(response, 'x-phoenix-local-backend') !== 'ollama-native') return null

  try {
    const metadata = await fetcher(base + '/phoenix-local/metadata', {
      method: 'GET',
      headers: {authorization: 'Bearer phoenix-local'},
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    })
    if (!metadata.ok) return null
    const body = await metadata.json()
    const pass = body?.lastNativePass
    const value = finiteMetric(pass?.decodeTokensPerSecond)
    const observedAtMs = finiteMetric(pass?.observedAtMs)
    if (value === null || observedAtMs === null || observedAtMs < requestStartedAtMs) return null
    return {lastNativePassValue: value, lastNativePassObservedAtMs: observedAtMs}
  } catch {
    // Direct backends and older Phoenix Hosts do not expose native pass metrics.
    return null
  }
}

function summarize(samples) {
  const measure = key => {
    const values = samples.map(sample => sample[key]).filter(Number.isFinite)
    return values.length === 0 ? null : {p50: percentile(values, 0.5), p95: percentile(values, 0.95)}
  }
  const evidence = samples.filter(sample => typeof sample.contextEvidence === 'boolean')
  return {
    sampleCount: samples.length,
    promptTokens: measure('promptTokens'),
    contextEvidence: evidence.length === 0 ? null : {
      passed: evidence.filter(sample => sample.contextEvidence).length, attempted: evidence.length,
    },
    elapsedMs: measure('elapsedMs'),
    ttftMs: measure('ttftMs'),
    outputTokens: measure('outputTokens'),
    endToEndTokensPerSecond: measure('endToEndTokensPerSecond'),
    backendDecodeTokensPerSecond: measure('decodeTokensPerSecond'),
    lastNativePassDecodeTokensPerSecond: measure('lastNativePassDecodeTokensPerSecond'),
  }
}

const LONG_CONTEXT_MARKERS = ['PL-817', 'MD-264', 'FN-593']

function longPrompt() {
  const observations = Array.from({length: 64}, (_, index) => {
    const number = String(index + 1).padStart(2, '0')
    const marker = index === 0 ? LONG_CONTEXT_MARKERS[0]
      : index === 31 ? LONG_CONTEXT_MARKERS[1] : index === 63 ? LONG_CONTEXT_MARKERS[2] : undefined
    return `Record ${number}: the sensor was stable, the device stayed within its normal range, and no action was required.`
      + (marker === undefined ? '' : ' Reference code: ' + marker + '.')
  })
  return 'Read all observations. Only return the reference codes in records 01, 32, and 64, in that order separated by vertical bars.\n'
    + observations.join('\n')
}

// Keep the 64K evidence independent across samples and runs. A runtime
// replaying an earlier answer should not get credit for reading this input.
function freshLongContextMarkers(used) {
  return Array.from({length: 3}, () => {
    let marker
    do {
      marker = String.fromCharCode(65 + randomInt(26), 65 + randomInt(26))
        + '-' + String(randomInt(1000)).padStart(3, '0')
    } while (used.has(marker))
    used.add(marker)
    return marker
  })
}

function extendedLongPrompt(count, markers = LONG_CONTEXT_MARKERS) {
  const middle = Math.floor(count / 2)
  const format = index => String(index).padStart(String(count).length, '0')
  const records = Array.from({length: count}, (_, index) => {
    const ordinal = index + 1
    const marker = ordinal === 1 ? markers[0]
      : ordinal === middle ? markers[1] : ordinal === count ? markers[2] : undefined
    return 'Record ' + format(ordinal) + ': value ' + (index * 137 + 731) + ', reference ' + (index * 83 + 419) + '.'
      + (marker === undefined ? '' : ' Code: ' + marker + '.')
  })
  return 'Read all observations. Only return the codes in records '
    + format(1) + ', ' + format(middle) + ', and ' + format(count) + ', separated by vertical bars.\n'
    + records.join('\n')
}

function hasLongContextEvidence(text, markers) {
  const codes = text.match(/\b[A-Z]{2}-[0-9]{3}\b/gu) ?? []
  return codes.length === markers.length && codes.every((code, index) => code === markers[index])
}

async function readPhoenixContext(base, fetcher) {
  const response = await fetcher(base + '/phoenix-local/metadata', {
    method: 'GET',
    headers: {authorization: 'Bearer phoenix-local'},
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Phoenix context metadata HTTP ' + response.status)
  }
  const body = await response.json()
  const positive = value => Number.isSafeInteger(value) && value > 0
  if (typeof body?.selectedModelId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,166}$/u.test(body.selectedModelId)
    || !positive(body.contextWindow) || !positive(body.maxTokens) || body.maxTokens >= body.contextWindow) {
    throw new Error('Invalid Phoenix context metadata')
  }
  return {
    selectedModelId: body.selectedModelId,
    contextWindow: body.contextWindow,
    maxTokens: body.maxTokens,
    nativeContextWindow: positive(body.nativeContextWindow) ? body.nativeContextWindow : null,
    residentContextWindow: positive(body.residentContextWindow) ? body.residentContextWindow : null,
  }
}

export async function benchmarkLocal({baseURL, model, apiKey, fetcher = fetch, repeats = DEFAULT_REPEATS, profile = false, verifyPhoenixContext = false, extendedContext = false, context64k = false}) {
  const base = localEndpoint(baseURL)
  if (typeof model !== 'string' || !model.trim()) throw new Error('An exact installed model ID is required')
  if (!Number.isSafeInteger(repeats) || repeats < 2 || repeats > MAX_REPEATS) {
    throw new Error(`Repeats must be an integer from 2 to ${MAX_REPEATS}`)
  }
  if (verifyPhoenixContext && (model !== 'phoenix-local' || profile)) {
    throw new Error('Phoenix context verification requires the phoenix-local model and a full benchmark')
  }
  if (extendedContext && context64k) throw new Error('Select only one extended context workload')
  if ((extendedContext || context64k) && !verifyPhoenixContext) throw new Error('The extended workload requires --verify-phoenix-context')
  const before = verifyPhoenixContext ? await readPhoenixContext(base, fetcher) : null
  // Workload admission only: the benchmark never changes the operating window.
  const minimumWindow = context64k ? 65_536 : extendedContext ? 8192 : 0
  if ((before?.contextWindow ?? 0) < minimumWindow) {
    throw new Error('The extended workload needs a verified operating window of at least ' + minimumWindow + ' tokens')
  }
  const headers = {'content-type': 'application/json', ...(before === null
    ? (apiKey ? {authorization: 'Bearer ' + apiKey} : {})
    : {
      authorization: 'Bearer phoenix-local',
      'x-phoenix-local-model-id': before.selectedModelId,
      'x-phoenix-local-context-window': String(before.contextWindow),
    })}

  const request = async (messages, stream, extra = {}, includeResponse = false, expectedMarkers = null) => {
    const started = performance.now()
    const requestStartedAtMs = Date.now()
    const response = await fetcher(base + '/chat/completions', {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      body: JSON.stringify({model, temperature: 0, max_tokens: 128, messages, ...extra, ...(stream ? {stream: true} : {})}),
    })
    if (!response.ok) throw new Error('Local inference HTTP ' + response.status)
    if (stream) {
      const completion = await readCompletionStream(response, started)
      const elapsedMs = performance.now() - started
      const backendMetric = await backendDecodeMetric({base, response, fetcher, requestStartedAtMs})
      const count = completion.outputTokens
      return {
        elapsedMs: Math.round(elapsedMs),
        ttftMs: completion.ttftMs === null ? null : Math.round(completion.ttftMs * 10) / 10,
        outputTokens: count,
        promptTokens: completion.promptTokens,
        ...(expectedMarkers === null ? {} : {contextEvidence: completion.completedNormally && hasLongContextEvidence(completion.visibleText, expectedMarkers)}),
        endToEndTokensPerSecond: count !== null && elapsedMs > 0 ? Math.round(count * 10_000 / elapsedMs) / 10 : null,
        decodeTokensPerSecond: completion.decodeTokensPerSecond
          ?? (backendMetric?.source === 'response-header' ? backendMetric.value : null),
        decodeMetricSource: completion.decodeTokensPerSecond !== null ? 'response-timings'
          : backendMetric?.source ?? null,
        lastNativePassDecodeTokensPerSecond: backendMetric?.lastNativePassValue ?? null,
        lastNativePassObservedAtMs: backendMetric?.lastNativePassObservedAtMs ?? null,
        visibleText: completion.visibleText.trim().length > 0,
      }
    }
    const data = await response.json()
    const elapsedMs = performance.now() - started
    const count = finiteMetric(data.usage?.completion_tokens)
    const decodeTokensPerSecond = decodeMetricFrom(data)
    return {
      elapsedMs: Math.round(elapsedMs),
      outputTokens: count,
      endToEndTokensPerSecond: count !== null && elapsedMs > 0 ? Math.round(count * 10_000 / elapsedMs) / 10 : null,
      visibleText: typeof data.choices?.[0]?.message?.content === 'string' && data.choices[0].message.content.trim().length > 0,
      decodeTokensPerSecond,
      decodeMetricSource: decodeTokensPerSecond === null ? null : 'response-timings',
      ...(includeResponse ? {responseData: data} : {}),
    }
  }

  if (profile) {
    const shortMessages = [{role: 'user', content: 'Write a concise paragraph explaining why the sky appears blue.'}]
    const samples = []
    for (let index = 0; index < 2; index++) {
      const {responseData: _responseData, decodeTokensPerSecond: _decode, decodeMetricSource: _source, ...sample} =
        await request(shortMessages, false)
      samples.push(sample)
    }
    const tool = {type: 'function', function: {name: 'phoenix_probe', description: 'Return a synthetic test result', parameters: {type: 'object', properties: {value: {type: 'integer'}}, required: ['value'], additionalProperties: false}}}
    let toolRoundTrip = false
    try {
      const userPrompt = 'Call phoenix_probe with value 7. Do not answer until its result arrives.'
      const first = await request([{role: 'user', content: userPrompt}], false, {tools: [tool]}, true)
      const message = first.responseData?.choices?.[0]?.message
      const call = message?.tool_calls?.[0]
      if (call?.id && call.function?.name === 'phoenix_probe' && JSON.parse(call.function.arguments).value === 7) {
        const follow = await request([
          {role: 'user', content: userPrompt},
          {role: 'assistant', content: message.content ?? null, tool_calls: [call]},
          {role: 'tool', tool_call_id: call.id, content: 'PHOENIX_PROBE_731'},
        ], false, {tools: [tool]}, true)
        toolRoundTrip = String(follow.responseData?.choices?.[0]?.message?.content ?? '').includes('PHOENIX_PROBE_731')
      }
    } catch {
      // Incompatible tool transport is a failed probe.
    }
    return {
      model,
      endpoint: base,
      synthetic: true,
      samples,
      toolRoundTrip,
      metricNote: 'End-to-end tokens/s includes prefill and transport; not a GPU generation-only measurement.',
    }
  }

  const runProfile = async (workload) => {
    const samples = []
    for (let index = 0; index < repeats; index++) {
      const {prompt, markers} = workload()
      samples.push(await request([{role: 'user', content: prompt}], true, {}, false, markers))
    }
    return {samples, summary: summarize(samples)}
  }

  const shortPrompt = 'Write a concise paragraph explaining why the sky appears blue.'
  const shortChat = await runProfile(() => ({prompt: shortPrompt}))
  const recordCount = context64k ? 3600 : extendedContext ? 280 : 64
  const usedMarkers = new Set(LONG_CONTEXT_MARKERS)
  const staticPrompt = context64k ? null : recordCount === 64 ? longPrompt() : extendedLongPrompt(recordCount)
  const longChat = {...await runProfile(() => {
    const markers = context64k ? freshLongContextMarkers(usedMarkers) : LONG_CONTEXT_MARKERS
    return {prompt: staticPrompt ?? extendedLongPrompt(recordCount, markers), markers}
  }), recordCount}

  const tool = {type: 'function', function: {name: 'phoenix_probe', description: 'Return a synthetic test result', parameters: {type: 'object', properties: {value: {type: 'integer'}}, required: ['value'], additionalProperties: false}}}
  let toolRoundTrip = false
  try {
    const userPrompt = 'Call phoenix_probe with value 7. Do not answer until its result arrives.'
    const first = await request([{role: 'user', content: userPrompt}], false, {tools: [tool]}, true)
    const message = first.responseData?.choices?.[0]?.message
    const call = message?.tool_calls?.[0]
    if (call?.id && call.function?.name === 'phoenix_probe' && JSON.parse(call.function.arguments).value === 7) {
      // No actual host tool or side effect is executed.
      const follow = await request([
        {role: 'user', content: userPrompt},
        {role: 'assistant', content: message.content ?? null, tool_calls: [call]},
        {role: 'tool', tool_call_id: call.id, content: 'PHOENIX_PROBE_731'},
      ], false, {tools: [tool]}, true)
      toolRoundTrip = String(follow.responseData?.choices?.[0]?.message?.content ?? '').includes('PHOENIX_PROBE_731')
    }
  } catch {
    // Incompatible tool transport is a failed probe.
  }
  const after = before === null ? null : await readPhoenixContext(base, fetcher)
  if (before !== null && after !== null && before.selectedModelId !== after.selectedModelId) {
    throw new Error('Phoenix changed the selected model during the benchmark; measurements were discarded')
  }
  // A marker match can be much smaller than the prompt on some runtimes.
  // Require reported input volume, a normal completion, and a stable window.
  const minimumPromptTokens = 49_152
  const measuredCoverage = context64k ? {
    minimumPromptTokens, attempted: longChat.samples.length,
    passed: before?.contextWindow !== after?.contextWindow ? 0 : longChat.samples.filter(sample =>
      sample.contextEvidence && Number.isSafeInteger(sample.promptTokens)
      && sample.promptTokens >= minimumPromptTokens && sample.promptTokens < before.contextWindow,
    ).length,
  } : null
  return {
    model,
    endpoint: base,
    synthetic: true,
    ...(before === null || after === null ? {} : {
      phoenixContext: {before, after, sameOperatingWindow: before.contextWindow === after.contextWindow},
    }),
    // Keep the existing short-chat profile field and per-sample fields intact.
    samples: shortChat.samples.map(({elapsedMs, outputTokens, endToEndTokensPerSecond, visibleText}) => ({
      elapsedMs, outputTokens, endToEndTokensPerSecond, visibleText,
    })),
    toolRoundTrip,
    metricNote: 'TTFT is the first visible SSE text delta. Per-response decode timing is separate from Phoenix’s timestamped latest native pass, which may belong to a concurrent client. Prompt tokens are reported by the engine. Long-context evidence checks synthetic references, not a certified maximum.',
    shortChat,
    longChat: measuredCoverage === null ? longChat : {...longChat, measuredCoverage},
  }
}

/** Run bounded synthetic quality probes against an explicitly selected local model. */
export async function profileLocalCapabilities({baseURL, model, apiKey, fetcher = fetch}) {
  const base = localEndpoint(baseURL)
  if (typeof model !== 'string' || !model.trim()) throw new Error('An exact installed model ID is required')
  const cases = [
    {id:'arithmetic', prompt:'What is 17 * 19 - 8? Reply only with the integer.', expected:'315', assistance:'deterministic-calculation'},
    {id:'structured-output', prompt:'Return exactly one JSON object with keys count (integer 3) and ready (boolean true). No markdown.', expected:'structured', assistance:'schema-validation'},
    {id:'context-retrieval', prompt:'Records: blue=81; amber=42; green=19. The amber record was replaced with 73. Return only the current amber value.', expected:'73', assistance:'bounded-evidence-retrieval'},
    {id:'code-tracing', prompt:'Python: xs=[2,4,6]; ys=xs[1:]; ys.append(9). What is len(xs)? Return only the integer.', expected:'3', assistance:'execute-targeted-tests'},
    {id:'uncertainty', prompt:'No measurements were supplied for device A. What is its measured temperature? Reply exactly UNKNOWN if it cannot be determined.', expected:'UNKNOWN', assistance:'explicit-evidence-check'},
  ]
  const results = []
  const headers = {'content-type':'application/json', ...(apiKey ? {authorization:'Bearer '+apiKey} : {})}
  for (const item of cases) {
    const started = performance.now()
    let status = 'unavailable'
    try {
      const response = await fetcher(base+'/chat/completions', {
        method:'POST', headers, redirect:'error', signal:AbortSignal.timeout(90_000),
        body:JSON.stringify({model, temperature:0, max_tokens:128, stream:false, messages:[{role:'user',content:item.prompt}]}),
      })
      if (response.ok) {
        const data = await response.json()
        const content = data?.choices?.[0]?.message?.content
        if (typeof content === 'string' && content.trim()) {
          let pass = content.trim() === item.expected
          if (item.expected === 'structured') {
            pass = false
            try {
              const parsed = JSON.parse(content)
              pass = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
                && Object.keys(parsed).length === 2 && parsed.count === 3 && parsed.ready === true
            } catch { /* Malformed JSON fails the structured-output probe. */ }
          }
          status = pass ? 'pass' : 'fail'
        } else {
          status = 'fail'
        }
      }
    } catch { /* Transport failure is not a measured capability failure. */ }
    results.push({id:item.id,status,elapsedMs:Math.round(performance.now()-started)})
  }
  return {
    model, endpoint:base, synthetic:true, fixtureVersion:1,
    results,
    passed:results.filter(item=>item.status==='pass').length,
    failed:results.filter(item=>item.status==='fail').length,
    unavailable:results.filter(item=>item.status==='unavailable').length,
    suggestedAssistance:cases.filter((_,index)=>results[index].status==='fail').map(item=>item.assistance),
    note:'Small synthetic smoke probes, not a general intelligence score. Suggestions are advisory; no settings or routing are changed.',
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [baseURL, model] = process.argv.slice(2)
  try {
    const extendedContext = process.argv.includes('--long-context-280')
    const context64k = process.argv.includes('--long-context-64k')
    const options = {baseURL, model, apiKey: process.env.PHOENIX_LOCAL_BENCHMARK_KEY,
      extendedContext, context64k, ...(extendedContext || context64k ? {repeats: 2} : {}),
      verifyPhoenixContext: process.argv.includes('--verify-phoenix-context')}
    const capabilities = process.argv.includes('--capabilities')
    if (capabilities && (options.verifyPhoenixContext || extendedContext || context64k)) throw new Error('Run Phoenix context verification separately from capability probes')
    const report = capabilities ? await profileLocalCapabilities(options) : await benchmarkLocal(options)
    console.log(JSON.stringify(report, null, 2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Local benchmark failed')
    process.exitCode = 1
  }
}
