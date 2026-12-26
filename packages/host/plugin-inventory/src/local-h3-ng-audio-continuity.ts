/** Read-only, exact-candidate acoustic continuity bridge. No synthesis or automatic approval. */
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { promisify } from 'node:util'

const hex = /^[a-f0-9]{64}$/u
const sha = (value: Buffer) => createHash('sha256').update(value).digest('hex')
type Span = readonly [number, number]
type Intent = 'same-environment' | 'intentional-transition' | 'unknown'
interface TimingWitness {
  readonly engine: string
  readonly candidateSha: string
  readonly receiptSha: string
  readonly fullTrack: true
  readonly checkedSamples: Span
  /** Actual lexical word/token intervals only, never synthesized from text. */
  readonly wordSeconds: readonly Span[]
  readonly timingComplete: true
}
interface VadWitness {
  readonly candidateSha: string
  readonly receiptSha: string
  readonly checkedSamples: Span
  readonly voiceSamples: readonly Span[]
}
interface AcousticSeam {
  readonly physicalFrame: number
  readonly acousticIntent: Intent
  readonly beforeEnvironmentId?: string
  readonly afterEnvironmentId?: string
}
interface AcousticPlanWitness {
  readonly planSha: string
  /** Exact plan-owned acoustic perspective, not inferred by the bridge. */
  readonly seams: readonly AcousticSeam[]
}
export interface NgAudioContinuityInput {
  readonly candidateSha: string
  readonly planSha: string
  readonly sourceRelativePath: string
  readonly frames: number
  readonly sampleRate: number
  readonly physicalSeamFrames: readonly number[]
  readonly speechVerified: boolean
  readonly recognizers?: readonly TimingWitness[]
  readonly vad?: VadWitness
  readonly acoustic?: AcousticPlanWitness
}
interface AssessorRequest {
  readonly version: 1
  readonly status: 'trusted-host-continuity-analysis'
  readonly fps: 24
  readonly frames: number
  readonly sampleRate: number
  readonly source: { readonly path: string; readonly sha256: string }
  readonly speech: {
    readonly sourceSha256: string
    readonly status: 'corroborated-full-track'
    readonly checkedSamples: Span
    readonly recognizers: readonly {
      readonly engine: string
      readonly sourceSha256: string
      readonly fullTrack: true
      readonly receiptSha256: string
    }[]
    readonly asrSpeechSamples: readonly Span[]
    readonly vad: {
      readonly sourceSha256: string
      readonly receiptSha256: string
      readonly checkedSamples: Span
      readonly voiceSamples: readonly Span[]
    }
  }
  readonly seams: readonly AcousticSeam[]
}
type Outcome =
  | { readonly status: 'not-observed'; readonly candidateSha: string; readonly reason: string; readonly approved: false }
  | {
    readonly status: 'measured-review'
    readonly candidateSha: string
    readonly review: Readonly<Record<string, unknown>>
    readonly notice: string
    readonly approved: false
  }
type Run = (request: AssessorRequest, signal: AbortSignal) => Promise<unknown>
const unavailable = (sha: string, reason: string): Outcome => ({ status: 'not-observed', candidateSha: sha, reason, approved: false })
const checked = (s:Span,samples:number) => s[0]===0 && s[1]===samples
const spanOk = (s:Span,samples:number) => Array.isArray(s) && s.length===2 && s.every(Number.isSafeInteger)
  && s[0]>=0 && s[1]>s[0] && s[1]<=samples
const safeRelative = (p:string) => p.length>0 && p.length<=240 && !isAbsolute(p)
  && !/[:\r\n]/u.test(p) && !p.split(/[\\/]/u).some(part=> !part || part==='.' || part==='..')

