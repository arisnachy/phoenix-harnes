/** Fixed-picture final audio QA only; native Niko mix and render remain unchanged. */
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
