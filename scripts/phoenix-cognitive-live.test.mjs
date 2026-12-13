import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { accountPrefixUsage, profileTail, awaitNativeIdle, extendPrefix, liveWire, matchesLivePrefix, selectLiveCheckpoint, selectRestartCheckpoint, servePersistentPrefix } from './phoenix-cognitive-live.mjs'

test('SSE reports reuse before extension and preserves generated text', () => {
  const line = 'data: {"usage":{"prompt_tokens_details":{"cached_tokens":36661}},"choices":[]}'
  assert.equal(accountPrefixUsage(line, 35581), line.replace('36661', '35581'))
  assert.equal(accountPrefixUsage(line, 0), line.replace('36661', '0'))
  assert.equal(accountPrefixUsage(line, 37000), line)
  for (const part of ['data: [DONE]', 'data: {"choices":[{"delta":{"content":"á"}}]}', 'data: {']) {
    assert.equal(accountPrefixUsage(part, 0), part)
  }
})

test('restored recurrent turns cannot outrank a verified base on a branch without rewind evidence', () => {
  const base = { prefix: [1, 2], nSaved: 2 }
  const prompt = Array.from({ length: 37000 }, (_, i) => i)
  const old = { prefix: [...prompt.slice(0, 35888), 9], nSaved: 38500, fromDisk: true }
  const recent = { prefix: [...prompt.slice(0, 35871), 9], nSaved: 36669, fromDisk: true }
  assert.equal(selectRestartCheckpoint(prompt, [old, recent]).nSaved, 36669)
  const turn = { prefix: [1, 2, 3, 4], nSaved: 6, fromDisk: true }
  assert.equal(selectRestartCheckpoint([1, 2, 3, 5], [turn, base]).common, 2)
  assert.equal(selectRestartCheckpoint([1, 2, 3, 4, 5], [turn, base]).common, 4)
  assert.equal(selectRestartCheckpoint([1, 2, 3, 5], [{ ...turn, fromDisk: false }, base]).common, 3)
  assert.equal(selectRestartCheckpoint([1, 2, 3, 5], [turn]).common, 3)
  assert.equal(selectRestartCheckpoint([1, 9], [turn, base]).nSaved, 2)
})

test('visual input needs a confirmed projector and accepts only inlined image data', () => {
  const image = url => ({ model: 'phoenix-local', messages: [
    { role: 'user', content: [{ type: 'image_url', image_url: { url } }] },
  ] })
  const png = image('data:image/png;base64,iVBORw0KGgo=')
  assert.throws(() => liveWire(png, 4096, 50, true))
  assert.throws(() => liveWire(image('https://example.invalid/image'), 4096, 50, true, true))
  assert.throws(() => liveWire(image('data:image/png;base64,YWJj'), 4096, 50, true, true))
  assert.deepEqual(liveWire(png, 4096, 50, true, true).messages, png.messages)
})

test('live request preserves instructions, history and tools; validates native input', () => {
  const wire = { model: 'phoenix-local', messages: [{ role: 'system', content: 'complete instruction' },
    { role: 'user', content: 'Hello' }], tools: [{ type: 'function', function: { name: 'tool' } }],
    stream: true, temperature: 0.3, max_tokens: 50 }
  assert.throws(() => liveWire({ ...wire, messages: [{ role: 'user', content: 'Describe', images: ['image'] }] }, 4096, 4000, true))
  const next = liveWire(wire, 4096, 4000, true)
  assert.equal(next.max_tokens, 95)
  assert.deepEqual(next.messages, wire.messages)
  assert.deepEqual(next.tools, wire.tools)
  assert.equal(next.temperature, wire.temperature)
  assert.equal(liveWire(wire, 4096, 4000, false).max_tokens, 50)
  assert.throws(() => liveWire(wire, 4096, 4095, true))
  assert.throws(() => liveWire({ ...wire, max_tokens: 96 }, 4096, 4000, false))
  assert.throws(() => liveWire({ ...wire, model: 'other' }, 4096, 4000, true))
  assert.throws(() => liveWire({ ...wire, messages: [{ role: 'user', content: [{ type: 'image_url' }] }] }, 4096, 4000, true))
  assert.equal(matchesLivePrefix([1,2,3], [1,2]), true)
  assert.equal(matchesLivePrefix([1,3,2], [1,2]), false)
  assert.equal(matchesLivePrefix([1,2], [1,2]), false)
})

