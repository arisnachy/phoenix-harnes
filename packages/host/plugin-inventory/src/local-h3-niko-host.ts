import { openingGeometry,openingMismatch } from './local-h3-encoded-seams.js'
import { HarnessError } from '@phoenix-ai/dsh-llm'
import { ensureSeamTools,finishApprovedH3Original720p,planH3SeamFinish,type H3SeamFinishBoundary,type H3SeamMeasuredMetric } from './local-h3-finish-runtime.js'
import { recoverH3OpeningGuide, h3SubjectContextRect, nikoVisualIdentityReferences, buildH3PortraitEditPrompt } from './local-h3-niko-anchors.js'
import { reframeH3ApprovedPortrait } from './local-h3-reframe.js'
import { assessDiscardedNikoEnding } from './local-h3-niko-tail.js'
import { continuousNikoAmbientContract, reviewNikoRetainedAmbientSeam, canCorroborateEmptySpeechWindow, type NikoAmbientReview } from './local-h3-niko-ambient.ts'
import { fileURLToPath } from 'node:url'
import { nikoSpeechDeadline } from './local-h3-niko-timeline.js'
import type { DrawSceneInput, GeneratedPortraitInput, RepairSceneInput } from './local-h3-niko-anchors.js'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute,join } from 'node:path'
import { promisify } from 'node:util'
import type { Plan } from './local-h3-production.js'
import type { NativeOriginalQualification } from './local-h3-director.js'
import { produceNikoDirector, repairNikoShot, type NikoProductionDeps, type NikoGuideReview, type NikoPreviewSink } from './local-h3-niko-production.js'
import { hearH3Cast, verifyLocalH3Dialogue, verifyLocalH3VoiceGuide, h3PronunciationAgreement, type NativeH3SpeechBounds, type H3SpeechEvidence } from './local-h3-dialogue.js'
import { alignNgShotSpeech } from './local-h3-ng-speech.js'
import { buildNiko12AudioScope, assessNiko12MasterAudio, reviewNikoMasterShotAudio,
  buildNikoMasterSegmentScope, recheckH3MasterContext, assessNikoMasterSegments,
  reviewNikoMasterSegments, recoverNikoQuietSpeechBounds, type NikoMasterQuietTail } from './local-h3-niko-master-audio.js'
import { buildNikoBoundaryStoryboard, planNikoSeamReviews, assessNikoMasterVisualReview, planNikoSourceBoundary, combineNikoSourceBoundary, type NikoMasterVisualReview } from './local-h3-niko-master-visual.js'
import { assessNgBoundaryPlan } from './local-h3-ng-continuity.js'
import { reviewNikoPlanBatches } from './local-h3-niko-preflight.js'
import { observeH3WorldSamples, reviewH3ObservedActionBridge, createH3LocalVisionVerifier, findH3SpeakerCrop, verifyH3Anchor, verifyH3FocusedPortrait, describeH3PortraitSubject } from './local-h3-local-vision.js'
import { collectH3RetainedTail, composeH3TemporalContactSheet, composeH3FaceContactSheet, extractH3VisualFrames, h3ConfirmedReviewMismatch } from './local-h3-visual-review.js'
import type { LocalModelRuntimeManager } from './local-model/manager.js'
import { renderQwenVoiceArtifact } from './qwen-voice-artifact.js'
import { prepareNikoActorVoiceGuide, assessNikoGuidedVoiceAlignment, validGuidedShortCandidateAuthorization } from './local-h3-actor-voice-guide.js'
import { runNikoProtectedMaintenance, type ProtectedQualificationWorker } from './local-h3-niko-protected-maintenance.js'
import { PHOENIX_LOCAL_PROXY_BASE_URL } from './local-model/proxy.js'
import { resolvePhoenixHome } from './local-model/node-runtime.js'
import { configuredRef2vaProfile,configuredRef2vaRoot,originalH3Profile } from './local-h3-ref2va.js'

const pin = {
  gpu: 'RTX 3060 12GB', core: '0.47.0',
  checkpointSha: '2299f7312f8e639581881c02a4579d3a1270f1540dacb264a4a39dd2e33f7d0e',
  graphSha: 'e4083a5d70be89750f5be0e28b307b0a3a368be7c0c847dabc8b30b7184d4ee4',
  workerSha: 'dcccb85759039e42f0778846665740feb1dadf18a9f640e17b9481db146a991a',
}
const runtime = {
  approved: true, mode: 'pinned22', nikoCommit: 'a3dcceab0329ca7afcd6d2eb9ea3dcfeeeea3d76',
  modelSha: pin.checkpointSha, graphPolicySha: pin.graphSha, runtimeSha: pin.workerSha,
}
const hash = (v: Buffer) => createHash('sha256').update(v).digest('hex')
const run = promisify(execFile)

const originalCheckpointSha='9255f52b6677845ad238f20dfaafa94727053694127ab7f255c048f0f9365779'
const digest=/^[a-f0-9]{64}$/u
type LocalNikoSelection={ pin:typeof pin;runtime:typeof runtime & { profile?:string };comfyDir:string;original:boolean }

/** An explicit owner-local, graph-bound qualification is independent of the legacy pin. */
async function readLocalNikoSelection():Promise<LocalNikoSelection|undefined> {
  const marker=join(resolvePhoenixHome(),'video-niko-director-local.json')
  const file=await lstat(marker).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return undefined;throw e})
  if(!file)return undefined
  if(!file.isFile()||file.isSymbolicLink()||file.size>4096)throw Error('Perfil local de dirección inválido.')
  const record=JSON.parse((await readFile(marker,'utf8')).replace(/^\uFEFF/u,'')) as {
    version?:number
    mode?:string
    profile?:string
    runtimeSha?:string
    runtimeRoot?:string
    modelSha?:string
    graphSha?:string
  }
  if(record.version===1&&record.mode==='pinned22'&&record.runtimeSha===pin.workerSha){
    if(configuredRef2vaProfile().id===originalH3Profile)throw Error('El perfil original necesita su propia calificación.')
    return { pin,runtime,comfyDir:'E:\\PHOENIX-VideoLab\\motion-context-comparison\\comfy',original:false }
  }
  if(record.version!==2||record.mode!=='pinned22'||record.profile!==originalH3Profile||
    configuredRef2vaProfile().id!==originalH3Profile||record.modelSha!==originalCheckpointSha||
    typeof record.runtimeRoot!=='string'||!isAbsolute(record.runtimeRoot)||!/^[a-z]:[\\/]/iu.test(record.runtimeRoot)||
    typeof record.runtimeSha!=='string'||!digest.test(record.runtimeSha)||
    typeof record.graphSha!=='string'||!digest.test(record.graphSha))throw Error('Perfil local de dirección no validado.')
  const qualifiedPin={ ...pin,checkpointSha:originalCheckpointSha,workerSha:record.runtimeSha,graphSha:record.graphSha }
  return { pin:qualifiedPin,runtime:{ ...runtime,profile:originalH3Profile,modelSha:qualifiedPin.checkpointSha,
    runtimeSha:qualifiedPin.workerSha,graphPolicySha:qualifiedPin.graphSha },comfyDir:record.runtimeRoot,original:true }
}

/** Owner-authorized candidate scope, separate from qualification-only protected graphs.
 * No candidate is approved by this record; the ordinary pronunciation, correlation and visual gates still run. */
async function guidedShortVoiceCandidateAuthorized(selection:LocalNikoSelection):Promise<boolean> {
  if(!selection.original)return false
  const marker=join(resolvePhoenixHome(),'video-niko-actor-voice-guided-candidate-v1.json')
  const info=await lstat(marker).catch((e:unknown)=>{if(e instanceof Error&&'code' in e&&e.code==='ENOENT')return undefined;throw e})
  if(!info||!info.isFile()||info.isSymbolicLink()||info.size>4096||info.nlink!==1)return false
  const record:unknown=JSON.parse((await readFile(marker,'utf8')).replace(/^\uFEFF/u,''))
  return validGuidedShortCandidateAuthorization(record,{ profile:selection.runtime.profile,
    runtimeSha:selection.pin.workerSha,graphSha:selection.pin.graphSha })
}
export async function localNikoGuidedShortCandidateEnabled():Promise<boolean>{
  try{
    const selection=await readLocalNikoSelection()
    return !!selection&&await guidedShortVoiceCandidateAuthorized(selection)
  }catch{return false}
}

/** Owner-local maintenance only; no public RPC or model tool can dispatch it.
 * The existing Host manager holds the exclusive lease through worker close. */
