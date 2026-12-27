import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildOriginalMusicRequest, inspectOriginalMusicWav, validateEnrichedMusicRequest, fitMusicCodeClock, nextMusicLmDuration, prepareMusicCodeClock } from '../src/local-experts/music.ts'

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

const codes=(count:number)=>Array.from({ length:count },(_,i)=>String(i+1)).join(',')
test('checks the 5 Hz code clock before synthesis; rejects the observed early EOS qualification lengths',()=>{
  for(const count of [58,60,70,73])assert.equal(fitMusicCodeClock(codes(count),15),undefined)
  assert.deepEqual(fitMusicCodeClock(codes(74),15),{ audioCodes:codes(74),sourceCodeCount:74,renderCodeCount:74 })
  assert.deepEqual(fitMusicCodeClock(codes(299),60),{ audioCodes:codes(299),sourceCodeCount:299,renderCodeCount:299 })
  assert.deepEqual(fitMusicCodeClock(codes(315),60),{ audioCodes:codes(300),sourceCodeCount:315,renderCodeCount:300 })
  assert.throws(()=>fitMusicCodeClock('1,2,banana',15),/invalid/)
  assert.throws(()=>fitMusicCodeClock('1,65535,2',15),/invalid/)
  assert.throws(()=>fitMusicCodeClock('1,,2',15),/invalid/)
  assert.equal(nextMusicLmDuration(15,58,15),20)
  assert.equal(nextMusicLmDuration(60,280,60),65)
  assert.equal(nextMusicLmDuration(180,750,180),180)
})

test('one short LM candidate retries only the planning horizon and preserves original lyric, seed and render duration',async()=>{
  const original=buildOriginalMusicRequest({ description:'Original acoustic rhythm',seconds:60,seed:42,originalLyrics:'Un nuevo día comienza.',vocalLanguage:'es' })
  const plans:number[]=[]
  const result=await prepareMusicCodeClock(original,async(plan,attempt)=>{
    plans.push(plan.duration)
    assert.equal(plan.lyrics,original.lyrics)
    return { ...plan,audio_codes:codes(attempt===1?280:315) }
  },new AbortController().signal)
  assert.deepEqual(plans,[60,65])
  assert.equal(result.conditioning,'lm-guided')
  assert.equal(result.request.duration,60)
  assert.equal(result.request.lyrics,original.lyrics)
  assert.equal(result.request.seed,42)
  assert.equal(result.renderCodeCount,300)
  assert.equal(result.request.audio_codes,codes(300))
})

test('two valid early-EOS candidates use direct text clock rather than fake, repeat or pad musical codes',async()=>{
  const original=buildOriginalMusicRequest({ description:'Original instrumental',seconds:15,seed:42 })
  const result=await prepareMusicCodeClock(original,async(plan,attempt)=>({ ...plan,audio_codes:codes(attempt===1?58:60) }),
    new AbortController().signal)
  assert.deepEqual(result.attempts,[{ plannedSeconds:15,codeCount:58 },{ plannedSeconds:20,codeCount:60 }])
  assert.equal(result.conditioning,'direct-text-fallback')
  assert.equal(result.request.duration,15)
  assert.equal(result.request.caption,original.caption)
  assert.equal(result.request.lyrics,original.lyrics)
  assert.equal(result.request.audio_codes,'')
  assert.equal(result.renderCodeCount,0)
  await assert.rejects(prepareMusicCodeClock(original,async plan=>({ ...plan,audio_codes:'1,invalid' }),new AbortController().signal),/invalid/)
  const cancelled=new AbortController();cancelled.abort()
  await assert.rejects(prepareMusicCodeClock(original,async()=>{throw Error('unexpected dispatch')},cancelled.signal),/aborted/i)
})
