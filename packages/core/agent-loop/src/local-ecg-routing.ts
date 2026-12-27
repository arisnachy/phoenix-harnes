import { classifyLocalMedicalIntent,localExpertAttachmentHints,type Message } from '@phoenix-ai/dsh-llm'

export const ECG_IMAGE_TOOL='local_ecg_image_expert'
export type EcgImageRoute='explicit'|'conditional'

/** A current authorized single image only. No historic attachment, remote route,
 * creation request, negation, unrelated medical image or repeated expert call. */
export function ecgImageRoute(
  provider:string,offered:readonly string[],humans:readonly Message[],alreadyCalled:boolean,
):EcgImageRoute|undefined{
  if(provider!=='phoenix-local'||alreadyCalled||!offered.includes(ECG_IMAGE_TOOL)||humans.length!==1)return undefined
  const message=humans[0]
  if(!message||message.role!=='user'||message.source.kind!=='user')return undefined
  const content=message.content
  if(content.filter(b=>b.type==='image').length!==1||content.some(b=>b.type!=='image'&&b.type!=='text'))return undefined
  const text=content.flatMap(b=>b.type==='text'?[b.text]:[]).join(' ')
  const intent=classifyLocalMedicalIntent(text,localExpertAttachmentHints(content))
  return intent==='ecg-image'?'explicit':intent==='conditional-medical'?'conditional':undefined
}

/** Use only the visual model's public candidate description; never turn its
 * medical prose into parameters, diagnoses, or measurements. Recognizing an ECG
 * is an image-routing decision, not a clinical claim. */
export function candidateRecognizesEcg(text:string):boolean{
  const t=text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu,'')
  if(!/\b(?:ecg|ekg|electrocardiograma|electrocardiogram)\b/u.test(t))return false
  if(/\bno (?:es|parece(?: ser)?|puedo identificar) (?:un )?(?:ecg|ekg|electrocardiograma)\b/u.test(t)
    ||/\bnot (?:an? )?(?:ecg|ekg|electrocardiogram)\b/u.test(t))return false
  const evidence=[
    /\b(?:derivaciones|leads?|v[1-6]|avr|avl|avf)\b/u,
    /\b(?:qrs|ondas? [pt]|waveforms?)\b/u,
    /\b(?:trazado|ritmo|trace|rhythm|calibracion)\b/u,
  ]
  return evidence.filter(pattern=>pattern.test(t)).length>=2
}
