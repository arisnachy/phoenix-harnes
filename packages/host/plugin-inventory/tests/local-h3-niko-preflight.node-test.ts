import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileNikoTimeline } from '../src/local-h3-niko-timeline.ts'
import { lintNikoPlan } from '../src/local-h3-niko-preflight.ts'
import { nikoReferenceDirective, produceNikoDirector, type NikoProductionDeps } from '../src/local-h3-niko-production.ts'
import type { Plan } from '../src/local-h3-production.ts'

const base:Plan={ workspace:'unused',imagePrompt:'Ana at the cafe counter.',videoPrompt:'Two cafe shots.',
  visualStyle:'Hand-drawn anime',scenes:['[cast: Ana] Ana looks left.',
    '[cut] [cast: Ana] [anchor: Ana faces left in a medium shot.] Ana smiles.'],
  dialogue:['',''],nativeAudio:{ language:'Spanish',voice:'none',soundscape:'quiet cafe',music:'N/A' },
  durationSeconds:8 }

test('aggregate duplicate cast markers and manually numbered refs before expensive media work',()=>{
  assert.throws(()=>compileNikoTimeline({ ...base,scenes:[
    '[cast: Ana] [cast: Bea] Ana looks left at <Picture 4>.',
    '[cut] [cast: Ana] [anchor: Ana faces left.] [anchor: Ana faces right.] Ana smiles.'] }),(error)=>{
    assert.match(String(error),/Toma 1.*cast/iu)
    assert.match(String(error),/<Picture 4>/u)
    assert.match(String(error),/Toma 2.*anchor/iu)
    return true
  })
})

test('duplicate normalized character reference identities cannot silently overwrite canonical assets',()=>{
  assert.throws(()=>compileNikoTimeline({ ...base,characterReferences:[
    { name:'Ana',png:Buffer.from('a') },{ name:'ＡＮＡ',png:Buffer.from('b') }] }),/identidad.*duplicad/iu)
})

test('raw compiler tags in the dialogue are rejected rather than voiced',()=>{
  const p:Plan={ ...base,scenes:['[cast: Ana] [speaker: Ana] Ana speaks.',
    base.scenes[1]!],dialogue:['<d>[Spanish] Hola</d>',''] }
  assert.throws(()=>compileNikoTimeline(p),/dialogue.*<d>/iu)
})

test('speaker reference follows normalized identity, not literal spelling',()=>{
  const directive=nikoReferenceDirective(['ANA'],'ana')
  assert.match(directive,/<Subject 1> is ANA.*<Picture 2>/u)
})

test('known valid two-cut editorial plan still retains exactly eight seconds',()=>{
  const timeline=compileNikoTimeline(base)
  assert.deepEqual(timeline.shots.map(s=>s.keepFrames),[96,96])
  assert.equal(timeline.targetFrames,192)
})
test('silent cast voice cards are advisory and do not block editorial timing',()=>{
  const p:Plan={ ...base,speakerVoices:[{ speaker:'Ana',voice:'Young woman, Spanish.' }] }
  assert.equal(lintNikoPlan(p)[0]?.severity,'warning')
  assert.equal(compileNikoTimeline(p).targetFrames,192)
})

test('the production entry rejects invalid authoring before leasing any media resource',async()=>{
  let leases=0
  const deps={ lease:async(fn:()=>Promise<unknown>)=>{leases++;return fn()} } as NikoProductionDeps
  await assert.rejects(produceNikoDirector('unused', { ...base,scenes:[
    '[cast: Ana] Ana talks to <Subject 4>.',base.scenes[1]!] },new AbortController().signal,deps),/<Subject 4>/u)
  assert.equal(leases,0)
})

test('structured preflight cutoff narrows only the failed batch into complete adjacent boundaries',async()=>{
  const { reviewNikoPlanBatches }=await import('../src/local-h3-niko-preflight.ts')
  const { NgBoundaryPreflightIncomplete }=await import('../src/local-h3-ng-continuity.ts')
  const p={ ...base,durationSeconds:30,scenes:['A','B','C','D','E'],dialogue:['a','b','c','d','e'] }
  const calls:{ start:number;scenes:string[];dialogue?:string[];duration:number }[]=[]
  const result=await reviewNikoPlanBatches(p,async(batch,start)=>{
    calls.push({ start,scenes:batch.scenes,...(batch.dialogue?{ dialogue:batch.dialogue }:{}),duration:batch.durationSeconds })
    if(batch.scenes.length>2)throw new NgBoundaryPreflightIncomplete('cutoff / schema')
    return { boundaries:[{ decision:'continuous' }],witness:start }
  },new AbortController().signal)
  assert.deepEqual(calls.map(c=>[c.start,c.scenes,c.duration]),[
    [1,['A','B','C','D'],24],[1,['A','B'],12],[2,['B','C'],12],[3,['C','D'],12],[4,['D','E'],12],
  ])
  assert.deepEqual(calls.slice(1).map(c=>c.dialogue),[['a','b'],['b','c'],['c','d'],['d','e']])
  assert.deepEqual(result.assessments.map(a=>[a.from,a.to,a.assessment.witness]),[[1,2,1],[2,3,2],[3,4,3],[4,5,4]])
  assert.equal(result.source,'planned-not-observed')
})

test('structured batch fallback cannot bypass semantic or incomplete pair review',async()=>{
  const { reviewNikoPlanBatches }=await import('../src/local-h3-niko-preflight.ts')
  const { NgBoundaryPreflightIncomplete }=await import('../src/local-h3-ng-continuity.ts')
  const p={ ...base,durationSeconds:24,scenes:['A','B','C','D'],dialogue:['','','',''] }
  let calls=0
  await assert.rejects(reviewNikoPlanBatches(p,async()=>{calls++;throw Error('physical gap')},new AbortController().signal),/physical gap/)
  assert.equal(calls,1)
  calls=0
  await assert.rejects(reviewNikoPlanBatches(p,async()=>{calls++;throw new NgBoundaryPreflightIncomplete('schema')},new AbortController().signal),NgBoundaryPreflightIncomplete)
  assert.equal(calls,2)
})
