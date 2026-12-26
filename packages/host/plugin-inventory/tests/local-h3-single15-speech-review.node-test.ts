import test from 'node:test'
import assert from 'node:assert/strict'
import { assessSingle15ObservedDialogue } from '../src/local-h3-single15-speech-review.ts'
import { assertSingle15ReferenceStyle } from '../src/local-h3-ng-single15.ts'
import { deriveLocalH3VideoPrompt } from '../../../llm/llm-pi-ai/src/local-h3-brief.ts'
const H='a'.repeat(64),J='b'.repeat(64),literal='¿Una llave sobre la mesa?'
const tracks=[{ engine:'Parakeet',candidateSha:H,receiptSha:H,segments:[{ text:'Una llave sobre la mesa.',start:7.52,end:9.68 },
  { text:literal,start:12.56,end:14.8 }] },{ engine:'Whisper large-v3',candidateSha:H,receiptSha:J,segments:[
  { text:literal,start:7.54,end:8.94 },{ text:literal,start:12.51,end:14.43 }] }]
test('actual observed two-ear repeated dialogue blocks qualification; one exact text alone cannot pass',()=>{
  const repeated=assessSingle15ObservedDialogue(literal,H,15,tracks)
  assert.equal(repeated.verdict,'repeat-confirmed')
  assert.equal(repeated.qualificationEligible,false)
  assert.deepEqual(repeated.observed.map(x=>x.count),[2,2])
  const once=tracks.map(t=>({ ...t,segments:t.segments.slice(0,1) }))
  const [first,second]=once,[originalFirst,originalSecond]=tracks
  assert.ok(first&&second&&originalFirst&&originalSecond)
  assert.equal(assessSingle15ObservedDialogue(literal,H,15,once).verdict,'once-confirmed')
  assert.equal(assessSingle15ObservedDialogue(literal,H,15,[originalFirst]).qualificationEligible,false)
  assert.equal(assessSingle15ObservedDialogue(literal,H,15,[first,originalSecond]).qualificationEligible,false)
  assert.equal(assessSingle15ObservedDialogue(literal,H,15,once.map(t=>({ ...t,candidateSha:J }))).qualificationEligible,false)
  const disjoint=[first,{ ...second,segments:originalSecond.segments.slice(1) }]
  assert.equal(assessSingle15ObservedDialogue(literal,H,15,disjoint).qualificationEligible,false)
  assert.equal(assessSingle15ObservedDialogue(literal,H,15,once.map(t=>({ ...t,receiptSha:H }))).qualificationEligible,false)
})
test('reference style mismatch requires explicit replan; generic cinematic remains compatible',()=>{
  assert.throws(()=>assertSingle15ReferenceStyle('2D anime','Cinematic live-action realism'))
  assert.doesNotThrow(()=>assertSingle15ReferenceStyle('2D anime','Cinematic'))
  assert.doesNotThrow(()=>assertSingle15ReferenceStyle('Anime','Cinematic anime'))
})
test('derive missing single scene videoPrompt verbatim, derive the empty hybrid placeholder but preserve explicit undefined',()=>{
  const s={ imagePrompt:'reference' },scene='   One continuous take with a key.  '
  assert.deepEqual(deriveLocalH3VideoPrompt(s,[scene],true),{ ...s,videoPrompt:scene })
  assert.equal(deriveLocalH3VideoPrompt(s,[scene],false),s)
  const bad={ ...s,videoPrompt:undefined };assert.equal(deriveLocalH3VideoPrompt(bad,[scene],true),bad)
  const blank={ ...s,videoPrompt:'' };assert.deepEqual(deriveLocalH3VideoPrompt(blank,[scene],true),{ ...blank,videoPrompt:scene })
  assert.equal(deriveLocalH3VideoPrompt(s,[' '],true),s)
})
