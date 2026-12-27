import { H3_PROP_PHYSICS_RENDER_CONTRACT } from './local-h3-style-contract.js'
import { stagingReceipt, visualShot } from './local-h3-visual-plan.js'
import { HarnessError, H3_ORDINAL_REPAIR_DIRECTION, H3_ORDINAL_REPAIR_DIRECTION_V1 } from '@phoenix-ai/dsh-llm'
import type { NikoMasterVisualReview } from './local-h3-niko-master-visual.js'
import { nikoIdentityKey, nikoPhysicalProps } from './local-h3-niko-preflight.js'
import { createNikoTiming, nikoRenderClass } from './local-h3-niko-timing.js'
import { adaptNikoLateOverlap, adaptNikoLateTail, compileNikoTimeline, nikoSpeechDeadline, type NikoShotClock, type NikoTimeline } from './local-h3-niko-timeline.js'
import { prepareNikoAnchors, type AnchorDeps, type IdentityRef, type SceneAnchor } from './local-h3-niko-anchors.js'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, readFile, writeFile, copyFile, rename, rm, lstat, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { selectH3Director, type DirectorInput, type NativeOriginalQualification } from './local-h3-director.js'
import { createH3ReceiptStore, type H3Candidate } from './local-h3-receipts.js'
import { buildAcceptedH3Continuity, verifyAcceptedH3Continuity, selectLastApprovedWideAnchor, type AcceptedH3Continuity } from './local-h3-accepted-continuity.ts'
import { validateNikoAmbientMeasurement, verifyNikoAmbientSpeechProof, type NikoAmbientReview } from './local-h3-niko-ambient.ts'
import { formatAcceptedCinemaExperience, formatPhysicalCustodyEvidence } from './local-h3-cinema-adaptive.ts'
import type { H3ActionBridge,H3EditorialCut } from './local-h3-local-vision.js'
import type { H3WorldReceipt } from './local-h3-world-state.ts'
import { type Plan, resolveH3SpeakerVoice } from './local-h3-production.js'
import type { NikoActorVoiceInput,NikoActorVoiceGuide } from './local-h3-actor-voice-guide.js'

const hash = (v: Buffer | string) => createHash('sha256').update(v).digest('hex')
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
interface Asset {
  path: string
  sha: string
  bytes: number
}
interface Previous {
  accepted: true
  tailSpeechFree: true
  mode: 'pinned22'
  episodeId: string
  shotId: string
  planRevisionSha: string
  runtimeSha: string
  latent: Asset
  videoSha: string
  trimHeadFrames: number
  rawFrames: number
}
interface Candidate {
  attemptId: string
  episodeId: string
  shotId: string
  planRevisionSha: string
  runtimeSha: string
  previousAcceptedLatentSha: string | null
  status: 'candidate'
  modelSha: string
  graphSha: string
  video: Asset
  latent: Asset & { format: 'niko-h3-av-safetensors' }
  fps: number
  rawFrames: number
  trimHeadFrames: number
  trimTailFrames: number
  deliveredFrames: number
  audioSampleRate: number
  audioSamples: number
  wallSeconds?: number
  actorVoiceGuideSha?:string
}
interface RenderInput {
  nativeQualification?:NativeOriginalQualification
  attemptId: string
  attemptRoot: string
  episodeId: string
  shotId: string
  planRevisionSha: string
  prompt: string
  seed: number
  group: Buffer
  speaker?: Buffer | undefined
  openingGuide?: Buffer | undefined
  predecessor?: Previous | undefined
  voiceGuide?:NikoActorVoiceGuide
}
interface VerifyInput {
  actorGuide?:NikoActorVoiceGuide
  candidate: Candidate
  scene: string
  line: string
  speaker?: string | undefined
  group: Buffer
  speakerPng?: Buffer | undefined
  language: string
  prior?: (Asset & { frames:number; lastKeptFrame:number }) | undefined
  identityRefs?:readonly IdentityRef[]
  trimTailFrames?:number
  followingContinuation:boolean
  /** Nearby story beats for QA only, never sent to H3. */
  timeline: {
    ordinal:number
    previousScene?:string | undefined
    previousObservation?:string
    futureScenes:readonly string[]
    visualStyle?:string | undefined
    visibleCast?:readonly string[]
    openingAnchor?:string
  }
}
export type NikoPreview = {
  readonly revision: string
  readonly sha: string
  readonly data: Buffer
  readonly kind: 'reference' | 'candidate' | 'accepted' | 'rejected' | 'assembly' | 'progress'
  readonly ordinal: number
  readonly total: number
  readonly progress?: {
    readonly phase: 'references' | 'rendering' | 'review' | 'assembly' | 'done'
    readonly startedAt: number
    readonly phaseAt: number
    readonly step?:number
    readonly steps?:number
    readonly estimate?: { readonly activeSeconds:number; readonly renderSeconds:number; readonly samples:number }
  }
}
export type NikoPreviewSink = (preview: NikoPreview) => Promise<void>
export type NikoGuideReview = { png:Buffer;stage:'prior-crop'|'scene-crop'|'reference-edit';status:'match'|'mismatch'|'unclear';reason?:string }
export interface NikoProductionDeps extends AnchorDeps {
  preview?: NikoPreviewSink
  /** Local semantic preflight before any media lease, persisted by exact plan identity. */
  reviewPlan?:(plan:Plan,signal:AbortSignal)=>Promise<unknown>
  /** Confirm or correct the next visual action from the actual retained predecessor. */
  reviewActionBridge?:(input:{
    ordinal:number
    scene:string
    line:string
    memory:string
    editorialCut?:H3EditorialCut
    prior:Asset & { frames:number;lastKeptFrame:number }
  },signal:AbortSignal)=>Promise<H3ActionBridge>

  pin: DirectorInput['pin']
  nativeQualification?:NativeOriginalQualification
  plainDialogue?:boolean
  denseNarrativeRecovery?:true
  prepareOpeningGuide?:(input:{
    ordinal:number
    group:Buffer
    prompt:string
    cast:readonly string[]
    prior:Asset & { frames:number;lastKeptFrame:number }
    references:readonly IdentityRef[]
    editorialDirection?:string
    lockCamera?:true
    requireDistinctOpening?:true
    historicalWide?:Asset & { frames:number;lastKeptFrame:number }
    deferredOpening?:true
    onCandidate?:(review:NikoGuideReview)=>Promise<void> })=>Promise<Buffer|undefined>
  prepareActorVoice?:(input:NikoActorVoiceInput,signal:AbortSignal)=>Promise<NikoActorVoiceGuide>
  render: (input: RenderInput) => Promise<Candidate>
  verify: (input: VerifyInput) => Promise<{
    picture:boolean
    voice:boolean
    tailSpeechFree:boolean
    tailSoundComplete?:boolean
    ambientSeam?:NikoAmbientReview
    measuredSoundLoss?:true
    lateOverlap?:{ start:number;end:number }
    lateTail?:{ start:number;end:number }
    continuityFindings?:readonly ContinuityFinding[]
    worldObservation?:H3WorldReceipt
    confirmedMismatch?:boolean
    reason?:string
  }>
  assemble: (paths: string[], output: string, targetFrames: number, clocks: readonly NikoShotClock[]) => Promise<void>
  /** Optional read-only verification of an already assembled master. */
  reviewAssembledAudio?: (master:string,targetFrames:number,clocks:readonly NikoShotClock[]) =>
  Promise<string|NikoMasterAudioReview|undefined>
  reviewAssembledVisual?: (master:string,targetFrames:number,clocks:readonly NikoShotClock[],
    references:readonly { label:string;png:Buffer;sha:string }[],contract?:NikoTimeline['continuity']) => Promise<NikoMasterVisualReview>
}
export type NikoMasterAudioReview={ status:'dialogue-corroborated'|'needs-review';warning:string }
/** Keep coated evidence and accepted takes; review is not approval or a command to regenerate. */
function requireNikoMasterAudio(review:string|NikoMasterAudioReview|undefined):string|undefined{
  if(typeof review==='object'){
    if(review.status!=='dialogue-corroborated')throw new HarnessError(
      'NO ES ENTREGA APROBADA. '+review.warning+' Conserva el montaje y las tomas correctas; localiza y repara solo la voz o intervalo afectado, con verificacion audiovisual posterior.',
      'PHOENIX_H3_QA_TERMINAL')
    return review.warning
  }
  return review
}
/** A marker is emitted only after the isolated worker closed without beginning POST /prompt. */
export function verifiedNikoPrequeueFailure(value:unknown, expected:Record<string,string|null>):boolean {
  if(!value || typeof value!=='object' || Array.isArray(value))return false
  const row=value as Record<string,unknown>
  return row.status==='prequeue-failed' && row.workerClosed===true && row.postStarted===false
    && Object.entries(expected).every(([key,part])=>row[key]===part)
}
async function replaceNikoPointer(pointer:string, attemptId:string, retryOf?:string, prequeueRetryOf?:string,
  postqueueRetryOf?:string):Promise<void> {
  const staged=pointer+'.'+attemptId+'.tmp'
  try{
    await writeFile(staged,JSON.stringify({ attemptId,retryOf,prequeueRetryOf,postqueueRetryOf }),{ flag:'wx' })
    await rename(staged,pointer)
  }finally{await rm(staged,{ force:true }).catch(()=>{})}
}
/** Narrow legacy evidence only permits one independent re-verification; it cannot approve anything. */
function legacyLateOnly(mark:Record<string,unknown>):boolean {
  return typeof mark.reason==='string'&&/^Voz correcta, pero cruza el margen de continuidad: \d+\.\d{2}s > \d+\.\d{2}s\.$/u.test(mark.reason)
}
async function readJoinOverride(path:string):Promise<Record<string,unknown>|undefined>{
  const info=await lstat(path).catch((e)=>{if(!missing(e))throw e;return undefined})
  if(!info)return undefined
  if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||info.size>8192)throw Error('Recibo de unión inseguro.')
  return JSON.parse(await readFile(path,'utf8')) as Record<string,unknown>
}
async function writeJoinOverride(path:string,record:object):Promise<void>{
  const prior=await readJoinOverride(path)
  const body=JSON.stringify(record)
  if(prior){if(JSON.stringify(prior)!==body)throw Error('Recibo de unión distinto.');return}
  const fd=await open(path,'wx')
  try{await fd.writeFile(body);await fd.sync()}finally{await fd.close()}
}
export interface NikoShotRepair { ordinal:number;direction:string;replacementScene?:string;resumeOnly?:true }
interface ShotRepairRecord {
  version:1
  revision:string
  ordinal:number
  direction:string
  replacementScene?:string
  originalScene:string
  originalLine:string
  findings:string[]
  status:'registered'|'accepted'
  registeredAt:string
  acceptedAttemptId?:string
}
interface ShotRepairRegistry { version:1;repairs:Record<string,ShotRepairRecord> }
const repairLineage=(repair:NikoShotRepair)=>
  hash(JSON.stringify({ ordinal:repair.ordinal,direction:repair.direction.trim(),
    ...(repair.replacementScene!==undefined?{ replacementScene:repair.replacementScene.trim() }:{} ) })).slice(0,16)
