import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stagingReceipt, visualPlan } from '../src/local-h3-visual-plan.ts'

const shot={ ordinal:2,baseOrdinal:2,continuation:false,deliveredFrames:158,keepFrames:144,
  cast:['Manango','Abril'],returning:['Manango','Abril'],
  anchor:'Abril left hugging knees eyes wide, Manango right stiff feigning calm, cream blanket folded on cushion between them',
  scene:'[speaker: Manango] Close shot on Manango. He puffs his chest.' }
test('preserves actor positions independently of cast order and keeps tomorrow out of the still',()=>{
  const [contract]=visualPlan([shot,{ ...shot,ordinal:3,anchor:'Manango wrapped in a blanket' }])
  assert.ok(contract)
  assert.match(contract.staging,/Abril left.*forearms/u)
  assert.match(contract.staging,/Manango right.*rigid/u)
  assert.match(contract.action,/^\[speaker: Manango\] Medium wide two-shot.*He puffs/u)
  assert.doesNotMatch(contract.staging,/wrapped in a blanket|puffs/u)
  assert.equal(contract.nextOpening,'Manango wrapped in a blanket')
})
test('rejects incompatible openings in all shots together before rendering',()=>{
  assert.throws(()=>visualPlan([{ ...shot,anchor:'Abril standing hugging knees' },
    { ...shot,ordinal:3,anchor:'Manango stiff lying relaxed' }]),/Toma 2.*Toma 3/u)
})
test('respects single portraits, negated poses and genuine two-shots',()=>{
  assert.equal(visualPlan([{ ...shot,cast:['Manango'] }])[0]?.action,shot.scene)
  assert.equal(visualPlan([{ ...shot,scene:'Close two-shot.' }])[0]?.action,'Close two-shot.')
  assert.doesNotMatch(visualPlan([{ ...shot,anchor:'Abril left not hugging knees' }])[0]?.staging??'',/forearms/u)
})

test('reuses only a reproducible earlier receipt and rejects changed pose or lineage',()=>{
  const old=Buffer.from(JSON.stringify({ version:1,planSha:'first',shots:visualPlan([shot],true) }))
  assert.equal(stagingReceipt([shot],'first',old).legacy,true)
  assert.throws(()=>stagingReceipt([shot],'other',old))
  assert.throws(()=>stagingReceipt([{ ...shot,anchor:'Abril standing' }],'first',old))
})
