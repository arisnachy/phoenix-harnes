import { realpath, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { LocalModelRuntimeManager } from './local-model/manager.js'
import { checked,same,sha,runMaintenance,verifyMaintenanceMedia,verifyMaintenanceAudio,readMaintenanceMarker,readMaintenanceCandidate,type MaintenanceMarker,type MaintenanceMedia } from './local-h3-ng-maintenance-common.js'
type StreamMaintenance=MaintenanceMarker
interface StreamCandidate extends MaintenanceMedia {
  state:'stream16-candidate'
  sourceReceiptSha:string
  retainedLatentIdentityVerified:boolean
  verifiedMaster:false
  requiresIndependentQA:true
  durationSeconds:16
  rawFrames:396
  exactFrames:384
  collector:'NGCollectVideo'
}
/** Separate host-only maintenance marker. Never derived from model parameters. */
export async function readNgStream16Maintenance(marker:string,requestId:string):Promise<StreamMaintenance|undefined>{
  return await readMaintenanceMarker(marker,requestId)
}
async function validateCandidate(c:StreamCandidate,job:string,originalReceiptSha:string,signal:AbortSignal):Promise<void>{
  signal.throwIfAborted()
  if(c.state!=='stream16-candidate'||c.sourceReceiptSha!==originalReceiptSha||c.retainedLatentIdentityVerified!==true
    ||c.verifiedMaster!==false||c.requiresIndependentQA!==true||c.durationSeconds!==16||c.rawFrames!==396||c.exactFrames!==384||c.collector!=='NGCollectVideo')
    throw Error('Falta prueba exacta de cache NG.')
  await verifyMaintenanceMedia(c,job,'stream')
}
/** Internal host route only. Caller first proves chat/ASR are idle and the
 * maintenance marker binds the existing saved request. GPU release/restore is
 * performed by the actual model manager, never by a loose environment token. */
export async function qualifyCachedNgStream16(input:{
  root:string
  python:string
  marker:StreamMaintenance
  requestFolder:string
  originalMaster:string
  expectedDialogue:string
  language:string
},local:LocalModelRuntimeManager,signal:AbortSignal):Promise<{ master:string;finishWarning:string }>{
  const { root,python,marker,requestFolder,originalMaster,expectedDialogue,language }=input
  if(!local.withImageGpuTurn||!isAbsolute(python))throw Error('Falta el relevo de GPU del Host.')
  const job=join(root,'jobs',marker.jobId)
  if(!same(resolve(job),await realpath(job))||!same(dirname(originalMaster),join(job,'output')))throw Error('Mantenimiento no corresponde al proyecto guardado.')
  const worker=join(root,'ng-stream16-cache-worker.mjs'),request=join(job,'stream16-request.json')
  const plugin=join(root,'comfy','custom_nodes','PHOENIX-NG-Streaming')
  for(const [path,digest] of [[worker,marker.workerSha],[join(plugin,'__init__.py'),marker.nodeSha],[join(plugin,'stream_graph.py'),marker.graphSha],
    [join(root,'model-assets-sha256-v1.json'),marker.assetProofSha],[request,marker.requestSha]] as const){
    if(sha(await checked(path,2*1024*1024))!==digest)throw Error('Calificacion de streaming NG no validada.')
  }
  const originalReceiptSha=sha(await checked(join(job,'receipt.json'),65536))
  const proofPath=join(requestFolder,'stream16-candidate-'+marker.requestSha+'.json')
  const summary=(candidate:StreamCandidate,voice:boolean|'review')=>({ master:candidate.exactMaster,finishWarning:'Recodificacion continua de las cuatro partes AV conservadas, sin muestreo nuevo. '
    +(voice===true?'Dialogo corroborado en la recodificacion. ':'Revision de audio pendiente. ')
    +'Candidato conservado: no es entrega aprobada. Falta revision visual, continuidad y calidad final.' })
  const prior=await readMaintenanceCandidate<StreamCandidate>(proofPath,
    candidate=>validateCandidate(candidate,job,originalReceiptSha,signal))
  if(prior)return summary(prior.candidate,prior.voice)
  // This is the same manager-owned reservation used for ordinary native H3.
  // Keep the lease until the child has exited and optional CPU ASR completed;
  // manager restores Qwen in its finally path on success, error, or abort.
  return await local.withImageGpuTurn(async()=>{
    const candidate=await runMaintenance<StreamCandidate>(root,worker,request,python,marker,'STREAM16','Recodificacion NG de cache no termino. ',signal)
    await validateCandidate(candidate,job,originalReceiptSha,signal)
    const voice=await verifyMaintenanceAudio(candidate,expectedDialogue,language,signal)
    await writeFile(proofPath,JSON.stringify({ candidate,voice,requiresVisualQA:true }),{ flag:'wx',signal })
    return summary(candidate,voice)
  },signal)
}
