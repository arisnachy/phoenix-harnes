import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { freemem } from 'node:os'
import type { LocalModelRuntimeManager } from './local-model/manager.js'
import { verifyLocalH3Dialogue } from './local-h3-dialogue.js'
export const sha=(v:Buffer)=>createHash('sha256').update(v).digest('hex')
export const hex=/^[a-f0-9]{64}$/u
export const uuid=/^[a-f0-9-]{36}$/u
export const same=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b
export async function checked(path:string,maxBytes:number):Promise<Buffer>{
  const st=await lstat(path)
  if(!st.isFile()||st.isSymbolicLink()||st.size>maxBytes||!same(await realpath(path),path))throw Error('Archivo de calificacion NG no autorizado.')
  return await readFile(path)
}
export async function runMaintenance<C>(root:string,worker:string,request:string,python:string,
  marker:{ requestSha:string;assetProofSha:string },operation:'STREAM16'|'RETAKE4',failure:string,signal:AbortSignal):Promise<C>{
  signal.throwIfAborted()
  return await new Promise((resolveRun,reject)=>{
    const child=spawn(process.execPath,[worker,request,python],{ cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe','ipc'],
      env:{ ...process.env,PHOENIX_NG_GPU_LEASE:'held-by-phoenix',['PHOENIX_NG_'+operation+'_QUALIFIED']:'host-opt-in',
        ['PHOENIX_NG_'+operation+'_REQUEST_SHA']:marker.requestSha,['PHOENIX_NG_'+operation+'_ASSET_PROOF_SHA']:marker.assetProofSha } })
    let stdout='',stderr=''
    child.stdout?.on('data',(b:Buffer)=>{stdout=(stdout+b.toString()).slice(-2_000_000)})
    child.stderr?.on('data',(b:Buffer)=>{stderr=(stderr+b.toString()).slice(-2048)})
    const stop=()=>{if(child.connected)child.send({ type:'abort' },()=>{})}
    signal.addEventListener('abort',stop,{ once:true })
    if(signal.aborted)stop()
    child.once('error',(e)=>{signal.removeEventListener('abort',stop);reject(e)})
    child.once('close',(code)=>{
      signal.removeEventListener('abort',stop)
      if(signal.aborted){reject(signal.reason??Error('Cancelado'));return}
      if(code!==0){reject(Error(failure+stderr));return}
      try {resolveRun(JSON.parse(stdout.trim().split(/\r?\n/u).at(-1)??'') as C)}
      catch(e){reject(e)}
    })
  })
}
export interface MaintenanceMedia {
  rawMaster:string
  exactMaster:string
  rawMasterSha:string
  exactMasterSha:string
}
export async function verifyMaintenanceMedia(c:MaintenanceMedia,job:string,kind:'stream'|'retake'):Promise<void>{
  for(const [path,digest,prefix] of [[c.rawMaster,c.rawMasterSha,kind+'-proof-'],[c.exactMaster,c.exactMasterSha,'exact-'+kind+'-']] as const){
    if(typeof path!=='string'||!same(dirname(path),join(job,'output'))||!basename(path).startsWith(prefix)||!path.endsWith('.mp4')||typeof digest!=='string'||!hex.test(digest)
      ||sha(await checked(path,128*1024*1024))!==digest)throw Error('Recodificacion fuera del candidato conservado.')
  }
}
export async function verifyMaintenanceAudio(candidate:MaintenanceMedia,expectedDialogue:string,language:string,signal:AbortSignal):Promise<boolean|'review'>{
  let voice:boolean|'review'='review'
  if(freemem()>=10*1024**3){
    const raw=await checked(candidate.rawMaster,128*1024*1024),exact=await checked(candidate.exactMaster,128*1024*1024)
    const before=await verifyLocalH3Dialogue(raw,expectedDialogue,language,signal,undefined,undefined,15.92,undefined,'strict-pronunciation',undefined,16.5)
      .catch(()=>{signal.throwIfAborted();return 'review' as const})
    const after=await verifyLocalH3Dialogue(exact,expectedDialogue,language,signal,undefined,undefined,undefined,undefined,'strict-pronunciation')
      .catch(()=>{signal.throwIfAborted();return 'review' as const})
    if(before===true&&after===true)voice=true
  }
  return voice
}
export interface MaintenanceMarker {
  readonly version:1
  readonly requestId:string
  readonly jobId:string
  readonly requestSha:string
  readonly workerSha:string
  readonly nodeSha:string
  readonly graphSha:string
  readonly assetProofSha:string
}
export async function readMaintenanceMarker(marker:string,requestId:string,requireStreamNode=false):Promise<MaintenanceMarker|undefined>{
  const st=await lstat(marker).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return undefined;throw e})
  if(!st)return undefined
  const raw=JSON.parse((await checked(marker,4096)).toString('utf8')) as Partial<MaintenanceMarker>&{ streamNodeSha?:string }
  if(raw.requestId!==requestId)return undefined
  const hashes=[raw.requestId,raw.requestSha,raw.workerSha,raw.nodeSha,raw.graphSha,raw.assetProofSha]
  if(requireStreamNode)hashes.push(raw.streamNodeSha)
  if(raw.version!==1||typeof raw.jobId!=='string'||!uuid.test(raw.jobId)
    ||hashes.some(x=>typeof x!=='string'||!hex.test(x)))throw Error('Marcador de mantenimiento NG invalido.')
  return raw as MaintenanceMarker
}

