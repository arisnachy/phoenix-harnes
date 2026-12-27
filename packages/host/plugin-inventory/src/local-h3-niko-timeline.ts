import { type Plan, resolveH3SpeakerVoice } from './local-h3-production.js'
import { assessLocalH3SpeechBudget } from './local-h3-director.js'
import { assertNikoPlanPreflight, nikoIdentityKey } from './local-h3-niko-preflight.js'
import { assertSharedContinuityGuards, CANONICAL_CUT_MARKER, type ContinuityContractReceipt } from './local-h3-continuity-contract.js'

export interface NikoShotClock {
  ordinal: number
  baseOrdinal: number
  continuation: boolean
  deliveredFrames: number
  keepFrames: number
  scene: string
  anchor: string
  cast: readonly string[]
  returning: readonly string[]
}
export interface NikoTimeline {
  cutAware: boolean
  shots: readonly NikoShotClock[]
  targetFrames: number
  finishWarning?: string
  /** Recibo del contrato común de continuidad; presente siempre que la línea de tiempo compila. */
  continuity?: ContinuityContractReceipt
}
/** Require speech-free overlap only for a real latent continuation. */
export function nikoSpeechDeadline(deliveredFrames:number,trimTailFrames:number,followingContinuation:boolean):number {
  const delivered=deliveredFrames/24
  return Math.max(0,Math.min(delivered-(followingContinuation?22/24:0),
    (deliveredFrames-trimTailFrames)/24-.08))
}
const actorKey = nikoIdentityKey
// Detección canónica de marcas compartida por todas las rutas H3 (fuente única de verdad).
const cut = CANONICAL_CUT_MARKER
const independentFrames=158, continuationFrames=136, standardTail=18, shortEditorialTail=62

function tailLimit(total:number,independent:number,requested:number):number {
  return total<=2&&independent===total&&requested>=total*96?shortEditorialTail:standardTail
}

interface ClockAlternative {
  total:number
  independent:number
  raw:number
  surplus:number
  maxTail:number
}

/** Only suggest clocks the same compiler arithmetic admits. Narrative and speech remain separate mandatory checks. */
function clockAlternative(requested:number,total:number,independent:number):ClockAlternative|undefined {
  if(!Number.isSafeInteger(requested)||requested<1||requested>240*independentFrames+2)return undefined
  let best:ClockAlternative|undefined
  // Bound by the existing 240-shot compiler ceiling. Choose the smallest structural change,
  // not an invented camera cut; the caller must still decide whether the story justifies it.
  const score=(candidate:ClockAlternative)=>[
    Math.abs(candidate.total-total),Math.abs(candidate.independent-independent),
    candidate.surplus<0?1:0,Math.abs(candidate.surplus),candidate.independent,
  ]
  for(let shots=1;shots<=240;shots++){
    for(let bases=1;bases<=shots;bases++){
      const raw=bases*independentFrames+(shots-bases)*continuationFrames
      const surplus=raw-requested,maxTail=tailLimit(shots,bases,requested)
      if(surplus< -2||surplus>bases*maxTail)continue
      const candidate={ total:shots,independent:bases,raw,surplus,maxTail }
      if(!best){best=candidate;continue}
      const left=score(candidate),right=score(best)
      for(const [index,value] of left.entries()){
        const delta=value-(right[index]??0)
        if(delta<0)best=candidate
        if(delta!==0)break
      }
    }
  }
  return best
}

