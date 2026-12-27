import { test } from 'node:test'
import assert from 'node:assert/strict'
import { speculativeTrialArgs, speculativeMetrics, qualifySpeculative, stableToolTemplate, measuredDecodeThreads, stableInstantTemplate, replayRequest, measureChat, qualify, verifyRuntimeContext, snapshotIdentity, commonTokenPrefix, qualifyDifferentTurn } from './phoenix-cognitive-snapshot.mjs'

test('preserves only empty Instant markers on the recognized template', () => {
  const template = String.raw`{%- if loop.index0 > ns.last_query_index %}
            {{- '<|im_start|>' + message.role + '\n<think>\n' + reasoning_content + '\n</think>\n\n' + content }}
        {%- else %}
            {{- '<|im_start|>' + message.role + '\n' + content }}
        {%- endif %}
    {{- '<think>\n\n</think>\n\n' }}`
  const replay = stableInstantTemplate(template)
  assert.match(replay, /enable_thinking is false and not reasoning_content/)
  assert.equal(replay.split('+ reasoning_content +').length, 2)
  assert.equal(stableInstantTemplate(template.replace('last_query_index', 'other')), undefined)
  assert.equal(stableInstantTemplate(''), undefined)
})

const original = { model: 'bonsai-2:4b', stream: true, max_tokens: 2048,
  messages: [{ role: 'system', content: 'Complete PHOENIX cognition.' }, { role: 'user', content: 'Hola' }],
  tools: [{ type: 'function', function: { name: 'tool_search', parameters: { type: 'object' } } }] }

test('keeps actual input messages and tool definitions intact', () => {
  const snapshot = JSON.stringify(original)
  assert.throws(() => replayRequest({ ...original, messages: [...original.messages,
    { role: 'user', content: 'Describe', images: ['image'] }] }), /text-only/)
  const replay = replayRequest(original)
  assert.deepEqual(replay.messages, original.messages)
  assert.deepEqual(replay.tools, original.tools)
  assert.equal(replay.max_tokens, 32)
  assert.equal(replay.cache_prompt, true)
  assert.equal(JSON.stringify(original), snapshot)
  assert.throws(() => replayRequest({ messages: [{ role: 'user', content: 'Hola' }] }), /system instructions/)
})

test('native capability evidence works independently of model family or context size', () => {
  for (const context of [2048, 32768, 131072, 262144]) {
    const props = { total_slots: 1, default_generation_settings: { n_ctx: context } }
    const models = { data: [{ id: 'phoenix-local', meta: { n_ctx_train: context } }] }
    assert.deepEqual(verifyRuntimeContext(props, models, context), {
      nativeContext: context, actualContext: context, modelAlias: 'phoenix-local',
    })
    assert.throws(() => verifyRuntimeContext(props, models, context * 2), /unverified/)
    assert.throws(() => verifyRuntimeContext(props, { data: [{ id: 'other', meta: { n_ctx_train: context } }] }, context), /unverified/)
    assert.throws(() => verifyRuntimeContext(props, { data: [{ id: 'phoenix-local', meta: { n_ctx_train: context / 2 } }] }, context), /unverified/)
    assert.throws(() => verifyRuntimeContext({ ...props, total_slots: 2 }, models, context), /unverified/)
    assert.throws(() => verifyRuntimeContext(props, { data: [{ id: 'phoenix-local' }] }, context), /unverified/)
  }
})

