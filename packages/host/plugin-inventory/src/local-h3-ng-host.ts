import { assertLocalH3Split60VoiceContract,HarnessError } from '@phoenix-ai/dsh-llm'
import { createHash } from 'node:crypto'
import { spawn,execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { resolvePhoenixHome } from './local-model/node-runtime.js'
import type { LocalModelRuntimeManager } from './local-model/manager.js'
import type { Plan } from './local-h3-production.js'
import type { NikoPreviewSink } from './local-h3-niko-production.js'
import { assessLocalH3SpeechBudget } from './local-h3-director.js'
import { assertNikoPlanPreflight } from './local-h3-niko-preflight.js'
import { compileNikoTimeline } from './local-h3-niko-timeline.js'
import { type inspectH3SpeechEvidence, verifyLocalH3Dialogue } from './local-h3-dialogue.js'
import { alignNgShotSpeech, findNgVerifiedSeamGap } from './local-h3-ng-speech.js'
import { detectNgExtraSpeech, ngAmbientVoicePolicy, ngExtraSpeechNotice } from './local-h3-ng-unplanned-speech.js'
import { buildNgRetakeScenes, classifyNgVoiceReview, formatNgCandidateStatus, formatNgVisualFindingNotice } from './local-h3-ng-retake.js'
import { ngShotWindows, ngShotWindowSamples, reviewNgVisualMaster } from './local-h3-ng-visual-qa.js'
import { assessNgBoundaryPlan, formatNgCriticalReviewNotice, validateNgStateContract, canonicalizeNgAuthoredEndpoints, buildNgWorkerScenes, NgBoundaryPreflightIncomplete } from './local-h3-ng-continuity.js'
import { PHOENIX_LOCAL_PROXY_BASE_URL } from './local-model/proxy.js'

import { readQualifiedNgRuntime } from './local-h3-ng-runtime.js'
import { readNgStream16Maintenance,qualifyCachedNgStream16 } from './local-h3-ng-stream16.js'
import { readNgSplit4Maintenance,qualifySplitNgNative4 } from './local-h3-ng-split4-maintenance.js'
import { readNgSplit24,split24WorkerEnv,claimSplit24,verifySplit24Receipt } from './local-h3-ng-scale24.js'
import { readSingle15,single15Env,verifySingle15Receipt } from './local-h3-ng-single15.js'
import { readNgSplit60,split60WorkerEnv,claimSplit60,verifySplit60Receipt,readSplit60PreencoderResume } from './local-h3-ng-scale60.js'
import { assessNgBoundaryPlan60 } from './local-h3-ng-batched60.js'
import { readNgRetake4Maintenance,qualifyRetakeNgNative4,resolveNgSavedRetakeCandidate } from './local-h3-ng-retake4-maintenance.js'
import { ngPreviewJobId, readNgCandidatePreview } from './local-h3-ng-preview.js'
import { observeH3WorldSamples, type H3WorldAttemptDiagnostic } from './local-h3-local-vision.js'
import { extractH3VisualFrames } from './local-h3-visual-review.js'
import { saveH3WorldReceipt, type H3WorldReceipt } from './local-h3-world-state.js'

function requireDefined<T>(value:T|undefined|null):T {
  if(value===undefined||value===null)throw Error('Missing required H3 state.')
  return value
}

/** CPU-only six-cut inspection; same conservative mixture evidence, never edits media. */
const split24SeamInspection=`import sys,json,hashlib
import av,numpy as np
def digest(path):
 h=hashlib.sha256()
 with open(path,'rb') as f:
  for b in iter(lambda:f.read(1048576),b''):h.update(b)
 return h.hexdigest()
def load(path,seams):
 needed=set(i for s in seams for i in range(s-2,s+5))
 frames={}
 with av.open(str(path)) as c:
  for i,f in enumerate(c.decode(c.streams.video[0])):
   if i in needed:frames[i]=f.to_ndarray(format='rgb24')
 return frames
def measure(frames,s):
 lo=frames[s-1][::4,::4].astype(np.float32)/255.;hi=frames[s+3][::4,::4].astype(np.float32)/255.;d=hi-lo
 rms=lambda v:float(np.sqrt(np.mean(v*v)))
 endpoint=rms(d);den=float(np.mean(d*d));rows=[]
 for i in range(s,s+4):
  x=frames[i][::4,::4].astype(np.float32)/255.;w=float(np.mean((x-lo)*d)/den) if den else 0.;best=min(rms(x-lo),rms(x-hi));res=rms(x-(lo+min(1,max(0,w))*d));ratio=res/max(best,1e-8)
  rows.append(dict(frame=i,weight=round(w,5),ratio=round(ratio,5),best=round(best,5),mixed=endpoint>=.12 and .20<=w<=.82 and ratio<=.84 and best>=.035))
 n=0
 for r in rows:
  if r['mixed']:n+=1
  else:break
 accepted=n in (1,2) and rows[n]['weight']>=.82 and rows[n]['ratio']>=.90 and all(rows[i]['weight']<rows[i+1]['weight'] for i in range(n))
 return dict(seam=s,endpointRms=endpoint,frames=rows,mixedFrames=list(range(s,s+n)) if accepted else [])

path=sys.argv[1];seams=json.loads(sys.argv[2])
if not isinstance(seams,list) or len(seams)!=5 or any(type(s)!=int or s<2 or s+4>=576 for s in seams) or sorted(set(seams))!=seams or any(b-a<8 for a,b in zip(seams,seams[1:])):raise ValueError('invalid six-cut boundaries')
with av.open(path) as c:
 if len(c.streams.video)!=1 or len(c.streams.audio)!=1:raise ValueError('invalid media streams')
 v=c.streams.video[0]
 if float(v.average_rate or 0)!=24 or v.width>1920 or v.height>1080:raise ValueError('invalid media shape')
 count=sum(1 for _ in c.decode(v))
if count!=576:raise ValueError('invalid six-cut delivered clock')
frames=load(path,seams)
print(json.dumps({'sourceSha256':digest(path),'videoFrames':count,'seams':[measure(frames,s) for s in seams]}))
`
const readRuntime=()=>readQualifiedNgRuntime(join(resolvePhoenixHome(), 'video-ng-director-local.json'))
const sha = (v: Buffer|string) => createHash('sha256').update(v).digest('hex')
const pinnedModel = '2299f7312f8e639581881c02a4579d3a1270f1540dacb264a4a39dd2e33f7d0e'
/** Use only an explicit, unique named speaker; never infer an unrelated face. */
export function ngReferenceName(plan:Plan,cast:readonly string[]):string {
  if(cast.length===1)return requireDefined(cast[0])
  const markers=[...new Set(plan.scenes.flatMap(scene=>[...scene.matchAll(/\[speaker:\s*([^\]\r\n]+)\]/giu)]
    .map(m=>requireDefined(m[1]).trim())))]
  if(markers.length===1 && (plan.speakerVoices?.length??0)<=1 && (!plan.speakerVoices?.length
    ||plan.speakerVoices[0]?.speaker.toLowerCase()===requireDefined(markers[0]).toLowerCase()))return requireDefined(markers[0])
  if(plan.speakerVoices?.length===1)return requireDefined(plan.speakerVoices[0]).speaker
  return 'Protagonista'
}
export function ngQualificationEligible(plan: Plan): boolean {
  return (plan.durationSeconds === 8 || plan.durationSeconds === 12 || plan.durationSeconds === 16 || plan.durationSeconds === 24
    || plan.durationSeconds === 60)
    && plan.scenes.length === plan.durationSeconds / 4 && !plan.series
    && !plan.standaloneRepair && !plan.guideWav && !!plan.nativeAudio
}
function ngRequestIdentity(plan:Plan){
  const { standaloneRepair:_repair,characterReferences,...clean }=plan
  return sha(JSON.stringify({ ...clean,refs:characterReferences?.map(r=>({ name:r.name,sha:sha(r.png) })) }))
}
export async function ngSavedRetakeEligible(plan:Plan):Promise<boolean>{
  const { standaloneRepair,...original }=plan
  if(!standaloneRepair||!ngQualificationEligible(original))return false
  const runtime=await readRuntime()
  if(!runtime)return false
  const requestId=ngRequestIdentity(original)
  const folder=join(runtime.root,'host-requests',requestId)
  if(original.durationSeconds===16){
    if(standaloneRepair.ordinal!==4||runtime.scale16!==true)return false
    const marker=await readNgRetake4Maintenance(join(resolvePhoenixHome(),'video-ng-retake4-maintenance.json'),requestId)
    if(!marker)return false
  }
  const saved=await lstat(join(folder,'result-reviewed-v5.json')).catch(()=>undefined)
  return !!saved?.isFile()&&!saved.isSymbolicLink()
}
/** Host-owned enablement; model arguments never select executable paths. */
export async function localNgDirectorEnabled(durationSeconds?:number): Promise<boolean> {
  const runtime=await readRuntime()
  if(durationSeconds===60)return !!runtime&&!!await readNgSplit60(runtime.root,join(resolvePhoenixHome(),'video-ng-split60-qualification.json'))
  if(durationSeconds===24)return !!runtime&&!!await readNgSplit24(runtime.root,join(resolvePhoenixHome(),'video-ng-split24-qualification.json'))
  return !!runtime&&(durationSeconds!==16||runtime.scale16===true)
}

