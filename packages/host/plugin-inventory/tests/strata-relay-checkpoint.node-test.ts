import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp,writeFile,readFile,rm,readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveRelayCheckpoint,restoreRelayCheckpoint,discardRelayCheckpoint, wrapRelayCheckpointHooks } from '../src/local-model/strata-relay-checkpoint.ts'

const owner={ id:'strata:swift',hash:'a'.repeat(64) }
const base='http://127.0.0.1:58424/v1'
test('only the exact native checkpoint is restored, under the same profile, and then discarded',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'phoenix-strata-relay-'))
  try{
    const events:string[]=[]
    const io=async (endpoint:string,filename?:string)=>{
      events.push(endpoint)
      if(endpoint==='/slots')return [{ id:0,is_processing:false,n_prompt_tokens:42840 }]
      assert.match(filename??'',/^phoenix-relay-[0-9a-f-]+\.bin$/)
      if(!filename)throw Error('missing filename')
      if(endpoint.includes('save')){
        await writeFile(join(dir,filename),'native snapshot bytes',{ flag:'wx' })
        return { id_slot:0,filename,n_saved:42840,n_written:21,timings:{ save_ms:5 } }
      }
      assert.equal(await readFile(join(dir,filename),'utf8'),'native snapshot bytes')
      return { id_slot:0,filename,n_restored:42840,n_read:21,timings:{ restore_ms:7 } }
    }
    const signal=new AbortController().signal
    const checkpoint=await saveRelayCheckpoint(dir,base,owner,signal,io)
    assert.ok(checkpoint)
    assert.equal(checkpoint.tokens,42840)
    await assert.rejects(restoreRelayCheckpoint(checkpoint,base,{ ...owner,hash:'b'.repeat(64) },signal,io),/profile/)
    assert.deepEqual(events,['/slots','/slots/0?action=save'])
    await restoreRelayCheckpoint(checkpoint,base,owner,signal,io)
    assert.deepEqual(events,['/slots','/slots/0?action=save','/slots/0?action=restore'])
    await discardRelayCheckpoint(checkpoint)
    assert.deepEqual(await readdir(dir),[])
  }finally{await rm(dir,{ recursive:true,force:true })}
})
test('busy, short and unknown slots never send a save; remote URL is rejected',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'phoenix-strata-relay-'))
  try{
    const signal=new AbortController().signal
    for(const slot of [
      { id:0,is_processing:true,n_prompt_tokens:42840 },
      { id:0,is_processing:false,n_prompt_tokens:20 },
      { id:0,n_prompt_tokens:42840 },
    ]){
      const calls:string[]=[]
      const result=await saveRelayCheckpoint(dir,base,owner,signal,async (endpoint)=>{calls.push(endpoint);return [slot]})
      assert.equal(result,undefined)
      assert.deepEqual(calls,['/slots'])
    }
    await assert.rejects(saveRelayCheckpoint(dir,'https://example.com/v1',owner,signal,async()=>{throw Error('should not send')}),/loopback/)
  }finally{await rm(dir,{ recursive:true,force:true })}
})

test('relay saves before stopping, restores after base resumes, and discards on success',async()=>{
  const seen:string[]=[]
  const checkpoint={ root:'test',filename:'test',owner,tokens:42840,bytes:21,sha256:'c'.repeat(64),saveMs:1 }
  const hooks=wrapRelayCheckpointHooks({
    stop:async()=>{seen.push('stop')},
    resume:async()=>{seen.push('resume')},
    current:()=>({ baseUrl:base,owner }),
    save:async()=>{seen.push('save');return checkpoint},
    restore:async()=>{seen.push('restore')},
    discard:async()=>{seen.push('discard')},
  },new AbortController().signal)
  await hooks.stop()
  await hooks.resume()
  assert.deepEqual(seen,['save','stop','resume','restore','discard'])
})

test('relay never restores a checkpoint into a different base identity',async()=>{
  const seen:string[]=[]
  let now=owner
  const checkpoint={ root:'test',filename:'test',owner,tokens:42840,bytes:21,sha256:'c'.repeat(64),saveMs:1 }
  const hooks=wrapRelayCheckpointHooks({
    stop:async()=>{},
    resume:async()=>{now={ ...owner,hash:'b'.repeat(64) }},
    current:()=>({ baseUrl:base,owner:now }),
    save:async()=>checkpoint,
    restore:async()=>{seen.push('restore')},
    discard:async()=>{seen.push('discard')},
  },new AbortController().signal)
  await hooks.stop()
  await hooks.resume()
  assert.deepEqual(seen,['discard'])
})