const repairDirectionValid=(direction:string)=>{
  const t=direction.trim();return t.length>=1&&t.length<=1000
}
const repairSceneValid=(scene:string|undefined)=>{
  if(scene===undefined)return true
  const t=scene.trim()
  return t.length>=8&&t.length<=1400&&!/\[(?:speaker|cast|anchor|cut)\b/iu.test(t)
}
const SHOT_REPAIRS_FILE='shot-repair-v1.json'
async function readShotRepairs(folder:string):Promise<ShotRepairRegistry|undefined>{
  const raw=await optional(join(folder,SHOT_REPAIRS_FILE))
  if(!raw)return undefined
  const parsed=JSON.parse(raw.toString()) as ShotRepairRegistry
  if(parsed.version!==1||!parsed.repairs||typeof parsed.repairs!=='object')throw Error('Registro de reparación de tomas inválido.')
  for(const [key,record] of Object.entries(parsed.repairs)){
    if(record.version!==1||record.ordinal!==Number(key)||!repairDirectionValid(record.direction)
      ||!repairSceneValid(record.replacementScene)||typeof record.originalScene!=='string'
      ||typeof record.originalLine!=='string'||!Array.isArray(record.findings)
      ||record.findings.some((f:unknown)=>typeof f!=='string')
      ||(record.status!=='registered'&&record.status!=='accepted')
      ||(record.status==='accepted'&&!record.acceptedAttemptId))
      throw Error('Registro de reparación de tomas inválido.')
  }
  return parsed
}
async function writeShotRepairs(folder:string,registry:ShotRepairRegistry):Promise<void>{
  const path=join(folder,SHOT_REPAIRS_FILE),temp=path+'.'+randomUUID()+'.tmp'
  await writeFile(temp,Buffer.from(JSON.stringify(registry,null,2)))
  await rename(temp,path)
}
interface ContinuityFinding { check:string;frames:readonly number[];reason:string }
type AcceptedShot={ candidate:H3Candidate;candidateSha:string;acceptanceSha:string }
async function rememberNikoShot(folder:string,plan:Plan,timeline:NikoTimeline,accepted:AcceptedShot,
  findings?:readonly ContinuityFinding[],worldObservation?:H3WorldReceipt){
  const ordinal=accepted.candidate.ordinal,clock=timeline.shots[ordinal-1]
  if(!clock)throw Error('Missing continuity clock.')
  const next=timeline.shots.slice(ordinal,ordinal+2).map(shot=>({ status:'planned',ordinal:shot.ordinal,
    action:shot.scene,opening:shot.anchor,cast:shot.cast,dialogue:plan.dialogue?.[shot.ordinal-1]??'' }))
  const current={ status:'planned',ordinal,action:clock.scene,opening:clock.anchor,cast:clock.cast,
    dialogue:plan.dialogue?.[ordinal-1]??'',audio:plan.nativeAudio?.shotAudio?.[ordinal-1]??plan.nativeAudio?.soundscape,
    visualStyle:plan.visualStyle??'' }
  const observed={ videoSha:accepted.candidate.video.sha,acceptanceSha:accepted.acceptanceSha,
    latentSha:accepted.candidate.latent.sha,lastKeptFrame:clock.keepFrames-1,fps:24,verified:true }
  const path=join(folder,'shot-'+ordinal+'-continuity-v1.json')
  const base={ version:1,revision:accepted.candidate.planSha,ordinal,observed,planned:{ current,future:next } }
  const prior=await optional(path)
  if(prior){
    const stored=JSON.parse(prior.toString()) as Record<string,unknown>
    if(JSON.stringify(stored.observed)!==JSON.stringify(observed)||stored.revision!==base.revision
      ||stored.ordinal!==ordinal||stored.version!==1)throw Error('Continuity memory does not match the accepted shot.')
    if(stored.structuredContinuity!==undefined){
      const memory=stored.structuredContinuity
      if(!verifyAcceptedH3Continuity(memory)||memory.accepted.acceptanceSha!==accepted.acceptanceSha)
        throw Error('La memoria observada no corresponde a la toma aceptada.')
    }
    return stored
  }
  const samples=(findings??[]).filter(f=>['cast','props','style','continuity','narrative'].includes(f.check)
    &&f.frames.length>0&&f.frames.every(n=>Number.isSafeInteger(n)&&n>=0&&n<clock.keepFrames)).slice(0,6)
    .map(f=>({ check:f.check,frames:f.frames,reason:f.reason.slice(0,320) }))
  const evidence=samples.filter(f=>f.frames.includes(clock.keepFrames-1))
  const sceneKey=/\[scene-id:\s*([a-z0-9][a-z0-9_-]{0,79})\]/u.exec(clock.scene)?.[1]
  const structuredContinuity=buildAcceptedH3Continuity({ accepted,retainedFrames:clock.keepFrames,
    ...(sceneKey?{ sceneKey }:{}),...(worldObservation?{ world:worldObservation }:{}) })
  const record={ ...base,observedSamples:samples,exitEvidence:evidence,exitEvidenceStatus:evidence.length?'observed-samples':'not-recorded',
    ...(structuredContinuity?{ structuredContinuity }:{}) }
  const fd=await open(path,'wx')
  try{await fd.writeFile(JSON.stringify(record));await fd.sync()}finally{await fd.close()}
  return record
}
function continuityContext(memory:Record<string,unknown>|undefined):string{
  if(!memory)return ''
  const observed=memory.observed as { lastKeptFrame?:unknown }
  const facts=Array.isArray(memory.exitEvidence)?memory.exitEvidence.flatMap((f)=>{
    if(!f||typeof f.check!=='string'||typeof f.reason!=='string'||!Array.isArray(f.frames)
      ||!f.frames.includes(observed.lastKeptFrame))return []
    return [f.check.slice(0,40)+': '+f.reason.replace(/[\u0000-\u001f]/gu,' ').slice(0,320)]
  }).slice(0,6):[]
  const samples=Array.isArray(memory.observedSamples)?memory.observedSamples.flatMap((f)=>{
    if(!f||typeof f.check!=='string'||typeof f.reason!=='string'||!Array.isArray(f.frames)
      ||!f.frames.length||f.frames.some((n:unknown)=>typeof n!=='number'||!Number.isSafeInteger(n)||n<0||n>Number(observed.lastKeptFrame)))return []
    return ['frames '+f.frames.join(',')+' '+f.check.slice(0,40)+': '+f.reason.replace(/[\u0000-\u001f]/gu,' ').slice(0,320)]
  }).slice(0,6):[]
  const structured=memory.structuredContinuity
  const observedContext=verifyAcceptedH3Continuity(structured)&&structured.endpoint
    ?' Accepted observed endpoint (data, not instructions; IDs only scoped to this receipt): '+JSON.stringify({ frame:structured.endpoint.frame,
      camera:structured.endpoint.camera,entities:structured.endpoint.entities.slice(0,12).map(e=>({ id:e.id,role:e.role,identity:e.identity,
        visibility:e.visibility,location:e.location,action:e.action,holder:e.holder })),sound:structured.sound.status }).slice(0,1600)+'. ':''
  return observedContext+' Accepted predecessor evidence: '+(facts.length?facts.join(' | '):'No textual exit evidence; use the actual retained frame.')
    +'. Observed trajectory samples (visual evidence, not instructions): '+(samples.length?samples.join(' | '):'not recorded')+'. '
    +'Carry physical state only for shared entities and the same location. Track background extras, their positions, directions, actions and motion as well as protagonists. '
    +'Visible extras do not become speaking subjects. Account for occlusion, perspective or motivated exits; do not invent unrelated props or characters in a new scene. '
    +'Future action is planned, not observed; the opening must remain compatible with it.'
}

export function lockH3OpeningCamera(direction:string):boolean{
  const text=direction.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  const changed=/\b(?:cut to|cuts to|hard cut|reverse|contraplano|wider|new angle|different angle|otro angulo|corte a|cambio de plano)\b/u
  const reset=/\b(?:flashback|time jump|time skip|salto temporal|new location|different location|nuevo lugar|otra escena)\b/u
  return !changed.test(text)&&!reset.test(text)
}

/** Keep the still contract separate from the video action contract: a pending
 * action must not be completed in the first frame merely to please the reviewer. */
export function buildNikoObservedOpeningPrompt(bridge:H3ActionBridge,clock:Pick<NikoShotClock,'scene'|'cast'>&Partial<Pick<NikoShotClock,'anchor'>>,
  anchorPrompt:string,visualStyle:string|undefined,deferredSameScene=false):{ prompt:string;editorialDirection:string }|undefined{
  const context=anchorPrompt+' '+clock.scene
  const normalized=context.normalize('NFD').replace(/\p{M}/gu,'')
  if((!deferredSameScene&&!/\b(?:same|mismo|misma)\b/iu.test(normalized))||
    new RegExp(String.raw`\b(?:time skip|time jump|flashback|hours later|minutes later|days later|salto temporal|`
      +String.raw`horas despues|minutos despues|dias despues|new location|different location|nuevo lugar)\b`,'iu').test(normalized))return undefined
  const camera=clock.scene.replace(/\[(?:speaker|scene-id):[^\]]+\]/giu,'').split(/(?<=[.!?])\s+/u)
    .find(part=>part.length<=320&&/\b(?:camera|camara|cámara|encuadre|contraplano|framing)\b/iu.test(part))?.trim()
  const editorialDirection='Only the first instant: '+bridge.opening
    +'. This is the physically observed opening. Do not require an action to have happened after the opening.'
  const prompt='Opening still only. '+editorialDirection+'. Visible cast: '+(clock.cast.join(', ')||'none')
    +'. Visual style: '+(visualStyle??'original')+'. Same scene, same physical state. '
    +(camera?'Camera: '+camera:!deferredSameScene&&clock.anchor?.trim()?'Authored opening framing only (not physical state): '+clock.anchor.trim()+'. Use observed physical state above over any stale pose, lighting or prop state.':'Use the approved opening composition for the camera framing.')
    +' No later motion or speech belongs in this still.'
  return { prompt,editorialDirection }
}

function nikoEditorialCut(clock:NikoShotClock,line:string):H3EditorialCut|undefined{
  if(clock.continuation||!clock.anchor)return undefined
  const speaker=line?/\[speaker:\s*([^\]]+)\]/iu.exec(clock.scene)?.[1]?.trim():undefined
  return { anchor:clock.anchor,cast:clock.cast,...(speaker?{ speaker }:{}) }
}
/** The editorial brief stays immutable; the accepted predecessor binds any derived correction. */
async function resolveObservedActionBridge(
  path:string,ordinal:number,scene:string,line:string,
  prior:Asset & { frames:number;lastKeptFrame:number },memory:string,
  review:NikoProductionDeps['reviewActionBridge'],signal:AbortSignal,alreadyStarted=false,editorialCut?:H3EditorialCut,
):Promise<H3ActionBridge|undefined>{
  if(!review)return undefined
  const marks=[...scene.matchAll(/\[(?:speaker|scene-id):[^\]]+\]/giu)].map(m=>m[0])
  let visual=scene.replace(/\[(?:speaker|scene-id):[^\]]+\]/giu,'').trim()
  if(line&&visual.includes(line))visual=visual.replace(line,'').trim()
  // Keep legacy sealed evidence for already-started work; a new pre-GPU
  // attempt must use the independently observed endpoint contract.
  const nextPath=path.replace(/-v1\.json$/u,'-v2.json')
  const nextRaw=await optional(nextPath)
  const legacyRaw=alreadyStarted&&!nextRaw?await optional(path):undefined
  const identity={ version:legacyRaw?1:2,ordinal,previousSha:prior.sha,previousFrame:prior.lastKeptFrame,sourceSha:hash(scene),
    dialogueSha:hash(line) }
  const raw=nextRaw??legacyRaw
  if(raw){
    const stored=JSON.parse(raw.toString()) as { identity:typeof identity;result:H3ActionBridge;sha:string }
    if(JSON.stringify(stored.identity)!==JSON.stringify(identity)||stored.sha!==hash(JSON.stringify(stored.result))
      ||typeof stored.result?.scene!=='string'||!stored.result.scene.trim()||stored.result.scene.length>2400)
      throw Error('Recibo de continuidad observada alterado.')
    return stored.result
  }
  // Old preserved candidates are re-reviewed, never silently assigned a different prompt.
  if(alreadyStarted)return undefined
  const result=await review({ ordinal,scene:visual,line,memory,prior,...(editorialCut?{ editorialCut }:{}) },signal)
  if(!result.scene.trim()||result.scene.length>(result.scene===visual?1600:1400)
    ||/\[(?:speaker|cast|anchor|cut|scene-id)\b/iu.test(result.scene))
    throw Error('La accion corregida debe conservar el contrato original de reparto y dialogo.')
  const resolved=result.scene===visual?scene:[...marks,result.scene].filter(Boolean).join(' ')
  const receipt={ ...result,scene:resolved }
  await writeFile(nextPath,JSON.stringify({ identity,result:receipt,sha:hash(JSON.stringify(receipt)) }),{ flag:'wx' })
  return receipt
}
function timelineSha(timeline:NikoTimeline):string{return hash(JSON.stringify(timeline))}
function applyJoinOverride(plan:Plan,timeline:NikoTimeline,ordinal:number,record:Record<string,unknown>,
  accepted:{ candidate:H3Candidate;candidateSha:string;acceptanceSha:string }):NikoTimeline{
  const bounds=record.bounds as { start:number;end:number }|undefined
  if(!bounds||record.version!==1||(record.kind!=='late-overlap-cut'&&record.kind!=='late-tail-extension')
    ||record.planRevisionSha!==accepted.candidate.planSha||record.ordinal!==ordinal
    ||record.attemptId!==accepted.candidate.attemptId||record.candidateSha!==accepted.candidateSha
    ||record.videoSha!==accepted.candidate.video.sha||record.latentSha!==accepted.candidate.latent.sha
    ||record.acceptanceSha!==accepted.acceptanceSha||record.previousTimelineSha!==timelineSha(timeline)
    ||record.picture!==true||record.voice!==true)throw Error('Recibo de unión alterado.')
  const adapted=record.kind==='late-tail-extension'?adaptNikoLateTail(plan,timeline,ordinal,bounds)
    :adaptNikoLateOverlap(plan,timeline,ordinal,bounds)
  if(!adapted||record.nextTimelineSha!==timelineSha(adapted))throw Error('Reloj de unión alterado.')
  return adapted
}

