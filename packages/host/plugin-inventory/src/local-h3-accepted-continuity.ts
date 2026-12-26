import { createHash } from 'node:crypto'
import type { H3Candidate } from './local-h3-receipts.ts'
import type { H3WorldReceipt } from './local-h3-world-state.ts'

const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const hex=/^[a-f0-9]{64}$/u
const sceneId=/^[a-z0-9][a-z0-9_-]{0,79}$/u
type Accepted={ readonly candidate:H3Candidate;readonly candidateSha:string;readonly acceptanceSha:string }
type WorldSample=H3WorldReceipt['samples'][number]
type Camera=WorldSample['camera']&{ readonly framing?:'wide'|'medium'|'close'|'unknown';readonly lighting?:string }
export type ObservedSound={
  readonly source:'independent-audio-observation'
  readonly candidateSha:string
  readonly startFrame:number
  readonly endFrame:number // exclusive
  readonly description:string
  readonly proofSha:string
}
export interface AcceptedH3ContinuityInput {
  /** Must be obtained from the existing receipt store after accept(), never a model assertion. */
  readonly accepted:Accepted
  readonly retainedFrames:number
  /** Explicit authored scene identifier only; absence never becomes a guessed scene identity. */
  readonly sceneKey?:string
  readonly world?:H3WorldReceipt
  readonly sound?:ObservedSound
}
export interface AcceptedWideAnchor {
  readonly sceneKey:string
  readonly ordinal:number
  readonly candidateSha:string
  readonly acceptanceSha:string
  readonly frame:number
  readonly frameSha:string
}
interface Endpoint {
  readonly frame:number
  readonly frameSha:string
  readonly identityScope:string // local IDs never equate identities across independent observations
  readonly complete:boolean
  readonly camera:Camera
  readonly entities:WorldSample['entities']
}
interface MemoryBody {
  readonly version:1
  readonly source:'accepted-observation'
  readonly accepted:Accepted
  readonly retainedFrames:number
  readonly sceneKey?:string
  readonly status:'observed-samples'|'unverified'
  readonly worldReceiptSha?:string
  readonly endpoint?:Endpoint
  readonly wideAnchor?:AcceptedWideAnchor
  readonly sound:{ readonly status:'unverified' }|{ readonly status:'observed-sample';readonly evidence:ObservedSound }
}
export type AcceptedH3Continuity=MemoryBody&{ readonly receiptSha:string }
function validAccepted(a:Accepted):boolean {
  const candidate=a?.candidate
  return !!candidate&&hex.test(candidate.planSha)&&hex.test(candidate.video?.sha??'')&&hex.test(candidate.latent?.sha??'')
    &&Number.isSafeInteger(candidate.ordinal)&&candidate.ordinal>=1&&candidate.ordinal<=240
    &&hex.test(a.candidateSha)&&hex.test(a.acceptanceSha)&&sha(candidate)===a.candidateSha
    &&sha({ candidate,candidateSha:a.candidateSha })===a.acceptanceSha
}
function soundEvidence(sound:ObservedSound|undefined,candidateSha:string,retained:number):MemoryBody['sound'] {
  if(!sound)return { status:'unverified' }
  const { proofSha,...evidence }=sound
  if(sound.source!=='independent-audio-observation'||sound.candidateSha!==candidateSha
    ||!Number.isSafeInteger(sound.startFrame)||!Number.isSafeInteger(sound.endFrame)||sound.startFrame<0
    ||sound.endFrame!==retained||sound.startFrame>=sound.endFrame
    ||typeof sound.description!=='string'||!sound.description.trim()||sound.description.length>320
    ||!hex.test(proofSha)||sha(evidence)!==proofSha)return { status:'unverified' }
  return { status:'observed-sample',evidence:structuredClone(sound) }
}
/** Bind only exact actual observed endpoint to an existing accepted artifact.
 * Never use planned text, the previous shot's guessed exit, or a model's approval. */
