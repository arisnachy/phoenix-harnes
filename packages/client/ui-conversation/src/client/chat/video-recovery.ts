import type { ToolResultNode } from '@phoenix-ai/dsh-client-runtime/client'

export type VideoRecovery = {
  readonly category: 'action' | 'brief' | 'speaker' | 'dialogue' | 'cast'
  readonly speaker?: string
  readonly resolved: boolean
}

type Plan = {
  readonly key: string
  readonly image: string
  readonly video: string
  readonly effectiveVideo: string
  readonly validImage: boolean
  readonly scenes: readonly string[]
  readonly dialogue: readonly string[]
  readonly speaker?: string
}

function plan(raw: string | undefined): Plan | undefined {
  if (!raw || raw.length > 80_000) return undefined
  try {
    const row=JSON.parse(raw) as Record<string,unknown> | null
    if (!row || Array.isArray(row) || typeof row.durationSeconds!=='number' || !Number.isFinite(row.durationSeconds)) return undefined
    const string=(value:unknown)=>typeof value==='string'?value.trim():''
    const scenes=Array.isArray(row.scenes)?row.scenes.map(string):[]
    const validPrompt=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>=3&&v.length<=2500&&!v.includes('\0')
    const derivedVideo=(!Object.hasOwn(row,'videoPrompt')||row.videoPrompt==='')&&Array.isArray(row.scenes)
      &&row.scenes.length>0&&row.scenes.every(validPrompt)?scenes[0]??'':''
    const effectiveVideo=validPrompt(row.videoPrompt)?row.videoPrompt.trim():derivedVideo
    const speakers=new Set(scenes.flatMap(scene=>[...scene.matchAll(/\[speaker:\s*([\p{L}\p{M}][\p{L}\p{M}\p{N} .'-]{0,39})\]/giu)]
      .map(m=>m[1]?.trim()).filter((name):name is string=>!!name)))
    const speaker=speakers.size===1?[...speakers][0]:undefined
    return { key:JSON.stringify([row.durationSeconds,row.seriesId,row.episode,row.workspace]),
      image:string(row.imagePrompt),video:string(row.videoPrompt),effectiveVideo,validImage:validPrompt(row.imagePrompt),scenes,
      dialogue:Array.isArray(row.dialogue)?row.dialogue.map(string):[],...(speaker?{ speaker }:{}) }
  } catch { return undefined }
}

/** Presentation-only classification from an actual local tool result and verified next action. */
export function videoRecovery(
  prior: ToolResultNode, successorName: string, successorArgs: string | undefined, resolved: boolean,
): VideoRecovery | undefined {
  if (!prior.isError || prior.call?.name!=='local_video_generation' || successorName!=='local_video_generation') return undefined
  const raw=prior.content.flatMap(block=>block.type==='text'?[block.text]:[]).join(' ').slice(0,2400)
  const first=plan(prior.call.argsRaw), next=plan(successorArgs)
  if (!first || !next || first.key!==next.key) return undefined
  const commonImage=!!first.image && first.image===next.image
  const commonVideo=!!first.video && first.video===next.video
  // New field-specific errors need proof that the failed field changed and the
  // other source of the same plan is preserved. Omitted summaries can be
  // recovered from valid authored scenes; malformed strings cannot.
  const precise=/^(?:Error:\s*)?(?:Guion de video|Imagen de referencia) \((videoPrompt|imagePrompt)\):/iu.exec(raw)?.[1]
  if(precise==='videoPrompt'&&commonImage&&next.validImage&&next.effectiveVideo
    &&first.video!==next.effectiveVideo)return { category:'brief',resolved }
  const commonEffective=!!first.effectiveVideo&&first.effectiveVideo===next.effectiveVideo
    &&JSON.stringify(first.scenes)===JSON.stringify(next.scenes)
  if(precise==='imagePrompt'&&(commonVideo||commonEffective)&&next.validImage&&next.effectiveVideo
    &&first.image!==next.image)return { category:'brief',resolved }
  if (!commonImage && !commonVideo) return undefined
  // Structured plan evidence: only the exact preflight finding and corresponding
  // repaired fields can turn orange to green. No inference from a generic error.
  if (/Replanifica antes de generar\./u.test(raw)
      && /dialogue: conserva solo las palabras pronunciadas, sin etiquetas de dirección\./u.test(raw)
      && first.dialogue.length===next.dialogue.length && first.scenes.length===next.scenes.length) {
    const markers=first.dialogue.map(line=>/^\[speaker:\s*([^\]\r\n]+)\]\s*(.+)$/iu.exec(line))
    const changed=markers.some(Boolean)
    const valid=first.dialogue.every((line,i)=>{
      const mark=markers[i]
      if(!mark)return line===next.dialogue[i]
      const name=mark[1]?.trim().toLowerCase()
      const matches=[...(next.scenes[i]??'').matchAll(/\[speaker:\s*([^\]\r\n]+)\]/giu)]
      return mark[2]?.trim()===next.dialogue[i] && matches.length===1
        && matches[0]?.[1]?.trim().toLowerCase()===name
    })
    if(changed&&valid) return { category:'dialogue',resolved }
  }
  if (
    /Antes de renderizar, indica \[cast: nombres visibles\] en cada toma y \[anchor: estado inmóvil inicial\] en cada \[cut\]\./u.test(raw)
      && first.scenes.length===next.scenes.length && JSON.stringify(first.dialogue)===JSON.stringify(next.dialogue)
      && first.scenes.some(scene=>!/\[cast:\s*[^\]]+\]/iu.test(scene)||(/^\s*\[cut\]/iu.test(scene)&&!/\[anchor:\s*[^\]]+\]/iu.test(scene)))
      && next.scenes.every(scene=>/\[cast:\s*[^\]]+\]/iu.test(scene)
        &&(!/^\s*\[cut\]/iu.test(scene)||/\[anchor:\s*[^\]]+\]/iu.test(scene)))) {
    return { category:'cast',resolved }
  }
  if (/Cada toma necesita una acción literal y distinta\./iu.test(raw)
    && next.scenes.length>0 && next.scenes.every(Boolean) && new Set(next.scenes).size===next.scenes.length
    && JSON.stringify(first.scenes)!==JSON.stringify(next.scenes)) return { category:'action',resolved }
  if (/El guion y la imagen de referencia deben tener entre 3 y 2500 caracteres\./iu.test(raw)
    && [next.image,next.video].every(prompt=>prompt.length>=3 && prompt.length<=2500)
    && (!commonImage || !commonVideo)) return { category:'brief',resolved }
  if (/No se pudo localizar el hablante en la referencia grupal\./iu.test(raw)) {
    if(first.speaker && first.speaker===next.speaker && (resolved||!commonImage)) {
      return { category:'speaker',speaker:first.speaker,resolved }
    }
    if(resolved && JSON.stringify(first.scenes)===JSON.stringify(next.scenes))return { category:'speaker',resolved }
  }
  return undefined
}