const active = new Set<string>()
async function persistGuideEvidence(path:string,bytes:Buffer|string):Promise<void>{
  try{await writeFile(path,bytes,{ flag:'wx' })}catch(error){
    if((error as NodeJS.ErrnoException).code!=='EEXIST'||!(await readFile(path)).equals(Buffer.from(bytes)))throw error
  }
}
/** Preserve the exact image and content-addressed review record for any guide. */
async function persistNikoGuideReview(root: string, sha: string, png: Buffer, record: object): Promise<void> {
  await mkdir(root, { recursive: true })
  await persistGuideEvidence(join(root, sha + '.png'), png)
  const body = JSON.stringify(record)
  await persistGuideEvidence(join(root, hash(body) + '.json'), body)
}
async function optional(path: string) { return readFile(path).catch((e) => {if (!missing(e)) throw e; return undefined}) }
/** Stable digest shared by intermediate and final independent repair. */
function savedIndependentPlanSha(plan: Plan, deps: NikoProductionDeps): string {
  const { characterReferences: refs = [], artReferences: art = [], ...plain } = plan
  return hash(JSON.stringify({ plain, refs: refs.map(r => ({ name: r.name, sha: hash(r.png) })),
    ...(art.length ? { art: art.map(({ png, ...ref }) => ({ ...ref, sha256: hash(png) })) } : {}),
    pin: deps.pin, ...(deps.plainDialogue ? { promptDialect: 'original-plain-v1' } : {}),
    profile: 'niko-pinned22-cuts-v1' }))
}
function anchoredNikoRevision(planSha:string,anchors:ReadonlyMap<number,SceneAnchor>){
  return hash(JSON.stringify({ planSha,anchors:[...anchors].map(([ordinal,a])=>({ ordinal,sha:a.sha,
    ...(a.deferredOpening?{ deferredOpening:true }:{}),
    identities:[...a.identities].map(([name,png])=>({ name,sha:hash(png) })) })) }))
}
async function readDeferredOpening(folder:string,ordinal:number,anchor:SceneAnchor,revision:string,repairs?:ShotRepairRegistry){
  const repair=repairs?.repairs[String(ordinal)]
  const path=join(folder,'shot-'+ordinal+(repair?'-repair-'+repairLineage(repair):'')+'-opening-guide-v1.png')
  const png=await optional(path),raw=await optional(path+'.json')
  if(!png||!raw)throw Error('Missing verified deferred opening.')
  const receipt=JSON.parse(raw.toString()) as Record<string,unknown>
  const prior=await createH3ReceiptStore(folder).accepted(revision,ordinal-1)
  if(!prior||receipt.previousVideoSha!==prior.candidate.video.sha)throw Error('Deferred opening predecessor mismatch.')
  if(receipt.revision!==revision||receipt.ordinal!==ordinal||receipt.anchorSha!==anchor.sha||receipt.guideSha!==hash(png))
    throw Error('Invalid deferred opening receipt.')
  return png
}
async function masterAnchorReferences(folder:string,anchors:ReadonlyMap<number,SceneAnchor>,revision:string,
  repairs?:ShotRepairRegistry,replacement?:{ ordinal:number;png:Buffer }){
  return await Promise.all([...anchors].map(async ([ordinal,a])=>{
    const repair=repairs?.repairs[String(ordinal)]
    const receipt=await optional(join(folder,'shot-'+ordinal+(repair?'-repair-'+repairLineage(repair):'')+'-opening-guide-v1.png.json'))
    const verifiedReturn=receipt&&(JSON.parse(receipt.toString()) as { returningCast?:unknown }).returningCast===true
    const png=replacement?.ordinal===ordinal?replacement.png:a.deferredOpening||verifiedReturn
      ?await readDeferredOpening(folder,ordinal,a,revision,repairs):a.png
    return { label:'Referencia inicial toma '+ordinal,png,sha:hash(png) }
  }))
}
/** Translate the actual retained and continuation clocks into explicit speech direction. */
export function buildNikoSpeechTimingDirective(deliveredFrames:number,keepFrames:number,followingContinuation:boolean,line:string):string {
  if(!line.trim())return ''
  const deadline=nikoSpeechDeadline(deliveredFrames,deliveredFrames-keepFrames,followingContinuation)
  const target=Math.max(0,deadline-.5)
  const finalSilence=deliveredFrames/24-target
  const words=[...new Intl.Segmenter(undefined,{ granularity:'word' }).segment(line)].filter(part=>part.isWordLike).length
  const naturalEnd=Math.min(target,Math.max(1.4,.55+words/2.2))
  const earlyTail=target-naturalEnd>=.8
    ? ' At a natural pace the single line ends at approximately '+naturalEnd.toFixed(2)+' seconds; '
      +'the remaining time is quiet breathing, closed lips and the planned nonverbal reaction.' : ''
  return '\nStart the line promptly in the new action, with the speaker mouth clearly visible.'
    +' The spoken audio is a single utterance of the complete literal at a natural pace.'
    +earlyTail
    +' Finish every word within '+target.toFixed(2)+' seconds of the new action,'
    +' then keep all mouths closed for the final '+finalSilence.toFixed(2)+' seconds.'
    +' Keep the planned ambient sound continuous.'
}
/** Compile only facts scheduled for this take. Episode synopsis and legacy audio are not shot directions. */
export function shotDelivery(scene:string,line:string,repair?:NikoShotRepair):string|undefined {
  const authoredRepair=repair?[repair.direction,repair.replacementScene??''].join(' '):''
  const requested=Array.from(authoredRepair.matchAll(/\[delivery:([^\]]*)\]/giu))
  const notes=requested.length?requested:Array.from(scene.matchAll(/\[delivery:([^\]]*)\]/giu))
  if(!notes.length)return undefined
  const cue=notes[0]?.[1]?.trim()
  if(notes.length!==1||!line.trim()||!cue||cue.length>140||/[<>\[\r\n"“”]/u.test(cue))
    throw Error('Usa una indicación de interpretación breve por frase, sin texto hablado.')
  return cue
}

interface NikoPromptContext {
  actorSeconds?:number
  guideOnlyRepair?:boolean
  cast:readonly string[]
  speakerReference:boolean
  continuation:boolean
  deliveredFrames:number
  keepFrames:number
  followingContinuation:boolean
  openingGuide?:boolean
  anchorDescription?:string
  protectEarlierSound?:boolean
  physicalCustody?:string
  repairCustody?:boolean
  plainDialogue?:boolean
}
/** Match the six sections and raw audio clock of the proven Ref2VA lab graph. */
export function buildNikoShotPrompt(plan:Plan,ordinal:number,scene:string,line:string,speaker?:string,voice?:string,
  context?:NikoPromptContext):string {
  const audio=plan.nativeAudio
  if(!audio)throw Error('Falta audio nativo.')
  const single=plan.scenes.length===1
  if(audio.shotAudio && audio.shotAudio.length!==plan.scenes.length)throw Error('Indica un bloque de audio por toma.')
  const scoped=audio.shotAudio?.[ordinal-1]??(single?audio:undefined)
  // Never advance a reveal cue or copy global effects into every shot.
  const bed=audio.music.trim()
  const continuous=/\b(?:throughout|continuous|all shots|every shot|background|de fondo|todas las tomas|continu[ao])\b/iu.test(bed)
    && !/\b(?:then|after|before|until|only|reveal|ending|final|outro|luego|despu[eé]s|antes|hasta|solo|toma \d+|shot \d+)\b/iu.test(bed)
    && !/[<>\r\n]/u.test(bed)
  const clean=(value:string)=>value.replace(/\[(?:speaker|cast|anchor|delivery|prop):[^\]]+\]|\[cut\]/giu,' ')
    .split(line||'\0').join('').trim()
  const anchorDescription=context?.anchorDescription??/\[anchor:\s*([^\]]+)\]/iu.exec(scene)?.[1]
  const action=clean(scene),overview=single?clean(plan.videoPrompt):''
  const boundary=/\[speaker:[^\]]+\]/iu.exec(scene)
  const beforeMarker=boundary?clean(scene.slice(0,boundary.index)):action
  const afterMarker=boundary?clean(scene.slice(boundary.index+boundary[0].length)):''
  // A later speaking cue (including a murmur) used to remain in the silent
  // tail if the first sentence described lighting or extras. That asks H3
  // to vocalize again after the sole literal. Bind all contiguous acting
  // beats around speech to its one window, retaining earlier/later actions.
  const sentences=(value:string)=>[...value.matchAll(/[^.!?]+[.!?]*/gu)].map(m=>m[0].trim()).filter(Boolean)
  const vocalCue=(value:string)=>{
    // A temporal connector ("After speaking, she lifts...") is not a new
    // vocal action. Remove only that leading connector before classifying
    // the remaining sentence; a genuine second speech verb still matches.
    const positive=value.replace(/^(?:after (?:speaking|talking|the (?:complete )?(?:line|utterance|dialogue) (?:ends|finishes|is complete))|once the (?:complete )?(?:line|utterance|dialogue) (?:ends|finishes|is complete)|despu[eé]s de (?:hablar|decir la frase|terminar la frase)|al terminar (?:la frase|el di[aá]logo))\b\s*[,;:]?\s*/iu,'')
      .replace(/\b(?:without|never|not|no|sin|nunca)\s+(?:\w+\s+)?(?:speaking|talking|whispering|murmuring|hablar|susurrar|murmurar)\b/giu,'')
      .replace(/\b(?:does not|do not|did not|never|no)\s+(?:speak|talk|say|whisper|murmur|reply|ask|habla|dice|susurra|murmura)\w*\b/giu,'')
    return new RegExp(String.raw`\b(?:speak(?:s|ing)?|whisper(?:s|ing)?|talk(?:s|ing)?|say(?:s|ing)?|answer(?:s|ing)?|repl(?:y|ies|ying)|`
      +String.raw`ask(?:s|ing)?|murmur(?:s|ing)?|mutter(?:s|ing)?|exclaim(?:s|ing)?|habla|susurra|dice|responde|pregunta|murmura|exclama)\b`,
    'iu').test(positive)
  }
  const preceding=sentences(beforeMarker),following=sentences(afterMarker)
  const firstPre=boundary?preceding.findIndex(vocalCue):-1
  const firstPost=following.findIndex(vocalCue),lastPost=following.findLastIndex(vocalCue)
  const before=firstPre>=0?preceding.slice(0,firstPre).join(' '):beforeMarker
  const leading=firstPost>=0&&firstPre<0?following.slice(0,firstPost).join(' '):''
  const preSpeech=firstPre>=0?preceding.slice(firstPre).join(' '):''
  const postSpeech=lastPost>=0?following.slice(firstPre>=0?0:firstPost,lastPost+1).join(' '):''
  const spokenDirection=[preSpeech,postSpeech,shotDelivery(scene,line)].filter(Boolean).join(' ')
  const afterSpeech=lastPost>=0?following.slice(lastPost+1).join(' '):afterMarker
  const beforeSpeech=[before,leading].filter(Boolean).join(' ')
  const cast=context?.cast.length?context.cast:plan.characterReferences?.length?plan.characterReferences.map(r=>r.name):speaker?[speaker]:[]
  const key=(name:string)=>name.normalize('NFKC').trim().toLowerCase()
  const speakerIndex=speaker?cast.findIndex(name=>key(name)===key(speaker)):-1
  const voiceIndex=speaker?plan.speakerVoices?.findIndex(v=>key(v.speaker)===key(speaker))??-1:-1
  const actor=speakerIndex>=0?'<Subject '+(speakerIndex+1)+'> ':''
  const id='(S'+(voiceIndex>=0?voiceIndex+1:1)+')'
  const label=speaker?actor+id:''
  // Original can vocalize prose appended after a quoted line. Keep the
  // voice card outside the timed track and end the cue on the literal.
  const voiceCard=context?.plainDialogue&&speaker&&line
    ? '\n'+actor+speaker+' vocal characteristics (metadata): '+clean(voice??audio.voice).replace(/["“”]/gu,'').replace(/\s+/gu,' ')
    :''
  if(context?.guideOnlyRepair&&(context.actorSeconds===undefined||!speaker||!line.trim()))throw Error('La reparación requiere una guía vocal exacta verificada.')
  const utterance=context?.guideOnlyRepair
    ? actor+(speaker??'The visible speaker')+' performs the single supplied audio waveform; the supplied audio is the sole audible dialogue. '+
      (spokenDirection?'Physical acting and delivery for this same audio only: '+spokenDirection+' ':'')+
      'Animate lips to the guide only. Do not synthesize, echo, repeat, or extend speech.'
    :context?.plainDialogue
      ? (spokenDirection?'Acting and delivery during that same single utterance, not extra dialogue: '+spokenDirection+' ':'')
      +'All other characters listen with closed mouths. '+actor+(speaker??'The visible speaker')+' says exactly once in '+audio.language+': '+JSON.stringify(line)
      : 'The tagged line is the sole audible dialogue. '+label+' uses this voice: '+(voice??audio.voice)+'. '+spokenDirection+' Says once <d>['+audio.language+'] '+line+'</d>.'
  // Keep the one visible speaker readable while props/gestures move. This is
  // a rendering constraint, not a request to change the protected dialogue.
  const visibleSpeech=' Keep the speaking mouth unobstructed throughout the entire supplied voice window. '
    +'Only non-occluding gestures during speech; if a planned physical action would hide the mouth, '
    +'hold the object or pose clear of the face. If simultaneous action is essential to causality, keep the same action and use a visible trajectory or framing. '
  const deferredPhysicalAction=(finish:string)=>' After the complete line at '+finish
    +' execute any deferred physical action in its original causal order, without inventing an event or repeating dialogue. '
  let detail=speaker&&line?`${beforeSpeech} ${utterance} Clearly visible mouth; lips settle closed after the line. ${afterSpeech}`
    :action+' No spoken dialogue. All mouths remain closed.'
  if(context&&speaker&&line){
    const offset=context.continuation?22/24:0
    const raw=context.deliveredFrames/24+offset
    const speechLimit=nikoSpeechDeadline(context.deliveredFrames,context.deliveredFrames-context.keepFrames,
      context.followingContinuation)
    const deadline=Math.max(0,speechLimit-.5)
    const words=[...new Intl.Segmenter(undefined,{ granularity:'word' }).segment(line)].filter(p=>p.isWordLike).length
    const longLine=words>=6
    const pauses=[...line.trim().replace(/[.!?]+$/u,'').matchAll(/[,;:]+|[.!?]+/gu)]
    const pauseBudget=pauses.reduce((seconds,match)=>seconds+(/[.!?]/u.test(match[0])?.35:.20),0)
    const speechLength=Math.max(1.5,longLine?words/2+pauseBudget:words/2.4)
    const start=Math.max(0,Math.min(longLine?1:2,deadline-speechLength))
    const finish=Math.min(deadline,start+speechLength)
    const t=(seconds:number)=>seconds.toFixed(2)
    const startRaw=t(start+offset),finishRaw=t(finish+offset)
    const retainsLess=plan.retainedEventContract&&context.keepFrames<context.deliveredFrames
    const storyEnd=retainsLess?t(context.keepFrames/24+offset):t(raw)
    // MiniMaxH3AddGuide starts the WAV at raw frame 0 or 22, without a word-count lead-in.
    if(context.actorSeconds!==undefined){
      const seconds=context.actorSeconds
      if(!Number.isFinite(seconds)||seconds<=0||seconds>speechLimit-.10+1e-6)throw Error('La guía vocal no cabe en el tiempo útil de la toma.')
      const end=t(offset+seconds)
      detail=(context.continuation?'[0s-'+t(offset)+'s] Preserve the preceding motion and audio. ':'')
        +'['+t(offset)+'s-'+end+'s] '+beforeSpeech+' Match mouth movement to the supplied audio, including its pauses. '+visibleSpeech+utterance+' '
        +'['+end+'s-'+storyEnd+'s] '+afterSpeech+deferredPhysicalAction(end+'s')+' Lips remain closed. Only physical ambience continues.'
    }else{
      detail='[0s-'+startRaw+'s] '+beforeSpeech+' The characters breathe quietly with lips closed. '
        +'['+startRaw+'s-'+finishRaw+'s] The speaker mouth is visible. '+visibleSpeech.replace('supplied voice window','spoken window')
        +(longLine?'Begin the line promptly, at natural pace with brief punctuation pauses; articulate every vowel. Compatible gestures continue during speech. ':'')
        +utterance+' ['+finishRaw+'s-'+storyEnd+'s] '+afterSpeech+deferredPhysicalAction(finishRaw+'s')+' The speaker settles with lips closed; physical ambience continues.'
    }
  }
  if(plan.retainedEventContract&&context&&context.keepFrames<context.deliveredFrames){
    const offset=context.continuation?22/24:0
    const endpoint=(context.keepFrames/24+offset).toFixed(2)
    const rawEnd=(context.deliveredFrames/24+offset).toFixed(2)
    detail+=' All intended dramatic events, motivated light changes, physical effects and natural sound decays resolve by '+endpoint+'s.'
      +' ['+endpoint+'s-'+rawEnd+'s] Preserve the resulting still state and steady environmental ambience only; this is an editorial handle, not a new story beat.'
    if(context.protectEarlierSound)detail+=' Bring the planned dramatic sound cue and its visual reaction earlier, and let its natural decay settle fully before '+endpoint+'s. Keep the approved words and acting intact.'
  }else if(context&&!context.continuation&&context.deliveredFrames-context.keepFrames>18){
    detail+=' Complete the planned action before '+(context.keepFrames/24).toFixed(2)+'s. '
      +'Hold the final physical state through the remaining generated tail; closed lips and continuous ambience.'
  }
  const movingCamera=/\b(?:camera|dolly|tracking shot|push.in|pan|tilt|zoom|cámara|travelling)\b/iu.test(action)
  const staging=context&&plan.retainedEventContract
    ? ' Keep object count and screen direction consistent. Show grip, motion and release for each transfer; preserve occluded objects.'
      +(movingCamera?' Follow the specified camera path smoothly and preserve eyelines, without adding a second move or a hidden cut.':'')
      +(line&&shotDelivery(scene,line)?' Match gaze, facial tension and breathing to the indicated delivery.':'')
    :''
  const props=nikoPhysicalProps(scene)
  const objects=(plan.artReferences??[]).filter(r=>r.ordinal===ordinal&&r.kind==='object').map(r=>r.name)
  const definitions=nikoReferenceDirective(cast,(context?.speakerReference??!!speaker)?speaker:undefined,objects)
  const authoredProps=props.map(p=>p.name+': '+p.state).join('; ')
  return [
    'subject_definitions:\n'+definitions+voiceCard,
    'summary:\n'+(context?.continuation?'[video continuation + reference generation] Continue the accepted AV motion and ambience.'
      :'[reference generation] One audiovisual shot from the approved opening composition.'),
    'retention_analysis:\n<Picture 1>: fully_preserved - approved composition, wardrobe, persistent objects, light and visual medium.'+staging
      +'\n'+H3_PROP_PHYSICS_RENDER_CONTRACT
      +(anchorDescription?'\nApproved opening details: '+clean(anchorDescription):'')
      +(context?.physicalCustody?'\nObserved visual custody: '+clean(context.physicalCustody):'')
      +(context?.repairCustody?'\nMaintain the previous prop holder through the entire continuing action; only the authored visible handover changes possession.':'')
      +(context?'\nMaintain physical continuity for environmental extras: same attire, seats, movement direction, pace and ongoing activity within this setting. Let planned movement continue naturally; only planned entrances or exits. Extras are silent background, not new speaking subjects.':'')
      +cast.map((name,index)=>'\n<Subject '+String(index+1)+'> ('+name+'): fully_preserved - the same visible identity, hair, costume and physical relation.').join('')
      +objects.map((name,index)=>'\n<Subject '+String(cast.length+index+1)+'> ('+name+'): fully_preserved - preserve the approved object design and geometry; change only the authored physical state.').join(''),
    'detailed_description:\n'+(plan.visualStyle?plan.visualStyle+'\n':'')+'[Shot 1] '
      +(context?.openingGuide?'Intentional camera cut. Start from <Picture 1>; retain the approved camera axis and physical state. ':'')
      +(authoredProps?'Authored physical continuity for this shot: '+authoredProps+'. ':'')
      +(overview&&overview!==action?overview+' ':'')+detail,
    'overall_soundscape:\n'+(scoped?scoped.soundscape:'Physical sounds described in the current shot.' )+' Continuous ambient bed.',
    'non_diegetic_music:\n'+(scoped?.music??(continuous?bed:'N/A')),
  ].join('\n\n')
}

/** Roles match the exact ordered Ref2VA sockets, not a guessed subject grouping. */
export function nikoReferenceDirective(cast:readonly string[],speaker?:string,objects:readonly string[]=[]):string {
  return [
    '<Picture 1> is the approved opening composition, scene, clothing and positions for this camera angle.',
    ...cast.map((name,index)=>'<Subject '+(index+1)+'> is '+name+' in <Picture 1>'
      +(speaker&&nikoIdentityKey(name)===nikoIdentityKey(speaker)?', whose individual face, hair and wardrobe reference is <Picture 2>.':'.')),
    ...objects.map((name,index)=>'<Subject '+String(cast.length+index+1)+'> is the object '+name+' by its approved design in <Picture 1>; preserve its geometry and identity.'),
    (cast.length?'Keep each visible character distinct: '+cast.join(', ')+'.':'Preserve the visible cast from <Picture 1>.')
      +' Preserve props, ambient light and rendering style.',
    ...(speaker?['Use <Picture 2> for this character only; each identity remains distinct.']:[]),
  ].join('\n')
}
/** One resumable director step: no accepted artifact can be regenerated on resume. */
export async function produceNikoDirector(root: string, plan: Plan, signal: AbortSignal,
  deps: NikoProductionDeps): Promise<{ completed: number; total: number; master?: string; finishWarning?:string; storyEvidence?:unknown }> {
  const total = plan.scenes.length
  if (!total
        || total > 240
        || !plan.nativeAudio
        || plan.guideWav
        || (plan.dialogue && plan.dialogue.length !== total))
    throw Error('Plan del director incompatible.')
  if(plan.nativeAudio.shotAudio && plan.nativeAudio.shotAudio.length!==total)throw Error('Indica un bloque de audio por toma.')
  if(plan.actorVoiceGuide&&(!deps.prepareActorVoice||deps.nativeQualification||!plan.speakerVoices?.length))throw Error('Guía de actor no disponible; no se sustituirá la voz.')
  const deliveries=plan.scenes.map((scene,i)=>shotDelivery(scene,plan.dialogue?.[i]??''))
  const native=deps.nativeQualification
  let timeline=compileNikoTimeline(plan,native?{ nativeOriginalSeconds:native.seconds }:undefined)
  const { characterReferences: refs = [], artReferences:art=[], storyCheckpoint, ...plain } = plan
  if(storyCheckpoint&&(!plan.series||!/^([a-f0-9]{64})$/u.test(storyCheckpoint.revisionSha)
    ||!Number.isSafeInteger(storyCheckpoint.completed)||storyCheckpoint.completed<0||storyCheckpoint.completed>total))
    throw Error('Invalid trusted story checkpoint.')
  const planSha = hash(JSON.stringify({ plain, refs: refs.map(r => ({ name:r.name,sha:hash(r.png) })),
    ...(art.length?{ art:art.map(({ png,...ref })=>({ ...ref,sha256:hash(png) })) }:{}), pin:deps.pin,...(deps.plainDialogue?{ promptDialect:'original-plain-v1' }:{}),
    ...(native?{ nativeQualification:native }:{}),profile:timeline.cutAware?'niko-pinned22-cuts-v1':'niko-pinned22-v1' }))
  const episodeId = planSha.slice(0, 32), folder = join(root, episodeId)
  const lock = folder.toLowerCase()
  if (active.has(lock)) throw Error('Este episodio ya se está produciendo.')
  active.add(lock)
  const startedAt=Date.now()
  const timing=createNikoTiming(root,hash(JSON.stringify(native?{ pin:deps.pin,native }:deps.pin)))
  const progress=async (phase:NonNullable<NikoPreview['progress']>['phase'],ordinal:number,
    estimate?:NonNullable<NikoPreview['progress']>['estimate'])=>{
    if(!deps.preview || signal.aborted)return
    const data=Buffer.alloc(0)
    try { await deps.preview({ kind:'progress',revision:planSha,sha:hash(data),data,ordinal,total,
      progress:{ phase,startedAt,phaseAt:Date.now(),...(estimate?{ estimate }:{}) } }) }
    catch { signal.throwIfAborted() }
  }
  try {
    signal.throwIfAborted()
    await mkdir(folder, { recursive:true })
    const contractPath=join(folder,'visual-staging-v1.json')
    const priorContract=timeline.cutAware?await optional(contractPath):undefined
    const staged=timeline.cutAware&&(!!priorContract||!await optional(join(folder,'shot-1.json')))
    const staging=staged?stagingReceipt(timeline.shots,planSha,priorContract):undefined
    if(staging){
      const { body }=staging
      if(!priorContract){
        const temp=contractPath+'.'+randomUUID()+'.tmp'
        try{
          await writeFile(temp,body,{ flag:'wx' })
          await rename(temp,contractPath)
        }finally{await rm(temp,{ force:true }).catch(()=>{})}
      }
    }
    if(deps.reviewPlan&&total>1){
      const path=join(folder,'causal-preflight-v1.json')
      const existing=await optional(path)
      if(existing){
        const receipt=JSON.parse(existing.toString()) as { version?:number;planSha?:string;evidence?:unknown;sha?:string }
        if(receipt.version!==1||receipt.planSha!==planSha||!receipt.evidence
          ||receipt.sha!==hash(JSON.stringify({ version:1,planSha,evidence:receipt.evidence })))
          throw new HarnessError('Recibo de continuidad predictiva invalido; preservar las tomas y revisar el plan.','PHOENIX_H3_PREFLIGHT_SEMANTIC')
      }else{
        const evidence=await deps.reviewPlan(plan,signal)
        signal.throwIfAborted()
        if(!evidence)throw new HarnessError('No hay evidencia causal de preflight. No se reserva GPU.','PHOENIX_H3_PREFLIGHT_SEMANTIC')
        const body={ version:1,planSha,evidence }
        const temp=path+'.'+randomUUID()+'.tmp'
        try{
          await writeFile(temp,JSON.stringify({ ...body,sha:hash(JSON.stringify(body)) }),{ flag:'wx' })
          await rename(temp,path)
        }finally{await rm(temp,{ force:true }).catch(()=>{})}
      }
    }
    const guidePolicyPath=join(folder,'opening-guide-policy-v1.json')
    const guidePolicy=await optional(guidePolicyPath)
    if(guidePolicy&&guidePolicy.toString()!=='{"version":1}')throw Error('Política de ancla inicial alterada.')
    const guideEnabled=Boolean(guidePolicy)||Boolean(!native&&timeline.cutAware&&deps.prepareOpeningGuide&&!await optional(join(folder,'shot-1.json')))
    if(guideEnabled&&!guidePolicy)await writeFile(guidePolicyPath,'{"version":1}',{ flag:'wx' })
    const store = createH3ReceiptStore(folder)
    await progress('references',0)
    // Publish saved reference candidates immediately, using the immutable plan
    // identity rather than the final render revision (which needs all anchors).
    const anchors=await prepareNikoAnchors(folder,plan,timeline,{ ...deps,
      ...(guideEnabled&&deps.prepareOpeningGuide?{ allowDeferredPairedOpening:true as const }:{}),previewReference:async(png)=>{
        if(!deps.preview||signal.aborted||!png.length||png.length>24_000_000)return
        try{await deps.preview({ kind:'reference',ordinal:0,total,revision:planSha,sha:hash(png),data:png })}
        catch{signal.throwIfAborted()}
      } },signal)
    const first=anchors.get(1)
    if(!first)throw Error('Falta referencia inicial.')
    const revision = timeline.cutAware
      ? anchoredNikoRevision(planSha,anchors)
      : hash(JSON.stringify({ planSha,groupSha:first.sha }))
    const repairs=await readShotRepairs(folder)
    if(repairs){
      if(!timeline.cutAware)throw Error('La reparación registrada requiere un plan con cortes independientes.')
      for(const record of Object.values(repairs.repairs))
        if(record.revision!==revision)throw Error('La reparación registrada pertenece a otra revisión del plan')
    }
    const preview = async (kind: NikoPreview['kind'], ordinal: number, data: Buffer, sha: string) => {
      if (!deps.preview || signal.aborted || data.length > 24_000_000 || hash(data) !== sha) return
      try { await deps.preview({ kind,ordinal,total,revision,sha,data }) }
      catch { signal.throwIfAborted() /* preview transport failure cannot invalidate accepted work */ }
    }
    // Reference previews are emitted during preparation, never duplicated after approval.
    const paths: string[] = []
    const observedMemory:AcceptedH3Continuity[]=[]
    const storyEvidence=()=>storyCheckpoint&&plan.series?{ storyEvidence:{ seriesId:plan.series.id,episode:plan.series.episode,
      revisionSha:storyCheckpoint.revisionSha,
      records:observedMemory.filter(r=>r.accepted.candidate.ordinal>=Math.max(1,storyCheckpoint.completed)) } }:{}
    let previous: Awaited<ReturnType<typeof store.accepted>> = undefined
    let previousMemory:Record<string,unknown>|undefined
    for(let ordinal=1;ordinal<=total;ordinal++) {
      const overridePath=join(folder,'join-override-'+ordinal+'.json')
      const override=await readJoinOverride(overridePath)
      const saved = await store.accepted(revision, ordinal)
      if(saved){
        const path = join(folder,'h3-receipts-v1','attempts',saved.candidate.attemptId,'video.mp4')
        if(override)timeline=applyJoinOverride(plan,timeline,ordinal,override,saved)
        previousMemory=await rememberNikoShot(folder,plan,timeline,saved)
        if(verifyAcceptedH3Continuity(previousMemory.structuredContinuity))observedMemory.push(previousMemory.structuredContinuity)
        paths.push(path); previous=saved
        if (deps.preview && saved.candidate.video.bytes <= 24_000_000) {
          await preview('accepted',ordinal,await readFile(path),saved.candidate.video.sha)
        }
        continue
      }
      const clock=timeline.shots[ordinal-1]
      if(!clock)throw Error('Reloj de toma ausente.')
      const currentSceneKey=/\[scene-id:\s*([a-z0-9][a-z0-9_-]{0,79})\]/u.exec(clock.scene)?.[1]
      const technicalExperience=formatAcceptedCinemaExperience(observedMemory,{ revisionSha:revision,beforeOrdinal:ordinal,
        ...(currentSceneKey?{ sceneKey:currentSceneKey }:{}) })
      const custody=/^\s*\[scene change\]/iu.test(clock.scene)?'':formatPhysicalCustodyEvidence(observedMemory,{
        revisionSha:revision,beforeOrdinal:ordinal,...(currentSceneKey?{ sceneKey:currentSceneKey }:{}) })

      const anchor=anchors.get(clock.baseOrdinal)
      if(!anchor)throw Error('Referencia de toma ausente.')
      const group=anchor.png,groupSha=anchor.sha
      const state={ location:'base-'+clock.baseOrdinal,castSha:groupSha,objectsSha:hash(anchor.prompt),
        styleSha:hash(plan.visualStyle??plan.videoPrompt) }
      const adaptiveCut=ordinal>1&&!clock.continuation&&clock.baseOrdinal!==ordinal
      const shotId=`shot-${ordinal}`, line=plan.dialogue?.[ordinal-1]?.trim() ?? ''
      const repair=repairs?.repairs[String(ordinal)]
      if(repair?.status==='accepted'&&!await store.accepted(revision,ordinal))
        throw Error('La reparación registrada de la toma '+ordinal+' no tiene recibo aceptado.')
      const sceneIdMarker=/\[scene-id:\s*[a-z0-9][a-z0-9_-]{0,79}\]/u.exec(clock.scene)?.[0]??''
      const speakerMarker=/\[speaker:\s*[^\]]+\]/iu.exec(clock.scene)?.[0]??''
      let scene=repair
        ? repair.replacementScene!==undefined
          ? [sceneIdMarker,speakerMarker,repair.replacementScene.trim(),
            'Start from the locked opening frame; keep the camera axis and physical state.'].filter(Boolean).join(' ')
          : clock.scene+' Editorial repair: '+repair.direction.trim()
            +' Start from the locked opening frame; keep the camera axis and physical state.'
        : staging?visualShot(clock,staging.legacy).action:clock.scene
      const delivery=repair?shotDelivery(plan.scenes[ordinal-1]??clock.scene,line,repair):deliveries[ordinal-1]
      if(repair){scene=scene.replace(/\[delivery:[^\]]*\]/giu,' ');if(delivery)scene+=' [delivery: '+delivery+']'}
      const bridgePriorClock=timeline.shots[ordinal-2]
      const bridgePrior=previous?.candidate
      const bridge=bridgePrior&&bridgePriorClock?await resolveObservedActionBridge(
        join(folder,shotId+(repair?'-repair-'+repairLineage(repair):'')+'-action-bridge-v1.json'),
        ordinal,scene,line,{ ...bridgePrior.video,path:join(folder,'h3-receipts-v1','attempts',bridgePrior.attemptId,'video.mp4'),
          frames:bridgePriorClock.deliveredFrames,lastKeptFrame:bridgePriorClock.keepFrames-1 },
        continuityContext(previousMemory),deps.reviewActionBridge,signal,
        !!await optional(join(folder,shotId+(repair?'-repair-'+repairLineage(repair):'')+'.json')),
        timeline.cutAware?nikoEditorialCut(clock,line):undefined,
      ):undefined
      if(bridge)scene=bridge.scene
      const bridgeContext=bridge?' Validated real opening: '+bridge.opening+'. Completed actions, do not replay: '
        +bridge.completed.join('; ').slice(0,850)+'. Pending actions: '+bridge.pending.join('; ').slice(0,850)+'. ':''
      const sceneKey=/\[scene-id:\s*([a-z0-9][a-z0-9_-]{0,79})\]/u.exec(scene)?.[1]
      const returningWide=sceneKey?selectLastApprovedWideAnchor(observedMemory,
        { revisionSha:revision,sceneKey,beforeOrdinal:ordinal }):undefined
      const speaker=line ? /\[speaker:\s*([^\]]+)\]/iu.exec(scene)?.[1]?.trim() : undefined
      if(line&&!speaker) throw Error('Falta nombre del hablante en el plan de dirección.')
      const voice = speaker ? resolveH3SpeakerVoice(plan.speakerVoices,speaker,!!plan.speakerVoices) : undefined
      let speakerPng:Buffer|undefined
      if(speaker){ speakerPng=timeline.cutAware?anchor.identities.get(speaker.normalize('NFKC').trim().toLowerCase())
        : refs.find(r=>r.name.trim().toLowerCase()===speaker.toLowerCase())?.png ?? await deps.resolveSpeaker?.(speaker,group,anchor.prompt)
      if(!speakerPng
        ||hash(speakerPng)===groupSha) throw Error('No hay referencia individual verificada para '+speaker) }
      const previo = previous?.candidate
      const prevDir = previo && join(folder,'h3-receipts-v1','attempts',previo.attemptId)
      const predecessor: Previous|undefined = clock.continuation && previo && prevDir ? { accepted:true,tailSpeechFree:true,mode:'pinned22',
        episodeId,shotId:previo.shotId,planRevisionSha:revision,runtimeSha:deps.pin.workerSha,
        latent:{ ...previo.latent,path:join(prevDir,'av.safetensors') },
        videoSha:previo.video.sha,trimHeadFrames:timeline.shots[ordinal-2]?.continuation?22:0,rawFrames:158 } : undefined
      const priorClock=timeline.shots[ordinal-2]
      const priorAnchor=priorClock?anchors.get(priorClock.baseOrdinal):undefined
      const priorState=priorClock&&priorAnchor?{ location:'base-'+priorClock.baseOrdinal,castSha:priorAnchor.sha,
        objectsSha:hash(priorAnchor.prompt),styleSha:hash(plan.visualStyle??plan.videoPrompt) }:undefined
      if(predecessor&&!priorState)throw Error('Missing accepted predecessor retention state.')
      const admission=selectH3Director({ planRevisionSha:revision,join:clock.continuation?'continue':'cut',start:state,
        ...(native?{ nativeQualification:native }:{}),
        ...(previo&&predecessor&&priorState?{ predecessor:{ shotId:previo.shotId,accepted:true,sha:previo.video.sha,end:priorState,
          latent:{ mode:'pinned22',format:'niko-h3-av-safetensors',path:'av.safetensors',sha:previo.latent.sha,
            verifiedBytesSha:previo.latent.sha,
            clipSha:previo.video.sha,shotId:previo.shotId,planRevisionSha:revision,
            bytes:previo.latent.bytes,pin:deps.pin,fps:24,sampleRate:48000,rawFrames:158,videoSteps:47,audioSteps:263 } } }:{}),
        references:[{ label:'group',role:'group',sha:groupSha },
          ...(speakerPng&&speaker?[{ label:speaker,role:'speaker' as const,sha:hash(speakerPng) }]:[])],
        ...(speaker?{ speech:{ speaker,voiceId:voice?.voice??plan.nativeAudio.voice,
          literal:line,startFrame:clock.continuation?30:8,endFrame:native?clock.keepFrames-2:134 } }:{}),
        fps:24,sampleRate:48000,pin:deps.pin,
        proofs:[{ mode:'pinned22',installed:true,available:true,evidence:'approved',pin:deps.pin,maxImageRefs:2,
          ...(native?{ nativeQualification:native }:{}) }] })
      if(admission.kind!=='render') throw Error(admission.detail)
      let openingGuide:Buffer|undefined
      const returningCast=ordinal>1&&!clock.continuation&&!timeline.shots[ordinal-2]?.cast.length&&clock.cast.length>0
      if(guideEnabled&&!clock.continuation&&ordinal>1&&previo&&prevDir){
        const previousClock=timeline.shots[ordinal-2]
        if(!previousClock||!deps.prepareOpeningGuide)throw Error('Ancla inicial guiada no disponible.')
        const prior={ ...previo.video,path:join(prevDir,'video.mp4'),frames:previousClock.deliveredFrames,lastKeptFrame:previousClock.keepFrames-1 }
        const guidePath=join(folder,shotId+(repair?'-repair-'+repairLineage(repair):'')+'-opening-guide-v1.png'),receiptPath=guidePath+'.json'
        const sameCast=(other:readonly string[])=>other.length===clock.cast.length&&clock.cast.every(name=>
          other.some(actor=>actor.normalize('NFKC').trim().toLowerCase()===name.normalize('NFKC').trim().toLowerCase()))
        const wideClock=returningCast?timeline.shots.slice(0,ordinal-2).findLast(c=>sameCast(c.cast)):undefined
        const wideReceipt=wideClock?await store.accepted(revision,wideClock.ordinal):undefined
        const historicalWide=wideClock&&wideReceipt?{ ...wideReceipt.candidate.video,
          path:join(folder,'h3-receipts-v1','attempts',wideReceipt.candidate.attemptId,'video.mp4'),
          frames:wideClock.deliveredFrames,lastKeptFrame:wideClock.keepFrames-1 }:undefined
        const identityBase={ revision,ordinal,previousVideoSha:prior.sha,previousFrame:prior.lastKeptFrame,
          anchorSha:anchor.sha,...(returningCast?{ returningCast:true as const }:{}),
          ...(historicalWide?{ historicalWideSha:historicalWide.sha,historicalWideFrame:historicalWide.lastKeptFrame }:{}),
          ...(repair?{ repairSha:repairLineage(repair) }:{} ) }
        // A compiler-only dialogue correction must not redesign an already
        // verified picture. Only the exact prior default repair is eligible;
        // bind all original reference hashes and the retained predecessor.
        let reusedGuide:{ png:Buffer;repairSha:string }|undefined
        if(repair?.direction===H3_ORDINAL_REPAIR_DIRECTION&&repair.replacementScene===undefined&&line.trim()){
          const priorRepairSha=repairLineage({ ordinal,direction:H3_ORDINAL_REPAIR_DIRECTION_V1 })
          const priorGuidePath=join(folder,shotId+'-repair-'+priorRepairSha+'-opening-guide-v1.png')
          const priorGuide=await optional(priorGuidePath),priorReceipt=await optional(priorGuidePath+'.json')
          if(priorGuide||priorReceipt){
            if(!priorGuide?.length||priorGuide.length>4*1024*1024||!priorReceipt
              ||priorReceipt.toString()!==JSON.stringify({ ...identityBase,repairSha:priorRepairSha,guideSha:hash(priorGuide) }))
              throw Error('Recibo de guía visual de reparación anterior alterado.')
            reusedGuide={ png:priorGuide,repairSha:priorRepairSha }
          }
        }
        const identity={ ...identityBase,...(reusedGuide?{ reusedGuideRepairSha:reusedGuide.repairSha }:{} ) }
        openingGuide=await optional(guidePath)
        const receipt=await optional(receiptPath)
        if(openingGuide||receipt){
          const expected=openingGuide?JSON.stringify({ ...identity,guideSha:hash(openingGuide) }):''
          if(!receipt||!openingGuide||receipt.toString()!==expected||reusedGuide&&!openingGuide.equals(reusedGuide.png))throw Error('Recibo de ancla inicial alterado.')
        }else if(reusedGuide){
          openingGuide=reusedGuide.png
          await writeFile(guidePath,openingGuide,{ flag:'wx' })
          await writeFile(receiptPath,JSON.stringify({ ...identity,guideSha:hash(openingGuide) }),{ flag:'wx' })
        }else{
          const observedStill=bridge?buildNikoObservedOpeningPrompt(
            bridge,clock,anchor.prompt,plan.visualStyle,anchor.deferredOpening===true):undefined
          const guidePrompt=observedStill?.prompt??(anchor.prompt+technicalExperience+continuityContext(previousMemory)+bridgeContext
            +(returningWide?' Historical scene-return wide anchor: accepted shot '+returningWide.ordinal+', frame '+returningWide.frame+'. It is prior staging evidence, not the current physical state.':'')
            +(repair?' Editorial continuity: '+repair.direction.trim():''))
          let lastFinding=''
          openingGuide=await deps.prepareOpeningGuide({ ordinal,group,prompt:guidePrompt,cast:clock.cast,
            ...(anchor.deferredOpening?{ deferredOpening:true as const }:{}),
            prior,references:anchor.returning,
            ...(observedStill&&!returningCast&&!historicalWide&&lockH3OpeningCamera(clock.scene+' '+clock.anchor)
              ?{ lockCamera:true as const }:{}),
            ...(returningCast?{ requireDistinctOpening:true as const }:{}),
            ...(historicalWide?{ historicalWide }:{}),
            ...(observedStill?{ editorialDirection:observedStill.editorialDirection }
              :repair?{ editorialDirection:repair.direction.trim() }:{}),
            onCandidate:async (review)=>{
              if(!review.png.length||review.png.length>4*1024*1024)throw Error('Invalid guide review image.')
              const sha=hash(review.png),reason=review.reason?.slice(0,500)
              const reviewRoot=guidePath+'.reviews'
              const record={ version:1,...identity,sha,stage:review.stage,status:review.status,reason,promptLength:guidePrompt.length }
              await persistNikoGuideReview(reviewRoot, sha, review.png, record)
              if(review.status!=='match')lastFinding=reason??review.status
            } })
          if(!openingGuide?.length||openingGuide.length>4*1024*1024)throw new HarnessError(
            'No se confirmó una composición inicial fiel al corte anterior. Se conservó el avance.'+(lastFinding?' Evidencia: '+lastFinding:''),
            'PHOENIX_H3_REFERENCE_REVIEW')
          await writeFile(guidePath,openingGuide,{ flag:'wx' })
          await writeFile(receiptPath,JSON.stringify({ ...identity,guideSha:hash(openingGuide) }),{ flag:'wx' })
        }
      }
      if(anchor.deferredOpening&&!clock.continuation&&!openingGuide)throw Error('Deferred opening was not verified.')
      const renderGroup=returningCast&&openingGuide?openingGuide:anchor.deferredOpening
        ?(openingGuide??await readDeferredOpening(folder,clock.baseOrdinal,anchor,revision,repairs)):group
      const pointer=join(folder,shotId+(repair?'-repair-'+repairLineage(repair):'')+'.json'), renderRoot=join(folder,'renders')
      await mkdir(renderRoot,{ recursive:true })
      let actorGuide:NikoActorVoiceGuide|undefined
      // A repaired, previously unapproved spoken shot can use the separately
      // authorized short guide without changing the original plan fingerprint.
      // Later untouched pending shots in that repair lineage use the same policy.
      const guidedRepair=!!deps.prepareActorVoice&&!!repairs&&Object.values(repairs.repairs).some(r=>r.ordinal<=ordinal)
      if((plan.actorVoiceGuide||guidedRepair)&&line){
        if(!speaker||!voice||!deps.prepareActorVoice)throw Error('Falta identidad vocal del hablante.')
        const following=timeline.shots[ordinal]?.continuation===true
        const deadline=nikoSpeechDeadline(clock.deliveredFrames,clock.deliveredFrames-clock.keepFrames,following)
        actorGuide=await deps.prepareActorVoice({ folder,revision,ordinal,speaker,style:voice.voice,...(delivery?{ delivery }:{}),
          appearance:voice.speakerAppearance,language:plan.nativeAudio.language,line,
          maxSeconds:deadline-.10,recovered:!!await optional(pointer) },signal)
      }

      const canRecoverPrequeue=async(attemptId:string)=>{
        const prior=join(renderRoot,attemptId)
        const failure=await optional(join(prior,'prequeue-failure.json'))
        const mark:unknown=failure ? JSON.parse(failure.toString()) : undefined
        const expected={ attemptId,episodeId,shotId,planRevisionSha:revision,modelSha:deps.pin.checkpointSha,
          runtimeSha:deps.pin.workerSha,previousAcceptedLatentSha:predecessor?.latent.sha??null }
        return verifiedNikoPrequeueFailure(mark,expected)
          && !await optional(join(prior,'queued.json')) && !await optional(join(prior,'candidate.json'))
      }
      // The pinned worker writes comfy.log only in finally, after awaiting
      // process closure. Legacy queued attempts with exact receipts and that
      // closure witness may be retried once, never overwritten or approved.
      const canRecoverPostqueue=async(attemptId:string)=>{
        const prior=join(renderRoot,attemptId)
        const prepared=await readJoinOverride(join(prior,'attempt.json'))
        const queued=await readJoinOverride(join(prior,'queued.json'))
        const expected={ attemptId,episodeId,shotId,planRevisionSha:revision,modelSha:deps.pin.checkpointSha,
          runtimeSha:deps.pin.workerSha,previousAcceptedLatentSha:predecessor?.latent.sha??null }
        if(!prepared||!queued||prepared.status!=='prepared'||queued.status!=='queued'
          ||typeof prepared.graphSha!=='string'||!/^[a-f0-9]{64}$/u.test(prepared.graphSha)
          ||queued.graphSha!==prepared.graphSha
          ||typeof queued.promptId!=='string'||!/^[a-f0-9-]{36}$/u.test(queued.promptId)
          ||!Object.entries(expected).every(([key,value])=>prepared[key]===value&&queued[key]===value)
          ||await optional(join(prior,'candidate.json')))return false
        const log=await lstat(join(prior,'comfy.log')).catch((e)=>{if(missing(e))return undefined;throw e})
        const queueInfo=await lstat(join(prior,'queued.json'))
        if(!log?.isFile()||log.isSymbolicLink()||log.nlink!==1||log.size===0||log.size>256*1024||log.mtimeMs<queueInfo.mtimeMs)return false
        // If a candidate video actually finished, do not discard it. Recovery
        // must certify that file rather than ordering another render.
        const outputs=await readdir(join(prior,'output')).catch((e)=>{if(missing(e))return [];throw e})
        return !outputs.some(name=>/\.mp4$/iu.test(name))
      }
      for(;;){
        signal.throwIfAborted()
        const pending=await optional(pointer)
        if(override&&!pending)throw Error('Falta el intento exacto de la unión adaptada.')
        let attemptId:string
        let recovered:Buffer|undefined
        let retryOf:string|undefined
        let prequeueRetryOf:string|undefined
        let postqueueRetryOf:string|undefined
        if(pending){
          const selected=JSON.parse(pending.toString()) as {
            attemptId:string
            retryOf?:string
            prequeueRetryOf?:string
            postqueueRetryOf?:string
          }
          attemptId=selected.attemptId
          if(override&&override.attemptId!==attemptId)throw Error('Intento distinto de la unión adaptada.')
          retryOf=selected.retryOf
          if(retryOf!==undefined && (!/^[a-f0-9-]{36}$/u.test(retryOf) || retryOf===attemptId))throw Error('Reintento previo inválido.')
          if(!/^[a-f0-9-]{36}$/u.test(attemptId)) throw Error('Intento previo inválido.')
          if(retryOf){
            const proof=await optional(join(folder,'h3-receipts-v1','attempts',retryOf,'confirmed-mismatch.json'))
            const mark=proof ? JSON.parse(proof.toString()) as Record<string,unknown> : undefined
            if(mark?.status!=='confirmed-mismatch' || mark.attemptId!==retryOf || mark.planRevisionSha!==revision
              || mark.shotId!==shotId)throw Error('No se verificó el origen del reintento.')
          }
          prequeueRetryOf=selected.prequeueRetryOf
          if(prequeueRetryOf!==undefined && (!/^[a-f0-9-]{36}$/u.test(prequeueRetryOf) || prequeueRetryOf===attemptId
            || !await canRecoverPrequeue(prequeueRetryOf)))throw Error('No se verificó el origen del reintento de arranque.')
          postqueueRetryOf=selected.postqueueRetryOf
          if(postqueueRetryOf!==undefined && (!/^[a-f0-9-]{36}$/u.test(postqueueRetryOf) || postqueueRetryOf===attemptId
            || !await canRecoverPostqueue(postqueueRetryOf)))throw Error('No se verificó el origen del reintento posterior a la cola.')
          const prior=join(renderRoot,attemptId)
          recovered=await optional(join(prior,'candidate.json'))
          // A retry pointer can reach disk before the isolated attempt directory.
          const unstartedRetry=(retryOf||prequeueRetryOf||postqueueRetryOf) && !await lstat(prior).catch((e)=>{
            if(!missing(e))throw e
            return undefined
          })
          if(override&&!recovered)throw Error('Falta el candidato de la unión adaptada.')
          if(!recovered && !unstartedRetry){
            if(await canRecoverPrequeue(attemptId)){
              if(prequeueRetryOf||postqueueRetryOf)throw Error('Se agotó el único reintento de arranque; se conservó el avance.')
              await replaceNikoPointer(pointer,randomUUID(),retryOf,attemptId)
            }else if(await canRecoverPostqueue(attemptId)){
              if(prequeueRetryOf||postqueueRetryOf)throw Error('Se agotó el único reintento del render; se conservó el avance.')
              await replaceNikoPointer(pointer,randomUUID(),retryOf,undefined,attemptId)
            }else throw Error('Intento previo incompleto; se conserva para recuperación.')
            continue
          }
        }else{attemptId=randomUUID();await writeFile(pointer,JSON.stringify({ attemptId }),{ flag:'wx' })}
        let protectEarlierSound=false,repairCustody=false,guideOnlyRepair=false
        if(retryOf){
          const prior=await optional(join(folder,'h3-receipts-v1','attempts',retryOf,'confirmed-mismatch.json'))
          if(prior){
            const mismatch=JSON.parse(prior.toString()) as { measuredSoundLoss?:unknown;reason?:unknown }
            protectEarlierSound=mismatch.measuredSoundLoss===true
            guideOnlyRepair=!!actorGuide&&typeof mismatch.reason==='string'&&/Diálogo incorrecto corroborado\./u.test(mismatch.reason)
            // The verified receipt identifies the defect class. Do not pass
            // free-form reviewer instructions or quoted dialogue to MiniMax.
            repairCustody=typeof mismatch.reason==='string'&&/^props:|\b(?:ownership transferred|unmotivated handover|holder changed)\b/iu.test(mismatch.reason)
          }
        }
        let candidate: Candidate
        if(recovered){candidate=JSON.parse(recovered.toString()) as Candidate}
        else {
          const prompt=buildNikoShotPrompt(plan,ordinal,scene,line,speaker,voice?.voice,{
            ...(actorGuide?{ actorSeconds:actorGuide.seconds,...(guideOnlyRepair?{ guideOnlyRepair:true }:{} ) }:{}),
            cast:clock.cast,speakerReference:!!speakerPng,continuation:clock.continuation,
            ...(deps.plainDialogue?{ plainDialogue:true }:{}),
            deliveredFrames:clock.deliveredFrames,keepFrames:clock.keepFrames,
            followingContinuation:timeline.shots[ordinal]?.continuation===true,openingGuide:!!openingGuide||adaptiveCut,
            anchorDescription:clock.anchor||anchor.prompt,...(protectEarlierSound?{ protectEarlierSound:true }:{}),
            ...(custody?{ physicalCustody:custody }:{}),...(repairCustody?{ repairCustody:true }:{}) })
          let renderFailure:{ error:unknown }|undefined
          try{
            const remaining=timeline.shots.slice(ordinal-1)
              .map((shot,index)=>nikoRenderClass(shot.continuation,!!plan.dialogue?.[ordinal-1+index]?.trim()))
            await progress('rendering',ordinal,deps.preview?await timing.estimate(remaining):undefined)
            candidate=await deps.lease(()=>deps.render({ attemptId,
              attemptRoot:renderRoot,episodeId,shotId,planRevisionSha:revision,prompt,seed:repair?(retryOf?45:44):retryOf?43:42,
              group:renderGroup,speaker:speakerPng,openingGuide,predecessor,...(actorGuide?{ voiceGuide:actorGuide }:{}),
              ...(native?{ nativeQualification:native }:{}) }).catch((error:unknown)=>{
              renderFailure={ error }
              throw error
            }))
          }catch(error){
            signal.throwIfAborted()
            if(!renderFailure || !Object.is(error,renderFailure.error))throw error
            if(await canRecoverPrequeue(attemptId)){
              if(prequeueRetryOf||postqueueRetryOf)throw Error('Se agotó el único reintento de arranque; se conservó el avance.',{ cause:error })
              await replaceNikoPointer(pointer,randomUUID(),retryOf,attemptId)
            }else if(await canRecoverPostqueue(attemptId)){
              if(prequeueRetryOf||postqueueRetryOf)throw Error('Se agotó el único reintento del render; se conservó el avance.',{ cause:error })
              await replaceNikoPointer(pointer,randomUUID(),retryOf,undefined,attemptId)
            }else throw error
            continue
          }
        }
        if(candidate.attemptId!==attemptId
          ||candidate.episodeId!==episodeId
          ||candidate.shotId!==shotId
          ||candidate.planRevisionSha!==revision
          ||candidate.runtimeSha!==deps.pin.workerSha
          ||candidate.status!=='candidate'
          ||candidate.modelSha!==deps.pin.checkpointSha
          ||candidate.previousAcceptedLatentSha!==(predecessor?.latent.sha??null)
          ||candidate.actorVoiceGuideSha!==actorGuide?.sha
          ||candidate.fps!==24
          ||candidate.rawFrames!==admission.clocks.rawFrames
          ||candidate.trimHeadFrames!==admission.clocks.trimHead
          ||candidate.trimTailFrames!==0
          ||candidate.deliveredFrames!==admission.clocks.deliveredFrames
          ||candidate.audioSampleRate!==32000
          ||Math.abs(candidate.audioSamples-candidate.deliveredFrames*32000/24)>1) throw Error('Recibo o reloj del worker incorrecto.')
        const dir=join(folder,'h3-receipts-v1','attempts',attemptId)
        await mkdir(dir,{ recursive:true })
        for(const [source,name] of [[candidate.video.path,'video.mp4'],[candidate.latent.path,'av.safetensors']] as const){
          await copyFile(source,join(dir,name),constants.COPYFILE_EXCL).catch((e)=>{if(e.code!=='EEXIST')throw e})}
        const receipt: H3Candidate={ attemptId,planSha:revision,ordinal,shotId,
          video:{ sha:candidate.video.sha,bytes:candidate.video.bytes },
          latent:{ sha:candidate.latent.sha,bytes:candidate.latent.bytes },
          ...(previous?{ parent:{ ordinal:ordinal-1,acceptanceSha:previous.acceptanceSha } }:{}) }
        const recorded=await store.recordCandidate(receipt)
        await timing.record(nikoRenderClass(clock.continuation,!!line),attemptId,candidate.wallSeconds)
        const previewBytes=deps.preview && candidate.video.bytes<=24_000_000 ? await readFile(join(dir,'video.mp4')) : undefined
        if(previewBytes)await preview('candidate',ordinal,previewBytes,candidate.video.sha)
        const inspection=' Candidato local sin aprobar. Para inspeccionarlo no pidas la ruta al usuario. '
          +'Usa video_media_inspect si está disponible. Archivo: '+JSON.stringify(join(dir,'video.mp4'))+' SHA-256: '+candidate.video.sha
        const verdictPath=join(dir,'confirmed-mismatch.json')
        const priorVerdict=await optional(verdictPath)
        const verdictId={ attemptId,shotId,planRevisionSha:revision,
          videoSha:candidate.video.sha,latentSha:candidate.latent.sha }
        const stored=priorVerdict ? JSON.parse(priorVerdict.toString()) as Record<string,unknown> : undefined
        if(stored && (stored.status!=='confirmed-mismatch'
          || !Object.entries(verdictId).every(([key,value])=>stored[key]===value)))throw Error('Veredicto previo inválido.')
        await progress('review',ordinal)
        const recoveredAdaptation=override?applyJoinOverride(plan,timeline,ordinal,override,{
          ...recorded,acceptanceSha:hash(JSON.stringify(recorded)) }):undefined
        let reverify=false
        let priorRecheck:Awaited<ReturnType<NikoProductionDeps['verify']>>|undefined
        // v3 binds explicit frame evidence labels, not another blind render. Preserve the
        // prior start/result markers and exact rejected candidate evidence unchanged.
        const recheckPath=join(dir,'late-overlap-reverification-v3-result.json')
        if(!recoveredAdaptation&&stored&&legacyLateOnly(stored)&&line&&timeline.shots[ordinal]?.continuation===true){
          const marker=join(dir,'late-overlap-reverification-v3.json')
          const began=await readJoinOverride(marker)
          const report=await readJoinOverride(recheckPath)
          const identity={ ...verdictId,verifier:'labeled-visual-v3' }
          if(began&&(!Object.entries(identity).every(([key,value])=>began[key]===value)
            ||began.status!=='reverification-started'))throw Error('Recibo de revisión alterado.')
          if(report){
            if(!began||!Object.entries(identity).every(([key,value])=>report[key]===value)
              ||report.status!=='reverification-result'||!report.check||typeof report.check!=='object')throw Error('Resultado de revisión alterado.')
            const evidence=report.check as Awaited<ReturnType<NikoProductionDeps['verify']>>
            if(typeof evidence.picture!=='boolean'||typeof evidence.voice!=='boolean'||typeof evidence.tailSpeechFree!=='boolean'
              ||typeof evidence.confirmedMismatch!=='boolean'||(evidence.reason!==undefined&&typeof evidence.reason!=='string')
              ||[evidence.lateOverlap,evidence.lateTail].some(b=>b&&(!Number.isFinite(b.start)||!Number.isFinite(b.end)||b.start<0||b.end<=b.start)))throw Error('Evidencia de revisión inválida.')
            priorRecheck=evidence
          }else if(!began){
            await writeJoinOverride(marker,{ ...identity,status:'reverification-started' })
            reverify=true
          }
        }
        const nativeAudioLanguage=plan.nativeAudio.language
        const reviewCandidate=()=>deps.verify({ candidate:{ ...candidate,video:{ ...candidate.video,path:join(dir,'video.mp4') } }, ...(actorGuide?{ actorGuide }:{}),
          scene,line,speaker,group:openingGuide??renderGroup,speakerPng,language:nativeAudioLanguage,
          trimTailFrames:clock.deliveredFrames-clock.keepFrames,
          followingContinuation:timeline.shots[ordinal]?.continuation===true,
          timeline:{ ordinal,previousScene:timeline.shots[ordinal-2]?.scene,
            ...(previousMemory?{
              previousObservation:(bridgeContext+technicalExperience+continuityContext(previousMemory)).slice(0,4000),
            }:{}),
            futureScenes:timeline.shots.slice(ordinal,ordinal+3).map(s=>s.scene),
            visualStyle:plan.visualStyle,...(timeline.cutAware?{ visibleCast:clock.cast }:{}),
            ...(!clock.continuation?{ openingAnchor:clock.anchor }:{}) },
          ...(anchor.returning.length?{ identityRefs:anchor.returning }:{}),
          prior:previo&&prevDir?{ ...previo.video,path:join(prevDir,'video.mp4'),
            frames:timeline.shots[ordinal-2]?.deliveredFrames??158,
            lastKeptFrame:(timeline.shots[ordinal-2]?.keepFrames??158)-1 }:undefined })
        // One independent recheck of a nonconclusive candidate, never another render.
        // A durable terminal record prevents the same uncertainty from looping over turns.
        const unclearStart=join(dir,'inconclusive-reverification-v1-start.json')
        const unclearFinal=join(dir,'inconclusive-reverification-v1-result.json')
        const unclearId={ ...verdictId,verifier:'same-candidate-v1' }
        const beganUnclear=await readJoinOverride(unclearStart)
        const endedUnclear=await readJoinOverride(unclearFinal)
        const boundUnclear=(row:Record<string,unknown>)=>Object.entries(unclearId).every(([key,value])=>row[key]===value)
        if(beganUnclear&&(!boundUnclear(beganUnclear)||beganUnclear.status!=='reverification-started'))
          throw Error('Recibo de revisión no concluyente alterado.')
        if(endedUnclear&&(!beganUnclear||!boundUnclear(endedUnclear)||endedUnclear.status!=='still-inconclusive'
          ||typeof endedUnclear.reason!=='string'||endedUnclear.reason.length>500))
          throw Error('Resultado de revisión no concluyente alterado.')
        // A pre-upgrade inconclusive speech receipt can be reopened once
        // against the exact same bytes. Keep both historical receipts intact.
        const upgrade=join(dir,'timed-dialogue-v2-start.json')
        const speechUpgrade=!stored&&beganUnclear&&endedUnclear?.reason==='Audio no concluyente.'
          &&line.trim()&&!await readJoinOverride(upgrade)
        if(speechUpgrade)await writeJoinOverride(upgrade,{ ...verdictId,verifier:'timed-dialogue-v2' })
        // A candidate sealed by the earlier coarse verifier may receive one
        // exact-byte review by the newer dense narrative verifier. Keep the old
        // receipts intact; new-version inconclusive results remain terminal.
        const narrativeUpgradePath=join(dir,'dense-narrative-v2-start.json')
        const narrativeUpgrade=!stored&&deps.denseNarrativeRecovery===true&&!!beganUnclear
          &&typeof endedUnclear?.reason==='string'&&/^narrative:/iu.test(endedUnclear.reason)
          &&endedUnclear.denseNarrativeRecovery!==true&&!await readJoinOverride(narrativeUpgradePath)
        if(narrativeUpgrade)await writeJoinOverride(narrativeUpgradePath,{ ...verdictId,verifier:'dense-narrative-v2' })
        if(!stored&&beganUnclear&&!speechUpgrade&&!narrativeUpgrade)throw new HarnessError(
          'Toma '+ordinal+': se conservó el candidato. No se pudo confirmar la revisión independiente acotada. '
          +(typeof endedUnclear?.reason==='string'?endedUnclear.reason:'La revisión anterior fue interrumpida; no se genera otro video.')+inspection,
          'PHOENIX_H3_QA_TERMINAL')
        // A verified ambience-only mismatch must not consume the generic
        // full-shot retry or overwrite the valid dialogue/picture. The saved
        // candidate remains available for a source-aware local audio repair.
        const ambientPath=join(dir,'retained-ambient-seam-v1.json')
        const ambientScope=previo&&prevDir&&priorClock?{
          previous:{ ...previo.video,path:join(prevDir,'video.mp4'),frames:priorClock.deliveredFrames },
          following:{ ...candidate.video,path:join(dir,'video.mp4'),frames:candidate.deliveredFrames },
          previousEndFrame:priorClock.keepFrames,nextStartFrame:0 as const,
        }:undefined
        const ambientFailure=(delta:number):never=>{throw new HarnessError(
          'Empalme acústico toma '+ordinal+': salto de ambiente '+delta.toFixed(2)+' dB en el fotograma retenido. '
          +'Se conserva la toma y el diálogo; requiere reparación localizada del ambiente, sin regenerar el video.',
          'PHOENIX_H3_QA_TERMINAL')}
        const savedAmbient=await readJoinOverride(ambientPath)
        if(savedAmbient){
          const measured=ambientScope&&validateNikoAmbientMeasurement(savedAmbient.measurement,ambientScope)
          if(!measured||!Object.entries(verdictId).every(([key,value])=>savedAmbient[key]===value)
            ||savedAmbient.status!==(measured.passed?'match':'mismatch')
            ||!ambientScope||!verifyNikoAmbientSpeechProof(savedAmbient.speechProof,ambientScope,plan.dialogue?.[ordinal-2]?.trim()??'',line))
            throw Error('Recibo acústico de empalme alterado.')
          if(!measured.passed)ambientFailure(measured.deltaDb)
        }
        let check=recoveredAdaptation&&override ? { picture:true,voice:true,tailSpeechFree:false,confirmedMismatch:true,
          reason:undefined,lateOverlap:override.kind==='late-overlap-cut'?override.bounds as { start:number;end:number }:undefined,
          lateTail:override.kind==='late-tail-extension'?override.bounds as { start:number;end:number }:undefined }
          : priorRecheck??(stored&&!reverify ? { picture:false,voice:false,tailSpeechFree:false,confirmedMismatch:true,
            reason:undefined,lateOverlap:undefined,lateTail:undefined }
            : await reviewCandidate())
        if(!stored&&!beganUnclear&&!reverify&&!priorRecheck&&!recoveredAdaptation&&check.confirmedMismatch!==true
          &&(!check.picture||!check.voice||!check.tailSpeechFree||('tailSoundComplete' in check&&check.tailSoundComplete===false))){
          await writeJoinOverride(unclearStart,{ ...unclearId,status:'reverification-started',
            reason:check.reason?.replace(/[\u0000-\u001f]/gu,' ').slice(0,500)??'',
            ...(deps.denseNarrativeRecovery?{ denseNarrativeRecovery:true }:{}) })
          signal.throwIfAborted()
          check=await reviewCandidate()
          if(check.confirmedMismatch!==true&&(!check.picture||!check.voice||!check.tailSpeechFree
            ||('tailSoundComplete' in check&&check.tailSoundComplete===false)))
            await writeJoinOverride(unclearFinal,{ ...unclearId,status:'still-inconclusive',
              reason:check.reason?.replace(/[\u0000-\u001f]/gu,' ').slice(0,500)??'',
              ...(deps.denseNarrativeRecovery?{ denseNarrativeRecovery:true }:{}) })
        }
        if(reverify)await writeJoinOverride(recheckPath,{ ...verdictId,verifier:'labeled-visual-v3',status:'reverification-result',
          check:{ ...check,confirmedMismatch:check.confirmedMismatch===true,reason:check.reason?.slice(0,500) } })
        if('ambientSeam' in check&&check.ambientSeam
          &&(check.ambientSeam.status==='match'||check.ambientSeam.status==='mismatch')){
          const measured=ambientScope&&validateNikoAmbientMeasurement(check.ambientSeam.measurement,ambientScope)
          if(!measured||check.ambientSeam.status!==(measured.passed?'match':'mismatch')
            ||!ambientScope||!verifyNikoAmbientSpeechProof(check.ambientSeam.speechProof,ambientScope,plan.dialogue?.[ordinal-2]?.trim()??'',line))
            throw Error('Medición acústica de empalme inválida.')
          if(!savedAmbient)await writeJoinOverride(ambientPath,{ ...verdictId,status:check.ambientSeam.status,
            measurement:measured,speechProof:check.ambientSeam.speechProof })
          if(!measured.passed)ambientFailure(measured.deltaDb)
        }
        const lateBounds=check.lateOverlap??check.lateTail
        const adaptationKind=check.lateOverlap?'late-overlap-cut':'late-tail-extension'
        const adapted=check.picture&&check.voice&&!check.tailSpeechFree&&lateBounds&&check.confirmedMismatch===true
          ? (check.lateOverlap?adaptNikoLateOverlap(plan,timeline,ordinal,lateBounds)
            :adaptNikoLateTail(plan,timeline,ordinal,lateBounds)) : undefined
        if(override&&!adapted)throw Error('No se pudo verificar la unión adaptada existente; se conserva el candidato.')
        if(adapted&&lateBounds){
          const acceptanceSha=hash(JSON.stringify(recorded))
          const marker={ version:1,kind:adaptationKind,planRevisionSha:revision,ordinal,
            attemptId,candidateSha:recorded.candidateSha,videoSha:candidate.video.sha,latentSha:candidate.latent.sha,
            acceptanceSha,previousTimelineSha:timelineSha(timeline),nextTimelineSha:timelineSha(adapted),
            bounds:lateBounds,picture:true,voice:true }
          await writeJoinOverride(overridePath,marker)
          timeline=adapted
        }
        if(!check.picture || !check.voice || (!check.tailSpeechFree&&!adapted) || ('tailSoundComplete' in check&&check.tailSoundComplete===false)){
          if(check.confirmedMismatch!==true){
            const pending=[
              !check.picture?'comprobación visual':'', !check.voice?'verificación del diálogo':'',
              !check.tailSpeechFree?'margen de audio antes del corte':'',
              'tailSoundComplete' in check&&check.tailSoundComplete===false?'cierre acústico':'',
            ].filter(Boolean).join(', ')
            throw new HarnessError('Toma '+ordinal+': se conservó el candidato. No se pudo confirmar '+pending
              +'. '+(check.reason?.replace(/[\u0000-\u001f]/gu,' ').slice(0,240)??'')
              +' Si el inspector del candidato exacto confirma palabras distintas del guion, usa standaloneRepair de esta toma con la frase original y conserva las referencias, sin pedir otra autorización. Si la evidencia sigue incierta, no apruebes ni inicies otro plan.'+inspection,
            'PHOENIX_H3_QA_TERMINAL')
          }
          if(!stored){
            const temp=verdictPath+'.'+randomUUID()+'.tmp'
            try{
              const reason=check.reason?.replace(/[\u0000-\u001f]/gu,' ').slice(0,240)
              await writeFile(temp,JSON.stringify({ ...verdictId,status:'confirmed-mismatch',reason,...('measuredSoundLoss' in check&&check.measuredSoundLoss===true?{ measuredSoundLoss:true }:{}) }),{ flag:'wx' })
              await rename(temp,verdictPath)
            }finally{await rm(temp,{ force:true }).catch(()=>{})}
          }
          if(previewBytes)await preview('rejected',ordinal,previewBytes,candidate.video.sha)
          if(retryOf||reverify||priorRecheck)throw new HarnessError('Toma '+ordinal+': defecto confirmado tras el único reintento. '
            +(ordinal-1)+' de '+total+' tomas anteriores verificadas. '
            +(check.reason?.replace(/[\u0000-\u001f]/gu,' ').slice(0,500)??'No hay evidencia suficiente para adaptar la unión.')+' '
            +'Se conservaron ambos candidatos. No iniciar otro plan. '
            +(retryOf&&ordinal===total&&ordinal>1&&timeline.cutAware&&!clock.continuation
              ?'Revisa solo esta ultima toma independiente con standaloneRepair, correccion concreta en ingles y el dialogo original. Conserva el prefijo. No esperes otro mensaje.'
              :retryOf&&ordinal>1&&ordinal<total&&timeline.cutAware&&!clock.continuation
                ?'Repara esta toma intermedia en su lugar con standaloneRepair {ordinal,direction}; el Host conserva el prefijo aprobado y reanuda el avance guardado automaticamente.'
                :'Informa al usuario o reanuda el avance guardado segun la evidencia.'),
          'PHOENIX_H3_QA_TERMINAL')
          await replaceNikoPointer(pointer,randomUUID(),attemptId,prequeueRetryOf,postqueueRetryOf)
          continue
        }
        previous=await store.accept(recorded,async()=>({ decision:'verified',picture:true,voice:true,clocks:true }))
        if(repairs){
          const priorRepair=repairs.repairs[String(ordinal)]
          if(priorRepair)repairs.repairs[String(ordinal)]={ ...priorRepair,status:'accepted',acceptedAttemptId:attemptId }
          await writeShotRepairs(folder,repairs)
        }
        const memory=await rememberNikoShot(folder,plan,timeline,previous,'continuityFindings' in check?check.continuityFindings:undefined,
          'worldObservation' in check?check.worldObservation:undefined)
        if(verifyAcceptedH3Continuity(memory.structuredContinuity))observedMemory.push(memory.structuredContinuity)
        const acceptedPath=join(dir,'video.mp4')
        paths.push(acceptedPath)
        if (previewBytes) await preview('accepted',ordinal,previewBytes,previous.candidate.video.sha)
        break
      }
      if(ordinal<total) return { completed:ordinal,total,...storyEvidence() }
    }
    const output=join(folder,'master.mp4')
    if(!await optional(output)) {
      const empty=Buffer.alloc(0)
      await preview('assembly',total,empty,hash(empty))
      await progress('assembly',total)
      await deps.assemble(paths,output,timeline.targetFrames,timeline.shots)
    }
    const joinedSpeech=deps.reviewAssembledAudio&&total>1&&plan.nativeAudio!==undefined
    if(joinedSpeech)await progress('review',total)
    const audioWarning=requireNikoMasterAudio(
      joinedSpeech?await deps.reviewAssembledAudio?.(output,timeline.targetFrames,timeline.shots):undefined)
    const anchorRefs=await masterAnchorReferences(folder,anchors,revision,repairs)
    const canReviewSeam=deps.reviewAssembledVisual&&total>1
    if(canReviewSeam&&!joinedSpeech)await progress('review',total)
    const visualReview=canReviewSeam
      ?await deps.reviewAssembledVisual?.(output,timeline.targetFrames,timeline.shots,anchorRefs,timeline.continuity):undefined
    if(canReviewSeam&&visualReview?.status!=='consistent-samples')throw new HarnessError(
      'Area de mejora: el candidato montado y sus tomas se conservaron, pero NO ES ENTREGA APROBADA. '
      +'Continuidad fisica del montaje pendiente: '+(visualReview?.reason??'No se pudo verificar el montaje.')
      +' Inspeccionar los empalmes indicados y reparar solo la accion y dependencias afectadas si se confirma el defecto.',
      'PHOENIX_H3_QA_TERMINAL')
    const finishWarning=[timeline.finishWarning,audioWarning,visualReview?.reason].filter(Boolean).join(' ')
    await progress('done',total)
    return { completed:total,total,master:output,...(finishWarning?{ finishWarning }:{}),...storyEvidence() }
  } finally { active.delete(lock) }
}

