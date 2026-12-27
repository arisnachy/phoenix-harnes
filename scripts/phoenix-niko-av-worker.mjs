import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { rename, copyFile, lstat, mkdir, open, realpath, writeFile, readdir, readFile } from 'node:fs/promises'
import { execFile, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { isAbsolute, join, relative, win32, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { buildRef2vaGraph, H3_SINGULARITY_PROFILE, H3_ORIGINAL_PROFILE } from './phoenix-ref2va-workflow.mjs'
import { verifyRef2va } from './phoenix-ref2va-worker.mjs'

export function protectedAudioProbeSha(longProtected){
  const probeSha=longProtected?'ab92aa8b4e7f34ee503e813dd1d5fb69b7b4523cd9ed5e7c7e33c4ee101b03cd':'d8c81448859b63be4385a1c9f2188905d8821877f582bf0ba84f9b1f0e4aaecc'
  return probeSha
}

const exec = promisify(execFile)
const MODEL_SHA = '2299f7312f8e639581881c02a4579d3a1270f1540dacb264a4a39dd2e33f7d0e'
export const ORIGINAL_MODEL_SHA = '9255f52b6677845ad238f20dfaafa94727053694127ab7f255c048f0f9365779'
const NIKO_COMMIT = 'a3dcceab0329ca7afcd6d2eb9ea3dcfeeeea3d76'
const sha = x => createHash('sha256').update(x).digest('hex')
const validSha = x => typeof x === 'string' && /^[a-f0-9]{64}$/u.test(x)
const id = x => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,96}$/u.test(x)
const png = b => Buffer.isBuffer(b) && b.length >= 24 && b.length <= 24 * 1024 * 1024 && b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))

/** Native frame and AV tensor grids measured on the pinned Original runtime.
 * The ordinary six-second path remains byte-for-byte unchanged. */
export function nikoNativeAVLayout(nativeSeconds=6){
  const clocks=new Map([[6,[158,47,263]],[12,[294,87,490]],[15,[362,107,603]]])
  const clock=clocks.get(nativeSeconds)
  if(!clock)throw Error('Unknown native shot clock')
  const [frames,videoSteps,audioSteps]=clock
  const audioBytes=32*2*audioSteps*4
  return {frames,videoSteps,audioSteps,audioBytes,bytes:audioBytes+24*videoSteps*30*54*4}
}

/** The exact lab-approved pinned22 graph. Only the delivery paths and ordered references are isolated per attempt. */
export function buildNikoPinned22Graph(input) { return buildNikoGraph(input,false) }

/** Non-production native clock graph; no ordinary render may select it. */
export function buildNikoProtectedLongQualificationGraph({prompt,seed,speakerRef,openingGuide,voiceStartFrame}) {
  return buildNikoGraph({prompt,seed,speakerRef,openingGuide,continuation:false,profile:H3_ORIGINAL_PROFILE,
    nativeSeconds:15,voiceGuide:true,protectedAudio:{voiceStartFrame}},true)
}
export function nikoProtectedLongGraphPolicySha(speakerRef,openingGuide) {
  return sha(JSON.stringify(buildNikoProtectedLongQualificationGraph({prompt:'Protected native 15 qualification',
    seed:42,speakerRef,openingGuide,voiceStartFrame:0})))
}
function buildNikoGraph({prompt, seed, continuation, speakerRef, openingGuide=false,profile=H3_SINGULARITY_PROFILE,nativeSeconds=6,
  voiceGuide=false,protectedAudio},longProtectedLab) {
  if (typeof continuation !== 'boolean' || typeof speakerRef !== 'boolean') throw Error('Invalid Niko input')
  if(typeof openingGuide!=='boolean'||(openingGuide&&continuation))throw Error('Invalid opening guide for latent continuation')
  if(typeof voiceGuide!=='boolean'||(voiceGuide&&(profile!==H3_ORIGINAL_PROFILE||nativeSeconds!==6&&!longProtectedLab)))throw Error('Unqualified guided voice profile')
  if(![H3_SINGULARITY_PROFILE,H3_ORIGINAL_PROFILE].includes(profile)) throw Error('Unknown Niko profile')
  const layout=nikoNativeAVLayout(nativeSeconds)
  if(protectedAudio!==undefined&&(!protectedAudio||typeof protectedAudio!=='object'||!voiceGuide||continuation||profile!==H3_ORIGINAL_PROFILE||nativeSeconds!==6&&!longProtectedLab||!Number.isInteger(protectedAudio.voiceStartFrame)||protectedAudio.voiceStartFrame<0||protectedAudio.voiceStartFrame>=layout.frames))throw Error('Unqualified protected audio timeline')
  if(nativeSeconds!==6&&(profile!==H3_ORIGINAL_PROFILE||continuation||openingGuide&&!longProtectedLab))
    throw Error('Long native Original qualification permits independent first shots only')
  const g = buildRef2vaGraph(prompt, seed, 6, false, false, 0, '480p', profile, 'niko-structured')
  const node = (class_type,inputs) => ({class_type, inputs})
  g['5'].inputs.length = layout.frames
  g['16'].inputs.image = 'cast-group.png'
  if (speakerRef) {
    g['36'] = node('LoadImage',{image:'speaker.png'})
    g['5'].inputs['ref_images.ref_image_1']=['36',0]
  }
  g['31']=node('MiniMaxH3MotionContextLoadLatent',{
    latent_path: continuation ? 'predecessor.safetensors' : 'clip',
    stock_format:false,clip_index:continuation?1:0,folder:continuation?'input':'output',
  })
  g['32']=node('MiniMaxH3MotionContext',{
    context_length:'22',audio_vae:['4',0],hold:'pinned',conditioning:['5',0],vae:['3',0],
    latent:['5',1],context_latent:['31',0],sound_release:12,geiru_drop:false,audio_context_length:18,
  })
  if(openingGuide){
    g['37']=node('LoadImage',{image:'opening-guide.png'})
    g['38']=node('MiniMaxH3AddGuide',{positive:['5',0],vae:['3',0],latent:['5',1],image:['37',0],frame_idx:0})
    g['32'].inputs.conditioning=['38',0]
  }
  if(voiceGuide){
    g['39']=node('LoadAudio',{audio:'voice-guide.wav'})
    g['40']=node('MiniMaxH3AddGuide',{positive:[openingGuide?'38':'5',0],audio_vae:['4',0],audio:['39',0],latent:['5',1],frame_idx:protectedAudio?.voiceStartFrame??(continuation?22:0)})
    g['32'].inputs.conditioning=['40',0]
  }
  g['11'].inputs.positive=['32',0]
  g['11'].inputs.latent_image=['32',2]
  if(protectedAudio!==undefined){
    g['42']=node('LoadAudio',{audio:'timeline.wav'})
    g['41']=node('PhoenixH3LockedDialogue',{latent:['32',2],audio_vae:['4',0],audio:['42',0],frames:layout.frames})
    g['11'].inputs.latent_image=['41',0]
  }
  g['33']=node('MiniMaxH3MotionContextTrim',{
    audio:['13',0],images:['12',0],trim_frames:['32',1],level_first_frame:true,last_clip:false,
    geiru_drop:['32',3],fps:24,match_tail:true,
  })
  g['14'].inputs={images:['33',0],audio:['33',1],fps:24}
  g['15'].inputs.filename_prefix='take'
  g['34']=node('MiniMaxH3MotionContextSaveLatent',{
    latent:['11',0],pin_frames:['32',1],filename_prefix:'clip',clip_index:1,geiru_drop:['32',3],
  })
  return g
}

export const NIKO_PINNED22_GRAPH_POLICY_SHA = sha(JSON.stringify(buildNikoPinned22Graph({
  prompt:'Qualification template',seed:42,continuation:true,speakerRef:true,
})))

export const NIKO_GUIDED_GRAPH_POLICY_SHA = sha(JSON.stringify(buildNikoPinned22Graph({
  prompt:'Qualification template',seed:42,continuation:false,speakerRef:true,openingGuide:true,
})))

export const NIKO_ORIGINAL_PINNED22_GRAPH_POLICY_SHA = sha(JSON.stringify(buildNikoPinned22Graph({
  prompt:'Qualification template',seed:42,continuation:true,speakerRef:true,profile:H3_ORIGINAL_PROFILE,
})))
export const NIKO_ORIGINAL_GUIDED_GRAPH_POLICY_SHA = sha(JSON.stringify(buildNikoPinned22Graph({
  prompt:'Qualification template',seed:42,continuation:false,speakerRef:true,openingGuide:true,profile:H3_ORIGINAL_PROFILE,
})))

/** Separate local trial policy. Never modifies legacy graph qualification. */
export function nikoActorVoiceGraphPolicySha(continuation,openingGuide=false){
  return sha(JSON.stringify(buildNikoPinned22Graph({prompt:'Voice guide lab qualification',seed:42,continuation,speakerRef:false,openingGuide,profile:H3_ORIGINAL_PROFILE,voiceGuide:true})))
}

/** Pin the independent six-second protected graph structure, separately from
 * the legacy actor-guide policy. Actual cue offsets are bound by the recipe. */
export function nikoProtectedGraphPolicySha(speakerRef,openingGuide){
  return sha(JSON.stringify(buildNikoPinned22Graph({prompt:'Protected audio qualification',seed:42,
    continuation:false,speakerRef,openingGuide,profile:H3_ORIGINAL_PROFILE,voiceGuide:true,
    protectedAudio:{voiceStartFrame:0}})))
}

/** Reconstruct and verify the actual experimental candidate graph and clocks.
 * This proves topology and receipt identity, not independent audiovisual QA. */
