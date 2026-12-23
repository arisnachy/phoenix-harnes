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
