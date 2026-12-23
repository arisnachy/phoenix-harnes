import { isAbsolute } from 'node:path'
import type { LocalModelRuntimeManager } from './local-model/manager.js'
import { verifyMaintenanceMedia,readMaintenanceMarker,prepareMaintenancePaths,finishMaintenance,
  type MaintenanceMarker,type MaintenanceMedia } from './local-h3-ng-maintenance-common.js'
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
  const { python }=input
  if(!local.withImageGpuTurn||!isAbsolute(python))throw Error('Falta el relevo de GPU del Host.')
  const { job,worker,request,originalReceiptSha,proofPath }=await prepareMaintenancePaths(input,'stream16')
  const summary=(candidate:StreamCandidate,voice:boolean|'review')=>({ master:candidate.exactMaster,finishWarning:'Recodificacion continua de las cuatro partes AV conservadas, sin muestreo nuevo. '
    +(voice===true?'Dialogo corroborado en la recodificacion. ':'Revision de audio pendiente. ')
    +'Candidato conservado: no es entrega aprobada. Falta revision visual, continuidad y calidad final.' })
  return await finishMaintenance<StreamCandidate>({
    ...input,worker,request,proofPath,operation:'STREAM16',failure:'Recodificacion NG de cache no termino. ',
    validate:candidate=>validateCandidate(candidate,job,originalReceiptSha,signal),summary,
  },local,signal)
}
