import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildNiko12AudioScope, assessNiko12MasterAudio } from '../src/local-h3-niko-master-audio.ts'
const clock=(keepFrames:number,continuation:boolean,speaker:string,deliveredFrames:number)=>({ keepFrames,continuation,deliveredFrames,scene:'[speaker: '+speaker+'] speaks' })
const lines=['¿Es tuyo?','No, ábrelo.']
test('continuous 2x6 uses actual 158-frame seam; no source handles invented',()=>{
  const s=buildNiko12AudioScope(12,288,[clock(158,false,'Julia',158),clock(130,true,'Hombre',136)],lines)
  assert.ok(s)
  assert.equal(s.seamFrame,158)
  assert.equal(s.shots[0]?.lastExclusive,158);assert.equal(s.shots[1]?.firstFrame,158)
  assert.equal(s.handleReview,'not-available')
})
test('independent shots have only left tail, missing verified incoming source handle',()=>{
  const s=buildNiko12AudioScope(12,288,[clock(144,false,'Julia',158),clock(144,false,'Hombre',158)],lines)
  assert.ok(s);assert.equal(s.seamFrame,144)
  assert.equal(s.handleReview,'not-available')
})
test('reject nonexact clock, missing speech or differently scoped request',()=>{
  assert.equal(buildNiko12AudioScope(12,289,[clock(158,false,'Julia',158),clock(131,true,'Hombre',136)],lines),undefined)
  assert.equal(buildNiko12AudioScope(10,240,[clock(120,false,'Julia',158),clock(120,false,'Hombre',158)],lines),undefined)
  assert.equal(buildNiko12AudioScope(12,288,[clock(158,false,'Julia',158),clock(130,true,'Hombre',136)],['','No']),undefined)
})
test('exact same lines in actual windows qualify transcript only; no ambient/lipsync approval',()=>{
  const s=buildNiko12AudioScope(12,288,[clock(158,false,'Julia',158),clock(130,true,'Hombre',136)],lines)
  assert.ok(s)
  const d=assessNiko12MasterAudio(s,true,[{ speaker:'Julia',startFrame:30,endFrame:52,latestEndFrame:55 },
    { speaker:'Hombre',startFrame:172,endFrame:196,latestEndFrame:200 }])
  assert.equal(d.status,'dialogue-corroborated');assert.equal(d.ambient,'not-observed');assert.equal(d.approved,false)
})
test('missing evidence, boundary overflow, wrong shot speaker or uncertain transcript remains review',()=>{
  const s=buildNiko12AudioScope(12,288,[clock(158,false,'Julia',158),clock(130,true,'Hombre',136)],lines)
  assert.ok(s)
  const a={ speaker:'Julia',startFrame:30,endFrame:52,latestEndFrame:55 },b={ speaker:'Hombre',startFrame:172,endFrame:196,latestEndFrame:200 }
  for(const bounds of [[a,undefined],[{ ...a,latestEndFrame:158 },b],[{ ...a,speaker:'Hombre' },b],[a,{ ...b,startFrame:157 }]])
    assert.equal(assessNiko12MasterAudio(s,true,bounds).status,'needs-review')
  assert.equal(assessNiko12MasterAudio(s,'review',[a,b]).status,'needs-review')
})


test('natural ending audits the actual expanded master rather than skipping final audio review',()=>{
  const scope=buildNiko12AudioScope(12,302,[clock(144,false,'Julia',158),clock(158,false,'Hombre',158)],lines,true)
  assert.ok(scope);assert.equal(scope.frames,302);assert.equal(scope.seamFrame,144);assert.equal(scope.shots[1]?.lastExclusive,302)
  assert.equal(buildNiko12AudioScope(12,302,[clock(144,false,'Julia',158),clock(158,false,'Hombre',158)],lines),undefined)
})

test('resolve uncertain master speech using complete shot slices, never override a confirmed defect',async()=>{
  const { reviewNikoMasterShotAudio }=await import('../src/local-h3-niko-master-audio.ts')
  const scope=buildNiko12AudioScope(12,302,[clock(144,false,'Julia',158),clock(158,false,'Hombre',158)],lines,true)!
  const seen:Array<[number,number]>=[]
  const deps={ extract:async(start:number,end:number)=>{seen.push([start,end]);return Buffer.from(`${start}:${end}`)},
    verify:async(_bytes:Buffer,shot:typeof scope.shots[number])=>({ voice:true as const,
      bounds:{ start:.3,end:shot.firstFrame===0?2.24:6.40 } }) }
  const resolved=await reviewNikoMasterShotAudio(scope,'review',deps)
  assert.deepEqual(seen,[[0,144],[144,302]])
  assert.equal(resolved?.voice,true)
  assert.equal(assessNiko12MasterAudio(scope,true,resolved?.bounds??[]).status,'dialogue-corroborated')
  assert.equal(await reviewNikoMasterShotAudio(scope,false,deps),undefined)
  assert.equal(seen.length,2)
  const late=await reviewNikoMasterShotAudio(scope,'review',{ ...deps,verify:async()=>({ voice:true,bounds:{ start:1,end:6.58 } }) })
  assert.equal(late?.voice,'review')
})

