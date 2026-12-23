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
/** Report evidence, not the requested repair scope. NG currently renders a joint project. */
export function formatNgCandidateStatus(input:{ total:number
  voice:boolean
  visualStatus:string
  mouthStatus:string
  mixedFrames:readonly number[] }):string{
  const approved=input.voice&&input.visualStatus==='consistent-samples'&&!input.mixedFrames.length&&['consistent-samples','not-applicable'].includes(input.mouthStatus)
  return 'Prueba local Director NG: montaje conjunto de '+input.total+' tomas; no se ha demostrado que el motor renderizara solo una toma. '
    +(input.voice?'Dialogo corroborado. ':'Area de mejora: discrepancia de pronunciacion o audio. ')
    +(input.mixedFrames.length?'Area de mejora: fotogramas superpuestos '+input.mixedFrames.join(',')+' en empalme. ':'')
    +(input.visualStatus==='consistent-samples'&&!input.mixedFrames.length?'Muestras de tomas y uniones coherentes. ':input.visualStatus==='visual-mismatch'?'Area de mejora visual confirmada. ':'Revision visual no concluyente. ')
    +(approved?'Candidato con muestras corroboradas. ':'Candidato conservado: no es entrega aprobada. ')
    +'Sincronizacion labial aun no certificada.'
}
