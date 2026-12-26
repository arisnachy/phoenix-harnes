import { cinemaCreativeLenses, formatAcceptedCinemaExperience } from '../src/local-h3-cinema-adaptive.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { buildAdaptiveCinemaBrief, reviewAdaptiveCinemaPlan, approvedCinemaMemory, recordApprovedCinemaLesson, readCinemaLessons, cinemaObservationSha } from '../src/local-h3-cinema-adaptive.ts'

const signal=new AbortController().signal
const short={ imagePrompt:'A bakery',videoPrompt:'Anime at night',visualStyle:'Anime',durationSeconds:8,scenes:['[cast: Ana] [state-in: at counter] picks bag [state-out: at counter with bag]','[cast: Ana] [state-in: at counter with bag] [speaker: Ana] walks to door [state-out: at door with bag]'],dialogue:['','Gracias.'] }
test('short scene scales to at most three roles, one request; complex long scenes use only necessary roles',async()=>{
  const a=buildAdaptiveCinemaBrief(short)
  assert.ok(a.roles.length>0 && a.roles.length<=3)
  assert.ok(a.roles.includes('continuity'))
  const complex={ ...short,durationSeconds:60,scenes:Array.from({ length:15 },(_,i)=>'[cast: Ana, Luis] Shot '+i+' camera motion, reverses, flashback, revelation, music and crowd') }
  const b=buildAdaptiveCinemaBrief(complex,{ flashback:true,complexActing:true,multipleSpeakers:true,
    complexSound:true,spatialRisk:true,multishotEdit:true,resourceBudget:true })
  assert.ok(b.roles.includes('writer')&&b.roles.includes('camera')&&b.roles.includes('sound')&&b.roles.includes('producer'))
  assert.ok(b.roles.length<=8)
  assert.equal(new Set(b.roles).size,b.roles.length)
  let calls=0
  const result=await reviewAdaptiveCinemaPlan(short,{ signal,review:async (brief)=>{calls++;assert.equal(brief.invariantSha,a.invariantSha);return { invariantSha:brief.invariantSha,decision:'pass',findings:[] }} })
  assert.equal(calls,1)
  assert.equal(result.status,'pass')
  assert.equal(result.plan,short)
})
test('one bounded proposed revision retains dialogue, authored continuity, camera cut and style; rejects unsafe changes',async()=>{
  const revised=short.scenes.map((s,i)=>i?s.replace('walks to door','walks visibly to door while holding bag'):s)
  const answer=async (scenes:string[])=>reviewAdaptiveCinemaPlan(short,{ signal,validateRevision:()=>true,review:async brief=>({ invariantSha:brief.invariantSha,decision:'revise',findings:[{ role:'continuity',shot:2,reason:'Make movement visible',evidence:'walks to door' }],revisedScenes:scenes }) })
  const good=await answer(revised)
  assert.equal(good.status,'revised'); assert.deepEqual(good.plan.dialogue,short.dialogue); assert.equal(good.plan.visualStyle,'Anime'); assert.equal(short.scenes[1]?.includes('visibly'),false)
  const bad=await answer(revised.map((s,i)=>i?s.replace('[speaker: Ana]','[speaker: Luis]'):s))
  assert.equal(bad.status,'unresolved'); assert.equal(bad.plan,short)
  const wrong=await answer(revised.map((s,i)=>i?s.replace('[state-out: at door with bag]','[state-out: outside without bag]'):s))
  assert.equal(wrong.status,'unresolved')
  const noHost=await reviewAdaptiveCinemaPlan(short,{ signal,review:async b=>({ invariantSha:b.invariantSha,decision:'revise',findings:[],revisedScenes:revised }) })
  assert.equal(noHost.status,'unresolved')
})
const digest=(input:string|Buffer)=>createHash('sha256').update(input).digest('hex')
const gates={ visual:'pass',audio:'pass',continuity:'pass',lipSync:'pass' } as const
const projectId='series-lucia'
const makeObservation=(shot:number,storyTime:number,value:string,reveals:string[]=[])=>({ shot,storyTime,style:'Anime',states:[{ entity:'cup',attribute:'location',value }],facts:[{ id:'secret-key',value:'Lucia knows the key',knownBy:['Lucia'] }],audienceReveals:reveals,lessons:[{ code:'preserve-prop',value:'Maintain hand position across change of camera' }] })
test('ledger only records independent actual video approval and chronological vs audience memory remain separate',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-cinema-adaptive-'))
  try{
    const media=join(root,'media'),ledger=join(root,'ledger')
    await mkdir(media)
    const mp4=join(media,'three.mp4'),bytes=Buffer.from('0000ftypfixture-only')
    await writeFile(mp4,bytes)
    const sha=digest(bytes)
    const entry={ projectId,videoPath:mp4,candidateSha:sha,dialogueRequired:true,observation:makeObservation(2,20,'in hand',['secret-key']) }
    const trusted=(request:{ projectId:string;shot:number;observationSha:string })=>Promise.resolve({ projectId:request.projectId,shot:request.shot,observationSha:request.observationSha,artifactSha:sha,reviewerId:'vision-qa',producerId:'generator',receiptSha:digest('receipt'),gates,independentlyApproved:true as const,observationsVerified:true as const })
    await assert.rejects(recordApprovedCinemaLesson(entry,{
      mediaRoot:media,ledgerRoot:ledger,verifyIndependentApproval:async()=>undefined,signal }))
    await assert.rejects(recordApprovedCinemaLesson(entry,{ mediaRoot:media,ledgerRoot:ledger,verifyIndependentApproval:async r=>({ ...await trusted(r),reviewerId:'generator' }),signal }))
    await assert.rejects(recordApprovedCinemaLesson(entry,{ mediaRoot:media,ledgerRoot:ledger,verifyIndependentApproval:async r=>({ ...await trusted(r),artifactSha:digest('wrong') }),signal }))
    const a=await recordApprovedCinemaLesson(entry,{ mediaRoot:media,ledgerRoot:ledger,verifyIndependentApproval:trusted,signal })
    assert.equal(a.candidateSha,sha)
    await recordApprovedCinemaLesson({ ...entry,observation:makeObservation(1,10,'table') },{ mediaRoot:media,ledgerRoot:ledger,verifyIndependentApproval:trusted,signal })
    const entries=await readCinemaLessons(ledger,projectId)
    assert.equal(entries.length,2)
    const flashback=approvedCinemaMemory(entries,{ projectId,storyTime:15,audienceThroughShot:2 })
    assert.deepEqual(flashback.states,[{ entity:'cup',attribute:'location',value:'table' }])
    assert.deepEqual(flashback.audienceFacts,['secret-key'])
    const beforeReveal=approvedCinemaMemory(entries,{ projectId,storyTime:25,audienceThroughShot:1 })
    assert.equal(beforeReveal.states[0]?.value,'in hand')
    assert.deepEqual(beforeReveal.audienceFacts,[])
    await writeFile(mp4,'tampered')
    await assert.rejects(recordApprovedCinemaLesson({ ...entry,observation:makeObservation(3,30,'bag') },{ mediaRoot:media,ledgerRoot:ledger,verifyIndependentApproval:trusted,signal }))
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('silent simple scene uses continuity only; approved footage is unchanged, invented evidence is rejected',async()=>{
  const quiet={ ...short,durationSeconds:4,scenes:['[cast: Ana] stands still'],dialogue:[] }
  assert.deepEqual(buildAdaptiveCinemaBrief(quiet).roles,['continuity'])
  const revise=async (evidence:string,approvedOrdinals:number[])=>reviewAdaptiveCinemaPlan(short,{
    signal,approvedOrdinals,validateRevision:()=>true,
    review:async brief=>({ invariantSha:brief.invariantSha,decision:'revise',findings:[{ role:'continuity',shot:2,reason:'Improve staging',evidence }],
      revisedScenes:short.scenes.map((s,i)=>i?s.replace('walks to door','walks slowly to door'):s) }) })
  assert.equal((await revise('walks to door',[2])).status,'unresolved')
  assert.equal((await revise('an invented observation',[])).status,'unresolved')
  const ctrl=new AbortController()
  await assert.rejects(reviewAdaptiveCinemaPlan(short,{ signal:ctrl.signal,review:async()=>{ctrl.abort();return new Promise(()=>{})} }))
})
test('a valid-looking approval cannot hide a failed lip-sync, unknown audio, wrong observation, wrong shot or non-MP4',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-cinema-approvals-'))
  try{
    const media=join(root,'media'),ledger=join(root,'ledger')
    await mkdir(media)
    const mp4=join(media,'actual.mp4'),bytes=Buffer.from('0000ftypfixture-only')
    await writeFile(mp4,bytes)
    const sha=digest(bytes),observation=makeObservation(1,10,'table')
    const entry={ projectId,videoPath:mp4,candidateSha:sha,dialogueRequired:true,observation }
    assert.equal(cinemaObservationSha(observation).length,64)
    const trusted={ artifactSha:sha,reviewerId:'vision-qa',producerId:'generator',receiptSha:digest('receipt'),projectId,shot:1,observationSha:cinemaObservationSha(observation),gates,independentlyApproved:true as const,observationsVerified:true as const }
    for(const patch of [{ gates:{ ...gates,lipSync:'not-applicable' as const } },{ gates:{ ...gates,audio:'unclear' as const } },{ observationSha:digest('invented') },{ shot:2 }])
      await assert.rejects(recordApprovedCinemaLesson(entry,{
        mediaRoot:media,ledgerRoot:ledger,signal,verifyIndependentApproval:async()=>({ ...trusted,...patch }) }))
    const rec=await recordApprovedCinemaLesson(entry,{
      mediaRoot:media,ledgerRoot:ledger,signal,verifyIndependentApproval:async()=>trusted })
    const same=await recordApprovedCinemaLesson(entry,{
      mediaRoot:media,ledgerRoot:ledger,signal,verifyIndependentApproval:async()=>trusted })
    assert.equal(same.digest,rec.digest)
    const other=makeObservation(1,10,'bag')
    await assert.rejects(recordApprovedCinemaLesson({ ...entry,observation:other },{
      mediaRoot:media,ledgerRoot:ledger,signal,
      verifyIndependentApproval:async()=>({ ...trusted,observationSha:cinemaObservationSha(other) }) }))
    const recordPath=join(ledger,projectId,'shot-000001.json')
    await writeFile(recordPath,JSON.stringify({ ...rec,observation:other }))
    await assert.rejects(readCinemaLessons(ledger,projectId))
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('creative lenses are advisory, genre-specific, and preserve requested style and duration',()=>{
  const horror={ ...short,visualStyle:'anime psychological horror' }
  const normal=cinemaCreativeLenses(short)
  const lens=cinemaCreativeLenses(horror)
  assert.match(lens,/negative space/)
  assert.doesNotMatch(normal,/negative space/)
  assert.match(lens,/intentional|deliberate repetition/)
  assert.match(lens,/Never diagnose/)
  assert.match(buildAdaptiveCinemaBrief(horror).roleLenses,/negative space/)
  assert.equal(buildAdaptiveCinemaBrief(horror).invariants.durationSeconds,horror.durationSeconds)
  assert.equal(formatAcceptedCinemaExperience([],{ revisionSha:'a'.repeat(64),beforeOrdinal:2 }),'')
})
