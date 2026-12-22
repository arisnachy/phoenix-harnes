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
