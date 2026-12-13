import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { desktopPrefix, nativeCommonPrefix, persistentPrefixId, verifyPrefixEvaluation, verifyZeroGeneration, verifyPrefixReuse, preparePersistentPrefix } from './phoenix-cognitive-aot.mjs'

test('native prefix and model configuration bind persistent identity', () => {
  assert.deepEqual(nativeCommonPrefix([1,2,3,4], [1,2,3,5]), [1,2,3])
  assert.throws(() => nativeCommonPrefix([1,-1], [1,2]))
  assert.notEqual(persistentPrefixId({ model: 'a' }, [1,2]), persistentPrefixId({ model: 'b' }, [1,2]))
  assert.notEqual(persistentPrefixId({ model: 'a' }, [1,2]), persistentPrefixId({ model: 'a' }, [1,3]))
})

test('native zero-generation and reuse evidence must be complete', () => {
  const result = { truncated: false, tokens_predicted: 0, tokens_evaluated: 100, timings: { prompt_ms: 123 } }
  assert.equal(verifyZeroGeneration(result, 100), 123)
  const sampled = { ...result, tokens_predicted: 1, timings: { prompt_n: 100, cache_n: 0, predicted_n: 1, prompt_ms: 123 } }
  assert.equal(verifyPrefixEvaluation(sampled, 100), 123)
  assert.throws(() => verifyPrefixEvaluation({ ...sampled, tokens_predicted: 2 }, 100))
  assert.throws(() => verifyPrefixEvaluation({ ...sampled, truncated: true }, 100))
  for (const changes of [{ truncated: true }, { tokens_predicted: 1 }, { tokens_evaluated: 99 }]) {
    assert.throws(() => verifyZeroGeneration({ ...result, ...changes }, 100))
  }
  assert.equal(verifyPrefixReuse({ promptTokens: 101, cached: 99 }, 100, 101), true)
  assert.equal(verifyPrefixReuse({ promptTokens: 101, cached: 0 }, 100, 101), false)
  assert.equal(verifyPrefixReuse({ promptTokens: 46588, cached: 40000 }, 40000, 46588, true), true)
  assert.equal(verifyPrefixReuse({ promptTokens: 46588, cached: 20000 }, 40000, 46588, true), false)
  assert.equal(verifyPrefixReuse({ promptTokens: 101, cached: 20 }, 20, 101), false)
})

test('build once, restart, and reuse across invocations without another prefill', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'phx-aot-test-'))
  let prefills = 0
  let starts = 0
  let active = false
  const prefix = Array.from({ length: 100 }, (_, i) => i)
  const hashFile = async file => createHash('sha256').update(await readFile(file)).digest('hex')
  const deps = {
    slotDir: dir, runtimeIdentity: { model: 'test', context: 1024 },
    input: 'a', nextInput: 'b',
    start: async () => { assert.equal(active, false); active = true; return ++starts },
    stop: async () => { active = false },
    template: async (_server, wire, sink) => {
      sink.push(...prefix, wire === 'a' ? 101 : 102)
      return { count: 101, tokenSha256: wire }
    },
    chat: async () => ({ promptTokens: 101, cached: 99, prefillMs: 10 }),
    call: async (_server, route, body) => {
      assert.equal(active, true)
      if (route === '/completion') {
        prefills++
        assert.equal(body.n_predict, 0)
        assert.deepEqual(body.prompt, prefix)
        return { truncated: false, tokens_predicted: 0, tokens_evaluated: 100, timings: { prompt_ms: 123 } }
      }
      if (route.endsWith('save')) {
        await writeFile(join(dir, body.filename), 'fake-native-state')
        return { n_saved: 100, n_written: 17, timings: { save_ms: 1 } }
      }
      assert.equal(await readFile(join(dir, body.filename), 'utf8'), 'fake-native-state')
      return { n_restored: 100, n_read: 17, timings: { restore_ms: 1 } }
    },
    hashFile, verifyArtifacts: async () => {}, log: () => {},
  }
  try {
    let coldStarted = false
    await preparePersistentPrefix({ ...deps, desktopOnDemand: true,
      serve: async state => { assert.equal(state.nSaved, 0); coldStarted = true },
    })
    assert.equal(coldStarted, true)
    assert.equal(prefills, 0)
    starts = 0
    const first = await preparePersistentPrefix(deps)
    assert.equal(first.hit, false)
    assert.equal(first.reuseVerified, true)
    assert.equal(starts, 2)
    const next = await preparePersistentPrefix(deps)
    assert.equal(next.hit, true)
    assert.equal(next.reuseVerified, true)
    assert.equal(prefills, 1)
    assert.equal(starts, 3)
    let ready = false
    const resumed = await preparePersistentPrefix({ ...deps,
      chat: async () => { throw new Error('Must not replay private turns on desktop restart') },
      serve: async state => { assert.deepEqual(state.prefix, prefix); ready = true },
    })
    assert.equal(ready, true)
    assert.equal(resumed.hit, true)
    assert.equal(resumed.measured, null)
    await preparePersistentPrefix({ ...deps, desktopOnDemand: true,
      call: async () => assert.fail('must not load the base before selecting the latest turn'),
      serve: async state => {
        assert.equal(state.baseBytes, 17)
        assert.deepEqual(state.prefix, prefix)
      },
    })
    await writeFile(join(dir, 'aot-' + first.cacheId + '.bin'), 'corrupt-native-state')
    await assert.rejects(preparePersistentPrefix(deps), /integrity mismatch/)
    assert.equal(prefills, 1)
    ready = false
    const recovered = await preparePersistentPrefix({ ...deps,
      serve: async state => { assert.deepEqual(state.prefix, prefix); ready = true },
    })
    assert.equal(ready, true)
    assert.equal(recovered.hit, false)
    assert.equal(prefills, 2)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('desktop cache does not bind to coincidentally shared session ID digits', () => {
  const shared = Array.from({ length: 36997 }, (_, i) => i)
  const stable = desktopPrefix(shared)
  assert.ok(stable.length < 36996)
  assert.deepEqual(stable, shared.slice(0, stable.length))
})

test('supervised first use verifies the runner without saved chat captures', async t => {
  const slotDir = await mkdtemp(join(tmpdir(), 'live-first-'))
  t.after(() => rm(slotDir, { recursive: true, force: true }))
  const events = []
  const result = await preparePersistentPrefix({ slotDir, runtimeIdentity: { kv: 'q8_0' },
    desktopOnDemand: true, start: async () => ({ port: 1 }), stop: async () => events.push('stop'),
    verifyArtifacts: async () => events.push('verify'), log() {},
    serve: async state => { assert.equal(state.nSaved, 0); assert.equal(state.onDemand, true); events.push('serve') } })
  assert.equal(result.hit, false)
  assert.deepEqual(events, ['verify','serve','stop'])
})
