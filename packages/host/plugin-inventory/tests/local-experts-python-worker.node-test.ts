import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runExpertTree } from '../src/local-experts/python-worker.ts'

test('worker process is owned and complete tree exit precedes output publication', async()=>{
  const events:string[]=[]
  const service={ spawn:()=>({ done:Promise.resolve({ exitCode:0 }),terminate:()=>{events.push('terminate')},
    waitForExit:async()=>{events.push('tree-exit');return true} }) }
  await runExpertTree(service,{ python:resolve('python.exe'),script:resolve('worker.py'),cwd:resolve('job'),root:resolve('experts'),input:{ jobId:'fixture' },timeoutMs:1000 },new AbortController().signal)
  assert.deepEqual(events,['terminate','tree-exit'])
})
test('worker cancellation and nonzero exit settle tree before rejection',async()=>{
  const events:string[]=[]
  const service={ spawn:()=>({ done:Promise.resolve({ exitCode:2 }),terminate:()=>{events.push('terminate')},
    waitForExit:async()=>{events.push('tree-exit');return true} }) }
  const job={ python:resolve('python.exe'),script:resolve('worker.py'),cwd:resolve('job'),root:resolve('experts'),input:{ jobId:'fixture' },timeoutMs:1000 }
  await assert.rejects(runExpertTree(service,job,new AbortController().signal),/expert-worker-failed/)
  assert.deepEqual(events,['terminate','tree-exit'])
  const signal=new AbortController();signal.abort()
  await assert.rejects(runExpertTree(service,job,signal.signal),{ name:'AbortError' })
  assert.deepEqual(events,['terminate','tree-exit'])
})
