#!/usr/bin/env node
// Explicit, local-only experiment. Never execute a model-proposed tool.
import { readFile, stat, writeFile } from 'node:fs/promises'
import { freemem, totalmem, cpus } from 'node:os'
import { performance } from 'node:perf_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: {
  model: { type: 'string' }, context: { type: 'string' },
  session: { type: 'string' }, wire: { type: 'string' },
  batches: { type: 'string', default: 'default' },
  exclusive: { type: 'boolean' }, reset: { type: 'boolean' }, 'prewarm-only': { type: 'boolean' },
  timeout: { type: 'string', default: '1800' },
  report: { type: 'string', default: 'phoenix-lightning-report.json' },
  help: { type: 'boolean' },
} })
const GiB = 1024 ** 3
const base = 'http://127.0.0.1:11434'
const reserve = Math.max(2 * GiB, totalmem() * 0.08)
const timeoutMs = Number(values.timeout) * 1000
const runId = randomUUID()
const metric = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
const ms = value => metric(value) === null ? null : value / 1e6
const nameOf = value => value.name ?? value.model
const normalize = name => name.includes(':') ? name : name + ':latest'
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && normalize(a) === normalize(b)
const minRam = () => { if (freemem() < reserve) throw new Error('RAM reserve reached; test stopped') }