type NgProgress = { ordinal:number;total:number;step:number;steps:number;phase:'rendering'|'assembly';estimate?:{ activeSeconds:number;renderSeconds:number;samples:number } }
/** Accept only real bounded, monotonic events of the owned child; discard unknown payloads. */
function readNgProgress(value:unknown,total:number,prior:NgProgress|undefined):NgProgress|undefined{
  if(!value||typeof value!=='object')return undefined
  const r=value as { type?:string
    ordinal?:number
    total?:number
    step?:number
    steps?:number
    phase?:string
    estimate?:{ remainingSeconds?:number;samplerRemainingSeconds?:number;samples?:number } }
  if(r.type!=='ng-progress'||r.total!==total||typeof r.ordinal!=='number'||!Number.isInteger(r.ordinal)||r.ordinal<1||r.ordinal>total
    ||r.steps!==8||typeof r.step!=='number'||!Number.isInteger(r.step)||r.step<0||r.step>r.steps)return undefined
  if(prior&&(r.ordinal<prior.ordinal||(r.ordinal===prior.ordinal&&r.step<prior.step)))return undefined
  const phase=r.phase==='rendering'?'rendering':['decoding','prompt-completed','mounting'].includes(r.phase??'')?'assembly':undefined
  if(!phase||(phase==='assembly'&&(r.ordinal!==total||r.step!==r.steps)))return undefined
  const seconds=r.estimate?.remainingSeconds??r.estimate?.samplerRemainingSeconds
  const samples=r.estimate?.samples
  const estimate=phase==='rendering'&&typeof seconds==='number'&&Number.isFinite(seconds)&&seconds>0&&seconds<=7200*total
    &&typeof samples==='number'&&Number.isSafeInteger(samples)&&samples>0?{ activeSeconds:seconds,renderSeconds:seconds,samples:Math.min(32,samples) }:undefined
  return { ordinal:r.ordinal,total,step:r.step,steps:r.steps,phase,...(estimate?{ estimate }:{}) }
}
async function worker(root:string,entry:string,request: string, signal: AbortSignal,total:number,
  onProgress:(p:NgProgress)=>Promise<void>,onCandidate:(ordinal:number,data:Buffer)=>Promise<void>,
  extraEnv?:Record<string,string>): Promise<unknown> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [entry,'--render',request], {
      cwd:root, windowsHide:true, stdio:['ignore','pipe','pipe','ipc'],
      env:{ ...process.env, PHOENIX_NG_GPU_LEASE:'held-by-phoenix',PHOENIX_NG_SCALE16_QUALIFIED:total===4?'host-opt-in':'',...extraEnv },
    })
    let stdout = '', stderr = '', aborted = false
    let prior:NgProgress|undefined, pending=Promise.resolve()
    let ownedJob:string|undefined; const seenPreviews=new Set<number>()
    p.on('message',(m)=>{
      const job=ngPreviewJobId(m); if(job){if(!ownedJob)ownedJob=job;return}
      if(ownedJob&&!aborted&&m&&typeof m==='object'&&(m as { type?:unknown }).type==='ng-take-preview'){
        pending=pending.then(async()=>{const candidate=await readNgCandidatePreview(root,requireDefined(ownedJob),total,m)
          if(candidate&&!aborted&&!seenPreviews.has(candidate.ordinal)){seenPreviews.add(candidate.ordinal)
            await onCandidate(candidate.ordinal,candidate.data)}}).catch(()=>{});return
      }
      const next=readNgProgress(m,total,prior)
      if(!next||aborted)return
      prior=next
      pending=pending.then(()=>onProgress(next)).catch(()=>{})
    })
    p.stdout?.on('data',(x:Buffer)=>{stdout=(stdout+x.toString()).slice(-65536)})
    p.stderr?.on('data',(x:Buffer)=>{stderr=(stderr+x.toString()).slice(-2048)})
    const stop=()=>{aborted=true; if(p.connected) p.send({ type:'abort' },()=>{})}
    signal.addEventListener('abort',stop,{ once:true })
    if(signal.aborted)stop()
    p.once('error',(e)=>{signal.removeEventListener('abort',stop); reject(e)})
    p.once('close',async (code)=>{
      await pending
      signal.removeEventListener('abort',stop)
      if(aborted){reject(signal.reason??Error('Cancelado'));return}
      if(code!==0){reject(Error('Director NG no completo el render. '+stderr));return}
      try{resolve(JSON.parse(stdout.trim().split(/\r?\n/u).at(-1)??''))}
      catch(e){reject(e)}
    })
  })
}
interface NgResult { completed:number; total:number; master:string; finishWarning:string }
async function receipt(root:string,value:unknown,total:number):Promise<string> {
  if(!value || typeof value!=='object')throw Error('Falta recibo NG.')
  const r=value as { completed?:number
    total?:number
    master?:string
    modelSha?:string
    plannedFrames?:number
    technical?:{ videoFrames:number;fps:number;audioSamples:number;audioRms:number } }
  if(r.completed!==total||r.total!==total||r.modelSha!==pinnedModel||r.plannedFrames!==total*96
    ||r.technical?.videoFrames!==total*96||r.technical.fps!==24||!(r.technical.audioSamples>0)||!(r.technical.audioRms>0)||!r.master)
    throw Error('Recibo NG incompleto.')
  return await checkedOutput(root,r.master)
}
async function checkedOutput(root:string,path:string):Promise<string> {
  const file=await realpath(path), folder=await realpath(join(root,'jobs'))
  const rel=relative(folder,file)
  if(!rel||rel.startsWith('..')||isAbsolute(rel)||!file.toLowerCase().endsWith('.mp4')||!(await lstat(file)).isFile())
    throw Error('Salida NG fuera del directorio autorizado.')
  return file
}

