import assert from 'node:assert/strict'
import { test } from 'node:test'
import { detectNgExtraSpeech,ngAmbientVoicePolicy,ngExtraSpeechNotice,type NgSpeechWindow } from '../src/local-h3-ng-unplanned-speech.ts'
import { formatNgCandidateStatus } from '../src/local-h3-ng-retake.ts'
const window=(ambientVoices:NgSpeechWindow['ambientVoices']='forbidden'):NgSpeechWindow[]=>[
  { ordinal:1,firstFrame:0,endExclusive:96,dialogue:'Mira la estrella.',ambientVoices:'forbidden' },
  { ordinal:2,firstFrame:96,endExclusive:192,dialogue:'',ambientVoices }]
const timed=(text:string,start:number,step=.25)=>({ words:text.split(' ').map((word,i)=>({ word,start:start+i*step,end:start+(i+1)*step })) })
const good={ first:timed('Zaron molando senda azul',4.4),second:timed('Zaron molino senda azul',4.3),third:'Zaron molin senda azul.' }
test('locates a sustained unplanned speech-like range by two timed traces and unique independent lexical evidence, not exact gibberish spelling',()=>{
  const f=detectNgExtraSpeech(window(),good)
  assert.equal(f.length,1); assert.equal(f[0]?.ordinal,2);assert.equal(f[0]?.status,'corroborated-unplanned-speech-like')
  assert.equal(f[0]?.agreement,'two-timed-and-independent-text');assert.ok(f[0]!.firstFrame>=96)
  const note=ngExtraSpeechNotice(f,true)
  assert.match(note,/lineas previstas estan corroboradas/i);assert.match(note,/toma 2/);assert.match(note,/verificar boca y ambiente/i)
  const result=formatNgCandidateStatus({ total:2,voice:true,voiceReview:'current-unplanned-speech',extraSpeechNotice:note,visualStatus:'consistent-samples',mouthStatus:'consistent-samples',mixedFrames:[] })
  assert.match(result,/no es entrega aprobada/)
})
test('single ASR, expected-only independent text, disjoint clocks and isolated interjection all stay unconfirmed',()=>{
  for(const e of [{ first:good.first,second:null,third:good.third },{ ...good,third:'Mira la estrella.' },
    { ...good,second:timed('Zaron molino senda azul',6.5) }, { first:timed('Ah',4.4,.5),second:timed('Ah',4.4,.5),third:'Ah' }]){
    assert.ok(detectNgExtraSpeech(window(),e).every(f=>f.status!=='corroborated-unplanned-speech-like'))
  }
})
test('explicit ambient permission or unknown/conflicting policy is not a confirmed unwanted voice',()=>{
  assert.equal(detectNgExtraSpeech(window('permitted'),good)[0]?.status,'ambient-voice-evidence')
  assert.equal(detectNgExtraSpeech(window('unspecified'),good)[0]?.status,'speech-like-review')
  assert.equal(ngAmbientVoicePolicy({ soundscape:'quiet soft ticking, no voices, no dialogue',music:'N/A' }),'forbidden')
  assert.equal(ngAmbientVoicePolicy({ soundscape:'quiet shop, background chatter',music:'N/A' }),'permitted')
  assert.equal(ngAmbientVoicePolicy({ soundscape:'no voices, crowd chatter' }),'unspecified')
  assert.equal(ngAmbientVoicePolicy({ soundscape:'no voices except the background chatter' }),'unspecified')
  assert.equal(ngAmbientVoicePolicy({ soundscape:'rain, no voices',music:'song with vocals' }),'unspecified')
  assert.equal(ngAmbientVoicePolicy({ soundscape:'background chatter',ambientVoicePolicy:'permitted' }),'permitted')
  assert.equal(ngAmbientVoicePolicy({ soundscape:'quiet interior with no other voices, soft rain' }),'unspecified')
})
test('real independent timed token clock is preferred; disjoint or invalid clock never silently falls back to text',()=>{
  const clock=[{ token:' Zaron',start:4.36,end:4.7 },{ token:' molino',start:4.7,end:4.95 },{ token:' senda',start:4.95,end:5.1 },{ token:' azul',start:5.1,end:5.44 }]
  assert.equal(detectNgExtraSpeech(window(),{ ...good,thirdTokenClock:clock })[0]?.agreement,'two-timed-and-independent-timed')
  assert.equal(detectNgExtraSpeech(window(),{ ...good,thirdTokenClock:clock.map(t=>({ ...t,start:t.start-3,end:t.end-3 })) })[0]?.status,'speech-like-review')
  assert.equal(detectNgExtraSpeech(window(),{ ...good,thirdTokenClock:[{ token:'x',start:NaN,end:5 }] })[0]?.status,'speech-like-review')
})
test('untimed independent transcript cannot be uniquely attributed to duplicated suspicious ranges',()=>{
  const w=[...window(),{ ordinal:3,firstFrame:192,endExclusive:288,dialogue:'',ambientVoices:'forbidden' as const }]
  const e={ first:{ words:[...good.first.words,...timed('Zaron molando senda azul',8.4).words] },
    second:{ words:[...good.second.words,...timed('Zaron molino senda azul',8.3).words] },third:good.third }
  const f=detectNgExtraSpeech(w,e);assert.equal(f.length,2);assert.ok(f.every(x=>x.status==='speech-like-review'))
})
test('speaking shot without verified protected range is never marked; verified quiet gap after line can be localized',()=>{
  const w:NgSpeechWindow[]=[{ ordinal:1,firstFrame:0,endExclusive:192,dialogue:'Mira la estrella.',ambientVoices:'forbidden' }]
  assert.equal(detectNgExtraSpeech(w,good).length,0)
  w[0]={ ...w[0]!,protectedSpeech:{ firstFrame:0,endExclusive:80 } }
  assert.equal(detectNgExtraSpeech(w,good)[0]?.status,'corroborated-unplanned-speech-like')
})
