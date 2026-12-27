import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openingMismatch,verifySeamAudit } from '../src/local-h3-encoded-seams.ts'
import { planH3SeamFinish } from '../src/local-h3-finish-runtime.ts'
import { classifyContinuity } from '../src/local-h3-continuity-contract.ts'

const region={ support:42,scaleX:1,scaleY:1,dx:0,dy:0,shear:0 }
const sample={ background:region,center:region,luminance:0,deltaE:1,chroma:0,sharpness:[300,310],flicker:1 }
void test('preflight rejects a displaced or enlarged opening before rendering',()=>{
  assert.equal(openingMismatch(sample),undefined)
  for(const delta of [{ dy:-37.42 },{ scaleX:1.196,scaleY:1.238 },{ dx:57.78 }]){
    assert.ok(openingMismatch({ ...sample,background:{ ...region,...delta } }))
  }
})
void test('independent proof rejects missing, darkened, flickering and disproportionate seams',()=>{
  const plan=[{ frame:144,match:false,probe:true }]
  const audit=(after:Parameters<typeof openingMismatch>[0])=>{verifySeamAudit({
    audio:'a'.repeat(64),frames:302,results:[{ frame:144,before:sample,after }],
  },302,plan)}
  audit(sample)
  for(const bad of [{ center:null },{ deltaE:9 },{ chroma:9 },{ flicker:8 },{ sharpness:[300,500] },
    { background:{ ...region,scaleY:1.1 } }])
    assert.throws(()=>{audit({ ...sample,...bad })})
})
void test('scene contract takes priority over reused props and camera terms',()=>{
  const shots=['Opening','[scene change] same wooden bench, same axis'].map(scene=>({ scene,anchor:'same room',continuation:false,keepFrames:144 }))
  const contract={ verification:'deterministic-guard' as const,boundaries:classifyContinuity(shots.map(s=>s.scene)) }
  assert.deepEqual(planH3SeamFinish(shots,[144],[],contract),[{ frame:144,match:false }])
})
