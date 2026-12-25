import test from 'node:test'
import assert from 'node:assert/strict'
import { parseNvidiaMemory,selectNvidiaMemory,probeNvidiaMemory } from './phoenix-server-gpu.mjs'
import { createServerLocalInference } from './phoenix-server-local-inference.mjs'
import { startServerTelemetry } from './phoenix-server-capacity.mjs'
import { createServerAdmission } from './phoenix-server-admission.mjs'
import { resolve } from 'node:path'

const id='GPU-12345678-1234-1234-1234-123456789abc'
const second='GPU-22345678-1234-1234-1234-123456789abc'
test('driver telemetry uses measured free memory and never aggregates GPUs',async()=>{
  const rows=parseNvidiaMemory(id+', 12288, 7168\n'+second+', 8192, 4096\ninvalid, 5, 8')
  assert.equal(rows.length,2)
  assert.equal(selectNvidiaMemory(rows),null)
  assert.equal(selectNvidiaMemory(rows,id).freeMiB,7168)
  assert.deepEqual(parseNvidiaMemory(id+', 100, 101'),[])
  const measured=await probeNvidiaMemory({executable:resolve('fake-nvidia-smi'),uuid:id,run:async(path,args,opts)=>{
    assert.equal(args[0],'--query-gpu=uuid,memory.total,memory.free')
    assert.equal(opts.timeout,3000)
    return {stdout:id+', 12288, 7168'}
  }})
  assert.equal(measured.freeMiB,7168)
  assert.equal(await probeNvidiaMemory({executable:resolve('fake-nvidia-smi'),run:async()=>{throw Error('unavailable')}}),null)
})
test('local inference sends only scoped chat to fixed loopback and rejects tool calls',async()=>{
  const cost={cpu:1,ramMiB:1024,vramMiB:0}
  const scope={requester:{username:'member'},source:{body:'hello'},history:[],notes:[]}
  const request={signal:new AbortController().signal,requestId:'job'}
  let captured
  const adapter=createServerLocalInference({model:'local-model',cost,fetchImpl:async(url,opts)=>{
    captured={url,...JSON.parse(opts.body),redirect:opts.redirect}
    return Response.json({done:true,message:{role:'assistant',content:'answer'}})
  }})
  assert.deepEqual(adapter.estimate(),cost)
  const rows=await adapter.runTurn(scope,request)
  assert.equal(captured.url,'http://127.0.0.1:11434/api/chat')
  assert.equal(captured.redirect,'error')
  assert.equal(captured.tools,undefined)
  assert.equal(captured.model,'local-model')
  assert.equal(rows[0].agentName,'Modelo local')
  assert.equal(rows[0].body,'answer')
  const invalid=createServerLocalInference({model:'local-model',cost,fetchImpl:async()=>Response.json({done:true,message:{role:'assistant',content:'answer',tool_calls:[{}]}})})
  await assert.rejects(invalid.runTurn(scope,request),/invalid local response/)
})
test('async telemetry refresh installs verified capacity and fails closed',async()=>{
  const pool=createServerAdmission({capacity:{cpu:0,ramMiB:0,vramMiB:0}})
  const stop=await startServerTelemetry(pool,async()=>({cpu:3,ramMiB:8192,vramMiB:4096}))
  assert.deepEqual(pool.snapshot().capacity,{cpu:3,ramMiB:8192,vramMiB:4096})
  stop()
  const failed=await startServerTelemetry(pool,async()=>{throw Error('measurement failure')})
  assert.deepEqual(pool.snapshot().capacity,{cpu:0,ramMiB:0,vramMiB:0})
  failed();pool.close()
})
