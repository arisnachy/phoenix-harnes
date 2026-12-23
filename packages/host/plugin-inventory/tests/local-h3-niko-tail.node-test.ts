import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assessDiscardedNikoEnding } from '../src/local-h3-niko-tail.ts'
test('measured thunder in discarded raw tail differs markedly from retained ambient',()=>{
  assert.equal(assessDiscardedNikoEnding([-33.6,-38.3],[-18.2,-12.6,-12.9,-14.4,-19.8,-23.1,-25.1]).status,'lost-event')
})
test('steady rain, small variation, absent evidence and brief loud impact are distinguished',()=>{
  assert.equal(assessDiscardedNikoEnding([-35,-38],[-37,-36,-35]).status,'clear')
  assert.equal(assessDiscardedNikoEnding([-40,-36],[-20,-38]).status,'lost-event')
  assert.equal(assessDiscardedNikoEnding([-34],[-20]).status,'unclear')
})
