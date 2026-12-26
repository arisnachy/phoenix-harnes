/** Fixed-picture final audio QA only; native Niko mix and render remain unchanged. */
import { independentH3WordTrace, transcribeH3MasterContext, type H3IndependentTokenEvidence, type H3SpeechEvidence } from './local-h3-dialogue.js'

export type NikoMasterQuietTail={
  readonly sampleRate:number
  readonly samples:number
  readonly channels:number
  readonly rmsDb:readonly number[]
  readonly peakDb:readonly number[]
}

/** Two complete timed literal reads plus a measured silent editorial handle can
 * resolve a small ASR endpoint overestimate. This is an upper bound on real
 * speech, not a new guessed word clock; loud or missing evidence stays blocked. */
export function recoverNikoQuietSpeechBounds(line:string,frames:number,evidence:H3SpeechEvidence|undefined,
  tail:NikoMasterQuietTail|undefined){
  if(!Number.isSafeInteger(frames)||frames<3||!tail||tail.sampleRate!==48000||tail.samples!==4000||tail.channels!==2
    ||!Array.isArray(tail.rmsDb)||!Array.isArray(tail.peakDb)
    ||tail.rmsDb.length!==2||tail.peakDb.length!==2
    ||tail.rmsDb.some(v=>!Number.isFinite(v)||v> -60||v< -180)
    ||tail.peakDb.some((v,i)=>!Number.isFinite(v)||v> -50||v< -180||v<(tail.rmsDb[i]??Infinity)))return undefined
  const words=(s:string)=>s.normalize('NFKC').toLocaleLowerCase('es').match(/[\p{L}\p{M}\p{N}]+/gu)??[]
  const intended=words(line),a=evidence?.first,b=evidence?.second
  if(!intended.length||!a?.bounds||!b?.bounds||!a.words||!b.words)return undefined
  const duration=frames/24,quietStart=(frames-2)/24
  const valid=(t:typeof a)=>JSON.stringify(words(t.text))===JSON.stringify(intended)
    &&t.words?.length===intended.length&&t.words.every((w,i)=>words(w.word).length===1&&words(w.word)[0]===intended[i]
      &&Number.isFinite(w.start)&&Number.isFinite(w.end)&&w.start>=0&&w.end>w.start&&w.end<=duration
      &&(i===0||w.start>=(t.words?.[i-1]?.start??Infinity)))
    &&!!t.bounds&&Math.abs(t.bounds.start-(t.words[0]?.start??-1))<.03
    &&Math.abs(t.bounds.end-(t.words.at(-1)?.end??-1))<.03
  if(!valid(a)||!valid(b))return undefined
  const left=a.bounds,right=b.bounds
  if(Math.abs(left.start-right.start)>.35||Math.abs(left.end-right.end)>.20
    ||Math.min(left.end,right.end)>quietStart||Math.max(left.end,right.end)<=quietStart
    ||Math.max(left.end,right.end)>duration||Math.max(left.start,right.start)>=Math.min(left.end,right.end))return undefined
  const lastA=a.words.at(-1),lastB=b.words.at(-1)
  if(!lastA||!lastB||Math.min(lastA.end,lastB.end)<=Math.max(lastA.start,lastB.start))return undefined
  return { start:Math.min(left.start,right.start),end:quietStart }
}

