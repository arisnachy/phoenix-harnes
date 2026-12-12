import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { extendPrefix, liveWire, matchesLivePrefix, servePersistentPrefix } from './phoenix-cognitive-live.mjs'

test('live request preserves instructions, history and tools; refuses mismatches', () => {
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

test('authenticated real HTTP chat restores matching prefix and rejects changed prefix', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-hearth-live-'))
  const abort = new AbortController()
  let received, restores = 0, service
  const native = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer native-key')
    const parts = []
    for await (const chunk of req) parts.push(chunk)
    received = JSON.parse(Buffer.concat(parts).toString())
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: 'thinking' } }] }) + '\n\n')
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0 }] } }] }) + '\n\n')
    res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'hola' } }], timings: { cache_n: 2, prompt_ms: 1 } }) + '\n\ndata: [DONE]\n\n')
  })
  native.listen(0, '127.0.0.1')
  await once(native, 'listening')
  try {
    service = servePersistentPrefix({ server: { port: native.address().port }, root,
      prefix: [1,2], filename: 'snapshot.bin', nSaved: 2, context: 4096, modelTag: 'test:latest',
      template: async (_server, wire, tokens) => {
        tokens.push(1, wire.messages[0].content === 'original' ? 2 : 9, 3)
        return { count: 3 }
      },
      call: async (_server, route) => {
        if (route === '/slots') return [{ id: 0, is_processing: false }]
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
    const changed = await send({ ...request, messages: [{ role: 'system', content: 'changed' }] })
    assert.equal(changed.status, 409)
    assert.equal(restores, 0)
    const accepted = await send(request)
    assert.equal(accepted.status, 200)
    assert.match(await accepted.text(), /hola/)
    assert.equal(restores, 1)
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