export function buildNgAudioContinuityReceipt(i: NgAudioContinuityInput): AssessorRequest | undefined {
  const { candidateSha, planSha, frames, sampleRate, physicalSeamFrames, recognizers, vad, acoustic } = i
  if (!hex.test(candidateSha) || !hex.test(planSha) || !safeRelative(i.sourceRelativePath)
    || !Number.isSafeInteger(frames) || frames<1 || frames>4320 || ![32000,44100,48000].includes(sampleRate)
    || !i.speechVerified || physicalSeamFrames.length>239 || !recognizers || recognizers.length!==2 || !vad || !acoustic) return undefined
  const samples=Math.round(frames*sampleRate/24)
  if (physicalSeamFrames.some((f,k)=>!Number.isSafeInteger(f)||f<=0||f>=frames||f<=(physicalSeamFrames[k-1]??0))
    || acoustic.planSha!==planSha || acoustic.seams.length!==physicalSeamFrames.length
    || acoustic.seams.some((s,k)=>s.physicalFrame!==physicalSeamFrames[k]
      || !['same-environment','intentional-transition','unknown'].includes(s.acousticIntent)
      || (s.acousticIntent==='same-environment'&&(!s.beforeEnvironmentId||s.beforeEnvironmentId!==s.afterEnvironmentId)))) return undefined
  if (new Set(recognizers.map(r=>r.engine)).size!==2||recognizers.some(r=>!r.engine||r.engine.length>128
    ||r.candidateSha!==candidateSha||!hex.test(r.receiptSha)||r.fullTrack!==true||r.timingComplete!==true
    ||!checked(r.checkedSamples,samples)||r.wordSeconds.length>512)) return undefined
  if(vad.candidateSha!==candidateSha||!hex.test(vad.receiptSha)||!checked(vad.checkedSamples,samples)
    ||vad.voiceSamples.length>512||vad.voiceSamples.some(s=>!spanOk(s,samples))) return undefined
  const intervals:Span[]=[]
  for(const r of recognizers)for(const w of r.wordSeconds){
    if(!Array.isArray(w)||w.length!==2||!w.every(Number.isFinite)||w[0]<0||w[1]<=w[0]||w[1]>samples/sampleRate) return undefined
    const s:Span=[Math.floor(w[0]*sampleRate),Math.ceil(w[1]*sampleRate)]
    if(!spanOk(s,samples))return undefined
    intervals.push(s)
  }
  if(intervals.length>512)return undefined
  const full:Span=[0,samples]
  return { version:1,status:'trusted-host-continuity-analysis',fps:24,frames,sampleRate,
    source:{ path:i.sourceRelativePath,sha256:candidateSha },speech:{
      sourceSha256:candidateSha,status:'corroborated-full-track',checkedSamples:full,
      recognizers:recognizers.map(r=>({ engine:r.engine,sourceSha256:candidateSha,fullTrack:true,receiptSha256:r.receiptSha })),
      asrSpeechSamples:intervals,vad:{
        sourceSha256:candidateSha,receiptSha256:vad.receiptSha,checkedSamples:full,voiceSamples:vad.voiceSamples },
    },seams:acoustic.seams }
}
function object(x:unknown): x is Record<string,unknown> {return typeof x==='object'&&x!==null&&!Array.isArray(x)}
const statuses=new Set(['uncertain-insufficient-speech-free-evidence','review-persistent-acoustic-shift-seam-obscured',
  'no-large-immediate-acoustic-shift','intentional-transition-observed','review-acoustic-perspective-unknown',
  'review-corroborated-acoustic-shift','review-transient-or-unconfirmed-shift'])