type Clock={ readonly keepFrames:number;readonly deliveredFrames:number;readonly continuation:boolean;readonly scene:string }
type Shot={ readonly speaker:string;readonly line:string;readonly firstFrame:number;readonly lastExclusive:number }
type Bounds={ readonly speaker:string;readonly startFrame:number;readonly endFrame:number;readonly latestEndFrame:number }
export interface Niko12AudioScope {
  readonly frames:number
  readonly seamFrame:number
  readonly shots:readonly Shot[]
  readonly handleReview:'not-available'
}
export function buildNiko12AudioScope(
  duration:number,targetFrames:number,clocks:readonly Clock[],lines:readonly string[]|undefined,naturalEnding=false,
):Niko12AudioScope|undefined{
  if(duration!==12||(!naturalEnding&&targetFrames!==288)||(naturalEnding&&(targetFrames<288||targetFrames>316))
    ||clocks.length!==2||lines?.length!==2||lines.some(l=>!l.trim()))return undefined
  const a=clocks[0],b=clocks[1]
  if(!a||!b||a.continuation||a.deliveredFrames!==158||b.deliveredFrames!==(b.continuation?136:158)
    ||a.keepFrames+b.keepFrames!==targetFrames||(naturalEnding&&b.keepFrames!==b.deliveredFrames)
    ||clocks.some(c=>!Number.isSafeInteger(c.keepFrames)||c.keepFrames<1||c.keepFrames>c.deliveredFrames)
    ||(b.continuation&&a.keepFrames!==a.deliveredFrames))return undefined
  const shots:Shot[]=[]
  let firstFrame=0
  for(const [i,c] of clocks.entries()){
    const matches=[...c.scene.matchAll(/\[speaker:\s*([^\]]+)\]/giu)]
    const name=matches[0]?.[1]?.trim(),line=lines[i]
    if(matches.length!==1||!name||name.length>80||!line)return undefined
    shots.push({ speaker:name,line,firstFrame,lastExclusive:firstFrame+c.keepFrames })
    firstFrame+=c.keepFrames
  }
  return { frames:targetFrames,seamFrame:a.keepFrames,shots,handleReview:'not-available' }
}
/** A witness is a timing bound on the actual master, never a guess of speaker identity. */
export function assessNiko12MasterAudio(
  scope:Niko12AudioScope,voice:boolean|'review',bounds:readonly (Bounds|undefined)[],
){
  const good=voice===true&&bounds.length===scope.shots.length&&scope.shots.every((s,i)=>{
    const b=bounds[i]
    return !!b&&b.speaker===s.speaker&&[b.startFrame,b.endFrame,b.latestEndFrame].every(Number.isSafeInteger)
      &&b.startFrame>=s.firstFrame&&b.endFrame>b.startFrame+1&&b.latestEndFrame>=b.endFrame
      &&b.latestEndFrame<=s.lastExclusive-2
  })
  const status=good?'dialogue-corroborated' as const:'needs-review' as const
  const warning=good
    ? 'Las dos líneas del montaje quedaron corroboradas en sus tomas físicas (unión '+(scope.seamFrame/24).toFixed(2)+' s).'
    : 'Encontré un área de mejora pendiente de comprobar en la voz del montaje completo. Conservo el video sin cortar ni mover el diálogo.'
  return { status,approved:false as const,ambient:'not-observed' as const,handleReview:scope.handleReview,scope,bounds,
    warning:warning+' Continuidad acústica y sincronía labial final aún no certificadas; no apliqué fundidos sin fragmentos de audio fuente verificados.' }
}

/** Re-evaluate complete physical windows of the actual master when global ASR is ambiguous.
 * No words are removed, generated or replaced; do not overturn a corroborated global defect. */
export async function reviewNikoMasterShotAudio(scope:Niko12AudioScope,wholeVoice:boolean|'review',deps:{
  extract:(firstFrame:number,lastExclusive:number)=>Promise<Buffer>
  verify:(bytes:Buffer,shot:Shot)=>Promise<{ voice:boolean|'review';bounds?:{ start:number;end:number };evidence?:unknown }>
}):Promise<{ voice:true|'review';bounds:readonly (Bounds|undefined)[];segments:readonly unknown[] }|undefined>{
  if(wholeVoice===false)return undefined
  const bounds:Array<Bounds|undefined>=[],segments:unknown[]=[]
  for(const shot of scope.shots){
    const result=await deps.verify(await deps.extract(shot.firstFrame,shot.lastExclusive),shot)
    const b=result.bounds
    const start=b?shot.firstFrame+Math.ceil(b.start*24):0,end=b?shot.firstFrame+Math.floor(b.end*24):0
    const latest=b?shot.firstFrame+Math.ceil(b.end*24):0
    const valid=result.voice===true&&!!b&&Number.isFinite(b.start)&&Number.isFinite(b.end)&&b.start>=0
      &&b.end>b.start&&end>start+1&&latest<=shot.lastExclusive-2
    bounds.push(valid?{ speaker:shot.speaker,startFrame:start,endFrame:end,latestEndFrame:latest }:undefined)
    segments.push({ shot,result })
  }
  return { voice:bounds.every(Boolean)?true:'review',bounds,segments }
}

