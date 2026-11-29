#!/usr/bin/env node
// Synthetic loopback-only prefix cache benchmark. No conversation data is read.
// Run while Phoenix Local is idle, with a GGUF model selected.
// node scripts/phoenix-local-cache-benchmark.mjs
// LocalAI (already running locally): set LOCALAI_MODEL, LOCALAI_CONTEXT_WINDOW,
// optionally LOCALAI_API_KEY and PHOENIX_LOCAL_BENCH_PORT, then add --localai.
// LocalAI controls prompt_cache_all server-side: compare novel vs repeated
// prefixes instead of assuming a client cache_prompt flag can disable it.
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { freemem, totalmem } from 'node:os'

const localai = process.argv.includes('--localai')
const port = Number(process.env.PHOENIX_LOCAL_BENCH_PORT ?? (localai ? 8080 : 17842))
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid loopback port')
const base = `http://127.0.0.1:${port}/v1`
const headers = { 'content-type': 'application/json' }
const memoryBefore = freemem()
let metadata
if (localai) {
  const model = process.env.LOCALAI_MODEL
  const contextWindow = Number(process.env.LOCALAI_CONTEXT_WINDOW)
  if (!model) throw new Error('Set LOCALAI_MODEL to an installed exact model id')
  if (process.env.LOCALAI_API_KEY) headers.authorization = 'Bearer ' + process.env.LOCALAI_API_KEY
  const listing = await fetch(base + '/models', { headers, redirect: 'error', signal: AbortSignal.timeout(10000) })
  if (!listing.ok) throw new Error(`LocalAI models HTTP ${listing.status}`)
  const catalog = await listing.json()
  if (!Array.isArray(catalog.data) || !catalog.data.some(entry => entry.id === model)) throw new Error('LocalAI model is not advertised')
  metadata = { selectedModelId: model, contextWindow }
} else {
  headers.authorization = 'Bearer phoenix-local'
  const metadataResponse = await fetch(base + '/phoenix-local/metadata', { headers, redirect: 'error', signal: AbortSignal.timeout(10000) })
  if (!metadataResponse.ok) throw new Error(`Metadata HTTP ${metadataResponse.status}`)
  metadata = await metadataResponse.json()
  if (metadata.cachePolicy?.backend !== 'llama-server') throw new Error('Select a managed GGUF model; Ollama has no comparable per-request cache toggle.')
  headers['x-phoenix-local-model-id'] = metadata.selectedModelId
}
if (!Number.isInteger(metadata.contextWindow) || metadata.contextWindow < 1024) throw new Error('Invalid context capacity')
const prefix = 'You are running a synthetic benchmark. Follow the final instruction exactly. ' +
  'This neutral test sentence contains no private data. '.repeat(Math.min(200, Math.floor(metadata.contextWindow / 32)))
const samples = []
const markers = []
async function sample(cache, marker, phase, systemPrefix = prefix) {
  const start = performance.now()
  const res = await fetch(base + '/chat/completions', {
    method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(600000),
    body: JSON.stringify({
      model: localai ? metadata.selectedModelId : 'phoenix-local', stream: true, stream_options: { include_usage: true },
      ...(localai ? {} : { cache_prompt: cache }), temperature: 0, max_tokens: 64,
      messages: [{ role: 'system', content: systemPrefix }, { role: 'user', content: 'Reply with only this marker: ' + marker }],
    }),
  })
  if (!res.ok || !res.body) throw new Error(`Inference HTTP ${res.status}`)
  let firstOutputMs = null, visible = '', cachedTokens = null, pending = '', finished = false
  const decoder = new TextDecoder()
  function event(line) {
    if (!line.startsWith('data:')) return
    const data = line.slice(5).trim()
    if (data === '[DONE]') { finished = true; return }
    if (!data) return
    const frame = JSON.parse(data)
    if (frame.error) throw new Error('Backend emitted an error frame')
    const n = frame.usage?.prompt_tokens_details?.cached_tokens
    if (Number.isInteger(n) && n >= 0) cachedTokens = n
    for (const choice of frame.choices ?? []) {
      const content = choice.delta?.content
      if (typeof content === 'string' && content.length > 0) {
        firstOutputMs ??= performance.now() - start
        visible += content
      }
    }
  }
  for await (const bytes of res.body) {
    pending += decoder.decode(bytes, { stream: true })
    if (pending.length > 1048576) throw new Error('Oversized SSE event')
    let newline
    while ((newline = pending.indexOf('\n')) >= 0) {
      event(pending.slice(0, newline).trim())
      pending = pending.slice(newline + 1)
    }
  }
  event((pending + decoder.decode()).trim())
  if (!finished || firstOutputMs === null) throw new Error('No complete visible SSE response')
  if (markers.some(other => other !== marker && visible.includes(other))) throw new Error('Isolation probe failed: unrelated synthetic marker returned')
  if (!visible.includes(marker)) throw new Error('Model did not follow synthetic echo instruction; benchmark inconclusive')
  markers.push(marker)
  samples.push({ phase, cache, firstOutputMs: Math.round(firstOutputMs), cachedTokens, totalMs: Math.round(performance.now() - start) })
}
const marker = () => 'PHX-' + randomUUID().slice(0, 8)
// Exclude model startup from the cold-vs-warm prefix comparison.
await sample(false, marker(), 'startup')
for (let i = 0; i < 3; i++) {
  if (localai) {
    const novel = randomUUID() + '\n' + prefix
    await sample(null, marker(), 'control', randomUUID() + '\n' + prefix)
    await sample(null, marker(), 'prime', novel)
    await sample(null, marker(), 'warm', novel)
  } else {
    await sample(false, marker(), 'control')
    await sample(true, marker(), 'prime')
    await sample(true, marker(), 'warm')
  }
}
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
const controlMedianMs = median(samples.filter(s => s.phase === 'control').map(s => s.firstOutputMs))
const warmMedianMs = median(samples.filter(s => s.phase === 'warm').map(s => s.firstOutputMs))
console.log(JSON.stringify({ backend: localai ? 'localai' : 'phoenix-managed-gguf', model: metadata.selectedModelId, contextWindow: metadata.contextWindow,
  comparison: localai ? 'novel-vs-repeated-prefix; server policy unchanged' : 'cache-disabled-vs-enabled',
  hostMemory: { totalBytes: totalmem(), freeBeforeBytes: memoryBefore, freeAfterBytes: freemem() },
  controlMedianMs, warmMedianMs, speedup: warmMedianMs > 0 ? controlMedianMs / warmMedianMs : null,
  syntheticIsolationProbe: 'passed', samples }, null, 2))
