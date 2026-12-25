/** Scoped numbered repair of the same retained production. No free-form
 * creative change is inferred or automatically dispatched by this classifier. */
export const H3_ORDINAL_REPAIR_DIRECTION_V1='Repair only this shot using sealed QA findings. Preserve the original plan, approved previous shots, literal dialogue and observed continuity.'
export const H3_ORDINAL_REPAIR_DIRECTION=H3_ORDINAL_REPAIR_DIRECTION_V1
  +' Bind vocal acting to the sole literal and close lips with no extra speech outside it.'
export function explicitH3OrdinalRepair(text:string|undefined):number|undefined {
  if(!text||text.length>1000)return undefined
  const q=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim()
  const match=new RegExp(String.raw`^(?:(?:por favor|finix|fenix|phoenix)[,\s]*)*(?:corrige|repara|arregla|rehaz)\s+`
    +String.raw`(?:solo|solamente|unicamente)\s+la toma\s+(\d{1,3})\s+del mismo (?:video|corto|clip)\b(.*)$`,'u').exec(q)
  if(!match)return undefined
  const ordinal=Number(match[1]),tail=match[2]??''
  if(!Number.isSafeInteger(ordinal)||ordinal<1||ordinal>240)return undefined
  const scope=new RegExp(String.raw`^(?:[.;,\s]+(?:conserva las (?:tomas \d{1,3} a \d{1,3}|tres) aprobadas`
    +String.raw`(?: y continua el plan original hasta finalizarlo)?|`
    +String.raw`continua el plan original hasta finalizarlo|no empieces otro video))*[.!]?$`,'u')
  if(!scope.test(tail))return undefined
  for(const range of tail.matchAll(/\btomas (\d{1,3}) a (\d{1,3}) aprobadas\b/gu)){
    if(Number(range[1])<1||Number(range[1])>Number(range[2])||Number(range[2])>=ordinal)return undefined
  }
  if(/\blas tres aprobadas\b/u.test(tail)&&ordinal<=3)return undefined
  return ordinal
}

/** Only an explicit request concerning the retained production, not unrelated
 * video files or a general request for editing. Host still checks exact receipt. */
export function classifyH3SavedIntent(text:string|undefined):'review'|'last-repair'|'ordinal-repair'|'memory-proof'|undefined{
  if(!text)return undefined
  if(explicitH3OrdinalRepair(text)!==undefined)return 'ordinal-repair'
  const q=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim()
  const prefix=/^(?:(?:por favor|finix|fenix|phoenix|please)[,\s]*)*/u
  const request=q.replace(prefix,'')
  if(/^(?:no|nunca|not|don't)\b/u.test(request))return undefined
  // Deliberate qualification scope only; ordinary review/repair must never enter this path.
  if(/^(?:haz|realiza) la prueba de memoria por etapas del mismo (?:corto|video) guardado,? sin cambiar (?:el )?guion ni publicar[.!]?$/u.test(request))return 'memory-proof'
  const last=new RegExp(String.raw`^(?:corrige|repara|arregla|rehaz|fix|repair|redo)\s+(?:solo|solamente|unicamente|only)\s+`
    +String.raw`(?:la |el |the )?(?:ultima toma|ultimo corte|last shot)\b`,'u')
  if(last.test(request)&&!/(?:\b(?:nuevo|otra|todo el video|all shots|cambia|cambie|modifica|reemplaza|agrega|anade|different)\b)/u.test(request))return 'last-repair'
  if(!/^(?:revisa|verifica|inspecciona|evalua|analiza|review|verify|inspect|check)\b/u.test(request))return undefined
  const retained=new RegExp(String.raw`\b(?:(?:mismo)\s+(?:corto|video|clip)|`
    +String.raw`(?:corto|video|clip|candidato)\s+(?:guardado|conservado|original|corregido|reparado)|(?:el\s+)?(?:corto|video|clip)\s+que\s+acabas\s+de\s+(?:entregar|generar)|(?:same|saved|retained|original|latest)\s+(?:video|clip|candidate))\b`,'u')
  if(!retained.test(request))return undefined
  // Protect the user's negative generation clauses; they authorize review,
  // never a replacement. An affirmative creative instruction still excludes this route.
  const forbidden=new RegExp(String.raw`\b(?:no|sin|ni|nor|without|do not)\s+`
    +String.raw`(?:generes?|generar(?:lo)?|regeneres?|regenerar(?:lo)?|crees?|crear(?:lo)?|renderices?|renderizar(?:lo)?|generate|create|render|cambies?|cambiar|change|modifiques?|modificar)\b`,'gu')
  const rest=request.replace(forbidden,'')
  if(/\b(?:corrige|repara|arregla|rehaz|genera|regenera|crea|renderiza|cambia|modifica|fix|repair|redo|generate|create|render|change)\b/u
    .test(rest))
    return undefined
  return 'review'
}