function durationDiagnostic(requested:number,raw:number,total:number,independent:number,maxTail:number,exactEditorial:boolean):string {
  const surplus=raw-requested
  const counts=(shots:number,bases:number)=>
    `${shots} toma${shots===1?'':'s'}, ${bases} independiente${bases===1?'':'s'} (incluye la inicial), `
    +`${shots-bases} ${shots-bases===1?'continuación':'continuaciones'} y ${bases-1} corte${bases===2?'':'s'} [cut]`
  const current='La duración pide replanificar tomas antes de renderizar; no se recortará una unión activa ni diálogo. '
    +`Cuadros solicitados ${requested}, generados ${raw}, delta ${surplus>0?'+':''}${surplus}. ${counts(total,independent)}. `
    +`${independent} frontera${independent===1?'':'s'} de recorte de hasta ${maxTail} cuadros (máximo ${independent*maxTail} total); `
    +'déficit permitido 2 cuadros sin inventarlos. '
  if(exactEditorial)return current+'Conserva el reloj editorial calificado y replanifica las acciones según su duración exacta.'
  const alternative=clockAlternative(requested,total,independent)
  if(!alternative)return current+'Ninguna combinación del perfil calificado admite esta duración; replanifica la acción o la duración.'
  const edit=alternative.surplus>=0?`recortar ${alternative.surplus} cuadros`
    :`conservar ${alternative.raw} cuadros sin inventar los ${-alternative.surplus} que faltan`
  return current+'Sugerencia de reloj, no de montaje: '+counts(alternative.total,alternative.independent)
    +` = ${alternative.raw} cuadros; ${edit} en ${alternative.independent} frontera${alternative.independent===1?'':'s'} `
    +`(máximo ${alternative.independent*alternative.maxTail}). `
    +'Usa los cortes solo si los justifica la narrativa; no introduzcas un corte artificial. '
    +'Al usar [cut], conserva [cast: nombres visibles] en cada toma y [anchor: estado inmóvil inicial] en cada corte. '
    +'Si la acción no permite esa estructura, replanifica acción/duración; vuelve a validar continuidad, diálogo y cierres completos.'
}