test('retained master audio covers intentional silence and every longer shot',async()=>{
  const { buildNikoMasterSegmentScope,reviewNikoMasterSegments }=await import('../src/local-h3-niko-master-audio.ts')
  const silent={ keepFrames:144,deliveredFrames:158,continuation:false,scene:'She silently hands over the book.' }
  const book=buildNikoMasterSegmentScope(12,302,[silent,clock(158,false,'Abuelo',158)],['','Muchas gracias, mi niña.'],true)
  assert.ok(book)
  assert.deepEqual(book.shots.map(s=>[s.firstFrame,s.lastExclusive,s.speaker]),[[0,144,null],[144,302,'Abuelo']])
  const seen:Array<[number,number]>=[],verify=async(_bytes:Buffer,shot:typeof book.shots[number])=>({
    voice:true as const,...(shot.line?{ bounds:{ start:4.1,end:5.83 } }:{}),
  })
  const deps={ extract:async(start:number,end:number)=>{seen.push([start,end]);return Buffer.from('actual slice')},verify }
  const decision=await reviewNikoMasterSegments(book,deps)
  assert.deepEqual(seen,[[0,144],[144,302]])
  assert.equal(decision.status,'dialogue-corroborated')
  assert.equal(decision.approved,false);assert.equal(decision.ambient,'not-observed')
  const disputed=await reviewNikoMasterSegments(book,{ ...deps,verify:async(_b,s)=>s.line?verify(_b,s):{ voice:'review' } })
  assert.equal(disputed.status,'needs-review')
  const four=buildNikoMasterSegmentScope(60,1440,Array.from({ length:4 },()=>clock(360,false,'Actor',362)),
    ['Uno.','Dos.','Tres.','Cuatro.'])
  assert.ok(four);assert.deepEqual(four.shots.map(s=>s.lastExclusive),[360,720,1080,1440])
  assert.equal(buildNikoMasterSegmentScope(60,1439,Array.from({ length:4 },()=>clock(360,false,'Actor',362)),
    ['Uno.','Dos.','Tres.','Cuatro.']),undefined)
  assert.equal(buildNikoMasterSegmentScope(12,302,[silent,clock(158,false,'Abuelo',158)],['','Gracias.']),undefined)
  assert.equal(buildNikoMasterSegmentScope(12,288,[silent,clock(144,false,'Abuelo',158)],['Gracias.']),undefined)
})

test('corroborates a slightly overestimated word clock only with two exact timed readings and two physically quiet frames',async()=>{
  const { recoverNikoQuietSpeechBounds }=await import('../src/local-h3-niko-master-audio.ts')
  const line='Aqui tienes tu reloj. Lo encontre intacto.'
  const words=line.match(/[A-Za-z]+/g)!
  const trace=(end:number)=>({ text:line,bounds:{ start:2,end },words:words.map((word,i)=>({
    word,start:i===words.length-1?5.4:2+i*.5,end:i===words.length-1?end:2.3+i*.5,
  })) })
  const evidence={ first:trace(5.98),second:trace(5.84) }
  const quiet={ sampleRate:48000,samples:4000,channels:2,rmsDb:[-69,-70],peakDb:[-58,-59] }
  assert.deepEqual(recoverNikoQuietSpeechBounds(line,144,evidence,quiet),{ start:2,end:142/24 })
  for(const invalid of [
    { ...quiet,samples:3999 },{ ...quiet,channels:1 },{ ...quiet,rmsDb:[-69,-25] },
    { ...quiet,peakDb:[-58,-30] },{ ...quiet,peakDb:[NaN,-60] },
    { ...quiet,peakDb:[-75,-75] },{ ...quiet,rmsDb:null as unknown as number[] },
  ])assert.equal(recoverNikoQuietSpeechBounds(line,144,evidence,invalid),undefined)
  assert.equal(recoverNikoQuietSpeechBounds(line,144,{ ...evidence,second:trace(5.97) },quiet),undefined)
  assert.equal(recoverNikoQuietSpeechBounds(line,144,{ ...evidence,first:trace(6.02) },quiet),undefined)
  assert.equal(recoverNikoQuietSpeechBounds(line,144,{ ...evidence,
    second:{ ...trace(5.84),text:'Aqui tienes tu reloj. Lo lo encontre intacto.' } },quiet),undefined)
  assert.equal(recoverNikoQuietSpeechBounds(line,144,{ ...evidence,first:{ ...trace(5.98),words:[] } },quiet),undefined)
})
