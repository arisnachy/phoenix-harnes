import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join, relative, sep } from 'node:path'
import { expertCatalog, verifyExpertAsset } from './registry.ts'
import { runOwnedExpertCommand } from './owned-process.ts'

const revision='ServeurpersoCom/acestep.cpp@dea01b490beb0a58dfd6d4b8d37bfb8392236176'
const binDir='publisher-win64-20261217'
const aceFiles=[
  ['ace-lm.exe',422912,'52b5e0d5ca85226b580e8dba5bdb1cafa4a36ed3f31b6d34f9fa5399cfcfcf99'],
  ['ace-synth.exe',646144,'c61a08e7ca9208ddca362df5ce6fb669f8a5bde6121c5bb50de3158227f5dbd6'],
  ['ace-server.exe',1432064,'823b7443f01318dde93d8378878a213cfb57908b2354c580bc4797e093656c2b'],
  ['ggml-base.dll',732160,'5e9307e72737e28961ee658c35a3d37e45d181da26f605495dece05b5db9d3d7'],
  ['ggml.dll',61440,'53270835b2c3fded44a3ee468953fce77e9abcecbeacdb29b44210fafd71178c'],
  ['ggml-cuda.dll',171623936,'f2a5ae8690bfca397cfe279e21cc33d89acc3f39ef704a095fd0d967db3caf7b'],
  ['ggml-cpu-haswell.dll',1016832,'ffbe622b33e2a84721e204df43bffd45a1830426911ea9f2d11f5bcd78df188e'],
  ['ggml-cpu-skylakex.dll',1058304,'811ae36f619b0fd40bf1d8ccc315efa3a0042643b2f9c8d5298abc0357845caf'],
  ['ggml-cpu-x64.dll',896512,'bb5d88f8af148cd63771c9fd9511e3aa4048d9f93222ff2427f21a19b84f50d6'],
  ['ggml-cpu-sse42.dll',891904,'beafc6a8aae9e5120d755d17259a4245fde16a457d9d9a0d876d5a21f488db6b'],
] as const
const cudaFiles=[
  ['cublas64_13.dll',55212656,'db5a1d5a0ed0ef126e005fc7449d3584353aaeb8739a18d716fe74be1254a3da'],
  ['cublasLt64_13.dll',499102832,'ca478e1ea932f883ef4fc284f8f33d910079df4e77f9a2ec38d9b4387795f96f'],
  ['cudart64_13.dll',551024,'16ab35d8150b6105b7e49da264d360db4ece090157ad48d226c1dc7254136008'],
] as const

type OriginalMusicInput={ description:string;seconds:number;seed:number;originalLyrics?:string;vocalLanguage?:string }
const LM='acestep-5Hz-lm-4B-Q8_0.gguf'
const SYNTH='acestep-v15-turbo-Q8_0.gguf'
const VAE='vae-BF16.gguf'
export function buildOriginalMusicRequest(input:OriginalMusicInput) {
  if(typeof input.description!=='string'||!input.description.trim()||input.description.length>2000
    ||!Number.isSafeInteger(input.seconds)||input.seconds<5||input.seconds>180
    ||!Number.isSafeInteger(input.seed)||input.seed<0||input.seed>0x7fffffff
    ||(input.originalLyrics!==undefined&&(typeof input.originalLyrics!=='string'||input.originalLyrics.length>6000))
    ||(input.vocalLanguage!==undefined&&!/^[a-z]{2,3}$/.test(input.vocalLanguage))) throw Error('music-invalid-original-request')
  return { caption:input.description.trim(),lyrics:input.originalLyrics?.trim()||'[Instrumental]',
    duration:input.seconds,seed:input.seed,lm_model:LM,synth_model:SYNTH,vae:VAE,
    task_type:'text2music',lm_mode:'generate',output_format:'wav32',inference_steps:8,
    guidance_scale:1,shift:3,lm_batch_size:1,synth_batch_size:1,
    ...(input.vocalLanguage===undefined?{}:{ vocal_language:input.vocalLanguage }) }
}
type MusicRequest=ReturnType<typeof buildOriginalMusicRequest>
function record(o:unknown):o is Record<string,unknown> {return typeof o==='object'&&o!==null&&!Array.isArray(o)}

