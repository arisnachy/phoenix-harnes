/** Only an explicit request concerning the retained production, not unrelated
 * video files or a general request for editing. Host still checks exact receipt. */
export function classifyH3SavedIntent(text:string|undefined):'review'|'last-repair'|'memory-proof'|undefined{
  if(!text)return undefined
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
