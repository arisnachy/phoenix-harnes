/** A failed NG project with no approved prefix may be retried from the same
 * reference and exact storyboard. Never restart an approved prefix: those
 * projects need the separate latent-resume implementation. */
export function buildNgRetakeScenes(scenes:readonly string[],dialogue:readonly string[],approved:readonly boolean[],
  ordinal:number,direction:string):string[]{
  if(![2,3].includes(scenes.length)||dialogue.length!==scenes.length||approved.length!==scenes.length||approved[0]
    ||!Number.isSafeInteger(ordinal)||ordinal<1||ordinal>scenes.length||!direction.trim()||direction.length>700
    ||/\[(?:speaker|cast|anchor|cut|scene change)\b/iu.test(direction))throw Error('La revision requiere preservar las tomas aprobadas y corregir solo el contenido confirmado.')
  return scenes.map((scene,i)=>{
    const exact=' Continuity correction: preserve the approved identity, exact costume and all props. Follow the planned camera and physical action in order; stage the actual entry or movement visibly before the next action.'
    const voice=dialogue[i]?.trim()?' Articulate the assigned Spanish dialogue exactly, clearly and at a natural pace; keep a short closed-mouth pause before the cut.':''
    const correction=i+1===ordinal?' Specific visual correction: '+direction.trim():''
    const revised=scene+exact+voice+correction
    if(revised.length>2000)throw Error('La direccion de la toma corregida supera el limite. No se cambia el plan original.')
    return revised
  })
}
export type NgVoiceReview = 'corroborated'|'current-unverified'|'raw-tail-unverified'|'current-discrepancy'|'raw-tail-discrepancy'|'current-unplanned-speech'|'raw-unplanned-speech'|'ambient-voice-review'
/** Keep the final-current and pre-trim raw verdicts separate. Failure to
 * certify a raw tail is not evidence of mispronounced dialogue. */
export function classifyNgVoiceReview(current:boolean|'review',raw?:boolean|'review'):NgVoiceReview {
  if(current===false)return 'current-discrepancy'
  if(current!==true)return 'current-unverified'
  if(raw===false)return 'raw-tail-discrepancy'
  if(raw==='review')return 'raw-tail-unverified'
  return 'corroborated'
}
function voiceNotice(voice:boolean,review?:NgVoiceReview):string {
  if(voice&&(!review||review==='corroborated'))return 'Dialogo corroborado. '
  switch(review){
    case 'raw-tail-unverified':return 'Dialogo corroborado en el video final; aun verifico que no se perdiera voz al ajustar la duracion. '
    case 'raw-tail-discrepancy':return 'Dialogo corroborado en el video final; detecte una discrepancia en el audio previo al recorte. '
    case 'current-unplanned-speech':return 'Detecte habla no prevista corroborada; aun falta comprobar su origen visual y ambiente. '
    case 'raw-unplanned-speech':return 'Detecte habla no prevista antes del ajuste de duracion; aun debo comprobar el video final. '
    case 'ambient-voice-review':return 'Hay voces de ambiente permitidas; aun falta comprobar su mezcla y origen. '
    case 'current-discrepancy':return 'Area de mejora: discrepancia de pronunciacion o audio confirmada en el video final. '
    default:return 'Area de mejora: la revision de pronunciacion o audio aun no es concluyente. '
  }
}
/** Report evidence, not the requested repair scope. NG currently renders a joint project. */
export function formatNgCandidateStatus(input:{ total:number
  voice:boolean
  voiceReview?:NgVoiceReview
  extraSpeechNotice?:string
  visualStatus:string
  mouthStatus:string
  mixedFrames:readonly number[]
  lineage?:'verified-retake4'|'verified-split24-review' }):string{
  const approved=input.voice&&!input.extraSpeechNotice&&input.visualStatus==='consistent-samples'&&!input.mixedFrames.length&&['consistent-samples','not-applicable'].includes(input.mouthStatus)
  const production=input.lineage==='verified-split24-review'&&input.total===6
    ?'Prueba local Director NG: revision de solo lectura del candidato exacto de 24 segundos y seis partes nativas; no se regenero ninguna toma. '
    :input.lineage==='verified-retake4'&&input.total===4
      ?'Prueba local Director NG: revision del montaje de 4 tomas. El recibo verificado confirma que se reutilizaron los tres latentes nativos originales y solo se remuestreo la cuarta parte. No certifica igualdad exacta de fotogramas. '
      :'Prueba local Director NG: montaje conjunto de '+input.total+' tomas; no se ha demostrado que el motor renderizara solo una toma. '
  return production
    +(input.extraSpeechNotice||voiceNotice(input.voice,input.voiceReview))
    +(input.mixedFrames.length?'Area de mejora: fotogramas superpuestos '+input.mixedFrames.join(',')+' en empalme. ':'')
    +(input.visualStatus==='consistent-samples'&&!input.mixedFrames.length?'Muestras de tomas y uniones coherentes. ':input.visualStatus==='visual-mismatch'?'Area de mejora visual confirmada. ':'Revision visual no concluyente. ')
    +(approved?'Candidato con muestras corroboradas. ':'Candidato conservado: no es entrega aprobada. ')
    +'Sincronizacion labial aun no certificada.'
}

/** A not-certified review must disclose the precise remaining evidence, not
 * promote uncertainty to a confirmed defect or trigger another render. */
interface NgFindingReportRecord {
  readonly kind:string
  readonly ordinal:number
  readonly verdict:{
    readonly status:string
    readonly reason?:string
    readonly findings?:readonly { readonly check:string
      readonly decision:string
      readonly frames:readonly number[]
      readonly reason:string }[]
  }
}
const findingChecks:Record<string,string>={ cast:'reparto',props:'objetos',style:'estilo',continuity:'continuidad',mouth:'boca',narrative:'narrativa' }
const findingKinds:Record<string,string>={ shot:'toma',seam:'empalme fisico',editorial:'corte editorial',assembly:'montaje',
  'visible-cut-candidate':'posible corte interno' }
const cleanFindingReason=(s:string)=>s.replace(/[\u0000-\u001f\u007f]+/gu,' ').replace(/\s+/gu,' ').trim().slice(0,180)
export function formatNgVisualFindingNotice(records:readonly NgFindingReportRecord[]):string{
  const confirmed:string[]=[],pending:string[]=[]
  for(const record of records){
    const prefix=(findingKinds[record.kind]??'revision')+' '+record.ordinal
    let outstanding=false
    for(const f of record.verdict.findings??[]){
      if(f.decision!=='mismatch'&&f.decision!=='unclear')continue
      outstanding=true
      const frames=f.frames.filter(n=>Number.isSafeInteger(n)&&n>=0).slice(0,5)
      const label=prefix+' / '+(findingChecks[f.check]??'evidencia')+(frames.length?' (fotogramas '+frames.join(', ')+')':'')
      const reason=cleanFindingReason(f.reason)
      const target=f.decision==='mismatch'?confirmed:pending
      if(target.length<4)target.push(label+(reason?': '+reason:''))
    }
    if(!outstanding&&record.verdict.status==='not-certified'&&pending.length<4)
      pending.push(prefix+': '+(cleanFindingReason(record.verdict.reason??'')||'evidencia insuficiente.'))
  }
  const notices:string[]=[]
  if(confirmed.length)notices.push('Areas de mejora confirmadas: '+confirmed.join('; ').slice(0,800)+'.')
  if(pending.length)notices.push('Areas pendientes de comprobar (no son defectos confirmados): '+pending.join('; ').slice(0,800)+'.')
  return notices.length?' '+notices.join(' '):''
}