export function verifyNikoProtectedGraphEvidence({recipe,runtime,candidate,voiceGuideSha}={}){
  const fail=()=>{throw Error('Unqualified protected graph evidence')}
  const long=runtime?.scope==='protected-native15-qualification-only'
  const frames=long?362:158,audioSamples=Math.round(frames*32000/24)
  if(long&&(runtime.protectedNativeSeconds!==15||!validSha(runtime.baseNativeProofSha)
    ||candidate?.scope!==runtime.scope||candidate.baseNativeProofSha!==runtime.baseNativeProofSha
    ||candidate.baseRuntimeSha!==runtime.baseRuntimeSha||runtime.graphPolicySha!==nikoProtectedLongGraphPolicySha(recipe?.speakerRef,recipe?.openingGuide)))fail()
  if(!long&&(runtime?.protectedNativeSeconds!==undefined||runtime?.baseNativeProofSha!==undefined||candidate?.scope==='protected-native15-qualification-only'))fail()
  if(!recipe||typeof recipe.prompt!=='string'||!recipe.prompt.trim()||recipe.prompt.length>32768
    ||!Number.isSafeInteger(recipe.seed)||recipe.seed<0||typeof recipe.speakerRef!=='boolean'
    ||typeof recipe.openingGuide!=='boolean'||!Number.isInteger(recipe.voiceStartFrame)
    ||recipe.voiceStartFrame<0||recipe.voiceStartFrame>=(long?360:158)||!validSha(voiceGuideSha)
    ||runtime?.profile!==H3_ORIGINAL_PROFILE||runtime.modelSha!==ORIGINAL_MODEL_SHA
    ||!validSha(runtime.baseRuntimeSha)||!validSha(runtime.runtimeSha)||runtime.baseRuntimeSha===runtime.runtimeSha
    ||candidate?.status!=='candidate'||candidate.modelSha!==runtime.modelSha||candidate.runtimeSha!==runtime.runtimeSha
    ||candidate.previousAcceptedLatentSha!==null||candidate.actorVoiceGuideSha!==voiceGuideSha
    ||candidate.fps!==24||candidate.rawFrames!==frames||candidate.deliveredFrames!==frames||candidate.trimHeadFrames!==0
    ||candidate.trimTailFrames!==0||candidate.audioSampleRate!==32000||candidate.audioSamples!==audioSamples
    ||candidate.telemetryMisses!==0||!Number.isFinite(candidate.peakVRAM)||candidate.peakVRAM<=0||candidate.peakVRAM>12000)fail()
  const graph=long?buildNikoProtectedLongQualificationGraph(recipe):buildNikoPinned22Graph({prompt:recipe.prompt,seed:recipe.seed,continuation:false,
    speakerRef:recipe.speakerRef,openingGuide:recipe.openingGuide,profile:runtime.profile,voiceGuide:true,
    protectedAudio:{voiceStartFrame:recipe.voiceStartFrame}})
  const graphSha=sha(JSON.stringify(graph))
  if(graphSha!==candidate.graphSha)fail()
  return {graphSha,graphPolicySha:long?nikoProtectedLongGraphPolicySha(recipe.speakerRef,recipe.openingGuide):nikoProtectedGraphPolicySha(recipe.speakerRef,recipe.openingGuide)}
}
function protectedPcm16(wav){
  const fail=()=>{throw Error('Invalid protected audio PCM artifact')}
  if(!Buffer.isBuffer(wav)||wav.length<44||wav.toString('ascii',0,4)!=='RIFF'||wav.readUInt32LE(4)!==wav.length-8
    ||wav.toString('ascii',8,16)!=='WAVEfmt '||wav.readUInt32LE(16)!==16||wav.readUInt16LE(20)!==1
    ||wav.readUInt16LE(34)!==16||wav.toString('ascii',36,40)!=='data'||wav.readUInt32LE(40)!==wav.length-44)fail()
  const channels=wav.readUInt16LE(22),rate=wav.readUInt32LE(24),align=channels*2
  if(![1,2].includes(channels)||rate<8000||rate>96000||wav.readUInt16LE(32)!==align
    ||wav.readUInt32LE(28)!==rate*align||(wav.length-44)%align!==0)fail()
  return {channels,rate,samples:(wav.length-44)/align}
}

/** Match the supplied guide against the actual stereo mix, not merely its asserted hash.
 * The ten-millisecond search permits sample rounding/resampling, but not editorial drift.
 * Check each voiced half-second interval so a cut-off line cannot pass on its opening. */
function assertProtectedGuideInMix(timeline,voice,mix,guide,start,end,fail){
  const stride=4,expected=new Float64Array(Math.ceil((end-start)/stride))
  const sample=(index)=>{
    index=Math.min(index,guide.samples-1)
    let sum=0
    for(let ch=0;ch<guide.channels;ch++)sum+=voice.wav.readInt16LE(44+(index*guide.channels+ch)*2)
    return sum/guide.channels
  }
  for(let i=0;i<expected.length;i++){
    const pos=i*stride*guide.rate/mix.rate,k=Math.floor(pos),fraction=pos-k
    expected[i]=sample(k)*(1-fraction)+sample(k+1)*fraction
  }
  const measure=(lag,from,to)=>{
    let xx=0,yy=0,xy=0
    for(let i=from;i<to;i++){
      const x=expected[i],j=start+lag+i*stride
      const y=(timeline.wav.readInt16LE(44+j*4)+timeline.wav.readInt16LE(46+j*4))/2
      xx+=x*x;yy+=y*y;xy+=x*y
    }
    return {energy:xx,correlation:xx>0&&yy>0?xy/Math.sqrt(xx*yy):0,gain:xx>0?xy/xx:0}
  }
  let best,bestLag=0
  const maxLag=Math.round(.01*mix.rate)
  for(let lag=-maxLag;lag<=maxLag;lag++){
    if(start+lag<0||start+lag+(expected.length-1)*stride>=mix.samples)continue
    const current=measure(lag,0,expected.length)
    if(!best||current.correlation>best.correlation){best=current;bestLag=lag}
  }
  if(!best||best.energy/expected.length<16||best.correlation<.9||best.gain<.5||best.gain>1.5)fail()
  const size=Math.round(.5*mix.rate/stride)
  for(let from=0;from<expected.length;from+=size){
    const to=Math.min(from+size,expected.length),part=measure(bestLag,from,to)
    if(part.energy/(to-from)>=Math.max(16,best.energy/expected.length*.02)
      &&(part.correlation<.8||part.gain<.35||part.gain>1.75))fail()
  }
}
/** Validate the exact candidate timeline. The Host must independently verify the
 * ASR preflight and ambience receipt; this proves only structure, clock and integrity. */
export function validateNikoProtectedTimeline(timeline,voice){return validateProtectedClock(timeline,voice,158,158)}
/** Exact native 15s lab clock, including two raw frames discarded at the end. */
export function validateNikoProtectedLongTimeline(timeline,voice){return validateProtectedClock(timeline,voice,362,360)}
function validateProtectedClock(timeline,voice,rawFrames,retainedFrames){
  const fail=()=>{throw Error('Unqualified protected audio timeline')}
  if(!timeline||!voice||!validSha(timeline.sha)||!validSha(voice.sha)||timeline.voiceGuideSha!==voice.sha
    ||!validSha(timeline.preflightSha)||!Buffer.isBuffer(timeline.wav)||!Buffer.isBuffer(voice.wav)
    ||timeline.wav.length>2_000_000||voice.wav.length>640000||sha(timeline.wav)!==timeline.sha||sha(voice.wav)!==voice.sha
    ||!Number.isInteger(timeline.voiceStartFrame)||timeline.voiceStartFrame<0||timeline.voiceStartFrame>=retainedFrames
    ||!['verified-source','explicit-silence'].includes(timeline.ambience)
    ||(timeline.ambience==='verified-source'?!validSha(timeline.ambientSourceSha):timeline.ambientSourceSha!==undefined))fail()
  const mix=protectedPcm16(timeline.wav),guide=protectedPcm16(voice.wav)
  const audioSamples=Math.round(rawFrames*32000/24)
  if(mix.channels!==2||mix.rate!==32000||mix.samples!==audioSamples||guide.samples===0)fail()
  const start=Math.round(timeline.voiceStartFrame*mix.rate/24),end=start+Math.round(guide.samples*mix.rate/guide.rate)
  if(end>Math.round(retainedFrames*mix.rate/24)-Math.round(.08*mix.rate))fail()
  let speechEnergy=false
  for(let sample=0;sample<mix.samples;sample++){
    const l=timeline.wav.readInt16LE(44+sample*4),r=timeline.wav.readInt16LE(46+sample*4)
    if(l<=-32768||l>=32767||r<=-32768||r>=32767)fail()
    if(sample>=start&&sample<end){if(l!==0||r!==0)speechEnergy=true}
    else if(timeline.ambience==='explicit-silence'&&(l!==0||r!==0))fail()
  }
  if(!speechEnergy)fail()
  assertProtectedGuideInMix(timeline,voice,mix,guide,start,end,fail)
  return {voiceStartFrame:timeline.voiceStartFrame,audioSamples}
}

/** An experimental render is not admitted to the production ledger. Inputs are
 * hash-bound to a separate qualification preflight and isolated ambient track. */
