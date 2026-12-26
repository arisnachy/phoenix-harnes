interface VisualShot { ordinal: number; anchor: string; cast: readonly string[]; scene: string }

const single=/^(?:\s*\[[^\]]+\]\s*)*(?:tight\s+)?(?:close[- ]?up|close shot|primer plano)\s+(?:of|on|de)\s+([^.,;]+)/iu
const knees=/\b(?:hug(?:s|ging)? (?:her |his |their )?knees|abraz\w* (?:sus |las )?rodillas)\b/iu
const stiff=/\b(?:stiff|rigid|r[ií]gid[oa]|ties[oa])\b/iu
const norm=(s:string)=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()

/** Derive the still separately from the action. Future cues are editorial data only. */
export function visualShot(shot:VisualShot,legacy=false){
  const { ordinal,anchor,cast,scene }=shot
  const issues:string[]=[]
  const actors=cast.map((name)=>{
    const raw=anchor.split(/[,;.]/u).filter(part=>norm(part.trim()).startsWith(norm(name)+' ')).join(' ')
    const clause=raw.trim()
    const pose:string[]=[]
    const required=clause.replace(/\b(?:no longer|not|never|sin|no)\s+(?:hugging (?:her |his |their )?knees|stiff|rigid|abrazando (?:sus |las )?rodillas)\b/giu,'')
    if(knees.test(required)){
      pose.push('Both knees drawn up against the chest, forearms wrapped around the shins, hands visible on the legs.')
      if(/\b(?:standing|de pie|legs extended|piernas estiradas)\b/iu.test(clause))issues.push(name+' tiene dos poses incompatibles')
    }
    if(stiff.test(required)){
      pose.push('Hold the torso rigid and the shoulders tense.')
      if(/\b(?:lying relaxed|tumbad[oa] relajad[oa])\b/iu.test(clause))issues.push(name+' tiene dos posturas incompatibles')
    }
    if(/\beyes (?:wide|open)\b/iu.test(clause)&&/\beyes (?:closed|shut)\b/iu.test(clause))issues.push(name+' tiene los ojos abiertos y cerrados')
    const side=legacy?/^\S+\s+(?:on the |a la )?(left|right|izquierda|derecha)\b/iu.exec(raw)?.[1]
      :/^\s*(?:on the |a la )?(left|right|izquierda|derecha)\b/iu.exec(clause.slice(name.length))?.[1]
    return { name,opening:clause.trim(),side,pose }
  })
  if(actors.length===2&&actors[0]?.side&&actors[0].side===actors[1]?.side&&/\bopposite sides\b/iu.test(anchor)){
    issues.push('los dos actores comparten lado pese a exigir separación central')
  }
  const focus=single.exec(scene)?.[1]?.trim()
  const pair=cast.length===2&&focus?cast.find(name=>norm(focus)===norm(name)||norm(focus).startsWith(norm(name)+' ')):undefined
  const framing=pair?'Medium wide two-shot, visual focus on '+pair+', both actors and their gestures clearly visible.':''
  const action=pair?scene.replace(/(?:tight\s+)?(?:close[- ]?up|close shot|primer plano)\s+(?:of|on|de)\s+[^.,;]+/iu,
    ()=>framing.slice(0,-1)+(legacy?(focus?.slice(pair.length)??''):focus&&focus.length>pair.length?'. '+focus:'')):scene
  if(framing&&/\b(?:face only|solo rostro|extreme close-up)\b/iu.test(anchor))issues.push('encuadre exclusivo incompatible con dos actores visibles')
  const instructions=actors.filter(a=>a.pose.length).map(a=>(legacy?a.name+' '+(a.side??''):[a.name,a.side].filter(Boolean).join(' '))+'. '+a.pose.join(' '))
  const staging=[framing,...instructions].filter(Boolean).join(' ')
  return { ordinal,actors,anchor,action,framing,staging,issues }
}

/** Collect every deterministic conflict before requesting any model work. */
export function visualPlan(shots:readonly VisualShot[],legacy=false){
  const contracts=shots.map(shot=>visualShot(shot,legacy))
  const issues=contracts.flatMap(c=>c.issues.map(detail=>'Toma '+c.ordinal+': '+detail))
  if(issues.length)throw Error('Revisa la puesta en escena antes de generar. '+issues.join('. '))
  return contracts.map((c,i)=>({ ...c,previousAction:contracts[i-1]?.action,
    nextOpening:contracts[i+1]?.anchor||undefined,source:'planned' as const }))
}

/** Only accept an older in-flight layout if every byte can be reproduced from the same plan. */
export function stagingReceipt(shots:readonly VisualShot[],planSha:string,prior?:Buffer){
  const encode=(legacy:boolean)=>JSON.stringify({ version:1,planSha,shots:visualPlan(shots,legacy) })
  const body=encode(false)
  if(!prior||prior.toString()===body)return { body,legacy:false }
  if(prior.toString()===encode(true))return { body:prior.toString(),legacy:true }
  throw Error('Contrato visual incompatible con el plan de rodaje.')
}
