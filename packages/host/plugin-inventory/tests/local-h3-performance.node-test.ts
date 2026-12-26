import assert from 'node:assert/strict'
import { test } from 'node:test'
import { repeatedH3Tail } from '../src/local-h3-dialogue.js'
import { shotDelivery,buildNikoShotPrompt } from '../src/local-h3-niko-production.js'

test('short extra utterance needs two repeated tails, matching clocks and independent evidence',()=>{
  const expected='El tren ya se fue'
  const a={ text:'Tren ya se fue ya se fue',bounds:{ start:0,end:6.32 } }
  const b={ text:'El tres ya se fue ya se fue',bounds:{ start:0,end:6.08 } }
  const third='El tren ya se fue, se fue'
  assert.equal(repeatedH3Tail(expected,a,b,third),true)
  assert.equal(repeatedH3Tail(expected,a,b,expected),false)
  assert.equal(repeatedH3Tail(expected,a,{ ...b,bounds:{ start:0,end:4 } },third),false)
  assert.equal(repeatedH3Tail(b.text,a,b,third),false)
})
test('direct performance without putting cues into speech or repeating the line',()=>{
  const line='Llegaste.'
  const scene='[speaker: Elsa] [delivery: trembling onset, relieved finish] Elsa smiles.'
  assert.equal(shotDelivery(scene,line),'trembling onset, relieved finish')
  assert.throws(()=>shotDelivery(scene,''))
  assert.throws(()=>shotDelivery(scene+scene,line))
  const plan={ workspace:'unused',imagePrompt:'Station',videoPrompt:scene,scenes:[scene],dialogue:[line],durationSeconds:6,
    nativeAudio:{ language:'Spanish',voice:'calm',soundscape:'wind',music:'N/A' } }
  const prompt=buildNikoShotPrompt(plan,1,scene,line,'Elsa')
  assert.ok(prompt.includes('<d>[Spanish] Llegaste.</d>'))
  assert.equal(prompt.split('trembling onset').length,2)
  assert.ok(!prompt.includes('[delivery:'))
})