export type VideoPendingReview = {
  readonly shot: number
  readonly checks: readonly ('picture' | 'speech' | 'margin')[]
  readonly evidence: string
}

const pendingChecks = new Map([
  ['comprobación visual','picture'],
  ['verificación del diálogo','speech'],
  ['margen de audio antes del corte','margin'],
] as const)

/** A retained but uncertified native candidate is neither a passed check nor a confirmed defect. */
export function videoPendingReview(result: ToolResultNode): VideoPendingReview | undefined {
  if (!result.isError || result.call?.name!=='local_video_generation'
    || (result.error && result.error.code!=='PHOENIX_H3_QA_TERMINAL')) return undefined
  const evidence=result.content.flatMap(block=>block.type==='text'?[block.text]:[]).join('\n').trim()
  if (!evidence || evidence.length>1000) return undefined
  const closing='Esto no implica que la toma esté mal. No iniciar otro plan; informar al usuario.'
  if (!evidence.endsWith(closing)) return undefined
  const match=/^(?:Error:\s*)?Toma (\d{1,3}): se conservó el candidato\. No se pudo confirmar ([^.]+)\./u.exec(evidence)
  if(!match?.[2])return undefined
  const shot=Number(match[1])
  if(!Number.isSafeInteger(shot)||shot<1||shot>240)return undefined
  const checks=match[2].split(', ').map(label=>pendingChecks.get(label as Parameters<typeof pendingChecks.get>[0]))
  const verified=checks.filter((check):check is NonNullable<typeof check>=>check!==undefined)
  if(!verified.length||verified.length!==checks.length||new Set(verified).size!==verified.length)return undefined
  return { shot,checks:verified,evidence }
}