export function validateNikoProtectedQualificationInput({runtime,voiceGuide,protectedAudio,speakerRef,openingGuide,predecessor}={}){
  const fail=()=>{throw Error('Unqualified protected audio qualification input')}
  const long=runtime?.scope==='protected-native15-qualification-only'
  if((!long&&runtime?.scope!=='protected-audio-qualification-only')||runtime.approved!==false||runtime.actorVoiceTrial!==true
    ||(long?runtime.protectedNativeSeconds!==15||!validSha(runtime.baseNativeProofSha)
      :runtime.protectedNativeSeconds!==undefined||runtime.baseNativeProofSha!==undefined)
    ||runtime.profile!==H3_ORIGINAL_PROFILE||runtime.modelSha!==ORIGINAL_MODEL_SHA||runtime.nativeQualification!==undefined
    ||predecessor!==undefined||typeof speakerRef!=='boolean'||typeof openingGuide!=='boolean'
    ||!validSha(runtime.baseRuntimeSha)||!validSha(runtime.runtimeSha)||runtime.baseRuntimeSha===runtime.runtimeSha
    ||runtime.graphPolicySha!==(long?nikoProtectedLongGraphPolicySha(speakerRef,openingGuide)
      :nikoProtectedGraphPolicySha(speakerRef,openingGuide)))fail()
  const clock=long?validateNikoProtectedLongTimeline(protectedAudio,voiceGuide):validateNikoProtectedTimeline(protectedAudio,voiceGuide)
  const {preflight,preflightSha,ambientWav,ambientSourceSha,ambience,wav,sha:timelineSha,voiceStartFrame}=protectedAudio
  if(!Buffer.isBuffer(preflight)||preflight.length>64*1024||sha(preflight)!==preflightSha)fail()
  let proof
  try{proof=JSON.parse(preflight.toString('utf8'))}catch{fail()}
  if(!proof||proof.version!==1||proof.scope!==(long?'isolated-native15-qualification-input':'isolated-qualification-input')
    ||(long?proof.nativeSeconds!==15||proof.baseNativeProofSha!==runtime.baseNativeProofSha
      :proof.nativeSeconds!==undefined||proof.baseNativeProofSha!==undefined)||proof.timelineSha!==timelineSha
    ||proof.voiceGuideSha!==voiceGuide.sha||proof.voiceStartFrame!==voiceStartFrame||proof.ambience!==ambience
    ||proof.ambientSourceSha!==ambientSourceSha)fail()
  if(ambience==='verified-source'){
    if(!Buffer.isBuffer(ambientWav)||sha(ambientWav)!==ambientSourceSha)fail()
    const ambientClock=protectedPcm16(ambientWav),guideClock=protectedPcm16(voiceGuide.wav)
    if(ambientClock.channels!==2||ambientClock.rate!==32000||ambientClock.samples!==clock.audioSamples)fail()
    const start=44+Math.round(voiceStartFrame*32000/24)*4,end=start+Math.round(guideClock.samples*32000/guideClock.rate)*4
    if(!wav.subarray(44,start).equals(ambientWav.subarray(44,start))||!wav.subarray(end).equals(ambientWav.subarray(end)))fail()
  }else if(ambientWav!==undefined)fail()
  return clock
}
/** Validate live nodes and socket names; V3 dynamic references are declared as one bounded autogrow group. */
export function assertNikoSockets(graph, info) {
  for (const {class_type,inputs} of Object.values(graph)) {
    const spec=info?.[class_type]
    if (!spec?.input) throw Error('Missing node '+class_type)
    const sockets={...spec.input.required,...spec.input.optional}
    for(const key of Object.keys(inputs)) {
      if(Object.hasOwn(sockets,key)) continue
      const m=/^(ref_images)\.ref_image_([01])$/u.exec(key)
      const dynamic=m && class_type==='MiniMaxH3ReferenceToVideo' && sockets[m[1]]
      const template=dynamic?.[1]?.template
      if(dynamic?.[0]==='COMFY_AUTOGROW_V3' && template?.prefix==='ref_image_' && template.min===0
        && Number.isInteger(template.max) && template.max>Number(m[2]) && template.input?.required?.ref_image?.[0]==='IMAGE') continue
      throw Error('Missing socket '+class_type+'.'+key)
    }
  }
  if(Object.values(graph).some(n=>n.class_type==='MiniMaxH3AddGuide')&&info.MiniMaxH3AddGuide?.output?.[0]!=='CONDITIONING')
    throw Error('Wrong output layout MiniMaxH3AddGuide')
  if(Object.values(graph).some(n=>n.class_type==='PhoenixH3LockedDialogue')
    &&(info.PhoenixH3LockedDialogue?.output?.[0]!=='LATENT'||info.PhoenixH3LockedDialogue?.output?.[1]!=='AUDIO'))
    throw Error('Wrong output layout PhoenixH3LockedDialogue')
  for(const [name, types] of Object.entries({
    MiniMaxH3MotionContextLoadLatent:['LATENT','INT','INT'],
    MiniMaxH3MotionContext:['CONDITIONING','INT','LATENT','INT'],
    MiniMaxH3MotionContextTrim:['IMAGE','AUDIO'],
  })) {
    if(!types.every((type,i)=>info[name]?.output?.[i]===type)) throw Error('Wrong output layout '+name)
  }
}


/** Content-address the external code and custom-node pack, never the model directory.
 * Explicitly resolve only the two pinned top-level node junctions; nested reparse points fail.
 */
export async function fingerprintNikoRuntime(comfyDir,signal,profile=H3_SINGULARITY_PROFILE) {
  return (await fingerprintNikoPack(comfyDir,signal,profile,false)).runtimeSha
}

/** Only the independent Original protected-audio runtime may carry its extra node.
 * The base hash remains the original immutable plan pin; the effective hash includes the node. */
export async function fingerprintNikoProtectedRuntime(comfyDir,signal){
  return await fingerprintNikoPack(comfyDir,signal,H3_ORIGINAL_PROFILE,true)
}

async function fingerprintNikoPack(comfyDir,signal,profile,protectedAudio) {
  if(![H3_SINGULARITY_PROFILE,H3_ORIGINAL_PROFILE].includes(profile))throw Error('Unknown Niko profile')
  const root=await realpath(comfyDir), digest=createHash('sha256')
  let count=0
  const code=/\.(?:py|json|toml|yaml|yml|dll|pyd|so|cu|cpp|c|h|hpp|txt)$/iu
  async function file(path,label) {
    signal.throwIfAborted()
    const stat=await lstat(path)
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>512*1024*1024)throw Error('Unsafe runtime code file')
    const h=createHash('sha256')
    for await(const chunk of createReadStream(path,{signal}))h.update(chunk)
    digest.update(JSON.stringify([label,stat.size,h.digest('hex')])+'\n')
    if(++count>20000)throw Error('Runtime code exceeds fingerprint limit')
  }
  async function walk(dir,label) {
    signal.throwIfAborted()
    for(const e of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name,'en'))) {
      if(e.name.startsWith('.')||e.name==='__pycache__'||e.name==='node_modules')continue
      const p=join(dir,e.name),l=label+'/'+e.name
      if(e.isSymbolicLink())throw Error('Nested runtime code link')
      if(e.isDirectory())await walk(p,l)
      else if(code.test(e.name))await file(p,l)
    }
  }
  for(const e of (await readdir(root,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name,'en'))) {
    if(!e.name.startsWith('.')&&!e.isDirectory()&&code.test(e.name))await file(join(root,e.name),e.name)
  }
  for(const dir of ['comfy','comfy_extras','comfy_api','comfy_execution','comfy_config','app','utils'])
    await walk(join(root,dir),dir)
  const custom=join(root,'custom_nodes')
  const expected=profile===H3_ORIGINAL_PROFILE?['AnyFlow2','ComfyUI-Spark-H3','NikoMotionContext']:['ComfyUI-Spark-H3','NikoMotionContext']
  const allowed=protectedAudio?[...expected,'PhoenixH3LockedDialogue']:expected
  const customNames=(await readdir(custom)).filter(n=>!n.startsWith('.')&&n!=='__pycache__').sort()
  if(JSON.stringify(customNames)!==JSON.stringify(allowed))throw Error('Unexpected external custom nodes')
  for(const name of expected)await walk(await realpath(join(custom,name)),'custom_nodes/'+name)
  const baseRuntimeSha=digest.copy().digest('hex')
  if(protectedAudio){
    const pack=join(custom,'PhoenixH3LockedDialogue'),st=await lstat(pack)
    const files=(await readdir(pack)).filter(n=>n!=='__pycache__').sort()
    if(!st.isDirectory()||st.isSymbolicLink()||JSON.stringify(files)!==JSON.stringify(['__init__.py']))
      throw Error('Unexpected protected audio custom nodes')
    await file(join(pack,'__init__.py'),'custom_nodes/PhoenixH3LockedDialogue/__init__.py')
  }
  return {baseRuntimeSha,runtimeSha:digest.digest('hex')}
}

/** Exact source bytes from the independently rendered locked-audio experiment.
 * The packaged node is never silently installed into the production runtime. */
export const NIKO_PROTECTED_NODE_SHA='eaa416d91d4d93b6759e763633b33e6cc78edb275d8f0dcb58f56a75735d3368'
export async function verifyNikoProtectedNodePack(comfyDir,signal){
  const fail=()=>{throw Error('Unqualified protected audio node package')}
  const source=fileURLToPath(new URL('./phoenix-cinema/ng-portable/protected-audio-node/__init__.py',import.meta.url))
  const directory=join(await realpath(comfyDir),'custom_nodes','PhoenixH3LockedDialogue')
  try{
    const stat=await lstat(directory)
    if(!stat.isDirectory()||stat.isSymbolicLink()||await realpath(directory)!==directory)fail()
    const packaged=await fileReceipt(dirname(source),basename(source),100,64*1024,signal)
    const installed=await fileReceipt(directory,'__init__.py',100,64*1024,signal)
    if(packaged.sha!==NIKO_PROTECTED_NODE_SHA||installed.sha!==packaged.sha)fail()
    return packaged.sha
  }catch(error){signal.throwIfAborted();fail(error)}
}
/** The newly spawned local worker must advertise its unique input/output pair. */
export function assertNikoOwnership(stats,output,input) {
  const args=stats?.system?.argv
  if(!Array.isArray(args)||args[args.indexOf('--output-directory')+1]!==output
    ||args[args.indexOf('--input-directory')+1]!==input
    ||!args.includes('--listen')||args[args.indexOf('--listen')+1]!=='127.0.0.1'
    ||!stats.devices?.some(d=>typeof d.name==='string'&&/RTX 3060/i.test(d.name)))throw Error('Niko worker ownership mismatch')
}