export async function assessNativeNgAudioContinuity(i:NgAudioContinuityInput,run:Run,signal:AbortSignal):Promise<Outcome>{
  signal.throwIfAborted()
  try{
    const request=buildNgAudioContinuityReceipt(i)
    if(!request)return unavailable(i.candidateSha,'Falta evidencia temporal independiente, VAD real o perspectiva acústica del plan.')
    const result=await run(request,signal)
    signal.throwIfAborted()
    if(!object(result)||result.sourceSha256!==i.candidateSha||result.approved!==false||result.audioModified!==false
      ||result.nativeSamples!==Math.round(i.frames*i.sampleRate/24)||result.sampleRate!==i.sampleRate
      ||typeof result.pcmFloat32Sha256!=='string'||!hex.test(result.pcmFloat32Sha256)
      ||!Array.isArray(result.seams)||result.seams.length!==request.seams.length
      ||result.seams.some((s:unknown,k:number)=>!object(s)||s.physicalFrame!==request.seams[k]?.physicalFrame
        ||s.acousticIntent!==request.seams[k]?.acousticIntent||typeof s.status!=='string'||!statuses.has(s.status)))
      return unavailable(i.candidateSha,'La medicion no coincide con el candidato o sus cortes fisicos.')
    const findings=result.seams.filter((s:Record<string,unknown>)=>typeof s.status==='string'&&s.status.startsWith('review-'))
    const uncertain=result.seams.some((s:Record<string,unknown>)=>s.status==='uncertain-insufficient-speech-free-evidence')
    const frames=Object.freeze(findings.map((s:Record<string,unknown>)=>s.physicalFrame).filter((f:unknown):f is number=>typeof f==='number'))
    const notice=frames.length
      ? 'Encontré un área de mejora acústica cerca de '+frames.map(f=>(f/24).toFixed(2)+' s').join(', ')
        +'. El cambio tonal requiere revisar el ambiente previsto; el audio original se conserva.'
      : uncertain?'No hay evidencia acustica suficiente en todos los empalmes libres de voz.':
        'La medicion no encontro grandes cambios inmediatos de ambiente; aun falta la revision auditiva artistica.'
    return { status:'measured-review',candidateSha:i.candidateSha,review:result,notice,approved:false }
  }catch{
    signal.throwIfAborted()
    return unavailable(i.candidateSha,'El analizador acustico local no pudo completar la medicion; se conserva el original.')
  }
}
/** Provisioning is a host-owned exact SHA contract, never a prompt-supplied command.
 * Existing local dependencies only; no uv/pip/network, no model loads. */
export interface NgAudioAssessorProvision {
  readonly python:string
  readonly pythonSha:string
  readonly script:string
  readonly scriptSha:string
  readonly jobRoot:string
}
async function exactFile(path:string,hash:string,max:number):Promise<void>{
  if(!isAbsolute(path)||!hex.test(hash)||await realpath(path)!==path)throw Error('Ruta local no autorizada.')
  const stat=await lstat(path)
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>max)throw Error('Archivo local no autorizado.')
  const digest=createHash('sha256')
  const stream=createReadStream(path)
  let total=0
  for await(const chunk of stream){
    if(!Buffer.isBuffer(chunk))throw Error('Lectura de archivo inválida.')
    total+=chunk.length
    if(total>max)throw Error('Archivo local excede el límite.')
    digest.update(chunk)
  }
  if(total!==stat.size||digest.digest('hex')!==hash)throw Error('Identidad de archivo no coincide.')
}
export function provisionedNgAudioAssessor(p:NgAudioAssessorProvision):Run{
  return async(request,signal)=>{
    signal.throwIfAborted()
    // Validate provision only after all host evidence passed. No default path lookup or installation.
    const root=await realpath(p.jobRoot)
    if(root!==p.jobRoot||!safeRelative(request.source.path))throw Error('Carpeta local no autorizada.')
    const source=join(root,request.source.path)
    if(!safeRelative(relative(root,source)))throw Error('Archivo fuera del trabajo.')
    await exactFile(p.python,p.pythonSha,32*1024*1024)
    await exactFile(p.script,p.scriptSha,1024*1024)
    await exactFile(source,request.source.sha256,256*1024*1024)
    const suffix=randomUUID(),input='audio-continuity-input-'+suffix+'.json',output='audio-continuity-review-'+suffix+'.json'
    await writeFile(join(root,input),JSON.stringify(request),{ flag:'wx',signal })
    await promisify(execFile)(p.python,['-I','-B',p.script,'--root',root,'--receipt',input,'--output',output],
      { signal,windowsHide:true,timeout:30000,maxBuffer:65536,
        env:{ ...process.env,CUDA_VISIBLE_DEVICES:'',OMP_NUM_THREADS:'1',MKL_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1' } })
    signal.throwIfAborted()
    const resultPath=join(root,output),stat=await lstat(resultPath)
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2*1024*1024||await realpath(resultPath)!==resultPath)
      throw Error('Recibo acustico no autorizado.')
    const result:unknown=JSON.parse((await readFile(resultPath,{ signal })).toString('utf8'))
    if(!object(result)||result.inputReceiptSha256!==sha(await readFile(join(root,input),{ signal })))
      throw Error('Recibo acustico no coincide.')
    await exactFile(source,request.source.sha256,256*1024*1024)
    return result
  }
}
