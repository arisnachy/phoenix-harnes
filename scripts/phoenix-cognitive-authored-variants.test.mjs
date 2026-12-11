import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AUTHORED_RULES, compileKnownBlocks } from './phoenix-cognitive-authored-variants.mjs'

test('known authored variants reduce characters and preserve other wire fields', () => {
  const original = { messages: [{ role: 'system', content: 'Other policy.\n\n' + AUTHORED_RULES.map(r => r.source).join('\n\n') }, { role: 'user', content: AUTHORED_RULES[0].source }], tools: [{ name: 'test' }] }
  const before = structuredClone(original)
  const result = compileKnownBlocks(original)
  assert.equal(result.applied.length, AUTHORED_RULES.length)
  assert.ok(result.candidateChars < result.originalChars)
  assert.ok(result.request.messages[0].content.startsWith('Other policy.'))
  for (const rule of AUTHORED_RULES) assert.ok(result.request.messages[0].content.includes(rule.candidate))
  assert.deepEqual(result.request.messages[1], before.messages[1])
  assert.deepEqual(result.request.tools, before.tools)
  assert.deepEqual(original, before)
})

test('unrecognized or ambiguous source stays intact', () => {
  const source = AUTHORED_RULES[0].source
  for (const content of [source + source, 'different authored text']) {
    const wire = { messages: [{ role: 'system', content }] }
    const result = compileKnownBlocks(wire)
    assert.deepEqual(result.applied, [])
    assert.deepEqual(result.request, wire)
  }
})