export function validateEnrichedMusicRequest(value:unknown,original:MusicRequest) {
  if(!record(value)||value['lm_model']!==LM||value['synth_model']!==SYNTH||value['vae']!==VAE
    ||value['duration']!==original.duration||(value['task_type']!==undefined&&value['task_type']!=='text2music')
    ||(value['output_format']!==undefined&&value['output_format']!=='wav32')
    ||(value['adapter']!==undefined&&value['adapter']!=='')||'src_audio' in value||'ref_audio' in value
    ||typeof value['audio_codes']!=='string'||!value['audio_codes'].trim()||value['audio_codes'].length>1_000_000) {
    throw Error('music-invalid-enriched-request')
  }
  // Only known conditioning metadata from the local LM survives. Fixed render settings win.
  const metadata:Record<string,unknown>={}
  for(const name of ['bpm','keyscale','timesignature','vocal_language'] as const) {
    const item=value[name]
    if(typeof item==='string'&&item.length<=100||typeof item==='number'&&Number.isFinite(item)) metadata[name]=item
  }
  return { ...metadata,...original,audio_codes:value['audio_codes'] }
}

/** The pinned ACE-Step synthesizer takes its latent clock from 5 Hz codes,
 * not the JSON duration. Never pad or repeat missing musical codes.
 * @param audioCodes Original generated semantic codes from the validated LM.
 * @param seconds Requested render clock in whole seconds.
 * @returns An admissible clock, or undefined when the LM ended too early.
 */
export function fitMusicCodeClock(audioCodes:string,seconds:number):
  { audioCodes:string;sourceCodeCount:number;renderCodeCount:number }|undefined {
  if(!Number.isSafeInteger(seconds)||seconds<5||seconds>180||typeof audioCodes!=='string'||audioCodes.length>1_000_000)
    throw Error('music-invalid-code-clock')
  const codes=audioCodes.split(',').map(code=>code.trim())
  if(!codes.length||codes.length>1000||codes.some(code=>!/^\d{1,5}$/.test(code)||Number(code)>=65535))
    throw Error('music-invalid-enriched-audio-codes')
  const target=seconds*5
  // One code is 0.2 seconds; the VAE may round a frame. WAV verification
  // remains authoritative and keeps the existing 0.25-second tolerance.
  if(codes.length<target-1)return undefined
  const rendered=codes.slice(0,target)
  return { audioCodes:rendered.join(','),sourceCodeCount:codes.length,renderCodeCount:rendered.length }
}

/** Adapt only the LM planning horizon, never the user's render duration.
 * @param requested Exact requested seconds.
 * @param sourceCodeCount Number of valid codes produced in the prior trial.
 * @param previousSeconds Prior LM-only planning horizon.
 * @returns Bounded next horizon supported by the local engine.
 */
export function nextMusicLmDuration(requested:number,sourceCodeCount:number,previousSeconds:number):number {
  if(!Number.isSafeInteger(requested)||requested<5||requested>180
    ||!Number.isSafeInteger(previousSeconds)||previousSeconds<requested||previousSeconds>180
    ||!Number.isSafeInteger(sourceCodeCount)||sourceCodeCount<1)throw Error('music-invalid-code-clock')
  return Math.min(180,Math.max(previousSeconds+1,Math.ceil(previousSeconds*requested*5/sourceCodeCount)))
}

type TimedMusicRequest={ request:MusicRequest&{ audio_codes:string };conditioning:'lm-guided'|'direct-text-fallback';attempts:{ plannedSeconds:number;codeCount:number }[];renderCodeCount:number }
/** Select a usable code clock before spending GPU time on synthesis. If two
 * original LM plans end early, use the pinned synthesizer's documented
 * direct text2music clock with the SAME caption and lyrics (no fabricated codes).
 * @param original Fixed user-authorized music request.
 * @param generate Original-only LM invocation, once per planning attempt.
 * @param signal Cancellation for the owned expert turn.
 * @returns One validated synthesis request and transparent clock evidence.
 */
