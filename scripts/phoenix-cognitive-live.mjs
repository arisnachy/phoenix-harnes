/**
 * Explicit local live gateway for a qualified Hearth-style native snapshot.
 * No cloud fallback, no tools executed here, no prompt/body logging.
 */
import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { lstat, writeFile, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { join } from 'node:path'

const MAX_BODY = 16 * 1024 ** 2
const positive = n => Number.isSafeInteger(n) && n > 0

export function matchesLivePrefix(tokens, prefix) {
  return Array.isArray(tokens) && Array.isArray(prefix) && prefix.length > 0
    && tokens.length > prefix.length && prefix.every((token, i) => token === tokens[i])
}

// Split native work, never messages. Keep the generation boundary for chat
// so a recurrent backend never needs to rewind a completely cached prompt.
export async function extendPrefix(tokens, cached, evaluate, progress) {
  let count = cached, ms = 0
  while (count < tokens.length - 16) {
    const end = Math.min(count + 1024, tokens.length - 16)
    const result = await evaluate({ prompt: tokens.slice(0, end), n_predict: 0,
      id_slot: 0, cache_prompt: true, stream: false })
    const t = result?.timings
    if (result?.truncated !== false || ![0, 1].includes(result.tokens_predicted)
      || result.tokens_evaluated !== end || !Number.isSafeInteger(t?.cache_n)
      || t.cache_n < count - 1 || t.cache_n > count || t.cache_n + t.prompt_n !== end
      || !Number.isFinite(t.prompt_ms) || t.prompt_ms < 0) throw new Error('Unverified prefix reuse')
    count = end
    ms += t.prompt_ms
    progress(count)
  }
  return { count, ms }
}

export function liveWire(request, context, promptTokens, adaptive) {
  if (request?.model !== 'phoenix-local' || !Array.isArray(request.messages) || !request.messages.length
    || !request.messages.every(m => m && m.images === undefined && m.audio === undefined && ['system', 'developer', 'user', 'assistant', 'tool'].includes(m.role)
      && (typeof m.content === 'string' || m.content === null || (Array.isArray(m.content)
        && m.content.every(p => p?.type === 'text' && typeof p.text === 'string'))))
    || (request.n !== undefined && request.n !== 1)
    || !positive(context) || !positive(promptTokens)) throw new Error('Unsupported live text chat request')
  const available = context - promptTokens - 1
  if (available < 1) throw new Error('Full native prompt exceeds the admitted context')
  const requested = request.max_tokens ?? request.max_completion_tokens
  if (!adaptive && requested !== undefined && (!positive(requested) || requested > available)) {
    throw new Error('Requested output exceeds the remaining native context')
  }
  // Keep the whole request: roles, tools, sampling, history and instructions.
  // Only the native slot and physically available automatic output are owned here.
  const { max_completion_tokens: _alternate, n_predict: _native, id_slot: _slot,
    cache_prompt: _cache, ...wire } = request
  return { ...wire, model: 'phoenix-local', n: 1, id_slot: 0, cache_prompt: true,
    max_tokens: adaptive ? available : requested ?? available }
}

function respond(res, status, data) {
  if (res.destroyed || res.headersSent) return
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(data))
}
const failure = (res, status, message, type) => respond(res, status, { error: { message, type, code: type } })
function authenticated(req, key) {
  const actual = Buffer.from(req.headers.authorization ?? '')
  const expected = Buffer.from('Bearer ' + key)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}
