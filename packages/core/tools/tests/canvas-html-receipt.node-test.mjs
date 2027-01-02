import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { resolveCanvasHtmlSource } from '../src/canvas-html-receipt.ts'

const sha = value => createHash('sha256').update(value, 'utf8').digest('hex')
const id = 'file:E:/QA/pendulum.html'
const sourceCallId = 'write-qa'
const destination = 'canvas-qa'
const exactHtml = '<!doctype html><main>Prueba de integridad</main><script>void 0</script><!--' + 'x'.repeat(14845) + '-->'
function fixture(data = exactHtml) {
  const call = { type: 'tool/call', seq: 3, data: { turn: 1, step: 1, callId: sourceCallId, name: 'write' } }
  const result = { type: 'tool/result', seq: 4, surfaceOp: 'append', sourceEventSeqs: [3], data: { turn: 1, step: 1,
    message: { source: { kind: 'tool', callId: sourceCallId }, content: [{ type: 'tool-result', toolCallId: sourceCallId, isError: false }] },
    meta: { artifact: { id, title: 'pendulum.html', mime: 'text/html', data } } } }
  const target = { type: 'tool/call', seq: 5, data: { turn: 1, step: 2, callId: destination, name: 'phoenix_canvas',
    arguments: JSON.stringify({ source_call_id: sourceCallId, artifact_id: id, purpose: 'mini-app', title: 'Pendulum' }) } }
  const sourceToken = Symbol('fixture native write token'), targetToken = Symbol('fixture canvas token')
  const proof = Object.freeze({ sessionId: 'qa-session', agentId: 'qa-agent', turn: 1, sourceCallId, artifactId: id,
    sourceCallSeq: 3, resultSeq: 4, sourceToken, resultSha256: sha(data), bytes: Buffer.byteLength(data, 'utf8'), nativeWrite: true, sourceAborted: false })
  const snapshot = { sessionId: 'qa-session', agentId: 'qa-agent', turn: 1, firstLiveSeq: 1, active: true, aborted: false,
    destinationCallId: destination, destinationToken: targetToken, destinationSeq: 5, proof,
    events: [{ type: 'turn/start', seq: 1, data: { turn: 1 } }, call, result, target], visibleSeqs: [4] }
  return { snapshot, request: { source_call_id: sourceCallId, artifact_id: id, purpose: 'mini-app' } }
}

test('preserves inline HTML and rejects ambiguous or incomplete receipt source fields', () => {
  const inline = resolveCanvasHtmlSource({ html: '<p>inline</p>' }, () => { throw Error('inline must not read receipts') })
  assert.equal(inline.html, '<p>inline</p>')
  assert.equal(inline.kind, 'inline')
  assert.equal(inline.purpose, undefined)
  const f = fixture()
  for (const bad of [{ ...f.request, html: '<p>both</p>' }, { source_call_id: sourceCallId },
    { source_call_id: sourceCallId, artifact_id: id }, { html: '' }, { ...f.request, path: 'E:/private.html' },
    { ...f.request, artifact_id: 'E:/QA/pendulum.html' }]) assert.throws(() => resolveCanvasHtmlSource(bad, () => f.snapshot))
})
test('reuses exactly 14.6KiB of native HTML bytes without any filesystem or evaluation', () => {
  const f = fixture()
  const output = resolveCanvasHtmlSource(f.request, () => f.snapshot)
  assert.equal(output.html, exactHtml)
  assert.equal(output.sha256, sha(exactHtml))
  assert.equal(output.bytes, Buffer.byteLength(exactHtml))
  assert.equal(output.kind, 'receipt')
  assert.equal(output.authorityGranted, false)
  assert.equal(output.effectsExecuted, 0)
  assert.ok(Object.isFrozen(output))
  assert.ok(!Object.hasOwn(output, 'path'))
})
test('native metadata alone cannot grant authority; reject revocation, wrong scope, stale result and forged hash', () => {
  const f = fixture()
  const run = snapshot => resolveCanvasHtmlSource(f.request, () => snapshot)
  for (const snapshot of [{ ...f.snapshot, proof: undefined }, { ...f.snapshot, active: false }, { ...f.snapshot, aborted: true },
    { ...f.snapshot, sessionId: 'foreign' }, { ...f.snapshot, agentId: 'foreign' }, { ...f.snapshot, firstLiveSeq: 4 },
    { ...f.snapshot, visibleSeqs: [] }, { ...f.snapshot, proof: Object.freeze({ ...f.snapshot.proof, nativeWrite: false }) },
    { ...f.snapshot, proof: Object.freeze({ ...f.snapshot.proof, sourceAborted: true }) },
    { ...f.snapshot, proof: Object.freeze({ ...f.snapshot.proof, resultSha256: '0'.repeat(64) }) }]) assert.throws(() => run(snapshot))
  const wrongArgs = structuredClone(f.snapshot.events)
  wrongArgs[3].data.arguments = JSON.stringify({ ...f.request, purpose: 'website' })
  assert.throws(() => run({ ...f.snapshot, events: wrongArgs }))
  const priorCollision = [{ ...f.snapshot.events[2], seq: 0 }, ...f.snapshot.events]
  assert.throws(() => run({ ...f.snapshot, events: priorCollision }))
  let reads = 0
  assert.throws(() => resolveCanvasHtmlSource(f.request, () => ++reads === 1 ? f.snapshot : { ...f.snapshot, active: false }))
  reads = 0
  assert.throws(() => resolveCanvasHtmlSource(f.request, () => ++reads === 1 ? f.snapshot : { ...f.snapshot, destinationToken: Symbol('other') }))
})
test('rejects duplicate artifact IDs/calls, errors, unsafe binary or overlimit and incompatible MIME', () => {
  const f = fixture()
  const changeResult = mutate => { const copy = structuredClone(f.snapshot.events); mutate(copy[2]); return { ...f.snapshot, events: copy } }
  for (const snapshot of [changeResult(r => { r.data.error = { code: 'failure' } }),
    changeResult(r => { r.data.message.content[0].isError = true }), changeResult(r => { r.data.meta.artifact.mime = 'text/javascript' }),
    changeResult(r => { r.data.message.content[0].toolCallId = 'foreign' }),
    { ...f.snapshot, events: [...f.snapshot.events, { ...f.snapshot.events[2], seq: 6 }] },
    { ...f.snapshot, events: [...f.snapshot.events, { ...f.snapshot.events[1], seq: 6 }] }]) {
    assert.throws(() => resolveCanvasHtmlSource(f.request, () => snapshot))
  }
  for (const raw of ['<p>\u0000</p>', '<p>\ud800</p>', 'x'.repeat(2 * 1024 * 1024 + 1)]) {
    const bad = fixture(raw)
    assert.throws(() => resolveCanvasHtmlSource(bad.request, () => bad.snapshot))
  }
})
