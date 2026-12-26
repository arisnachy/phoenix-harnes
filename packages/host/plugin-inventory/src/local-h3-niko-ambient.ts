/** Read-only room-tone gate. Never infer speech-free intervals or alter dialogue. */
type AudioPlan={ readonly soundscape:string;readonly music:string }
export type NikoAmbientContract={
  readonly priorScene:string
  readonly nextScene:string
  readonly continuation:boolean
  readonly priorAudio?:AudioPlan|undefined
  readonly nextAudio?:AudioPlan|undefined
}
const sceneId=(scene:string)=>/\[scene-id:\s*([a-z0-9][a-z0-9_-]{0,79})\]/iu.exec(scene)?.[1]?.toLowerCase()
const normalized=(value:string)=>value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ')
const noMusic=(value:string)=>/^(?:n\/a|none|no music|sin m[uú]sica|ninguna)$/iu.test(value.trim())
export function continuousNikoAmbientContract(contract:NikoAmbientContract):boolean{
  const { priorAudio,nextAudio }=contract
  const prior=sceneId(contract.priorScene),next=sceneId(contract.nextScene)
  return !!priorAudio&&!!nextAudio&&(contract.continuation||!!prior&&prior===next)
    &&!!normalized(priorAudio.soundscape)&&normalized(priorAudio.soundscape)===normalized(nextAudio.soundscape)
    &&noMusic(priorAudio.music)&&noMusic(nextAudio.music)
}
type Source={ readonly path:string;readonly sha:string;readonly frames:number }
type EmptyWindow={
  readonly sourceSha:string
  readonly sliceSha:string
  readonly firstFrame:number
  readonly lastExclusive:number
  readonly twoIndependentEmpty:boolean
  readonly timedCorroboration:boolean
}
type Speech={
  readonly verified:boolean
  readonly line:string
  readonly bounds?:{ start:number;end:number }
  readonly emptyWindow?:EmptyWindow
}
export type NikoRetainedSeamInput={
  readonly previous:Source
  readonly following:Source
  readonly previousEndFrame:number
  readonly nextStartFrame:0
}
type Measurement={
  version:1
  previousVideoSha:string
  followingVideoSha:string
  previousFrames:number
  followingFrames:number
  speechFreeCertification:'caller-required'
  passed:boolean
  windowSamples:number
  previousRms:number
  nextRms:number
  deltaDb:number
  boundaryStep:number
  previousEndFrame:number
  nextStartFrame:number
  previousEndSample:number
  nextStartSample:number
}
export type NikoAmbientReview={ status:'not-applicable'|'not-observed' }
  | { status:'match'|'mismatch';measurement:Measurement;speechProof:{ prior:Speech;next:Speech } }
const hex=/^[a-f0-9]{64}$/u
const validSource=(s:Source)=>!!s.path&&hex.test(s.sha)&&Number.isSafeInteger(s.frames)&&s.frames>=6&&s.frames<=384
/** A conservative full-clip clock may include silence. Only one or more exact
 * timed reads outside the enlarged window and fewer than two exact clocks
 * intersecting it allow an independent empty-slice verification. */