async function body(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error('Request exceeds local wire limit')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/** Serve actual chat requests only after native cache qualification.
 * The bridge holds the private AOT lock for its entire lifetime.
 */
export async function servePersistentPrefix({ server, prefix, filename, nSaved,
  context, modelTag, root, template, call, nativeKey, signal, log }) {
  if (typeof modelTag !== 'string' || !modelTag || !positive(context)
    || !positive(nSaved) || nSaved < prefix.length - 1) throw new Error('Missing qualified live identity')
  const configPath = join(root, 'hearth-live.json')
  const dir = await lstat(root)
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error('Unsafe live state directory')
  const key = randomBytes(32).toString('hex')
  let busy = false
  let lastPass = null
  // One bounded continuation checkpoint, private to this native process.
  const continuation = 'turn-' + randomBytes(16).toString('hex') + '.bin'
  const continuationPath = join(root, 'aot-private', continuation)
  let recent
  let published = false
  let closing = false
  let degraded = false
  const clients = new Set()
  const gateway = createServer(async (req, res) => {
    if (!authenticated(req, key)) { failure(res, 401, 'Local Hearth authorization required', 'hearth_unauthorized'); return }
    if (req.method === 'GET' && req.url === '/health') {
      respond(res, 200, { schema: 1, ready: !closing && !degraded, modelTag, context, prefixTokens: prefix.length,
        busy, lastPass }); return
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      failure(res, 404, 'Unsupported local Hearth route', 'hearth_route'); return
    }
    if (degraded) { failure(res, 503, 'Native reuse failed; requalify the snapshot before continuing', 'hearth_reuse_failed'); return }
    if (closing || busy) { failure(res, 409, 'Hearth native slot is busy', 'hearth_busy'); return }
    busy = true
    const cancellation = new AbortController()
    const onClose = () => cancellation.abort()
    res.once('close', onClose)
    const requestSignal = AbortSignal.any([signal, cancellation.signal, AbortSignal.timeout(10 * 60_000)])
    const started = performance.now()
    try {
      let raw
      try { raw = await body(req) }
      catch { failure(res, 400, 'Invalid local Hearth chat JSON', 'hearth_invalid_request'); return }
      const adaptive = req.headers['x-phoenix-local-adaptive-output'] === '1'
      let wire, tokens = []
      try {
        const probe = liveWire(raw, context, 1, true)
        // Evaluate the template with one reserved output token, not the
        // adapter's approximate maximum. The actual wire is fitted afterwards.
        const exact = await template(server, { ...probe, max_tokens: 1 }, tokens, requestSignal)
        wire = liveWire(raw, context, exact.count, adaptive)
        if (tokens.length !== exact.count || !matchesLivePrefix(tokens, prefix)) {
          failure(res, 409, 'The live request does not match the qualified cognitive prefix; reprepare the snapshot. No instructions were discarded.', 'hearth_prefix_changed')
          return
        }
      } catch {
        failure(res, 400, 'Live Hearth requires the complete compatible native text request and sufficient context', 'hearth_incompatible_request')
        return
      }
      requestSignal.throwIfAborted()
      // A cancelled request can leave native inference running briefly.
      // Never restore over a busy native slot.
      const slots = await call(server, '/slots', undefined, requestSignal)
      if (!Array.isArray(slots) || slots.length !== 1 || slots[0]?.id !== 0 || slots[0]?.is_processing !== false) {
        failure(res, 409, 'Native slot is not verified idle', 'hearth_native_busy'); return
      }
      const selected = recent && matchesLivePrefix(tokens, recent.prefix)
        ? recent : { filename, nSaved, prefix }
      const restored = await call(server, '/slots/0?action=restore', { filename: selected.filename }, requestSignal)
      if (restored?.n_restored !== selected.nSaved || !positive(restored.n_read)) {
        failure(res, 503, 'Native checkpoint restoration is incomplete', 'hearth_restore_failed'); return
      }
      requestSignal.throwIfAborted()
      const restoreWallMs = performance.now() - started
      let prepared = selected.prefix.length, extensionMs = 0
      if (wire.stream === true && tokens.length - prepared > 512) {
        // SSE comments report actual native progress and cannot be rendered
        // as assistant text or tool calls by the OpenAI stream decoder.
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store',
          'x-phoenix-local-backend': 'hearth-native' })
        const progress = count => res.write(': native prefix ' + count + '/' + tokens.length + '\n\n')
        progress(prepared)
        const extended = await extendPrefix(tokens, prepared,
          body => call(server, '/completion', body, requestSignal), progress)
        prepared = extended.count
        extensionMs = extended.ms
        recent = undefined
        const saved = await call(server, '/slots/0?action=save', { filename: continuation }, requestSignal)
        if (saved?.n_saved !== prepared || !positive(saved.n_written)) throw new Error('Incomplete turn state')
        recent = { prefix: tokens.slice(0, prepared), filename: continuation, nSaved: prepared }
      }
      const upstream = await fetch('http://127.0.0.1:' + server.port + '/v1/chat/completions', {
        method: 'POST', redirect: 'error', signal: requestSignal,
        headers: { authorization: 'Bearer ' + nativeKey, 'content-type': 'application/json' },
        body: JSON.stringify(wire),
      })
      if (!upstream.ok || upstream.body === null) {
        await upstream.body?.cancel()
        if (res.headersSent) throw new Error('Upstream failed after native preparation')
        failure(res, 502, 'Native live chat rejected the request (HTTP ' + upstream.status + ')', 'hearth_native_error')
        return
      }
      if (!res.headersSent) res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json',
        'cache-control': 'no-store', 'x-phoenix-local-backend': 'hearth-native' })
      const decoder = new TextDecoder()
      let pending = '', cache = null, prefillMs = null, firstVisibleMs = null
      let firstReasoningMs = null, firstToolMs = null
      const observe = line => {
        try {
          const packet = JSON.parse(line.startsWith('data: ') ? line.slice(6) : line)
          const choice = packet?.choices?.[0]
          const delta = choice?.delta ?? choice?.message
          const content = delta?.content
          if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content.length && firstReasoningMs === null) {
            firstReasoningMs = performance.now() - started
          }
          if (Array.isArray(delta?.tool_calls) && delta.tool_calls.length && firstToolMs === null) {
            firstToolMs = performance.now() - started
          }
          if (typeof content === 'string' && content.length && firstVisibleMs === null) firstVisibleMs = performance.now() - started
          if (Number.isSafeInteger(packet?.timings?.cache_n)) cache = packet.timings.cache_n
          if (typeof packet?.timings?.prompt_ms === 'number' && Number.isFinite(packet.timings.prompt_ms)) prefillMs = packet.timings.prompt_ms
        } catch { /* SSE comments / terminal marker / partial packets are not evidence */ }
      }
      const reader = upstream.body.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          pending += decoder.decode(value, { stream: true })
          const lines = pending.split('\n')
          pending = lines.pop() ?? ''
          for (const line of lines) observe(line.trim())
          if (pending.length > MAX_BODY) pending = ''
          if (!res.write(Buffer.from(value))) await once(res, 'drain', { signal: requestSignal })
        }
        pending += decoder.decode()
        if (pending.trim()) observe(pending.trim())
      } finally { reader.releaseLock() }
      lastPass = { prefixTokens: prefix.length, restoredTokens: selected.nSaved, preparedTokens: prepared,
        extensionMs, inputTokens: tokens.length, cachedTokens: cache,
        restoreAndTemplateMs: Math.round(restoreWallMs), prefillMs,
        firstReasoningMs: firstReasoningMs === null ? null : Math.round(firstReasoningMs),
        firstToolMs: firstToolMs === null ? null : Math.round(firstToolMs),
        firstVisibleMs: firstVisibleMs === null ? null : Math.round(firstVisibleMs),
        reuseVerified: cache !== null && cache >= Math.floor((prepared - 1) * 0.95),
        wallMs: Math.round(performance.now() - started) }
      if (cache !== null && !lastPass.reuseVerified) degraded = true
      log({ phase: 'hearth-live-pass', ...lastPass })
      res.end()
    } catch {
      if (res.headersSent) res.destroy()
      else failure(res, 503, 'Hearth live native request failed or was cancelled', 'hearth_live_failed')
    } finally {
      res.off('close', onClose)
      busy = false
    }
  })
  gateway.on('connection', socket => {
    clients.add(socket)
    socket.once('close', () => clients.delete(socket))
  })
  const stop = () => {
    closing = true
    for (const socket of clients) socket.destroy()
    gateway.close()
  }
  try {
    signal.throwIfAborted()
    gateway.listen(0, '127.0.0.1')
    await once(gateway, 'listening')
    const port = gateway.address().port
    // Exclusive publication: never overwrite another bridge configuration.
    await writeFile(configPath, JSON.stringify({ schema: 1, port, key, modelTag, context }), { flag: 'wx', mode: 0o600 })
    published = true
    log({ phase: 'hearth-live-ready', configPath, modelTag, context, prefixTokens: prefix.length,
      note: 'Explicit native bridge, not Ollama template parity certification. Use private encrypted storage.' })
    await new Promise(resolve => {
      if (signal.aborted) resolve()
      else signal.addEventListener('abort', resolve, { once: true })
    })
  } finally {
    stop()
    await rm(continuationPath, { force: true }).catch(() => {})
    if (published) await rm(configPath, { force: true })
  }
}