export function startNikoProtectedQualificationMaintenance(local:()=>Promise<LocalModelRuntimeManager>,
  idle:()=>Promise<boolean>,report:(message:string)=>void):()=>Promise<void>{
  if(process.platform!=='win32')return async()=>{}
  const controller=new AbortController(),markerPath=join(resolvePhoenixHome(),'video-niko-protected-qualification-v1.json')
  let running:Promise<void>|undefined,lastErrorMarker:string|undefined
  const tick=async()=>{
    if(controller.signal.aborted)return
    const marker=await lstat(markerPath).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return undefined;throw e})
    if(!marker||!await idle())return
    const markerKey=String(marker.mtimeMs)+':'+String(marker.size)
    try{
      if(!marker.isFile()||marker.isSymbolicLink()||marker.size>4096)throw Error('Invalid qualification marker')
      const selection=await readLocalNikoSelection(),mediaRoot=configuredRef2vaRoot()
      if(!selection?.original||!mediaRoot)throw Error('Original H3 is not the selected qualified runtime')
      const url=new URL('../../../../scripts/phoenix-niko-av-worker.mjs',import.meta.url)
      const worker=await import(url.href) as ProtectedQualificationWorker & { NIKO_ORIGINAL_PINNED22_GRAPH_POLICY_SHA:string }
      if(selection.pin.graphSha!==worker.NIKO_ORIGINAL_PINNED22_GRAPH_POLICY_SHA)throw Error('Original H3 graph changed')
      await runNikoProtectedMaintenance({ mediaRoot,markerPath,selection:{ baseDir:selection.comfyDir,
        baseRuntimeSha:selection.pin.workerSha,modelSha:selection.pin.checkpointSha },
      worker,local:await local(),idle,signal:controller.signal })
      lastErrorMarker=undefined
    }catch{
      if(!controller.signal.aborted&&markerKey!==lastErrorMarker){
        lastErrorMarker=markerKey
        report('PHOENIX protected H3 qualification did not complete; the production ledger remains unchanged.')
      }
    }
  }
  const schedule=()=>{
    if(running||controller.signal.aborted)return
    running=tick().catch(()=>report('PHOENIX protected H3 maintenance could not inspect the owner marker.'))
      .finally(()=>{running=undefined})
  }
  const first=setTimeout(schedule,5000),interval=setInterval(schedule,15000)
  first.unref();interval.unref()
  return async()=>{controller.abort();clearTimeout(first);clearInterval(interval);await running}
}
/** Absent marker means legacy untouched; present invalid marker fails closed. */
export async function localNikoDirectorEnabled():Promise<boolean>{
  return Boolean(await readLocalNikoSelection())
}

type Worker = { renderNikoPinned22Candidate(input: Parameters<NikoProductionDeps['render']>[0] & {
  mediaRoot: string
  comfyDir: string
  runtime: typeof runtime & { profile?:string;nativeQualification?:NativeOriginalQualification;actorVoiceTrial?:true }
  signal: AbortSignal
}): ReturnType<NikoProductionDeps['render']>
readNikoNativeQualification(root:string,seconds:12|15,
  runtimeConfig:typeof runtime & { profile?:string },signal:AbortSignal):Promise<NativeOriginalQualification>
fingerprintNikoRuntime(path: string, signal: AbortSignal,profile?:string): Promise<string>
NIKO_GUIDED_GRAPH_POLICY_SHA:string
NIKO_ORIGINAL_PINNED22_GRAPH_POLICY_SHA:string
NIKO_ORIGINAL_GUIDED_GRAPH_POLICY_SHA:string
nikoActorVoiceGraphPolicySha(continuation:boolean,openingGuide:boolean):string }

const tailLevelsScript = `import av,sys,json,numpy as np
from fractions import Fraction
path,keep,raw=sys.argv[1:];keep=int(keep);raw=int(raw);sr=48000
with av.open(path) as src:
 r=av.AudioResampler(format='fltp',layout='stereo',rate=sr)
 pcm=np.concatenate([f.to_ndarray() for a in [*src.decode(audio=0),None] for f in r.resample(a)],axis=1)
end=raw*sr//24;cut=keep*sr//24
if pcm.shape[1]<end-2:raise RuntimeError('Source sound clock incomplete')
step=sr//8
def db(x):return float(max(-160,20*np.log10(max(1e-8,float(np.sqrt(np.mean(x*x)))))))
def bins(a,b):return [db(pcm[:,i:min(i+step,b)]) for i in range(a,b,step) if min(i+step,b)-i>=step//2]
print(json.dumps({'before':bins(max(0,cut-sr//2),cut),'tail':bins(cut,min(end,pcm.shape[1]))}))
`
const cropScript = `import sys
from PIL import Image
x,y,w,h=map(int,sys.argv[3:])
with Image.open(sys.argv[1]) as im:
 im.crop((x,y,x+w,y+h)).save(sys.argv[2],format='PNG')
`
// A lossless ALAC copy of the exact decoded master interval, not a replacement soundtrack.
const masterAudioSliceScript=`import av,sys,io,base64,numpy as np
from fractions import Fraction
path,start,end=sys.argv[1:];sr=48000
start=int(start)*sr//24;end=int(end)*sr//24
if start<0 or end<=start:raise RuntimeError('Master interval incomplete')
pos=0;chunks=[]
def retain(fr):
 global pos
 pcm=fr.to_ndarray();n=pcm.shape[1]
 lo=max(0,start-pos);hi=min(n,end-pos)
 if hi>lo:chunks.append(pcm[:,lo:hi].copy())
 pos+=n
with av.open(path) as c:
 r=av.AudioResampler(format='fltp',layout='stereo',rate=sr)
 for fr in c.decode(audio=0):
  for o in r.resample(fr):retain(o)
  if pos>=end:break
 if pos<end:
  for o in r.resample(None):retain(o)
if pos<end or not chunks:raise RuntimeError('Master interval incomplete')
pcm=np.concatenate(chunks,axis=1)
if pcm.shape[1]!=end-start:raise RuntimeError('Master interval incomplete')
source=(np.clip(pcm,-1,1)*2147483647).astype(np.int32)
output=io.BytesIO()
with av.open(output,'w',format='mp4') as o:
 s=o.add_stream('alac',rate=sr);s.layout='stereo'
 for n in range(0,source.shape[1],4096):
  f=av.AudioFrame.from_ndarray(source[:,n:n+4096],format='s32p',layout='stereo');f.sample_rate=sr;f.pts=n;f.time_base=Fraction(1,sr)
  for pkt in s.encode(f):o.mux(pkt)
 for pkt in s.encode(None):o.mux(pkt)
print(base64.b64encode(output.getvalue()).decode())
`
/** Measured acoustic handle from the exact decoded physical master, both stereo
 * channels and both frames. No sample is removed or rewritten. */
const masterQuietTailScript=`import av,sys,json,numpy as np
path,end=sys.argv[1:];end=int(end);sr=48000;step=sr//24
if end<2:raise RuntimeError('Master tail incomplete')
start=(end-2)*step;stop=end*step;pos=0;parts=[]
def retain(fr):
 global pos
 pcm=fr.to_ndarray();n=pcm.shape[1]
 lo=max(0,start-pos);hi=min(n,stop-pos)
 if hi>lo:parts.append(pcm[:,lo:hi].copy())
 pos+=n
with av.open(path) as c:
 r=av.AudioResampler(format='fltp',layout='stereo',rate=sr)
 for f in c.decode(audio=0):
  for o in r.resample(f):retain(o)
  if pos>=stop:break
 if pos<stop:
  for o in r.resample(None):retain(o)
if pos<stop or not parts:raise RuntimeError('Master tail incomplete')
tail=np.concatenate(parts,axis=1)
if tail.shape!=(2,2*step) or not np.all(np.isfinite(tail)):raise RuntimeError('Master tail incomplete')
tail=tail.reshape(2,2,step)
def db(x):return (20*np.log10(np.maximum(1e-8,x))).tolist()
print(json.dumps({'sampleRate':sr,'samples':2*step,'channels':2,'rmsDb':db(np.sqrt(np.mean(tail*tail,axis=2)).max(axis=1)),'peakDb':db(np.abs(tail).max(axis=(1,2)))}))
`
// Independent-cut boundaries and the final shot may be trimmed in the verified speech-free tail.
const assembleScript = `import av,sys,json
from fractions import Fraction
out,target,clocks,*files=sys.argv[1:]
target=int(target); clocks=json.loads(clocks); fps=24; sr=48000
if len(files)!=len(clocks):raise RuntimeError('Clock count mismatch')
pos=ap=0
with av.open(files[0]) as first,av.open(out,'w') as dst:
 ref=first.streams.video[0]
 v=dst.add_stream('libx264',rate=fps)
 v.width=ref.width;v.height=ref.height;v.pix_fmt='yuv420p';v.options={'crf':'12','preset':'veryfast','threads':'2'}
 a=dst.add_stream('aac',rate=sr);a.layout='stereo';a.bit_rate=192000
 for i,file in enumerate(files):
  n=clocks[i]['deliveredFrames'];keep=clocks[i]['keepFrames']
  independent=not clocks[i]['continuation'] and (i==len(clocks)-1 or not clocks[i+1]['continuation'])
  limit=62 if independent and keep>=96 else 18
  if not (1<=keep<=n and 0<=n-keep<=limit):raise RuntimeError('Unsafe retained clock')
  with av.open(file) as src:
   sv=src.streams.video[0]
   if sv.average_rate!=fps or (sv.width,sv.height)!=(ref.width,ref.height):raise RuntimeError('Video clocks differ')
   read=0
   for frame in src.decode(video=0):
    if read<keep:
     frame=frame.reformat(format='yuv420p');frame.pts=pos+read;frame.time_base=Fraction(1,fps)
     for p in v.encode(frame):dst.mux(p)
    read+=1
   if read!=n:raise RuntimeError('Unexpected source frame count')
  desired=keep*sr//fps;count=0
  r=av.AudioResampler(format='fltp',layout='stereo',rate=sr)
  with av.open(file) as src:
   for af in [*src.decode(audio=0),None]:
    for f0 in r.resample(af):
     data=f0.to_ndarray()[:,:max(0,desired-count)]
     if data.shape[1]:
      f=av.AudioFrame.from_ndarray(data,format='fltp',layout='stereo')
      f.sample_rate=sr;f.time_base=Fraction(1,sr);f.pts=ap+count
      for p in a.encode(f):dst.mux(p)
      count+=f.samples
   if count!=desired:raise RuntimeError('Unexpected source sample count')
  pos+=keep;ap+=count
 for p in v.encode(None):dst.mux(p)
 for p in a.encode(None):dst.mux(p)
with av.open(out) as q:
 audio=q.streams.audio[0]; video=q.streams.video[0]
 if audio.rate!=sr or abs(float(audio.duration*audio.time_base)-target/fps)>.025:raise RuntimeError('Master audio clock')
 if video.average_rate!=fps or sum(1 for _ in q.decode(video=0))!=target:raise RuntimeError('Master video clock')
`

