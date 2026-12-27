import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildNikoPinned22Graph,NIKO_ORIGINAL_PINNED22_GRAPH_POLICY_SHA} from './phoenix-niko-av-worker.mjs'
const base={prompt:'Qualification test',seed:42,profile:'original-anyflow4',speakerRef:true}
test('voice guide conditions an independent take natively and preserves reference/latent/audio outputs',()=>{const g=buildNikoPinned22Graph({...base,continuation:false,voiceGuide:true});assert.equal(g['39']?.class_type,'LoadAudio');assert.equal(g['39'].inputs.audio,'voice-guide.wav');assert.deepEqual(g['40'].inputs,{positive:['5',0],audio_vae:['4',0],audio:['39',0],latent:['5',1],frame_idx:0});assert.deepEqual(g['32'].inputs.conditioning,['40',0]);assert.deepEqual(g['14'].inputs,{images:['33',0],audio:['33',1],fps:24});assert.deepEqual(g['34'].inputs.latent,['11',0]);assert.deepEqual(g['5'].inputs['ref_images.ref_image_1'],['36',0])})
test('voice in continuation begins after exactly 22 pinned frames',()=>{const g=buildNikoPinned22Graph({...base,continuation:true,voiceGuide:true});assert.equal(g['40']?.inputs.frame_idx,22);assert.equal(g['31'].inputs.latent_path,'predecessor.safetensors');assert.equal(g['32'].inputs.context_length,'22');assert.deepEqual(g['32'].inputs.conditioning,['40',0])})
test('existing calibrated graph hash and native default are unchanged',()=>{assert.equal(NIKO_ORIGINAL_PINNED22_GRAPH_POLICY_SHA,'d6004801825fc7c2fb610bf7d3fe89c9a09c20d11f76ce2d91eb21e263fec392');const g=buildNikoPinned22Graph({...base,continuation:true});assert.ok(!g['39']);assert.deepEqual(g['32'].inputs.conditioning,['5',0])})
test('unqualified Singularity voice guide and unqualified long native input fail closed',()=>{assert.throws(()=>buildNikoPinned22Graph({...base,profile:'singularity-v3',continuation:false,voiceGuide:true}));assert.throws(()=>buildNikoPinned22Graph({...base,continuation:false,voiceGuide:true,nativeSeconds:15}))})
test('independent change of camera preserves both opening picture and audio guide without replacing either',()=>{
 const g=buildNikoPinned22Graph({...base,continuation:false,openingGuide:true,voiceGuide:true});assert.deepEqual(g['38'].inputs.image,['37',0]);assert.deepEqual(g['40'].inputs.positive,['38',0]);assert.deepEqual(g['40'].inputs.audio,['39',0]);assert.deepEqual(g['32'].inputs.conditioning,['40',0]);assert.deepEqual(g['34'].inputs.latent,['11',0]);
})
test('protected dialogue and ambience timeline binds the independently encoded joint latent to the sampler',()=>{
 const g=buildNikoPinned22Graph({...base,continuation:false,openingGuide:true,voiceGuide:true,protectedAudio:{voiceStartFrame:10}})
 assert.equal(g['40'].inputs.frame_idx,10)
 assert.deepEqual(g['42'],{class_type:'LoadAudio',inputs:{audio:'timeline.wav'}})
 assert.deepEqual(g['41'],{class_type:'PhoenixH3LockedDialogue',inputs:{latent:['32',2],audio_vae:['4',0],audio:['42',0],frames:158}})
 assert.deepEqual(g['11'].inputs.latent_image,['41',0])
 assert.deepEqual(g['14'].inputs,{images:['33',0],audio:['33',1],fps:24})
 assert.deepEqual(g['34'].inputs.latent,['11',0])
})
test('protected audio rejects unqualified clock, continuation, absent voice, and invalid speech position',()=>{
 const p={...base,continuation:false,voiceGuide:true,protectedAudio:{voiceStartFrame:10}}
 for(const change of [{continuation:true},{nativeSeconds:15},{voiceGuide:false},{protectedAudio:{voiceStartFrame:-1}},{protectedAudio:{voiceStartFrame:158}},{protectedAudio:{voiceStartFrame:1.5}}]){
  assert.throws(()=>buildNikoPinned22Graph({...p,...change}),/protected|Unqualified guided voice/i)
 }
})
test('protected timeline requires exact stereo PCM clock, immutable voice and mix hashes, and a bounded cue', async()=>{
 const {validateNikoProtectedTimeline}=await import('./phoenix-niko-av-worker.mjs')
 const {createHash}=await import('node:crypto')
 const digest=b=>createHash('sha256').update(b).digest('hex')
 const pcm=(ch,rate,samples)=>{const b=Buffer.alloc(44+samples*ch*2);b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(ch,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*ch*2,28);b.writeUInt16LE(ch*2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);b.writeInt16LE(100,44);return b}
 const wav=pcm(1,32000,92160),mix=pcm(2,32000,210667),start=Math.round(10*32000/24)
 for(let i=0;i<92160;i++){const value=Math.round(500*Math.sin(i*.015));wav.writeInt16LE(value,44+i*2);mix.writeInt16LE(value,44+(start+i)*4);mix.writeInt16LE(value,46+(start+i)*4)}
 const voice={wav,sha:digest(wav)}
 const timeline={wav:mix,sha:digest(mix),voiceGuideSha:voice.sha,voiceStartFrame:10,preflightSha:'a'.repeat(64),ambientSourceSha:'b'.repeat(64),ambience:'verified-source'}
 assert.equal(typeof validateNikoProtectedTimeline,'function')
 assert.deepEqual(validateNikoProtectedTimeline(timeline,voice),{voiceStartFrame:10,audioSamples:210667})
 for(const change of [{sha:'0'.repeat(64)},{voiceGuideSha:'0'.repeat(64)},{voiceStartFrame:120},{preflightSha:''},{ambientSourceSha:undefined},{ambience:'unverified'}])assert.throws(()=>validateNikoProtectedTimeline({...timeline,...change},voice),/protected audio/i)
 const short=pcm(2,32000,210666),mono=pcm(1,32000,210667),wrong=pcm(2,44100,210667),clipped=Buffer.from(mix);clipped.writeInt16LE(32767,44)
 for(const b of [short,mono,wrong,clipped])assert.throws(()=>validateNikoProtectedTimeline({...timeline,wav:b,sha:digest(b)},voice),/protected audio/i)
 assert.throws(()=>validateNikoProtectedTimeline({...timeline,ambience:'explicit-silence'},voice),/protected audio/i)
 assert.throws(()=>validateNikoProtectedTimeline({...timeline,ambience:'explicit-silence',ambientSourceSha:undefined},voice),/protected audio/i)
 const quiet=Buffer.from(mix);quiet.writeInt16LE(0,44)
 assert.deepEqual(validateNikoProtectedTimeline({...timeline,wav:quiet,sha:digest(quiet),ambience:'explicit-silence',ambientSourceSha:undefined},voice),{voiceStartFrame:10,audioSamples:210667})
})
test('protected mix must audibly contain the full exact guide, at the declared cue',async()=>{
 const {validateNikoProtectedTimeline}=await import('./phoenix-niko-av-worker.mjs')
 const {createHash}=await import('node:crypto')
 const digest=b=>createHash('sha256').update(b).digest('hex')
 const pcm=(ch,rate,n)=>{const b=Buffer.alloc(44+n*ch*2);b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(ch,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*ch*2,28);b.writeUInt16LE(ch*2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);return b}
 const voiceWav=pcm(1,32000,64000),mix=pcm(2,32000,210667),start=Math.round(10*32000/24)
 let rng=42
 for(let i=0;i<64000;i++){rng=(Math.imul(rng,1664525)+1013904223)>>>0;const value=(rng>>>20)-2048;voiceWav.writeInt16LE(value,44+i*2);mix.writeInt16LE(value,44+(start+i)*4);mix.writeInt16LE(value,46+(start+i)*4)}
 const voice={wav:voiceWav,sha:digest(voiceWav)},base={voiceGuideSha:voice.sha,voiceStartFrame:10,preflightSha:'a'.repeat(64),ambience:'explicit-silence'}
 const timeline=b=>({...base,wav:b,sha:digest(b)})
 assert.doesNotThrow(()=>validateNikoProtectedTimeline(timeline(mix),voice))
 const substituted=Buffer.from(mix)
 for(let i=0;i<64000;i++){substituted.writeInt16LE(300,44+(start+i)*4);substituted.writeInt16LE(300,46+(start+i)*4)}
 assert.throws(()=>validateNikoProtectedTimeline(timeline(substituted),voice),/protected audio/i)
 const partial=Buffer.from(mix);partial.fill(0,44+(start+48000)*4,44+(start+64000)*4)
 assert.throws(()=>validateNikoProtectedTimeline(timeline(partial),voice),/protected audio/i)
 const shifted=pcm(2,32000,210667);mix.copy(shifted,44+(start+800)*4,44+start*4,44+(start+64000)*4)
 assert.throws(()=>validateNikoProtectedTimeline({...timeline(shifted),ambience:'verified-source',ambientSourceSha:'b'.repeat(64)},voice),/protected audio/i)
})
test('isolated native 15s protected graph binds the full clock and both guides without opening ordinary admission',async()=>{
 const {buildNikoProtectedLongQualificationGraph,nikoProtectedLongGraphPolicySha,nikoProtectedGraphPolicySha}=await import('./phoenix-niko-av-worker.mjs')
 const recipe={prompt:'A new long shot',seed:42,speakerRef:true,openingGuide:true,voiceStartFrame:28}
 const graph=buildNikoProtectedLongQualificationGraph(recipe)
 assert.equal(graph['5'].inputs.length,362)
 assert.deepEqual(graph['38'].inputs.image,['37',0])
 assert.equal(graph['40'].inputs.frame_idx,28)
 assert.deepEqual(graph['40'].inputs.positive,['38',0])
 assert.equal(graph['41'].inputs.frames,362)
 assert.deepEqual(graph['11'].inputs.latent_image,['41',0])
 assert.notEqual(nikoProtectedLongGraphPolicySha(true,true),nikoProtectedGraphPolicySha(true,true))
 assert.throws(()=>buildNikoProtectedLongQualificationGraph({...recipe,voiceStartFrame:362}))
 assert.throws(()=>buildNikoPinned22Graph({...base,continuation:false,openingGuide:true,voiceGuide:true,nativeSeconds:15,protectedAudio:{voiceStartFrame:28}}))
})

