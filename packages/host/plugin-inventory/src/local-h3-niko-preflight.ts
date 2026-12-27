import { createHash } from 'node:crypto'
import type { Plan } from './local-h3-production.js'
import { HarnessError } from '@phoenix-ai/dsh-llm'
import { NgBoundaryPreflightIncomplete } from './local-h3-ng-continuity.js'

/** The reference ordinal belongs to the compiler; an authored Plan names identities. */
export const nikoIdentityKey = (name:string):string => name.normalize('NFKC').trim().toLowerCase()

/** Optional authored physical-state metadata, never interpreted as spoken words or a new reference socket. */
export function nikoPhysicalProps(scene:string):readonly { name:string;state:string }[] {
  const markers=[...scene.matchAll(/\[prop\s*:/giu)]
  if(!markers.length)return []
  const matches=[...scene.matchAll(/\[prop:\s*([^|\[\]<>\r\n]+)\|([^|\[\]<>\r\n]+)\]/giu)]
  if(matches.length!==markers.length||matches.length>8)throw Error('Metadato prop inv\u00e1lido: usa [prop: nombre | estado f\u00edsico].')
  const props=matches.map(m=>({ name:(m[1]??'').trim(),state:(m[2]??'').trim() }))
  if(props.some(p=>!p.name||p.name.length>80||p.state.length<4||p.state.length>350))throw Error('Metadato prop inv\u00e1lido.')
  if(new Set(props.map(p=>nikoIdentityKey(p.name))).size!==props.length)throw Error('Metadato prop duplicado.')
  return props
}

interface DirectorIssue {
  severity:'error'|'warning'
  message:string
}

/** Adapt the MiniMaxDirector reference/cast lint checks to Phoenix's stable named assets.
 * Upstream: imbutus/ComfyUI-MiniMaxDirector @ dc38ef9c5ec9f905e81d548fa14ec7aff8f92bfd (MIT).
 * Phoenix does not expose the graph's positional reference sockets to the author.
 */
export function lintNikoPlan(plan:Plan):readonly DirectorIssue[] {
  const issues:DirectorIssue[]=[]
  const error=(message:string)=>issues.push({ severity:'error',message })
  const warning=(message:string)=>issues.push({ severity:'warning',message })
  const authored=(field:string,value:string)=>{
    for(const match of value.matchAll(/<(?:Picture|Video|Audio|Subject)\s+\d+>|<\/?d>/giu))
      error(field+': '+match[0]+' es una marca reservada; describe la identidad o el audio por nombre.')
  }
  authored('imagePrompt',plan.imagePrompt)
  authored('videoPrompt',plan.videoPrompt)
  authored('visualStyle',plan.visualStyle??'')
  const refs=new Set<string>()
  for(const ref of plan.characterReferences??[]){
    const id=nikoIdentityKey(ref.name)
    if(refs.has(id))error('identidad de referencia duplicada: '+ref.name)
    else if(!id||!ref.png.length)error('Referencia de identidad vacía: '+ref.name)
    refs.add(id)
  }
  const art=plan.artReferences??[]
  const artKeys=new Set<string>()
  if(art.length>6||art.reduce((sum,r)=>sum+r.png.length,0)>24_000_000)error('Demasiadas referencias de arte.')
  for(const ref of art){
    const id=ref.ordinal+'|'+ref.kind+'|'+nikoIdentityKey(ref.name)
    if(!Number.isSafeInteger(ref.ordinal)||ref.ordinal<1||ref.ordinal>plan.scenes.length
      ||!['scene','object'].includes(ref.kind)||!ref.name.trim()||ref.name.length>80||/[<>\[\]\r\n]/u.test(ref.name)
      ||!ref.seriesId.trim()||!ref.version.trim()||!ref.png.length
      ||createHash('sha256').update(ref.png).digest('hex')!==ref.sha256
      ||artKeys.has(id)||art.filter(r=>r.ordinal===ref.ordinal).length>3
      ||art.filter(r=>r.ordinal===ref.ordinal&&r.kind==='scene').length>1)
      error('Referencia de arte invalida o alterada: '+ref.name)
    artKeys.add(id)
  }
  const voices=new Set<string>()
  for(const voice of plan.speakerVoices??[]){
    const id=nikoIdentityKey(voice.speaker)
    if(voices.has(id))error('Ficha de voz de reparto inválida o duplicada: '+voice.speaker)
    voices.add(id)
    authored('speakerVoices',voice.voice)
  }
  if(plan.nativeAudio){
    authored('nativeAudio.voice',plan.nativeAudio.voice)
    authored('nativeAudio.soundscape',plan.nativeAudio.soundscape)
    authored('nativeAudio.music',plan.nativeAudio.music)
    for(const entry of plan.nativeAudio.shotAudio??[]){
      authored('shotAudio.soundscape',entry.soundscape)
      authored('shotAudio.music',entry.music)
    }
  }
  if(plan.nativeAudio?.shotAudio && plan.nativeAudio.shotAudio.length!==plan.scenes.length)
    error('Indica un bloque de audio por toma.')
  for(const [index,scene] of plan.scenes.entries()){
    const field='Toma '+(index+1)
    for(const tag of ['cast','anchor']){
      const raw=new RegExp('\\['+tag+'\\s*:','giu')
      const complete=new RegExp('\\['+tag+':\\s*[^\\]\\r\\n]+\\]','giu')
      const count=[...scene.matchAll(raw)].length
      if(count>1||count!==[...scene.matchAll(complete)].length)
        error(field+': marca ['+tag+'] duplicada o incompleta.')
    }
    authored(field,scene)
    try{nikoPhysicalProps(scene)}catch(e){error(field+': '+(e instanceof Error?e.message:'Metadato prop inv\u00e1lido.'))}
    const line=plan.dialogue?.[index]??''
    authored(field+' dialogue',line)
    if(/\[(?:speaker|cast|anchor|prop)\s*:|\[cut\]|\(S\d+\)/iu.test(line))
      error(field+' dialogue: conserva solo las palabras pronunciadas, sin etiquetas de dirección.')
  }
  // Extra voice cards are harmless: a future shot or an intentionally silent cast member
  // can retain its stable identity. Do not turn unused cards into render failures.
  if(!plan.dialogue?.some(line=>line.trim())&&voices.size)
    warning('Hay fichas de voz guardadas, pero ninguna toma necesita diálogo.')
  return issues
}

/** Reject all deterministic authoring defects together, before any reference or GPU lease. */
export function assertNikoPlanPreflight(plan:Plan):void {
  const errors=lintNikoPlan(plan).filter(issue=>issue.severity==='error')
  if(errors.length)throw Error('Replanifica antes de generar. '+errors.map(issue=>issue.message).join(' '))
}

/** Preserve the authored plan and completed batches. Only an incomplete structured
 * reply may narrow a failed review into adjacent pairs; no semantic veto is bypassed. */
export async function reviewNikoPlanBatches<T extends { boundaries:readonly { decision:string }[] }>(
  candidate:Plan,review:(batch:Plan,start:number,signal:AbortSignal)=>Promise<T>,signal:AbortSignal,
){
  const assessments:{ from:number;to:number;assessment:T }[]=[]
  const total=candidate.scenes.length
  const check=async(from:number,to:number):Promise<void>=>{
    signal.throwIfAborted()
    const scenes=candidate.scenes.slice(from,to)
    const batch={ ...candidate,scenes,durationSeconds:candidate.durationSeconds*scenes.length/total,
      ...(candidate.dialogue?{ dialogue:candidate.dialogue.slice(from,to) }:{}),
      ...(candidate.nativeAudio?{ nativeAudio:{ ...candidate.nativeAudio,
        ...(candidate.nativeAudio.shotAudio?{ shotAudio:candidate.nativeAudio.shotAudio.slice(from,to) }:{}) } }:{}) }
    let result:T
    try{result=await review(batch,from+1,signal)}
    catch(error){
      signal.throwIfAborted()
      if(error instanceof NgBoundaryPreflightIncomplete&&scenes.length>2){
        for(let next=from;next<to-1;next++)await check(next,next+2)
        return
      }
      if(from>0&&error instanceof HarnessError&&error.code==='PHOENIX_H3_PREFLIGHT_SEMANTIC')
        throw new HarnessError('Lote global tomas '+String(from+1)+' a '+String(to)+'; indices locales 1 a '+
          String(scenes.length)+'. '+error.message,error.code)
      throw error
    }
    if(result.boundaries.length!==scenes.length-1||result.boundaries.some(b=>b.decision==='gap'||b.decision==='unclear'))
      throw new HarnessError('Area de mejora: faltan acciones causales entre tomas antes de reservar GPU.','PHOENIX_H3_PREFLIGHT_SEMANTIC')
    assessments.push({ from:from+1,to,assessment:result })
  }
  for(let from=0;from<total-1;from+=3)await check(from,Math.min(total,from+4))
  return { source:'planned-not-observed' as const,assessments }
}