export async function readMaintenanceCandidate<C>(proofPath:string,validate:(candidate:C)=>Promise<void>):Promise<{ candidate:C;voice:boolean|'review' }|undefined>{
  const present=await lstat(proofPath).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return undefined;throw e})
  if(!present)return undefined
  const prior=JSON.parse((await checked(proofPath,2*1024*1024)).toString('utf8')) as { candidate:C;voice:boolean|'review' }
  await validate(prior.candidate)
  return prior
}

/** Resolve the same preserved job and independently pin every file required by
 * the selected maintenance operation. No new media or lease is created. */
export async function prepareMaintenancePaths(
  input:{ root:string;requestFolder:string;originalMaster:string;marker:MaintenanceMarker&{ streamNodeSha?:string } },
  operation:'stream16'|'retake4',
):Promise<{ job:string;worker:string;request:string;originalReceiptSha:string;proofPath:string }>{
  const { root,requestFolder,originalMaster,marker }=input
  const job=join(root,'jobs',marker.jobId)
  if(!same(resolve(job),await realpath(job))||!same(dirname(originalMaster),join(job,'output')))
    throw Error('Mantenimiento no corresponde al proyecto guardado.')
  const worker=join(root,operation==='stream16'?'ng-stream16-cache-worker.mjs':'ng-retake4-worker.mjs')
  const request=join(job,operation+'-request.json')
  const plugin=join(root,'comfy','custom_nodes','PHOENIX-NG-Streaming')
  const nodeFiles:readonly (readonly [string,string|undefined])[]=operation==='stream16'
    ?[[join(plugin,'__init__.py'),marker.nodeSha]]
    :[[join(root,'comfy','custom_nodes','PHOENIX-NG-Retake4','__init__.py'),marker.nodeSha],
      [join(plugin,'__init__.py'),marker.streamNodeSha]]
  for(const [path,digest] of [[worker,marker.workerSha],...nodeFiles,[join(plugin,'stream_graph.py'),marker.graphSha],
    [join(root,'model-assets-sha256-v1.json'),marker.assetProofSha],[request,marker.requestSha]] as const){
    if(sha(await checked(path,2*1024*1024))!==digest)throw Error('Calificacion de streaming NG no validada.')
  }
  return { job,worker,request,originalReceiptSha:sha(await checked(join(job,'receipt.json'),65536)),
    proofPath:join(requestFolder,operation+'-candidate-'+marker.requestSha+'.json') }
}

/** Shared immutable request contract for both maintenance routes. */
export interface MaintenanceInput<M extends MaintenanceMarker> {
  root:string
  python:string
  marker:M
  requestFolder:string
  originalMaster:string
  expectedDialogue:string
  language:string
}

/** Reject unavailable GPU handover before decoding any saved paths. */
export async function prepareMaintenanceAdmission<M extends MaintenanceMarker>(input:MaintenanceInput<M>,
  local:LocalModelRuntimeManager,operation:'stream16'|'retake4'){
  if(!local.withImageGpuTurn||!isAbsolute(input.python))throw Error('Falta el relevo de GPU del Host.')
  return await prepareMaintenancePaths(input,operation)
}

/** Reuse the exact saved candidate, or hold the manager-owned GPU lease
 * through the child exit and optional CPU ASR before saving a new receipt. */
export async function finishMaintenance<C extends MaintenanceMedia>(input:{
  root:string
  python:string
  marker:MaintenanceMarker
  expectedDialogue:string
  language:string
  worker:string
  request:string
  proofPath:string
  operation:'STREAM16'|'RETAKE4'
  failure:string
  validate:(candidate:C)=>Promise<void>
  summary:(candidate:C,voice:boolean|'review')=>{ master:string;finishWarning:string }
},local:LocalModelRuntimeManager,signal:AbortSignal):Promise<{ master:string;finishWarning:string }>{
  const { root,worker,request,python,marker,proofPath,operation,failure,expectedDialogue,language,validate,summary }=input
  const prior=await readMaintenanceCandidate<C>(proofPath,validate)
  if(prior)return summary(prior.candidate,prior.voice)
  if(!local.withImageGpuTurn)throw Error('Falta el relevo de GPU del Host.')
  return await local.withImageGpuTurn(async()=>{
    const candidate=await runMaintenance<C>(root,worker,request,python,marker,operation,failure,signal)
    await validate(candidate)
    const voice=await verifyMaintenanceAudio(candidate,expectedDialogue,language,signal)
    await writeFile(proofPath,JSON.stringify({ candidate,voice,requiresVisualQA:true }),{ flag:'wx',signal })
    return summary(candidate,voice)
  },signal)
}
