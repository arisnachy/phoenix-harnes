import test from 'node:test'
import assert from 'node:assert/strict'
import { createServerAdmission } from './phoenix-server-admission.mjs'
const cost={cpu:1,ramMiB:1024,vramMiB:512}
const capacity={cpu:2,ramMiB:2048,vramMiB:1024}
const tick=()=>new Promise(resolve=>setImmediate(resolve))
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
test('admission respects project, user and hardware budgets',async()=>{
  const pool=createServerAdmission({capacity})
  const first=deferred(), second=deferred(), started=[]
  const submit=(id,userId,projectId,gate)=>pool.submit({id,userId,projectId,cost,authorize:()=>true,execute:async()=>{started.push(id);await gate?.promise;return id}})
  const a=submit('a','u1','p1',first)
  const b=submit('b','u1','p2')
  const c=submit('c','u2','p1')
  const d=submit('d','u2','p3',second)
  await tick()
  assert.deepEqual(started,['a']) // FIFO within each user's queue
  assert.equal(pool.snapshot().pending,3)
  first.resolve()
  await a
  await tick()
  assert.deepEqual(started,['a','c','b','d'])
  second.resolve()
  assert.deepEqual(await Promise.all([b,c,d]),['b','c','d'])
  await tick()
  assert.equal(pool.snapshot().running,0)
  await assert.rejects(pool.submit({id:'huge',userId:'u1',projectId:'p1',cost:{...cost,vramMiB:2048},authorize:()=>true,execute:()=>{throw Error('never')}}),/capacity/)
  pool.close()
})
test('revocation and cancellation do not release active resources prematurely',async()=>{
  const pool=createServerAdmission({capacity:cost,maxRunning:1})
  let allowed=true, started=false
  const wait=deferred()
  const a=pool.submit({id:'a',userId:'u1',projectId:'p1',cost,authorize:()=>allowed,execute:()=>wait.promise})
  const rejected=assert.rejects(a,/revoked|cancelled/)
  const b=pool.submit({id:'b',userId:'u2',projectId:'p2',cost,authorize:()=>true,execute:()=>{started=true;return 1}})
  await tick()
  allowed=false;pool.cancelScope({projectId:'p1'})
  await tick()
  assert.equal(started,false)
  assert.equal(pool.snapshot().used.vramMiB,512)
  wait.resolve('discard')
  await rejected
  assert.equal(await b,1)
  const c=pool.submit({id:'c',userId:'u1',projectId:'p1',cost,authorize:()=>false,execute:()=>assert.fail('unauthorized dispatch')})
  await assert.rejects(c,/revoked/)
  pool.close()
})
