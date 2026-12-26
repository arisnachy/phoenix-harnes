import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseEpisodeMusicPlan } from '../src/series-music-library.ts'
test('episode music request must explicitly pin existing identity hash, season and exact global cue clock',()=>{
  const plan={ season:1,identity:{ version:'v1',sha256:'a'.repeat(64) },cues:[{ id:'main-global',slot:'mainTheme',startFrame:0,endFrame:288,gainDb:-24 }] }
  assert.deepEqual(parseEpisodeMusicPlan(plan,288),plan)
  assert.equal(parseEpisodeMusicPlan(undefined,288),undefined)
  assert.throws(()=>parseEpisodeMusicPlan({ ...plan,identity:{ version:'latest',sha256:'' } },288))
  assert.throws(()=>parseEpisodeMusicPlan({ ...plan,cues:[{ ...plan.cues[0],endFrame:289 }] },288))
  assert.throws(()=>parseEpisodeMusicPlan({ ...plan,cues:[{ ...plan.cues[0],slot:'opening' }] },288))
})

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { storeApprovedSeriesMusic, saveSeriesMusicIdentity, listSeriesMusicCatalogue } from '../src/series-music-library.ts'
import { advanceStoredEpisode, readStoredEpisodeCheckpoint } from '../src/video-episode-ledger.ts'
const hash=(data:Buffer|string)=>createHash('sha256').update(data).digest('hex')
function wav(){
  const sr=48000,b=Buffer.alloc(44+sr*4)
  b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16)
  b.writeUInt16LE(1,20);b.writeUInt16LE(2,22);b.writeUInt32LE(sr,24);b.writeUInt32LE(sr*4,28)
  b.writeUInt16LE(4,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(sr*4,40)
  for(let i=0;i<sr;i++){const v=Math.round(1000*Math.sin(2*Math.PI*220*i/sr));b.writeInt16LE(v,44+i*4);b.writeInt16LE(v,46+i*4)}
  return b
}
test('episode catalogue and exact approved music pin survive resume; native result never claims music mixed',async()=>{
  const root=await mkdtemp(join(tmpdir(),'music-episode-'))
  const signal=new AbortController().signal,key={ seriesId:'faro',episode:1 }
  try{
    assert.equal((await listSeriesMusicCatalogue(root,key.seriesId,signal)).status,'no-approved-identity')
    const bytes=wav()
    const add=(id:string,role:'opening-theme'|'ending-theme'|'main-theme')=>storeApprovedSeriesMusic(root,key.seriesId,{
      id,version:'v1',role,title:id,motifFamily:'faro',bytes,
      rights:{ license:'own-original',commercialUse:'cleared',source:'Synthetic original',sourceType:'owner-original',
        rightsEvidenceSha:hash('synthetic rights'),loopSafe:true },
      approval:{ decision:'approved',candidateSha:hash(bytes),approvalEvidenceSha:hash('synthetic approval') },
    },signal)
    const opening=await add('opening','opening-theme'),ending=await add('ending','ending-theme'),mainTheme=await add('main','main-theme')
    const identity=await saveSeriesMusicIdentity(root,key.seriesId,{ version:'v1',approvalEvidenceSha:hash('identity'),
      defaults:{ opening,ending,mainTheme,motifs:{} },seasons:[] },signal)
    const catalogue=await listSeriesMusicCatalogue(root,key.seriesId,signal)
    assert.equal(catalogue.identities[0]?.sha256,identity.sha256)
    const musicPlan={ season:1,identity,cues:[{ id:'global',slot:'mainTheme',startFrame:0,endFrame:288,gainDb:-24,loop:true }] }
    const draft={ cast:'Ana y Tom, personajes originales.',imagePrompt:'Ana mira una puerta.',videoPrompt:'Dos personajes conversan.',
      durationSeconds:12,scenes:['Ana espera','Tom vuelve'],dialogue:['Hola','Adios'],
      nativeAudio:{ language:'Spanish',voice:'Local',soundscape:'Quiet room',music:'N/A' },musicPlan }
    const pending=await advanceStoredEpisode(root,key,draft,signal,async(plan)=>{
      assert.equal('musicPlan' in plan,false)
      return { completed:1,total:2 }
    })
    assert.equal(pending.musicStatus?.status,'pinned')
    const checkpoint=await readStoredEpisodeCheckpoint(root,key)
    assert.equal(checkpoint?.status.musicStatus?.identity.sha256,identity.sha256)
    const master=Buffer.from([0,0,0,12,102,116,121,112,105,115,111,109])
    const final=await advanceStoredEpisode(root,key,undefined,signal,async()=>master)
    assert.equal(final.musicStatus?.status,'pending-evidence')
    assert.ok(final.path);assert.deepEqual(await readFile(final.path),master)
    const resume=await advanceStoredEpisode(root,key,undefined,signal,async()=>{throw Error('Must not rerender')})
    assert.equal(resume.musicStatus?.status,'pending-evidence')
  }finally{await rm(root,{ recursive:true,force:true })}
})