/** Parse explicit first-frame anchors and schedule independent tails before allocating GPU. */
export function compileNikoTimeline(plan: Plan,
  options?:{ exactEditorialFrames:96;qualifiedSplit60?:true }|{ nativeOriginalSeconds:12|15 }): NikoTimeline {
  const total=plan.scenes.length
  if(!total || total>240 || !Number.isFinite(plan.durationSeconds) || plan.durationSeconds<=0
    || !plan.nativeAudio || (plan.dialogue && plan.dialogue.length!==total))throw Error('Plan del director incompatible.')
  const native=options&&'nativeOriginalSeconds' in options?options.nativeOriginalSeconds:undefined
  const editorial=options&&'exactEditorialFrames' in options?options:undefined
  if(native!==undefined){
    if(![12,15].includes(native)||(total!==1&&native!==15)||plan.series||plan.guideWav||plan.standaloneRepair
      ||plan.scenes.slice(1).some(scene=>!cut.test(scene)))
      throw Error('Native Original requiere tomas independientes. Conserva la duración y marca cada corte posterior con [cut], [cast: ...] y [anchor: ...].')
    if(plan.durationSeconds!==native*total)throw Error('Native Original duration differs from qualification.')
  }
  if(editorial && (plan.durationSeconds!==total*4 || total<2 || (total>4&&total!==6&&!(editorial.qualifiedSplit60===true&&total===15))))throw Error('El director NG requiere tomas editoriales exactas de cuatro segundos.')
  assertNikoPlanPreflight(plan)
  // Contrato común de continuidad: toda ruta, sin depender de la duración ni de la calificación.
  // El split editorial NG (exactEditorialFrames:96) delega la igualdad de endpoints en el revisor
  // local del Host; las comprobaciones estructurales corren siempre aquí.
  const continuity=assertSharedContinuityGuards(plan.scenes,{ stateEquality:editorial?.exactEditorialFrames!==96 })
  const cutAware=!!plan.universalCast||!!plan.artReferences?.length||plan.scenes.slice(1).some(scene=>cut.test(scene))
  const known=new Set<string>()
  let currentCast:readonly string[]=[]
  let baseOrdinal=1
  const shots=plan.scenes.map((raw,index):NikoShotClock=>{
    const ordinal=index+1
    const continuation=index!==0&&!cut.test(raw)
    const hasArt=plan.artReferences?.some(ref=>ref.ordinal===ordinal)??false
    if(continuation&&hasArt)throw Error('La referencia de arte nueva requiere corte independiente, no continuación latente.')
    if(!continuation)baseOrdinal=ordinal
    let scene=raw.replace(cut,'').trim()
    let anchor=index===0?plan.imagePrompt:''
    let cast:readonly string[]=[]
    let returning:readonly string[]=[]
    if(cutAware){
      const castMark=/\[cast:\s*([^\]]+)\]/iu.exec(scene)
      const anchorMark=/\[anchor:\s*([^\]]+)\]/iu.exec(scene)
      if(!castMark || (!continuation && index!==0 && !anchorMark)) {
        throw Error('Antes de renderizar, indica [cast: nombres visibles] en cada toma y [anchor: estado inmóvil inicial] en cada [cut].')
      }
      const listing=(castMark[1]??'').trim()
      const names=/^(?:none|ninguno)$/iu.test(listing)?[]:listing.split(',').map(name=>name.trim()).filter(Boolean)
      if((!names.length&&!/^(?:none|ninguno)$/iu.test(listing)) || names.length>2
        || names.some(name=>name.length>80 || /[\r\n<>\[\]]/u.test(name))
        ||new Set(names.map(actorKey)).size!==names.length)throw Error('Reparto de toma inválido: hasta dos identidades explícitas.')
      cast=names
      if(continuation){
        if(cast.some(name=>!currentCast.some(old=>actorKey(old)===actorKey(name)))) {
          throw Error('Un actor nuevo requiere [cut] y ancla independiente con su referencia; no se inventará en el latente.')
        }
      }else{
        returning=cast.filter(name=>known.has(actorKey(name))||plan.characterReferences?.some(ref=>actorKey(ref.name)===actorKey(name)))
        // The local editor composes both temporary identity references into one labeled input.
        currentCast=cast
        cast.forEach(name=>known.add(actorKey(name)))
        if(index!==0) anchor=(anchorMark?.[1]??'').trim()
        if(anchor.length<8||anchor.length>2000)throw Error('Ancla inicial inválida; describe solo el primer fotograma del plano.')
      }
      scene=scene.replace(/\[(?:cast|anchor):[^\]]+\]/giu,'').trim()
    }
    if(!scene)throw Error('Cada toma necesita una acción literal y distinta.')
    const line=plan.dialogue?.[index]?.trim()??''
    // A standalone one-voice shot has an unambiguous speaker if the explicitly
    // named visible actor is also the sole declared voice and performs speech.
    // Restore only the missing structural marker; do not invent a dialogue or
    // guess among actors, off-screen voices or unnamed background speakers.
    const named=cast.length===1?cast[0]:undefined
    const soleVoice=plan.speakerVoices?.length===1?plan.speakerVoices[0]?.speaker:undefined
    if(cutAware&&line&&named&&soleVoice
      &&actorKey(soleVoice)===actorKey(named)
      &&!/\[speaker\s*:/iu.test(scene)
      &&!/\b(?:voice[- ]?over|off[- ]screen|voz en off|fuera de cuadro|radio|narrador|narrator)\b/iu.test(scene)){
      const clauses=[...scene.matchAll(/[^.!?]+[.!?]?/gu)].filter(m=>
        actorKey(m[0]).startsWith(actorKey(named)+' ')
        &&/\b(?:speaks?|whispers?|talks?|says?|answers?|replies?|asks?|habla|susurra|dice|responde|pregunta)\b/iu.test(m[0]))
      const clause=clauses.length===1?clauses[0]:undefined
      if(clause&&clause.index!==undefined){
        const index=clause.index+clause[0].length-clause[0].trimStart().length
        scene=scene.slice(0,index)+'[speaker: '+named+'] '+scene.slice(index)
      }
    }
    const speakers=[...scene.matchAll(/\[speaker:\s*([^\]]+)\]/giu)]
    if(/\[speaker\s*:/iu.test(scene)&&(!line||speakers.length!==1||!speakers[0]?.[1]?.trim()))
      throw Error('Toma '+ordinal+': escribe la frase literal en dialogue; elimina la marca de hablante si no habla.')
    const speaker=actorKey(speakers[0]?.[1]??'')
    const direction=' '+scene.normalize('NFKC').toLowerCase()
    if(speaker&&plan.speakerVoices?.some(({ speaker:name })=>{
      const other=actorKey(name)
      return other!==speaker&&direction.split(' '+other).slice(1)
        .some(tail=>
          /^\s+(?:begins|starts)\s+to\s+(?:speak|answer|respond|talk)\b/u.test(tail)
                || /^\s+(?:empieza|comienza)\s+a\s+(?:hablar|responder|contestar)\b/u.test(tail))
    }))throw Error('Toma '+ordinal+': no anticipes otra voz; reserva su respuesta a su propia toma.')
    if(index>0&&continuation
      &&/\b(?:reverse (?:over[- ]the[- ]shoulder )?(?:angle|shot)|shot[- ]reverse[- ]shot|contraplano)\b/iu.test(scene))
      throw Error('Toma '+ordinal+': marca el corte de cámara con [cut], [cast: nombres] y [anchor: composición inicial].')
    if(line&&(speakers.length!==1 || (cutAware&&!cast.some(name=>actorKey(name)===actorKey(speakers[0]?.[1]??''))))) {
      throw Error('Falta hablante visible inequívoco en toma '+ordinal)
    }
    const deliveredFrames=native===12?294:native===15?362:
      editorial?.exactEditorialFrames??(continuation?continuationFrames:independentFrames)
    return { ordinal,baseOrdinal,continuation,deliveredFrames,keepFrames:deliveredFrames,scene,anchor,cast,returning }
  })
  const requested=Math.round(plan.durationSeconds*24)
  const raw=shots.reduce((sum,s)=>sum+s.deliveredFrames,0)
  const surplus=raw-requested
  const boundaries=shots.filter((shot,i)=>i===shots.length-1 || (!shots[i+1]?.continuation && shot.ordinal===i+1))
  // Short editorial cuts may retain four verified seconds of the fixed 158-frame worker.
  // Never discard the tail of a clip that feeds an AV latent continuation.
  const maxTail=tailLimit(total,boundaries.length,requested)
  if(surplus>boundaries.length*maxTail || surplus < -2)
    throw Error(durationDiagnostic(requested,raw,total,boundaries.length,maxTail,options!==undefined))
  const crop=Math.max(0,surplus)
  boundaries.forEach((shot,i)=>{shot.keepFrames-=Math.floor(crop/boundaries.length)+(i<crop%boundaries.length?1:0)})
  // Preserve the complete native ending only for a flexible duration.
  // Every earlier cut and latent predecessor keeps its original clock.
  const last=shots.at(-1)
  const extra=plan.retainedEventContract&&plan.naturalEnding&&!editorial&&last?last.deliveredFrames-last.keepFrames:0
  if(last&&extra>0)last.keepFrames=last.deliveredFrames
  for(const shot of shots){
    const dialogue=plan.dialogue?.[shot.ordinal-1]?.trim()??''
    if(!dialogue)continue
    const marker=/\[speaker:\s*([^\]]+)\]/iu.exec(shot.scene)
    const name=marker?.[1]?.trim()
    const spokenDirection=marker ? shot.scene.slice(marker.index+marker[0].length).split(/[.!?;]/u)[0]??'' : ''
    const speechClause=/\b(?:speaks?|whispers?|talks?|says?|habla|susurra|dice)\b/iu.test(spokenDirection) ? spokenDirection : ''
    const specific=resolveH3SpeakerVoice(plan.speakerVoices,name,!!plan.speakerVoices)
    const budget=assessLocalH3SpeechBudget({ dialogue,durationSeconds:shot.keepFrames/24,
      language:plan.nativeAudio.language,delivery:speechClause+' '+(specific?.voice??plan.nativeAudio.voice) })
    if(budget.status==='replan')throw Error('Replanifica la toma '+shot.ordinal+' antes de generar: '
      +budget.words+' palabras para un máximo de '+budget.maxWords+' en '+budget.availableSeconds.toFixed(2)
      +' segundos útiles. Conserva palabras y voz; divide la acción o amplía la duración.')
  }
  const targetFrames=raw-crop+extra
  return { cutAware,shots,targetFrames,continuity,...(targetFrames!==requested?{
    finishWarning:'Duración real '+(targetFrames/24).toFixed(3)+' s; '+(extra>0?'conservo completo el cierre audiovisual nativo.':'el reloj de video no añade fotogramas inventados.') }: {}) }
}

