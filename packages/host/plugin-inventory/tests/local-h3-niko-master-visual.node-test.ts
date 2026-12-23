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