test('authenticated real HTTP chat recovers changed prefix and preserves complete request', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-hearth-live-'))
  const abort = new AbortController()
  let parks = 0, wakes = 0
  let received, restores = 0, erases = 0, service
  const native = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer native-key')
    const parts = []
    for await (const chunk of req) parts.push(chunk)
    received = JSON.parse(Buffer.concat(parts).toString())
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: 'thinking' } }] }) + '\n\n')
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0 }] } }] }) + '\n\n')
    res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'hola' } }], timings: { cache_n: received.messages[0].content === 'original' ? 2 : 0, prompt_ms: 1 } }) + '\n\ndata: [DONE]\n\n')
  })
  native.listen(0, '127.0.0.1')
  await once(native, 'listening')
  try {
    service = servePersistentPrefix({ server: { port: native.address().port }, root,
      park: async () => { parks++ }, wake: async () => { wakes++; return { port: native.address().port } },
      prefix: [1,2], filename: 'snapshot.bin', nSaved: 2, context: 4096, modelTag: 'test:latest',
      template: async (_server, wire, tokens) => {
        tokens.push(wire.messages[0].content === 'unrelated' ? 7 : 1, wire.messages[0].content === 'original' ? 2 : 9, 3)
        return { count: 3 }
      },
      call: async (_server, route) => {
        if (route === '/slots') return [{ id: 0, is_processing: false }]
        if (route === '/slots/0?action=erase') { erases++; return { n_erased: 2 } }
        assert.equal(route, '/slots/0?action=restore')
        restores++
        return { n_restored: 2, n_read: 10 }
      }, nativeKey: 'native-key', signal: abort.signal, log: () => {} })
    // Attach rejection handling immediately; cleanup still observes the result.
    service.catch(() => {})
    let config
    for (let i = 0; i < 100; i++) {
      try { config = JSON.parse(await readFile(join(root, 'hearth-live.json'), 'utf8')); break }
      catch { await delay(10) }
    }
    assert.ok(config)
    const base = 'http://127.0.0.1:' + config.port
    const auth = { authorization: 'Bearer ' + config.key, 'content-type': 'application/json' }
    assert.equal((await fetch(base + '/health')).status, 401)
    const health = await fetch(base + '/health', { headers: auth })
    assert.equal((await health.json()).ready, true)
    const request = { model: 'phoenix-local', stream: true, messages: [{ role: 'system', content: 'original' },
      { role: 'user', content: 'hello' }], max_tokens: 25, tools: [{ type: 'function', function: { name: 'tool' } }] }
    const send = value => fetch(base + '/v1/chat/completions', { method: 'POST', headers: auth, body: JSON.stringify(value) })
    const changedRequest = { ...request, messages: [{ role: 'system', content: 'changed' }, ...request.messages.slice(1)] }
    assert.equal((await fetch(base + '/park', { method: 'POST' })).status, 401)
    for (let i = 0; i < 2; i++) {
      assert.equal((await fetch(base + '/park', { method: 'POST', headers: auth })).status, 200)
    }
    assert.equal(parks, 1)
    assert.equal(wakes, 0)
    const changed = await send(changedRequest)
    assert.equal(wakes, 1)
    assert.equal(changed.status, 200)
    assert.match(await changed.text(), /hola/)
    assert.deepEqual(received.messages, changedRequest.messages)
    assert.deepEqual(received.tools, request.tools)
    assert.equal(restores, 1)
    const recovered = await (await fetch(base + '/health', { headers: auth })).json()
    assert.equal(recovered.lastPass.recovery, 'native-rollback')
    assert.equal(recovered.lastPass.matchingTokens, 1)
    assert.equal(recovered.ready, true)
    const unrelatedRequest = { ...request, messages: [{ role: 'system', content: 'unrelated' }, ...request.messages.slice(1)] }
    const unrelated = await send(unrelatedRequest)
    assert.equal(unrelated.status, 200)
    assert.match(await unrelated.text(), /hola/)
    assert.equal(erases, 1)
    assert.equal(received.cache_prompt, false)
    assert.deepEqual(received.messages, unrelatedRequest.messages)
    const accepted = await send(request)
    assert.equal(accepted.status, 200)
    assert.match(await accepted.text(), /hola/)
    assert.equal(restores, 2)
    assert.deepEqual(received.messages, request.messages)
    assert.deepEqual(received.tools, request.tools)
    assert.equal(received.max_tokens, 25)
    const pass = await (await fetch(base + '/health', { headers: auth })).json()
    assert.equal(pass.lastPass.cachedTokens, 2)
    assert.equal(typeof pass.lastPass.firstReasoningMs, 'number')
    assert.ok(pass.lastPass.firstReasoningMs <= pass.lastPass.firstToolMs)
    assert.ok(pass.lastPass.firstToolMs <= pass.lastPass.firstVisibleMs)
    assert.equal(pass.lastPass.reuseVerified, true)
  } finally {
    abort.abort()
    try { await service }
    finally {
      native.closeAllConnections()
      await new Promise(resolve => native.close(resolve))
      await rm(root, { recursive: true, force: true })
    }
  }
})