/** A corroborated late line may require an independent next cut, never shortening accepted speech.
 * Keep the same scene/cast anchor and immutable episode plan. Changes apply only to future clocks. */
export function adaptNikoLateOverlap(plan:Plan,timeline:NikoTimeline,ordinal:number,
  bounds:{ start:number;end:number }):NikoTimeline|undefined {
  const current=timeline.shots[ordinal-1],next=timeline.shots[ordinal]
  if(!current||!next?.continuation||!plan.nativeAudio||!plan.dialogue?.[ordinal-1]?.trim()
    ||!Number.isFinite(bounds.start)||!Number.isFinite(bounds.end)||bounds.start<0||bounds.end<=bounds.start
    ||bounds.end<=nikoSpeechDeadline(current.deliveredFrames,current.deliveredFrames-current.keepFrames,true)
    ||bounds.end>nikoSpeechDeadline(current.deliveredFrames,current.deliveredFrames-current.keepFrames,false))return undefined
  const shots=timeline.shots.map((shot,i)=>i<ordinal?{ ...shot }:{
    ...shot,continuation:i===ordinal?false:shot.continuation,
    deliveredFrames:i===ordinal?158:shot.deliveredFrames,
    keepFrames:i===ordinal?158:shot.deliveredFrames,
  })
  const requested=Math.round(plan.durationSeconds*24)
  const raw=shots.reduce((sum,shot)=>sum+shot.keepFrames,0)
  const boundaries=shots.filter((_,i)=>i>=ordinal&&(i===shots.length-1||!shots[i+1]?.continuation))
  const surplus=raw-requested
  if(surplus< -2||surplus>18*boundaries.length+2)return undefined
  const crop=Math.max(0,Math.min(surplus,18*boundaries.length))
  if(boundaries.length)boundaries.forEach((shot,i)=>{
    shot.keepFrames-=Math.floor(crop/boundaries.length)+(i<crop%boundaries.length?1:0)
  })
  for(const shot of shots.slice(ordinal)){
    const dialogue=plan.dialogue?.[shot.ordinal-1]?.trim()??''
    if(!dialogue)continue
    const marker=/\[speaker:\s*([^\]]+)\]/iu.exec(shot.scene)
    const name=marker?.[1]?.trim()
    const specific=resolveH3SpeakerVoice(plan.speakerVoices,name,!!plan.speakerVoices)
    const spokenDirection=marker?shot.scene.slice(marker.index+marker[0].length).split(/[.!?;]/u)[0]??'':''
    const speechClause=/\b(?:speaks?|whispers?|talks?|says?|habla|susurra|dice)\b/iu.test(spokenDirection)?spokenDirection:''
    if(assessLocalH3SpeechBudget({ dialogue,durationSeconds:shot.keepFrames/24,
      language:plan.nativeAudio.language,delivery:speechClause+' '+(specific?.voice??plan.nativeAudio.voice) }).status==='replan')return undefined
  }
  const targetFrames=raw-crop
  return { cutAware:timeline.cutAware,shots,targetFrames,...(targetFrames!==requested?{
    finishWarning:'Duración real '+(targetFrames/24).toFixed(3)+' s; el reloj de video no añade fotogramas inventados.' }:{}) }
}