export type NikoMasterSegment={
  readonly ordinal:number
  readonly speaker:string|null
  readonly line:string
  readonly firstFrame:number
  readonly lastExclusive:number
}
export type NikoMasterSegmentScope={
  readonly frames:number
  readonly seams:readonly number[]
  readonly shots:readonly NikoMasterSegment[]
}
type SegmentSpeech={ voice:boolean|'review';bounds?:{ start:number;end:number };evidence?:unknown }
type SegmentEvidence={ shot:NikoMasterSegment;result:SegmentSpeech }

/** Scope every retained frame, including planned silence, without assuming a particular
 * shot duration or inventing a speaker. Longer masters are never sent to a short ASR call. */
export function buildNikoMasterSegmentScope(duration:number,targetFrames:number,clocks:readonly Clock[],
  lines:readonly string[]|undefined,naturalEnding=false):NikoMasterSegmentScope|undefined{
  const nominal=duration*24
  if(!Number.isSafeInteger(nominal)||nominal<1||!Number.isSafeInteger(targetFrames)
    ||targetFrames<nominal||targetFrames>nominal+(naturalEnding?384:0)
    ||clocks.length<2||clocks.length>240||lines?.length!==clocks.length||clocks[0]?.continuation
    ||(naturalEnding&&clocks.at(-1)?.keepFrames!==clocks.at(-1)?.deliveredFrames))return undefined
  const shots:NikoMasterSegment[]=[]
  let pos=0
  for(const [i,c] of clocks.entries()){
    const line=lines[i],tags=[...c.scene.matchAll(/\[speaker:\s*([^\]]+)\]/giu)]
    if(typeof line!=='string'||!Number.isSafeInteger(c.keepFrames)||!Number.isSafeInteger(c.deliveredFrames)
      ||c.keepFrames<1||c.keepFrames>c.deliveredFrames||c.deliveredFrames>384)return undefined
    const speaker=line.trim()?tags[0]?.[1]?.trim():null
    if(line.trim()?tags.length!==1||!speaker||speaker.length>80:tags.length!==0)return undefined
    shots.push({ ordinal:i+1,line,speaker:speaker??null,firstFrame:pos,lastExclusive:pos+c.keepFrames })
    pos+=c.keepFrames
  }
  return pos===targetFrames?{ frames:pos,seams:shots.slice(0,-1).map(s=>s.lastExclusive),shots }:undefined
}

export function assessNikoMasterSegments(scope:NikoMasterSegmentScope,segments:readonly SegmentEvidence[]){
  const checked=scope.shots.map((shot,i)=>{
    const entry=segments[i]
    if(!entry||JSON.stringify(entry.shot)!==JSON.stringify(shot)||entry.result?.voice!==true)return false
    const b=entry.result.bounds
    if(!shot.line.trim())return !b
    return !!b&&Number.isFinite(b.start)&&Number.isFinite(b.end)&&b.start>=0&&b.end>b.start
      &&Math.floor(b.end*24)>Math.ceil(b.start*24)+1&&Math.ceil(b.end*24)<=shot.lastExclusive-shot.firstFrame-2
  })
  const good=segments.length===scope.shots.length&&checked.every(Boolean)
  return { status:good?'dialogue-corroborated' as const:'needs-review' as const,approved:false as const,
    ambient:'not-observed' as const,handleReview:'not-available' as const,scope,segments,
    warning:(good?'Diálogo y ausencia de voz prevista corroborados en las '+scope.shots.length+' ventanas físicas del montaje.'
      :'Encontré un área de mejora pendiente de comprobar en la voz de las tomas '+checked.flatMap((v,i)=>v?[]:[i+1]).join(', ')+'.')
      +' Continuidad acústica y sincronía labial exacta no certificadas. El montaje se conserva intacto.' }
}

