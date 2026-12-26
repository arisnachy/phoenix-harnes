import assert from 'node:assert/strict'
import test from 'node:test'
import { planNiko12SeamReviews } from '../src/local-h3-niko-master-visual.ts'

test('review actual physical join and measured additional cuts, never nominal guess',()=>{
  const p=planNiko12SeamReviews(288,158,[{ frame:158 },{ frame:72 },{ frame:200 },{ frame:240 }])
  assert.deepEqual(p.windows.map(x=>x.boundaryFrame),[158,72,200])
  assert.deepEqual(p.windows[0]?.sampleOrdinals,[152,157,158,159,164])
  assert.deepEqual(p.remaining,[240])
  assert.equal(planNiko12SeamReviews(288,144,[]).windows[0]?.boundaryFrame,144)
  assert.throws(()=>planNiko12SeamReviews(287,144,[]))
  assert.throws(()=>planNiko12SeamReviews(288,0,[]))
})


test('natural ending reviews the unchanged physical seam in the longer assembled master',()=>{
  const scope=planNiko12SeamReviews(302,144,[{ frame:144 },{ frame:291 }],true)
  assert.deepEqual(scope.windows.map(w=>w.boundaryFrame),[144,291])
  assert.throws(()=>planNiko12SeamReviews(302,144,[]))
})

test('master gate never approves a cut with unconfirmed physical transfer (actual 143-144 regression)',async()=>{
  const { assessNikoMasterVisualReview }=await import('../src/local-h3-niko-master-visual.ts')
  const plan=planNiko12SeamReviews(302,144,[],true)
  const candidateSha='a'.repeat(64)
  const evidence={ candidateSha,measured:{ status:'measured',candidateSha,unreviewedCandidateFrames:[] },results:[{
    window:plan.windows[0]!,verdict:{ candidateSha,status:'not-certified',frames:[138,143,144,145,150],
      findings:[{ check:'continuity',decision:'unclear',frames:[143,144],reason:'The envelope appears in another actor’s hands without visible reception.' }] },
  }],remaining:[] }
  const blocked=assessNikoMasterVisualReview(evidence,plan.windows)
  assert.equal(blocked.status,'blocked')
  assert.deepEqual(blocked.boundaries,[144])
  assert.equal(assessNikoMasterVisualReview({ ...evidence,results:[{ ...evidence.results[0]!,verdict:{ ...evidence.results[0]!.verdict,status:'visual-mismatch' } }] },plan.windows).status,'blocked')
  assert.equal(assessNikoMasterVisualReview({ ...evidence,results:[] },plan.windows).status,'blocked')
  assert.equal(assessNikoMasterVisualReview({ ...evidence,results:[{ ...evidence.results[0]!,verdict:{ ...evidence.results[0]!.verdict,candidateSha:'b'.repeat(64),status:'consistent-samples',findings:[] } }] },plan.windows).status,'blocked')
  const clean={ ...evidence,results:[{ ...evidence.results[0]!,verdict:{ ...evidence.results[0]!.verdict,status:'consistent-samples',findings:[{ check:'continuity',decision:'match',frames:[138,150],reason:'The same holder remains in view.' }] } }] }
  assert.equal(assessNikoMasterVisualReview(clean,plan.windows).status,'consistent-samples')
})

test('master seam review covers every retained-shot boundary, independent of duration',async()=>{
  const { planNikoSeamReviews }=await import('../src/local-h3-niko-master-visual.ts')
  const p=planNikoSeamReviews(432,[144,288],[{ frame:144 },{ frame:151 },{ frame:300 }])
  assert.deepEqual(p.windows.map(w=>w.boundaryFrame),[144,288,151,300])
  assert.deepEqual(p.windows[1]?.sampleOrdinals,[282,287,288,289,294])
  assert.throws(()=>planNikoSeamReviews(432,[288,144],[]))
})

test('a seam checks the exact opening state, never demands the planned later motion in the first six frames',async()=>{
  const { buildNikoBoundaryStoryboard }=await import('../src/local-h3-niko-master-visual.ts')
  const source={ ordinal:1,scene:'She offers, he grasps the cup and she releases it.',anchor:'Woman holds cup.' }
  const next={ ordinal:2,scene:'He lifts the cup with both hands near his chest and smiles.',anchor:'Man holds same cup in his right hand.' }
  const storyboard=buildNikoBoundaryStoryboard(source,next,144,'corte intencional previsto')
  assert.match(storyboard,/Man holds same cup in his right hand/)
  assert.doesNotMatch(storyboard,/both hands near his chest/)
  assert.match(storyboard,/139|143|144/)
  assert.match(storyboard,/No exigir acciones posteriores/u)
})


test('preaccept boundary samples bind retained predecessor to exact candidate opening, not planned reference',async()=>{
  const { planNikoSourceBoundary }=await import('../src/local-h3-niko-master-visual.ts')
  const scope=planNikoSourceBoundary(143,144)
  assert.equal(scope.boundaryFrame,2)
  assert.deepEqual(scope.sampleOrdinals,[0,1,2,3,4])
  assert.deepEqual(scope.sources,[{ source:'prior',frame:138 },{ source:'prior',frame:143 },
    { source:'candidate',frame:0 },{ source:'candidate',frame:1 },{ source:'candidate',frame:6 }])
  assert.throws(()=>planNikoSourceBoundary(-1,144))
  assert.throws(()=>planNikoSourceBoundary(143,2))
})


test('a full-scene match cannot overrule a separately confirmed physical seam mismatch or uncertainty',async()=>{
  const { combineNikoSourceBoundary }=await import('../src/local-h3-niko-master-visual.ts')
  assert.deepEqual(combineNikoSourceBoundary('consistent-samples','visual-mismatch'),{ picture:false,confirmedMismatch:true })
  assert.deepEqual(combineNikoSourceBoundary('consistent-samples','not-certified'),{ picture:false,confirmedMismatch:false })
  assert.deepEqual(combineNikoSourceBoundary('consistent-samples','consistent-samples'),{ picture:true,confirmedMismatch:false })
  assert.deepEqual(combineNikoSourceBoundary('visual-mismatch',undefined),{ picture:false,confirmedMismatch:true })
})