/** Keep measured speech using already-rendered pixels;
 * a flexible earlier cut may retain up to half a second beyond the original timeline. */
export function adaptNikoLateTail(plan:Plan,timeline:NikoTimeline,ordinal:number,
  bounds:{ start:number;end:number }):NikoTimeline|undefined {
  if(plan.retainedEventContract&&!plan.naturalEnding)return undefined
  const current=timeline.shots[ordinal-1]
  const final=ordinal===timeline.shots.length
  // Earlier extensions are permitted only by the flexible-duration contract
  // and only when the next shot starts independently from the real retained frame.
  if(!current||(!final&&(!plan.naturalEnding||timeline.shots[ordinal]?.continuation!==false))
    ||!plan.dialogue?.[ordinal-1]?.trim()
    ||!Number.isFinite(bounds.start)||!Number.isFinite(bounds.end)||bounds.start<0||bounds.end<=bounds.start
    ||bounds.end<=nikoSpeechDeadline(current.deliveredFrames,current.deliveredFrames-current.keepFrames,false))return undefined
  const keep=Math.ceil((bounds.end+.08)*24)
  const targetFrames=timeline.targetFrames+keep-current.keepFrames
  const allowedFrames=(final?Math.round(plan.durationSeconds*24):compileNikoTimeline(plan).targetFrames)+12
  if(keep<=current.keepFrames||keep>current.deliveredFrames||targetFrames>allowedFrames)return undefined
  const shots=timeline.shots.map((shot,i)=>i===ordinal-1?{ ...shot,keepFrames:keep }:{ ...shot })
  return { cutAware:timeline.cutAware,shots,targetFrames,
    ...(!final&&timeline.continuity?{ continuity:timeline.continuity }:{}),
    finishWarning:'Duración real '+(targetFrames/24).toFixed(3)+' s para conservar completa la voz verificada.' }
}
