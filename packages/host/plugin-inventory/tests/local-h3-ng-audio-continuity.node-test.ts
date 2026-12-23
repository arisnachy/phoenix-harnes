import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assessNativeNgAudioContinuity, buildNgAudioContinuityReceipt, type NgAudioContinuityInput } from '../src/local-h3-ng-audio-continuity.ts'
const candidateSha='a'.repeat(64),planSha='b'.repeat(64),rate=32000,full=[0,rate*8] as const
const input=():NgAudioContinuityInput=>({
  candidateSha,planSha,sourceRelativePath:'output/exact.mp4',frames:192,sampleRate:rate,physicalSeamFrames:[107],speechVerified:true,
  recognizers:[{ engine:'whisper-tiny',candidateSha,receiptSha:'c'.repeat(64),fullTrack:true,checkedSamples:full,
    timingComplete:true,wordSeconds:[[4.7,5.1]] },
  { engine:'independent-parakeet',candidateSha,receiptSha:'d'.repeat(64),fullTrack:true,checkedSamples:full,
    timingComplete:true,wordSeconds:[[4.65,5.2]] }],
  vad:{ candidateSha,receiptSha:'e'.repeat(64),checkedSamples:full,voiceSamples:[[150000,160000]] },
  acoustic:{ planSha,seams:[{ physicalFrame:107,acousticIntent:'same-environment',beforeEnvironmentId:'rain',afterEnvironmentId:'rain' }] },
})
test('trusted full-track ASR union and actual VAD build exact native clock, not nominal seams',()=>{
  const r=buildNgAudioContinuityReceipt(input())
  assert.ok(r)
  assert.equal(r.seams[0]?.physicalFrame,107)
  assert.deepEqual(r.speech.asrSpeechSamples,[[150400,163200],[148800,166400]])
  assert.deepEqual(r.speech.vad.voiceSamples,[[150000,160000]])
})
test('missing VAD, stale evidence, duplicate engine, unknown acoustic contract never invoke assessor',async()=>{
  const base=input()
  for(const value of [{ ...base,vad:undefined },{ ...base,acoustic:undefined },{ ...base,speechVerified:false },
    { ...base,vad:{ ...base.vad, candidateSha:planSha } }]){
    const i=value as NgAudioContinuityInput
    const r=await assessNativeNgAudioContinuity(i,async()=>{ throw Error('must not call')},new AbortController().signal)
    assert.equal(r.status,'not-observed')
  }
  const first=base.recognizers?.[0];assert.ok(first)
  assert.equal(buildNgAudioContinuityReceipt({ ...base,recognizers:[first,first] }),undefined)
  assert.equal(buildNgAudioContinuityReceipt({ ...base,sourceRelativePath:'../another-job.mp4' }),undefined)
})
test('verified read-only report surfaces a natural measured finding and never approves',async()=>{
  const r=await assessNativeNgAudioContinuity(input(),async req=>({
    sourceSha256:req.source.sha256,approved:false,audioModified:false,nativeSamples:rate*8,sampleRate:rate,
    pcmFloat32Sha256:'f'.repeat(64),seams:[{ ...req.seams[0],status:'review-persistent-acoustic-shift-seam-obscured' }],
  }),new AbortController().signal)
  assert.equal(r.status,'measured-review')
  assert.equal(r.approved,false)
  if(r.status==='measured-review')assert.match(r.notice,/área de mejora acústica.*4.46 s/iu)
})
test('assessor mismatch or claim of changed audio fails closed',async()=>{
  const i=input()
  for(const result of [{ sourceSha256:planSha },{ sourceSha256:candidateSha,approved:true,audioModified:false },
    { sourceSha256:candidateSha,approved:false,audioModified:true }]){
    const r=await assessNativeNgAudioContinuity(i,async()=>result,new AbortController().signal)
    assert.equal(r.status,'not-observed')
  }
})
test('abort propagates and no runner executes for cancelled review',async()=>{
  const abort=new AbortController();abort.abort()
  await assert.rejects(()=>assessNativeNgAudioContinuity(input(),async()=>{ throw Error('must not execute') },abort.signal))
})
