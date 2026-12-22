import type { ToolResultNode } from '@phoenix-ai/dsh-client-runtime/client'

export type VideoRecovery = {
  readonly category: 'action' | 'brief' | 'speaker'
  readonly speaker?: string
  readonly resolved: boolean
}

type Plan = {
  readonly key: string
  readonly image: string
  readonly video: string
  readonly scenes: readonly string[]
  readonly speaker?: string
}

function plan(raw: string | undefined): Plan | undefined {
  if (!raw || raw.length > 80_000) return undefined
  try {
    const row=JSON.parse(raw) as Record<string,unknown> | null
    if (!row || Array.isArray(row) || typeof row.durationSeconds!=='number' || !Number.isFinite(row.durationSeconds)) return undefined
    const string=(value:unknown)=>typeof value==='string'?value.trim():''
    const scenes=Array.isArray(row.scenes)?row.scenes.map(string):[]
    const speakers=new Set(scenes.flatMap(scene=>[...scene.matchAll(/\[speaker:\s*([\p{L}\p{M}][\p{L}\p{M}\p{N} .'-]{0,39})\]/giu)]
      .map(m=>m[1]?.trim()).filter((name):name is string=>!!name)))
    const speaker=speakers.size===1?[...speakers][0]:undefined
    return { key:JSON.stringify([row.durationSeconds,row.seriesId,row.episode,row.workspace]),
      image:string(row.imagePrompt),video:string(row.videoPrompt),scenes,...(speaker?{ speaker }:{}) }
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
  if (!commonImage && !commonVideo) return undefined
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
