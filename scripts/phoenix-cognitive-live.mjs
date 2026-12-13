/**
 * Explicit local live gateway for a qualified Hearth-style native snapshot.
 * No cloud fallback, no tools executed here, no prompt/body logging.
 */
import { turnCache } from './phoenix-turn-cache.mjs'
import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { lstat, writeFile, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'

const MAX_BODY = 16 * 1024 ** 2
const positive = n => Number.isSafeInteger(n) && n > 0

// A cancelled HTTP stream can outlive its caller until the native model
// finishes the current batch. Never overwrite an active or unidentified slot.
export async function awaitNativeIdle(read, signal) {
  let backoff = 40
  for (;;) {
    signal.throwIfAborted()
    const slots = await read()
    signal.throwIfAborted()
    const slot = slots?.[0]
    if (!Array.isArray(slots) || slots.length !== 1 || slot?.id !== 0
      || typeof slot.is_processing !== 'boolean') throw new Error('Unverified native slot state')
    if (!slot.is_processing) return
    await delay(backoff, undefined, { signal })
    backoff = Math.min(750, backoff * 2)
  }
}

export function matchesLivePrefix(tokens, prefix) {
  return Array.isArray(tokens) && Array.isArray(prefix) && prefix.length > 0
    && tokens.length > prefix.length && prefix.every((token, i) => token === tokens[i])
}

/** Choose the longest actual token overlap, not a session identifier or an
 * approximate string. A partial match is only a recovery candidate: the
 * native runtime must roll back/recompute its recurrent state itself.
 */
export function selectLiveCheckpoint(tokens, candidates) {
  let best
  for (const candidate of candidates) {
    if (!candidate) continue
    const limit = Math.min(tokens.length, candidate.prefix.length, candidate.nSaved)
    let common = 0
    while (common < limit && tokens[common] === candidate.prefix[common]) common++
    const exact = candidate.nSaved === candidate.prefix.length && matchesLivePrefix(tokens, candidate.prefix)
    if (!best || common > best.common || (common === best.common && exact && !best.exact)) {
      best = { ...candidate, common, exact }
    }
  }
  return best
}

// Recurrent rollback history may not survive a slot export. A longer
// textual overlap alone cannot establish that the engine can rewind to it.
export function selectRestartCheckpoint(tokens, candidates) {
  const best = selectLiveCheckpoint(tokens, candidates)
  if (!best || best.exact || !best.fromDisk || matchesLivePrefix(tokens, best.prefix)) return best
  const exact = candidates.filter(item => item && item.nSaved === item.prefix.length
    && matchesLivePrefix(tokens, item.prefix))
  const guaranteed = selectLiveCheckpoint(tokens, exact)
  if (guaranteed) return guaranteed
  // With equal overlap prefer the nearest rollback boundary. A long
  // completed dialogue may already have evicted the needed native state.
  let nearest = best
  for (const candidate of candidates) {
    if (!candidate) continue
    const match = selectLiveCheckpoint(tokens, [candidate])
    // Within one checkpoint stride prefer the smaller recurrent rewind.
    if (match.common > 0 && (best.common === match.common || (candidate.fromDisk && best.common - match.common <= 64))
      && match.nSaved - match.common < nearest.nSaved - nearest.common) nearest = match
  }
  return nearest
}

// Split native work, never messages. Keep the generation boundary for chat
// so a recurrent backend never needs to rewind a completely cached prompt.
export async function extendPrefix(tokens, cached, evaluate, progress, recovering = false) {
  const target = Math.max(0, tokens.length - 16)
  let count = Math.min(cached, target), ms = 0, first = true
  let initialCache = null
  while (count < target || (recovering && first && target > 0)) {
    const end = Math.min(count + 1024, target)
    const result = await evaluate({ prompt: tokens.slice(0, end), n_predict: 0,
      id_slot: 0, cache_prompt: true, stream: false })
    const t = result?.timings
    if (result?.truncated !== false || ![0, 1].includes(result.tokens_predicted)
      || result.tokens_evaluated !== end || !Number.isSafeInteger(t?.cache_n)
      || t.cache_n < 0 || (!(recovering && first) && t.cache_n < count - 1)
      || t.cache_n > count || !Number.isSafeInteger(t.prompt_n) || t.prompt_n < 0
      || t.cache_n + t.prompt_n !== end
      || !Number.isFinite(t.prompt_ms) || t.prompt_ms < 0) throw new Error('Unverified prefix reuse')
    if (first) initialCache = t.cache_n
    first = false
    count = end
    ms += t.prompt_ms
    progress(count)
  }
  return { count, ms, initialCache }
}

export function accountPrefixUsage(line, initialCache) {
  if (!line.startsWith('data:') || !line.includes('"cached_tokens"')) return line
  try {
    const packet = JSON.parse(line.slice(5))
    const details = packet?.usage?.prompt_tokens_details
    if (Number.isSafeInteger(initialCache) && initialCache >= 0
      && Number.isSafeInteger(details?.cached_tokens) && details.cached_tokens > initialCache) {
      details.cached_tokens = initialCache
      return 'data: ' + JSON.stringify(packet) + (line.endsWith('\r') ? '\r' : '')
    }
  } catch { /* Preserve unknown SSE data verbatim. */ }
  return line
}

function inlineImage(part) {
  if (part?.type !== 'image_url' || typeof part.image_url?.url !== 'string') return false
  const url = part.image_url.url
  const comma = url.indexOf(',')
  if (comma < 0 || comma > 32) return false
  const mime = url.slice(0, comma)
  const encoded = url.slice(comma + 1)
  const bytes = Buffer.from(encoded, 'base64')
  if (!encoded || bytes.toString('base64') !== encoded) return false
  if (mime === 'data:image/png;base64') return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
  if (mime === 'data:image/jpeg;base64') return bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
  return mime === 'data:image/webp;base64' && bytes.subarray(0, 4).toString() === 'RIFF'
    && bytes.subarray(8, 12).toString() === 'WEBP'
}

export function liveWire(request, context, promptTokens, adaptive, vision = false) {
  if (request?.model !== 'phoenix-local' || !Array.isArray(request.messages) || !request.messages.length
    || !request.messages.every(m => m && m.images === undefined && m.audio === undefined && ['system', 'developer', 'user', 'assistant', 'tool'].includes(m.role)
      && (typeof m.content === 'string' || m.content === null || (Array.isArray(m.content)
        && m.content.every(p => (p?.type === 'text' && typeof p.text === 'string')
          || (vision && m.role === 'user' && inlineImage(p))))))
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

// Rotate only the authored PHOENIX system block, preserving the system role.
export function profileTail(request) {
  const first = request.messages[0]
  const text = first?.content
  if (first?.role !== 'system' || typeof text !== 'string') return
  const open = '<phoenix_human_presence>'
  const close = '</phoenix_human_presence>'
  const begin = text.indexOf(open)
  const end = text.indexOf(close)
  const stable = text.indexOf('Be warm, natural, socially aware,', begin)
  if (begin < 0 || begin !== text.lastIndexOf(open) || end !== text.lastIndexOf(close)
    || stable <= begin || stable >= end || text[stable - 1] !== '\n'
    || text[end - 1] !== '\n' || text[end + close.length] !== '\n'
    || !text.startsWith(open + '\nAssistant name: ', begin)
    || !text.slice(begin, stable).includes('\nAssistant gender presentation: ')) return
  const content = text.slice(0, begin) + text.slice(stable, end) + text.slice(end + close.length + 1)
    + '\n' + text.slice(begin, stable) + close
  return { ...request, messages: [{ ...first, content }, ...request.messages.slice(1)] }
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
export async function servePersistentPrefix({ server, samplingDefaults, prefix, filename, nSaved, baseBytes, runtimeIdentity, vision = false, onDemand = false,
  context, modelTag, root, template, call, nativeKey, signal, log, park, wake }) {
  let parked = false
  if (typeof modelTag !== 'string' || !modelTag || !positive(context)
    || (onDemand ? !runtimeIdentity || nSaved !== 0 || prefix.length !== 0 : !positive(nSaved) || nSaved < prefix.length - 1)) throw new Error('Missing qualified live identity')
  const configPath = join(root, 'hearth-live.json')
  const dir = await lstat(root)
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error('Unsafe live state directory')
  const key = randomBytes(32).toString('hex')
  let busy = false
  let lastPass = null
  let currentPass = null
  let restoredResident = false
  let resident
  let saving = Promise.resolve()
  let slotReleased = saving
  const turns = await turnCache(join(root, 'aot-private'), runtimeIdentity ?? filename, context)
  // Prime the last durable turn while the desktop reconnects. It remains
  // just one candidate: compare live native IDs again on every request.
  const latest = turns.entries[0]
  if (latest) {
    saving = (async () => {
      if (!await turns.valid(latest)) return
      const loaded = await call(server, '/slots/0?action=restore', { filename: latest.filename }, signal)
      if (loaded?.n_restored !== latest.nSaved || loaded.n_read !== latest.bytes) {
        throw new Error('Incomplete restart checkpoint')
      }
      resident = latest.prefix
      restoredResident = true
      log({ phase: 'hearth-resumed-turn', tokens: latest.nSaved })
    })().catch(() => {
      // Without a verified resident prefix the normal path restores a
      // verified slot or explicitly erases it before processing cold input.
      resident = undefined
      log({ phase: 'hearth-turn-resume-unavailable' })
    })
  }
  slotReleased = saving
  let published = false
  let closing = false
  const clients = new Set()
  const gateway = createServer(async (req, res) => {
    if (!authenticated(req, key)) { failure(res, 401, 'Local Hearth authorization required', 'hearth_unauthorized'); return }
    if (req.method === 'GET' && req.url === '/health') {
      respond(res, 200, { schema: 1, ready: !closing, modelTag, context, prefixTokens: prefix.length,
        onDemand, vision, busy, parked, lastPass, currentPass }); return
    }
    if (req.method === 'POST' && req.url === '/park' && park && wake) {
      if (busy || closing) { failure(res, 409, 'Active generation', 'hearth_busy'); return }
      busy = true
      try {
        if (!parked) {
          await saving
          await awaitNativeIdle(() => call(server, '/slots', undefined, signal), AbortSignal.any([signal, AbortSignal.timeout(5000)]))
          await park()
          resident = undefined
          restoredResident = false
          parked = true
        }
        respond(res, 200, { parked })
      } catch { failure(res, 503, 'Cannot park active worker', 'hearth_busy') }
      finally { busy = false }
      return
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      failure(res, 404, 'Unsupported local Hearth route', 'hearth_route'); return
    }
    if (closing || busy) { failure(res, 409, 'Hearth native slot is busy', 'hearth_busy'); return }
    busy = true
    const cancellation = new AbortController()
    const onClose = () => cancellation.abort()
    res.once('close', onClose)
    const inactive = setTimeout(() => cancellation.abort(), 10 * 60_000)
    inactive.unref()
    let sampling
    const requestSignal = AbortSignal.any([signal, cancellation.signal])
    const started = performance.now()
    try {
      if (parked) {
        server = await wake()
        parked = false
      }
      let raw
      try { raw = await body(req) }
      catch { failure(res, 400, 'Invalid local Hearth chat JSON', 'hearth_invalid_request'); return }
      const adaptive = req.headers['x-phoenix-local-adaptive-output'] === '1'
      let wire, tokens = [], visual = false
      try {
        if (samplingDefaults && raw && typeof raw === 'object' && !Array.isArray(raw)) raw = { ...samplingDefaults, ...raw }
        const probe = liveWire(raw, context, 1, true, vision)
        const imageIndex = probe.messages.findIndex(message => Array.isArray(message.content)
          && message.content.some(part => part.type === 'image_url'))
        visual = imageIndex >= 0
        // Only compare the text before the first image. The native projector
        // owns media tokens. Never export image state as a text checkpoint.
        if (visual) probe.messages = probe.messages.slice(0, imageIndex).concat({ role: 'user', content: '' })
        // Evaluate the template with one reserved output token, not the
        // adapter's approximate maximum. The actual wire is fitted afterwards.
        const exact = await template(server, { ...probe, max_tokens: 1 }, tokens, requestSignal)
        wire = liveWire(raw, context, exact.count, adaptive, vision)
        if (tokens.length !== exact.count || !tokens.every(token => Number.isSafeInteger(token) && token >= 0)) {
          throw new Error('Unverified native token sequence')
        }
        // Preserve warm legacy layouts. Compare both with native token IDs.
        if (!visual && runtimeIdentity) {
          const layouts = [{ prefix, nSaved }, ...turns.entries]
          if (resident) layouts.push({ prefix: resident, nSaved: resident.length })
          const overlap = candidate => selectLiveCheckpoint(candidate, layouts)?.common ?? 0
          const previous = overlap(tokens)
          const rotated = previous < Math.min(8192, tokens.length / 2) && profileTail(raw)
          if (rotated) {
            try {
              const alternative = []
              const measure = await template(server, { ...liveWire(rotated, context, 1, true, vision), max_tokens: 1 },
                alternative, requestSignal)
              if (measure.count === alternative.length && alternative.length > 0
                && alternative.every(n => Number.isSafeInteger(n) && n >= 0)
                && (overlap(alternative) >= previous || previous < 1024)) {
                wire = liveWire(rotated, context, measure.count, adaptive, vision)
                tokens = alternative
              }
            } catch { requestSignal.throwIfAborted() }
          }
        }
      } catch {
        failure(res, 400, 'Live Hearth requires the complete compatible native text request and sufficient context', 'hearth_incompatible_request')
        return
      }
      requestSignal.throwIfAborted()
      // A cancelled request can leave native inference running briefly.
      // Never restore over a busy native slot.
      await slotReleased
      // A direct continuation only needs the resident slot. For a branch,
      // let disk verification and pruning finish before choosing a file.
      const continuation = resident && resident.every((token, i) => token === tokens[i])
      if (!continuation) await saving
      requestSignal.throwIfAborted()
      await awaitNativeIdle(() => call(server, '/slots', undefined, requestSignal), requestSignal)
      const candidates = continuation ? [] : [{ filename, nSaved, prefix, bytes: baseBytes }, ...turns.entries.map(entry => ({ ...entry, fromDisk: true }))]
      // Only the native runtime may match the generated suffix. Never infer
      // token IDs from decoded text or restore partial recurrent state as exact.
      if (resident) {
        candidates.unshift({ prefix: resident, nSaved: restoredResident ? latest.nSaved : resident.length, resident: true, fromDisk: restoredResident })
      }
      resident = undefined
      restoredResident = false
      let selected = selectRestartCheckpoint(tokens, candidates)
      while (!selected.resident && selected.common && selected.filename !== filename && !await turns.valid(selected)) {
        candidates.splice(candidates.findIndex(entry => entry.filename === selected.filename), 1)
        selected = selectRestartCheckpoint(tokens, candidates)
      }
      const clearNative = async () => {
        requestSignal.throwIfAborted()
        const erased = await call(server, '/slots/0?action=erase', {}, requestSignal)
        if (!Number.isSafeInteger(erased?.n_erased) || erased.n_erased < 0) {
          throw new Error('Native slot erase not verified')
        }
      }
      let restoredTokens = 0, prepared = 0, extensionMs = 0, initialCache = null
      let recovery = selected.exact ? 'exact' : selected.common > 0 ? 'native-rollback' : 'cold'
      if (selected.resident && selected.common > 0) {
        prepared = selected.common
        recovery = selected.exact ? 'resident' : 'native-rollback'
      } else if (selected.common > 0) {
        try {
          const restored = await call(server, '/slots/0?action=restore', { filename: selected.filename }, requestSignal)
          if (restored?.n_restored !== selected.nSaved || !positive(restored.n_read)
            || (selected.bytes !== undefined && restored.n_read !== selected.bytes)) {
            throw new Error('Incomplete native restore')
          }
          restoredTokens = restored.n_restored
          prepared = selected.common
        } catch {
          // A bad checkpoint is not a reason to reject a valid chat.
          // Never use a partially restored slot without explicit native erase.
          await clearNative()
          recovery = 'cold'
        }
      } else {
        await clearNative()
      }
      requestSignal.throwIfAborted()
      const restoreWallMs = performance.now() - started
      currentPass = { inputTokens: tokens.length, matchingTokens: selected.common, restoredTokens,
        recovery, baseMatches: matchesLivePrefix(tokens, prefix), processed: 0 }
      const progress = count => {
        inactive.refresh()
        currentPass.processed = count
        if (wire.stream !== true) return
        if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store',
          'x-phoenix-local-backend': 'hearth-native' })
        res.write(': native prefix ' + count + '/' + tokens.length + '\n\n')
      }
      // Forward only measured advances. A stalled runner or an idle slot
      // must not keep a dead request alive. SSE comments carry no user text.
      let probing = false, previous = -1, task, betweenEvents = true
      if (wire.stream === true) sampling = setInterval(async () => {
        if (probing || requestSignal.aborted || !sampling || res.writableNeedDrain) return
        probing = true
        try {
          const [slot] = await call(server, '/slots', undefined, requestSignal)
          if (!sampling || !betweenEvents || requestSignal.aborted || slot?.id !== 0 || !slot.is_processing) return
          const count = slot.n_prompt_tokens_processed
          if (!Number.isSafeInteger(count) || count <= 0 || count > context) return
          if (task !== slot.id_task) { previous = -1; task = slot.id_task }
          if (count <= previous) return
          previous = count
          inactive.refresh()
          const cached = slot.n_prompt_tokens_cache
          progress(Number.isSafeInteger(cached) && cached >= 0 && cached + count <= tokens.length
            ? cached + count : count)
        } catch { /* missing telemetry is not progress */ } finally { probing = false }
      }, 10_000)
      // Recurrent rollback is owned by llama-server. Verify its actual token
      // accounting before treating a newly prepared prefix as reusable.
      // Do not compare against the original snapshot length after a mismatch.
      const resumesGenerated = selected.nSaved > selected.prefix.length && matchesLivePrefix(tokens, selected.prefix)
      // Small deltas fit one native batch. Pass the complete prompt directly
      // so the native engine can roll back and decode without a second prefill.
      if (!visual && !resumesGenerated && tokens.length - prepared > 512 && (recovery === 'native-rollback'
        || (!selected.resident && wire.stream === true))) {
        // A clean cold slot can also build a new continuation so a changed
        // deployment does not force a cold prompt on every later request.
        if (recovery === 'cold') progress(0)
        try {
          const extended = await extendPrefix(tokens, prepared,
            body => call(server, '/completion', body, requestSignal), progress, recovery === 'native-rollback')
          prepared = extended.count
          extensionMs = extended.ms
          initialCache = extended.initialCache
          // Persist once, after streaming. Saving a second multi-GB slot here
          // delays the first token and evicts usable conversation checkpoints.
        } catch {
          // Only before generation: do not replay user-visible responses or
          // tool calls. Retry on the same model from a clean native slot.
          await clearNative()
          restoredTokens = 0
          prepared = 0
          recovery = 'cold'
          progress(0)
        }
      }
      // Short or cold prompts go directly to the native engine with every
      // original message/schema. For a partial match the native tokenizer
      // and slot cache own the rollback; no incompatible state is asserted.
      if (recovery === 'cold' && prepared === 0) wire = { ...wire, cache_prompt: false }
      log({ phase: 'hearth-live-recovery', recovery, matchingTokens: selected.common, restoredTokens, preparedTokens: prepared })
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
      let verifiedInput = false
      let measuredInput = null, generatedTokens = null, decodeTokensPerSecond = null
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
          if (Number.isSafeInteger(packet?.timings?.cache_n)) {
            cache = packet.timings.cache_n
            if (cache >= 0 && Number.isSafeInteger(packet.timings.prompt_n) && packet.timings.prompt_n >= 0) {
              measuredInput = cache + packet.timings.prompt_n
            }
            verifiedInput = Number.isSafeInteger(packet.timings.prompt_n)
              && cache >= 0 && packet.timings.prompt_n >= 0 && cache + packet.timings.prompt_n === tokens.length
          }
          if (Number.isSafeInteger(packet?.timings?.predicted_n)) generatedTokens = packet.timings.predicted_n
          if (Number.isFinite(packet?.timings?.predicted_per_second)) decodeTokensPerSecond = packet.timings.predicted_per_second
          if (typeof packet?.timings?.prompt_ms === 'number' && Number.isFinite(packet.timings.prompt_ms)) prefillMs = packet.timings.prompt_ms
        } catch { /* SSE comments / terminal marker / partial packets are not evidence */ }
      }
      const adjustUsage = wire.stream === true && initialCache !== null
      const reader = upstream.body.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          inactive.refresh()
          pending += decoder.decode(value, { stream: true })
          // Never splice a progress comment into a partial upstream SSE frame.
          betweenEvents = pending.endsWith('\n\n') || pending.endsWith('\r\n\r\n')
          const lines = pending.split('\n')
          pending = lines.pop() ?? ''
          for (const line of lines) observe(line.trim())
          if (sampling && (firstVisibleMs !== null || firstReasoningMs !== null || firstToolMs !== null)) {
            clearInterval(sampling)
            sampling = undefined
          }
          let chunk = Buffer.from(value)
          if (adjustUsage) {
            chunk = Buffer.from(lines.map(line => accountPrefixUsage(line, initialCache) + '\n').join(''))
            if (pending.length > MAX_BODY) {
              chunk = Buffer.concat([chunk, Buffer.from(pending)])
              pending = ''
            }
          } else if (pending.length > MAX_BODY) pending = ''
          if (chunk.length && !res.write(chunk)) await once(res, 'drain', { signal: requestSignal })
        }
        pending += decoder.decode()
        if (pending.trim()) observe(pending.trim())
        if (adjustUsage && pending) res.write(accountPrefixUsage(pending, initialCache))
      } finally { reader.releaseLock() }
      lastPass = { prefixTokens: prefix.length, restoredTokens, preparedTokens: prepared,
        recovery, matchingTokens: selected.common, initialCache, extensionMs, inputTokens: measuredInput ?? tokens.length, cachedTokens: initialCache === null || cache === null ? cache : Math.min(cache, initialCache),
        generatedTokens, decodeTokensPerSecond,
        restoreAndTemplateMs: Math.round(restoreWallMs), prefillMs,
        firstReasoningMs: firstReasoningMs === null ? null : Math.round(firstReasoningMs),
        firstToolMs: firstToolMs === null ? null : Math.round(firstToolMs),
        firstVisibleMs: firstVisibleMs === null ? null : Math.round(firstVisibleMs),
        reuseVerified: prepared > 0 && cache !== null && cache >= Math.floor((prepared - 1) * 0.95),
        wallMs: Math.round(performance.now() - started) }
      // A cache miss is a performance observation, not a broken session.
      log({ phase: 'hearth-live-pass', ...lastPass })
      res.end()
      if (!visual && verifiedInput && !signal.aborted) {
        resident = tokens
        // A finished stream is never delayed by disk hashing. Serialize the
        // next slot operation with this write, including after tool calls.
        const release = Promise.withResolvers()
        slotReleased = release.promise
        const opening = !wire.messages.some(message => message.role === 'assistant')
        saving = saving.then(() => turns.save(tokens, name => call(server, '/slots/0?action=save',
          { filename: name }, signal).finally(release.resolve), true, opening))
          .catch(() => log({ phase: 'hearth-turn-save-unavailable' })).finally(release.resolve)
      }
    } catch {
      if (res.headersSent) res.destroy()
      else failure(res, 503, 'Hearth live native request failed or was cancelled', 'hearth_live_failed')
    } finally {
      clearInterval(sampling)
      sampling = undefined
      clearTimeout(inactive)
      res.off('close', onClose)
      currentPass = null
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
    await saving
    if (published) await rm(configPath, { force: true })
  }
}