test('isolated long protected timeline checks 482667 native samples and speech within the 360 retained frames',async()=>{
 const {validateNikoProtectedLongTimeline,validateNikoProtectedTimeline}=await import('./phoenix-niko-av-worker.mjs')
 const {createHash}=await import('node:crypto')
 const digest=b=>createHash('sha256').update(b).digest('hex')
 const pcm=(ch,n)=>{const b=Buffer.alloc(44+n*ch*2);b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(ch,22);b.writeUInt32LE(32000,24);b.writeUInt32LE(32000*ch*2,28);b.writeUInt16LE(ch*2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);return b}
 const guide=pcm(1,16000),voice={wav:guide,sha:''}
 for(let i=0;i<16000;i++)guide.writeInt16LE(Math.round(900*Math.sin(i*.089)),44+2*i)
 voice.sha=digest(guide)
 const mixAt=frame=>{const mix=pcm(2,482667),start=Math.round(frame*32000/24);for(let i=0;i<16000;i++){const v=guide.readInt16LE(44+2*i);mix.writeInt16LE(v,44+(start+i)*4);mix.writeInt16LE(v,46+(start+i)*4)}return {wav:mix,sha:digest(mix),voiceGuideSha:voice.sha,voiceStartFrame:frame,preflightSha:'a'.repeat(64),ambience:'explicit-silence'}}
 const valid=mixAt(28)
 assert.deepEqual(validateNikoProtectedLongTimeline(valid,voice),{voiceStartFrame:28,audioSamples:482667})
 assert.throws(()=>validateNikoProtectedTimeline(valid,voice),/protected audio/i)
 assert.throws(()=>validateNikoProtectedLongTimeline(mixAt(348),voice),/protected audio/i)
 const short=pcm(2,480000)
 assert.throws(()=>validateNikoProtectedLongTimeline({...valid,wav:short,sha:digest(short)},voice),/protected audio/i)
})
