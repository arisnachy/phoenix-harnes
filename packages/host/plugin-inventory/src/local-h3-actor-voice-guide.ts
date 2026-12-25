import { createHash } from 'node:crypto'
import { lstat, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { inspectWav, type QwenVoiceArtifactInput, type QwenVoiceArtifactReceipt } from './qwen-voice-artifact.js'

export interface NikoActorVoiceInput {
  folder:string
  revision:string
  ordinal:number
  speaker:string
  style:string
  delivery?:string
  appearance?:'adult-woman'|'adult-man'|'girl'|'boy'|undefined
  language:string
  line:string
  maxSeconds:number
  recovered:boolean
}
export interface NikoActorVoiceGuide { wav:Buffer;sha:string;seconds:number;path:string }
const digest=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex')
const missing=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==='ENOENT'
async function owned(path:string,limit:number,signal:AbortSignal):Promise<Buffer|undefined>{
  try{const st=await lstat(path);if(!st.isFile()||st.isSymbolicLink()||st.size>limit)throw Error('Archivo de voz inválido.')
    return await readFile(path,{ signal })}catch(e){if(missing(e))return undefined;throw e}
}
/** A guide belongs to one exact actor design, line, shot and plan revision. Never recast on recovery. */
export async function prepareNikoActorVoiceGuide(input:NikoActorVoiceInput,signal:AbortSignal,
  render:(request:QwenVoiceArtifactInput,signal:AbortSignal)=>Promise<QwenVoiceArtifactReceipt>):Promise<NikoActorVoiceGuide>{
  signal.throwIfAborted()
  if(!/^[a-f0-9]{64}$/u.test(input.revision)||!Number.isSafeInteger(input.ordinal)||input.ordinal<1||input.ordinal>240||
    !input.speaker.trim()||!input.style.trim()||input.style.length>480||!input.line.trim()||input.line.length>360||
    !/^(?:spanish|español|es(?:-419)?)$/iu.test(input.language.trim())||
    !Number.isFinite(input.maxSeconds)||input.maxSeconds<=0||input.maxSeconds>6.5834)
    throw Error('Plan de voz del actor inválido.')
  const gender=input.appearance==='girl'||input.appearance==='adult-woman'?'feminine':input.appearance==='boy'||input.appearance==='adult-man'?'masculine':'neutral'
  const style=input.style,actorId='actor-'+digest(JSON.stringify({ speaker:input.speaker.normalize('NFKC').trim().toLowerCase(),style,language:'es-419' })).slice(0,32)
  const voiceDesign=input.delivery?style+'. Delivery: '+input.delivery:style
  if(voiceDesign.length>500)throw Error('Acorta la dirección vocal sin modificar la identidad.')
  const request:QwenVoiceArtifactInput={ actorId,voiceDesign,gender,language:'es-419',text:input.line }
  const identity={ version:1,revision:input.revision,ordinal:input.ordinal,request }
  const stem=join(input.folder,'shot-'+input.ordinal+'-actor-guide-'+digest(JSON.stringify(identity)).slice(0,24))
  const wavPath=stem+'.wav',receiptPath=stem+'.json'
  const valid=(wav:Buffer,sha:string,seconds:number):NikoActorVoiceGuide=>{
    if(digest(wav)!==sha||inspectWav(wav)!==seconds)throw Error('Recibo de voz alterado.')
    if(seconds>input.maxSeconds)throw Error('La frase excede la duración segura de esta toma. Acorta el diálogo creativo antes del render; no se cortará la voz.')
    return { wav,sha,seconds,path:wavPath }
  }
  const previous=await owned(wavPath,640000,signal),receipt=await owned(receiptPath,4096,signal)
  if(previous||receipt){
    if(!previous||!receipt)throw Error('Recibo de voz incompleto; se conserva para recuperación.')
    const row=JSON.parse(receipt.toString('utf8')) as { identity?:unknown;sha?:string;seconds?:number }
    if(JSON.stringify(row.identity)!==JSON.stringify(identity)||typeof row.sha!=='string'||typeof row.seconds!=='number')throw Error('Recibo de voz alterado.')
    return valid(previous,row.sha,row.seconds)
  }
  if(input.recovered)throw Error('Falta la voz exacta del intento conservado; se bloquea la recuperación.')
  const result=await render(request,signal)
  const wav=await owned(result.wavPath,640000,signal)
  if(!wav)throw Error('Falta el WAV de actor generado.')
  const guide=valid(wav,result.sha256,result.seconds)
  await writeFile(wavPath,wav,{ flag:'wx',signal });await writeFile(receiptPath,JSON.stringify({ identity,sha:guide.sha,seconds:guide.seconds }),{ flag:'wx',signal })
  return guide
}
