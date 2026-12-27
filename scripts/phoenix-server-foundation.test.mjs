import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServerFoundation } from './phoenix-server-foundation.mjs'

const pw = 'example-only-long-password'
test('accounts, device sessions, shared project membership and message authorship survive restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'phoenix-server-test-'))
  let db = new DatabaseSync(join(dir, 'server.sqlite'))
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  let now = 1_000_000
  let server = createServerFoundation(db, { clock: () => now })
  const owner = await server.bootstrapOwner('owner', pw)
  await assert.rejects(server.bootstrapOwner('second-owner', pw), /already initialized/)
  const a = (await server.login('OWNER', pw, 'laptop')).token
  const a2 = (await server.login('owner', pw, 'phone')).token
  await assert.rejects(server.login('owner', 'incorrect-long-password', 'phone'), /access denied/)
  const invited = server.inviteAccount(a, 'collaborator')
  const b = (await server.enroll(invited.enrollment, pw, 'desktop')).token
  await assert.rejects(server.enroll(invited.enrollment, pw, 'other'), /access denied/)
  assert.throws(() => server.inviteAccount(b, 'intruder'), /access denied/)
  const privateProject = server.createProject(a, 'Private')
  const shared = server.createProject(a, 'Shared')
  const otherPrivate = server.createProject(b, 'Other private')
  assert.throws(() => server.readMessages(b, privateProject.id), /access denied/)
  assert.throws(() => server.readMessages(a, otherPrivate.id), /access denied/)
  assert.throws(() => server.grantProject(b, shared.id, invited.id, 'editor'), /access denied/)
  server.grantProject(a, shared.id, invited.id, 'viewer')
  assert.deepEqual(server.readMessages(b, shared.id), [])
  assert.throws(() => server.appendMessage(b, shared.id, '1', 'blocked'), /access denied/)
  server.grantProject(a, shared.id, invited.id, 'editor')
  const first = server.appendMessage(a, shared.id, '1', 'hello')
  const second = server.appendMessage(b, shared.id, '1', 'world')
  assert.equal(first.author_id, owner.id)
  assert.equal(second.author_id, invited.id)
  assert.ok(second.sequence > first.sequence)
  assert.deepEqual(server.appendMessage(a, shared.id, '1', 'hello'), first)
  assert.throws(() => server.appendMessage(a, shared.id, '1', 'changed'), /idempotency conflict/)
  assert.equal(server.readMessages(b, shared.id, first.sequence)[0].author_name, 'collaborator')
  assert.deepEqual(server.listProjects(b).map(p => p.title).sort(), ['Other private', 'Shared'])
  assert.equal(db.prepare('SELECT hash FROM phoenix_server_sessions LIMIT 1').get().hash.length, 64)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM phoenix_server_sessions WHERE hash=?').get(a).n, 0)
  db.close()
  db = new DatabaseSync(join(dir, 'server.sqlite'))
  server = createServerFoundation(db, { clock: () => now })
  assert.equal(server.whoami(a2).id, owner.id)
  assert.equal(server.readMessages(b, shared.id).length, 2)
  server.revokeProject(a, shared.id, invited.id)
  assert.throws(() => server.readMessages(b, shared.id), /access denied/)
  assert.throws(() => server.appendMessage(b, shared.id, '2', 'blocked'), /access denied/)
  assert.equal(server.listProjects(b).length, 1)
  const laptop = server.devices(a).find(device => device.device === 'laptop')
  server.revokeDevice(a2, laptop.id)
  assert.throws(() => server.whoami(a), /access denied/)
  assert.equal(server.whoami(a2).id, owner.id)
  server.suspendAccount(a2, invited.id)
  assert.throws(() => server.whoami(b), /access denied/)
  await assert.rejects(server.login('collaborator', pw, 'desktop'), /access denied/)
  now += 31 * 86_400_000
  assert.throws(() => server.whoami(a2), /access denied/)
})

test('expired enrollment, invalid requests and logout', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let now = 1000
  const server = createServerFoundation(db, { clock: () => now })
  await server.bootstrapOwner('owner', pw)
  const a = (await server.login('owner', pw, 'laptop')).token
  const invitation = server.inviteAccount(a, 'guest')
  now += 86_400_001
  await assert.rejects(server.enroll(invitation.enrollment, pw, 'desktop'), /access denied/)
  const project = server.createProject(a, 'test')
  assert.throws(() => server.readMessages(a, project.id, -1), /invalid cursor/)
  assert.throws(() => server.appendMessage(a, project.id, '', 'message'), /invalid message/)
  server.logout(a)
  assert.throws(() => server.whoami(a), /access denied/)
})

test('password rotation invalidates every device and project content is isolated', async t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const server=createServerFoundation(db)
  await server.bootstrapOwner('owner',pw)
  const a=(await server.login('owner',pw,'desktop')).token
  const second=(await server.login('owner',pw,'mobile')).token
  const invited=server.inviteAccount(a,'guest')
  const b=(await server.enroll(invited.enrollment,pw,'guest device')).token
  const p=server.createProject(a,'private')
  const other=server.createProject(b,'other')
  const note=server.addContent(a,p.id,'note','Private note','private text')
  const file=server.addContent(a,p.id,'file','example.txt',Buffer.from('example').toString('base64'))
  assert.throws(()=>server.listContent(b,p.id),/access denied/)
  assert.throws(()=>server.readContent(b,other.id,note.id),/access denied/)
  assert.throws(()=>server.addContent(a,p.id,'file','bad','invalid!!!'),/invalid file/)
  server.grantProject(a,p.id,invited.id,'viewer')
  assert.equal(server.listContent(b,p.id).length,2)
  assert.equal(server.readContent(b,p.id,file.id).payload,Buffer.from('example').toString('base64'))
  assert.throws(()=>server.addContent(b,p.id,'note','blocked','blocked'),/access denied/)
  server.grantProject(a,p.id,invited.id,'editor')
  assert.throws(()=>server.deleteContent(b,p.id,note.id),/access denied/)
  const shared=server.addContent(b,p.id,'note','Shared','hello')
  server.deleteContent(b,p.id,shared.id)
  server.revokeProject(a,p.id,invited.id)
  assert.throws(()=>server.readContent(b,p.id,note.id),/access denied/)
  await assert.rejects(server.changePassword(a,'wrong-long-password','new-long-password'),/access denied/)
  await server.changePassword(a,pw,'new-long-password')
  assert.throws(()=>server.whoami(a),/access denied/)
  assert.throws(()=>server.whoami(second),/access denied/)
  await assert.rejects(server.login('owner',pw,'desktop'),/access denied/)
  const next=(await server.login('owner','new-long-password','desktop')).token
  assert.equal(server.readContent(next,p.id,note.id).payload,'private text')
})