/** Explicit, independently pinned single shot; never use the ordinary 4s routes. */
export async function generateLocalNgSingle15(plan:Plan,local:LocalModelRuntimeManager,signal:AbortSignal,
  media:{ python:string },preview?:NikoPreviewSink):Promise<NgResult>{
  const runtime=await readRuntime()
  if(!runtime||!local.withImageGpuTurn)throw Error('No se puede asegurar el relevo exclusivo de GPU single15.')
  const { root }=runtime
  assertNikoPlanPreflight(plan)
  if(assessLocalH3SpeechBudget({ dialogue:plan.dialogue?.[0]??'',durationSeconds:15,language:plan.nativeAudio?.language,delivery:plan.scenes[0] }).status!=='ok')
    throw Error('El dialogo excede el margen seguro de la toma nativa de 15 segundos.')
  const multi=plan.standaloneSingle15Multi===true
  const markerFile=multi?'video-ng-single15-multi-qualification.json':'video-ng-single15-qualification.json'
  const { marker,png,reference }=await readSingle15(root,join(resolvePhoenixHome(),markerFile),plan)
  const { standaloneSingle15:_qualification,standaloneSingle15Multi:_multi,...clean }=plan
  const requestId=sha(JSON.stringify({ purpose:multi?'single15-multi':'single15',plan:clean,referenceSha:marker.referenceSha,qualificationId:marker.qualificationId }))
  const folder=join(root,'host-requests',requestId),request=join(folder,'request.json'),referencePath=join(folder,'reference-0.png')
  const requestBytes=JSON.stringify({ plan:{ ...clean,approvedReferences:[{ ...reference,path:referencePath }] } })
  const requestSha=sha(requestBytes),claimPath=join(root,'host-requests',(multi?'single15-multi-attempt-':'single15-attempt-')+marker.qualificationId+'.json')
  // Fail on the exact pure converter before GPU release, claim, or writing a new reference.
  const converter=pathToFileURL(join(root,multi?'single15-multi-adapter.mjs':'single15-fresh-plan.mjs')).href
  const code='try{const m=await import(process.argv[1]);const p=JSON.parse(process.argv[2]).plan;'
    +(multi?'m.compileMultiDialogueFixture({plan:p,requiredLiterals:p.requiredDialogueLiterals});':'m.convert(p);')
    +"console.log('ok')}"
    +"catch(e){console.error(e instanceof Error?e.message:'Invalid plan');process.exitCode=2}"
  const validation=await promisify(execFile)(process.execPath,['--input-type=module','-e',code,converter,requestBytes],{
    signal,windowsHide:true,timeout:10000,maxBuffer:8192,
  }).catch((error:unknown)=>{
    signal.throwIfAborted()
    const e=error as { stderr?:string }
    throw Error('Replanifica la accion visual y conserva la frase literal; no se inicio ningun render. '+String(e.stderr??'Plan no valido').slice(0,500))
  })
  if(validation.stdout.trim()!=='ok')throw Error('No se valido el plan single15 antes de iniciar el render.')
  const startedAt=Date.now(),emit=async(kind:'reference'|'progress'|'assembly',ordinal:number,data:Buffer,phase:'references'|'rendering'|'assembly')=>{
    await preview?.({ revision:requestId,sha:sha(data),data,kind,ordinal,total:1,progress:{ phase,startedAt,phaseAt:Date.now() } })
  }
  const master=await local.withImageGpuTurn(async()=>{
    signal.throwIfAborted()
    // Claim before writing or launching any worker; wx and UUID prevent repeat or concurrent dispatch.
    const claim=JSON.stringify({ qualificationId:marker.qualificationId,requestId,requestSha,
      referenceSha:marker.referenceSha,at:Date.now() })
    await mkdir(dirname(folder),{ recursive:true })
    const markerName=basename(claimPath)
    const existingClaims=await readdir(dirname(claimPath))
    if(existingClaims.some(name=>name===markerName||name.startsWith(markerName+'.')))
      throw Error('La calificacion de esta toma ya fue consumida. Conserva el plan; solo el Host puede autorizar una recuperacion. Nunca renombres ni borres registros de la prueba.')
    try{await writeFile(claimPath,claim,{ flag:'wx',signal })}catch(e){
      if((e as { code?:string }).code==='EEXIST')throw Error('La calificacion de esta toma ya fue consumida. Solo el Host puede autorizar su recuperacion.')
      throw e
    }
    await mkdir(folder)
    await writeFile(referencePath,png,{ flag:'wx',signal })
    await writeFile(request,requestBytes,{ flag:'wx',signal })
    await emit('reference',0,png,'references')
    await emit('progress',1,Buffer.alloc(0),'rendering')
    const raw=await worker(root,join(root,multi?'ng-single15-multi-worker.mjs':'ng-single15-worker.mjs'),request,signal,1,async(p)=>{
      await preview?.({ revision:requestId,sha:sha(Buffer.alloc(0)),data:Buffer.alloc(0),kind:'progress',ordinal:p.ordinal,total:1,
        progress:{ phase:p.phase,startedAt,phaseAt:Date.now(),...(p.phase==='rendering'?{ step:p.step,steps:p.steps }:{}) } })
    },async()=>{},single15Env(marker,media.python,requestSha,sha(claim))).catch((error:unknown)=>{
      signal.throwIfAborted()
      if(error instanceof Error&&/Insufficient (?:phase commit headroom|measured RAM)/u.test(error.message))
        throw Error('La reserva de RAM o memoria comprometida no alcanzo antes de la fase. El guion y referencia quedan conservados; no se autorizo repetir el trabajo ni modificar registros internos. La recuperacion de esta calificacion es responsabilidad del Host.')
      throw error
    })
    const result=await verifySingle15Receipt(root,raw,marker,requestId,requestSha,sha(claim),plan.dialogueTurns?.length)
    await writeFile(join(folder,'worker-receipt.json'),JSON.stringify(raw),{ flag:'wx',signal })
    return result
  },signal)
  const out:NgResult={ completed:1,total:1,master,finishWarning:'Candidato experimental de una toma nativa de 15 segundos exactos, no entrega aprobada. Pendiente revision independiente de imagen, voz, labios y cola de audio; no publicar.' }
  await writeFile(join(folder,'result.json'),JSON.stringify(out),{ flag:'wx',signal })
  await emit('assembly',1,Buffer.alloc(0),'assembly')
  return out
}