export function buildAcceptedH3Continuity(input:AcceptedH3ContinuityInput):AcceptedH3Continuity|undefined {
  if(!validAccepted(input.accepted)||!Number.isSafeInteger(input.retainedFrames)
    ||input.retainedFrames<3||input.retainedFrames>576)return undefined
  if(input.sceneKey!==undefined&&!sceneId.test(input.sceneKey))return undefined
  const { candidate,acceptanceSha }=input.accepted
  const world=input.world
  let endpoint:Endpoint|undefined,worldReceiptSha:string|undefined,wideAnchor:AcceptedWideAnchor|undefined
  if(world){
    const { receiptSha,...body }=world
    if(world.version!==1||!hex.test(receiptSha)||sha(body)!==receiptSha
      ||world.candidateSha!==candidate.video.sha||world.ordinal!==candidate.ordinal)return undefined
    const last=world.samples.at(-1),evidence=world.evidence.find(e=>e.frame===input.retainedFrames-1)
    if(world.startFrame===0&&world.endFrame===input.retainedFrames&&last?.frame===input.retainedFrames-1&&evidence
      &&hex.test(evidence.sha)&&world.decodedFrames>=world.endFrame&&Array.isArray(last.entities)){
      const camera:Camera=structuredClone(last.camera)
      worldReceiptSha=receiptSha
      endpoint={ frame:last.frame,frameSha:evidence.sha,identityScope:receiptSha,complete:world.complete,
        camera,entities:structuredClone(last.entities) }
      // Actual wide framing, literal stable scene scope and accepted video identity are all needed.
      if(input.sceneKey&&camera.framing==='wide'&&world.complete)wideAnchor={ sceneKey:input.sceneKey,ordinal:candidate.ordinal,
        candidateSha:candidate.video.sha,acceptanceSha,frame:last.frame,frameSha:evidence.sha }
    }
  }
  const body:MemoryBody={ version:1,source:'accepted-observation',accepted:structuredClone(input.accepted),retainedFrames:input.retainedFrames,
    ...(input.sceneKey?{ sceneKey:input.sceneKey }:{}),status:endpoint?'observed-samples':'unverified',
    ...(endpoint&&worldReceiptSha?{ endpoint,worldReceiptSha }:{}),...(wideAnchor?{ wideAnchor }:{}),
    sound:soundEvidence(input.sound,candidate.video.sha,input.retainedFrames) }
  return { ...body,receiptSha:sha(body) }
}
export function verifyAcceptedH3Continuity(input:unknown):input is AcceptedH3Continuity {
  if(!input||typeof input!=='object'||Array.isArray(input))return false
  const value=input as AcceptedH3Continuity
  const { receiptSha,...body }=value
  return value.version===1&&value.source==='accepted-observation'&&validAccepted(value.accepted)
    &&hex.test(receiptSha)&&sha(body)===receiptSha
}
/** Records must have been loaded from their exact accepted shot sidecars by the Host.
 * Never consult future or different revision/scene. Returns an evidence pointer,
 * not an assertion that previously unseen actors kept their positions. */
export function selectLastApprovedWideAnchor(records:readonly AcceptedH3Continuity[],input:{
  revisionSha:string
  sceneKey:string
  beforeOrdinal:number
}):AcceptedWideAnchor|undefined {
  if(!hex.test(input.revisionSha)||!sceneId.test(input.sceneKey)||!Number.isSafeInteger(input.beforeOrdinal))return undefined
  const matches=records.filter(r=>verifyAcceptedH3Continuity(r)&&r.status==='observed-samples'&&r.sceneKey===input.sceneKey
    &&r.accepted.candidate.planSha===input.revisionSha&&r.accepted.candidate.ordinal<input.beforeOrdinal&&!!r.wideAnchor
    &&r.endpoint?.camera.framing==='wide'&&r.endpoint.complete&&r.wideAnchor?.frameSha===r.endpoint.frameSha
    &&r.wideAnchor?.candidateSha===r.accepted.candidate.video.sha&&r.wideAnchor?.acceptanceSha===r.accepted.acceptanceSha
    &&r.wideAnchor?.ordinal===r.accepted.candidate.ordinal)
    .sort((a,b)=>b.accepted.candidate.ordinal-a.accepted.candidate.ordinal)
  const first=matches[0]
  if(!first||matches.some(r=>r!==first&&r.accepted.candidate.ordinal===first.accepted.candidate.ordinal
    &&r.receiptSha!==first.receiptSha))return undefined
  return first.wideAnchor?structuredClone(first.wideAnchor):undefined
}
