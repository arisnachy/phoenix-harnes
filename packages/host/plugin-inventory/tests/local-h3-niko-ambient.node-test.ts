import { test } from 'node:test'
import assert from 'node:assert/strict'
import { continuousNikoAmbientContract, reviewNikoRetainedAmbientSeam, canCorroborateEmptySpeechWindow, verifyNikoAmbientSpeechProof } from '../src/local-h3-niko-ambient.ts'

const sha=(c:string)=>c.repeat(64)
const prior={ path:'prior.mp4',sha:sha('a'),frames:158,lastKeptFrame:143 }
const next={ path:'next.mp4',sha:sha('b'),frames:158 }
const bed={ soundscape:'Quiet room ambience',music:'N/A' }
const contract={ priorScene:'[scene-id: room] Ana sits.',nextScene:'[scene-id: room] Ana stands.',
  continuation:false,priorAudio:bed,nextAudio:bed }
const speech={ prior:{ verified:true as const,line:'previous line',bounds:{ start:1,end:4.5 } },
  next:{ verified:true as const,line:'next line',bounds:{ start:.4,end:3.2 } } }
const measurement={ version:1,previousVideoSha:prior.sha,followingVideoSha:next.sha,previousFrames:158,followingFrames:158,
  speechFreeCertification:'caller-required',passed:false,windowSamples:8000,previousRms:.007622332777827978,
  nextRms:.001959419809281826,deltaDb:-11.799208220836931,boundaryStep:.010008486919105053,
  previousEndFrame:144,nextStartFrame:0,previousEndSample:192000,nextStartSample:0 }
test('authored ambience is comparable only across a continuous place and unchanged non-musical bed',()=>{
  assert.equal(continuousNikoAmbientContract(contract),true)
  assert.equal(continuousNikoAmbientContract({ ...contract,nextScene:'[scene-id: street] Ana stands.' }),false)
  assert.equal(continuousNikoAmbientContract({ ...contract,nextAudio:{ ...bed,soundscape:'Thunder starts' } }),false)
  assert.equal(continuousNikoAmbientContract({ ...contract,nextAudio:{ ...bed,music:'Score' } }),false)
  assert.equal(continuousNikoAmbientContract({ ...contract,priorScene:'A',nextScene:'B',continuation:true }),true)
})
test('gate measures exact retained clock only after the independently corroborated voices leave a quarter-second margin',async()=>{
  let calls=0
  const measure=async(expected:Parameters<typeof reviewNikoRetainedAmbientSeam>[1]['measure'] extends (v:infer T)=>Promise<unknown>?T:never)=>{
    calls++
    assert.equal(expected.previousEndFrame,144)
    assert.equal(expected.nextStartFrame,0)
    return measurement
  }
  const result=await reviewNikoRetainedAmbientSeam({ contract,prior,next,speech },{ measure })
  assert.equal(result.status,'mismatch')
  assert.equal(calls,1)
  for(const blocked of [
    { ...speech,prior:{ ...speech.prior,bounds:{ start:1,end:5.85 } } },
    { ...speech,next:{ ...speech.next,bounds:{ start:.1,end:3.2 } } },
    { ...speech,next:{ ...speech.next,verified:false as const } },
  ]){
    const result=await reviewNikoRetainedAmbientSeam({ contract,prior,next,speech:blocked },{ measure })
    assert.equal(result.status,'not-observed')
  }
  assert.equal(calls,1)
})
test('a precise concordant read may justify inspecting the empty interval, but conflicting exact clocks do not',()=>{
  const early={ exact:true,bounds:{ start:0,end:3.2 } },later={ exact:true,bounds:{ start:.4,end:3.2 } }
  assert.equal(canCorroborateEmptySpeechWindow([early,later],0,8,158),true)
  assert.equal(canCorroborateEmptySpeechWindow([early,early,later],0,8,158),false)
  assert.equal(canCorroborateEmptySpeechWindow([early,{ ...later,exact:false }],0,8,158),false)
})
test('independent exact-window empty proof can resolve a conservative full-clip speech clock',async()=>{
  const clock={ ...speech,next:{ ...speech.next,bounds:{ start:0,end:3.2 },
    emptyWindow:{ sourceSha:next.sha,sliceSha:sha('d'),firstFrame:0,lastExclusive:8,
      twoIndependentEmpty:true as const,timedCorroboration:true as const } } }
  const observed=await reviewNikoRetainedAmbientSeam({ contract,prior,next,speech:clock },{ measure:async()=>measurement })
  assert.equal(observed.status,'mismatch')
  for(const bad of [{ ...clock.next.emptyWindow,sourceSha:sha('e') },
    { ...clock.next.emptyWindow,lastExclusive:5 },{ ...clock.next.emptyWindow,timedCorroboration:false as const }]){
    assert.equal((await reviewNikoRetainedAmbientSeam({ contract,prior,next,speech:{ ...clock,next:{ ...clock.next,emptyWindow:bad } } },
      { measure:async()=>measurement })).status,'not-observed')
  }
})

test('a persisted seam must preserve the exact approved lines and the speech-free bounds',()=>{
  const scope={ previous:prior,following:next,previousEndFrame:144,nextStartFrame:0 as const }
  assert.equal(verifyNikoAmbientSpeechProof(speech,scope,speech.prior.line,speech.next.line),true)
  assert.equal(verifyNikoAmbientSpeechProof({ ...speech,next:{ verified:true,line:'' } },scope,speech.prior.line,speech.next.line),false)
  assert.equal(verifyNikoAmbientSpeechProof({ ...speech,prior:{ ...speech.prior,bounds:{ start:1,end:5.9 } } },
    scope,speech.prior.line,speech.next.line),false)
})
test('a measured mismatch cannot be relabeled a passing seam or bound to a discarded tail',async()=>{
  for(const bad of [{ ...measurement,passed:true },{ ...measurement,previousEndFrame:158,previousEndSample:210667 },
    { ...measurement,followingVideoSha:sha('c') },{ ...measurement,deltaDb:0 }]){
    const result=await reviewNikoRetainedAmbientSeam({ contract,prior,next,speech },{ measure:async()=>bad })
    assert.equal(result.status,'not-observed')
  }
  const match={ ...measurement,passed:true,nextRms:.007327035069465637,deltaDb:-.3431927036315181,boundaryStep:.011616868898272514 }
  assert.equal((await reviewNikoRetainedAmbientSeam({ contract,prior,next,speech },{ measure:async()=>match })).status,'match')
})
