import test from 'node:test'
import assert from 'node:assert/strict'
import { detectServerCapacity,refreshServerCapacity } from './phoenix-server-capacity.mjs'
import { createServerAdmission } from './phoenix-server-admission.mjs'
const MiB=1024*1024
test('hardware capacity adapts to measured RAM, CPU and verified VRAM',()=>{
  assert.deepEqual(detectServerCapacity({parallelism:16,freeBytes:24*1024*MiB,totalBytes:32*1024*MiB}),{cpu:15,ramMiB:20*1024,vramMiB:0})
  assert.deepEqual(detectServerCapacity({parallelism:8,freeBytes:2048*MiB,totalBytes:32*1024*MiB,availableVramMiB:12288}),{cpu:7,ramMiB:0,vramMiB:11776})
  assert.throws(()=>detectServerCapacity({parallelism:0}),/invalid hardware/)
  const admission=createServerAdmission({capacity:{cpu:0,ramMiB:0,vramMiB:0}})
  const stop=refreshServerCapacity(admission,()=>({cpu:2,ramMiB:1000,vramMiB:0}))
  assert.deepEqual(admission.snapshot().capacity,{cpu:2,ramMiB:1000,vramMiB:0})
  stop();admission.close()
})