async function json(path, body, signal = AbortSignal.timeout(15_000)) {
  const response = await fetch(base + path, {
    ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    redirect: 'error', signal,
  })
  if (!response.ok) { await response.body?.cancel(); throw new Error(path + ' HTTP ' + response.status) }
  return response.json()
}
async function readInput(path) {
  if ((await stat(path)).size > 128 * 1024 * 1024) throw new Error('Input exceeds local lab file budget')
  return readFile(path, 'utf8')
}
async function inputPrefix() {
  if (values.session && values.wire) throw new Error('Choose session OR wire')
  if (values.wire) {
    const wire = JSON.parse(await readInput(values.wire))
    if (!same(wire.model, values.model) || !Array.isArray(wire.messages)) throw new Error('Wire model or messages mismatch')
    const boundary = wire.messages.findIndex(message => !['system', 'developer'].includes(message.role))
    const messages = wire.messages.slice(0, boundary < 0 ? undefined : boundary)
    if (!messages.length) throw new Error('Wire has no leading system instructions')
    return { messages, tools: wire.tools ?? [], format: wire.format, wireOptions: wire.options ?? {}, source: 'native-wire-prefix' }
  }
  if (values.session) {
    const lines = (await readInput(values.session)).split(/\r?\n/).filter(Boolean)
    const header = lines.map(line => JSON.parse(line)).filter(event => event.type === 'request/header').at(-1)?.data?.header
    if (header?.config?.provider !== 'phoenix-local' || typeof header.system !== 'string' || !header.system) {
      throw new Error('Select a session whose latest full header is Phoenix Local')
    }
    const tools = (header.tools ?? []).map(tool => {
      if (typeof tool.name !== 'string' || typeof tool.parameters !== 'object') throw new Error('Header has projected/invalid tool schema')
      return { type: 'function', function: { name: tool.name, description: tool.description ?? '', parameters: tool.parameters } }
    })
    return { messages: [{ role: 'system', content: header.system }], tools, source: 'session-header-before-native-fitting' }
  }
  const instructions = Array.from({ length: 96 }, (_, i) => 'Record ' + i + ': preserve factual values, authorization and exact user intent.')
  return { messages: [{ role: 'system', content: instructions.join('\n') }], tools: [], source: 'synthetic' }
}
async function ensureExclusive(model) {
  const state = await json('/api/ps')
  if (!Array.isArray(state.models)) throw new Error('Cannot verify Ollama residency')
  if (state.models.some(item => !same(nameOf(item), model))) throw new Error('Another model is resident; lab will not evict it')
  return state.models.find(item => same(nameOf(item), model))
}
async function runNative(payload, thinkingSupported) {
  minRam()
  let minFree = freemem()
  const guard = new AbortController()
  const watch = setInterval(() => {
    minFree = Math.min(minFree, freemem())
    if (minFree < reserve) guard.abort()
  }, 200)
  const started = performance.now()
  let first = null, content = '', calls = [], terminal
  try {
    const response = await fetch(base + '/api/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error',
      signal: AbortSignal.any([guard.signal, AbortSignal.timeout(timeoutMs)]),
      body: JSON.stringify({ ...payload, stream: true, ...(thinkingSupported ? { think: false } : {}) }),
    })
    if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error('Ollama chat HTTP ' + response.status) }
    const decoder = new TextDecoder()
    let buffer = '', bytes = 0
    const consume = line => {
      if (!line.trim()) return
      const chunk = JSON.parse(line)
      if (chunk.error) throw new Error('Ollama returned an error frame')
      const text = chunk.message?.content ?? ''
      if (text) { first ??= performance.now() - started; content += text }
      if (Array.isArray(chunk.message?.tool_calls)) calls.push(...chunk.message.tool_calls)
      if (chunk.done === true) terminal = chunk
    }
    for await (const piece of response.body) {
      bytes += piece.byteLength
      if (bytes > 4 * 1024 * 1024) throw new Error('Lab response too large')
      buffer += decoder.decode(piece, { stream: true })
      let end
      while ((end = buffer.indexOf('\n')) >= 0) { consume(buffer.slice(0, end)); buffer = buffer.slice(end + 1) }
    }
    consume(buffer + decoder.decode())
    if (!terminal) throw new Error('Missing terminal inference receipt')
    const input = metric(terminal.prompt_eval_count), cached = metric(terminal.prompt_eval_cached_count)
    const cachedValid = cached !== null && input !== null && cached <= input
    return { content, calls, metrics: {
      ttftMs: first, elapsedMs: performance.now() - started, minFreeBytes: minFree,
      inputTokens: input, cachedTokens: cachedValid ? cached : null,
      cachePct: cachedValid && input > 0 ? 100 * cached / input : null,
      loadMs: ms(terminal.load_duration), prefillMs: ms(terminal.prompt_eval_duration),
      outputTokens: metric(terminal.eval_count), decodeMs: ms(terminal.eval_duration),
      doneReason: terminal.done_reason ?? null,
    } }
  } finally { clearInterval(watch); guard.abort() }
}
async function main() {
  if (values.help) {
    console.log('node scripts/phoenix-ollama-lightning-lab.mjs --model TAG --exclusive [--session FILE | --wire FILE] [--context N] [--prewarm-only | --batches default,64,128,256 --reset] [--report FILE]')
    return
  }
  if (!values.exclusive || !values.model || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 3_600_000) {
    throw new Error('Specify installed model, --exclusive, and valid timeout (1-3600s); close other inference clients')
  }
  const batches = values.batches.split(',').map(x => x === 'default' ? null : Number(x))
  if (batches.length > 8 || batches.some(x => x !== null && (!Number.isSafeInteger(x) || x < 16 || x > 2048))
    || batches[0] !== null || new Set(batches).size !== batches.length || (batches.length > 1 && !values.reset)) {
    throw new Error('Use default first, unique batch values 16..2048, and --reset for a controlled comparison')
  }
  if (values['prewarm-only'] && ((!values.session && !values.wire) || values.reset || batches.length !== 1)) {
    throw new Error('Prewarm-only requires a real session or wire prefix and no reset or tuning')
  }
  const version = await json('/api/version')
  const tags = await json('/api/tags')
  const artifact = tags.models?.find(item => same(nameOf(item), values.model))
  if (!artifact) throw new Error('Exact installed model required')
  const initial = await ensureExclusive(values.model)
  const context = Number(values.context ?? initial?.context_length)
  if (!Number.isSafeInteger(context) || context < 4096 || context > 1_048_576) throw new Error('Specify a previously verified context allocation')
  if (initial && context !== initial.context_length && !values.reset) throw new Error('Changing the resident window requires explicit --reset')
  const show = await json('/api/show', { model: values.model })
  const supportsThinking = show.capabilities?.includes('thinking') === true
  const prefix = await inputPrefix()
  const prefixDigest = createHash('sha256').update(JSON.stringify(prefix)).digest('hex')
  const report = { version: 1, runId, model: values.model, artifactDigest: artifact.digest ?? null,
    ollamaVersion: version.version, context, hardware: { cpu: cpus()[0]?.model, threads: cpus().length, ramBytes: totalmem() },
    source: prefix.source, prefixDigest, systemChars: prefix.messages.reduce((n, m) => n + String(m.content).length, 0),
    toolCount: prefix.tools.length, coldReset: !!values.reset, microbatch: 'not exposed by standard API',
    diskKV: 'not verified for llama.cpp', candidates: [], recommendation: null }
  const persist = () => writeFile(values.report, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
  try {
    for (const batch of batches) {
      const result = { batch: batch ?? 'default', samples: [], quality: false, residencyVerified: false }
      report.candidates.push(result)
      await persist()
      minRam()
      await ensureExclusive(values.model)
      if (values.reset) {
        await json('/api/generate', { model: values.model, keep_alive: 0 }, AbortSignal.timeout(60_000))
        if (await ensureExclusive(values.model)) throw new Error('Cold reset not confirmed')
      }
      const options = { ...prefix.wireOptions, num_ctx: context, ...(batch === null ? {} : { num_batch: batch }), temperature: 0, seed: 42 }
      const request = (user, numPredict = 96) => ({
        model: values.model, messages: [...prefix.messages, { role: 'user', content: user }],
        ...(prefix.tools.length ? { tools: prefix.tools } : {}),
        ...(prefix.format === undefined ? {} : { format: prefix.format }),
        options: { ...options, num_predict: numPredict }, keep_alive: '30m',
      })
      const cases = [
        ['prefill', 'Responde únicamente OK.', null, 1],
        ['warm1', 'Responde únicamente el resultado de 400 + 17.', '417', 96],
        ['warm2', 'Responde únicamente el resultado de 600 - 17.', '583', 96],
        ['warm3', 'Un precio de 1000 sube 20%, baja 20% y luego sube 25%. Responde únicamente el precio final sin separadores.', '1200', 96],
      ]
      for (const [label, question, expected, limit] of (values['prewarm-only'] ? cases.slice(0, 1) : cases)) {
        const response = await runNative(request(question, limit), supportsThinking)
        const pass = expected === null ? null : response.content.trim() === expected && response.calls.length === 0
        const sample = { label, ...response.metrics, pass, proposedToolCalls: response.calls.length }
        result.samples.push(sample)
        console.log(JSON.stringify({ batch: result.batch, ...sample }))
        await persist()
      }
      if (!values['prewarm-only'] && show.capabilities?.includes('tools') === true && prefix.format === undefined) {
        const probeName = 'phoenix_lightning_probe_' + runId.replaceAll('-', '').slice(0, 12)
        const tool = { type: 'function', function: { name: probeName, description: 'Return a synthetic verification receipt',
          parameters: { type: 'object', properties: { value: { type: 'integer' } }, required: ['value'] } } }
        const user = { role: 'user', content: 'Call ' + probeName + ' with value 7, then report the exact receipt.' }
        const toolPayload = { model: values.model, messages: [...prefix.messages, user],
          tools: [...prefix.tools, tool], options: { ...options, num_predict: 128 }, keep_alive: '30m' }
        const first = await runNative(toolPayload, supportsThinking)
        const call = first.calls[0]
        let args = call?.function?.arguments
        if (typeof args === 'string') {
          try { args = JSON.parse(args) } catch { args = undefined }
        }
        const valid = first.calls.length === 1 && call?.function?.name === probeName && args?.value === 7
        result.samples.push({ label: 'tool-request', ...first.metrics, pass: valid })
        if (valid) {
          const receipt = 'PHOENIX_RECEIPT_731'
          const second = await runNative({ ...toolPayload, messages: [...toolPayload.messages,
            { role: 'assistant', content: first.content, tool_calls: [call] },
            { role: 'tool', tool_name: probeName, content: receipt },
          ] }, supportsThinking)
          const ok = second.calls.length === 0 && second.content.includes(receipt)
          result.samples.push({ label: 'tool-result', ...second.metrics, pass: ok })
          result.toolRoundTrip = ok
          if (ok) {
            const follow = await runNative({ ...toolPayload, messages: [...toolPayload.messages,
              { role: 'assistant', content: first.content, tool_calls: [call] },
              { role: 'tool', tool_name: probeName, content: receipt },
              { role: 'assistant', content: second.content },
              { role: 'user', content: 'Responde únicamente el resultado de 21 + 21.' },
            ] }, supportsThinking)
            const resumed = follow.calls.length === 0 && follow.content.trim() === '42'
            result.samples.push({ label: 'chat-after-tool', ...follow.metrics, pass: resumed })
            result.toolRoundTrip = resumed
          }
        } else result.toolRoundTrip = false
      } else result.toolRoundTrip = null
      const resident = await ensureExclusive(values.model)
      result.residencyVerified = resident?.context_length === context
      result.quality = !values['prewarm-only'] && result.samples.filter(x => x.pass !== null).every(x => x.pass === true)
      const warm = result.samples.filter(x => x.label.startsWith('warm')).map(x => x.ttftMs)
      result.warmMedianMs = warm.length === 3 && warm.every(x => x !== null) ? warm.sort((a, b) => a - b)[1] : null
      result.prefillMs = result.samples[0]?.prefillMs ?? null
      await persist()
    }
    const baseline = report.candidates[0]
    if (values.reset && baseline?.quality && baseline.toolRoundTrip === true && baseline.residencyVerified && baseline.prefillMs > 0 && baseline.warmMedianMs > 0) {
      const candidates = report.candidates.filter(x => x.quality && x.toolRoundTrip === true && x.residencyVerified && x.prefillMs > 0 && x.warmMedianMs > 0
        && x.prefillMs <= baseline.prefillMs * 0.95 && x.warmMedianMs <= baseline.warmMedianMs * 1.05)
      candidates.sort((a, b) => a.prefillMs - b.prefillMs)
      if (candidates.length) report.recommendation = { batch: candidates[0].batch, provisional: true, applied: false }
    }
  } finally { await persist() }
  console.log(JSON.stringify({ report: values.report, recommendation: report.recommendation }))
}
main().catch(error => { console.error(error instanceof Error ? error.message : 'Lab failed'); process.exitCode = 1 })
