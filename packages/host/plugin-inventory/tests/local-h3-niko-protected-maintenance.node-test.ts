import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createH3ReceiptStore } from '../src/local-h3-receipts.ts'
import { runNikoProtectedMaintenance } from '../src/local-h3-niko-protected-maintenance.ts'

const sha = (value: Buffer|string) => createHash('sha256').update(value).digest('hex')
const signal = new AbortController().signal
async function fixture() {
  const root=await realpath(await mkdtemp(join(tmpdir(),'niko-protected-maintenance-')))
  const media=join(root,'media'),archive=join(media,'protected-audio-qualification-v1')
  const requestId=randomUUID(),requestDir=join(archive,'requests',requestId)
  const episodeId='test-episode',planRevisionSha=sha('plan'),episode=join(media,'phoenix-niko-production-v1',episodeId)
  const baseDir=join(root,'runtime','base'),variantDir=join(root,'runtime','variant')
  await Promise.all([requestDir,episode,baseDir,variantDir].map(path=>mkdir(path,{ recursive:true })))
  const store=createH3ReceiptStore(episode),acceptedPrefix:string[]=[]
  const video=Buffer.from('fixture-video'),latent=Buffer.from('fixture-latent')
  for(let ordinal=1;ordinal<=2;ordinal++){
    const attemptId='old-'+ordinal,dir=join(episode,'h3-receipts-v1','attempts',attemptId)
    await mkdir(dir,{ recursive:true });await writeFile(join(dir,'video.mp4'),video);await writeFile(join(dir,'av.safetensors'),latent)
    const candidate=await store.recordCandidate({ attemptId,planSha:planRevisionSha,ordinal,shotId:'shot-'+ordinal,
      video:{ sha:sha(video),bytes:video.length },latent:{ sha:sha(latent),bytes:latent.length },
      ...(ordinal===2?{ parent:{ ordinal:1,acceptanceSha:acceptedPrefix[0]! } }:{}) })
    const accepted=await store.accept(candidate,async()=>({ decision:'verified',picture:true,voice:true,clocks:true }))
    acceptedPrefix.push(accepted.acceptanceSha)
  }
  const artifacts={ groupSha:sha('group'),speakerSha:sha('speaker'),openingGuideSha:sha('opening'),
    voiceGuideSha:sha('voice'),timelineSha:sha('timeline'),ambientSourceSha:sha('ambient'),preflightSha:sha('preflight') }
  for(const [name,value] of [['cast-group.png','group'],['speaker.png','speaker'],['opening-guide.png','opening'],
    ['voice-guide.wav','voice'],['timeline.wav','timeline'],['ambient.wav','ambient'],['preflight.json','preflight']]){
    await writeFile(join(requestDir,name!),value!)
  }
  const pins={ baseRuntimeSha:sha('base'),runtimeSha:sha('variant'),modelSha:sha('model'),graphPolicySha:sha('graph') }
  const request={ version:1,scope:'protected-audio-qualification-only',requestId,episodeId,planRevisionSha,ordinal:3,
    acceptedPrefix,variantName:'variant',runtimeSha:pins.runtimeSha,prompt:'Original protected speech.',seed:44,
    voiceStartFrame:10,ambience:'verified-source',...artifacts }
  const markerPath=join(root,'marker.json')
  async function authorize(value:typeof request=request){
    const bytes=Buffer.from(JSON.stringify(value));await writeFile(join(requestDir,'request.json'),bytes)
    await writeFile(markerPath,JSON.stringify({ version:1,mode:'owner-authorized-protected-audio-qualification',requestId,requestSha:sha(bytes) }))
  }
  const events:string[]=[];let idle=true
  const worker={ fingerprintNikoRuntime:async()=>pins.baseRuntimeSha,
    fingerprintNikoProtectedRuntime:async()=>({ baseRuntimeSha:pins.baseRuntimeSha,runtimeSha:pins.runtimeSha }),
    verifyNikoProtectedNodePack:async()=>sha('node'),nikoProtectedGraphPolicySha:()=>pins.graphPolicySha,
    validateNikoProtectedQualificationInput:()=>{events.push('preflight')},
    renderNikoProtectedQualificationCandidate:async(input:Record<string,unknown>)=>{
      events.push('render');assert.equal((input.runtime as { approved:boolean }).approved,false)
      assert.equal(input.attemptRoot,archive);assert.equal(input.shotId,'shot-3')
      const attempt=join(archive,requestId);await mkdir(attempt)
      const videoSha=sha('new candidate')
      await writeFile(join(attempt,'protected-audio-proof.json'),JSON.stringify({ scope:'qualification-only',productionApproved:false,videoSha }))
      return { attemptId:requestId,status:'candidate',scope:'protected-audio-qualification-only',video:{ sha:videoSha } }
    } }
  const local={ withImageGpuTurn:async<T>(fn:()=>Promise<T>)=>{events.push('lease');try{return await fn()}finally{events.push('restore')}} }
  const deps={ mediaRoot:media,markerPath,selection:{ baseDir,baseRuntimeSha:pins.baseRuntimeSha,modelSha:pins.modelSha },
    worker,local,idle:async()=>idle,signal }
  return { root,request,requestDir,markerPath,store,events,deps,authorize,setIdle:(value:boolean)=>{idle=value} }
}

test('an owner marker claims one isolation-only attempt inside the managed lease and preserves accepted frames',async()=>{
  const f=await fixture()
  try{
    assert.equal(await runNikoProtectedMaintenance(f.deps),'absent');assert.deepEqual(f.events,[])
    await f.authorize();f.setIdle(false)
    assert.equal(await runNikoProtectedMaintenance(f.deps),'busy');assert.deepEqual(f.events,[])
    f.setIdle(true)
    assert.equal(await runNikoProtectedMaintenance(f.deps),'candidate')
    assert.deepEqual(f.events,['preflight','lease','render','restore'])
    const q=JSON.parse(await readFile(join(f.requestDir,'result.json'),'utf8'))
    assert.equal(q.productionApproved,false)
    assert.equal(await f.store.accepted(f.request.planRevisionSha,3),undefined)
    assert.equal(await f.store.accepted(f.request.planRevisionSha,2).then(x=>x?.acceptanceSha),f.request.acceptedPrefix[1])
    assert.equal(await runNikoProtectedMaintenance(f.deps),'already-attempted')
    assert.equal(f.events.filter(x=>x==='render').length,1)
  }finally{await rm(f.root,{ recursive:true,force:true })}
})

test('changed prefix or source bytes cannot acquire the media lease',async()=>{
  const f=await fixture()
  try{
    await f.authorize({ ...f.request,acceptedPrefix:[sha('wrong'),f.request.acceptedPrefix[1]!] })
    await assert.rejects(runNikoProtectedMaintenance(f.deps),/prefix/i)
    await f.authorize();await writeFile(join(f.requestDir,'timeline.wav'),'tampered')
    await assert.rejects(runNikoProtectedMaintenance(f.deps),/artifact/i)
    assert.ok(!f.events.includes('lease'))
  }finally{await rm(f.root,{ recursive:true,force:true })}
})
