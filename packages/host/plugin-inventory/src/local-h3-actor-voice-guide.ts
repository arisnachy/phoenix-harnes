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
/** Authorization permits generating a candidate only; it is not a protected-production proof. */
export function validGuidedShortCandidateAuthorization(value:unknown,
  expected:{ profile:string|undefined;runtimeSha:string;graphSha:string }):boolean {
  if(!value||typeof value!=='object'||Array.isArray(value))return false
  const row=value as Record<string,unknown>
  return Object.keys(row).every(k=>['version','mode','scope','profile','runtimeSha','graphSha'].includes(k))
    &&row['version']===1&&row['mode']==='owner-authorized-guided-short-candidate'&&row['scope']==='native-short-6'
    &&expected.profile==='original-anyflow4'&&row['profile']===expected.profile
    &&/^[a-f0-9]{64}$/u.test(expected.runtimeSha)&&row['runtimeSha']===expected.runtimeSha
    &&/^[a-f0-9]{64}$/u.test(expected.graphSha)&&row['graphSha']===expected.graphSha
}

/** A real measured deviation is repairable; malformed metrics are not proof of a defect. */
export function assessNikoGuidedVoiceAlignment(measured:{ correlation:number;lagMs:number }):'match'|'mismatch'|'unclear'{
  if(!Number.isFinite(measured.correlation)||!Number.isFinite(measured.lagMs)
    ||measured.correlation< -1||measured.correlation>1.000001)return 'unclear'
  return measured.correlation<.65||Math.abs(measured.lagMs)>100?'mismatch':'match'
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
  render:(request:QwenVoiceArtifactInput,signal:AbortSignal)=>Promise<QwenVoiceArtifactReceipt>,
  verifyPronunciation?:(guide:NikoActorVoiceGuide,signal:AbortSignal)=>Promise<boolean|'review'>):Promise<NikoActorVoiceGuide>{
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
  const verify=verifyPronunciation
  const trialRequest=(trial:number):QwenVoiceArtifactInput=>{
    if(trial===1)return request
    return { ...request,voiceDesign:request.voiceDesign+'. Clear measured delivery; articulate each word exactly.' }
  }
  const trialFiles=(trial:number)=>({ wav:stem+'-preflight-'+trial+'.wav',receipt:stem+'-preflight-'+trial+'.json' })
  type TrialVerdict=true|false|'review'
  const readTrial=async(trial:number):Promise<{ guide:NikoActorVoiceGuide;verdict:TrialVerdict }|undefined>=>{
    const paths=trialFiles(trial)
    const bytes=await owned(paths.wav,640000,signal),receipt=await owned(paths.receipt,8192,signal)
    if(!bytes&&!receipt)return undefined
    if(!bytes||!receipt)throw Error('Preflight de pronunciación incompleto; se conserva para revisión.')
    const row=JSON.parse(receipt.toString('utf8')) as { identity?:unknown;trial?:unknown;request?:unknown;sha?:unknown;seconds?:unknown;verdict?:unknown }
    if(JSON.stringify(row.identity)!==JSON.stringify(identity)||row.trial!==trial
      ||JSON.stringify(row.request)!==JSON.stringify(trialRequest(trial))||typeof row.sha!=='string'||typeof row.seconds!=='number'
      ||(row.verdict!==true&&row.verdict!==false&&row.verdict!=='review'))throw Error('Recibo de pronunciación alterado.')
    return { guide:valid(bytes,row.sha,row.seconds),verdict:row.verdict }
  }
  const previous=await owned(wavPath,640000,signal),receipt=await owned(receiptPath,4096,signal)
  if(previous||receipt){
    if(!previous||!receipt)throw Error('Recibo de voz incompleto; se conserva para recuperación.')
    const row=JSON.parse(receipt.toString('utf8')) as { identity?:unknown;sha?:string;seconds?:number;preflightTrial?:unknown }
    if(JSON.stringify(row.identity)!==JSON.stringify(identity)||typeof row.sha!=='string'||typeof row.seconds!=='number')throw Error('Recibo de voz alterado.')
    const guide=valid(previous,row.sha,row.seconds)
    if(row.preflightTrial!==undefined){
      if(row.preflightTrial!==1&&row.preflightTrial!==2)throw Error('Recibo de pronunciación alterado.')
      const trial=await readTrial(row.preflightTrial)
      if(!trial||trial.verdict!==true||trial.guide.sha!==guide.sha)throw Error('Recibo de pronunciación alterado.')
    }else if(verify&&!input.recovered){
      // Legacy bytes may already belong to an attempt; never replace them in place.
      const legacyPath=stem+'-legacy-preflight.json'
      const legacy=await owned(legacyPath,4096,signal)
      let verdict:TrialVerdict
      if(legacy){
        const entry=JSON.parse(legacy.toString('utf8')) as { sha?:unknown;verdict?:unknown }
        if(entry.sha!==guide.sha||(entry.verdict!==true&&entry.verdict!==false&&entry.verdict!=='review'))throw Error('Recibo de pronunciación alterado.')
        verdict=entry.verdict
      }else{
        verdict=await verify(guide,signal)
        await writeFile(legacyPath,JSON.stringify({ sha:guide.sha,verdict }),{ flag:'wx',signal })
      }
      if(verdict!==true)throw Error('Pronunciación no verificada en la guía conservada; no se iniciará el render.')
    }
    return guide
  }
  if(input.recovered)throw Error('Falta la voz exacta del intento conservado; se bloquea la recuperación.')
  const renderGuide=async(r:QwenVoiceArtifactInput):Promise<NikoActorVoiceGuide>=>{
    const result=await render(r,signal)
    const wav=await owned(result.wavPath,640000,signal)
    if(!wav)throw Error('Falta el WAV de actor generado.')
    return valid(wav,result.sha256,result.seconds)
  }
  if(verify){
    for(const trial of [1,2]){
      const r=trialRequest(trial)
      if(r.voiceDesign.length>500)break
      let review=await readTrial(trial)
      if(!review){
        const guide=await renderGuide(r)
        const verdict=await verify(guide,signal)
        if(verdict!==true&&verdict!==false&&verdict!=='review')throw Error('Resultado de pronunciación inválido.')
        const paths=trialFiles(trial)
        await writeFile(paths.wav,guide.wav,{ flag:'wx',signal })
        await writeFile(paths.receipt,JSON.stringify({ identity,trial,request:r,sha:guide.sha,seconds:guide.seconds,verdict }),{ flag:'wx',signal })
        review={ guide,verdict }
      }
      if(review.verdict===true){
        const guide=review.guide
        await writeFile(wavPath,guide.wav,{ flag:'wx',signal })
        await writeFile(receiptPath,JSON.stringify({ identity,sha:guide.sha,seconds:guide.seconds,preflightTrial:trial }),{ flag:'wx',signal })
        return guide
      }
    }
    throw Error('Pronunciación no verificada tras los intentos acotados; se conservan las guías, sin gastar GPU.')
  }
  const guide=await renderGuide(request)
  await writeFile(wavPath,guide.wav,{ flag:'wx',signal });await writeFile(receiptPath,JSON.stringify({ identity,sha:guide.sha,seconds:guide.seconds }),{ flag:'wx',signal })
  return guide
}
