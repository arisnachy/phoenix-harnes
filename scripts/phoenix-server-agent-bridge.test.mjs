import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createServerFoundation } from './phoenix-server-foundation.mjs'
import { createServerAdmission } from './phoenix-server-admission.mjs'
import { createServerAgentBridge } from './phoenix-server-agent-bridge.mjs'
const pw='example-only-long-password'
const cost={cpu:1,ramMiB:512,vramMiB:512}
const tick=()=>new Promise(resolve=>setImmediate(resolve))
test('agent replies have trusted authorship and only authorized project context',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close())
  const domain=createServerFoundation(db)
  await domain.bootstrapOwner('owner',pw)
  const a=(await domain.login('owner',pw,'desktop')).token
  const invite=domain.inviteAccount(a,'guest')
  const b=(await domain.enroll(invite.enrollment,pw,'laptop')).token
  const p=domain.createProject(a,'shared'), secret=domain.createProject(a,'private')
  domain.addContent(a,secret.id,'note','private','secret only')
  domain.addContent(a,p.id,'note','shared','shared only')
  domain.grantProject(a,p.id,invite.id,'editor')
  const msg=domain.appendMessage(b,p.id,'one','@kira hello')
  const pool=createServerAdmission({capacity:cost})
  t.after(()=>pool.close())
  let calls=0
  const bridge=createServerAgentBridge({domain,admission:pool,runtime:{
    scopeMode:'project-only',estimate:()=>cost,
    runTurn(scope){calls++;assert.equal(scope.requester.id,invite.id);assert.equal(scope.notes.length,1)
      assert.equal(scope.notes[0].payload,'shared only')
      assert.ok(!JSON.stringify(scope).includes('secret only'))
      return [{eventId:'1',agentId:'kira',agentName:'Kira',body:'test runtime output'}]
    },
  }})
  assert.throws(()=>bridge.submit(a,p.id,msg.sequence),/access denied/)
  assert.throws(()=>bridge.submit(b,secret.id,msg.sequence),/access denied/)
  assert.throws(()=>domain.appendMessage(b,p.id,'agent:fake','fake'),/invalid message/)
  const job=bridge.submit(b,p.id,msg.sequence)
  assert.equal(bridge.submit(b,p.id,msg.sequence).id,job.id)
  await tick()
  assert.equal(bridge.status(a,p.id,job.id).status,'completed')
  const rows=domain.readMessages(a,p.id)
  assert.equal(rows[0].author_kind,'human');assert.equal(rows[1].author_kind,'agent')
  assert.equal(rows[1].author_name,'Kira');assert.equal(rows[1].source_sequence,msg.sequence)
  assert.equal(calls,1)
  assert.throws(()=>bridge.status(b,secret.id,job.id),/access denied/)
})
test('revoked collaboration discards an in-flight agent reply',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close())
  const domain=createServerFoundation(db)
  await domain.bootstrapOwner('owner',pw)
  const a=(await domain.login('owner',pw,'desktop')).token
  const invite=domain.inviteAccount(a,'guest')
  const b=(await domain.enroll(invite.enrollment,pw,'laptop')).token
  const p=domain.createProject(a,'shared');domain.grantProject(a,p.id,invite.id,'editor')
  const msg=domain.appendMessage(b,p.id,'one','hello')
  const pool=createServerAdmission({capacity:cost});t.after(()=>pool.close())
  let release
  const waiting=new Promise(resolve=>{release=resolve})
  const bridge=createServerAgentBridge({domain,admission:pool,runtime:{scopeMode:'project-only',estimate:()=>cost,runTurn:()=>waiting}})
  const job=bridge.submit(b,p.id,msg.sequence)
  await tick()
  domain.revokeProject(a,p.id,invite.id);bridge.revoke({userId:invite.id,projectId:p.id})
  release([{eventId:'1',agentId:'kira',agentName:'Kira',body:'must not publish'}])
  await tick()
  assert.equal(bridge.status(a,p.id,job.id).status,'failed')
  assert.equal(domain.readMessages(a,p.id).length,1)
})
