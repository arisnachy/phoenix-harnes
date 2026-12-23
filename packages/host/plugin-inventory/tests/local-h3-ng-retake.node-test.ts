import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildNgRetakeScenes } from '../src/local-h3-ng-retake.ts'
const scenes=['Mira reaches the exterior. [speaker: Mira]','[cast: Mira] [cut] [anchor: observatory ladder] Mira climbs two rungs. [speaker: Mira]','[cast: Mira] [cut] [anchor: telescope] Mira looks into the lens. [speaker: Mira]']
test('redo the same story when the first spoken line is unverified and later scene fails, not a different story',()=>{
  const result=buildNgRetakeScenes(scenes,['Estrellas.','Esa luz.','Qué extraño.'],[false,false,true],2,'Mira climbs the actual metal ladder, wearing white shoes.')
  assert.equal(result.length,3)
  assert.ok(result.every((s,i)=>s.startsWith(scenes[i]!)))
  assert.match(result[0]!,/articulate/i)
  assert.match(result[1]!,/actual metal ladder/)
  assert.ok(result.every(s=>s.match(/\[speaker: Mira\]/g)?.length===1))
})
test('never silently redo an approved prefix or change the original shot count',()=>{
  assert.throws(()=>buildNgRetakeScenes(scenes,['A','B','C'],[true,false,false],2,'Keep the ladder.'))
  assert.throws(()=>buildNgRetakeScenes(scenes,['A','B','C'],[false,false],2,'Keep the ladder.'))
})
test('cannot pass conflicting tool markers or an empty repair order',()=>{
  assert.throws(()=>buildNgRetakeScenes(scenes,['A','B','C'],[false,false,false],2,'[speaker: Other]'))
  assert.throws(()=>buildNgRetakeScenes(scenes,['A','B','C'],[false,false,false],2,''))
})
test('NG delivery cannot claim an isolated retake or approval when audio and visual evidence are incomplete', async()=>{
  const { formatNgCandidateStatus }=await import('../src/local-h3-ng-retake.ts')
  const text=formatNgCandidateStatus({ total:3,voice:false,visualStatus:'not-certified',mouthStatus:'pending',mixedFrames:[] })
  assert.match(text,/3 tomas/)
  assert.match(text,/no se ha demostrado.*solo una toma/i)
  assert.match(text,/no es entrega aprobada/i)
  assert.match(text,/pronunciaci.n/i)
})
test('separate an inconclusive trim audit from true pronunciation discrepancy without approving output',async()=>{
  const { classifyNgVoiceReview,formatNgCandidateStatus }=await import('../src/local-h3-ng-retake.ts')
  assert.equal(classifyNgVoiceReview(true,'review'),'raw-tail-unverified')
  const tail=formatNgCandidateStatus({ total:4,voice:false,voiceReview:'raw-tail-unverified',visualStatus:'consistent-samples',mouthStatus:'consistent-samples',mixedFrames:[] })
  assert.match(tail,/Dialogo corroborado en el video final/)
  assert.match(tail,/no se perdiera voz/)
  assert.doesNotMatch(tail,/discrepancia de pronunciacion/)
  assert.match(tail,/no es entrega aprobada/)
  assert.equal(classifyNgVoiceReview('review',true),'current-unverified')
  const unknown=formatNgCandidateStatus({ total:4,voice:false,voiceReview:'current-unverified',visualStatus:'consistent-samples',mouthStatus:'consistent-samples',mixedFrames:[] })
  assert.match(unknown,/revision de pronunciacion o audio aun no es concluyente/)
  assert.doesNotMatch(unknown,/discrepancia/)
  assert.equal(classifyNgVoiceReview(false,true),'current-discrepancy')
  assert.equal(classifyNgVoiceReview(true,false),'raw-tail-discrepancy')
  assert.equal(classifyNgVoiceReview(true,true),'corroborated')
})
