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

test('verified retake4 receipt reports exact native part lineage without certifying pixels or lips',async()=>{
  const { formatNgCandidateStatus }=await import('../src/local-h3-ng-retake.ts')
  const text=formatNgCandidateStatus({ total:4,voice:true,voiceReview:'corroborated',visualStatus:'not-certified',
    mouthStatus:'consistent-samples',mixedFrames:[],lineage:'verified-retake4' })
  assert.match(text,/tres latentes nativos originales.*solo se remuestreo la cuarta/)
  assert.doesNotMatch(text,/no se ha demostrado/)
  assert.match(text,/No certifica igualdad exacta de fotogramas/)
  assert.match(text,/no es entrega aprobada/)
  assert.match(text,/labial aun no certificada/)
  const other=formatNgCandidateStatus({ total:3,voice:true,visualStatus:'consistent-samples',
    mouthStatus:'not-applicable',mixedFrames:[],lineage:'verified-retake4' })
  assert.match(other,/no se ha demostrado/)
})
test('unclear visual seam details remain pending, while confirmed mismatches are separate',async()=>{
  const { formatNgVisualFindingNotice }=await import('../src/local-h3-ng-retake.ts')
  const text=formatNgVisualFindingNotice([
    { kind:'shot',ordinal:4,verdict:{ status:'consistent-samples',findings:[{ check:'cast',decision:'match',frames:[295,383],reason:'Correct' }] } },
    { kind:'seam',ordinal:2,verdict:{ status:'not-certified',findings:[{ check:'continuity',decision:'unclear',frames:[208,209],
      reason:'Insufficient view of the hand during the camera change.' }] } },
    { kind:'shot',ordinal:3,verdict:{ status:'visual-mismatch',findings:[{ check:'props',decision:'mismatch',frames:[210,256],
      reason:'Duplicate object part visible.' }] } },
  ])
  assert.match(text,/Areas de mejora confirmadas: toma 3 \/ objetos/)
  assert.match(text,/Areas pendientes de comprobar \(no son defectos confirmados\): empalme fisico 2 \/ continuidad/)
  assert.match(text,/208, 209/)
  assert.doesNotMatch(text,/toma 4/)
  const pending=formatNgVisualFindingNotice([{ kind:'shot',ordinal:2,verdict:{ status:'not-certified',reason:'No speech bounds' } }])
  assert.match(pending,/Areas pendientes.*toma 2: No speech bounds/)
  assert.doesNotMatch(pending,/Areas de mejora confirmadas/)
})
