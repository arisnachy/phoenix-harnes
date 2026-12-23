/** Host-only, one-shot qualification. No production routing or implicit opt-in. */
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { freemem } from 'node:os'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { LocalModelRuntimeManager } from './local-model/manager.js'
const hex=/^[a-f0-9]{64}$/u, uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u,key=/^[a-f0-9]{32}$/u
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
const same=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b
const GIB=2**30
const files=['ng-split4-worker.mjs','compare-av-latents.py','__init__.py','window_graph.py','condition_graph.py','condition_nodes.py','condition_packet.py'] as const
type FileName=typeof files[number]
export interface SplitMarker {
  version:1
  purpose:'split-memory-proof-only'
  qualificationId:string
  requestId:string
  jobId:string
  requestSha:string
  sourceReceiptSha:string
  sourceGraphSha:string
  assetProofSha:string
  profileSha:string
  baselineProofId:string
  baselineProofSha:string
  baselineExactMasterSha:string
  baselineLatentSha:string
  baselineFourthKey:string
  fileHashes:Record<FileName,string>
}
type Telemetry={ at:number;gpuUsedBytes:number;gpuTotalBytes:number;systemCommitBytes:number;availableRAMBytes:number }
type Phase={
  kind:'encoder'|'sampler'|'collector'
  ownedChild:boolean
  pid:number
  startedAt:number
  completedAt:number
  exitedAt:number
  exitConfirmed:boolean
  exit:{ code:number|null;signal:string|null }
  profileSha:string
  modelManifestSha:string
  graphSha:string
  receiptSha:string
  diffusionLoaded:boolean
  textEncoderLoaded:boolean
  vaeLoaded:boolean
  samplerCycles:number
  telemetry:Telemetry[]
  peakVRAMBytes:number
  peakAdditionalSystemCommitBytes:number
  minAvailableRAMBytes:number
}
type Witness={ index:number;upstreamKey:string;latentSha256:string;bytes:number;sampledFrames:number;tensorVerified?:boolean }
type Candidate={
  state:string
  verifiedMaster:boolean
  requiresIndependentQA:boolean
  profileSha:string
  assetProofSha:string
  sourceReceiptSha:string
  sourceGraphSha:string
  phases:Phase[]
  witnesses:Witness[]
  packet:{
    sha256:string
    bytes:number
    binding:{
      profileSha:string
      assetProofSha:string
      graphSha:string
      index:number
      upstreamKey:string
      previousLatentSha:string
      sampledFrames:number
    }
  }
  baselineSamePromptSeedLatentSha:string
  newFourthLatentSha:string
  rawMaster:string
  exactMaster:string
  rawMasterSha:string
  exactMasterSha:string
  trimmed:{
    before:{ videoFrames:number;audioSamples:number }
    after:{ videoFrames:number;audioSamples:number }
    trimmedFrames:number
    requiresIndependentSpeechProof:boolean
  }
  peakVRAMBytes:number
  peakAdditionalSystemCommitBytes:number
  latentParity:{
    state:string
    baselineSha:string
    candidateSha:string
    exactTensorEquality:boolean
    requiresIndependentVisualAudioQA:boolean
    video:{ exactTensorEquality:boolean;maxAbsoluteDelta?:number;rmse?:number }
    audio:{ exactTensorEquality:boolean;maxAbsoluteDelta?:number;rmse?:number }
  }
}
async function checked(path:string,maxBytes:number):Promise<Buffer>{
  const st=await lstat(path)
  if(!st.isFile()||st.isSymbolicLink()||st.size>maxBytes||!same(await realpath(path),path))throw Error('Archivo de calificacion NG no autorizado.')
  return await readFile(path)
}
function digest(x:unknown):x is string{return typeof x==='string'&&hex.test(x)}
function equalHash(a:unknown,b:unknown){return digest(a)&&digest(b)&&a===b}
function positive(x:unknown):x is number{return typeof x==='number'&&Number.isSafeInteger(x)&&x>0}
function integer(x:unknown):x is number{return typeof x==='number'&&Number.isSafeInteger(x)&&x>=0}
export function parseSplitMarker(raw:unknown,requestId:string,explicitQualification:boolean):SplitMarker|undefined{
  if(!explicitQualification)return undefined
  if(!raw||typeof raw!=='object')throw Error('Marcador de calificacion no valido.')
  const m=raw as SplitMarker
  if(m.requestId!==requestId)return undefined
  if(m.version!==1||m.purpose!=='split-memory-proof-only'||!uuid.test(m.jobId)||!uuid.test(m.qualificationId)||!uuid.test(m.baselineProofId)||!key.test(m.baselineFourthKey)||
  ![m.requestId,m.requestSha,m.sourceReceiptSha,m.sourceGraphSha,m.assetProofSha,m.profileSha,
    m.baselineProofSha,m.baselineExactMasterSha,m.baselineLatentSha].every(digest)||
  !m.fileHashes||Object.keys(m.fileHashes).length!==files.length||!files.every(f=>digest(m.fileHashes[f])))throw Error('Marcador de calificacion incompleto.')
  return m
}
export async function readNgSplit4Maintenance(path:string,requestId:string,explicitQualification:boolean):Promise<SplitMarker|undefined>{
  if(!explicitQualification)return undefined // ordinary review/render never even reads marker
  const st=await lstat(path).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return undefined;throw e})
  if(!st)return undefined
  return parseSplitMarker(JSON.parse((await checked(path,8192)).toString('utf8')),requestId,explicitQualification)
}
export function validateSplitCandidate(c:Candidate,m:SplitMarker,previous:readonly Witness[]):void{
  if(c.state!=='split4-candidate'||c.verifiedMaster!==false||c.requiresIndependentQA!==true||!equalHash(c.profileSha,m.profileSha)||!equalHash(c.assetProofSha,m.assetProofSha)||!equalHash(c.sourceReceiptSha,m.sourceReceiptSha)||!equalHash(c.sourceGraphSha,m.sourceGraphSha)||!equalHash(c.baselineSamePromptSeedLatentSha,m.baselineLatentSha)||!digest(c.newFourthLatentSha)||!digest(c.rawMasterSha)||!digest(c.exactMasterSha))throw Error('Identidad de prueba distinta o no verificable.')
  if(c.witnesses?.length!==4||previous.length!==3||c.witnesses.some((w,i)=>w.index!==i||!key.test(w.upstreamKey)||!digest(w.latentSha256)||!positive(w.bytes)||w.bytes>128*2**20||![107,124].includes(w.sampledFrames)||i<3&&(w.upstreamKey!==previous[i]?.upstreamKey||w.latentSha256!==previous[i]?.latentSha256||w.bytes!==previous[i]?.bytes)))throw Error('Prefijo AV conservado incorrecto.')
  const w=c.witnesses[3]
  if(!w)throw Error('Falta la cuarta toma.')
  if(w.tensorVerified!==true||w.upstreamKey!==m.baselineFourthKey||w.latentSha256!==c.newFourthLatentSha)throw Error('Cuarta parte sin sello tensorial.')
  const b=c.packet?.binding
  if(!digest(c.packet?.sha256)||!positive(c.packet.bytes)||c.packet.bytes>512*2**20||!b||b.profileSha!==m.profileSha||b.assetProofSha!==m.assetProofSha||!digest(b.graphSha)||b.index!==3||b.upstreamKey!==m.baselineFourthKey||b.previousLatentSha!==previous[2]?.latentSha256||b.sampledFrames!==w.sampledFrames)throw Error('Acondicionamiento no corresponde al mismo plano.')
  const p=c.latentParity
  if(p?.state!=='native-latent-parity'||!equalHash(p.baselineSha,m.baselineLatentSha)||!equalHash(p.candidateSha,c.newFourthLatentSha)||p.requiresIndependentVisualAudioQA!==true||typeof p.exactTensorEquality!=='boolean'||p.exactTensorEquality!==(p.video?.exactTensorEquality===true&&p.audio?.exactTensorEquality===true)||p.exactTensorEquality&&[p.video,p.audio].some(x=>x.maxAbsoluteDelta!==0||x.rmse!==0))throw Error('Falta comparacion audiovisual latente independiente.')
  const t=c.trimmed;if(t?.before?.videoFrames!==396||t.before.audioSamples!==528000||t.after?.videoFrames!==384||t.after.audioSamples!==512000||t.trimmedFrames!==12||t.requiresIndependentSpeechProof!==true)throw Error('Geometria exacta de salida no verificada.')
  const kinds=['encoder','sampler','collector'],pids=new Set<number>()
  if(c.phases?.length!==3)throw Error('Faltan etapas independientes.')
  for(const [i,f] of c.phases.entries()){
    if(f.kind!==kinds[i]||f.ownedChild!==true||f.exitConfirmed!==true||!f.exit||!positive(f.pid)||pids.has(f.pid)||!positive(f.startedAt)||!positive(f.completedAt)||!positive(f.exitedAt)||f.startedAt>=f.completedAt||f.completedAt>f.exitedAt||i>0&&(c.phases[i-1]?.exitedAt??Infinity)>=f.startedAt||!equalHash(f.profileSha,m.profileSha)||!equalHash(f.modelManifestSha,m.assetProofSha)||!digest(f.graphSha)||!digest(f.receiptSha)||f.diffusionLoaded!==(i===1)||f.textEncoderLoaded!==(i===0)||f.vaeLoaded!==(i!==1)||f.samplerCycles!==(i===1?1:0))throw Error('La etapa no fue aislada de los otros modelos.')
    pids.add(f.pid);const s=f.telemetry
    if(!Array.isArray(s)||s.length<2||s.length>10000||s.some((x,j)=>!positive(x.at)||!integer(x.gpuUsedBytes)||!positive(x.gpuTotalBytes)||x.gpuUsedBytes>x.gpuTotalBytes||x.gpuTotalBytes!==s[0]?.gpuTotalBytes||x.gpuTotalBytes<12*GIB||!positive(x.systemCommitBytes)||!integer(x.availableRAMBytes)||x.availableRAMBytes<4*GIB||j>0&&x.at<(s[j-1]?.at??Infinity)))throw Error('Telemetria ausente o insegura.')
    const first=s[0],last=s.at(-1)
    if(!first||!last||first.at>f.startedAt||last.at<f.exitedAt||f.peakVRAMBytes!==Math.max(...s.map(x=>x.gpuUsedBytes))||f.peakAdditionalSystemCommitBytes!==Math.max(...s.map(x=>x.systemCommitBytes))-first.systemCommitBytes||f.minAvailableRAMBytes!==Math.min(...s.map(x=>x.availableRAMBytes)))throw Error('Picos de memoria sin respaldo.')
  }
  if(c.peakVRAMBytes!==Math.max(...c.phases.map(f=>f.peakVRAMBytes))||c.peakAdditionalSystemCommitBytes!==Math.max(...c.phases.map(f=>f.peakAdditionalSystemCommitBytes)))throw Error('Pico agregado incorrecto.')
}
async function run(root:string,worker:string,request:string,python:string,m:SplitMarker,signal:AbortSignal):Promise<Candidate>{
  signal.throwIfAborted()
  return await new Promise((resolveRun,reject)=>{
    const child=spawn(process.execPath,[worker,request,python],{ cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe','ipc'],env:{ ...process.env,PHOENIX_NG_GPU_LEASE:'held-by-phoenix',PHOENIX_NG_SPLIT4_QUALIFIED:'host-opt-in',PHOENIX_NG_SPLIT4_REQUEST_SHA:m.requestSha,PHOENIX_NG_SPLIT4_ASSET_PROOF_SHA:m.assetProofSha,PHOENIX_NG_SPLIT4_BASELINE_LATENT_SHA:m.baselineLatentSha } })
    let stdout='',stderr='';child.stdout?.on('data',(b:Buffer)=>{stdout=(stdout+b.toString()).slice(-2_000_000)});child.stderr?.on('data',(b:Buffer)=>{stderr=(stderr+b.toString()).slice(-2048)})
    const stop=()=>{if(child.connected)child.send({ type:'abort' },()=>{})};signal.addEventListener('abort',stop,{ once:true });if(signal.aborted)stop()
    child.once('error',(e)=>{signal.removeEventListener('abort',stop);reject(e)})
    child.once('close',(code)=>{signal.removeEventListener('abort',stop);if(signal.aborted){reject(signal.reason??Error('Cancelado'));return}if(code!==0){reject(Error('Calificacion de memoria NG no concluyo. '+stderr));return}try{resolveRun(JSON.parse(stdout.trim().split(/\r?\n/u).at(-1)??'') as Candidate)}catch(e){reject(e)}})
  })
}
export async function qualifySplitNgNative4(input:{
  root:string
  python:string
  requestFolder:string
  requestId:string
  marker:SplitMarker
  explicitQualification:true
  idleVerified:true
  originalMaster:string
},local:LocalModelRuntimeManager,signal:AbortSignal):Promise<{ master:string;finishWarning:string }>{
  const { root,python,requestFolder,marker:m,originalMaster }=input
  if(input.explicitQualification!==true||input.idleVerified!==true||!local.withImageGpuTurn||!isAbsolute(python)||!parseSplitMarker(m,input.requestId,true))throw Error('Calificacion explicita y relevo exclusivo requeridos.')
  const job=join(root,'jobs',m.jobId),source=join(job,'output'),plugin=join(root,'comfy','custom_nodes','PHOENIX-NG-Split')
  if(!same(resolve(job),await realpath(job))||!same(dirname(originalMaster),source)||!same(resolve(requestFolder),await realpath(requestFolder))||!same(requestFolder,join(root,'host-requests',m.requestId)))throw Error('Proyecto no corresponde a la calificacion.')
  for(const f of files){const path=join(f.endsWith('.mjs')||f==='compare-av-latents.py'?root:plugin,f);if(!equalHash(sha(await checked(path,2*1024*1024)),m.fileHashes[f]))throw Error('Version de la calificacion cambio.')}
  const request=join(job,'retake4-request.json'),worker=join(root,'ng-split4-worker.mjs');const rb=await checked(request,65536)
  if(!equalHash(sha(rb),m.requestSha)||!equalHash(sha(await checked(join(job,'receipt.json'),65536)),m.sourceReceiptSha)||!equalHash(sha(await checked(join(root,'model-assets-sha256-v1.json'),65536)),m.assetProofSha))throw Error('Vinculo con fuente original cambio.')
  const req=JSON.parse(rb.toString('utf8')) as { jobId:string;graphSha:string;receiptSha:string;profileSha:string;assetProofSha:string;correctedKeys:string[];witnesses:Witness[];originalExactMasterSha:string }
  if(req.jobId!==m.jobId||req.graphSha!==m.sourceGraphSha||req.receiptSha!==m.sourceReceiptSha||req.profileSha!==m.profileSha||req.assetProofSha!==m.assetProofSha||req.correctedKeys?.[3]!==m.baselineFourthKey||req.witnesses?.length!==4||!equalHash(sha(await checked(originalMaster,128*2**20)),req.originalExactMasterSha))throw Error('Pedido original distinto.')
  const proof=await checked(join(job,'retake-proof-'+m.baselineProofId,'retake-candidate.json'),2*1024*1024)
  if(!equalHash(sha(proof),m.baselineProofSha))throw Error('Prueba de retoma original cambio.')
  const baseline=JSON.parse(proof.toString('utf8')) as { state:string;sourceReceiptSha:string;sourceGraphSha:string;profileSha:string;assetProofSha:string;newFourthKey:string;newFourthLatentSha:string;exactMasterSha:string;exactMaster:string;rawMasterSha:string;rawMaster:string;sampledNativeParts:number[];prefixLatentsReused:number }
  if(baseline.state!=='retake4-stream-candidate'||baseline.sourceReceiptSha!==m.sourceReceiptSha||baseline.sourceGraphSha!==m.sourceGraphSha||baseline.profileSha!==m.profileSha||baseline.assetProofSha!==m.assetProofSha||baseline.newFourthKey!==m.baselineFourthKey||baseline.newFourthLatentSha!==m.baselineLatentSha||baseline.exactMasterSha!==m.baselineExactMasterSha||baseline.prefixLatentsReused!==3||baseline.sampledNativeParts?.length!==1||baseline.sampledNativeParts[0]!==4||!same(dirname(baseline.exactMaster),source)||!same(dirname(baseline.rawMaster),source)||!equalHash(sha(await checked(baseline.exactMaster,128*2**20)),m.baselineExactMasterSha)||!equalHash(sha(await checked(baseline.rawMaster,128*2**20)),baseline.rawMasterSha)||!equalHash(sha(await checked(join(source,'h3-director-resume',m.baselineFourthKey+'.pt'),128*2**20)),m.baselineLatentSha))throw Error('La retoma base no coincide con la prueba fijada.')
  const previous=req.witnesses.slice(0,3),proofPath=join(requestFolder,'split4-candidate-'+m.qualificationId+'.json'),attempt=join(requestFolder,'split4-attempt-'+m.qualificationId+'.json')
  const validateFiles=async(c:Candidate)=>{validateSplitCandidate(c,m,previous);const out=dirname(c.exactMaster),sandbox=dirname(out);if(!same(dirname(sandbox),job)||!/^split-proof-[a-f0-9-]{36}$/u.test(basename(sandbox))||basename(out)!=='output'||!same(dirname(c.rawMaster),out)||!basename(c.rawMaster).startsWith('split-proof-')||!basename(c.exactMaster).startsWith('exact-split-')||!equalHash(sha(await checked(c.rawMaster,128*2**20)),c.rawMasterSha)||!equalHash(sha(await checked(c.exactMaster,128*2**20)),c.exactMasterSha))throw Error('Salida fuera de la prueba aislada.');for(const f of c.phases)if(!equalHash(sha(await checked(join(sandbox,f.kind,'phase-receipt.json'),2*1024*1024)),f.receiptSha))throw Error('Recibo de etapa alterado.');for(const w of c.witnesses)if(!equalHash(sha(await checked(join(out,'h3-director-resume',w.upstreamKey+'.pt'),128*2**20)),w.latentSha256))throw Error('Cache de prueba alterado.')}
  const summary=(c:Candidate)=>({ master:c.exactMaster,finishWarning:'Prueba aislada de memoria: encoder, DiT y montaje ejecutados por separado. '+(c.latentParity.exactTensorEquality?'Paridad tensorial exacta con la retoma base. ':'El latente nuevo difiere de la retoma base; requiere comparacion independiente. ')+'Candidato conservado, no es entrega aprobada. No autoriza escalar a 24 segundos.' })
  const present=await lstat(proofPath).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return undefined;throw e})
  if(present){const c=JSON.parse((await checked(proofPath,2*1024*1024)).toString('utf8')) as Candidate;await validateFiles(c);return summary(c)}
  const attempted=await lstat(attempt).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return undefined;throw e})
  if(attempted)throw Error('La calificacion ya se intento. Se conserva el diagnostico; no se repite automaticamente.')
  // One attempt per explicit marker even if a partial stage fails. A new marker is a new deliberate qualification, not automatic retry.
  return await local.withImageGpuTurn(async()=>{signal.throwIfAborted();if(freemem()<8*GIB)throw Error('Memoria fisica insuficiente para calificar sin riesgo.');await writeFile(attempt,JSON.stringify({ requestId:m.requestId,qualificationId:m.qualificationId,at:Date.now() }),{ flag:'wx',signal });const c=await run(root,worker,request,python,m,signal);await validateFiles(c);await writeFile(proofPath,JSON.stringify(c),{ flag:'wx',signal });return summary(c)},signal)
}
