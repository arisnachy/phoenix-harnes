import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertLocalH3Split60VoiceContract } from '../src/local-h3-split60-voice-contract.ts'
const base={
  durationSeconds:60,
  scenes:Array.from({ length:15 },(_,i)=>'[cast: Lucía, Mateo] [speaker: '+(i%2?'Mateo':'Lucía')+'] speaks.'),
  dialogue:Array.from({ length:15 },()=> 'Hola.'),
  nativeAudio:{ language:'Spanish',voice:'Mixed male and female voices.' },
  speakerVoices:[{ speaker:'Lucía',voice:'Adult Dominican woman, calm and warm.' },{ speaker:'Mateo',voice:'Adult Dominican man, low steady pitch.' }],
}
test('requires separate explicit group voices before any sixty-second generation',()=>{
  assert.doesNotThrow(()=>assertLocalH3Split60VoiceContract(base))
  assert.throws(()=>assertLocalH3Split60VoiceContract({ ...base,speakerVoices:undefined }),/Lucía.*Mateo/u)
  assert.throws(()=>assertLocalH3Split60VoiceContract({ ...base,speakerVoices:[base.speakerVoices[0]] }),/Mateo/u)
  assert.throws(()=>assertLocalH3Split60VoiceContract({ ...base,speakerVoices:[
    base.speakerVoices[0],{ speaker:'Mateo',voice:base.speakerVoices[0]?.voice }] }),/distinta/u)
  assert.throws(()=>assertLocalH3Split60VoiceContract({ ...base,nativeAudio:{ ...base.nativeAudio,language:'Spanish / English' } }),/idioma/u)
  assert.throws(()=>assertLocalH3Split60VoiceContract({ ...base,speakerVoices:[base.speakerVoices[0],{ speaker:'Otro',voice:'Adult man' }] }),/Mateo/u)
})
test('no invented speaker, hidden speaker, or voice assignment from mixed fallback',()=>{
  const scenes=[...base.scenes];scenes[1]='[cast: Lucía] [speaker: Mateo] speaks.'
  assert.throws(()=>assertLocalH3Split60VoiceContract({ ...base,scenes }),/visible/u)
  const noCast=[...base.scenes];noCast[1]='[speaker: Mateo] speaks.'
  assert.throws(()=>assertLocalH3Split60VoiceContract({ ...base,scenes:noCast }),/visible/u)
  const absent=[...base.scenes];absent[1]='[cast: Lucía, Mateo] They speak.'
  assert.throws(()=>assertLocalH3Split60VoiceContract({ ...base,scenes:absent }),/speaker/u)
  assert.throws(()=>assertLocalH3Split60VoiceContract({ ...base,speakerVoices:[
    base.speakerVoices[0],{ speaker:'Mateo',voice:'Mixed male and female voices' }] }),/individual/u)
})
test('ordinary durations unchanged and no cards for a silent sixty-second plan',()=>{
  assert.doesNotThrow(()=>assertLocalH3Split60VoiceContract({ ...base,durationSeconds:24,speakerVoices:undefined }))
  assert.doesNotThrow(()=>assertLocalH3Split60VoiceContract({ ...base,dialogue:Array(15).fill(''),scenes:Array(15).fill('[cast: Lucía, Mateo] They watch.'),speakerVoices:undefined }))
})
