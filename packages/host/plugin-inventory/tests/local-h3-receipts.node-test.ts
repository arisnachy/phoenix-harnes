import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, readdir, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createH3ReceiptStore, type H3Candidate } from '../src/local-h3-receipts.ts'

const hash = (v: string) => createHash('sha256').update(v).digest('hex')
const plan = hash('plan')
const bytes = { video: 'fixture mp4 data', latent: 'fixture safetensors data' }
const asset = (type: keyof typeof bytes) => ({ sha: hash(bytes[type]), bytes: Buffer.byteLength(bytes[type]) })
const make = (attemptId: string, ordinal = 1): H3Candidate => ({
  attemptId, planSha: plan, ordinal, shotId: 'shot-' + ordinal, video: asset('video'), latent: asset('latent'),
})
const folder = (workspace: string, attemptId: string) => join(workspace, 'h3-receipts-v1', 'attempts', attemptId)
async function seed(workspace: string, attemptId: string, opts: { skipLatent?: true } = {}) {
  const root = folder(workspace, attemptId)
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'video.mp4'), bytes.video)
  if (!opts.skipLatent) await writeFile(join(root, 'av.safetensors'), bytes.latent)
}
const passed = { decision: 'verified' as const, picture: true as const, voice: true as const, clocks: true as const }

test('interrupted staging is not accepted; accepted pair reconciles after a fresh instance without copying assets', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'phoenix-receipts-'))
  try {
    const a = make('a')
    await seed(workspace, 'a', { skipLatent: true })
    const store = createH3ReceiptStore(workspace)
    await assert.rejects(store.recordCandidate(a), /archivo|ENOENT/iu)
    assert.equal(await store.accepted(plan, 1), undefined)
    await writeFile(join(folder(workspace, 'a'), 'av.safetensors'), bytes.latent)
    const receipt = await store.recordCandidate(a)
    assert.equal(await createH3ReceiptStore(workspace).accepted(plan, 1), undefined)
    await assert.rejects(store.accept(receipt, async () => { throw Error('interrupted review') }), /interrupted/)
    const restarted = createH3ReceiptStore(workspace)
    assert.equal(await restarted.accepted(plan, 1), undefined)
    const accepted = await restarted.accept(receipt, async () => passed)
    assert.deepEqual(await createH3ReceiptStore(workspace).accepted(plan, 1), accepted)
    assert.deepEqual(await restarted.accept(receipt, async () => { throw Error('reverified') }), accepted)
    assert.deepEqual((await readdir(folder(workspace, 'a'))).sort(), ['av.safetensors', 'candidate', 'verdict', 'video.mp4'])
  } finally { await rm(workspace, { recursive: true, force: true }) }
})

test('blocks rejected candidates, forged parent, ordinal replacement, tampering, and filesystem aliases', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'phoenix-receipts-guard-'))
  try {
    const store = createH3ReceiptStore(workspace)
    for (const id of ['a', 'b', 'c', 'd', 'e']) await seed(workspace, id)
    const receiptA = await store.recordCandidate(make('a'))
    const acceptedA = await store.accept(receiptA, async () => passed)
    const receiptB = await store.recordCandidate(make('b'))
    await assert.rejects(store.accept(receiptB, async () => passed), /otra|distint/iu)
    const candidateC = { ...make('c', 2), parent: { ordinal: 1, acceptanceSha: hash('forged') } }
    await assert.rejects(store.recordCandidate(candidateC), /predecesor/iu)
    const receiptC = await store.recordCandidate({ ...candidateC, parent: { ordinal: 1, acceptanceSha: acceptedA.acceptanceSha } })
    await store.reject(receiptC, 'wrong dialogue')
    await assert.rejects(store.accept(receiptC, async () => passed), /rechaz/iu)
    await assert.rejects(store.recordCandidate(make('../outside')), /id|ruta/iu)
    await link(join(folder(workspace, 'd'), 'av.safetensors'), join(workspace, 'alias.safetensors'))
    await assert.rejects(store.recordCandidate(make('d')), /insegur/iu)
    const receiptE = await store.recordCandidate({ ...make('e', 2), parent: { ordinal: 1, acceptanceSha: acceptedA.acceptanceSha } })
    await writeFile(join(folder(workspace, 'e'), 'video.mp4'), 'tampered')
    await assert.rejects(store.accept(receiptE, async () => passed), /integridad|hash/iu)
    assert.deepEqual(await store.accepted(plan, 1), acceptedA)
  } finally { await rm(workspace, { recursive: true, force: true }) }
})


test('reconciles a verified verdict after the acceptance manifest could not be published', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'phoenix-receipts-atomic-'))
  try {
    const store = createH3ReceiptStore(workspace)
    await seed(workspace, 'a')
    const candidate = await store.recordCandidate(make('a'))
    const empty = join(workspace, 'h3-receipts-v1', 'accepted', plan, '1')
    await assert.rejects(store.accept(candidate, async () => {
      await mkdir(empty, { recursive: true })
      return passed
    }), /desconocido|incompleto/iu)
    await assert.rejects(store.accepted(plan, 1), /desconocido|incompleto/iu)
    await rmdir(empty)
    const resumed = createH3ReceiptStore(workspace)
    const result = await resumed.accept(candidate, async () => { throw Error('repeated verification') })
    assert.deepEqual(await resumed.accepted(plan, 1), result)
  } finally { await rm(workspace, { recursive: true, force: true }) }
})


test('rejects a junction and seals only one of two simultaneous accepted candidates', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'phoenix-receipts-race-'))
  const alias = folder(workspace, 'alias')
  try {
    const store = createH3ReceiptStore(workspace)
    for (const id of ['a', 'b']) await seed(workspace, id)
    await symlink(folder(workspace, 'a'), alias, process.platform === 'win32' ? 'junction' : 'dir')
    await assert.rejects(store.recordCandidate(make('alias')), /ruta insegura/iu)
    const candidates = await Promise.all([store.recordCandidate(make('a')), store.recordCandidate(make('b'))])
    const results = await Promise.allSettled(candidates.map(candidate => store.accept(candidate, async () => passed)))
    const winner = results.filter(result => result.status === 'fulfilled')
    assert.equal(winner.length, 1)
    assert.deepEqual(await store.accepted(plan, 1), winner[0]?.value)
  } finally {
    await unlink(alias).catch(() => {})
    await rm(workspace, { recursive: true, force: true })
  }
})