/** Require exactly the files produced by this isolated, one-shot attempt. */
export function parseNikoOutputs(job) {
  if(job?.status?.status_str!=='success' || job.status.completed!==true) throw Error('Niko prompt did not complete')
  const video=[...(job.outputs?.['15']?.images??[]),...(job.outputs?.['15']?.videos??[])]
  const latent=job.outputs?.['34']?.latents
  const exact=(list,pattern,kind)=>{
    if(!Array.isArray(list)||list.length!==1||list[0]?.type!=='output'||list[0]?.subfolder!==''
      ||typeof list[0]?.filename!=='string'||!pattern.test(list[0].filename)) throw Error('Unexpected '+kind+' receipt')
    return list[0].filename
  }
  return {video:exact(video,/^take_\d{5,}_\.mp4$/u,'video'),latent:exact(latent,/^clip_00001\.safetensors$/u,'latent')}
}

/** Check file layout before a sidecar can become an accepted predecessor. */
export function validateNikoLatentHeader(header, bytes, expectedPin,nativeSeconds=6) {
  const layout=nikoNativeAVLayout(nativeSeconds)
  if(nativeSeconds!==6&&expectedPin!==0)throw Error('Long native sidecar cannot be used as pinned continuation')
  if(![0,22].includes(expectedPin) || header?.__metadata__?.format!=='h3_motion_context_av_v1'
    ||header.__metadata__.pin_frames!==String(expectedPin)||header.__metadata__.geiru_drop!=='0') throw Error('Wrong AV format or pin')
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
  if(bytes!==layout.bytes||header.audio?.dtype!=='F32'||header.video?.dtype!=='F32'
    ||!same(header.audio.shape,[1,32,2,layout.audioSteps])||!same(header.video.shape,[1,24,layout.videoSteps,30,54])
    ||!same(header.audio.data_offsets,[0,layout.audioBytes])||!same(header.video.data_offsets,[layout.audioBytes,layout.bytes])
    ||Object.keys(header).some(k=>!['__metadata__','audio','video'].includes(k))) throw Error('Wrong native AV layout')
}
async function fileReceipt(root,name,min,max,signal) {
  const path=join(root,name)
  const stat=await lstat(path)
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<min||stat.size>max
    ||relative(await realpath(root),await realpath(path))!==name) throw Error('Unsafe or invalid artifact')
  const hash=createHash('sha256')
  for await(const chunk of createReadStream(path,{signal})) hash.update(chunk)
  return {path,sha:hash.digest('hex'),bytes:stat.size}
}
/** Read an isolated archived candidate against independent caller pins. A match
 * establishes artifact integrity, not ASR, visual, or production approval. */
export async function readNikoProtectedCandidateEvidence({attemptDir,runtime,recipe,pins,signal}){
  const fail=()=>{throw Error('Unqualified protected candidate evidence')}
  try{
    signal.throwIfAborted()
    if(!isAbsolute(attemptDir)||!pins||!recipe||![pins.candidateSha,pins.groupSha,pins.voiceGuideSha,pins.timelineSha,pins.preflightSha].every(validSha)
      ||(recipe.speakerRef?!validSha(pins.speakerSha):pins.speakerSha!==undefined)
      ||(recipe.openingGuide?!validSha(pins.openingGuideSha):pins.openingGuideSha!==undefined))fail()
    const root=await realpath(attemptDir)
    const rootStat=await lstat(attemptDir)
    if(!rootStat.isDirectory()||rootStat.isSymbolicLink())fail()
    const directory=async name=>{
      const path=join(root,name),st=await lstat(path)
      if(!st.isDirectory()||st.isSymbolicLink()||await realpath(path)!==path)fail()
      return path
    }
    const input=await directory('input'),output=await directory('output')
    const load=async(folder,name,min,max,expected)=>{
      const receipt=await fileReceipt(folder,name,min,max,signal)
      if(receipt.sha!==expected)fail()
      const bytes=await readFile(receipt.path,{signal})
      if(sha(bytes)!==receipt.sha)fail()
      return bytes
    }
    const candidate=JSON.parse((await load(root,'candidate.json',2,64*1024,pins.candidateSha)).toString('utf8'))
    const graph=verifyNikoProtectedGraphEvidence({recipe,runtime,candidate,voiceGuideSha:pins.voiceGuideSha})
    const image=async(name,expected,opening=false)=>{
      const bytes=await load(input,name,24,24*1024*1024,expected)
      if(!png(bytes)||(opening&&(bytes.readUInt32BE(16)!==864||bytes.readUInt32BE(20)!==480)))fail()
    }
    await image('cast-group.png',pins.groupSha)
    if(recipe.speakerRef)await image('speaker.png',pins.speakerSha)
    if(recipe.openingGuide)await image('opening-guide.png',pins.openingGuideSha,true)
    const voiceGuide=await load(input,'voice-guide.wav',44,640000,pins.voiceGuideSha)
    const mix=await load(input,'timeline.wav',44,2_000_000,pins.timelineSha)
    const timeline={wav:mix,sha:pins.timelineSha,voiceGuideSha:pins.voiceGuideSha,
      voiceStartFrame:recipe.voiceStartFrame,preflightSha:pins.preflightSha,ambience:pins.ambience,
      ambientSourceSha:pins.ambientSourceSha}
    const guide={wav:voiceGuide,sha:pins.voiceGuideSha}
    if(runtime.scope!==undefined||candidate.scope!==undefined){
      if(!['protected-audio-qualification-only','protected-native15-qualification-only'].includes(runtime.scope)||candidate.scope!==runtime.scope
        ||candidate.baseRuntimeSha!==runtime.baseRuntimeSha||candidate.timelineSha!==pins.timelineSha
        ||candidate.preflightSha!==pins.preflightSha)fail()
      const preflight=await load(input,'preflight.json',2,64*1024,pins.preflightSha)
      const ambientWav=pins.ambience==='verified-source'?await load(input,'ambient.wav',44,2_000_000,pins.ambientSourceSha):undefined
      validateNikoProtectedQualificationInput({runtime,voiceGuide:guide,protectedAudio:{...timeline,preflight,ambientWav},
        speakerRef:recipe.speakerRef,openingGuide:recipe.openingGuide})
    }else validateNikoProtectedTimeline(timeline,guide)
    const video=await fileReceipt(output,'take_00001_.mp4',100,25*1024*1024,signal)
    const nativeSeconds=runtime.scope==='protected-native15-qualification-only'?15:6
    const latent=await fileReceipt(output,'clip_00001.safetensors',100,nikoNativeAVLayout(nativeSeconds).bytes+65544,signal)
    if(video.sha!==candidate.video?.sha||video.bytes!==candidate.video.bytes||latent.sha!==candidate.latent?.sha
      ||latent.bytes!==candidate.latent.bytes||candidate.latent.format!=='niko-h3-av-safetensors')fail()
    await validateSidecar(latent.path,latent.bytes,0,nativeSeconds)
    return {...graph,candidateSha:pins.candidateSha,videoSha:video.sha,latentSha:latent.sha,timelineSha:pins.timelineSha,
      voiceGuideSha:pins.voiceGuideSha}
  }catch(error){signal.throwIfAborted();fail(error)}
}
/** Validate the independently measured decoded soundtrack, not a candidate's
 * asserted quality. All cue fields come from the exact pinned WAV and recipe. */
export function validateNikoProtectedDecodedEvidence(measured,expected){
  const fail=()=>{throw Error('Unqualified protected decoded audio evidence')}
  const long=expected?.nativeSeconds===15,frames=long?362:158,samples=Math.round(frames*32000/24)
  if(expected?.nativeSeconds!==undefined&&!long)fail()
  if(!measured||!expected||![expected.videoSha,expected.timelineSha,expected.voiceGuideSha].every(validSha)
    ||!Number.isInteger(expected.voiceStartFrame)||expected.voiceStartFrame<0||expected.voiceStartFrame>=(long?360:158)
    ||expected.cueStart!==Math.round(expected.voiceStartFrame*32000/24)||!Number.isInteger(expected.cueSamples)
    ||expected.cueSamples<=0||expected.cueStart+expected.cueSamples>(long?480000:samples)-2560
    ||measured.version!==1||measured.passed!==true||measured.audioSamples!==samples||measured.sampleRate!==32000
    ||!Number.isInteger(measured.lagSamples)||Math.abs(measured.lagSamples)>320
    ||!Number.isFinite(measured.peak)||measured.peak<0||measured.peak>=.999
    ||Object.entries(expected).some(([key,value])=>measured[key]!==value))fail()
  const acceptable=(m,threshold,gainMin=.4,gainMax=1.6)=>{
    if(!m||![m.correlation,m.gain,m.referenceRms,m.outputRms].every(Number.isFinite)
      ||Math.abs(m.correlation)>1.000001||m.referenceRms<0||m.outputRms<0)return false
    return m.referenceRms<.001?m.outputRms<=.003:m.correlation>=threshold&&m.gain>=gainMin&&m.gain<=gainMax
  }
  if(!acceptable(measured.full,.9,.5,1.5)||!acceptable(measured.speech,.9,.5,1.5)
    ||measured.speech.referenceRms<.001||!Array.isArray(measured.regions))fail()
  let index=0
  const end=expected.cueStart+expected.cueSamples
  for(const [region,start,stop] of [['lead',0,expected.cueStart],['voice',expected.cueStart,end],['tail',end,samples]]){
    for(let lo=start;lo<stop;lo+=16000){
      const hi=Math.min(lo+16000,stop)
      if(hi-lo<640)continue
      const m=measured.regions[index++]
      if(!m||m.region!==region||m.start!==lo||m.end!==hi||m.passed!==true
        ||!acceptable(m,region==='voice'?.8:.7))fail()
    }
  }
  if(index!==measured.regions.length)fail()
  return measured
}

