import { test } from 'node:test'
import assert from 'node:assert/strict'
import { replayRequest, measureChat, qualify } from './phoenix-cognitive-snapshot.mjs'

const original = { model: 'bonsai-2:4b', stream: true, max_tokens: 2048,
  messages: [{ role: 'system', content: 'Complete PHOENIX cognition.' }, { role: 'user', content: 'Hola' }],
  tools: [{ type: 'function', function: { name: 'tool_search', parameters: { type: 'object' } } }] }

test('keeps actual input messages and tool definitions intact', () => {
  const snapshot = JSON.stringify(original)
  const replay = replayRequest(original)
  assert.deepEqual(replay.messages, original.messages)
  assert.deepEqual(replay.tools, original.tools)
  assert.equal(replay.max_tokens, 32)
  assert.equal(replay.cache_prompt, true)
  assert.equal(JSON.stringify(original), snapshot)
  assert.throws(() => replayRequest({ messages: [{ role: 'user', content: 'Hola' }] }), /system instructions/)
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
