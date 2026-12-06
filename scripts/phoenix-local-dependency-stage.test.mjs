import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stageVerifiedDependencies, prepareVerifiedDependencies } from './phoenix-local-dependency-stage.mjs'

const content = 'runtime fixture'
const action = { id: 'runtime', version: '1.0', url: 'https://example.com/runtime.zip', bytes: Buffer.byteLength(content), sha256: createHash('sha256').update(content).digest('hex') }
const plan = { status: 'planned', actions: [action], downloadBytes: action.bytes }
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-stage-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return { root, allowedOrigins: ['https://example.com'], fetchArtifact: async (_url, options) => { assert.equal(options.redirect, 'error'); return new Response(content) } }
}
test('stages exact bytes without activation', async t => {
  const options = await fixture(t)
  const result = await stageVerifiedDependencies(plan, options)
  assert.equal(result.status, 'staged')
  assert.equal(await readFile(result.artifacts[0].path, 'utf8'), content)
  assert.equal(result.artifacts[0].sha256, action.sha256)
})
test('rejects untrusted origins before any download', async t => {
  const options = await fixture(t)
  await assert.rejects(stageVerifiedDependencies(plan, { ...options, allowedOrigins: [], fetchArtifact: async () => assert.fail('unexpected fetch') }), /Untrusted/)
  assert.deepEqual(await readdir(options.root), [])
})
test('rejects incorrect hashes and removes partial staging', async t => {
  const options = await fixture(t)
  await assert.rejects(stageVerifiedDependencies({ ...plan, actions: [{ ...action, sha256: '0'.repeat(64) }] }, options), /integrity/)
  assert.deepEqual(await readdir(options.root), [])
})
test('rejects oversized downloads and removes partial staging', async t => {
  const options = await fixture(t)
  await assert.rejects(stageVerifiedDependencies(plan, { ...options, fetchArtifact: async () => new Response(content + '!') }), /exceeds/)
  assert.deepEqual(await readdir(options.root), [])
})
test('rejects truncated downloads', async t => {
  const options = await fixture(t)
  await assert.rejects(stageVerifiedDependencies(plan, { ...options, fetchArtifact: async () => new Response('short') }), /integrity/)
  assert.deepEqual(await readdir(options.root), [])
})
test('rejects redirected responses', async t => {
  const options = await fixture(t)
  await assert.rejects(stageVerifiedDependencies(plan, { ...options, fetchArtifact: async () => ({ ok: true, redirected: true, body: new Response(content).body }) }), /rejected/)
  assert.deepEqual(await readdir(options.root), [])
})
test('honors cancellation before fetching', async t => {
  const options = await fixture(t)
  await assert.rejects(stageVerifiedDependencies(plan, { ...options, signal: AbortSignal.abort(), fetchArtifact: async () => assert.fail('unexpected fetch') }), { name: 'AbortError' })
  assert.deepEqual(await readdir(options.root), [])
})
test('rejects invalid budget and duplicate identities', async t => {
  const options = await fixture(t)
  await assert.rejects(stageVerifiedDependencies({ ...plan, downloadBytes: 0 }, options), /budget/)
  await assert.rejects(stageVerifiedDependencies({ ...plan, actions: [action, action], downloadBytes: action.bytes * 2 }, options), /artifact/)
  assert.deepEqual(await readdir(options.root), [])
})
test('empty plans need no staging directory', async t => {
  const options = await fixture(t)
  assert.deepEqual(await stageVerifiedDependencies({ status: 'planned', actions: [], downloadBytes: 0 }, options), { status: 'staged', directory: null, artifacts: [] })
})

const manifestEntry = { ...action, dependsOn: [], platforms: ['win32-x64'], requiresElevation: false }
const policy = { platform: 'win32-x64', allowedOrigins: ['https://example.com'], freeDiskBytes: 1024 }
test('plans and stages an approved dependency in one operation', async t => {
  const options = await fixture(t)
  const result = await prepareVerifiedDependencies(['runtime'], [manifestEntry], [], policy, options)
  assert.equal(result.status, 'staged')
  assert.equal(await readFile(result.artifacts[0].path, 'utf8'), content)
})
test('blocked plans never fetch artifacts', async t => {
  const options = await fixture(t)
  const result = await prepareVerifiedDependencies(['runtime'], [{ ...manifestEntry, requiresElevation: true }], [], policy, { ...options, fetchArtifact: async () => assert.fail('unexpected fetch') })
  assert.deepEqual(result, { status: 'blocked', reason: 'approval-required' })
  assert.deepEqual(await readdir(options.root), [])
})
test('uses the Host allowlist rather than a conflicting staging option', async t => {
  const options = await fixture(t)
  const result = await prepareVerifiedDependencies(['runtime'], [manifestEntry], [], { ...policy, allowedOrigins: [] }, options)
  assert.deepEqual(result, { status: 'blocked', reason: 'invalid-origin' })
})
test('a verified installed dependency is not downloaded again', async t => {
  const options = await fixture(t)
  const result = await prepareVerifiedDependencies(['runtime'], [manifestEntry], [{ ...manifestEntry, verified: true }], policy, { ...options, fetchArtifact: async () => assert.fail('unexpected fetch') })
  assert.deepEqual(result, { status: 'staged', directory: null, artifacts: [] })
})