/** Bind actual native AAC decoding to the independently pinned archived candidate.
 * No production admission, transcription, or lip-sync approval is implied. */
export async function probeNikoProtectedCandidateAudio({attemptDir,runtime,recipe,pins,mediaRoot,signal}){
  const fail=()=>{throw Error('Unqualified protected decoded audio evidence')}
  if(!validSha(pins?.probeSha))fail()
  const evidence=await readNikoProtectedCandidateEvidence({attemptDir,runtime,recipe,pins,signal})
  const long=runtime.scope==='protected-native15-qualification-only'
  const probe=fileURLToPath(new URL(long?'./phoenix-cinema/ng-portable/protected_audio_probe_native15.py'
    :'./phoenix-cinema/ng-portable/protected_audio_probe.py',import.meta.url))
  const script=await fileReceipt(dirname(probe),basename(probe),100,64*1024,signal)
  if(script.sha!==pins.probeSha)fail()
  const input=join(await realpath(attemptDir),'input'),output=join(await realpath(attemptDir),'output')
  const guide=await fileReceipt(input,'voice-guide.wav',44,640000,signal)
  const timeline=await fileReceipt(input,'timeline.wav',44,2_000_000,signal)
  const video=await fileReceipt(output,'take_00001_.mp4',100,25*1024*1024,signal)
  if(guide.sha!==evidence.voiceGuideSha||timeline.sha!==evidence.timelineSha||video.sha!==evidence.videoSha)fail()
  const guideBytes=await readFile(guide.path,{signal})
  if(sha(guideBytes)!==guide.sha)fail()
  const clock=protectedPcm16(guideBytes)
  const expected={...(long?{nativeSeconds:15}:{}),videoSha:video.sha,timelineSha:timeline.sha,voiceGuideSha:guide.sha,
    voiceStartFrame:recipe.voiceStartFrame,cueStart:Math.round(recipe.voiceStartFrame*32000/24),
    cueSamples:Math.round(clock.samples*32000/clock.rate)}
  const media=await verifyRef2va(mediaRoot,signal,{id:H3_ORIGINAL_PROFILE})
  const {stdout}=await exec(media.python,['-I','-B','-X','utf8',probe,video.path,timeline.path,guide.path,String(recipe.voiceStartFrame)],
    {windowsHide:true,timeout:30000,maxBuffer:128*1024,signal})
  const measured=validateNikoProtectedDecodedEvidence(JSON.parse(stdout),expected)
  if((await fileReceipt(dirname(probe),basename(probe),100,64*1024,signal)).sha!==script.sha)fail()
  return {...evidence,probeSha:script.sha,decodedEvidenceSha:sha(stdout),decodedAudio:measured}
}
async function validateSidecar(path,bytes,pin,nativeSeconds=6) {
  const f=await open(path,'r')
  try {
    const prefix=Buffer.alloc(8)
    if((await f.read(prefix,0,8,0)).bytesRead!==8) throw Error('Short safetensors header')
    const n=Number(prefix.readBigUInt64LE())
    if(!Number.isSafeInteger(n)||n<16||n>64*1024||n+8>=bytes) throw Error('Invalid safetensors header')
    const head=Buffer.alloc(n)
    if((await f.read(head,0,n,8)).bytesRead!==n) throw Error('Short safetensors header')
    validateNikoLatentHeader(JSON.parse(head.toString('utf8')),bytes-n-8,pin,nativeSeconds)
  } finally {await f.close()}
}
/** Independent Original native proof qualifies only a candidate clock, never delivery. */
export function nikoNativeOriginalGraphPolicySha(seconds){
  if(![12,15].includes(seconds))throw Error('Invalid native qualification duration')
  return sha(JSON.stringify(buildNikoPinned22Graph({
    prompt:'Qualification template',seed:42,continuation:false,speakerRef:true,profile:H3_ORIGINAL_PROFILE,nativeSeconds:seconds,
  })))
}
export async function readNikoNativeQualification(mediaRoot,seconds,runtime,signal){
  const fail=()=>{throw Error('Native Original qualification missing, changed, or not valid for this runtime')}
  if(![12,15].includes(seconds)||runtime?.profile!==H3_ORIGINAL_PROFILE
    ||runtime.modelSha!==ORIGINAL_MODEL_SHA||!validSha(runtime.runtimeSha))fail()
  signal.throwIfAborted()
  const root=await realpath(mediaRoot)
  const folder=join(root,'native-original-qualification-v1',String(seconds))
  for(const path of [join(root,'native-original-qualification-v1'),folder]){
    const stat=await lstat(path).catch(()=>undefined)
    if(!stat?.isDirectory()||stat.isSymbolicLink()||await realpath(path)!==path)fail()
  }
  const checked=async(name,min,max)=>fileReceipt(folder,name,min,max,signal).catch(error=>{signal.throwIfAborted();fail(error)})
  const load=async name=>{
    const r=await checked(name,2,64*1024),bytes=await readFile(r.path,{signal})
    if(sha(bytes)!==r.sha)fail()
    return { value:JSON.parse(bytes.toString('utf8')),sha:r.sha }
  }
  const {value:m,sha:proofSha}=await load('manifest.json')
  const graphPolicySha=nikoNativeOriginalGraphPolicySha(seconds)
  if(m.version!==1||m.approvedForCandidate!==true||m.scope!=='independent-opening-only'||m.seconds!==seconds
    ||m.profile!==runtime.profile||m.modelSha!==runtime.modelSha||m.runtimeSha!==runtime.runtimeSha||m.graphPolicySha!==graphPolicySha)fail()
  const {value:c,sha:candidateSha}=await load('candidate.json')
  const {value:q,sha:qaSha}=await load('qa.json')
  const layout=nikoNativeAVLayout(seconds)
  if(candidateSha!==m.candidateSha||qaSha!==m.qaSha||c.status!=='candidate'||c.modelSha!==runtime.modelSha
    ||c.runtimeSha!==runtime.runtimeSha||!validSha(c.graphSha)||c.fps!==24||c.rawFrames!==layout.frames
    ||c.deliveredFrames!==layout.frames||c.trimHeadFrames!==0||c.trimTailFrames!==0||c.audioSampleRate!==32000
    ||Math.abs(c.audioSamples-Math.round(layout.frames*32000/24))>1||!Number.isFinite(c.audioSamples)
    ||c.telemetryMisses!==0||!Number.isFinite(c.peakVRAM)||c.peakVRAM<=0||c.peakVRAM>12000
    ||q.profile!==runtime.profile||q.notProductionApproval!==true||q.rawFrames!==layout.frames||q.editorialFrames!==seconds*24
    ||q.fps!==24||q.retainedPcmByteIdentical!==true||q.asr?.textVerified!==true
    ||typeof q.asr.expected!=='string'||!q.asr.expected.trim()||q.asr.first!==q.asr.expected||q.asr.second!==q.asr.expected
    ||!Number.isFinite(q.asr.bounds?.start)||!Number.isFinite(q.asr.bounds?.end)
    ||q.asr.bounds.start<0||q.asr.bounds.end<=q.asr.bounds.start||q.asr.bounds.end>seconds-.08
    ||q.performance?.telemetryMisses!==0||q.performance.peakVRAMMiB!==c.peakVRAM)fail()
  const video=await checked('video.mp4',100,25*1024*1024),latent=await checked('av.safetensors',100,layout.bytes+65544)
  if(video.sha!==q.videoSha||video.sha!==c.video?.sha||video.bytes!==c.video.bytes||latent.sha!==c.latent?.sha
    ||latent.bytes!==c.latent.bytes||c.latent.format!=='niko-h3-av-safetensors')fail()
  await validateSidecar(latent.path,latent.bytes,0,seconds)
  return { seconds,rawFrames:layout.frames,proofSha,graphPolicySha }
}
async function getPort(){
  const s=createServer()
  return new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p))})})
}
const mediaProbe=String.raw`import av,json,sys
with av.open(sys.argv[1]) as c:
 v=c.streams.video[0];a=c.streams.audio[0]
 assert len(c.streams.video)==1 and len(c.streams.audio)==1
 frames=sum(1 for _ in c.decode(video=0))
 print(json.dumps(dict(codec=v.codec_context.name,width=v.codec_context.width,height=v.codec_context.height,fps=float(v.average_rate),frames=frames,audioCodec=a.codec_context.name,audioSampleRate=a.codec_context.sample_rate,audioSamples=round(float(a.duration*a.time_base)*a.codec_context.sample_rate))))
`

