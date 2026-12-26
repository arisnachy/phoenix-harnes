/** Owner-local, one-shot qualification. Never accepts a candidate for production. */
import { createHash } from 'node:crypto'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createH3ReceiptStore } from './local-h3-receipts.js'
import type { LocalModelRuntimeManager } from './local-model/manager.js'

const sha=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex')
const digest=/^[a-f0-9]{64}$/u
const key=/^[a-z0-9][a-z0-9_-]{0,79}$/u
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u
const same=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b
const missing=(error:unknown)=>(error as NodeJS.ErrnoException)?.code==='ENOENT'
const scope='protected-audio-qualification-only' as const

export interface ProtectedQualificationWorker {
  fingerprintNikoRuntime(path:string,signal:AbortSignal,profile:string):Promise<string>
  fingerprintNikoProtectedRuntime(path:string,signal:AbortSignal):Promise<{ baseRuntimeSha:string;runtimeSha:string }>
  verifyNikoProtectedNodePack(path:string,signal:AbortSignal):Promise<string>
  nikoProtectedGraphPolicySha(speakerRef:boolean,openingGuide:boolean):string
  validateNikoProtectedQualificationInput(input:Record<string,unknown>):unknown
  renderNikoProtectedQualificationCandidate(input:Record<string,unknown>):Promise<{
    attemptId:string
    status:string
    scope:string
    video:{ sha:string }
  }>
}
type Marker={ version:1;mode:'owner-authorized-protected-audio-qualification';requestId:string;requestSha:string }
type Request={
  version:1
  scope:typeof scope
  requestId:string
  episodeId:string
  planRevisionSha:string
  ordinal:number
  acceptedPrefix:string[]
  variantName:string
  runtimeSha:string
  prompt:string
  seed:number
  voiceStartFrame:number
  ambience:'verified-source'
  groupSha:string
  speakerSha:string
  openingGuideSha:string
  voiceGuideSha:string
  timelineSha:string
  ambientSourceSha:string
  preflightSha:string
}
type Dependencies={
  mediaRoot:string
  markerPath:string
  selection:{ baseDir:string;baseRuntimeSha:string;modelSha:string }
  worker:ProtectedQualificationWorker
  local:Pick<LocalModelRuntimeManager,'withImageGpuTurn'>
  idle:()=>Promise<boolean>
  signal:AbortSignal
}
export type ProtectedMaintenanceResult='absent'|'busy'|'already-attempted'|'candidate'

async function plainDirectory(path:string):Promise<string>{
  const stat=await lstat(path)
  if(!stat.isDirectory()||stat.isSymbolicLink()||!same(await realpath(path),path))throw Error('Unsafe protected qualification directory')
  return path
}
async function checked(path:string,max:number,signal:AbortSignal,expected?:string):Promise<Buffer>{
  signal.throwIfAborted()
  const stat=await lstat(path)
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<1||stat.size>max||!same(await realpath(path),path))
    throw Error('Invalid protected qualification artifact')
  const data=await readFile(path,{ signal })
  if(data.length!==stat.size||(expected!==undefined&&sha(data)!==expected))throw Error('Changed protected qualification artifact')
  return data
}
function parseMarker(raw:unknown):Marker{
  const value=raw as Marker
  if(!value||value.version!==1||value.mode!=='owner-authorized-protected-audio-qualification'
    ||typeof value.requestId!=='string'||!uuid.test(value.requestId)||typeof value.requestSha!=='string'||!digest.test(value.requestSha))
    throw Error('Invalid owner protected qualification marker')
  return value
}
function parseRequest(raw:unknown,marker:Marker):Request{
  const value=raw as Request
  if(!value||value.version!==1||value.scope!==scope||value.requestId!==marker.requestId
    ||typeof value.episodeId!=='string'||!key.test(value.episodeId)||typeof value.variantName!=='string'||!key.test(value.variantName)
    ||typeof value.prompt!=='string'||!value.prompt.trim()||value.prompt.length>32768
    ||!Number.isSafeInteger(value.seed)||value.seed<0
    ||!Number.isInteger(value.ordinal)||value.ordinal<2||value.ordinal>240||!Array.isArray(value.acceptedPrefix)
    ||value.acceptedPrefix.length!==value.ordinal-1||!Number.isInteger(value.voiceStartFrame)
    ||value.voiceStartFrame<0||value.voiceStartFrame>=158
    ||value.ambience!=='verified-source'||![value.planRevisionSha,value.runtimeSha,value.groupSha,value.speakerSha,value.openingGuideSha,
    value.voiceGuideSha,value.timelineSha,value.ambientSourceSha,value.preflightSha,...value.acceptedPrefix]
    .every(v=>typeof v==='string'&&digest.test(v)))throw Error('Invalid protected qualification request')
  return value
}

