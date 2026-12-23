import { HarnessError } from '@phoenix-ai/dsh-llm'
import { recoverH3OpeningGuide, h3SubjectContextRect } from './local-h3-niko-anchors.js'
import { reframeH3ApprovedPortrait } from './local-h3-reframe.js'
import { nikoSpeechDeadline } from './local-h3-niko-timeline.js'
import type { DrawSceneInput } from './local-h3-niko-anchors.js'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Plan } from './local-h3-production.js'
import { produceNikoDirector, repairNikoLastIndependent, type NikoProductionDeps, type NikoGuideReview, type NikoPreviewSink } from './local-h3-niko-production.js'
import { verifyLocalH3Dialogue, type NativeH3SpeechBounds } from './local-h3-dialogue.js'
import { observeH3WorldSamples, createH3LocalVisionVerifier, findH3SpeakerCrop, verifyH3Anchor } from './local-h3-local-vision.js'
import { composeH3FaceContactSheet, extractH3VisualFrames, h3ConfirmedReviewMismatch } from './local-h3-visual-review.js'
import type { LocalModelRuntimeManager } from './local-model/manager.js'
import { PHOENIX_LOCAL_PROXY_BASE_URL } from './local-model/proxy.js'
import { resolvePhoenixHome } from './local-model/node-runtime.js'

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

/** Absent marker means legacy untouched; present invalid marker fails closed. */
export async function localNikoDirectorEnabled(): Promise<boolean> {
  const marker = join(resolvePhoenixHome(), 'video-niko-director-local.json')
  const file = await lstat(marker).catch((e: NodeJS.ErrnoException) => {if(e.code==='ENOENT') return undefined; throw e})
  if (!file) return false
  if (!file.isFile() || file.isSymbolicLink() || file.size > 4096) throw Error('Perfil local de dirección inválido.')
  const record = JSON.parse((await readFile(marker,'utf8')).replace(/^\uFEFF/u,'')) as {
    version?: number
    mode?: string
    runtimeSha?: string }
  if (record.version !== 1 || record.mode !== 'pinned22' || record.runtimeSha !== pin.workerSha)
    throw Error('Perfil local de dirección no validado.')
  return true
}

type Worker = { renderNikoPinned22Candidate(input: Parameters<NikoProductionDeps['render']>[0] & {
  mediaRoot: string
  comfyDir: string
  runtime: typeof runtime
  signal: AbortSignal
}): ReturnType<NikoProductionDeps['render']>
fingerprintNikoRuntime(path: string, signal: AbortSignal): Promise<string>
NIKO_GUIDED_GRAPH_POLICY_SHA:string }