const response = (cached = 0, content = 'Hola', overrides = {}) => ({
  choices: [{ message: { content }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 77000, completion_tokens: 4 },
  timings: { cache_n: cached, prompt_n: 77000 - cached, prompt_ms: cached > 0 ? 500 : 120000 },
  ...overrides,
})

test('requires real native evidence and rejects truncation or inconsistent counters', () => {
  assert.throws(() => measureChat(response(0, 'Hola', { truncated: true }), 100, 77000, 98304))
  assert.throws(() => measureChat(response(), 100, 76000, 98304))
  assert.throws(() => measureChat(response(0, 'Hola', { timings: { cache_n: 0, prompt_n: 1, prompt_ms: 1 } }), 100, 77000, 98304))
  assert.throws(() => measureChat(response(), 100, 77000, 70000))
})

test('does not accept HTTP success as proof of persistent reuse or equivalent output', () => {
  const cold = measureChat(response(), 120100, 77000, 98304)
  const restored = measureChat(response(76900), 600, 77000, 98304)
  assert.equal(qualify(cold, restored).passed, true)
  assert.equal(qualify(cold, measureChat(response(0), 120100, 77000, 98304)).passed, false)
  assert.equal(qualify(cold, measureChat(response(76900, 'Different'), 600, 77000, 98304)).passed, false)
  assert.equal(qualify(cold, measureChat(response(50000), 600, 77000, 98304)).passed, false)
})

test('composite cache identity changes with every incompatible artifact, runtime or rendered prefix', () => {
  const identity = { artifacts: [{ sha256: 'a', sizeBytes: 100 }, { sha256: 'b', sizeBytes: 200 }],
    executableSha256: 'engine-a', context: 98304, kv: 'f16', flashAttention: 'auto', requestSha256: 'wire-a' }
  const rendered = { tokenSha256: 'tokens-a', promptSha256: 'template-a', count: 77000 }
  const base = snapshotIdentity(identity, rendered)
  assert.match(base, /^[a-f0-9]{64}$/)
  assert.equal(snapshotIdentity(Object.fromEntries(Object.entries(identity).reverse()), rendered), base)
  for (const changes of [{ kv: 'q8_0' }, { context: 131072 }, { executableSha256: 'engine-b' },
    { flashAttention: 'on' }, { requestSha256: 'wire-b' }, { artifacts: [...identity.artifacts].reverse() }]) {
    assert.notEqual(snapshotIdentity({ ...identity, ...changes }, rendered), base)
  }
  assert.notEqual(snapshotIdentity(identity, { ...rendered, tokenSha256: 'tokens-b' }), base)
  assert.notEqual(snapshotIdentity(identity, { ...rendered, promptSha256: 'template-b' }), base)
})

test('different real turns must share a long native prefix and preserve the cold second-turn result', () => {
  assert.equal(commonTokenPrefix([1, 2, 3, 5], [1, 2, 3, 6]), 3)
  assert.equal(commonTokenPrefix([1, 2], [1, 2, 3]), 2)
  assert.equal(commonTokenPrefix([1], [2]), 0)
  const cold = measureChat(response(), 120100, 77000, 98304)
  const warm = measureChat(response(76898), 600, 77000, 98304)
  assert.equal(qualifyDifferentTurn(cold, warm, 76900).passed, true)
  assert.equal(qualifyDifferentTurn(cold, warm, 50000).passed, false)
  assert.equal(qualifyDifferentTurn(cold, measureChat(response(50000), 600, 77000, 98304), 50001).passed, false)
  assert.equal(qualifyDifferentTurn(cold, measureChat(response(0), 120100, 77000, 98304), 76900).passed, false)
  assert.equal(qualifyDifferentTurn(cold, measureChat(response(76898, 'Different'), 600, 77000, 98304), 76900).passed, false)
})

test('decode tuning stays scoped to the measured model, batch plan and available CPUs', () => {
  const profile = { model: 'ollama:test', threads: 8, decodeThreads: 12 }
  assert.equal(measuredDecodeThreads(profile, profile.model, 8, 16), 12)
  assert.equal(measuredDecodeThreads(profile, 'ollama:other', 8, 16), 8)
  assert.equal(measuredDecodeThreads(profile, profile.model, 6, 16), 6)
  assert.equal(measuredDecodeThreads(profile, profile.model, 8, 8), 8)
  for (const decodeThreads of [undefined, 0, 1.5, -1, '12']) {
    assert.equal(measuredDecodeThreads({ ...profile, decodeThreads }, profile.model, 8, 16), 8)
  }
})

test('only split a fully recognized native tool loop and system boundary', () => {
  const loop = String.raw`    {%- for tool in tools %}
        {{- "\n" }}
        {{- tool | tojson }}
    {%- endfor %}`
  const end = String.raw`    {{- '<|im_end|>\n' }}
{%- else %}
    {%- if messages[0].role == 'system' %}`
  for (const unknown of [undefined, '', loop, end, end + loop, loop + loop + end]) {
    assert.equal(stableToolTemplate(unknown), unknown)
  }
  const split = stableToolTemplate(loop + 'SYSTEM' + end)
  assert.ok(split.includes('phoenix.count != 3'))
  assert.ok(split.indexOf('Additional available functions') > split.indexOf('SYSTEM'))
  assert.equal(stableToolTemplate(split), split)
})

test('MTP requires both embedded head metadata and runtime support, not a model name', () => {
  const help = '--spec-type none,draft-mtp,ngram-simple'
  const metadata = { values: { 'general.architecture': 'qwen35', 'qwen35.nextn_predict_layers': 1 } }
  assert.deepEqual(speculativeTrialArgs('mtp', help, metadata), ['--spec-type', 'draft-mtp'])
  assert.deepEqual(speculativeTrialArgs('ngram', help, { values: {} }), ['--spec-type', 'ngram-simple'])
  assert.throws(() => speculativeTrialArgs('mtp', '--spec-type none', metadata), /Runtime lacks/)
  assert.throws(() => speculativeTrialArgs('mtp', help, { values: { 'general.architecture': 'qwen35' } }), /embedded MTP/)
  assert.throws(() => speculativeTrialArgs('mtp', help, { values: { 'general.architecture': 'qwen35', 'qwen35.nextn_predict_layers': 0 } }), /embedded MTP/)
  assert.throws(() => speculativeTrialArgs('other', help, metadata), /Unknown/)
})

test('native decode timings separate prefill and verify actual draft acceptance', () => {
  assert.deepEqual(speculativeMetrics({ predicted_n: 100, predicted_ms: 2000, draft_n: 80, draft_n_accepted: 60 }),
    { predicted: 100, decodeMs: 2000, tokensPerSecond: 50, drafted: 80, accepted: 60, acceptance: 0.75 })
  assert.equal(speculativeMetrics({ predicted_n: 100, predicted_ms: 4000 }).acceptance, null)
  assert.throws(() => speculativeMetrics({ predicted_n: 100, predicted_ms: 0 }), /Invalid/)
  assert.throws(() => speculativeMetrics({ predicted_n: 100, predicted_ms: 2000, draft_n: 8, draft_n_accepted: 9 }), /Invalid/)
  assert.throws(() => speculativeMetrics({ predicted_n: 2, predicted_ms: 2000, draft_n: 8, draft_n_accepted: 3 }), /Invalid/)
  assert.throws(() => speculativeMetrics({ predicted_n: 100 }))
})

test('speculative A/B requires equivalent complete output and positive measured benefit', () => {
  const baseline = { promptTokens: 77000, generated: 100, cached: 0, outputHash: 'equal',
    decode: speculativeMetrics({ predicted_n: 100, predicted_ms: 4000 }) }
  const candidate = { ...baseline, decode: speculativeMetrics({ predicted_n: 100, predicted_ms: 2000, draft_n: 80, draft_n_accepted: 60 }) }
  assert.deepEqual(qualifySpeculative(baseline, candidate), { speedup: 2, sameOutput: true, samePrompt: true, passed: true })
  for (const bad of [{ outputHash: 'different' }, { promptTokens: 4000 }, { cached: 4000 },
    { generated: 99 }, { decode: { ...candidate.decode, accepted: 0 } },
    { decode: { ...candidate.decode, tokensPerSecond: 26 } }, { decode: { ...candidate.decode, predicted: 99 } }]) {
    assert.equal(qualifySpeculative(baseline, { ...candidate, ...bad }).passed, false)
  }
  assert.equal(qualifySpeculative({ ...baseline, decode: { ...baseline.decode, drafted: 1 } }, candidate).passed, false)
  assert.equal(qualifySpeculative({ ...baseline, decode: { ...baseline.decode, predicted: 10 } }, candidate).passed, false)
})
