import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspectPrompt, comparePrompts } from './phoenix-prompt-size.mjs'

const capture = (session, text) => ({
  model: 'phoenix-local',
  messages: [
    { role: 'system', content: 'Stable private instruction; session ' + session },
    { role: 'user', content: text },
  ],
  tools: [{ type: 'function', function: { name: 'example', parameters: {} } }],
})
test('audits actual request components without exposing private content', () => {
  const a = capture('A', 'private greeting')
  const report = inspectPrompt(a)
  assert.equal(report.messageCount, 2)
  assert.equal(report.toolCount, 1)
  assert.ok(report.systemBytes > 0)
  assert.ok(report.historyBytes > 0)
  assert.equal(report.estimateOnly, true)
  assert.doesNotMatch(JSON.stringify(report), /private|greeting|example/)
})
test('distinguishes stable schema from changed system and history', () => {
  const a = capture('A', 'hello'), b = capture('B', 'hello again')
  const comparison = comparePrompts(a, b)
  assert.ok(comparison.system.commonPrefixBytes < comparison.system.beforeBytes)
  assert.equal(comparison.tools.commonPrefixBytes, comparison.tools.beforeBytes)
  assert.equal(comparison.nativeCacheHitVerified, false)
  assert.throws(() => inspectPrompt({ messages: [{ role: 'unknown' }] }))
})
