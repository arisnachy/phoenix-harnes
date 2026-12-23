import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeStandaloneSplit60 } from '../src/local-h3-split60-normalize.ts'
const quote='Haz el primer minuto de un corto independiente anime 2D: exactamente 60 segundos, 15 tomas de cuatro segundos.'
const base={ durationSeconds:60,scenes:Array.from({ length:15 },()=> '[cast: Elena, Simón] They watch.'),
  imagePrompt:'Two friends',seriesId:'invented-slug',dialogue:Array(15).fill('') }
test('only accidental standalone slug is removed; original immutable creative data remains identical',()=>{
  const before=JSON.stringify(base)
  const out=normalizeStandaloneSplit60(base,quote,true)
  assert.equal(out.seriesId,undefined)
  assert.deepEqual(out,{ durationSeconds:60,scenes:base.scenes,imagePrompt:base.imagePrompt,dialogue:base.dialogue })
  assert.equal(JSON.stringify(base),before)
  for(const invalid of [{ ...base,episode:1 },{ ...base,cast:'Elena' },{ ...base,characters:[] },{ ...base,guideWav:'x' },
    { ...base,resume:true },{ ...base,standaloneRepair:{} },{ ...base,scenes:base.scenes.slice(0,12) }])
    assert.equal(normalizeStandaloneSplit60(invalid,quote,true),invalid)
  assert.equal(normalizeStandaloneSplit60(base,'Haz un episodio de la serie en 60 segundos, 15 tomas',true),base)
  assert.equal(normalizeStandaloneSplit60(base,quote,false),base)
})
test('a missing marker is restored only by exact quoted visible speaker literal and exact voice card',()=>{
  const args={ ...base,scenes:[...base.scenes],dialogue:[...base.dialogue],
    speakerVoices:[{ speaker:'Elena',voice:'Warm woman' },{ speaker:'Simón',voice:'Calm man' }] }
  args.scenes[0]='[cast: Elena, Simón] Elena speaks: «Llegó.» The cup remains still.'
  args.dialogue[0]='Llegó.'
  args.scenes[1]='[cast: Elena, Simón] Elena speaks. Simón listens.'
  args.dialogue[1]='Hola.'
  args.scenes[2]='[cast: Simón] Elena speaks: «Hola.»'
  args.dialogue[2]='Hola.'
  const before=JSON.stringify(args)
  const out=normalizeStandaloneSplit60(args,quote,true)
  assert.match((out.scenes as string[])[0]??'',/\[speaker: Elena\] Elena speaks: «Llegó\.»/)
  assert.equal((out.scenes as string[])[1],args.scenes[1])
  assert.equal((out.scenes as string[])[2],args.scenes[2])
  assert.equal(JSON.stringify(args),before)
})