const cropScript = `import sys
from PIL import Image
x,y,w,h=map(int,sys.argv[3:])
with Image.open(sys.argv[1]) as im:
 im.crop((x,y,x+w,y+h)).save(sys.argv[2],format='PNG')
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
  signal: AbortSignal, draw: () => Promise<Buffer>, preview?: NikoPreviewSink, drawScene?: (input: DrawSceneInput) => Promise<Buffer>) {
  const comfyDir = 'E:\\PHOENIX-VideoLab\\motion-context-comparison\\comfy'
  const url = new URL('../../../../scripts/phoenix-niko-av-worker.mjs', import.meta.url)
  const worker = await import(url.href) as Worker
  if (await worker.fingerprintNikoRuntime(comfyDir,signal) !== pin.workerSha) throw Error('Cambió el runtime aprobado de dirección.')
  const { standaloneRepair,...originalPlan }=plan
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
  const deps:NikoProductionDeps = {
    pin,drawGroup:draw,...(preview ? { preview } : {}),...(drawScene ? { drawScene }:{}),
    reframeScene: input=>reframeH3ApprovedPortrait(media.python,input.group,input.portrait,signal),
    verifyAnchor: input=>verifyH3Anchor(input,options,signal),
    lease:async<T>(fn:()=>Promise<T>)=>{
      if(!local.withImageGpuTurn)throw Error('No hay relevo seguro de GPU.')
      released=false
      try{return await local.withImageGpuTurn(fn,signal)}
      finally{released=true}
    },
    prepareOpeningGuide:async (input)=>{
      const samePlace=/\b(?:same|mismo|misma)\b/iu.test(input.prompt)
      const sameLocation=samePlace && !/\b(?:reverse|contraplano|opposite side|lado contrario)\b/iu.test(input.prompt)
      const priorFrame=(samePlace||input.editorialDirection)?(await extractH3VisualFrames(media.python,root,input.prior.path,
        input.prior.frames,[input.prior.lastKeptFrame],signal,true))[0]?.png:undefined
      let editFinding:{ png:Buffer;reason:string }|undefined
      const candidate=async(source:Buffer,stage:NikoGuideReview['stage'],scale=1,center?:{ x:number;y:number })=>{
        if(source.length<24||source.toString('hex',0,8)!=='89504e470d0a1a0a')return undefined
        const W=source.readUInt32BE(16),H=source.readUInt32BE(20)
        const units=Math.floor(Math.min(W/9,H/5)*scale)
        if(units<32)return undefined
        const w=9*units,h=5*units,left=Math.max(0,Math.min(W-w,Math.round((center?.x??W/2)-w/2))),
          top=Math.max(0,Math.min(H-h,Math.round((center?.y??H/2)-h/2)))
        const crop=await cropPng(source,{ left,top,width:w,height:h },signal)
        const png=await resizePng(crop,864,480,signal)
        const check=await verifyH3Anchor({ png,prompt:input.prompt,references:input.references,ordinal:input.ordinal,
          ...(priorFrame?{ priorFrame }:{}),
          ...(input.editorialDirection?{ editorialDirection:input.editorialDirection }:{}) },options,signal)
        if(stage==='reference-edit')editFinding=check.status==='mismatch'&&check.reason?{ png,reason:check.reason }:undefined
        await input.onCandidate?.({ png,stage,status:check.status,...(check.reason?{ reason:check.reason }:{}) })
        return check.status==='match'?png:undefined
      }
      let subjectContext:Buffer|undefined
      if(samePlace&&priorFrame&&input.cast.length===1&&input.references.length===1){
        const name=input.cast[0]
        if(name){
          const subject=await findH3SpeakerCrop({ png:priorFrame,sha:hash(priorFrame),speaker:name,traits:input.prompt.slice(0,500),
            ...(input.references[0]?{ canonical:input.references[0].png }:{}) },{ ...options,cropPng,resizePng,
            composeContactSheet:(panels,s)=>composeH3FaceContactSheet(media.python,panels,s) },signal)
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
    render:async input=>worker.renderNikoPinned22Candidate({ ...input,mediaRoot:media.root,comfyDir,
      runtime:input.openingGuide?{ ...runtime,graphPolicySha:worker.NIKO_GUIDED_GRAPH_POLICY_SHA }:runtime,signal }),
    resolveSpeaker:async(name,group,traits,canonical)=>{
      let diagnostic='No se obtuvo evidencia visual.'
      const crop=await findH3SpeakerCrop({ png:group,sha:hash(group),speaker:name,
        traits:(traits??plan.imagePrompt).slice(0,500),...(canonical?{ canonical }:{}) },{
        ...options,onDiagnostic:(reason)=>{diagnostic=reason},cropPng,resizePng,
        composeContactSheet:(panels,s)=>composeH3FaceContactSheet(media.python,panels,s),
      },signal)
      if(!crop) throw new HarnessError('No se pudo localizar el hablante en la referencia grupal. '+diagnostic,'PHOENIX_H3_REFERENCE_REVIEW')
      return crop.png
    },
    verify:async (input)=>{
      const c=input.candidate
      const tailEnd=nikoSpeechDeadline(c.deliveredFrames,input.trimTailFrames??0,input.followingContinuation)
      let bounds:NativeH3SpeechBounds|undefined,lateSpeech:NativeH3SpeechBounds|undefined
      const voice=await verifyLocalH3Dialogue(await readFile(c.video.path),input.line,input.language,signal,input.speaker,
        (b)=>{bounds=b},tailEnd,(b)=>{lateSpeech=b}).catch(() => { signal.throwIfAborted(); return 'review' as const })
      const refs=[{ label:'group',png:input.group,sha:hash(input.group) },
        ...(input.speakerPng&&input.speaker?[{ label:input.speaker,png:input.speakerPng,sha:hash(input.speakerPng) }]:[])]
      if(input.prior){
        const frames=input.prior.frames
        const priorFrame=(await extractH3VisualFrames(media.python,root,input.prior.path,frames,[input.prior.lastKeptFrame],signal))[0]
        if(!priorFrame) return { picture:false,voice:voice===true||!!lateSpeech,tailSpeechFree:false,reason:'Falta fotograma previo.' }
        refs.push({ label:'Final real de toma anterior aprobada',png:priorFrame.png,sha:hash(priorFrame.png) })
      }
      // Independent cuts use canonical returning identity AND actual preceding editorial state;
      // the preceding frame is evidence, not an animation input.
      for(const ref of input.identityRefs??[]){
        if(!refs.some(r=>r.sha===hash(ref.png)))refs.push({ label:'Identidad aprobada: '+ref.name,png:ref.png,sha:hash(ref.png) })
      }
      const check=createH3LocalVisionVerifier({ ...options,
        extract:(ordinals,s)=>extractH3VisualFrames(media.python,root,c.video.path,c.deliveredFrames,ordinals,s),
        extractDetail:(ordinals,s)=>extractH3VisualFrames(media.python,root,c.video.path,c.deliveredFrames,ordinals,s,true),
        cropPng,resizePng,
        composeContactSheet:(panels,s)=>composeH3FaceContactSheet(media.python,panels,s) })
      const spokenBounds=bounds??lateSpeech
      const lateTail=lateSpeech&&!input.followingContinuation&&lateSpeech.end<=c.deliveredFrames/24-.08?lateSpeech:undefined
      const visualTrim=lateTail?Math.max(0,c.deliveredFrames-Math.ceil((lateTail.end+.08)*24)):input.trimTailFrames??0
      const visual=await check({ candidateSha:c.video.sha,storyBoard:input.scene,timeline:input.timeline,
        references:refs,
        rawFrames:c.deliveredFrames,trimHead:0,trimTail:visualTrim,speechExpected:!!input.line.trim(),
        ...(spokenBounds&&input.speaker?{ speech:{ speaker:input.speaker,startFrame:Math.floor(spokenBounds.start*24),
          endFrame:Math.ceil(spokenBounds.end*24) } }:{}) },signal)
      const reason='findings' in visual
        ? visual.findings.filter(f=>f.decision!=='match').map(f=>f.check+': '+f.reason).join('; ').slice(0,360)
        : 'reason' in visual ? visual.reason : undefined
      const continuityFindings='findings' in visual?visual.findings.filter(f=>f.decision==='match')
        .map(f=>({ check:f.check,frames:f.frames,reason:f.reason })):[]
      // Observe only genuine decoded pixels of a candidate which already passed picture and voice review.
      // A failed observation is not a failed accepted take; the memory remains unverified.
      let worldObservation:Awaited<ReturnType<typeof observeH3WorldSamples>>|undefined
      if(visual.status==='consistent-samples'&&voice===true&&!lateSpeech){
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
      return { picture:visual.status==='consistent-samples',voice:voice===true||!!lateSpeech,continuityFindings,
        ...(worldObservation?{ worldObservation }:{}),
        tailSpeechFree:!input.line||!!bounds&&bounds.end<=tailEnd,
        ...(visual.status==='consistent-samples'&&lateSpeech&&input.followingContinuation?{ lateOverlap:{ start:lateSpeech.start,end:lateSpeech.end } }:{}),
        ...(visual.status==='consistent-samples'&&lateTail?{ lateTail:{ start:lateTail.start,end:lateTail.end } }:{}),
        confirmedMismatch:h3ConfirmedReviewMismatch(visual.status,voice,!!lateSpeech),
        reason:[lateSpeech?(input.followingContinuation?'Voz correcta, pero cruza el margen de continuidad: ':'Voz correcta, pero supera el recorte previsto: ')
          +lateSpeech.end.toFixed(2)+'s > '+tailEnd.toFixed(2)+'s.':'',reason,
        voice===false?'Diálogo incorrecto corroborado.':voice==='review'&&!lateSpeech?'Audio no concluyente.':''].filter(Boolean).join(' ').slice(0,500) }
    },
    assemble:async(paths,output,targetFrames,clocks)=>{
      const tmp=output+'.'+randomUUID()+'.mp4'
      try {await run(media.python,['-I','-c',assembleScript,tmp,String(targetFrames),JSON.stringify(clocks.map(c=>({ deliveredFrames:c.deliveredFrames,
        keepFrames:c.keepFrames,continuation:c.continuation }))),...paths],
      { signal,windowsHide:true,timeout:15*60_000 });await rename(tmp,output)}
      finally{await unlink(tmp).catch(()=>{})}
    },
  }
  return standaloneRepair
    ? await repairNikoLastIndependent(root,originalPlan,standaloneRepair,signal,deps)
    : await produceNikoDirector(root,originalPlan,signal,deps)
}