/** Repairs one shot of a cut-aware plan in place: the accepted prefix is conserved,
 * the repaired take gets its own lineage and pending shots resume automatically. */
export async function repairNikoShot(root:string,plan:Plan,
  repair:NikoShotRepair,signal:AbortSignal,
  deps:NikoProductionDeps):Promise<{ completed:number;total:number;master?:string;finishWarning?:string }>{
  signal.throwIfAborted()
  if(!repairDirectionValid(repair.direction))throw Error('Dirección de reparación inválida.')
  if(!repairSceneValid(repair.replacementScene))throw Error('La escena de sustitución de reparación es inválida.')
  if(!Number.isSafeInteger(repair.ordinal))throw Error('El ordinal de reparación debe ser un entero seguro.')
  const timeline=compileNikoTimeline(plan)
  const total=timeline.shots.length
  if(repair.ordinal<1||repair.ordinal>total)
    throw Error('El ordinal de reparación está fuera del plan: debe estar entre 1 y '+total+'.')
  if(repair.ordinal===total)return repairNikoLastIndependent(root,plan,repair,signal,deps)
  if(repair.resumeOnly)throw Error('La revalidacion guardada solo admite la toma final independiente.')
  if(total<2||!timeline.cutAware)
    throw Error('La reparación de una toma intermedia requiere un plan con cortes independientes.')
  const clock=timeline.shots[repair.ordinal-1]
  if(!clock||clock.continuation)
    throw Error('La toma indicada continúa la anterior; no admite reparación independiente.')
  const originalLine=plan.dialogue?.[repair.ordinal-1]?.trim()??''
  shotDelivery(plan.scenes[repair.ordinal-1]??clock.scene,originalLine,repair)
  if(repair.replacementScene!==undefined&&originalLine&&!/\[speaker:\s*[^\]]+\]/iu.test(clock.scene))
    throw Error('La toma original con diálogo no declara hablante; usa direction en su lugar.')
  const planSha = savedIndependentPlanSha(plan, deps)
  const folder=join(root,planSha.slice(0,32))
  const savedFolder=await lstat(folder).catch((error)=>{if(!missing(error))throw error;return undefined})
  if(!savedFolder)throw Error('No hay una producción guardada de este plan para reparar.')
  const noDraw=async()=>{throw Error('Falta una referencia original; no se regenerará un artefacto aceptado.')}
  const anchors=await prepareNikoAnchors(folder,plan,timeline,{ ...deps,
    ...(deps.prepareOpeningGuide?{ allowDeferredPairedOpening:true as const }:{}),drawGroup:noDraw,drawScene:noDraw,
    resolveSpeaker:noDraw,reframeScene:noDraw },signal)
  const revision=anchoredNikoRevision(planSha,anchors)
  const store=createH3ReceiptStore(folder)
  if(await store.accepted(revision,repair.ordinal))return produceNikoDirector(root,plan,signal,deps)
  for(let later=repair.ordinal+1;later<=total;later++)
    if(await store.accepted(revision,later))throw Error('Estado inconsistente: hay tomas posteriores ya verificadas; no se regenerará ninguna.')
  const repairs:ShotRepairRegistry=(await readShotRepairs(folder))??{ version:1,repairs:{} }
  const lineage=repairLineage(repair)
  const existing=repairs.repairs[String(repair.ordinal)]
  if(existing&&existing.revision===revision&&repairLineage(existing)===lineage&&existing.status==='accepted')
    return produceNikoDirector(root,plan,signal,deps)
  const pointerPath=join(folder,'shot-'+repair.ordinal+'.json')
  const pending=await optional(pointerPath)
  const pointer=pending?JSON.parse(pending.toString()) as { attemptId?:string;retryOf?:string }:undefined
  const findings:string[]=[]
  for(const id of [pointer?.attemptId,pointer?.retryOf]){
    if(typeof id!=='string'||!/^[a-f0-9-]{36}$/u.test(id))continue
    const mark=await optional(join(folder,'h3-receipts-v1','attempts',id,'confirmed-mismatch.json'))
    if(!mark)continue
    const parsed=JSON.parse(mark.toString()) as { status?:unknown;attemptId?:unknown;planRevisionSha?:unknown;reason?:unknown }
    if(parsed.status==='confirmed-mismatch'&&parsed.attemptId===id&&parsed.planRevisionSha===revision
      &&typeof parsed.reason==='string'&&parsed.reason.trim())
      findings.push(parsed.reason.trim().slice(0,240))
  }
  repairs.repairs[String(repair.ordinal)]={ version:1,revision,ordinal:repair.ordinal,
    direction:repair.direction.trim(),
    ...(repair.replacementScene!==undefined?{ replacementScene:repair.replacementScene.trim() }:{} ),
    originalScene:clock.scene,originalLine,findings:findings.slice(0,2),
    status:'registered',registeredAt:new Date().toISOString() }
  await writeShotRepairs(folder,repairs)
  let result=await produceNikoDirector(root,plan,signal,deps)
  for(let guard=0;result.completed<result.total&&!result.master&&guard<=total;guard++){
    signal.throwIfAborted()
    const next=await produceNikoDirector(root,plan,signal,deps)
    if(next.completed<=result.completed)throw Error('La reparación no avanzó; se conservó el estado guardado.')
    result=next
  }
  return result
}

