import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalExpertHost,type HostExpertCall,type LocalExpertHostDeps } from '../src/local-experts/host.ts'

const hash=(x:string)=>x.repeat(64)
const call:HostExpertCall={ request:{ expertId:'music-original',modality:'text',intent:'generate-original',locale:'es-DO',attachments:[] },
  payload:{ kind:'music',description:'Synthetic original fixture',seconds:15,seed:42 } }
function fixture(root:string) {
  const events:string[]=[]
  let owner={ id:'strata:test',profileHash:hash('a'),running:true }
  const deps:LocalExpertHostDeps={ root,
    owner:async()=>owner,
    gpu:async()=>({ index:0,uuid:'GPU-test',driver:'621.47',hardwareHash:hash('b'),totalBytes:12*1024**3,freeBytes:12*1024**3 }),
    identity:async()=>hash('c'),
    manager:async()=>({ withOwnedMemoryTurn:async (render)=>{events.push('stop');const result=await render();events.push('restore');return result} }),
    prepare:async()=>{events.push('prepare');return { inputHash:hash('d'),execute:async()=>{events.push('expert');return { kind:'music',audio:Buffer.from('test-only audio'),receipt:{},outputHash:hash('e') }} }},
    fixture:()=>call,
  }
  return { host:new LocalExpertHost(deps),deps,events,change:()=>{owner={ ...owner,profileHash:hash('9') }} }
}
test('unqualified user execution cannot stop Strata or prepare a model',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-expert-host-'))
  try{
    const f=fixture(root)
    await assert.rejects(f.host.execute(call,new AbortController().signal),/expert-not-qualified/)
    assert.deepEqual(f.events,[])
  }finally{await rm(root,{ recursive:true,force:true })}
})
test('Host-only fixture qualifies exact GPU and restored base; verified user call runs under same lease',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-expert-host-'))
  try{
    const f=fixture(root)
    const receipt=await f.host.qualifyGpu('music-original','text',new AbortController().signal)
    assert.equal(receipt.level,'gpu-worker')
    assert.deepEqual(f.events,['prepare','stop','expert','restore'])
    const result=await f.host.execute(call,new AbortController().signal)
    assert.equal(result.kind,'music')
    assert.deepEqual(f.events,['prepare','stop','expert','restore','prepare','stop','expert','restore'])
    f.change()
    await assert.rejects(f.host.execute(call,new AbortController().signal),/expert-not-qualified/)
  }finally{await rm(root,{ recursive:true,force:true })}
})
test('payload and attachment contract must agree before any GPU handoff',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-expert-host-'))
  try{
    const f=fixture(root)
    await assert.rejects(f.host.execute({ ...call,request:{ ...call.request,modality:'image' } },new AbortController().signal),/invalid/)
    assert.deepEqual(f.events,[])
  }finally{await rm(root,{ recursive:true,force:true })}
})


test('explicit authorized first use qualifies fixed fixture before actual work, later use reuses proof',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-expert-host-'))
  try{
    const f=fixture(root)
    const userCall={ ...call,payload:{ kind:'music' as const,description:'User request',seconds:15,seed:43 } }
    const outcome=await f.host.executeForAuthorizedRequest(userCall,new AbortController().signal)
    assert.equal(outcome.kind,'music')
    assert.deepEqual(f.events,['prepare','prepare','stop','expert','expert','restore'])
    await f.host.executeForAuthorizedRequest(userCall,new AbortController().signal)
    assert.deepEqual(f.events,['prepare','prepare','stop','expert','expert','restore','prepare','stop','expert','restore'])
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('first request can use one prepared native server for fixture then authorized data',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-expert-host-'))
  try{
    const f=fixture(root)
    const host=new LocalExpertHost({ ...f.deps,
      preparePair:async(first,second)=>{
        assert.equal(first.payload.kind,'music')
        assert.equal(second.payload.kind,'music')
        if(first.payload.kind!=='music'||second.payload.kind!=='music')throw Error('bad test payload')
        assert.equal(first.payload.description,'Synthetic original fixture')
        assert.equal(second.payload.description,'Actual user request')
        f.events.push('prepare-pair')
        return { fixtureInputHash:hash('d'),requestInputHash:hash('f'),
          execute:async(_signal,checkFixture)=>{
            f.events.push('start-server')
            const qualified={ kind:'music' as const,audio:Buffer.from('fixture only'),receipt:{},outputHash:hash('e') }
            checkFixture(qualified)
            f.events.push('actual-request','close-server')
            return { qualified,value:{ ...qualified,audio:Buffer.from('actual test only'),outputHash:hash('1') } }
          } }
      } })
    const out=await host.executeForAuthorizedRequest({ ...call,payload:{ kind:'music',description:'Actual user request',seconds:15,seed:43 } },new AbortController().signal)
    assert.equal(out.kind,'music')
    assert.deepEqual(f.events,['prepare-pair','stop','start-server','actual-request','close-server','restore'])
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('a failed fixed fixture cannot send the requested payload or publish qualification',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-expert-host-'))
  try{
    const f=fixture(root)
    let actual=false
    const host=new LocalExpertHost({ ...f.deps,
      prepare:async input=>({ inputHash:hash('d'),execute:async()=>{
        if(input.payload.kind!=='music')throw Error('bad test payload')
        if(input.payload.description==='Actual user request')actual=true
        return { kind:'music',audio:Buffer.from('invalid'),receipt:{},outputHash:'not-a-hash' }
      } }) })
    await assert.rejects(host.executeForAuthorizedRequest({ ...call,payload:{ kind:'music',description:'Actual user request',seconds:15,seed:43 } },new AbortController().signal),/expert-fixture-output-invalid/)
    assert.equal(actual,false)
    await assert.rejects(host.execute(call,new AbortController().signal),/expert-not-qualified/)
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('retired medical expert cannot prepare an adapter or take GPU even with an old request',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-expert-retired-'))
  try{
    const f=fixture(root)
    const old:HostExpertCall={ request:{ expertId:'medgemma-fast',modality:'text',intent:'analyze',locale:'es-DO',attachments:[] },
      payload:{ kind:'medical',question:'synthetic',images:[] } }
    await assert.rejects(f.host.executeForAuthorizedRequest(old,new AbortController().signal),/unknown-expert/)
    assert.deepEqual(f.events,[])
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('music qualification duration error identifies the internal fixture, not the user lyrics',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-expert-host-'))
  try{
    const f=fixture(root)
    let actual=false
    const host=new LocalExpertHost({ ...f.deps,prepare:async input=>({ inputHash:hash('d'),execute:async()=>{
      if(input.payload.kind==='music'&&input.payload.seed!==42)actual=true
      throw Error('music-duration-mismatch: requested 15s, actual 11.600s')
    } }) })
    await assert.rejects(host.executeForAuthorizedRequest({ ...call,payload:{ kind:'music',description:'Original user request',seconds:60,seed:43 } },new AbortController().signal),/prueba interna.*no se inició la pista solicitada.*11\.600s/u)
    assert.equal(actual,false)
  }finally{await rm(root,{ recursive:true,force:true })}
})