/** Classify active WDDM engines without trusting the executable basename alone. */
export function assessNikoDesktopGraphics(snapshot) {
  const kinds=new Set()
  const result=ok=>({ok,kinds:[...kinds].sort()})
  if(!snapshot||!Array.isArray(snapshot.engines)||!snapshot.roots)return result(false)
  const {windows,programFiles,programFilesX86}=snapshot.roots
  if(![windows,programFiles,programFilesX86].every(x=>typeof x==='string'&&/^[a-z]:\\/iu.test(x)))return result(false)
  const norm=x=>win32.normalize(x).toLowerCase()
  const expected=new Map([
    ['chrome.exe',[win32.join(programFiles,'Google','Chrome','Application','chrome.exe'),win32.join(programFilesX86,'Google','Chrome','Application','chrome.exe')]],
    ['msedge.exe',[win32.join(programFiles,'Microsoft','Edge','Application','msedge.exe'),win32.join(programFilesX86,'Microsoft','Edge','Application','msedge.exe')]],
    ['dwm.exe',[win32.join(windows,'System32','dwm.exe')]],
    ['explorer.exe',[win32.join(windows,'explorer.exe')]]
  ])
  let adapter
  for(const e of snapshot.engines){
    if(!e||!Number.isFinite(e.util)||e.util<0||e.util>100)return result(false)
    if(e.util===0)continue
    const m=typeof e.name==='string'&&e.name.match(/^pid_(\d+)_luid_(0x[0-9a-f]+_0x[0-9a-f]+)_phys_(\d+)_eng_(\d+)_engtype_([\w]+)$/iu)
    if(!m){kinds.add('unknown');return result(false)}
    const kind=m[5]
    kinds.add(/^(3D|Copy|VideoDecode|Compute(?:_\d+)?|VideoEncode|VideoProcessing)$/u.test(kind)?kind:'unknown')
    if(adapter!==undefined&&adapter!==m[2]+'_'+m[3])return result(false)
    adapter=m[2]+'_'+m[3]
    if(Number(m[1])!==e.pid||!['3D','Copy','VideoDecode'].includes(kind))return result(false)
    const name=typeof e.process==='string'?e.process.toLowerCase():''
    if(e.pid===4&&name==='system'&&kind==='Copy')continue
    if(typeof e.path!=='string')return result(false)
    // Desktop ChatGPT/Codex is an MSIX app, not chrome.exe. Admit only its
    // exact Store package path and a fresh valid package/executable signature.
    const packaged=name==='chatgpt.exe'&&e.desktopPackage?.family==='OpenAI.Codex_2p2nqsd0c76g0'
      &&e.desktopPackage.verified===true
      &&/^OpenAI\.Codex_\d+(?:\.\d+){3}_x64__2p2nqsd0c76g0\\app\\chatgpt\.exe$/iu
        .test(win32.relative(win32.join(programFiles,'WindowsApps'),e.path))
    if(!packaged&&!expected.get(name)?.some(p=>norm(e.path)===norm(p)))return result(false)
  }
  return result(kinds.size>0)
}

// Collect new engine data for each overloaded sample. No cached results, and no process paths in diagnostics.
// WDDM's 3D engine includes graphics shaders; this is not a claim that arbitrary browser shader work is distinguishable.
const wddmProbe=String.raw`
$ErrorActionPreference='Stop'
$started=[DateTime]::UtcNow
$rows=@(Get-CimInstance -ClassName Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine)
if($rows.Count -eq 0){throw 'No WDDM samples'}
$engines=@(foreach($row in $rows){
  if($null -eq $row.UtilizationPercentage){throw 'Missing WDDM utilization'}
  $util=[double]$row.UtilizationPercentage
  if($util -eq 0){continue}
  if($row.Name -notmatch '^pid_(\d+)_'){throw 'Invalid WDDM engine'}
  $procId=[int]$Matches[1]
  $p=Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$procId"
  if(!$p -or !$p.CreationDate -or $p.CreationDate.ToUniversalTime() -gt $started){throw 'Engine process identity unavailable'}
  $desktopPackage=$null
  if($p.Name -ieq 'ChatGPT.exe' -and $p.ExecutablePath){
    $pkg=Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction Stop
    if($pkg -and $pkg.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' -and
       $pkg.Publisher -eq 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B' -and
       [int]$pkg.SignatureKind -eq 3 -and [int]$pkg.Status -eq 0 -and
       $p.ExecutablePath -ieq (Join-Path $pkg.InstallLocation 'app\ChatGPT.exe')){
      $sig=Get-AuthenticodeSignature -LiteralPath $p.ExecutablePath -ErrorAction Stop
      $desktopPackage=@{family=$pkg.PackageFamilyName;verified=($sig.Status -eq 'Valid' -and $sig.SignerCertificate.Subject -match 'OpenAI OpCo, LLC')}
    }
  }
  @{name=$row.Name;util=$util;pid=$procId;process=$p.Name;path=$p.ExecutablePath;desktopPackage=$desktopPackage}
})
@{roots=@{windows=$env:SystemRoot;programFiles=$env:ProgramW6432;programFilesX86=[Environment]::GetEnvironmentVariable('ProgramFiles(x86)')};engines=$engines} | ConvertTo-Json -Depth 5 -Compress
`
async function collectNikoDesktopGraphics(signal,remainingMs){
  if(process.platform!=='win32'||remainingMs<500)return {ok:false,kinds:['unknown']}
  try {
    const {stdout}=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',wddmProbe],{
      windowsHide:true,timeout:Math.min(6000,remainingMs),signal,maxBuffer:256*1024})
    return assessNikoDesktopGraphics(JSON.parse(stdout))
  }catch{return {ok:false,kinds:['unknown']}}
}

/** Poll under the caller's exclusive media lease. High utilization with low VRAM is safe only with proven desktop-only graphics. */
export async function waitForNikoGpuIdle({gpu,desktopGraphics,signal,now=()=>performance.now(),pause=ms=>sleep(ms,undefined,{signal})}) {
  const end=now()+20000
  let consecutive=0,last='no sample'
  while(now()<end){
    signal.throwIfAborted()
    const row=await gpu()
    signal.throwIfAborted()
    if(!row||!Number.isFinite(row.used)||!Number.isFinite(row.util)||row.used<0||row.util<0||row.util>100)
      throw Error('Unqualified GPU')
    if(now()>=end)break
    let eligible=row.used<=1600&&row.util<=20
    let kinds=[]
    if(row.used<=1600&&row.util>20&&desktopGraphics){
      const evidence=await desktopGraphics(signal,Math.max(0,end-now()))
      signal.throwIfAborted()
      eligible=evidence?.ok===true&&Array.isArray(evidence.kinds)&&evidence.kinds.length>0&&evidence.kinds.every(k=>['3D','Copy','VideoDecode'].includes(k))
      kinds=Array.isArray(evidence?.kinds)?evidence.kinds.map(k=>/^(3D|Copy|VideoDecode|Compute(?:_\d+)?|VideoEncode|VideoProcessing)$/u.test(k)?k:'unknown'):[]
    }
    last=`VRAM ${row.used} MiB, utilization ${row.util}%, engines ${kinds.join(',')||'unverified'}`
    if(now()>=end)break
    consecutive=eligible?consecutive+1:0
    if(consecutive===2)return
    await pause(Math.min(1000,Math.max(0,end-now())))
  }
  throw Error('GPU is busy after waiting for quiescence ('+last+')')
}

/** Failure here proves no child was started and no POST could have happened. */
export async function prepareNikoWorkerStart({work,identity,signal,gpu,desktopGraphics,getPort,now,pause}) {
  try {
    await waitForNikoGpuIdle({gpu,desktopGraphics,signal,now,pause})
    signal.throwIfAborted()
    const port=await getPort()
    signal.throwIfAborted()
    return port
  } catch(error) {
    await writeFile(join(work,'prequeue-failure.json'),JSON.stringify({...identity,status:'prequeue-failed',
      workerClosed:true,postStarted:false}),{flag:'wx'})
    throw error
  }
}

/** Monitor an already queued, exclusively leased job. A missing utilization
 * sample is not a failed render: keep checking its exact prompt history.
 * Explicit hardware identity changes and cancellation remain fatal. */
export async function pollNikoQueuedJob({gpu,history,signal,pause=ms=>sleep(ms,undefined,{signal})}){
  let job,peakVRAM=0,telemetryMisses=0
  while(!job){
    signal.throwIfAborted()
    await pause(4000)
    signal.throwIfAborted()
    try{
      const row=await gpu()
      if(!row||!Number.isFinite(row.used)||row.used<0||!Number.isFinite(row.util)||row.util<0||row.util>100)
        throw Error('Unavailable GPU telemetry')
      peakVRAM=Math.max(peakVRAM,row.used)
    }catch(error){
      signal.throwIfAborted()
      if(error?.code==='NIKO_GPU_IDENTITY_CHANGED'||error?.code==='NIKO_QUALIFICATION_LIMIT')throw error
      telemetryMisses++
    }
    signal.throwIfAborted()
    job=await history()
  }
  return {job,peakVRAM,telemetryMisses}
}

/**
 * Run one candidate on a pinned external ComfyUI runtime; never claims editorial acceptance.
 * `runtime` and `predecessor` are Host-verified inputs, never tool arguments.
 * The caller is responsible for exclusive GPU lease and ledger acceptance/recovery.
 */
export async function renderNikoPinned22Candidate(input){
  if(input?.protectedAudio!==undefined||['protected-audio-qualification-only','protected-native15-qualification-only'].includes(input?.runtime?.scope)
    ||input?.runtime?.protectedNativeSeconds!==undefined||input?.runtime?.baseNativeProofSha!==undefined)
    throw Error('Protected audio has not qualified for production')
  return renderNikoCandidate(input,false)
}

/** Qualification only: the caller must hold the exclusive GPU lease, and the
 * archive cannot be written into the production attempt/acceptance ledger. */
export async function renderNikoProtectedQualificationCandidate(input){
  validateNikoProtectedQualificationInput({...input,speakerRef:!!input?.speaker,openingGuide:!!input?.openingGuide})
  const root=await realpath(input.mediaRoot)
  const expected=join(root,input.runtime.scope==='protected-native15-qualification-only'
    ?'protected-native15-qualification-v1':'protected-audio-qualification-v1')
  const folder=await lstat(input.attemptRoot)
  if(!folder.isDirectory()||folder.isSymbolicLink()||await realpath(input.attemptRoot)!==expected
    ||input.attemptRoot!==expected)throw Error('Unqualified protected audio qualification archive')
  return renderNikoCandidate(input,true)
}

