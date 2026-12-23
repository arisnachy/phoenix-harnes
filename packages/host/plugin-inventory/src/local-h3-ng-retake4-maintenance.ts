import { readdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { LocalModelRuntimeManager } from './local-model/manager.js'
import { checked,hex,same,sha,runMaintenance,verifyMaintenanceMedia,verifyMaintenanceAudio,readMaintenanceMarker,readMaintenanceCandidate,type MaintenanceMarker,type MaintenanceMedia } from './local-h3-ng-maintenance-common.js'
interface RetakeMaintenance extends MaintenanceMarker {
  readonly streamNodeSha:string
}
interface RetakeCandidate extends MaintenanceMedia {
  sourceGraphSha?:string
  originalMastersPreserved?:readonly { path:string;sha:string }[]
  state:'retake4-stream-candidate'
  sourceReceiptSha:string
  prefixLatentsReused:3
  sampledNativeParts:readonly number[]
  newFourthKey:string
  newFourthLatentSha:string
  oldFourthLatentSha:string
  retainedLatentIdentityVerified:boolean
  verifiedMaster:false
  requiresIndependentQA:true
  durationSeconds:16
  rawFrames:396
  exactFrames:384
  collector:'NGCollectVideo'
}
/** Separate host-only maintenance marker. Never derived from model parameters. */
export async function readNgRetake4Maintenance(marker:string,requestId:string):Promise<RetakeMaintenance|undefined>{
  return await readMaintenanceMarker(marker,requestId,true) as RetakeMaintenance|undefined
}
/** Review the exact delivered retake, without a live marker, sampler or GPU
 * lease. The proof must bind it to the same original receipt and graph. */
export async function resolveNgSavedRetakeCandidate(input:{
  requestFolder:string
  originalMaster:string
  originalRawMaster:string
  candidateSha:string
  graphSha:string
},signal:AbortSignal):Promise<RetakeCandidate|undefined>{
  if(!hex.test(input.candidateSha)||!hex.test(input.graphSha))return undefined
  const job=dirname(dirname(input.originalMaster)),originalReceiptSha=sha(await checked(join(job,'receipt.json'),65536))
  const names=(await readdir(input.requestFolder)).filter(n=>/^retake4-candidate-[a-f0-9]{64}\.json$/u.test(n))
  if(names.length>64)throw Error('Demasiados recibos de retoma; no se puede determinar el candidato exacto.')
  const hits:RetakeCandidate[]=[]
  for(const name of names){
    signal.throwIfAborted()
    const proof=JSON.parse((await checked(join(input.requestFolder,name),2*1024*1024)).toString('utf8')) as { candidate?:RetakeCandidate;requiresVisualQA?:true }
    const candidate=proof.candidate
    if(!candidate||candidate.exactMasterSha!==input.candidateSha)continue
    if(proof.requiresVisualQA!==true||candidate.sourceGraphSha!==input.graphSha
      ||!Array.isArray(candidate.originalMastersPreserved)||candidate.originalMastersPreserved.length!==2)
      throw Error('La retoma no conserva prueba del original y su geometria de cortes.')
    await validateCandidate(candidate,job,originalReceiptSha,signal)
    for(const original of [input.originalMaster,input.originalRawMaster]){
      const entry=candidate.originalMastersPreserved.find(x=>same(x.path,original))
      if(!entry||entry.sha!==sha(await checked(original,128*1024*1024)))
        throw Error('El original de la retoma cambio; no se puede revisar esta rama.')
    }
    hits.push(candidate)
  }
  if(hits.length>1)throw Error('Mas de un recibo coincide con el candidato; no se elige uno a ciegas.')
  return hits[0]
}
async function validateCandidate(c:RetakeCandidate,job:string,originalReceiptSha:string,signal:AbortSignal):Promise<void>{
  signal.throwIfAborted()
  if(c.state!=='retake4-stream-candidate'||c.sourceReceiptSha!==originalReceiptSha||c.retainedLatentIdentityVerified!==true
    ||c.prefixLatentsReused!==3||!Array.isArray(c.sampledNativeParts)||c.sampledNativeParts.length!==1||c.sampledNativeParts[0]!==4
    ||!(/^[a-f0-9]{32}$/.test(c.newFourthKey))||!hex.test(c.newFourthLatentSha)||!hex.test(c.oldFourthLatentSha)
    ||c.newFourthLatentSha===c.oldFourthLatentSha
    ||c.verifiedMaster!==false||c.requiresIndependentQA!==true||c.durationSeconds!==16||c.rawFrames!==396||c.exactFrames!==384||c.collector!=='NGCollectVideo')
    throw Error('Falta prueba exacta de cache NG.')
  await verifyMaintenanceMedia(c,job,'retake')
}
/** Internal host route only. Caller first proves chat/ASR are idle and the
 * maintenance marker binds the existing saved request. GPU release/restore is
 * performed by the actual model manager, never by a loose environment token. */
export async function qualifyRetakeNgNative4(input:{
  root:string
  python:string
  marker:RetakeMaintenance
  requestFolder:string
  originalMaster:string
  expectedDialogue:string
  language:string
},local:LocalModelRuntimeManager,signal:AbortSignal):Promise<{ master:string;finishWarning:string }>{
  const { root,python,marker,requestFolder,originalMaster,expectedDialogue,language }=input
  if(!local.withImageGpuTurn||!isAbsolute(python))throw Error('Falta el relevo de GPU del Host.')
  const job=join(root,'jobs',marker.jobId)
  if(!same(resolve(job),await realpath(job))||!same(dirname(originalMaster),join(job,'output')))throw Error('Mantenimiento no corresponde al proyecto guardado.')
  const worker=join(root,'ng-retake4-worker.mjs'),request=join(job,'retake4-request.json')
  const plugin=join(root,'comfy','custom_nodes','PHOENIX-NG-Streaming'),retake=join(root,'comfy','custom_nodes','PHOENIX-NG-Retake4')
  for(const [path,digest] of [[worker,marker.workerSha],[join(retake,'__init__.py'),marker.nodeSha],[join(plugin,'__init__.py'),marker.streamNodeSha],[join(plugin,'stream_graph.py'),marker.graphSha],
    [join(root,'model-assets-sha256-v1.json'),marker.assetProofSha],[request,marker.requestSha]] as const){
    if(sha(await checked(path,2*1024*1024))!==digest)throw Error('Calificacion de streaming NG no validada.')
  }
  const originalReceiptSha=sha(await checked(join(job,'receipt.json'),65536))
  const proofPath=join(requestFolder,'retake4-candidate-'+marker.requestSha+'.json')
  const summary=(candidate:RetakeCandidate,voice:boolean|'review')=>({ master:candidate.exactMaster,finishWarning:'Se conservaron los tres latentes originales y solo se remuestreo la ultima parte nativa. '
    +(voice===true?'Dialogo corroborado en la nueva candidata. ':'Revision de audio pendiente. ')
    +'Candidato conservado: no es entrega aprobada. Falta revision visual, continuidad y calidad final.' })
  const prior=await readMaintenanceCandidate<RetakeCandidate>(proofPath,
    candidate=>validateCandidate(candidate,job,originalReceiptSha,signal))
  if(prior)return summary(prior.candidate,prior.voice)
  // This is the same manager-owned reservation used for ordinary native H3.
  // Keep the lease until the child has exited and optional CPU ASR completed;
  // manager restores Qwen in its finally path on success, error, or abort.
  return await local.withImageGpuTurn(async()=>{
    const candidate=await runMaintenance<RetakeCandidate>(root,worker,request,python,marker,'RETAKE4','Correccion selectiva NG no termino. ',signal)
    await validateCandidate(candidate,job,originalReceiptSha,signal)
    const voice=await verifyMaintenanceAudio(candidate,expectedDialogue,language,signal)
    await writeFile(proofPath,JSON.stringify({ candidate,voice,requiresVisualQA:true }),{ flag:'wx',signal })
    return summary(candidate,voice)
  },signal)
}
