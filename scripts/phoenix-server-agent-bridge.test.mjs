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

test('journal prevents duplicate execution and marks ambiguous restart without replay',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close())
  const first=createServerFoundation(db)
  await first.bootstrapOwner('owner',pw)
  const a=(await first.login('owner',pw,'desktop')).token
  const p=first.createProject(a,'private')
  const m=first.appendMessage(a,p.id,'1','task')
  first.reserveAgentJob(a,p.id,m.sequence,'job1')
  first.startAgentJob(a,p.id,'job1')
  const restored=createServerFoundation(db)
  assert.equal(restored.interruptAgentJobs(),1)
  assert.equal(restored.agentJobStatus(a,p.id,'job1').status,'interrupted')
  assert.deepEqual(restored.reserveAgentJob(a,p.id,m.sequence,'another'),{id:'job1',status:'interrupted',created:false})
  assert.throws(()=>restored.completeAgentJob(a,p.id,'job1',[{eventId:'1',agentId:'kira',agentName:'Kira',body:'no'}]),/job unavailable/)
  const m2=restored.appendMessage(a,p.id,'2','another task')
  restored.reserveAgentJob(a,p.id,m2.sequence,'job2')
  restored.startAgentJob(a,p.id,'job2')
  const good={eventId:'1',agentId:'kira',agentName:'Kira',body:'yes'}
  assert.throws(()=>restored.completeAgentJob(a,p.id,'job2',[good,{...good,body:'conflict'}]),/idempotency conflict/)
  assert.equal(restored.readMessages(a,p.id).length,2)
  restored.completeAgentJob(a,p.id,'job2',[good])
  assert.equal(restored.readMessages(a,p.id).length,3)
  assert.equal(restored.agentJobStatus(a,p.id,'job2').status,'completed')
  assert.equal(restored.interruptAgentJobs(),0)
})