// A short isolated cut can change recognition of a syllable. Require the full
// mix AND the timed large-model read to match, with no words crossing a cut.
export function corroborateMasterContext(decision:ReturnType<typeof assessNikoMasterSegments>,
  context:{ text:string;tokenClock?:readonly H3IndependentTokenEvidence[] }){
  const { scope,segments }=decision
  if(decision.status!=='needs-review'||segments.length!==scope.shots.length||scope.frames>1440)return decision
  const tokens=(s:string)=>s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu)??[]
  const trace=independentH3WordTrace(context.text,context.tokenClock,scope.frames/24+.5)
  const words=trace?.words
  if(!words?.length||words.some(w=>w.end>scope.frames/24||w.end<=w.start))return decision
  if(tokens(scope.shots.map(s=>s.line).join(' ')).join(' ')!==tokens(context.text).join(' '))return decision
  const windows=scope.shots.map(s=>words.filter(w=>w.start>=s.firstFrame/24&&w.end<=s.lastExclusive/24))
  if(windows.flat().length!==words.length||windows.some((w,i)=>
    tokens(w.map(t=>t.word).join(' ')).join(' ')!==tokens(scope.shots[i]?.line??'').join(' ')))return decision
  return assessNikoMasterSegments(scope,segments.map((entry,i)=>{
    const { shot,result }=entry
    const group=windows[i],first=group?.[0],last=group?.at(-1)
    if(!first||!last||result.voice!=='review'||!result.evidence)return entry
    const evidence=result.evidence as H3SpeechEvidence
    const large=evidence.second
    const literal=tokens(shot.line).join(' ')
    if(!large?.bounds||typeof large.text!=='string'||tokens(large.text).join(' ')!==literal
      ||!large.words?.length||tokens(large.words.map(w=>w.word).join(' ')).join(' ')!==literal)return entry
    if(large.words[0]?.start!==large.bounds.start||large.words.at(-1)?.end!==large.bounds.end)return entry
    const a=first.start-shot.firstFrame/24,b=last.end-shot.firstFrame/24
    const { start,end }=large.bounds
    if(!(start>=0&&end>start&&Math.abs(start-a)<=.75&&Math.abs(end-b)<=.75&&Math.max(start,a)<Math.min(end,b)))return entry
    if(large.words.some((w,j)=>!(w.start>=start&&w.end>=w.start&&w.end<=end&&w.start>=(large.words?.[j-1]?.start??0))))return entry
    return { shot,result:{ voice:true as const,bounds:{ start:Math.min(start,a),end:Math.max(end,b) },
      evidence:{ ...evidence,masterContext:context,clockSource:'full-mix-and-large' } } }
  }))
}

export async function recheckH3MasterContext(decision:ReturnType<typeof assessNikoMasterSegments>,bytes:Buffer,signal:AbortSignal){
  if(decision.status!=='needs-review'||!decision.segments.some(s=>s.result.voice==='review'&&s.shot.line.trim()))return decision
  const context=await transcribeH3MasterContext(bytes,decision.scope.frames/24,signal)
  return context?corroborateMasterContext(decision,context):decision
}

export async function reviewNikoMasterSegments(scope:NikoMasterSegmentScope,deps:{
  extract:(firstFrame:number,lastExclusive:number)=>Promise<Buffer>
  verify:(bytes:Buffer,shot:NikoMasterSegment)=>Promise<SegmentSpeech>
}){
  const segments:SegmentEvidence[]=[]
  for(const shot of scope.shots){
    const result=await deps.verify(await deps.extract(shot.firstFrame,shot.lastExclusive),shot)
    segments.push({ shot,result })
  }
  return assessNikoMasterSegments(scope,segments)
}