/** Host-only experiment with the approved external runtime; no auto-install or cloud fallback. */
export async function generateLocalNiko(media: { root: string;python: string }, plan: Plan, local: LocalModelRuntimeManager,
  signal: AbortSignal, draw: () => Promise<Buffer>, preview?: NikoPreviewSink, drawScene?: (input: DrawSceneInput) => Promise<Buffer>,
  drawPortrait?: (input:GeneratedPortraitInput)=>Promise<Buffer>,drawReturnScene?: (input:DrawSceneInput)=>Promise<Buffer>,
  repairScene?: (input:RepairSceneInput)=>Promise<Buffer>) {
  const selection=await readLocalNikoSelection()
  if(!selection)throw Error('Director local no calificado.')
  const { comfyDir,pin,runtime,original }=selection
  const guidedShortShape=original&&!plan.series&&!plan.guideWav&&plan.scenes.length>0
    &&plan.durationSeconds>=4*plan.scenes.length&&plan.durationSeconds<=158/24*plan.scenes.length
    &&!!plan.dialogue?.some(line=>line.trim())&&!!plan.speakerVoices?.length
  const guidedShortAuthorized=guidedShortShape&&await guidedShortVoiceCandidateAuthorized(selection)
  if(plan.actorVoiceGuide&&!guidedShortAuthorized){
    const marker=join(resolvePhoenixHome(),'video-niko-actor-voice-trial.json')
    const info=await lstat(marker)
    if(!info.isFile()||info.isSymbolicLink()||info.size>4096)throw Error('Prueba de voz local no autorizada.')
    const approved=JSON.parse(await readFile(marker,'utf8')) as { mode?:string;runtimeSha?:string;profile?:string }
    if(!original||plan.durationSeconds!==30||plan.series||plan.guideWav||approved.mode!=='owner-authorized-candidate'||approved.runtimeSha!==pin.workerSha||approved.profile!==runtime.profile)throw Error('Prueba de voz local no autorizada para este plan.')
  }
  const url = new URL('../../../../scripts/phoenix-niko-av-worker.mjs', import.meta.url)
  const worker = await import(url.href) as Worker
  if(original&&pin.graphSha!==worker.NIKO_ORIGINAL_PINNED22_GRAPH_POLICY_SHA)throw Error('Cambió el grafo aprobado del perfil original.')
  if (await worker.fingerprintNikoRuntime(comfyDir,signal,runtime.profile) !== pin.workerSha) throw Error('Cambió el runtime aprobado de dirección.')
  const { standaloneRepair,...originalPlan }=plan
  const nativeSeconds=original&&plan.scenes.length>0&&plan.durationSeconds===15*plan.scenes.length
    ?15:original&&plan.scenes.length===1&&plan.durationSeconds===12?12:undefined
  if(nativeSeconds&&(plan.series||plan.guideWav||standaloneRepair))
    throw Error('Long native Original is only qualified for an independent shot.')
  const nativeQualification=nativeSeconds?await worker.readNikoNativeQualification(media.root,nativeSeconds,runtime,signal):undefined
  const root=join(media.root,'phoenix-niko-production-v1')
  await mkdir(root,{ recursive:true })
  let released=true
  const options = { baseURL:PHOENIX_LOCAL_PROXY_BASE_URL,manager:local,mediaLeaseReleased:()=>released }
  const cropPng=async(png:Buffer,rect:{ left:number;top:number;width:number;height:number },turn:AbortSignal)=>{
    const source=join(root,randomUUID()+'.png'),output=join(root,randomUUID()+'.png')
    try{
      await writeFile(source,png,{ flag:'wx',signal:turn })
      await run(media.python,['-I','-c',cropScript,source,output,
        ...[rect.left,rect.top,rect.width,rect.height].map(String)],{ signal:turn,windowsHide:true,timeout:20_000 })
      return await readFile(output)
    } finally {await unlink(source).catch(()=>{});await unlink(output).catch(()=>{})}
  }
  const resizePng=async(png:Buffer,width:number,height:number,turn:AbortSignal)=>{
    const source=join(root,randomUUID()+'.png'),output=join(root,randomUUID()+'.png')
    const code='import sys; from PIL import Image; Image.open(sys.argv[1]).resize(tuple(map(int,sys.argv[3:])),Image.Resampling.LANCZOS).save(sys.argv[2],format="PNG")'
    try{
      await writeFile(source,png,{ flag:'wx',signal:turn })
      await run(media.python,['-I','-c',code,source,output,String(width),String(height)],{ signal:turn,windowsHide:true,timeout:20_000 })
      return await readFile(output)
    }finally{await unlink(source).catch(()=>{});await unlink(output).catch(()=>{})}
  }
  const music:{
    audio?:{
      candidateSha:string
      frames:number
      speechReceiptSha:string
      shots:{
        speaker:string
        line:string
        firstFrame:number
        lastExclusive:number
        startFrame:number
        endFrame:number
        latestEndFrame:number
      }[]
    }
    visual?:{ candidateSha:string;visualReceiptSha:string }
  }={}
  function captureMusicAudio(candidateSha:string,scope:NonNullable<ReturnType<typeof buildNiko12AudioScope>>,
    decision:ReturnType<typeof assessNiko12MasterAudio>,receipt:Buffer){
    if(!originalPlan.series||scope.frames!==288||decision.status!=='dialogue-corroborated')return
    const shots=[]
    for(const [i,shot] of scope.shots.entries()){
      const bound=decision.bounds[i]
      if(!bound)return
      shots.push({ ...shot,...bound })
    }
    music.audio={ candidateSha,frames:scope.frames,speechReceiptSha:hash(receipt),shots }
  }
  let approvedSeamFinish:{ sha:string;plan:H3SeamFinishBoundary[] }|undefined
  const deps:NikoProductionDeps = {
    denseNarrativeRecovery:true,
    pin,...(original?{ plainDialogue:true }:{}),...(nativeQualification?{ nativeQualification }:{}),drawGroup:draw,
    propDesignContinuityV1:true as const,
    ...(preview ? { preview } : {}),...(drawScene ? { drawScene }:{}),
    ...(repairScene?{ repairScene,repairPromptV2:true as const }:{}),
    ...(drawPortrait?{ focusedIdentityReviewV2:true as const,resolveGeneratedPortrait:async(input:GeneratedPortraitInput)=>{
      const descriptionEvidence=await describeH3PortraitSubject(input,options,signal)
      if(!descriptionEvidence)return undefined
      const prompt=buildH3PortraitEditPrompt(input.subject,descriptionEvidence.description)
      const png=await deps.lease(()=>drawPortrait({ ...input,prompt }))
      const evidence=await verifyH3FocusedPortrait({ source:input.source,portrait:png,subject:input.subject,scene:input.scene },
        options,signal)
      if(evidence.status!=='match'||!('proof' in evidence)||!evidence.proof)return undefined
      return { png,model:'flux2-klein-4b-fp8' as const,
        prompt,seed:42 as const,descriptionEvidence,
        evidence:{ ...evidence,proof:evidence.proof } }
    } }:{}),
    reviewPlan:(candidate,turn)=>reviewNikoPlanBatches(candidate,(batch,start,batchSignal)=>
      assessNgBoundaryPlan(batch,{ ...options,recoverDerivedGraph:true,batchStartOrdinal:start },batchSignal),turn),
    reframeScene: input=>reframeH3ApprovedPortrait(media.python,input.group,input.portrait,signal),
    verifyAnchor: async (input)=>{
      const { artReferences,...base }=input
      const cast=await verifyH3Anchor({ ...base,anatomyRequired:true,canonicalProportionRequired:true },options,signal)
      if(cast.status!=='match')return cast
      // Generic cast judgement alone accepted exchanged references in real local trials.
      // The experimental generated portrait lane independently confirms each named actor.
      if(drawPortrait){
        for(const ref of base.references){
          const evidence=await verifyH3FocusedPortrait({ source:base.png,portrait:ref.png,subject:ref.name,
            scene:[plan.imagePrompt,base.prompt].join(' ').slice(0,5000) },options,signal)
          if(evidence.status!=='match')return { status:evidence.status,reason:'Identidad individual no confirmada: '+ref.name }
        }
      }
      if(!artReferences?.length)return cast
      for(let i=0;i<artReferences.length;i+=2){
        const art=await verifyH3Anchor({ ...base,references:artReferences.slice(i,i+2).map(r=>({
          name:r.name,png:r.png,role:r.kind,
        })) },options,signal)
        if(art.status!=='match')return art
      }
      return cast
    },
    lease:async<T>(fn:()=>Promise<T>)=>{
      if(!local.withImageGpuTurn)throw Error('No hay relevo seguro de GPU.')
      released=false
      try{return await local.withImageGpuTurn(fn,signal)}
      finally{released=true}
    },
    reviewActionBridge:async(input,turn)=>{
      // Include actual history as well as the 39-frame endpoint trajectory.
      const { prior }=input
      const earlier=[0,Math.floor(prior.lastKeptFrame/3),Math.floor(prior.lastKeptFrame*2/3)]
        .filter((frame,i,all)=>frame<prior.lastKeptFrame-38&&all.indexOf(frame)===i)
      const history=earlier.length?await extractH3VisualFrames(media.python,root,prior.path,prior.frames,earlier,turn):[]
      const tail=await collectH3RetainedTail(prior.frames,prior.lastKeptFrame,
        ordinals=>extractH3VisualFrames(media.python,root,prior.path,prior.frames,ordinals,turn),
        panels=>composeH3TemporalContactSheet(media.python,panels,turn))
      const end=(await extractH3VisualFrames(media.python,root,prior.path,prior.frames,[prior.lastKeptFrame],turn,true))[0]
      if(!end||history.length!==earlier.length)throw Error('No hay todo el estado observado anterior.')
      return reviewH3ObservedActionBridge({ scene:input.scene,line:input.line,memory:input.memory,ordinal:input.ordinal,
        ...(input.editorialCut?{ editorialCut:input.editorialCut }:{}),
        images:[...history.map(f=>({ label:'Fotograma historico real '+f.frame,png:f.png })),
          ...tail.map(b=>({ label:'Trayectoria real '+b.firstFrame+' a '+b.lastFrame,png:b.png })),
          { label:'Ultimo fotograma real '+end.frame,png:end.png }] },options,turn)
    },
    prepareOpeningGuide:async (input)=>{
      const samePlace=input.deferredOpening===true||/\b(?:same|mismo|misma)\b/iu.test(input.prompt)
      // Deliberate time ellipses are not adjacent physical instants. The wider
      // 39-frame narrative review still runs in every case.
      const explicitEllipsis=/\b(?:time skip|time jump|flashback|hours later|minutes later|days later|salto temporal|horas despues|minutos despues|dias despues)\b/iu.test(input.prompt.normalize('NFD').replace(/\p{M}/gu,''))
      const sameLocation=samePlace && !/\b(?:reverse|contraplano|opposite side|lado contrario)\b/iu.test(input.prompt)
      const priorFrame=(await extractH3VisualFrames(media.python,root,input.prior.path,
        input.prior.frames,[input.prior.lastKeptFrame],signal,true))[0]?.png
      // Preserve chronological evidence without sending a collage to the generator.
      if(!priorFrame)throw Error('Falta el ultimo fotograma retenido del plano anterior.')
      const priorTail=await collectH3RetainedTail(input.prior.frames,input.prior.lastKeptFrame,
        ordinals=>extractH3VisualFrames(media.python,root,input.prior.path,input.prior.frames,ordinals,signal),
        panels=>composeH3TemporalContactSheet(media.python,panels,signal))
      let historicalFrame:Buffer|undefined
      if(input.requireDistinctOpening&&input.historicalWide&&samePlace&&!explicitEllipsis){
        const wide=input.historicalWide
        if(hash(await readFile(wide.path))!==wide.sha)throw Error('Referencia historica alterada.')
        historicalFrame=(await extractH3VisualFrames(media.python,root,wide.path,wide.frames,[wide.lastKeptFrame],signal,true))[0]?.png
        if(!historicalFrame)throw Error('No se pudo recuperar el encuadre historico aprobado.')
      }
      let editFinding:{ png:Buffer;reason:string }|undefined
      const candidate=async(source:Buffer,stage:NikoGuideReview['stage'],scale=1,center?:{ x:number;y:number })=>{
        if(input.requireDistinctOpening&&stage==='prior-crop')return undefined
        if(source.length<24||source.toString('hex',0,8)!=='89504e470d0a1a0a')return undefined
        const W=source.readUInt32BE(16),H=source.readUInt32BE(20)
        const units=Math.floor(Math.min(W/9,H/5)*scale)
        if(units<32)return undefined
        const w=9*units,h=5*units,left=Math.max(0,Math.min(W-w,Math.round((center?.x??W/2)-w/2))),
          top=Math.max(0,Math.min(H-h,Math.round((center?.y??H/2)-h/2)))
        const crop=await cropPng(source,{ left,top,width:w,height:h },signal)
        const png=await resizePng(crop,864,480,signal)
        if(input.lockCamera&&stage!=='prior-crop'){
          await ensureSeamTools(media.python,signal)
          const a=join(root,randomUUID()+'.png'),b=join(root,randomUUID()+'.png')
          try{
            await writeFile(a,priorFrame,{ flag:'wx',signal })
            await writeFile(b,png,{ flag:'wx',signal })
            const result=await run(media.python,['-I','-c',openingGeometry,a,b],{ signal,windowsHide:true,timeout:20000 })
            const reason=openingMismatch(JSON.parse(result.stdout) as Parameters<typeof openingMismatch>[0])
            if(reason){
              if(stage==='reference-edit')editFinding={ png,reason }
              await input.onCandidate?.({ png,stage,status:'mismatch',reason })
              return undefined
            }
          }finally{await unlink(a).catch(()=>{});await unlink(b).catch(()=>{})}
        }
        const check=await verifyH3Anchor({ png,prompt:input.prompt,references:input.references,ordinal:input.ordinal,
          anatomyRequired:true,canonicalProportionRequired:true,
          ...(priorFrame?{ priorFrame }:{}),
          priorTail,
          ...(input.requireDistinctOpening?{ requireDistinctOpening:true as const }:{}),
          ...(historicalFrame?{ historicalFrame }:{}),
          ...(samePlace&&!explicitEllipsis?{ strictAdjacent:true as const }:{}),
          ...(input.editorialDirection?{ editorialDirection:input.editorialDirection }:{}) },{ ...options,cropPng,resizePng },signal)
        if(stage==='reference-edit')editFinding=check.status==='mismatch'&&check.reason?{ png,reason:check.reason }:undefined
        await input.onCandidate?.({ png,stage,status:check.status,...(check.reason?{ reason:check.reason }:{}) })
        return check.status==='match'?png:undefined
      }
      if(historicalFrame){
        const drawReturn=drawReturnScene??drawScene
        if(!drawReturn)return undefined
        return await recoverH3OpeningGuide({ group:historicalFrame,ordinal:input.ordinal,
          ...(drawReturnScene?{ currentPhysicalReference:priorFrame }:{}),
          prompt:'Use the supplied historical approved frame ONLY for the original spatial geometry and cast. Apply the latest observed physical state below; do not reuse an obsolete object state. '+input.prompt },
        drawReturn,deps.lease,edited=>candidate(edited,'reference-edit'),()=>editFinding)
      }
      // Test the full retained frame before any portrait crop changes lens or head size.
      if(input.lockCamera&&sameLocation&&!explicitEllipsis&&!input.requireDistinctOpening){
        const full=await candidate(priorFrame,'prior-crop')
        if(full||!drawScene)return full
        const framing='Start at exactly the supplied framing, subject size, horizon, exposure and white balance. '
          +'Keep the lens and screen coordinates fixed at frame zero. Begin any planned camera movement afterwards. '
        return await recoverH3OpeningGuide({ ...input,prompt:framing+input.prompt,previousFrame:priorFrame,previousFrameOnly:true },
          drawScene,deps.lease,edited=>candidate(edited,'reference-edit'),()=>editFinding)
      }
      let subjectContext:Buffer|undefined
      if(samePlace&&priorFrame&&input.cast.length===1&&input.references.length===1){
        const name=input.cast[0]
        if(name){
          const subject=await findH3SpeakerCrop({ png:priorFrame,sha:hash(priorFrame),speaker:name,traits:input.prompt.slice(0,500),
            ...(input.references[0]?{ canonical:input.references[0].png }:{}) },{ ...options,cropPng,resizePng,
            composeContactSheet:(panels,s,maxPanel)=>composeH3FaceContactSheet(media.python,panels,s,maxPanel) },signal)
          if(subject){
            const W=priorFrame.readUInt32BE(16),H=priorFrame.readUInt32BE(20),r=subject.rect
            const contextRect=h3SubjectContextRect(W,H,r)
            if(contextRect&&subject.visiblePeople>=2)subjectContext=await cropPng(priorFrame,contextRect,signal)
            if(sameLocation){
              const scale=Math.max(.55,Math.min(.82,r.width/W*1.16))
              const found=await candidate(priorFrame,'prior-crop',scale,{ x:r.left+r.width/2,y:r.top+Math.min(r.height*.37,H*scale/2) })
              if(found)return found
            }
          }
        }
      }
      // A deferred group is only a design reference, never an approved opening.
      // The exact accepted predecessor is the only image edit source.
      if(input.deferredOpening){
        if(explicitEllipsis||!drawScene)return undefined
        const retained=await candidate(priorFrame,'prior-crop')
        if(retained)return retained
        return await recoverH3OpeningGuide({ ...input,previousFrame:priorFrame,previousFrameOnly:true },
          drawScene,deps.lease,edited=>candidate(edited,'reference-edit'),()=>editFinding)
      }
      const sameCamera=/\b(?:same camera|same framing|same angle|misma camara|mismo encuadre|mismo angulo)\b/iu.test(input.prompt)
      if(sameLocation&&sameCamera&&!explicitEllipsis){
        const exact=await candidate(priorFrame,'prior-crop')
        if(exact)return exact
      }
      if(sameLocation&&priorFrame&&input.editorialDirection){
        const full=await candidate(priorFrame,'prior-crop')
        if(full)return full
      }
      // A preapproved composition may also yield an exact aspect crop. Never stretch pixels, add black bars or guess a face.
      const H=input.group.readUInt32BE(20),W=input.group.readUInt32BE(16)
      const cropped=await candidate(input.group,'scene-crop',1,{ x:W/2,y:H/2 })
        ?? (W/H<1.5?await candidate(input.group,'scene-crop',1,{ x:W/2,y:H*.36 }):undefined)
      if(cropped||!drawScene)return cropped
      return await recoverH3OpeningGuide({ ...input,...(samePlace&&priorFrame?{ previousFrame:priorFrame }:{}),
        ...(subjectContext?{ subjectContext }:{}),singleSubject:input.cast.length===1 },
      drawScene,deps.lease,edited=>candidate(edited,'reference-edit'),()=>editFinding)
    },
    ...(plan.actorVoiceGuide||guidedShortAuthorized?{ prepareActorVoice:(input,turn)=>
      prepareNikoActorVoiceGuide(input,turn,(request,voiceSignal)=>renderQwenVoiceArtifact(local,request,voiceSignal),
        async(guide,voiceSignal)=>verifyLocalH3VoiceGuide(guide.wav,input.line,input.language,voiceSignal,input.maxSeconds)
          .catch(()=>{voiceSignal.throwIfAborted();return 'review' as const})) }:{}),
    render:async input=>worker.renderNikoPinned22Candidate({ ...input,mediaRoot:media.root,comfyDir,
      runtime:input.voiceGuide?{ ...runtime,actorVoiceTrial:true,
        graphPolicySha:worker.nikoActorVoiceGraphPolicySha(!!input.predecessor,!!input.openingGuide) }
        :input.nativeQualification?{ ...runtime,nativeQualification:input.nativeQualification,
          graphPolicySha:input.nativeQualification.graphPolicySha }:input.openingGuide?{ ...runtime,graphPolicySha:original
          ?worker.NIKO_ORIGINAL_GUIDED_GRAPH_POLICY_SHA:worker.NIKO_GUIDED_GRAPH_POLICY_SHA }:runtime,signal }),
    verifyCanonicalPortrait: input=>verifyH3FocusedPortrait(input,options,signal),
    resolveSpeaker:async(name,group,traits,canonical)=>{
      let diagnostic='No se obtuvo evidencia visual.'
      const crop=await findH3SpeakerCrop({ png:group,sha:hash(group),speaker:name,
        traits:(traits??plan.imagePrompt).slice(0,500),completeHeadRequired:true,...(canonical?{ canonical }:{}) },{
        ...options,onDiagnostic:(reason)=>{diagnostic=reason},cropPng,resizePng,
        composeContactSheet:(panels,s,maxPanel)=>composeH3FaceContactSheet(media.python,panels,s,maxPanel),
      },signal)
      if(!crop) throw new HarnessError('No se pudo localizar el hablante en la referencia grupal. '+diagnostic,'PHOENIX_H3_REFERENCE_REVIEW')
      return crop.png
    },
    verify:async (input)=>{
      const c=input.candidate
      if(c.actorVoiceGuideSha){
        if(!input.actorGuide||input.actorGuide.sha!==c.actorVoiceGuideSha||
          hash(await readFile(input.actorGuide.path,{ signal }))!==c.actorVoiceGuideSha)
          throw Error('La guía de voz exacta no está disponible para verificar.')
        const scoreScript=`import av,sys,numpy as np,json

def read(path):
 with av.open(path) as src:
  r=av.AudioResampler(format='fltp',layout='mono',rate=24000)
  a=np.concatenate([f.to_ndarray().reshape(-1) for x in [*src.decode(audio=0),None] for f in r.resample(x)]).astype(np.float64)
 return a

a,b=read(sys.argv[1]),read(sys.argv[2]); m=max(len(a),len(b)); a=np.pad(a,(0,m-len(a))); b=np.pad(b,(0,m-len(b))); den=np.sqrt(np.sum(a*a)*np.sum(b*b))
if not den: raise RuntimeError('Silent waveform')
z=np.fft.irfft(np.fft.rfft(a,2*m)*np.conj(np.fft.rfft(b,2*m))); k=2880; candidates=np.r_[0:k+1,2*m-k:2*m]; i=int(candidates[np.argmax(z[candidates])]); lag=i if i<=m else i-2*m
print(json.dumps({'correlation':float(z[i]/den),'lagMs':lag/24}))`
        const measured=JSON.parse((await run(media.python,['-I','-c',scoreScript,input.actorGuide.path,c.video.path],{ signal,windowsHide:true,timeout:30000,maxBuffer:8192 })).stdout) as { correlation:number;lagMs:number }
        const alignment=assessNikoGuidedVoiceAlignment(measured)
        if(alignment!=='match')return { picture:false,voice:false,tailSpeechFree:false,
          confirmedMismatch:alignment==='mismatch',reason:alignment==='mismatch'
            ?'Desviación vocal medida frente a la guía exacta; reparar solo esta toma conservando voz, texto y referencias.'
            :'Alineación vocal no concluyente; se conserva el candidato sin certificar identidad vocal.' }
      }
      const tailEnd=nikoSpeechDeadline(c.deliveredFrames,input.trimTailFrames??0,input.followingContinuation)
      let bounds:NativeH3SpeechBounds|undefined,lateSpeech:NativeH3SpeechBounds|undefined
      const audioCandidate=await readFile(c.video.path,{ signal })
      const independent=await hearH3Cast(audioCandidate,input.line,input.language,signal)
        .catch(()=>{signal.throwIfAborted();return { verdict:'review' as const }})
      const measuredVoice=await verifyLocalH3Dialogue(audioCandidate,input.line,input.language,signal,input.speaker,
        (b)=>{bounds=b},tailEnd,(b)=>{lateSpeech=b}).catch(() => { signal.throwIfAborted(); return 'review' as const })
      const voice=measuredVoice!==false&&independent&&independent.verdict!==true?independent.verdict:measuredVoice
      if(independent&&independent.verdict!==true)lateSpeech=undefined
      let priorFrame:Buffer|undefined
      if(input.prior){
        const frames=input.prior.frames
        priorFrame=(await extractH3VisualFrames(media.python,root,input.prior.path,frames,[input.prior.lastKeptFrame],signal))[0]?.png
        if(!priorFrame) return { picture:false,voice:voice===true||!!lateSpeech,tailSpeechFree:false,reason:'Falta fotograma previo.' }
      }
      const refs=nikoVisualIdentityReferences({ group:input.group,speaker:input.speaker,speakerPng:input.speakerPng,
        priorFrame,identityRefs:input.identityRefs })
      const check=createH3LocalVisionVerifier({ ...options,
        extract:(ordinals,s)=>extractH3VisualFrames(media.python,root,c.video.path,c.deliveredFrames,ordinals,s),
        extractDetail:(ordinals,s)=>extractH3VisualFrames(media.python,root,c.video.path,c.deliveredFrames,ordinals,s,true),
        cropPng,resizePng,
        composeContactSheet:(panels,s,maxPanel)=>composeH3FaceContactSheet(media.python,panels,s,maxPanel) })
      let tailSoundComplete:boolean|undefined,measuredSoundLoss=false,tailReason=''
      const trim=input.trimTailFrames??0
      if(originalPlan.retainedEventContract&&!originalPlan.naturalEnding&&!input.followingContinuation
        &&input.timeline.ordinal===originalPlan.scenes.length&&trim>=3){
        try{
          if(hash(await readFile(c.video.path,{ signal }))!==c.video.sha)throw Error('Source sound changed')
          const levels=await run(media.python,['-I','-c',tailLevelsScript,c.video.path,String(c.deliveredFrames-trim),String(c.deliveredFrames)],
            { signal,windowsHide:true,timeout:15000,maxBuffer:32768 })
          const raw=JSON.parse(levels.stdout) as { before:number[];tail:number[] }
          const event=assessDiscardedNikoEnding(raw.before,raw.tail)
          tailSoundComplete=event.status==='clear'
          measuredSoundLoss=event.status==='lost-event'
          if(event.status==='lost-event')tailReason='Se midió un acontecimiento acústico fuera del reloj conservado: pico '+event.peak.toFixed(1)+' dBFS, ambiente previo '+event.baseline.toFixed(1)+' dBFS. Anticipa la acción y la caída natural del sonido.'
          if(event.status==='unclear')tailReason='Cierre acústico no concluyente; conserva la toma.'
        }catch{signal.throwIfAborted();tailSoundComplete=false;tailReason='No se pudo medir la cola acústica original.'}
      }
      const spokenBounds=bounds??lateSpeech
      const lateTail=lateSpeech&&!input.followingContinuation&&lateSpeech.end<=c.deliveredFrames/24-.08?lateSpeech:undefined
      const visualTrim=lateTail?Math.max(0,c.deliveredFrames-Math.ceil((lateTail.end+.08)*24)):input.trimTailFrames??0
      const visual=await check({ candidateSha:c.video.sha,storyBoard:input.scene,timeline:input.timeline,
        references:refs,
        rawFrames:c.deliveredFrames,trimHead:0,trimTail:visualTrim,speechExpected:!!input.line.trim(),
        recheckUnclearNarrative:true,
        ...(spokenBounds&&input.speaker?{ speech:{ speaker:input.speaker,startFrame:Math.floor(spokenBounds.start*24),
          endFrame:Math.ceil(spokenBounds.end*24) } }:{}) },signal)
      // Full-scene review cannot establish an exact cut. Compare the retained source pixels
      // BEFORE accepting an independent take, not hours later during assembly.
      let boundaryStatus:typeof visual.status|undefined,boundaryReason=''
      if(visual.status==='consistent-samples'&&input.prior&&input.timeline.openingAnchor){
        const prior=input.prior
        boundaryStatus='not-certified'
        try{
          if(hash(await readFile(prior.path,{ signal }))!==prior.sha||hash(await readFile(c.video.path,{ signal }))!==c.video.sha)
            throw Error('Boundary source changed')
          const scope=planNikoSourceBoundary(prior.lastKeptFrame,c.deliveredFrames-visualTrim)
          const extract=async(ordinals:readonly number[],turn:AbortSignal)=>{
            const mapped=scope.sources
            const a=await extractH3VisualFrames(media.python,root,prior.path,prior.frames,
              mapped.filter(f=>f.source==='prior').map(f=>f.frame),turn)
            const b=await extractH3VisualFrames(media.python,root,c.video.path,c.deliveredFrames,
              mapped.filter(f=>f.source==='candidate').map(f=>f.frame),turn)
            return ordinals.flatMap((frame)=>{
              const source=mapped[frame]
              const found=source&&(source.source==='prior'?a:b).find(f=>f.frame===source.frame)
              return found?[{ frame,png:found.png }]:[]
            })
          }
          const boundaryCheck=createH3LocalVisionVerifier({ ...options,extract,cropPng,resizePng,
            composeContactSheet:(panels,turn,maxPanel)=>composeH3FaceContactSheet(media.python,panels,turn,maxPanel) })
          const seam=await boundaryCheck({ candidateSha:hash(Buffer.from(prior.sha+c.video.sha)),
            storyBoard:buildNikoBoundaryStoryboard({ ordinal:input.timeline.ordinal-1,scene:input.timeline.previousScene??'',anchor:'' },
              { ordinal:input.timeline.ordinal,scene:input.scene,anchor:input.timeline.openingAnchor },2,'corte intencional previsto'),
            references:refs.slice(0,4),rawFrames:5,trimHead:0,trimTail:0,sampleOrdinals:scope.sampleOrdinals,
            boundaryFrame:scope.boundaryFrame,visualOnly:true,
            timeline:{ ...input.timeline,futureScenes:[],previousObservation:
              'Compare the real retained prior and current opening pixels, not the intended image. A change in prop topology, custody or physical action needs visible cause. Background extras may be outside the new camera framing, not duplicate or teleport.' } },signal)
          boundaryStatus=seam.status
          boundaryReason='Empalme previo: '+('findings' in seam?seam.findings.filter(f=>f.decision!=='match')
            .map(f=>f.check+': '+f.reason).join('; '):'reason' in seam?seam.reason:'sin evidencia')
        }catch{signal.throwIfAborted();boundaryReason='Empalme previo no concluyente.'}
      }
      const pictureGate=combineNikoSourceBoundary(visual.status,boundaryStatus)
      const reason='findings' in visual
        ? visual.findings.filter(f=>f.decision!=='match').map(f=>f.check+': '+f.reason).join('; ').slice(0,360)
        : 'reason' in visual ? visual.reason : undefined
      const continuityFindings='findings' in visual?visual.findings.filter(f=>f.decision==='match')
        .map(f=>({ check:f.check,frames:f.frames,reason:f.reason })):[]
      // Observe only genuine decoded pixels of a candidate which already passed picture and voice review.
      // A failed observation is not a failed accepted take; the memory remains unverified.
      let worldObservation:Awaited<ReturnType<typeof observeH3WorldSamples>>|undefined
      if(pictureGate.picture&&voice===true&&!lateSpeech){
        try{
          const end=c.deliveredFrames-visualTrim,ordinal=input.timeline.ordinal
          if(end>=3&&hash(await readFile(c.video.path,{ signal }))===c.video.sha){
            const frames=await extractH3VisualFrames(media.python,root,c.video.path,c.deliveredFrames,
              [0,Math.floor((end-1)/2),end-1],signal)
            worldObservation=await observeH3WorldSamples({ candidateSha:c.video.sha,ordinal,startFrame:0,endFrame:end,
              decodedFrames:c.deliveredFrames,frames,...(ordinal>1?{ allowIndependentObservation:true as const }:{}) },options,signal)
          }
        }catch{signal.throwIfAborted()}
      }
      let ambientSeam:NikoAmbientReview|undefined
      const prior=input.prior,ordinal=input.timeline.ordinal
      const audioPlan=originalPlan.nativeAudio
      const contract={ priorScene:input.timeline.previousScene??'',nextScene:input.scene,
        continuation:input.timeline.openingAnchor===undefined,
        priorAudio:audioPlan?.shotAudio?.[ordinal-2]??audioPlan,
        nextAudio:audioPlan?.shotAudio?.[ordinal-1]??audioPlan }
      if(prior&&ordinal>1&&c.shotId==='shot-'+ordinal&&pictureGate.picture&&voice===true&&!lateSpeech
        &&released&&continuousNikoAmbientContract(contract)){
        try{
          const strictSpeech=async(path:string,expectedSha:string,line:string,frames:number,edge:number,side:'head'|'tail')=>{
            const bytes=await readFile(path,{ signal })
            if(hash(bytes)!==expectedSha)throw Error('Ambient source changed')
            let timed:NativeH3SpeechBounds|undefined,evidence:H3SpeechEvidence|undefined
            const verified=await verifyLocalH3Dialogue(bytes,line,input.language,signal,undefined,
              (b)=>{timed=b},undefined,undefined,'strict-pronunciation',(e)=>{evidence=e})
            const result={ verified:verified===true,line,...(timed?{ bounds:timed }:{}) }
            if(!result.verified||!line.trim()||!timed||!evidence)return result
            const first=side==='head'?edge:edge-6,last=side==='head'?edge+6:edge
            if(timed.end<=first/24||timed.start>=last/24)return result
            // Enlarge the measured quarter second to eight frames, and do
            // not reinterpret a real voice merely because VAD was uncertain.
            const start=side==='head'?edge:edge-8,end=side==='head'?edge+8:edge
            const exact=(text:string|undefined)=>text!==undefined&&h3PronunciationAgreement(line,text,text,input.language)
            const thirdTokens=evidence.thirdTokenClock?.filter(token=>/[\p{L}\p{N}]/u.test(token.token))
            const thirdBounds=thirdTokens?.length?{ start:Math.min(...thirdTokens.map(token=>token.start)),
              end:Math.max(...thirdTokens.map(token=>token.end)) }:undefined
            const reads=[{ exact:exact(evidence.first?.text),...(evidence.first?.bounds?{ bounds:evidence.first.bounds }:{}) },
              { exact:exact(evidence.second?.text),...(evidence.second?.bounds?{ bounds:evidence.second.bounds }:{}) },
              { exact:exact(evidence.third??undefined),...(thirdBounds?{ bounds:thirdBounds }:{}) }]
            if(!canCorroborateEmptySpeechWindow(reads,start,end,frames))return result
            const slice=Buffer.from((await run(media.python,['-I','-c',masterAudioSliceScript,path,String(start),String(end)],
              { signal,windowsHide:true,timeout:30000,maxBuffer:2*1024*1024 })).stdout.trim(),'base64')
            let empty:H3SpeechEvidence|undefined
            const silent=await verifyLocalH3Dialogue(slice,'',input.language,signal,undefined,undefined,
              undefined,undefined,'strict-pronunciation',(e)=>{empty=e})
            const noWords=(text:string|undefined)=>text!==undefined&&!/[\p{L}\p{N}]/u.test(text)
            if(silent!==true||!noWords(empty?.first?.text)||!noWords(empty?.second?.text)
              ||hash(await readFile(path,{ signal }))!==expectedSha)return result
            return { ...result,emptyWindow:{ sourceSha:expectedSha,sliceSha:hash(slice),firstFrame:start,lastExclusive:end,
              twoIndependentEmpty:true as const,timedCorroboration:true as const } }
          }
          const previousSpeech=await strictSpeech(prior.path,prior.sha,originalPlan.dialogue?.[ordinal-2]??'',prior.frames,prior.lastKeptFrame+1,'tail')
          const nextSpeech=await strictSpeech(c.video.path,c.video.sha,input.line,c.deliveredFrames,0,'head')
          const portable=fileURLToPath(new URL('./phoenix-cinema/ng-portable/',url))
          const probe=`import sys,json
sys.path.insert(0,sys.argv[1])
from protected_ambient_seam import measure_native_retained_seam
a,b,ah,bh,n,m,end,start=sys.argv[2:]
print(json.dumps(measure_native_retained_seam(a,b,previous_sha=ah,following_sha=bh,previous_frames=int(n),following_frames=int(m),previous_end_frame=int(end),next_start_frame=int(start)),allow_nan=False))`
          ambientSeam=await reviewNikoRetainedAmbientSeam({ contract,prior,
            next:{ ...c.video,frames:c.deliveredFrames },speech:{ prior:previousSpeech,next:nextSpeech } },{
            measure:async scope=>JSON.parse((await run(media.python,['-I','-B','-c',probe,portable,
              scope.previous.path,scope.following.path,scope.previous.sha,scope.following.sha,
              String(scope.previous.frames),String(scope.following.frames),String(scope.previousEndFrame),String(scope.nextStartFrame)],
            { signal,windowsHide:true,timeout:30000,maxBuffer:8192 })).stdout) as unknown,
          })
        }catch{signal.throwIfAborted();ambientSeam={ status:'not-observed' }}
      }
      return { picture:pictureGate.picture,voice:voice===true||!!lateSpeech,continuityFindings,
        ...(ambientSeam?{ ambientSeam }:{}),
        ...(worldObservation?{ worldObservation }:{}),
        tailSpeechFree:!input.line||!!bounds&&bounds.end<=tailEnd,
        ...(pictureGate.picture&&lateSpeech&&input.followingContinuation?{ lateOverlap:{ start:lateSpeech.start,end:lateSpeech.end } }:{}),
        ...(pictureGate.picture&&lateTail?{ lateTail:{ start:lateTail.start,end:lateTail.end } }:{}),
        ...(tailSoundComplete===undefined?{}:{ tailSoundComplete }),...(measuredSoundLoss?{ measuredSoundLoss:true as const }:{}),
        confirmedMismatch:pictureGate.confirmedMismatch||h3ConfirmedReviewMismatch(visual.status,voice,!!lateSpeech)||measuredSoundLoss,
        reason:[lateSpeech?(input.followingContinuation?'Voz correcta, pero cruza el margen de continuidad: ':'Voz correcta, pero supera el recorte previsto: ')
          +lateSpeech.end.toFixed(2)+'s > '+tailEnd.toFixed(2)+'s.':'',boundaryReason,reason,tailReason,
        voice===false?'Diálogo incorrecto corroborado.':voice==='review'&&!lateSpeech?'Audio no concluyente.':''].filter(Boolean).join(' ').slice(0,500) }
    },
    reviewAssembledAudio:async(master,targetFrames,clocks)=>{
      // No new render, audio replacement or fade. The physical seam is
      // not the nominal six-second boundary when the second shot uses latent context.
      if(clocks.length<2)return undefined
      const scope=buildNiko12AudioScope(originalPlan.durationSeconds,targetFrames,clocks,
        originalPlan.dialogue,originalPlan.naturalEnding===true)
      const language=originalPlan.nativeAudio?.language
      const extractMasterSegment=async(firstFrame:number,lastExclusive:number):Promise<Buffer>=>{
        const result=await run(media.python,['-I','-c',masterAudioSliceScript,master,String(firstFrame),String(lastExclusive)],
          { signal,windowsHide:true,timeout:60_000,maxBuffer:16*1024*1024 })
        return Buffer.from(result.stdout.trim(),'base64')
      }
      const verifyMasterSegment=async(bytes:Buffer,
        shot:{ firstFrame:number;lastExclusive:number;line:string;speaker:string|null },locale:string)=>{
        let bounds:NativeH3SpeechBounds|undefined,evidence:H3SpeechEvidence|undefined
        const frames=shot.lastExclusive-shot.firstFrame
        const voice=await verifyLocalH3Dialogue(bytes,shot.line,locale,signal,shot.speaker??undefined,(b)=>{bounds=b},
          frames/24-.08,undefined,'strict-pronunciation',(e)=>{evidence=e})
        if(voice==='review'&&shot.line.trim()&&evidence){
          try{
            const result=await run(media.python,['-I','-c',masterQuietTailScript,master,String(shot.lastExclusive)],
              { signal,windowsHide:true,timeout:60_000,maxBuffer:32768 })
            const tail=JSON.parse(result.stdout) as NikoMasterQuietTail
            const corrected=recoverNikoQuietSpeechBounds(shot.line,frames,evidence,tail)
            if(corrected)return { voice:true as const,bounds:corrected,
              evidence:{ ...evidence,measuredQuietTail:tail,clockSource:'physical-quiet-tail' } }
          }catch{signal.throwIfAborted()}
        }
        return { voice,...(bounds?{ bounds }:{}),...(evidence?{ evidence }:{}) }
      }
      if(!scope){
        if(clocks.length<2)return undefined
        const pending={ status:'needs-review' as const,warning:'Área de mejora: revisión de voz final pendiente; se conserva el montaje y sus tomas aprobadas.' }
        const physical=buildNikoMasterSegmentScope(originalPlan.durationSeconds,targetFrames,clocks,
          originalPlan.dialogue,originalPlan.naturalEnding===true)
        if(!physical||!language||!released)return pending
        try{
          const candidateSha=hash(await readFile(master,{ signal }))
          const identity=hash(Buffer.from(JSON.stringify({ candidateSha,physical,language,policy:4 })))
          const path=master+'.audio-segments-v4-'+identity+'.json'
          const recheck=async(decision:ReturnType<typeof assessNikoMasterSegments>)=>{
            if(decision.status!=='needs-review'||physical.frames>1440)return decision
            const bytes=await readFile(master,{ signal })
            if(hash(bytes)!==candidateSha)return pending
            const checked=await recheckH3MasterContext(decision,bytes,signal)
            if(hash(await readFile(master,{ signal }))!==candidateSha)return pending
            if(checked!==decision){
              const body=JSON.stringify({ version:1,candidateSha,identity,decision:checked })
              const proof=master+'.context-'+hash(Buffer.from(body))+'.json'
              await writeFile(proof,body,{ flag:'wx',signal }).catch(async(error:NodeJS.ErrnoException)=>{
                if(error.code!=='EEXIST'||await readFile(proof,'utf8')!==body)throw error
              })
            }
            return checked
          }
          const cached=await lstat(path).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return undefined;throw e})
          if(cached){
            if(!cached.isFile()||cached.isSymbolicLink()||cached.size>4*1024*1024)return pending
            const saved=JSON.parse(await readFile(path,{ signal,encoding:'utf8' })) as {
              version:number
              candidateSha:string
              identity:string
              decision:ReturnType<typeof assessNikoMasterSegments>
            }
            if(saved.version!==4||saved.candidateSha!==candidateSha||saved.identity!==identity
              ||!Array.isArray(saved.decision?.segments))return pending
            return await recheck(assessNikoMasterSegments(physical,saved.decision.segments))
          }
          const decision=await reviewNikoMasterSegments(physical,{
            extract:extractMasterSegment,
            verify:(bytes,shot)=>verifyMasterSegment(bytes,shot,language),
          })
          if(hash(await readFile(master,{ signal }))!==candidateSha)return pending
          await writeFile(path,JSON.stringify({ version:4,candidateSha,identity,decision }),{ flag:'wx',signal })
          return await recheck(decision)
        }catch{signal.throwIfAborted();return pending}
      }
      const pending=assessNiko12MasterAudio(scope,'review',[])
      if(!language||!released)return pending
      try{
        const data=await readFile(master,{ signal }),candidateSha=hash(data)
        const identity=hash(Buffer.from(JSON.stringify({ candidateSha,scope,language,policy:5 })))
        const path=master+'.audio-review-v5-'+identity+'.json'
        const cached=await lstat(path).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return undefined;throw e})
        if(cached){
          if(!cached.isFile()||cached.isSymbolicLink()||cached.size>262144)return pending
          const bytes=await readFile(path,{ signal })
          const saved=JSON.parse(bytes.toString('utf8')) as {
            version:number
            candidateSha:string
            identity:string
            voice:boolean|'review'
            evidence?:H3SpeechEvidence
            decision:ReturnType<typeof assessNiko12MasterAudio>
            segmented?:Awaited<ReturnType<typeof reviewNikoMasterShotAudio>>
          }
          if(saved.version!==5||saved.candidateSha!==candidateSha||saved.identity!==identity
            ||saved.decision?.approved!==false||saved.decision?.ambient!=='not-observed')return pending
          const savedBounds=alignNgShotSpeech(scope.shots,saved.evidence?.first,saved.evidence?.second,language,
            saved.evidence?.third,16,saved.evidence?.thirdTokenClock)
          const decision=assessNiko12MasterAudio(scope,saved.segmented?.voice??saved.voice,saved.segmented?.bounds??savedBounds)
          captureMusicAudio(candidateSha,scope,decision,bytes)
          return decision
        }
        const speech:{ evidence?:H3SpeechEvidence }={}
        const expected=scope.shots.map(s=>s.line).join(' ')
        const voice=await verifyLocalH3Dialogue(data,expected,language,signal,undefined,undefined,scope.frames/24-.08,undefined,
          'strict-pronunciation',(e)=>{speech.evidence=e},16)
        const evidence=speech.evidence
        const bounds=alignNgShotSpeech(scope.shots,evidence?.first,evidence?.second,language,
          evidence?.third,16,evidence?.thirdTokenClock)
        const preliminary=assessNiko12MasterAudio(scope,voice,bounds)
        const segmented=preliminary.status==='needs-review'&&voice!==false?await reviewNikoMasterShotAudio(scope,voice,{
          extract:extractMasterSegment,
          verify:(bytes,shot)=>verifyMasterSegment(bytes,shot,language),
        }):undefined
        const decision=assessNiko12MasterAudio(scope,segmented?.voice??voice,segmented?.bounds??bounds)
        if(hash(await readFile(master,{ signal }))!==candidateSha)return pending
        const bytes=Buffer.from(JSON.stringify({ version:5,candidateSha,identity,voice,decision,evidence,segmented }))
        await writeFile(path,bytes,{ flag:'wx',signal })
        captureMusicAudio(candidateSha,scope,decision,bytes)
        return decision
      }catch{signal.throwIfAborted();return pending}
    },
    reviewAssembledVisual:async(master,targetFrames,clocks,references,contract)=>{
      let endFrame=0
      const shots=clocks.map((clock,i)=>{
        const startFrame=endFrame;endFrame+=clock.keepFrames
        return { ordinal:clock.ordinal,startFrame,endFrame,dialogue:!!originalPlan.dialogue?.[i]?.trim() }
      })
      const seams=shots.slice(0,-1).map(shot=>shot.endFrame)
      const unavailable:NikoMasterVisualReview={ status:'blocked',boundaries:seams,reason:'Empalme: evidencia visual final no concluyente; no se certifica.' }
      if(clocks.length<2||endFrame!==targetFrames||!references.length||!released)return unavailable
      try{
        const candidateSha=hash(await readFile(master,{ signal }))
        const url=new URL('../../../../scripts/phoenix-cinema/perception/host-adapter.mjs',import.meta.url)
        const adapter=await import(url.href) as {
          collectVisibleCuts:(input:unknown)=>Promise<{
            status:string
            candidateSha?:string
            windows:{ frame:number }[]
            unreviewedCandidateFrames?:number[]
            boundaryMetrics?:H3SeamMeasuredMetric[]
          }>
        }
        const measured=await adapter.collectVisibleCuts({ python:media.python,allowedRoot:root,candidatePath:master,signal,
          timeoutMs:120000,reviewBudget:2,manifest:{ candidateSha,totalFrames:targetFrames,fps:24,
            shots,expectedBoundaries:seams,existing:{},providers:{} } })
        const review=planNikoSeamReviews(targetFrames,seams,measured.windows)
        const check=createH3LocalVisionVerifier({ ...options,
          extract:(frames,s)=>extractH3VisualFrames(media.python,root,master,targetFrames,frames,s,false,true),
          extractDetail:(frames,s)=>extractH3VisualFrames(media.python,root,master,targetFrames,frames,s,true,true),
          cropPng,resizePng,corroborateSceneMismatch:true,sceneSchemaRecovery:true,
          composeContactSheet:(panels,s,maxPanel)=>composeH3FaceContactSheet(media.python,panels,s,maxPanel) })
        const results=[]
        for(const window of review.windows){
          signal.throwIfAborted()
          const sampleOrdinals=window.sampleOrdinals,head=sampleOrdinals[0],tail=sampleOrdinals.at(-1)
          const before=shots.findIndex(shot=>shot.startFrame<=window.boundaryFrame-1&&shot.endFrame>window.boundaryFrame-1)
          const after=shots.findIndex(shot=>shot.startFrame<=window.boundaryFrame&&shot.endFrame>window.boundaryFrame)
          const first=clocks[before],second=clocks[after]
          if(head===undefined||tail===undefined||!first||!second)return unavailable
          const kind=before!==after?(second.continuation?'continuidad directa':'corte intencional previsto'):'cambio visible medido'
          // Full actions are verified per shot; a boundary uses the authored opening and real adjacent frames.
          const storyBoard=buildNikoBoundaryStoryboard(first,second,window.boundaryFrame,kind)
          const boundaryContext='Empalme '+kind+' en fotograma '+window.boundaryFrame+'. Compara estado fisico real antes y despues: '
            +'posicion, trayectoria, fase de movimiento, manos, apoyo, objetos, mirada, vestuario, luz y continuidad narrativa. '
            +'Verifica interacciones obligatorias: contacto, agarre, liberacion y nuevo poseedor; no infieras que se completaron fuera del cuadro. '
            +'Un cambio de camara por si solo no cambia propiedad, ubicacion ni fase. Si falta accion causal, mismatch o unclear, nunca match.'
          const relevant=references.filter(ref=>[first.baseOrdinal,second.baseOrdinal,first.ordinal,second.ordinal]
            .some(n=>ref.label==='Referencia inicial toma '+n)).slice(0,4)
          const verdict=await check({ candidateSha,storyBoard,references:relevant.length?relevant:references.slice(0,2),
            rawFrames:targetFrames,trimHead:head,trimTail:targetFrames-tail-1,sampleOrdinals,
            boundaryFrame:window.boundaryFrame,visualOnly:true,
            timeline:{ ordinal:second.ordinal,previousScene:first.scene,previousObservation:boundaryContext,futureScenes:[],
              ...(before!==after&&second.anchor?{ openingAnchor:second.anchor }:{}),
              ...(originalPlan.visualStyle?{ visualStyle:originalPlan.visualStyle }:{}) } },signal)
          results.push({ window,verdict })
        }
        if(hash(await readFile(master,{ signal }))!==candidateSha)return unavailable
        const report={ version:3,candidateSha,approval:'not-issued',measured,results,remaining:review.remaining }
        const receipt=master+'.seam-review-v3-'+candidateSha+'.json'
        await writeFile(receipt,JSON.stringify(report),{ flag:'wx',signal }).catch((e)=>{if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e})
        const decision=assessNikoMasterVisualReview(report,review.windows)
        if(decision.status==='consistent-samples')approvedSeamFinish={ sha:candidateSha,plan:planH3SeamFinish(clocks,decision.boundaries,measured.status==='measured'&&measured.candidateSha===candidateSha?measured.boundaryMetrics:undefined,contract) }
        if(decision.status==='consistent-samples'&&originalPlan.series&&targetFrames===288){
          const persisted=await readFile(receipt,{ signal })
          if(hash(persisted)===hash(Buffer.from(JSON.stringify(report))))
            music.visual={ candidateSha,visualReceiptSha:hash(persisted) }
        }
        return decision
      }catch{signal.throwIfAborted();return unavailable}
    },
    assemble:async(paths,output,targetFrames,clocks)=>{
      const tmp=output+'.'+randomUUID()+'.mp4'
      try {await run(media.python,['-I','-c',assembleScript,tmp,String(targetFrames),JSON.stringify(clocks.map(c=>({ deliveredFrames:c.deliveredFrames,
        keepFrames:c.keepFrames,continuation:c.continuation }))),...paths],
      { signal,windowsHide:true,timeout:15*60_000 });await rename(tmp,output)}
      finally{await unlink(tmp).catch(()=>{})}
    },
  }
  const rendered=standaloneRepair
    ? await repairNikoShot(root,originalPlan,standaloneRepair,signal,deps)
    : await produceNikoDirector(root,originalPlan,signal,deps)
  const { audio:musicAudio,visual:musicVisual }=music
  if(!standaloneRepair&&rendered.master&&musicAudio&&musicVisual&&musicAudio.candidateSha===musicVisual.candidateSha
    &&hash(await readFile(rendered.master,{ signal }))===musicAudio.candidateSha){
    return { ...rendered,musicWitness:{ ...musicAudio,visualReceiptSha:musicVisual.visualReceiptSha,
      dialogueStatus:'corroborated' as const,visualStatus:'consistent-samples' as const } }
  }
  // Standalone Original H3: deliver the lab-qualified 720p color finish only
  // after the native master passes its required checks. The native master and
  // all repair evidence stay intact. Series music witnesses retain native hash.
  if(original&&rendered.master&&!originalPlan.series&&process.env.PHOENIX_H3_ORIGINAL_FINISH!=='native'){
    try{
      const plan=approvedSeamFinish?.sha===hash(await readFile(rendered.master,{ signal }))?approvedSeamFinish.plan:[]
      if(originalPlan.scenes.length>1&&!plan.length)
        throw new HarnessError('REVISAR: falta evidencia del acabado de empalmes. Se conservan los clips originales.','PHOENIX_H3_FINISH_REVIEW')
      const master=await finishApprovedH3Original720p(media.python,root,rendered.master,signal,plan)
      return { ...rendered,master,finishWarning:[rendered.finishWarning,'Exportacion HD 720p con acabado de color, 24fps y audio original intacto; no es generacion nativa 720p.'].filter(Boolean).join(' ') }
    }catch{
      signal.throwIfAborted()
      if(originalPlan.scenes.length>1)throw new HarnessError(
        'REVISAR: el acabado de empalmes no se pudo certificar. Se conserva el montaje nativo y los clips originales, sin entrega aprobada.',
        'PHOENIX_H3_FINISH_REVIEW',
      )
      return { ...rendered,finishWarning:[rendered.finishWarning,'El acabado HD 720p no pudo verificarse. Se conserva y entrega el master nativo.'].filter(Boolean).join(' ') }
    }
  }
  return rendered
}