test('desktop extends restored token IDs in order without evaluating an assistant reply', async () => {
  const tokens = Array.from({ length: 43000 }, (_, i) => i)
  const seen = []
  let cached = 37000
  const evaluate = async body => {
    assert.deepEqual(body.prompt, tokens.slice(0, body.prompt.length))
    assert.equal(body.n_predict, 0)
    const count = body.prompt.length
    const timings = { cache_n: cached, prompt_n: count - cached, prompt_ms: 2 }
    cached = count
    return { tokens_predicted: 1, truncated: false, tokens_evaluated: count, timings }
  }
  const result = await extendPrefix(tokens, cached, evaluate, n => seen.push(n))
  assert.equal(result.count, 42984)
  assert.equal(seen.at(-1), result.count)
  assert.ok(seen.length > 1)
  await assert.rejects(extendPrefix(tokens, 37000, async body => {
    const out = await evaluate(body)
    out.timings.cache_n = 0
    return out
  }, () => {}), /reuse/)
})

test('selects the longest actual overlap, respecting saved count and exact matches', () => {
  const base = { prefix: [1, 2, 3], nSaved: 3, filename: 'base' }
  const recent = { prefix: [1, 2, 3, 4, 5], nSaved: 5, filename: 'recent' }
  assert.equal(selectLiveCheckpoint([1, 2, 3, 4, 9, 6], [recent, base]).filename, 'recent')
  assert.equal(selectLiveCheckpoint([1, 2, 3, 4, 9, 6], [recent, base]).common, 4)
  assert.equal(selectLiveCheckpoint([1, 2, 3, 9], [recent, base]).filename, 'base')
  assert.equal(selectLiveCheckpoint([1, 2, 9], [recent, base]).common, 2)
  assert.equal(selectLiveCheckpoint([9, 8], [base]).common, 0)
  assert.equal(selectLiveCheckpoint([1, 2, 3, 4], [{ ...base, nSaved: 2 }]).common, 2)
})

test('native rollback may reuse fewer tokens but never more than the common prefix', async () => {
  const tokens = Array.from({ length: 2400 }, (_, i) => i)
  let cached = 700
  const evaluate = async body => {
    assert.deepEqual(body.prompt, tokens.slice(0, body.prompt.length))
    const count = body.prompt.length
    const timings = { cache_n: cached, prompt_n: count - cached, prompt_ms: 2 }
    cached = count
    return { tokens_predicted: 0, truncated: false, tokens_evaluated: count, timings }
  }
  const result = await extendPrefix(tokens, 1000, evaluate, () => {}, true)
  assert.equal(result.initialCache, 700)
  assert.equal(result.count, 2384)
  await assert.rejects(extendPrefix(tokens, 1000, async body => ({
    tokens_predicted: 0, truncated: false, tokens_evaluated: body.prompt.length,
    timings: { cache_n: 1001, prompt_n: body.prompt.length - 1001, prompt_ms: 2 },
  }), () => {}, true), /reuse/)
})

test('cancelled native generation drains before slot reuse and abort stops waiting', async () => {
  let polls = 0
  const signal = new AbortController().signal
  await awaitNativeIdle(async () => [{ id: 0, is_processing: ++polls < 3 }], signal)
  assert.equal(polls, 3)
  for (const slots of [[], [{ id: 0 }], [{ id: 1, is_processing: false }], [{ id: 0, is_processing: 'false' }]]) {
    await assert.rejects(awaitNativeIdle(async () => slots, signal), /Unverified/)
  }
  const controller = new AbortController()
  const waiting = awaitNativeIdle(async () => [{ id: 0, is_processing: true }], controller.signal)
  controller.abort()
  await assert.rejects(waiting, { name: 'AbortError' })
})

test('profile changes preserve the stable system prefix and never move human text', () => {
  const input = name => ({ messages: [
    { role: 'system', content: 'Boundary\n<phoenix_human_presence>\nAssistant name: ' + name
      + '\nAssistant gender presentation: neutral\nTreat this persisted identity as authoritative.'
      + '\nBe warm, natural, socially aware, kind.\n</phoenix_human_presence>\nTools and policy' },
    { role: 'user', content: 'Private user input' },
  ] })
  const a = input('Alpha'), b = input('Beta')
  const split = profileTail(a)
  assert.equal(split.messages[1], a.messages[1])
  assert.equal(split.messages[0].content.split('Alpha')[0], profileTail(b).messages[0].content.split('Beta')[0])
  assert.ok(split.messages[0].content.indexOf('Tools and policy') < split.messages[0].content.indexOf('Alpha'))
  assert.deepEqual(split.messages[0].content.split('\n').sort(), a.messages[0].content.split('\n').sort())
  assert.equal(profileTail(split), undefined)
  assert.equal(profileTail({ messages: [{ ...a.messages[0], role: 'user' }] }), undefined)
})