async function renderNikoCandidate({mediaRoot,comfyDir,attemptRoot,attemptId,episodeId,shotId,planRevisionSha,
  prompt,seed,group,speaker,openingGuide,predecessor,runtime,signal,voiceGuide,protectedAudio},qualificationOnly) {
  const profile=runtime?.profile??H3_SINGULARITY_PROFILE
  if(![H3_SINGULARITY_PROFILE,H3_ORIGINAL_PROFILE].includes(profile))throw Error('Unknown Niko profile')
  const modelSha=profile===H3_ORIGINAL_PROFILE?ORIGINAL_MODEL_SHA:MODEL_SHA
  const longProtected=qualificationOnly&&runtime?.scope==='protected-native15-qualification-only'
  const nativeSeconds=longProtected?15:runtime?.nativeQualification?.seconds??6
  const layout=nikoNativeAVLayout(nativeSeconds)
  if(nativeSeconds!==6&&(profile!==H3_ORIGINAL_PROFILE||predecessor||openingGuide&&!longProtected))throw Error('Long native input must be independent')
  const policySha=longProtected?nikoProtectedLongGraphPolicySha(!!speaker,!!openingGuide):qualificationOnly?nikoProtectedGraphPolicySha(!!speaker,!!openingGuide):voiceGuide?nikoActorVoiceGraphPolicySha(!!predecessor,!!openingGuide):nativeSeconds!==6?nikoNativeOriginalGraphPolicySha(nativeSeconds):
    profile===H3_ORIGINAL_PROFILE?(openingGuide?NIKO_ORIGINAL_GUIDED_GRAPH_POLICY_SHA:NIKO_ORIGINAL_PINNED22_GRAPH_POLICY_SHA):(openingGuide?NIKO_GUIDED_GRAPH_POLICY_SHA:NIKO_PINNED22_GRAPH_POLICY_SHA)
  if(![mediaRoot,comfyDir,attemptRoot].every(isAbsolute)||![attemptId,episodeId,shotId].every(id)
    ||!validSha(planRevisionSha)||!png(group)||(speaker!==undefined&&!png(speaker))
    ||runtime?.approved!==(qualificationOnly?false:true)||runtime?.mode!=='pinned22'||runtime?.nikoCommit!==NIKO_COMMIT
    ||(openingGuide!==undefined&&(!png(openingGuide)||openingGuide.readUInt32BE(16)!==864||openingGuide.readUInt32BE(20)!==480||predecessor))
    ||runtime?.graphPolicySha!==policySha||runtime?.modelSha!==modelSha
    ||!validSha(runtime.runtimeSha)) throw Error('Unqualified Niko runtime or input')
  if(voiceGuide){
    if(runtime.actorVoiceTrial!==true||!Buffer.isBuffer(voiceGuide.wav)||voiceGuide.wav.length<44||voiceGuide.wav.length>640000||!validSha(voiceGuide.sha)||sha(voiceGuide.wav)!==voiceGuide.sha||voiceGuide.wav.toString('ascii',0,4)!=='RIFF'||voiceGuide.wav.toString('ascii',8,12)!=='WAVE')throw Error('Unqualified actor voice artifact')
  }
  signal.throwIfAborted()
  const probeSha=protectedAudioProbeSha(longProtected)
  if(qualificationOnly){
    const probe=fileURLToPath(new URL(longProtected?'./phoenix-cinema/ng-portable/protected_audio_probe_native15.py'
      :'./phoenix-cinema/ng-portable/protected_audio_probe.py',import.meta.url))
    if((await fileReceipt(dirname(probe),basename(probe),100,64*1024,signal)).sha!==probeSha)
      throw Error('Protected audio probe fingerprint changed before render')
    await verifyNikoProtectedNodePack(comfyDir,signal)
    const actual=await fingerprintNikoProtectedRuntime(comfyDir,signal)
    if(actual.runtimeSha!==runtime.runtimeSha||actual.baseRuntimeSha!==runtime.baseRuntimeSha)
      throw Error('Protected audio runtime fingerprint changed')
  }else{
    const actual=await fingerprintNikoRuntime(comfyDir,signal,profile)
    if(actual!==runtime.runtimeSha) throw Error('Niko runtime fingerprint changed')
  }
  const media=await verifyRef2va(mediaRoot,signal,{id:profile})
  if(nativeSeconds!==6){
    const proof=await readNikoNativeQualification(mediaRoot,nativeSeconds,longProtected?{...runtime,runtimeSha:runtime.baseRuntimeSha}:runtime,signal)
    if(longProtected?proof.proofSha!==runtime.baseNativeProofSha:proof.proofSha!==runtime.nativeQualification.proofSha||proof.graphPolicySha!==policySha)
      throw Error('Native candidate qualification changed')
    const memory=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      '$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory; [math]::Round(($m.CommitLimit-$m.CommittedBytes)/1GB,2)'],
    {windowsHide:true,timeout:10000})
    const free=Number(memory.stdout.trim().replace(',','.'))
    if(!Number.isFinite(free)||free<28)throw Error('Insufficient native Windows commit margin')
  }
  const graph=longProtected?buildNikoProtectedLongQualificationGraph({prompt,seed,speakerRef:!!speaker,openingGuide:!!openingGuide,voiceStartFrame:protectedAudio.voiceStartFrame}):buildNikoPinned22Graph({prompt,seed,continuation:!!predecessor,speakerRef:!!speaker,openingGuide:!!openingGuide,profile,nativeSeconds,voiceGuide:!!voiceGuide,...(qualificationOnly?{protectedAudio:{voiceStartFrame:protectedAudio.voiceStartFrame}}:{})})
  const trim=predecessor?22:0
  if(predecessor && (predecessor.accepted!==true||predecessor.tailSpeechFree!==true||predecessor.mode!=='pinned22'
    ||predecessor.episodeId!==episodeId||predecessor.planRevisionSha!==planRevisionSha||predecessor.runtimeSha!==runtime.runtimeSha
    ||predecessor.shotId===shotId||!validSha(predecessor.latent?.sha)||!validSha(predecessor.videoSha)
    ||![0,22].includes(predecessor.trimHeadFrames)||predecessor.rawFrames!==158
    ||!isAbsolute(predecessor.latent.path))) throw Error('Unqualified predecessor or speech at tail')
  const root=await realpath(attemptRoot)
  const work=join(root,attemptId)
  await mkdir(work)
  const input=join(work,'input'),output=join(work,'output')
  for(const folder of [input,output,join(work,'user'),join(work,'temp')])await mkdir(folder)
  await writeFile(join(input,'cast-group.png'),group,{flag:'wx',signal})
  if(speaker)await writeFile(join(input,'speaker.png'),speaker,{flag:'wx',signal})
  if(voiceGuide)await writeFile(join(input,'voice-guide.wav'),voiceGuide.wav,{flag:'wx',signal})
  if(qualificationOnly){
    await writeFile(join(input,'timeline.wav'),protectedAudio.wav,{flag:'wx',signal})
    await writeFile(join(input,'preflight.json'),protectedAudio.preflight,{flag:'wx',signal})
    if(protectedAudio.ambientWav)await writeFile(join(input,'ambient.wav'),protectedAudio.ambientWav,{flag:'wx',signal})
  }
  if(openingGuide)await writeFile(join(input,'opening-guide.png'),openingGuide,{flag:'wx',signal})
  if(predecessor){
    // Copy into the private worker input, then rehash before passing the exact file to Niko.
    await copyFile(predecessor.latent.path,join(input,'predecessor.safetensors'))
    const l=await fileReceipt(input,'predecessor.safetensors',100,9*1024*1024,signal)
    if(l.sha!==predecessor.latent.sha||l.bytes!==predecessor.latent.bytes)throw Error('Predecessor hash mismatch')
    await validateSidecar(l.path,l.bytes,predecessor.trimHeadFrames)
  }
  await writeFile(join(work,'models.yaml'),JSON.stringify({ref2va:{base_path:join(media.root,'models'),
    diffusion_models:'diffusion_models',text_encoders:'text_encoders',vae:'vae',loras:'loras'}}),{flag:'wx',signal})
  const graphSha=sha(JSON.stringify(graph))
  const identity={attemptId,episodeId,shotId,planRevisionSha,graphSha,modelSha,
    runtimeSha:runtime.runtimeSha,previousAcceptedLatentSha:predecessor?.latent.sha??null,...(voiceGuide?{actorVoiceGuideSha:voiceGuide.sha}:{}),
    ...(qualificationOnly?{scope:runtime.scope,baseRuntimeSha:runtime.baseRuntimeSha,timelineSha:protectedAudio.sha,preflightSha:protectedAudio.preflightSha,
      ...(longProtected?{baseNativeProofSha:runtime.baseNativeProofSha}:{})}:{})}
  await writeFile(join(work,'attempt.json'),JSON.stringify({...identity,status:'prepared'}),{flag:'wx',signal})
  // Refuse a competing GPU workload even if an upstream caller forgot to release the chat model.
  const gpu=async()=>{
    const query=nativeSeconds===6?'name,memory.used,utilization.gpu':'name,memory.used,utilization.gpu,temperature.gpu'
    const {stdout}=await exec('nvidia-smi',['--query-gpu='+query,'--format=csv,noheader,nounits'],{windowsHide:true,timeout:4000})
    const [name,used,util,temp]=stdout.trim().split(',').map(x=>x.trim())
    if(name&&used&&util&&!/RTX 3060/i.test(name))
      throw Object.assign(Error('Unqualified GPU identity'),{code:'NIKO_GPU_IDENTITY_CHANGED'})
    if(!name||!used||!util||!Number.isFinite(Number(used))||!Number.isFinite(Number(util)))
      throw Error('Unavailable GPU telemetry')
    if(nativeSeconds!==6){
      if(!temp||!Number.isFinite(Number(temp))||Number(temp)>=83)
        throw Object.assign(Error('Native-long thermal limit'),{code:'NIKO_QUALIFICATION_LIMIT'})
      const memory=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',
        '$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory; [math]::Round(($m.CommitLimit-$m.CommittedBytes)/1GB,2)'],
      {windowsHide:true,timeout:5000})
      const free=Number(memory.stdout.trim().replace(',','.'))
      if(!Number.isFinite(free)||free<4)throw Object.assign(Error('Native-long Windows commit below safe margin'),{code:'NIKO_QUALIFICATION_LIMIT'})
    }
    return {used:Number(used),util:Number(util)}
  }
  const port=await prepareNikoWorkerStart({work,identity,signal,gpu,desktopGraphics:collectNikoDesktopGraphics,getPort}),base='http://127.0.0.1:'+port
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(18*60*1000)])
  const child=spawn(media.python,['-s',join(comfyDir,'main.py'),'--base-directory',comfyDir,
    '--listen','127.0.0.1','--port',String(port),'--lowvram','--reserve-vram','1','--disable-auto-launch',
    '--disable-metadata','--preview-method','none','--input-directory',input,'--output-directory',output,
    '--user-directory',join(work,'user'),'--temp-directory',join(work,'temp'),
    '--extra-model-paths-config',join(work,'models.yaml')],{cwd:comfyDir,windowsHide:true,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},stdio:['ignore','pipe','pipe']})
  let failed,closed=false,log='',beforePostFailure=false,postStarted=false
  const done=new Promise(resolve=>child.once('close',()=>{closed=true;resolve()}))
  child.once('error',e=>{failed=e})
  for(const s of [child.stdout,child.stderr])s.on('data',b=>{log=(log+b.toString()).slice(-64000)})
  const call=async(path,opts={})=>{
    deadline.throwIfAborted()
    if(failed||closed)throw Error('Niko worker exited')
    const r=await fetch(base+path,{...opts,signal:AbortSignal.any([deadline,AbortSignal.timeout(8000)]),redirect:'error'})
    if(!r.ok)throw Error('Niko HTTP '+r.status)
    return r.json()
  }
  try {
    let info
    for(let i=0;i<60;i++){
      try{info=await call('/object_info');break}catch(e){if(failed||closed||deadline.aborted)throw e;await sleep(1500,undefined,{signal:deadline})}
    }
    if(!info)throw Error('Niko worker unavailable')
    assertNikoSockets(graph,info)
    const stats=await call('/system_stats')
    assertNikoOwnership(stats,output,input)
    // No automatic retry of this POST. A timeout may still have created a job.
    const started=Date.now()
    postStarted=true
    const {prompt_id:promptId}=await call('/prompt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt:graph,client_id:attemptId})})
    if(!/^[0-9a-f-]{36}$/iu.test(promptId??''))throw Error('Missing prompt id')
    await writeFile(join(work,'queued.json'),JSON.stringify({...identity,promptId,status:'queued'}),{flag:'wx',signal})
    const {job,peakVRAM,telemetryMisses}=await pollNikoQueuedJob({
      gpu,signal:deadline,history:async()=>(await call('/history/'+promptId))[promptId]
    })
    const names=parseNikoOutputs(job)
    if(longProtected&&names.video==='take_00001_.mp4'){
      await fileReceipt(output,names.video,100,25*1024*1024,signal)
      await restoreProtectedTimeline({python:media.python,work,voiceStartFrame:protectedAudio.voiceStartFrame,
        timelineSha:protectedAudio.sha,guideSha:voiceGuide.sha,signal})
    }
    const video=await fileReceipt(output,names.video,100,25*1024*1024,signal)
    const latent=await fileReceipt(output,names.latent,100,nativeSeconds===6?9*1024*1024:layout.bytes+65544,signal)
    await validateSidecar(latent.path,latent.bytes,trim,nativeSeconds)
    const {stdout}=await exec(media.python,['-I','-X','utf8','-c',mediaProbe,video.path],{windowsHide:true,timeout:30000,signal})
    const observed=JSON.parse(stdout)
    const deliveredFrames=layout.frames-trim
    if(observed.codec!=='h264'||observed.width!==864||observed.height!==480||observed.fps!==24
      ||observed.frames!==deliveredFrames||observed.audioCodec!=='aac'||observed.audioSampleRate!==32000
      ||Math.abs(observed.audioSamples-Math.round(deliveredFrames*32000/24))>1)throw Error('Incorrect candidate AV clocks')
    const receipt={...identity,promptId,status:'candidate',video,latent:{...latent,format:'niko-h3-av-safetensors'},
      fps:24,rawFrames:layout.frames,trimHeadFrames:trim,trimTailFrames:0,deliveredFrames,
      audioSampleRate:observed.audioSampleRate,audioSamples:observed.audioSamples,duration:deliveredFrames/24,
      wallSeconds:(Date.now()-started)/1000,peakVRAM,telemetryMisses}
    const receiptBytes=Buffer.from(JSON.stringify(receipt))
    await writeFile(join(work,'candidate.json'),receiptBytes,{flag:'wx',signal})
    if(qualificationOnly){
      const pins={candidateSha:sha(receiptBytes),groupSha:sha(group),voiceGuideSha:voiceGuide.sha,
        timelineSha:protectedAudio.sha,preflightSha:protectedAudio.preflightSha,
        ambience:protectedAudio.ambience,ambientSourceSha:protectedAudio.ambientSourceSha,
        ...(speaker?{speakerSha:sha(speaker)}:{}),...(openingGuide?{openingGuideSha:sha(openingGuide)}:{}),
        probeSha}
      const recipe={prompt,seed,speakerRef:!!speaker,openingGuide:!!openingGuide,voiceStartFrame:protectedAudio.voiceStartFrame}
      const audioProof=await probeNikoProtectedCandidateAudio({attemptDir:work,runtime,recipe,pins,mediaRoot,signal})
      await writeFile(join(work,'protected-audio-proof.json'),JSON.stringify({scope:'qualification-only',productionApproved:false,...audioProof}),{flag:'wx',signal})
    }
    return receipt
  } catch(error) {
    beforePostFailure=!postStarted
    throw error
  } finally {
    if(!closed&&child.pid) child.kill()
    await done
    await writeFile(join(work,'comfy.log'),log,{flag:'wx'}).catch(()=>{})
    if(beforePostFailure&&closed){
      await writeFile(join(work,'prequeue-failure.json'),JSON.stringify({...identity,status:'prequeue-failed',
        workerClosed:true,postStarted:false}),{flag:'wx'})
    }
  }
}