export function canCorroborateEmptySpeechWindow(reads:readonly { exact:boolean;bounds?:{ start:number;end:number } }[],
  start:number,end:number,frames:number):boolean{
  if(![start,end,frames].every(Number.isSafeInteger)||start<0||end<=start||end>frames)return false
  const valid=reads.filter(r=>r.exact&&r.bounds&&Number.isFinite(r.bounds.start)&&Number.isFinite(r.bounds.end)
    &&r.bounds.start>=0&&r.bounds.end>r.bounds.start&&r.bounds.end<=frames/24)
  const outside=valid.filter(r=>r.bounds!==undefined&&(r.bounds.end<=start/24||r.bounds.start>=end/24))
  return outside.length>0&&valid.length-outside.length<2
}
const speechFree=(speech:Speech,start:number,end:number,source:Source)=>{
  if(!speech.verified)return false
  if(!speech.line.trim())return speech.bounds===undefined
  const b=speech.bounds
  if(!!b&&Number.isFinite(b.start)&&Number.isFinite(b.end)&&b.start>=0&&b.end>b.start&&b.end<=source.frames/24
    &&(b.end<=start/24||b.start>=end/24))return true
  const e=speech.emptyWindow
  return !!e&&e.sourceSha===source.sha&&hex.test(e.sliceSha)&&e.twoIndependentEmpty===true&&e.timedCorroboration===true
    &&Number.isSafeInteger(e.firstFrame)&&Number.isSafeInteger(e.lastExclusive)
    &&e.firstFrame>=0&&e.firstFrame<=start&&e.lastExclusive>=end&&e.lastExclusive<=source.frames
}
export function verifyNikoAmbientSpeechProof(raw:unknown,scope:NikoRetainedSeamInput,priorLine:string,nextLine:string):boolean{
  if(!raw||typeof raw!=='object')return false
  const proof=raw as { prior?:Speech;next?:Speech }
  return !!proof.prior&&!!proof.next&&proof.prior.line===priorLine&&proof.next.line===nextLine
    &&speechFree(proof.prior,scope.previousEndFrame-6,scope.previousEndFrame,scope.previous)
    &&speechFree(proof.next,scope.nextStartFrame,scope.nextStartFrame+6,scope.following)
}
export function validateNikoAmbientMeasurement(raw:unknown,v:NikoRetainedSeamInput):Measurement|undefined{
  if(!raw||typeof raw!=='object')return
  const m=raw as Partial<Measurement>
  if(m.version!==1||m.previousVideoSha!==v.previous.sha||m.followingVideoSha!==v.following.sha
    ||m.previousFrames!==v.previous.frames||m.followingFrames!==v.following.frames
    ||m.previousEndFrame!==v.previousEndFrame||m.nextStartFrame!==v.nextStartFrame
    ||m.previousEndSample!==Math.round(v.previousEndFrame*32000/24)||m.nextStartSample!==0
    ||m.windowSamples!==8000||m.speechFreeCertification!=='caller-required'
    ||typeof m.passed!=='boolean'||typeof m.previousRms!=='number'||typeof m.nextRms!=='number'
    ||typeof m.deltaDb!=='number'||typeof m.boundaryStep!=='number'
    ||![m.previousRms,m.nextRms,m.deltaDb,m.boundaryStep].every(Number.isFinite)
    ||m.previousRms<0||m.previousRms>1||m.nextRms<0||m.nextRms>1||m.boundaryStep<0||m.boundaryStep>2)return
  const delta=20*Math.log10(Math.max(m.nextRms,.0001)/Math.max(m.previousRms,.0001))
  const pass=((m.previousRms<.001&&m.nextRms<.001)||Math.abs(delta)<=3)
    &&m.boundaryStep<=Math.max(.004,4*Math.max(m.previousRms,m.nextRms))
  if(Math.abs(delta-m.deltaDb)>1e-6||pass!==m.passed)return
  return m as Measurement
}
/** A mismatch is confirmed only for unchanged ambience and independently timed
 * speech-free windows from the actual retained previous and next clips. */
export async function reviewNikoRetainedAmbientSeam(input:{
  contract:NikoAmbientContract
  prior:Source&{ lastKeptFrame:number }
  next:Source
  speech:{ prior:Speech;next:Speech }
},deps:{ measure:(input:NikoRetainedSeamInput)=>Promise<unknown> }):Promise<NikoAmbientReview>{
  if(!continuousNikoAmbientContract(input.contract))return { status:'not-applicable' }
  const { prior,next,speech }=input,previousEndFrame=prior.lastKeptFrame+1
  if(!validSource(prior)||!validSource(next)||!Number.isSafeInteger(previousEndFrame)
    ||previousEndFrame<6||previousEndFrame>prior.frames
    ||!speechFree(speech.prior,previousEndFrame-6,previousEndFrame,prior)
    ||!speechFree(speech.next,0,6,next))return { status:'not-observed' }
  const scope={ previous:prior,following:next,previousEndFrame,nextStartFrame:0 as const }
  const measurement=validateNikoAmbientMeasurement(await deps.measure(scope),scope)
  return measurement?{ status:measurement.passed?'match':'mismatch',measurement,speechProof:structuredClone(speech) }:{ status:'not-observed' }
}