export async function prepareMusicCodeClock(
  original:MusicRequest,generate:(plan:MusicRequest,attempt:number)=>Promise<unknown>,signal:AbortSignal,
):Promise<TimedMusicRequest> {
  const attempts:TimedMusicRequest['attempts']=[]
  let planned=original
  let latest:ReturnType<typeof validateEnrichedMusicRequest>|undefined
  for(let attempt=1;attempt<=2;attempt++){
    signal.throwIfAborted()
    latest=validateEnrichedMusicRequest(await generate(planned,attempt),planned)
    signal.throwIfAborted()
    const fit=fitMusicCodeClock(latest.audio_codes,original.duration)
    const codeCount=latest.audio_codes.split(',').length
    attempts.push({ plannedSeconds:planned.duration,codeCount })
    if(fit)return { request:{ ...latest,...original,audio_codes:fit.audioCodes },conditioning:'lm-guided',attempts,renderCodeCount:fit.renderCodeCount }
    planned={ ...original,duration:nextMusicLmDuration(original.duration,codeCount,planned.duration),
      seed:(original.seed+attempt)%0x80000000 }
  }
  if(!latest)throw Error('music-invalid-enriched-request')
  // With no code context, the verified ACE-Step text2music path uses duration.
  // Keep the original content and seed rather than padding a short composition.
  signal.throwIfAborted()
  return { request:{ ...latest,...original,audio_codes:'' },conditioning:'direct-text-fallback',attempts,renderCodeCount:0 }
}
export function inspectOriginalMusicWav(audio:Buffer,seconds:number) {
  if(audio.length<44||audio.toString('ascii',0,4)!=='RIFF'||audio.toString('ascii',8,12)!=='WAVE'
    ||audio.readUInt32LE(4)+8!==audio.length) throw Error('music-invalid-wav')
  let fmt=false
  let dataOffset=0
  let dataBytes=0
  let cursor=12
  while(cursor+8<=audio.length) {
    const id=audio.toString('ascii',cursor,cursor+4)
    const n=audio.readUInt32LE(cursor+4)
    const offset=cursor+8
    if(offset+n>audio.length) throw Error('music-invalid-wav')
    if(id==='fmt ') {
      if(fmt||n<16||audio.readUInt16LE(offset)!==3||audio.readUInt16LE(offset+2)!==2
        ||audio.readUInt32LE(offset+4)!==48000||audio.readUInt32LE(offset+8)!==384000
        ||audio.readUInt16LE(offset+12)!==8||audio.readUInt16LE(offset+14)!==32) throw Error('music-invalid-wav')
      fmt=true
    }
    if(id==='data') {
      if(dataOffset!==0||n%8!==0||n===0) throw Error('music-invalid-wav')
      dataOffset=offset
      dataBytes=n
    }
    cursor=offset+n+(n%2)
  }
  if(cursor!==audio.length||!fmt||dataOffset===0) throw Error('music-invalid-wav')
  const duration=dataBytes/384000
  if(Math.abs(duration-seconds)>0.25) throw Error('music-duration-mismatch: requested '+seconds+'s, actual '+duration.toFixed(3)+'s')
  let nonzero=false
  for(let i=dataOffset;i<dataOffset+dataBytes;i+=4) {
    const sample=audio.readFloatLE(i)
    if(!Number.isFinite(sample)) throw Error('music-invalid-wav')
    nonzero||=sample!==0
  }
  if(!nonzero) throw Error('music-silent-output')
  return { seconds:duration,channels:2,sampleRateHz:48000,format:'float32' as const }
}
function within(root:string,path:string):boolean {
  const r=relative(root,path)
  return r!==''&&r!=='..'&&!r.startsWith('..'+sep)&&!isAbsolute(r)
}

