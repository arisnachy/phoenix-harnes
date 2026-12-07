import test from 'node:test'
import assert from 'node:assert/strict'
import { recommendLocalEngine } from './phoenix-local-engine-recommend.mjs'

const base = { hardwareKey: 'cpu-only', artifactKey: 'verified-artifact', workloadKey: 'same-settings', contextTokens: 4096, requiresTools: true, objective: 'latency' }
function candidate(backend, ttftMs = 20, tokensPerSecond = 5) {
  const sample = { visibleText: true, ttftMs, elapsedMs: 1000, outputTokens: tokensPerSecond, endToEndTokensPerSecond: tokensPerSecond }
  const group = { samples: [sample, { ...sample }] }
  return { ...base, backend, available: true, admitted: true,
    report: { synthetic: true, toolRoundTrip: true, shortChat: group, longChat: group } }
}
const run = (candidates, extra = {}) => recommendLocalEngine({ ...base, ...extra, candidates })

test('CPU-only comparison prefers measured first-token latency', () => {
  assert.equal(run([candidate('strata', 10), candidate('ollama', 20)]).recommendedBackend, 'strata')
})
test('throughput objective independently selects measured long-chat throughput', () => {
  assert.equal(run([candidate('strata', 10, 5), candidate('ollama', 20, 8)], { objective: 'throughput' }).recommendedBackend, 'ollama')
})
test('unsupported Strata leaves an admitted Ollama available without a GPU', () => {
  const result = run([{ ...candidate('strata'), admitted: false }, candidate('ollama')])
  assert.equal(result.status, 'single-eligible-engine')
  assert.equal(result.recommendedBackend, 'ollama')
  assert.equal(result.rejected[0].reason, 'not-admitted')
})
test('hardware changes and non-equivalent artifacts invalidate measurements', () => {
  const result = run([{ ...candidate('strata'), hardwareKey: 'new-rtx' }, { ...candidate('ollama'), artifactKey: 'other' }])
  assert.equal(result.recommendedBackend, null)
  assert.equal(result.rejected.length, 2)
})
test('required tool capability, invalid samples and ties do not invent a winner', () => {
  const noTools = candidate('strata')
  noTools.report.toolRoundTrip = false
  const incomplete = candidate('ollama')
  incomplete.report.longChat = { samples: [] }
  assert.equal(run([noTools, incomplete]).status, 'no-eligible-engine')
  assert.equal(run([candidate('strata'), candidate('ollama')]).status, 'tie')
})
test('rejects duplicate engines and invalid request', () => {
  assert.throws(() => run([candidate('ollama'), candidate('ollama')]))
  assert.throws(() => run([], { contextTokens: 0 }))
})
