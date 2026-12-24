import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { compileNikoTimeline } from '../src/local-h3-niko-timeline.ts'
import type { Plan } from '../src/local-h3-production.ts'
const p:Plan={ imagePrompt:'Two actors at a window.',videoPrompt:'They look at the key.',durationSeconds:12,
  workspace:'test',scenes:['[cast: Elena, Tomas] Elena lifts the key.','[cut] [cast: Elena, Tomas] [anchor: Elena holding brass key, Tomas facing Elena.] Tomas looks at the key.'],
  dialogue:['',''],nativeAudio:{ language:'Spanish',voice:'natural',soundscape:'rain',music:'N/A' },
  characterReferences:[{ name:'Elena',png:Buffer.from('e') },{ name:'Tomas',png:Buffer.from('t') }] }
test('art board uses explicit cuts while ordinary temporary references support both actors',()=>{
  assert.deepEqual(compileNikoTimeline(p).shots.map(s=>s.returning),[['Elena','Tomas'],['Elena','Tomas']])
  const refs=[{ kind:'scene' as const,name:'Faro',png:Buffer.from('scene'),seriesId:'faro',version:'master-v1',sha256:createHash('sha256').update('scene').digest('hex'),ordinal:1 },
    { kind:'scene' as const,name:'Faro',png:Buffer.from('scene'),seriesId:'faro',version:'master-v1',sha256:createHash('sha256').update('scene').digest('hex'),ordinal:2 }]
  const q={ ...p,artReferences:refs }
  assert.deepEqual(compileNikoTimeline(q).shots.map(s=>s.keepFrames),[144,144])
  assert.throws(()=>compileNikoTimeline({ ...q,scenes:[p.scenes[0]!, '[cast: Elena, Tomas] Elena holds the key.'] }),/referencia.*continuaci/i)
})


test('universal digital actors opt into exact stored references without inventing a series',()=>{
  const universal={ ...p,universalCast:true as const }
  assert.equal(universal.series,undefined)
  const clocks=compileNikoTimeline(universal)
  assert.deepEqual(clocks.shots[0]?.returning,['Elena','Tomas'])
  assert.deepEqual(clocks.shots[1]?.returning,['Elena','Tomas'])
  assert.deepEqual(clocks.shots.map(s=>s.keepFrames),[144,144])
  const single=compileNikoTimeline({ ...universal,durationSeconds:5,scenes:[p.scenes[0]!],dialogue:[''] })
  assert.equal(single.cutAware,true)
  assert.deepEqual(single.shots[0]?.returning,['Elena','Tomas'])
})