export async function verifyAceRuntime(root:string,signal:AbortSignal) {
  if(process.platform!=='win32') throw Error('music-windows-runtime-required')
  const base=await realpath(root)
  const runtime=await realpath(join(base,'runtime','ace-step'))
  const cudaRoot=await realpath(join(runtime,'cuda13.5'))
  if(!within(base,runtime)||!within(runtime,cudaRoot)) throw Error('music-invalid-runtime-root')
  for(const [parent,directory,files] of [[runtime,binDir,aceFiles],[cudaRoot,'bin',cudaFiles]] as const) {
    const installed=await realpath(join(parent,directory))
    if(!within(parent,installed)) throw Error('music-invalid-runtime-root')
    const allowed=new Set<string>(files.map(f=>f[0]))
    if((await readdir(installed)).some(f=>/\.(?:dll|exe)$/i.test(f)&&!allowed.has(f))) throw Error('music-unexpected-binary')
    for(const [file,bytes,sha256] of files) {
      if((await verifyExpertAsset(parent,{ directory,file,bytes,sha256,revision,provenance:'local-sha256' },signal)).status!=='verified') {
        throw Error('music-runtime-integrity')
      }
    }
  }
  const spec=expertCatalog.find(s=>s.id==='music-original')
  if(!spec) throw Error('music-weight-integrity')
  for(const asset of spec.assets) {
    if((await verifyExpertAsset(base,asset,signal)).status!=='verified') throw Error('music-weight-integrity')
  }
  return { root:base,models:join(base,'ACE-Step-1.5'),bin:join(runtime,binDir),cuda:join(cudaRoot,'bin') }
}

/** Original music only. Call within the exact Host GPU lease with verified paths. */
export async function runAceOriginalLocal(
  paths:Awaited<ReturnType<typeof verifyAceRuntime>>,input:OriginalMusicInput,signal:AbortSignal,
) {
  const original=buildOriginalMusicRequest(input)
  signal.throwIfAborted()
  const root=await realpath(paths.root)
  const jobs=join(root,'jobs')
  await mkdir(jobs,{ recursive:true })
  if(!within(root,await realpath(jobs))) throw Error('music-invalid-job-root')
  const job=join(jobs,randomUUID())
  await mkdir(job)
  const env:NodeJS.ProcessEnv={ SystemRoot:process.env.SystemRoot,PATH:[paths.bin,paths.cuda].join(delimiter) }
  const started=performance.now()
  const timed=await prepareMusicCodeClock(original,async(planned,attempt)=>{
    const stem=attempt===1?'request':'request-lm-retry'
    const promptFile=join(job,stem+'.json')
    await writeFile(promptFile,JSON.stringify(planned),{ flag:'wx',signal })
    await runOwnedExpertCommand(join(paths.bin,'ace-lm.exe'),['--models',paths.models,'--device','CUDA0','--request',promptFile],
      { cwd:job,env },signal,900_000)
    const enrichedFile=join(job,stem+'0.json')
    const info=await stat(enrichedFile)
    if(!info.isFile()||info.size>2*1024**2)throw Error('music-invalid-enriched-request')
    return JSON.parse(await readFile(enrichedFile,{ encoding:'utf8',signal })) as unknown
  },signal)
  const synth=join(job,'synth-request.json')
  await writeFile(synth,JSON.stringify(timed.request),{ flag:'wx',signal })
  await runOwnedExpertCommand(join(paths.bin,'ace-synth.exe'),['--models',paths.models,'--device','CUDA0','--request',synth],
    { cwd:job,env },signal,1_800_000)
  const file=join(job,'synth-request0.wav')
  const completed=await stat(file)
  if(!completed.isFile()||completed.size>80*1024**2) throw Error('music-invalid-wav')
  const audio=await readFile(file,{ signal })
  const verified=inspectOriginalMusicWav(audio,input.seconds)
  const receipt={ revision,sha256:createHash('sha256').update(audio).digest('hex'),...verified,requestedSeconds:input.seconds,conditioning:timed.conditioning,clockAttempts:timed.attempts,renderCodeCount:timed.renderCodeCount,elapsedMs:Math.round(performance.now()-started) }
  await writeFile(join(job,'receipt.json'),JSON.stringify(receipt),{ flag:'wx',signal })
  return { file,receipt }
}
