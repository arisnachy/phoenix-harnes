import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp,readFile,writeFile,rm,mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { storeApprovedSeriesMusic, recallSeriesMusic, saveSeriesMusicIdentity, pinEpisodeMusic, stageSeriesScore, type MusicAssetRef } from '../src/series-music-library.ts'
const hash=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex')
function wav(frequency=440){
  const sr=48000,samples=sr*2,b=Buffer.alloc(44+samples*4)
  b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16)
  b.writeUInt16LE(1,20);b.writeUInt16LE(2,22);b.writeUInt32LE(sr,24);b.writeUInt32LE(sr*4,28)
  b.writeUInt16LE(4,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(samples*4,40)
  for(let i=0;i<samples;i++){const v=Math.round(1300*Math.sin(2*Math.PI*frequency*i/sr));b.writeInt16LE(v,44+i*4);b.writeInt16LE(v,46+i*4)}
  return b
}
const rights={ license:'own-original' as const,commercialUse:'cleared' as const,source:'Original synthetic test composition',
  sourceType:'owner-original' as const,rightsEvidenceSha:hash('rights'),loopSafe:true }
const approval=(bytes:Buffer)=>({ candidateSha:hash(bytes),approvalEvidenceSha:hash('owner-approval'),decision:'approved' as const })
const signal=new AbortController().signal
async function asset(root:string,id:string,role:'opening-theme'|'ending-theme'|'main-theme'|'character-leitmotif'|'variation',v:string,f:number,variantOf?:MusicAssetRef){
  const bytes=wav(f)
  return await storeApprovedSeriesMusic(root,'faro',{ id,version:v,role,motifFamily:'elena',title:id,rights,approval:approval(bytes),
    ...(variantOf?{ variantOf }:{}),bytes },signal)
}
test('approved original versions and seasonal variation are immutable and episode-pinned',async()=>{
  const root=await mkdtemp(join(tmpdir(),'music-identity-'))
  try{
    const a=await asset(root,'opening','opening-theme','v1',440),b=await asset(root,'ending','ending-theme','v1',330)
    const m=await asset(root,'main','main-theme','v1',220),l=await asset(root,'elena','character-leitmotif','v1',550)
    const v=await asset(root,'elena-triste','variation','v2',400,l)
    const identity=await saveSeriesMusicIdentity(root,'faro',{ version:'v1',approvalEvidenceSha:hash('identity'),
      defaults:{ opening:a,ending:b,mainTheme:m,motifs:{ elena:l } },seasons:[{ season:2,motifs:{ elena:v } }] },signal)
    const p1=await pinEpisodeMusic(root,'faro',1,1,identity,signal)
    const p2=await pinEpisodeMusic(root,'faro',2,2,identity,signal)
    assert.equal(p1.selection.motifs.elena?.sha256,l.sha256);assert.equal(p2.selection.motifs.elena?.sha256,v.sha256)
    assert.equal((await recallSeriesMusic(root,'faro',a,signal)).metadata.sha256,a.sha256)
    await assert.rejects(()=>recallSeriesMusic(root,'faro',{ ...a,sha256:hash('forged') },signal))
    await assert.rejects(()=>asset(root,'opening','opening-theme','v1',441))
    await assert.rejects(()=>pinEpisodeMusic(root,'faro',1,2,identity,signal))
  }finally{await rm(root,{ recursive:true,force:true })}
})
test('bad WAV, unapproved rights or generated claim without qualification rejected; no fabricated assets',async()=>{
  const root=await mkdtemp(join(tmpdir(),'music-identity-'))
  try{
    const bytes=wav()
    const base={ id:'opening',version:'v1',role:'opening-theme' as const,motifFamily:'faro',title:'Opening',rights,approval:approval(bytes),bytes }
    await assert.rejects(()=>storeApprovedSeriesMusic(root,'faro',{ ...base,bytes:Buffer.from('false wav') },signal))
    await assert.rejects(()=>storeApprovedSeriesMusic(root,'faro',{ ...base,rights:{ ...rights,sourceType:'qualified-local-generator' } },signal))
    await assert.rejects(()=>storeApprovedSeriesMusic(root,'faro',{ ...base,approval:{ ...base.approval,candidateSha:hash('other') } },signal))
  }finally{await rm(root,{ recursive:true,force:true })}
})
test('existing sound director contract: exact approved theme on global cue, not shot restart, preserve native receipts',async()=>{
  const root=await mkdtemp(join(tmpdir(),'music-identity-'))
  try{
    const a=await asset(root,'opening','opening-theme','v1',440),b=await asset(root,'ending','ending-theme','v1',330)
    const m=await asset(root,'main','main-theme','v1',220)
    const identity=await saveSeriesMusicIdentity(root,'faro',{ version:'v1',approvalEvidenceSha:hash('identity'),
      defaults:{ opening:a,ending:b,mainTheme:m,motifs:{} },seasons:[] },signal)
    const pin=await pinEpisodeMusic(root,'faro',1,1,identity,signal)
    const job=join(root,'job');await mkdir(job)
    const native=wav(100),nativeSha=hash(native);await writeFile(join(job,'native.wav'),native)
    const scoreInput={ native:{ path:'native.wav',sha256:nativeSha },
      totalFrames:48,shots:[{ id:'shot-1',firstFrame:0,lastExclusive:24,expectedLines:[{ id:'test-line',speaker:'Elena',text:'Synthetic timing witness' }] },
        { id:'shot-2',firstFrame:24,lastExclusive:48,expectedLines:[] }],cues:[{ id:'main-global',slot:'mainTheme',startFrame:0,endFrame:48,gainDb:-24 }],
      speech:{ version:1 as const,nativeSha256:nativeSha,method:'dual-local-asr' as const,status:'corroborated' as const,evidenceSha256:hash('synthetic-timed-ear-receipt'),lines:[{ id:'test-line',speaker:'Elena',text:'Synthetic timing witness',startFrame:8,endFrame:13,latestEndFrame:14 }] },
      nativeCommercialStatus:'cleared' as const }
    const result=await stageSeriesScore(root,'faro',pin,job,scoreInput,signal)
    await assert.rejects(()=>stageSeriesScore(root,'faro',pin,job,{ ...scoreInput,cues:[{ ...{ id:'opening-cue',startFrame:0,endFrame:48,gainDb:-24 },slot:'opening' }] },signal))
    assert.equal(result.plan.layers.length,1);assert.equal(result.plan.layers[0]?.endFrame,48)
    const rightsAsset=Object.values(result.rights.assets)[0];assert.ok(rightsAsset)
    assert.equal(hash(await readFile(join(job,rightsAsset.path))),m.sha256)
    assert.equal(hash(await readFile(join(job,'native.wav'))),nativeSha)
    assert.equal(result.rights.nativeSha256,nativeSha)
    assert.equal(result.approved,false)
    if(process.env.PHOENIX_TEST_SOUND_DIRECTOR){
      await promisify(execFile)('python',['-B',process.env.PHOENIX_TEST_SOUND_DIRECTOR,'--root',job,'--plan',result.directorInputs.plan,
        '--rights',result.directorInputs.rights,'--speech',result.directorInputs.speech,'--output','audio-candidate'],
      { timeout:30000,windowsHide:true })
      const evidence=JSON.parse((await readFile(join(job,'audio-candidate','sound-director-evidence.json'))).toString('utf8')) as {
        approved:boolean
        nativeSha256:string
        technical:{ nativeGain:number;samples:number;speechDuckedWindows:number }
      }
      assert.equal(evidence.approved,false);assert.equal(evidence.nativeSha256,nativeSha)
      assert.equal(evidence.technical.nativeGain,1);assert.equal(evidence.technical.samples,96000)
      assert.equal(evidence.technical.speechDuckedWindows,1)
      assert.equal(hash(await readFile(join(job,'native.wav'))),nativeSha)
    }
  }finally{await rm(root,{ recursive:true,force:true })}
})