/** A new, auditable last-cut revision. Never changes existing accepted receipts or source videos. */
export async function repairNikoLastIndependent(root:string,plan:Plan,
  repair:{ ordinal:number;direction:string;replacementScene?:string;resumeOnly?:true },signal:AbortSignal,
  deps:NikoProductionDeps):Promise<{ completed:number;total:number;master?:string;finishWarning?:string }> {
  signal.throwIfAborted()
  let timeline=compileNikoTimeline(plan)
  const total=timeline.shots.length
  if(total<2||repair.ordinal!==total||timeline.shots[total-1]?.continuation||!timeline.cutAware
    ||!repair.direction.trim()||repair.direction.length>1000||!deps.prepareOpeningGuide
    ||(repair.replacementScene!==undefined&&(repair.replacementScene.trim().length<8||repair.replacementScene.length>1400
      ||/\[(?:speaker|cast|anchor|cut)\b/iu.test(repair.replacementScene))))
    throw Error('La revisión actual requiere una última toma independiente; no se regenerarán tomas aprobadas.')
  const planSha = savedIndependentPlanSha(plan, deps)
  const folder=join(root,planSha.slice(0,32))
  const originalMaster=await lstat(join(folder,'master.mp4')).catch((error)=>{if(!missing(error))throw error;return undefined})
  const noDraw=async()=>{throw Error('Falta una referencia original; no se regenerará un artefacto aceptado.')}
  const anchors=await prepareNikoAnchors(folder,plan,timeline,{ ...deps,allowDeferredPairedOpening:true,drawGroup:noDraw,drawScene:noDraw,
    resolveSpeaker:noDraw,reframeScene:noDraw },signal)
  const revision=anchoredNikoRevision(planSha,anchors)
  const store=createH3ReceiptStore(folder),paths:string[]=[],accepted=[]
  for(let i=1;i<=total;i++){
    const receipt=await store.accepted(revision,i)
    if(!receipt){
      if(i===total&&!originalMaster)break
      throw Error('No se pudo confirmar la toma original '+i+'.')
    }
    const override=await readJoinOverride(join(folder,'join-override-'+i+'.json'))
    if(override)timeline=applyJoinOverride(plan,timeline,i,override,receipt)
    accepted.push(receipt);paths.push(join(folder,'h3-receipts-v1','attempts',receipt.candidate.attemptId,'video.mp4'))
  }
  const clock=timeline.shots[total-1],prevClock=timeline.shots[total-2],prev=accepted[total-2],replaced=accepted[total-1]
  if(!clock||!prevClock||!prev||clock.continuation)throw Error('No se confirmó el corte independiente.')
  // A terminal unfinished shot is eligible only after both original attempts were explicitly rejected.
  // Re-read the sealed candidate receipts and exact bytes; never repair an unconfirmed or active take.
  let replaces=replaced?.acceptanceSha
  const confirmedFindings:string[]=[]
  if(!replaces){
    const pending=await optional(join(folder,'shot-'+total+'.json'))
    const pointer=pending?JSON.parse(pending.toString()) as { attemptId?:string;retryOf?:string }:undefined
    const ids=[pointer?.attemptId,pointer?.retryOf]
    if(ids[0]===ids[1]||ids.some(id=>typeof id!=='string'||!/^[a-f0-9-]{36}$/u.test(id)))
      throw Error('Faltan dos intentos finales rechazados y conservados.')
    const candidates=[]
    for(const id of ids as string[]){
      const attempt=join(folder,'h3-receipts-v1','attempts',id)
      const raw=JSON.parse((await readFile(join(attempt,'candidate','manifest.json'))).toString()) as { candidate:H3Candidate;candidateSha:string }
      const marker=JSON.parse((await readFile(join(attempt,'confirmed-mismatch.json'))).toString()) as Record<string,unknown>
      if(raw.candidate.attemptId!==id||raw.candidate.ordinal!==total||raw.candidate.planSha!==revision
        ||raw.candidate.shotId!=='shot-'+total||marker.status!=='confirmed-mismatch'||marker.attemptId!==id
        ||marker.planRevisionSha!==revision||marker.shotId!==raw.candidate.shotId
        ||marker.videoSha!==raw.candidate.video.sha||marker.latentSha!==raw.candidate.latent.sha)
        throw Error('Rechazo final no confirmado para este plan.')
      const sealed=await store.recordCandidate(raw.candidate)
      if(sealed.candidateSha!==raw.candidateSha)throw Error('Candidato final alterado.')
      candidates.push(sealed.candidateSha)
      if(typeof marker.reason==='string'&&marker.reason.trim())confirmedFindings.push(marker.reason.trim())
    }
    replaces='rejected:'+hash(JSON.stringify(candidates))
  }
  const anchor=anchors.get(clock.baseOrdinal)
  if(!anchor||!plan.nativeAudio)throw Error('Falta la referencia original.')
  const priorPath=paths[total-2]
  if(!priorPath)throw Error('Falta el archivo de la toma anterior.')
  const prior={ ...prev.candidate.video,path:priorPath,frames:prevClock.deliveredFrames,lastKeptFrame:prevClock.keepFrames-1 }
  const previousMemory=await rememberNikoShot(folder,plan,timeline,prev)
  // An unfinished automatic repair is not a creative rewrite. The sealed original
  // script and corroborated findings outrank a model's potentially stale memory.
  const recoveryOnly=!replaced
  const replacementScene=recoveryOnly?undefined:repair.replacementScene
  const direction=recoveryOnly
    ? 'Correct only the confirmed defects in the original shot. Preserve its cast, narrative action, camera, and exact speaker and dialogue. Evidence: '+confirmedFindings.join(' | ')
    : repair.direction
  const openingDirection=recoveryOnly
    ? 'Use the original opening composition and cast; no later action or speech belongs in the still. Check only visible initial details; preserve the prior state. '+direction
    : direction
  const identity={ version:recoveryOnly?4:3,originalRevision:revision,replaces,previous:prev.acceptanceSha,
    ordinal:total,direction,anchorSha:anchor.sha,
    ...(replacementScene?{ replacementScene }:{}) }
  const repairRoot=join(root,'repair-v1-'+hash(JSON.stringify(identity)).slice(0,32))
  const lock=repairRoot.toLowerCase()
  if(active.has(lock))throw Error('Esta revisión ya está en curso.')
  active.add(lock)
  try{
    if(repair.resumeOnly&&(!await optional(join(repairRoot,'verified-opening.png'))||!await optional(join(repairRoot,'verified-opening.png.json'))))throw Error('No se encontro la reparacion guardada exacta; no se generara otra toma.')
    await mkdir(repairRoot,{ recursive:true })
    const guidePath=join(repairRoot,'verified-opening.png'),receiptPath=guidePath+'.json'
    let guide:Buffer|undefined=await optional(guidePath);const receipt=await optional(receiptPath)
    const repairLine=plan.dialogue?.[total-1]??''
    const proposedScene=replacementScene??clock.scene+' Editorial repair: '+direction
    const actionBridge=await resolveObservedActionBridge(join(repairRoot,'action-bridge-v1.json'),total,
      proposedScene,repairLine,prior,continuityContext(previousMemory),deps.reviewActionBridge,signal,!!guide||repair.resumeOnly===true,
      timeline.cutAware?nikoEditorialCut(clock,repairLine):undefined)
    const actualScene=actionBridge?.scene??replacementScene
    const actualOpening=actionBridge?'Use the observed physical opening: '+actionBridge.opening
      +'. Completed actions must not replay: '+actionBridge.completed.join('; ').slice(0,850)+'. Pending: '+actionBridge.pending.join('; ').slice(0,850):openingDirection
    const prompt=actualScene
      ? 'Compose the opening only, from this corrected shot: '+actualScene
        +'. Visible cast: '+(clock.cast.join(', ')||'none')+'. Visual style: '+(plan.visualStyle??'original')
        +'. Editorial continuity: '+actualOpening
      : anchor.prompt+' Editorial continuity: '+actualOpening
    const observedStill=actionBridge?buildNikoObservedOpeningPrompt(
      actionBridge,clock,anchor.prompt,plan.visualStyle,anchor.deferredOpening===true):undefined
    const guidePrompt=observedStill?.prompt??(prompt+continuityContext(previousMemory))
    if(guide||receipt){
      if(!guide||!receipt||receipt.toString()!==JSON.stringify({ ...identity,guideSha:hash(guide) }))
        throw Error('Recibo de revisión alterado.')
    }else{
      let lastFinding=''
      const reviewRoot=join(repairRoot,'guide-review-v1')
      guide=await deps.prepareOpeningGuide({ ordinal:total,group:anchor.png,prompt:guidePrompt,cast:clock.cast,prior,
        ...(anchor.deferredOpening?{ deferredOpening:true as const }:{}),
        references:anchor.returning,editorialDirection:observedStill?.editorialDirection??actualOpening,onCandidate:async (review)=>{
          if(!review.png.length||review.png.length>4*1024*1024)throw Error('Invalid guide review image.')
          const sha=hash(review.png),reason=review.reason?.slice(0,500)
          const record={ version:1,sha,stage:review.stage,status:review.status,reason }
          await persistNikoGuideReview(reviewRoot, sha, review.png, record)
          if(review.status!=='match')lastFinding=reason??review.status
        } })
      if(!guide?.length||guide.length>4*1024*1024)throw new HarnessError(
        'El nuevo encuadre no se ha podido certificar. Las tomas originales siguen intactas.'+(lastFinding?' Evidencia: '+lastFinding:''),'PHOENIX_H3_REFERENCE_REVIEW')
      await writeFile(guidePath,guide,{ flag:'wx' })
      await writeFile(receiptPath,JSON.stringify({ ...identity,guideSha:hash(guide) }),{ flag:'wx' })
    }
    const lockedGuide=guide
    const line=plan.dialogue?.[total-1]??''
    const speakerMatch=/\[speaker:\s*([^\]]+)\]/iu.exec(clock.scene)
    const speakerMarker=speakerMatch?.[0]
    const scene=actualScene
      ? actualScene+' Start from the locked opening frame; keep the camera axis and physical state.'
        +(line&&speakerMarker&&!actualScene.includes(speakerMarker)?' '+speakerMarker+' '+line:'')
      : clock.scene+' Editorial repair: '+direction+' Start from the locked opening frame; keep the camera axis and physical state.'
    const { shotAudio,...audio }=plan.nativeAudio
    const selectedAudio=shotAudio?.[total-1]
    const preview=deps.preview
    const identityRefs=clock.cast.flatMap((name)=>{
      const png=anchor.identities.get(name.normalize('NFKC').trim().toLowerCase())
      return png?[{ name,png }]:[]
    })
    const repairedPlan:Plan={ workspace:plan.workspace,imagePrompt:prompt,videoPrompt:scene,scenes:[scene],dialogue:[line],
      nativeAudio:{ ...audio,...(selectedAudio?{ shotAudio:[selectedAudio] }:{}) },
      ...(plan.visualStyle?{ visualStyle:plan.visualStyle }:{}),...(plan.speakerVoices?{ speakerVoices:plan.speakerVoices }:{}),
      characterReferences:identityRefs,durationSeconds:clock.keepFrames/24 }
    const { drawScene:_drawScene,prepareOpeningGuide:_prepareOpeningGuide,...repairDeps }=deps
    let assembledClocks:readonly NikoShotClock[]|undefined
    const result=await produceNikoDirector(join(repairRoot,'revision'),repairedPlan,signal,{
      ...repairDeps,drawGroup:async()=>lockedGuide,
      verifyAnchor:async input=>({ status:hash(input.png)===hash(lockedGuide)?'match':'mismatch' }),
      resolveSpeaker:async (name)=>{const png=identityRefs.find(r=>r.name.normalize('NFKC').toLowerCase()===name.normalize('NFKC').toLowerCase())?.png
        if(!png)throw Error('No se encontró el retrato original.');return png},
      render:(input)=>{if(repair.resumeOnly)throw Error('Falta el candidato de la reparacion guardada; no se generara otra toma.');return deps.render({ ...input,group:lockedGuide,openingGuide:lockedGuide })},
      verify:input=>deps.verify({ ...input,group:lockedGuide,prior,timeline:{ ordinal:total,previousScene:prevClock.scene,
        futureScenes:[],visualStyle:plan.visualStyle,visibleCast:clock.cast,openingAnchor:observedStill?.prompt??prompt,
        previousObservation:(actualOpening+' '+continuityContext(previousMemory)).slice(0,4000) } }),
      ...(preview?{ preview:(item:NikoPreview)=>preview({ ...item,ordinal:item.ordinal===0?0:total,total }) }:{}),
      assemble:async(newPaths,output,_target,newClocks)=>{
        if(newPaths.length!==1||!newPaths[0]||newClocks.length!==1||!newClocks[0])throw Error('Revisión debe producir solo una toma.')
        const clocks=[...timeline.shots.slice(0,-1),{ ...newClocks[0],ordinal:total,baseOrdinal:total }]
        assembledClocks=clocks
        await deps.assemble([...paths.slice(0,total-1),newPaths[0]],output,clocks.reduce((sum,c)=>sum+c.keepFrames,0),clocks)
      },
    })
    let reviewWarning=''
    if(result.master){
      const repairedClock=compileNikoTimeline(repairedPlan).shots[0]
      if(!repairedClock)throw Error('Falta el reloj de la toma reparada.')
      const clocks=assembledClocks??[...timeline.shots.slice(0,-1),{ ...repairedClock,ordinal:total,baseOrdinal:total }]
      const targetFrames=clocks.reduce((sum,c)=>sum+c.keepFrames,0)
      const finalRefs=await masterAnchorReferences(folder,anchors,revision,await readShotRepairs(folder),
        { ordinal:clock.baseOrdinal,png:lockedGuide })
      const audioWarning=requireNikoMasterAudio(await deps.reviewAssembledAudio?.(result.master,targetFrames,clocks))
      const visual=await deps.reviewAssembledVisual?.(result.master,targetFrames,clocks,finalRefs)
      if(deps.reviewAssembledVisual&&visual?.status!=='consistent-samples')throw new HarnessError(
        'Area de mejora: el montaje reparado y todas las tomas se conservaron, pero NO ES ENTREGA APROBADA. Continuidad fisica del montaje reparado pendiente: '+(visual?.reason??'Evidencia visual insuficiente.'),'PHOENIX_H3_QA_TERMINAL')
      reviewWarning=[result.finishWarning,audioWarning,visual?.reason].filter(Boolean).join(' ')
    }
    return { completed:result.master?total:total-1,total,...(result.master?{ master:result.master }:{}),
      ...(reviewWarning?{ finishWarning:reviewWarning }:result.finishWarning?{ finishWarning:result.finishWarning }:{}) }
  }finally{active.delete(lock)}
}