// Only an uncommitted native candidate may be repaired. Keep the original
// and require the same pinned comparator on the replacement before promotion.
export async function restoreProtectedTimeline({python,work,voiceStartFrame,timelineSha,guideSha,signal}){
  const probe=fileURLToPath(new URL('./phoenix-cinema/ng-portable/protected_audio_probe_native15.py',import.meta.url))
  const input=join(work,'input'),output=join(work,'output')
  const timeline=join(input,'timeline.wav'),guide=join(input,'voice-guide.wav')
  const original=join(output,'take_00001_.mp4'),replacement=join(work,'recovered.mp4')
  const requireUncommitted=async()=>{
    const entries=await readdir(work)
    if(entries.some(name=>['candidate.json','protected-audio-proof.json','accepted.json'].includes(name.toLowerCase())))
      throw Error('Cannot modify a committed candidate')
  }
  await requireUncommitted()
  const options={windowsHide:true,timeout:30000,maxBuffer:128*1024,signal}
  const check=async path=>{
    if(sha(await readFile(probe,{signal}))!==protectedAudioProbeSha(true))throw Error('Native comparator changed')
    const args=['-I','-B',probe,path,timeline,guide,String(voiceStartFrame)]
    const {stdout}=await exec(python,args,options).catch(error=>{
      if(error.code!==1||!error.stdout)throw error
      return error
    })
    const evidence=JSON.parse(stdout)
    if(evidence.timelineSha!==timelineSha||evidence.voiceGuideSha!==guideSha||
      evidence.videoSha!==sha(await readFile(path,{signal}))||evidence.voiceStartFrame!==voiceStartFrame)
      throw Error('Protected track identity changed')
    return evidence
  }
  const before=await check(original)
  if(before.passed===true)return
  if(before.passed!==false)throw Error('Missing native audio verdict')
  await writeFile(join(work,'original-audio-failure.json'),JSON.stringify(before),{flag:'wx',signal})
  await exec(python,['-I','-B','-c',restoreScript,original,timeline,replacement],options)
  if((await check(replacement)).passed!==true)throw Error('Restored audio failed independent comparison')
  await requireUncommitted()
  await copyFile(original,join(work,'original-before-repair.mp4'),1)
  await rename(replacement,original)
}
const restoreScript=String.raw`import av, sys, hashlib
from pathlib import Path

def video_packets(path):
    digest = hashlib.sha256()
    with av.open(str(path)) as source:
        for packet in source.demux(video=0):
            if packet.size:
                digest.update(str((packet.pts * packet.time_base, packet.dts * packet.time_base, packet.size)).encode())
                digest.update(bytes(packet))
    return digest.digest()

def restore(original, timeline, target):
    with target.open("xb") as file, av.open(str(original)) as source, av.open(str(timeline)) as track, av.open(file, "w", format="mp4") as out:
        video = out.add_stream_from_template(source.streams.video[0])
        audio = out.add_stream("aac", rate=32000)
        audio.layout = "stereo"
        audio.bit_rate = 320000
        for packet in source.demux(video=0):
            if packet.size:
                packet.stream = video
                out.mux(packet)
        for frame in track.decode(audio=0):
            out.mux(audio.encode(frame))
        out.mux(audio.encode(None))
    if video_packets(original) != video_packets(target):
        raise ValueError("Video packets or timestamps changed")

if __name__ == "__main__":
    restore(*map(Path, sys.argv[1:]))
`