export async function generateLocalNg(plan:Plan, local:LocalModelRuntimeManager, signal:AbortSignal,
  draw:()=>Promise<Buffer>, media:{ python:string }, preview?:NikoPreviewSink):Promise<NgResult>{
  const runtime=await readRuntime()
  if(!runtime)throw Error('Director NG local no configurado.')
  const { root,entry }=runtime
  const { standaloneReview:reviewOnly,standaloneMemoryQualification:memoryProof,...originalPlan }=plan
  plan=originalPlan
  if(reviewOnly&&plan.standaloneRepair)throw Error('La revision de solo lectura no admite correcciones.')
  if(memoryProof){
    if(reviewOnly||plan.standaloneRepair||plan.durationSeconds!==16||!ngQualificationEligible(plan)||runtime.scale16!==true)
      throw Error('La calificacion de memoria no admite cambios de guion ni otros modos.')
    const requestId=ngRequestIdentity(plan),folder=join(root,'host-requests',requestId)
    const marker=await readNgSplit4Maintenance(join(resolvePhoenixHome(),'video-ng-split4-maintenance.json'),requestId,true)
    if(!marker||marker.baselineExactMasterSha!==memoryProof.candidateSha)throw Error('No hay calificacion explicita del candidato exacto. No se inicia un render.')
    const master=await receipt(root,JSON.parse(await readFile(join(folder,'worker-receipt.json'),'utf8')),4)
    // The manager refuses an active inference/selection/GPU turn and owns the
    // exclusive lease throughout all children. The worker additionally checks RAM.
    const qualified=await qualifySplitNgNative4({ root,python:media.python,requestFolder:folder,requestId,marker,
      explicitQualification:true,idleVerified:true,originalMaster:master },local,signal)
    return { completed:4,total:4,...qualified }
  }
  if(plan.standaloneRepair){
    if(plan.durationSeconds===60)throw Error('La retoma de quince partes aun no esta calificada. No se inicia otro render.')
    if(plan.durationSeconds===24)throw Error('La retoma selectiva de seis partes aun no esta calificada. Se conserva el candidato, sin render nuevo.')
    if(!await ngSavedRetakeEligible(plan))throw Error('Falta el candidato NG original revisado. No se inicia otro video.')
    const { standaloneRepair:edit,...original }=plan
    const requestId=ngRequestIdentity(original),folder=join(root,'host-requests',requestId)
    const prior=JSON.parse(await readFile(join(folder,'result-reviewed-v5.json'),'utf8')) as NgResult
    const master=await receipt(root,JSON.parse(await readFile(join(folder,'worker-receipt.json'),'utf8')),original.scenes.length)
    if(prior.master!==master||!prior.finishWarning.includes('no es entrega aprobada'))throw Error('No hay un rechazo verificable para rehacer.')
    if(original.durationSeconds===16){
      const marker=await readNgRetake4Maintenance(join(resolvePhoenixHome(),'video-ng-retake4-maintenance.json'),requestId)
      if(edit.ordinal!==4||!marker||runtime.scale16!==true)throw Error('Falta calificacion de la ultima toma de este candidato.')
      const corrected=await qualifyRetakeNgNative4({ root,python:media.python,marker,requestFolder:folder,originalMaster:master,
        expectedDialogue:(original.dialogue??[]).filter(Boolean).join(' '),language:requireDefined(original.nativeAudio).language },local,signal)
      return { completed:4,total:4,...corrected }
    }
    const digest=sha(await readFile(master,{ signal }))
    const list=await readdir(folder)
    const last=(prefix:string)=>list.filter(n=>new RegExp('^'+prefix+'-\\d+\\.json$','u').test(n)).sort().at(-1)
    const visualFile=last('visual-review'),speechFile=last('speech-review')
    if(!visualFile||!speechFile)throw Error('Falta evidencia visual o de voz. No se repite a ciegas.')
    const visual=JSON.parse(await readFile(join(folder,visualFile),'utf8')) as { candidateSha:string;records:{ kind:string;ordinal:number;verdict:{ status:string } }[] }
    const speech=JSON.parse(await readFile(join(folder,speechFile),'utf8')) as { candidateSha:string;speechBounds:unknown[] }
    if(visual.candidateSha!==digest||speech.candidateSha!==digest||!Array.isArray(speech.speechBounds))throw Error('La evidencia no corresponde al video original.')
    const dialogue=original.dialogue??original.scenes.map(()=>'')
    const approved=original.scenes.map((_scene,i)=>visual.records.some(r=>r.kind==='shot'&&r.ordinal===i+1&&r.verdict.status==='consistent-samples')&&(!dialogue[i]?.trim()||!!speech.speechBounds[i]))
    const scenes=buildNgRetakeScenes(original.scenes,dialogue,approved,edit.ordinal,edit.direction)
    const sourceRequest=await lstat(join(folder,'request-retry.json')).then(()=>join(folder,'request-retry.json')).catch(()=>join(folder,'request.json'))
    const stored=JSON.parse(await readFile(sourceRequest,'utf8')) as { plan:{ approvedReferences:{ path:string;name:string }[] } }
    const canonical=await realpath(folder)
    const refs=await Promise.all(stored.plan.approvedReferences.map(async(ref,i)=>{
      const exact=join(canonical,'reference-'+i+'.png')
      if((await realpath(ref.path)).toLowerCase()!==exact.toLowerCase()||(await lstat(exact)).isSymbolicLink())throw Error('Referencia original no autorizada.')
      return { name:ref.name,png:await readFile(exact,{ signal }) }
    }))
    if(!refs.length)throw Error('Sin referencia original, no se rehace el corto.')
    return await generateLocalNg({ ...original,scenes,characterReferences:refs },local,signal,
      async()=>{throw Error('No se puede redibujar la referencia conservada.')},media,preview)
  }
  const scale60=plan.durationSeconds===60?await readNgSplit60(root,join(resolvePhoenixHome(),'video-ng-split60-qualification.json')):undefined
  if(plan.durationSeconds===60&&(!scale60||plan.standaloneRepair||reviewOnly))throw Error('La prueba de 60s requiere calificacion explicita; la revision independiente es aparte.')
  const scale24=plan.durationSeconds===24?await readNgSplit24(root,join(resolvePhoenixHome(),'video-ng-split24-qualification.json')):undefined
  if(plan.durationSeconds===24&&(!scale24||plan.standaloneRepair))
    throw Error('La prueba de 24s requiere calificacion explicita; la revision completa de 24s es independiente.')
  if(!ngQualificationEligible(plan)||!local.withImageGpuTurn||(plan.durationSeconds===16&&runtime.scale16!==true))
    throw Error('Prueba NG requiere tomas de cuatro segundos y un perfil local calificado para la duración.')
  if(scale60)assertLocalH3Split60VoiceContract(plan)
  assertNikoPlanPreflight(plan)
  const timeline=compileNikoTimeline(plan,{ exactEditorialFrames:96,...(scale60?{ qualifiedSplit60:true as const }:{}) })
  const total=plan.scenes.length
  const { characterReferences,standalonePreencoderResume:preencoderResume,...clean }=plan
  const requestId=sha(JSON.stringify({ ...clean, refs:characterReferences?.map(r=>({ name:r.name,sha:sha(r.png) })) }))
  if(preencoderResume&&(!scale60||preencoderResume.requestId!==requestId))
    throw Error('La reanudacion no corresponde al minuto original. No se genera otra referencia.')
  const folder=join(root,'host-requests',requestId)
  await mkdir(dirname(folder),{ recursive:true })
  const saved=join(folder,'result.json')
  const startedAt=Date.now()
  const emit=async(kind:'reference'|'candidate'|'assembly'|'progress',ordinal:number, data:Buffer, phase:'references'|'rendering'|'review'|'assembly'|'done')=>{
    await preview?.({ revision:requestId, sha:sha(data), data,kind,ordinal,total,
      progress:{ phase,startedAt,phaseAt:Date.now() } })
  }
  const reviewed=join(folder,'result-reviewed-v5.json')
  if((scale24||scale60)&&!reviewOnly){
    const prior=await lstat(saved).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return undefined;throw e})
    if(prior){
      const raw=JSON.parse(await readFile(join(folder,'worker-receipt.json'),'utf8')) as unknown
      if(scale60)await verifySplit60Receipt(root,raw,scale60)
      else if(scale24)await verifySplit24Receipt(root,raw,scale24)
      const out=JSON.parse(await readFile(saved,'utf8')) as NgResult
      if(out.master!==await receipt(root,raw,total)||out.completed!==total||out.total!==total)throw Error('Candidato de 24s alterado.')
      return out
    }
  }
  const reviewExisting=async(result:string,referenceRequest:string,retakeRawMaster?:string):Promise<NgResult>=>{
    signal.throwIfAborted()
    await emit('progress',total,Buffer.alloc(0),'review')
    const video=await readFile(result)
    await emit('assembly',total,Buffer.alloc(0),'assembly')
    const expected=(plan.dialogue??[]).filter(Boolean).join(' ')
    const speechEvidence:{ current?:Awaited<ReturnType<typeof inspectH3SpeechEvidence>>
      raw?:Awaited<ReturnType<typeof inspectH3SpeechEvidence>> }={}
    const verify=async(bytes:Buffer,limit?:number,capture:false|true|'raw'=false)=>await verifyLocalH3Dialogue(bytes,expected,requireDefined(plan.nativeAudio).language,signal,
      undefined,undefined,limit,undefined,'strict-pronunciation',capture?(e)=>{if(capture===true)speechEvidence.current=e;else speechEvidence.raw=e}:undefined,total===6?(capture==='raw'?24.5:24):total===4&&capture==='raw'?16.5:16)
      .catch(()=>{signal.throwIfAborted();return 'review' as const})
    const currentVoice=await verify(video,undefined,true)
    let voice=currentVoice
    let rawVoice:Awaited<ReturnType<typeof verify>>|undefined
    let rawSpeechSha:string|undefined
    // The original native grid is longer than the requested editorial duration.
    // Preserve it, and independently verify that speech was not discarded.
    let rawOriginal:string|undefined
    if(total===3||total===4||total===6){
      const raw=JSON.parse(await readFile(join(folder,'worker-receipt.json'),'utf8')) as {
        rawMaster?:string
        trimmedTailFrames?:number
        rawTechnical?:{ videoFrames?:number } }
      const tail=total===6?7:total===3?6:12
      if(raw.trimmedTailFrames!==tail||raw.rawTechnical?.videoFrames!==total*96+tail||!raw.rawMaster)
        throw Error('Falta evidencia del recorte de la cuadrícula nativa.')
      const original=await checkedOutput(root,retakeRawMaster??raw.rawMaster)
      rawOriginal=original
      const rawSpeechBytes=await readFile(original)
      rawSpeechSha=sha(rawSpeechBytes)
      rawVoice=await verify(rawSpeechBytes,total===6?23.92:total===3?11.92:15.92,'raw')
      if(rawVoice!==true)voice='review'
    }
    const receiptData=JSON.parse(await readFile(join(folder,'worker-receipt.json'),'utf8')) as { chunks:{ start:number;end:number }[] }
    const seamFrames=receiptData.chunks.slice(1).map(c=>Math.round(c.start*24))
    const seamArgs=total===6?['-I','-B','-c',split24SeamInspection,result,JSON.stringify(seamFrames)]:['-B',runtime.seamEntry??join(root,'ng-seam-gate.py'),'--inspect',result,JSON.stringify(seamFrames)]
    const inspected=await promisify(execFile)(media.python,seamArgs,
      { signal,windowsHide:true,timeout:120000,maxBuffer:65536 })
    const seamEvidence=JSON.parse(inspected.stdout) as { sourceSha256:string
      videoFrames:number
      seams:{ seam:number
        mixedFrames:number[] }[] }
    if(seamEvidence.sourceSha256!==sha(video)||seamEvidence.videoFrames!==total*96||seamEvidence.seams.length!==seamFrames.length)
      throw Error('Falta revision del empalme real.')
    const mixed=seamEvidence.seams.flatMap(s=>s.mixedFrames)
    await writeFile(join(folder,'seam-review-'+Date.now()+'.json'),JSON.stringify(seamEvidence),{ flag:'wx',signal })
    // Repair only a proven one/two-frame ghost on a declared cut, with two independent
    // speech clocks enclosing the removal. Keep the original and the repaired candidate.
    let repairMessage=''
    const damaged=seamEvidence.seams.filter(s=>s.mixedFrames.length)
    if(!reviewOnly&&total<=3&&rawOriginal&&damaged.length===1){
      const seam=requireDefined(damaged[0])
      const ordinal=seamFrames.indexOf(seam.seam)+1
      const declared=ordinal>0&&/^\s*\[(?:cut|scene change)\]/iu.test(plan.scenes[ordinal]??'')
      ||ordinal>0&&/^\s*(?:\[cast:[^\]]+\]\s*)?\[(?:cut|scene change)\]/iu.test(plan.scenes[ordinal]??'')
      const gap=findNgVerifiedSeamGap(seam.mixedFrames,speechEvidence.raw?.first,speechEvidence.raw?.second)
      if(declared&&gap&&Math.abs(seam.seam-ordinal*96)<=22){
        try{
          const sourceSha256=sha(await readFile(rawOriginal,{ signal }))
          const target=join(dirname(result),'repaired-seam-'+Date.now()+'.mp4')
          const proof=await promisify(execFile)(media.python,['-B',join(root,'ng-seam-gate.py'),'--repair',rawOriginal,target,JSON.stringify({
            sourceSha256,desiredFrames:total*96,hardEditFrame:seam.seam,mixedFrames:seam.mixedFrames,gapSeconds:gap,seams:seamFrames,
            verifiedSpeechFree:true,declaredHardEdit:true,speechEvidence:'two independent local word timestamp traces' } )],
          { signal,windowsHide:true,timeout:120000,maxBuffer:65536 })
          const repaired=JSON.parse(proof.stdout) as { sourceSha256:string
            master:string
            candidateSha256:string
            technical:{ videoFrames:number;fps:number }
            postInspection:{ seams:{ mixedFrames:number[] }[] } }
          const checked=await checkedOutput(root,target)
          const repairedBytes=await readFile(checked,{ signal })
          if(repaired.sourceSha256!==sourceSha256||repaired.master.toLowerCase()!==checked.toLowerCase()
            ||repaired.candidateSha256!==sha(repairedBytes)
          ||repaired.technical.videoFrames!==total*96||repaired.technical.fps!==24||repaired.postInspection.seams.some(s=>s.mixedFrames.length))throw Error('Invalid repaired evidence')
          const voiceAfter=await verify(repairedBytes)
          await writeFile(join(folder,'seam-repair-'+Date.now()+'.json'),JSON.stringify({ ...repaired,voiceAfter }),{ flag:'wx',signal })
          repairMessage=' Se corrigieron los fotogramas mezclados en una copia, sin recortar palabras segun los dos relojes de voz; '+(voiceAfter===true?'dialogo corroborado en la copia. ':'la copia aun necesita revision de voz. ')+'La copia no se aprueba hasta revisar todo su contenido.'
        }catch{signal.throwIfAborted();repairMessage=' La reparacion automatica no tuvo evidencia suficiente; se conserva el original.'}
      }
    }
    const planned=JSON.parse(await readFile(referenceRequest,'utf8')) as { plan:{ approvedReferences:{ path:string;name:string;groupMembers?:readonly string[] }[] } }
    const refs=await Promise.all(planned.plan.approvedReferences.map(async (r)=>{
      if(total===6){
        const reference=join(await realpath(folder),'reference-'+planned.plan.approvedReferences.indexOf(r)+'.png')
        const stat=await lstat(reference)
        if((await realpath(r.path)).toLowerCase()!==reference.toLowerCase()||!stat.isFile()||stat.isSymbolicLink()||stat.size>20*1024*1024)throw Error('Referencia de seis tomas no autorizada.')
      }
      const png=await readFile(r.path,{ signal })
      const cast=timeline.shots[0]?.cast??[]
      // Only retain the host-authored group roster when it still matches the exact first-shot cast.
      // This is provenance, not proof that any face is visible or independently identified.
      const groupMembers=r.name==='Scene composition'&&Array.isArray(r.groupMembers)&&r.groupMembers.length>1
        &&r.groupMembers.length===cast.length&&new Set(r.groupMembers).size===cast.length
        &&r.groupMembers.every((name:string)=>typeof name==='string'&&cast.includes(name))?r.groupMembers:undefined
      return { label:r.name,png,sha:sha(png),...(groupMembers?{ groupMembers }:{} ) }
    }))
    // Reuse the two local transcribers to recover real per-take bounds, even if another line failed.

    const shotWindows=ngShotWindows({ shots:timeline.shots,frames:total*96,chunks:receiptData.chunks })
    const speechBounds=shotWindows?alignNgShotSpeech(timeline.shots.map((shot,i)=>({
      speaker:/\[speaker:\s*([^\]]+)\]/iu.exec(shot.scene)?.[1]?.trim()??'',
      line:plan.dialogue?.[i]??'',firstFrame:requireDefined(shotWindows[i]).first,lastExclusive:requireDefined(shotWindows[i]).endExclusive,
    })),speechEvidence.current?.first,speechEvidence.current?.second,
    requireDefined(plan.nativeAudio).language,speechEvidence.current?.third,total===6?24:16,speechEvidence.current?.thirdTokenClock):[]
    const plannedSound=plan.nativeAudio
    const voiceWindows=shotWindows?.map((window,i)=>{
      const bounds=speechBounds[i]
      // Keep both measured endpoints and a generous margin outside any repair
      // localization. alignNgShotSpeech.startFrame is consensus intersection,
      // not an earliest speech onset, so use a conservative 0.5s guard.
      const protectedSpeech=bounds?{ firstFrame:Math.max(window.first,bounds.startFrame-12),
        endExclusive:Math.min(window.endExclusive,bounds.latestEndFrame+12) }:undefined
      return { ordinal:i+1,firstFrame:window.first,endExclusive:window.endExclusive,
        dialogue:plan.dialogue?.[i]??'',ambientVoices:ngAmbientVoicePolicy(plannedSound?.shotAudio?.[i]??plannedSound),...(protectedSpeech?{ protectedSpeech }:{}) }
    })??[]
    const currentExtraSpeech=detectNgExtraSpeech(voiceWindows,speechEvidence.current)
    const rawLast=receiptData.chunks.at(-1)?.end
    const rawVoiceWindows=rawSpeechSha&&voiceWindows.length&&rawLast!==undefined
      ?voiceWindows.map((w,i)=>{
        const { protectedSpeech:_finalOnly,...raw }=w
        return i===voiceWindows.length-1?{ ...raw,endExclusive:Math.round(rawLast*24) }:raw
      }):[]
    const rawExtraSpeech=detectNgExtraSpeech(rawVoiceWindows,speechEvidence.raw)
    const hasCurrentUnexpected=currentExtraSpeech.some(f=>f.status==='corroborated-unplanned-speech-like')
    const hasRawUnexpected=rawExtraSpeech.some(f=>f.status==='corroborated-unplanned-speech-like')
    const hasAmbientEvidence=currentExtraSpeech.some(f=>f.status==='ambient-voice-evidence')
    if(hasCurrentUnexpected||hasRawUnexpected)voice='review'
    const voiceReview=hasCurrentUnexpected?'current-unplanned-speech' as const:hasRawUnexpected?'raw-unplanned-speech' as const:
      hasAmbientEvidence&&voice!==true?'ambient-voice-review' as const:classifyNgVoiceReview(currentVoice,rawVoice)
    const scriptedLines=plan.dialogue?.filter(line=>line.trim()).length??0
    const scriptedLinesCorroborated=scriptedLines>0&&speechBounds.filter(Boolean).length===scriptedLines
    const extraSpeechNotice=ngExtraSpeechNotice(currentExtraSpeech,scriptedLinesCorroborated)
      ||(hasRawUnexpected?'En el audio previo al recorte, '+ngExtraSpeechNotice(rawExtraSpeech,false):'')
    await writeFile(join(folder,'speech-review-'+Date.now()+'.json'),JSON.stringify({ candidateSha:sha(video),speechBounds,currentVoice,rawVoice,rawSpeechSha,
      voiceReview,speechEvidence,currentExtraSpeech,rawExtraSpeech,scriptedLinesCorroborated }),{ flag:'wx',signal })
    const visual=await reviewNgVisualMaster({ candidateSha:sha(video),frames:total*96,shots:timeline.shots,speechBounds,
      ...(plan.dialogue?{ dialogue:plan.dialogue }:{}),...(plan.visualStyle?{ visualStyle:plan.visualStyle }:{}),
      references:refs,chunks:receiptData.chunks },{
    // The receipt-bound master is in jobs, never in the host request metadata folder.
      python:media.python,workspace:join(root,'jobs'),path:result,baseURL:PHOENIX_LOCAL_PROXY_BASE_URL,manager:local,
      mediaLeaseReleased:()=>true,progress:async(kind,ordinal)=>{
        await emit('progress',kind==='shot'?ordinal:total,Buffer.alloc(0),'review')
      } },signal)
    await writeFile(join(folder,'visual-review-'+Date.now()+'.json'),JSON.stringify(visual),{ flag:'wx',signal })
    // Keep observed memory separate from the planned continuity contract. Do not
    // promote a candidate to canon merely because an observation was returned.
    let previousWorld:H3WorldReceipt|undefined
    const worldStamp=Date.now()
    let observedCount=0
    const worldDiagnostics:{ ordinal:number;attempts:H3WorldAttemptDiagnostic[];saved:boolean;chainStartOrdinal?:number }[]=[]
    for(const [i,shot] of timeline.shots.entries()){
      const window=shotWindows?.[i]
      if(!window){previousWorld=undefined;continue}
      const first=window.first,end=window.endExclusive
      signal.throwIfAborted()
      const attempts:H3WorldAttemptDiagnostic[]=[]
      let saved=false,chainStartOrdinal:number|undefined
      try{
        const frames=await extractH3VisualFrames(media.python,join(root,'jobs'),result,total*96,ngShotWindowSamples(window),signal)
        const observed=await observeH3WorldSamples({ candidateSha:sha(video),ordinal:shot.ordinal,startFrame:first,endFrame:end,
          decodedFrames:total*96,frames,
          ...(previousWorld?{ previous:previousWorld }:shot.ordinal>1?{ allowIndependentObservation:true as const }:{}) },
        { baseURL:PHOENIX_LOCAL_PROXY_BASE_URL,manager:local,
          mediaLeaseReleased:()=>true,onDiagnostic:d=>attempts.push(d) },signal)
        if(!observed){previousWorld=undefined;continue}
        await saveH3WorldReceipt(join(folder,'world-candidate-'+worldStamp+'-'+shot.ordinal+'.json'),result,observed,signal)
        previousWorld=observed
        observedCount++;saved=true;chainStartOrdinal=observed.chainStartOrdinal??1
      }catch{signal.throwIfAborted();previousWorld=undefined;attempts.push({ attempt:0,category:'transport',reason:'No se pudo extraer o guardar la evidencia local.' })}
      finally{worldDiagnostics.push({ ordinal:shot.ordinal,attempts,saved,...(chainStartOrdinal===undefined?{}:{ chainStartOrdinal }) })}
    }
    await writeFile(join(folder,'world-diagnostics-'+worldStamp+'.json'),JSON.stringify({ candidateSha:sha(video),diagnostics:worldDiagnostics }),{ flag:'wx',signal })
    const finishWarning=formatNgCandidateStatus({ total,voice:voice===true,
      voiceReview,...(extraSpeechNotice?{ extraSpeechNotice }:{}),visualStatus:visual.status,
      mouthStatus:visual.mouthStatus,mixedFrames:mixed,...(total===6?{ lineage:'verified-split24-review' as const }:retakeRawMaster?{ lineage:'verified-retake4' as const }:{}) })
    +repairMessage+' Memoria observada de candidato: '+observedCount+'/'+total+' tomas, sin promover a canon. '+(worldDiagnostics.some(d=>!d.saved||d.chainStartOrdinal!==1)?'La cadena de memoria tiene ventanas pendientes o independientes; no representa continuidad completa.':'')
    +formatNgVisualFindingNotice(visual.records)
    const out:NgResult={ completed:total,total,master:result,finishWarning }
    const reviewPath=reviewOnly&&(retakeRawMaster||await lstat(reviewed).catch(()=>undefined))?join(folder,'review-only-'+Date.now()+'.json'):reviewed
    await writeFile(reviewPath,JSON.stringify(out),{ flag:'wx',signal })
    return out
  }
  const streamMaintenance=reviewOnly?undefined:await readNgStream16Maintenance(join(resolvePhoenixHome(),'video-ng-stream16-maintenance.json'),requestId)
  try{
    const result=JSON.parse(await readFile(saved,'utf8')) as NgResult
    const workerReceipt:unknown=JSON.parse(await readFile(join(folder,'worker-receipt.json'),'utf8'))
    if(scale24){
      if(!reviewOnly)throw Error('La calificacion de 24s no autoriza un nuevo render.')
      const claim=JSON.parse(await readFile(join(root,'host-requests','split24-attempt-'+scale24.qualificationId+'.json'),'utf8')) as { requestId?:string;qualificationId?:string }
      if(claim.requestId!==requestId||claim.qualificationId!==scale24.qualificationId)throw Error('La calificacion no corresponde al candidato exacto.')
      await verifySplit24Receipt(root,workerReceipt,scale24)
    }
    const master=await receipt(root,workerReceipt,total)
    if(result.master!==master||result.completed!==total||result.total!==total)throw Error('Recibo guardado no coincide.')
    if(streamMaintenance){
      if(total!==4)throw Error('El mantenimiento de streaming requiere el candidato de 16 segundos ya conservado.')
      const recollected=await qualifyCachedNgStream16({ root,python:media.python,marker:streamMaintenance,
        requestFolder:folder,originalMaster:master,
        expectedDialogue:(plan.dialogue??[]).filter(Boolean).join(' '),language:requireDefined(plan.nativeAudio).language },local,signal)
      return { completed:total,total,...recollected }
    }
    if(!reviewOnly)try{
      const current=JSON.parse(await readFile(reviewed,'utf8')) as NgResult
      if(current.master!==master||current.total!==total)throw Error('Revision conservada no coincide.')
      return current
    }catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
    const referenceRequest=await lstat(join(folder,'request-retry.json')).then(()=>join(folder,'request-retry.json')).catch(()=>join(folder,'request.json'))
    if(reviewOnly){
      const requested=reviewOnly.candidateSha
      if(!/^[a-f0-9]{64}$/u.test(requested))throw Error('No hay identidad valida del archivo solicitado.')
      if(sha(await readFile(master,{ signal }))===requested)return await reviewExisting(master,referenceRequest)
      if(total!==4)throw Error('El candidato solicitado no coincide con el original recibido.')
      const source=JSON.parse(await readFile(join(folder,'worker-receipt.json'),'utf8')) as { rawMaster?:string;graphSha?:string }
      if(!source.rawMaster||!source.graphSha)throw Error('Falta prueba de los cortes de la produccion original.')
      const retake=await resolveNgSavedRetakeCandidate({ requestFolder:folder,originalMaster:master,
        originalRawMaster:source.rawMaster,candidateSha:requested,graphSha:source.graphSha },signal)
      if(!retake)throw Error('No hay recibo de la rama exacta solicitada. No se inicia otro video.')
      return await reviewExisting(retake.exactMaster,referenceRequest,retake.rawMaster)
    }
    return await reviewExisting(master,referenceRequest)
  }catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e
    if(reviewOnly||streamMaintenance)throw Error('El candidato guardado no existe o no tiene recibo; no se inicia otro render.')
  }
  if(scale60&&preencoderResume){
    const recovery=await readSplit60PreencoderResume(root,join(resolvePhoenixHome(),'video-ng-split60-preencoder-resume.json'),scale60,requestId)
    if(!recovery||sha(await readFile(join(folder,'reference-0.png'),{ signal }))!==preencoderResume.referenceSha)
      throw Error('Falta la autorizacion exacta de reanudacion o cambio la referencia. No se inicia otro render.')
    {
      const request=join(folder,'request.json')
      const result=await local.withImageGpuTurn(async()=>{
        await emit('reference',0,await readFile(join(folder,'reference-0.png'),{ signal }),'references')
        await emit('progress',1,Buffer.alloc(0),'rendering')
        const raw=await worker(root,recovery.entry,request,signal,total,async(p)=>{
          await preview?.({ revision:requestId,sha:sha(Buffer.alloc(0)),data:Buffer.alloc(0),kind:'progress',ordinal:p.ordinal,total,
            progress:{ phase:p.phase,startedAt,phaseAt:Date.now(),...(p.phase==='rendering'?{ step:p.step,steps:p.steps }:{}),...(p.estimate?{ estimate:p.estimate }:{}) } })
        },async(ordinal,data)=>emit('candidate',ordinal,data,'rendering'),{ ...split60WorkerEnv(scale60,media.python),...recovery.env })
        await verifySplit60Receipt(root,raw,scale60)
        const master=await receipt(root,raw,total)
        await writeFile(join(folder,'worker-receipt.json'),JSON.stringify(raw),{ flag:'wx',signal })
        return master
      },signal)
      const out:NgResult={ completed:total,total,master:result,finishWarning:'Candidato de 60 segundos conservado: no es entrega aprobada. Pendiente revisar visual, voces, labios, cortes, cola y deriva de audio; no publicar.' }
      await writeFile(saved,JSON.stringify(out),{ flag:'wx',signal })
      await emit('assembly',total,Buffer.alloc(0),'assembly')
      return out
    }
  }
  // Fresh production only: check semantic causal continuity before any GPU lease or new reference.
  const authoredStates=validateNgStateContract(plan.scenes,!(scale24||scale60))
  const continuity=await (scale60?assessNgBoundaryPlan60:assessNgBoundaryPlan)(plan,{ baseURL:PHOENIX_LOCAL_PROXY_BASE_URL,manager:local,
    ...(scale24?{ qualifiedSplit24:true as const,inspectAuthoredEndpoints:true as const }:{}) },signal).catch((error:unknown)=>{
    if(error instanceof NgBoundaryPreflightIncomplete){
      throw new HarnessError('El plan validado se conserva en la llamada original. Sin GPU, sin referencia y sin candidato. '
        +'La comprobacion preventiva no termino: '+error.message+' Reanuda el mismo plan con local_video_generation({}) sin reescribirlo. '
        +'Se vuelve a comprobar la continuidad antes de generar.', 'PHOENIX_H3_PREFLIGHT_INCOMPLETE', { cause:error })
    }
    throw error
  })
  const criticalNotice='adaptive' in continuity?formatNgCriticalReviewNotice(continuity.adaptive.criticalReview):''
  const canonicalScenes=scale24||scale60?canonicalizeNgAuthoredEndpoints(plan.scenes,continuity.boundaries):plan.scenes
  const workerTimeline=scale24||scale60?compileNikoTimeline({ ...plan,scenes:canonicalScenes },
    { exactEditorialFrames:96,...(scale60?{ qualifiedSplit60:true as const }:{}) }):timeline
  let preserved:Buffer|undefined
  try{await mkdir(folder)}catch(e){
    if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e
    // The only allowed recovery is an explicit Host-side prequeue receipt for
    // this exact request and reference. No automatic reuse after a queued job.
    const proof=JSON.parse(await readFile(join(folder,'prequeue-recovery.json'),'utf8')) as {
      requestId?:string
      requestSha?:string
      referenceSha?:string
      reason?:string }
    const oldRequest=await readFile(join(folder,'request.json'))
    const png=await readFile(join(folder,'reference-0.png'))
    if(proof.requestId!==requestId||proof.requestSha!==sha(oldRequest)||proof.referenceSha!==sha(png)
       ||proof.reason!=='sole-generated-reference-name-mismatch-before-queue'||characterReferences?.length
       ||ngReferenceName(plan,timeline.shots[0]?.cast??[])==='Protagonista')
      throw Error('El intento NG anterior esta conservado. No se repetira un render a ciegas.')
    await writeFile(join(folder,'retry-claimed'),requestId,{ flag:'wx',signal })
    preserved=png
  }
  await writeFile(join(folder,'continuity-preflight-'+Date.now()+'.json'),JSON.stringify({ requestId,authoredStates,...(scale24||scale60?{ canonicalStates:validateNgStateContract(canonicalScenes) }:{}),...continuity }),{ flag:'wx',signal })
  const result=await local.withImageGpuTurn(async()=>{
    if(scale60)await claimSplit60(root,scale60,requestId,signal)
    if(scale24)await claimSplit24(root,scale24,requestId,signal)
    const approvedReferences:{ path:string;id:string;name:string;description:string;groupMembers?:readonly string[] }[]=[]
    const assets=characterReferences?.length?characterReferences:[{ name:ngReferenceName(plan,timeline.shots[0]?.cast??[]),
      png:preserved??await draw() }]
    for(const [i,asset] of assets.entries()){
      signal.throwIfAborted()
      const path=join(folder,'reference-'+i+'.png')
      if(!preserved)await writeFile(path,asset.png,{ flag:'wx',signal })
      const groupMembers=(scale24||scale60)&&!characterReferences?.length&&(timeline.shots[0]?.cast.length??0)>1
        ?timeline.shots[0]?.cast:undefined
      approvedReferences.push({ path,id:'ref'+i,name:groupMembers?'Scene composition':asset.name,
        description:groupMembers?'Preserve the visible group identities, outfits, placement and environment.':
          'Maintain visual identity and outfit in all shots.',...(groupMembers?{ groupMembers }:{}) })
      await emit('reference',0,asset.png,'references')
    }
    const request=join(folder,preserved?'request-retry.json':'request.json')
    await writeFile(request,JSON.stringify({ plan:{ ...clean,scenes:buildNgWorkerScenes(workerTimeline.shots,workerTimeline.cutAware),approvedReferences } }),{ flag:'wx',signal })
    await emit('progress',1,Buffer.alloc(0),'rendering')
    const raw=await worker(root,scale60?join(root,'ng-split60-worker.mjs'):scale24?join(root,'ng-split24-worker.mjs'):entry,request,signal,total,async (p)=>{
      await preview?.({ revision:requestId,sha:sha(Buffer.alloc(0)),data:Buffer.alloc(0),kind:'progress',ordinal:p.ordinal,total,
        progress:{ phase:p.phase,startedAt,phaseAt:Date.now(),...(p.phase==='rendering'?{ step:p.step,steps:p.steps }:{}),...(p.estimate?{ estimate:p.estimate }:{}) } })
    },async(ordinal,data)=>emit('candidate',ordinal,data,'rendering'),scale60?split60WorkerEnv(scale60,media.python):scale24?split24WorkerEnv(scale24,media.python):undefined)
    if(scale60)await verifySplit60Receipt(root,raw,scale60)
    else if(scale24)await verifySplit24Receipt(root,raw,scale24)
    const master=await receipt(root,raw,total)
    await writeFile(join(folder,'worker-receipt.json'),JSON.stringify(raw),{ flag:'wx',signal })
    return master
  },signal)
  if(scale24||scale60){
    const out:NgResult={ completed:total,total,master:result,
      finishWarning:'Prueba local Director NG: '+plan.durationSeconds+' segundos exactos, '+total+' partes nativas y procesos aislados. '
        +('pendingSemanticBoundaries' in continuity&&continuity.pendingSemanticBoundaries.length
          ?'Continuidad semantica pendiente en '+continuity.pendingSemanticBoundaries.map(b=>b.from+'→'+b.to).join(', ')+'; solo coincide el estado escrito. ':'')
        +'Candidato conservado: no es entrega aprobada. Pendiente certificar visual, voces, labios, cortes, cola y deriva de audio; no publicar.'+criticalNotice }
    await writeFile(saved,JSON.stringify(out),{ flag:'wx',signal })
    await emit('assembly',total,Buffer.alloc(0),'assembly')
    return out
  }
  const reviewedOut=await reviewExisting(result,join(folder,preserved?'request-retry.json':'request.json'))
  const out={ ...reviewedOut,finishWarning:reviewedOut.finishWarning+criticalNotice }
  await writeFile(saved,JSON.stringify(out),{ flag:'wx',signal })
  return out
}