/** The marker is owner-local, never a language-model tool input. Before any GPU
 * reservation verify immutable request, actual accepted ledger and variant. The
 * worker is intentionally limited to a non-production archive with one claim. */
export async function runNikoProtectedMaintenance(dep:Dependencies):Promise<ProtectedMaintenanceResult>{
  const { signal,worker,local,selection }=dep
  const markerBytes=await checked(dep.markerPath,4096,signal).catch((e:unknown)=>{if(missing(e))return undefined;throw e})
  if(markerBytes===undefined)return 'absent'
  const marker=parseMarker(JSON.parse(markerBytes.toString('utf8')))
  const root=await realpath(dep.mediaRoot),archive=await plainDirectory(join(root,'protected-audio-qualification-v1'))
  const requests=await plainDirectory(join(archive,'requests')),folder=await plainDirectory(join(requests,marker.requestId))
  const claim=join(folder,'attempt-claimed.json')
  if(await lstat(claim).catch((e:unknown)=>{if(missing(e))return undefined;throw e}))return 'already-attempted'
  if(!await dep.idle())return 'busy'
  if(!local.withImageGpuTurn)throw Error('Protected qualification requires managed exclusive GPU lease')
  const requestPath=join(folder,'request.json')
  const request=parseRequest(JSON.parse((await checked(requestPath,65536,signal,marker.requestSha)).toString('utf8')),marker)
  const episode=await plainDirectory(join(await plainDirectory(join(root,'phoenix-niko-production-v1')),request.episodeId))
  const store=createH3ReceiptStore(episode)
  const verifyPrefix=async()=>{
    let previous:string|undefined
    for(let i=0;i<request.acceptedPrefix.length;i++){
      const receipt=await store.accepted(request.planRevisionSha,i+1)
      if(!receipt||receipt.acceptanceSha!==request.acceptedPrefix[i]
        ||receipt.candidate.parent?.acceptanceSha!==previous)throw Error('Changed approved prefix')
      previous=receipt.acceptanceSha
    }
    if(await store.accepted(request.planRevisionSha,request.ordinal))throw Error('Protected qualification target is already accepted')
  }
  await verifyPrefix()
  const image=(name:string,hash:string)=>checked(join(folder,name),24*1024*1024,signal,hash)
  const group=await image('cast-group.png',request.groupSha),speaker=await image('speaker.png',request.speakerSha)
  const openingGuide=await image('opening-guide.png',request.openingGuideSha)
  const voiceGuide={ wav:await checked(join(folder,'voice-guide.wav'),640000,signal,request.voiceGuideSha),sha:request.voiceGuideSha }
  const protectedAudio={ wav:await checked(join(folder,'timeline.wav'),2_000_000,signal,request.timelineSha),sha:request.timelineSha,
    voiceGuideSha:request.voiceGuideSha,voiceStartFrame:request.voiceStartFrame,ambience:request.ambience,
    ambientWav:await checked(join(folder,'ambient.wav'),2_000_000,signal,request.ambientSourceSha),ambientSourceSha:request.ambientSourceSha,
    preflight:await checked(join(folder,'preflight.json'),65536,signal,request.preflightSha),preflightSha:request.preflightSha }
  const base=await realpath(selection.baseDir),variant=await plainDirectory(join(dirname(base),request.variantName))
  if(same(base,variant)||!digest.test(selection.baseRuntimeSha)||!digest.test(selection.modelSha)
    ||await worker.fingerprintNikoRuntime(base,signal,'original-anyflow4')!==selection.baseRuntimeSha)throw Error('Changed base runtime')
  const fingerprint=await worker.fingerprintNikoProtectedRuntime(variant,signal)
  await worker.verifyNikoProtectedNodePack(variant,signal)
  if(fingerprint.baseRuntimeSha!==selection.baseRuntimeSha||fingerprint.runtimeSha!==request.runtimeSha
    ||fingerprint.runtimeSha===fingerprint.baseRuntimeSha)throw Error('Changed protected runtime variant')
  const runtime={ scope,approved:false,mode:'pinned22',profile:'original-anyflow4',actorVoiceTrial:true,
    nikoCommit:'a3dcceab0329ca7afcd6d2eb9ea3dcfeeeea3d76',modelSha:selection.modelSha,...fingerprint,
    graphPolicySha:worker.nikoProtectedGraphPolicySha(true,true) }
  worker.validateNikoProtectedQualificationInput({ runtime,voiceGuide,protectedAudio,speakerRef:true,openingGuide:true })
  if(!await dep.idle())return 'busy'
  return await local.withImageGpuTurn(async()=>{
    signal.throwIfAborted()
    if(!await dep.idle())return 'busy' as const
    await checked(dep.markerPath,4096,signal,sha(markerBytes))
    await checked(requestPath,65536,signal,marker.requestSha)
    await verifyPrefix()
    try{await writeFile(claim,JSON.stringify({ requestId:marker.requestId,requestSha:marker.requestSha,at:Date.now() }),{ flag:'wx',signal })}
    catch(e:unknown){if((e as NodeJS.ErrnoException)?.code==='EEXIST')return 'already-attempted' as const;throw e}
    try{
      const receipt=await worker.renderNikoProtectedQualificationCandidate({ mediaRoot:root,comfyDir:variant,attemptRoot:archive,
        attemptId:request.requestId,episodeId:request.episodeId,shotId:'shot-'+request.ordinal,planRevisionSha:request.planRevisionSha,
        prompt:request.prompt,seed:request.seed,group,speaker,openingGuide,runtime,signal,voiceGuide,protectedAudio })
      if(receipt.scope!==scope||receipt.status!=='candidate'||receipt.attemptId!==request.requestId||!digest.test(receipt.video?.sha))
        throw Error('Invalid protected qualification result')
      const attempt=await plainDirectory(join(archive,request.requestId))
      const proofBytes=await checked(join(attempt,'protected-audio-proof.json'),128*1024,signal)
      const proof=JSON.parse(proofBytes.toString('utf8')) as { scope?:string;productionApproved?:boolean;videoSha?:string }
      if(proof.scope!=='qualification-only'||proof.productionApproved!==false||proof.videoSha!==receipt.video.sha)
        throw Error('Missing independent protected audio proof')
      await verifyPrefix()
      await writeFile(join(folder,'result.json'),JSON.stringify({ scope:'qualification-only',productionApproved:false,
        requestSha:marker.requestSha,proofSha:sha(proofBytes),candidate:receipt }),{ flag:'wx',signal })
      return 'candidate' as const
    }catch(error:unknown){
      await writeFile(join(folder,'failure.json'),JSON.stringify({ scope:'qualification-only',productionApproved:false,
        requestSha:marker.requestSha,reason:signal.aborted?'cancelled':'qualification-failed' }),{ flag:'wx' }).catch(()=>{})
      throw error
    }
  },signal)
}
