import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildOriginalMusicRequest, inspectOriginalMusicWav, validateEnrichedMusicRequest } from '../src/local-experts/music.ts'

test('selects exact original-only ACE-Step weights and lossless audio',()=>{
  const r=buildOriginalMusicRequest({ description:'Original piano texture',seconds:15,seed:42 })
  assert.equal(r.lyrics,'[Instrumental]')
  assert.equal(r.lm_model,'acestep-5Hz-lm-4B-Q8_0.gguf')
  assert.equal(r.synth_model,'acestep-v15-turbo-Q8_0.gguf')
  assert.equal(r.vae,'vae-BF16.gguf')
  assert.equal(r.task_type,'text2music')
  assert.equal(r.output_format,'wav32')
  assert.equal(r.duration,15)
  assert.throws(()=>buildOriginalMusicRequest({ description:' ',seconds:15,seed:42 }),/invalid/)
  assert.throws(()=>buildOriginalMusicRequest({ description:'test',seconds:0,seed:42 }),/invalid/)
})

test('enriched LM request cannot change models, task, duration or insert reference sources',()=>{
  const request=buildOriginalMusicRequest({ description:'Original texture',seconds:15,seed:42 })
  assert.doesNotThrow(()=>validateEnrichedMusicRequest({ ...request,audio_codes:'1,2,3' },request))
  assert.throws(()=>validateEnrichedMusicRequest({ ...request,task_type:'cover' },request),/invalid/)
  assert.throws(()=>validateEnrichedMusicRequest({ ...request,synth_model:'other.gguf' },request),/invalid/)
  assert.throws(()=>validateEnrichedMusicRequest({ ...request,duration:90 },request),/invalid/)
  assert.throws(()=>validateEnrichedMusicRequest({ ...request,adapter:'arbitrary' },request),/invalid/)
  assert.throws(()=>validateEnrichedMusicRequest({ ...request,src_audio:'external' },request),/invalid/)
})

function wavFixture(seconds:number, sample:number):Buffer {
  const bytes=seconds*48000*8
  const b=Buffer.alloc(bytes+44)
  b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16)
  b.writeUInt16LE(3,20);b.writeUInt16LE(2,22);b.writeUInt32LE(48000,24);b.writeUInt32LE(48000*8,28)
  b.writeUInt16LE(8,32);b.writeUInt16LE(32,34);b.write('data',36);b.writeUInt32LE(bytes,40)
  for(let i=44;i<b.length;i+=4)b.writeFloatLE(sample,i)
  return b
}
test('only complete stereo 48 kHz finite non-silent lossless WAV of requested duration passes',()=>{
  const ok=wavFixture(5,0.1)
  assert.deepEqual(inspectOriginalMusicWav(ok,5),{ seconds:5,channels:2,sampleRateHz:48000,format:'float32' })
  assert.throws(()=>inspectOriginalMusicWav(ok,6),/duration/)
  assert.throws(()=>inspectOriginalMusicWav(wavFixture(5,0),5),/silent/)
  assert.throws(()=>inspectOriginalMusicWav(wavFixture(5,NaN),5),/invalid/)
  assert.throws(()=>inspectOriginalMusicWav(ok.subarray(0,100),5),/invalid/)
})
