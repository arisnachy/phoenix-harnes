import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, readFile, writeFile, copyFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { selectH3Director, type DirectorInput } from './local-h3-director.js'
import { createH3ReceiptStore, type H3Candidate } from './local-h3-receipts.js'
import { type Plan, resolveH3SpeakerVoice } from './local-h3-production.js'

const hash = (v: Buffer | string) => createHash('sha256').update(v).digest('hex')
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
interface Asset {
  path: string
  sha: string
  bytes: number
}
interface Previous {
  accepted: true
  tailSpeechFree: true
  mode: 'pinned22'
  episodeId: string
  shotId: string
  planRevisionSha: string
  runtimeSha: string
  latent: Asset
  videoSha: string
  trimHeadFrames: number
  rawFrames: number
}
interface Candidate {
  attemptId: string
  episodeId: string
  shotId: string
  planRevisionSha: string
  runtimeSha: string
  previousAcceptedLatentSha: string | null
  status: 'candidate'
  modelSha: string
  graphSha: string
  video: Asset
  latent: Asset & { format: 'niko-h3-av-safetensors' }
  fps: number
  rawFrames: number
  trimHeadFrames: number
  trimTailFrames: number
  deliveredFrames: number
  audioSampleRate: number
  audioSamples: number
}
interface RenderInput {
  attemptId: string
  attemptRoot: string
  episodeId: string
  shotId: string
  planRevisionSha: string
  prompt: string
  seed: number
  group: Buffer
  speaker?: Buffer | undefined
  predecessor?: Previous | undefined
}
interface VerifyInput {
  candidate: Candidate
  scene: string
  line: string
  speaker?: string | undefined
  group: Buffer
  speakerPng?: Buffer | undefined
  language: string
  prior?: Asset | undefined
  /** Nearby story beats for QA only, never sent to H3. */
  timeline: { ordinal:number; previousScene?:string | undefined; futureScenes:readonly string[]; visualStyle?:string | undefined }
}
export type NikoPreview = {
  readonly revision: string
  readonly sha: string
  readonly data: Buffer
  readonly kind: 'reference' | 'accepted' | 'assembly'
  readonly ordinal: number
  readonly total: number
}
export type NikoPreviewSink = (preview: NikoPreview) => Promise<void>
export interface NikoProductionDeps {
  preview?: NikoPreviewSink
  pin: DirectorInput['pin']
  drawGroup: () => Promise<Buffer>
  lease: <T>(fn: () => Promise<T>) => Promise<T>
  render: (input: RenderInput) => Promise<Candidate>
  verify: (input: VerifyInput) => Promise<{ picture: boolean; voice: boolean; tailSpeechFree: boolean }>
  resolveSpeaker?: (name: string, group: Buffer) => Promise<Buffer>
  assemble: (paths: string[], output: string, targetFrames: number) => Promise<void>
}
/** A marker is emitted only after the isolated worker closed without beginning POST /prompt. */
export function verifiedNikoPrequeueFailure(value:unknown, expected:Record<string,string|null>):boolean {
  if(!value || typeof value!=='object' || Array.isArray(value))return false
  const row=value as Record<string,unknown>
  return row.status==='prequeue-failed' && row.workerClosed===true && row.postStarted===false
    && Object.entries(expected).every(([key,part])=>row[key]===part)
}
const active = new Set<string>()
async function optional(path: string) { return readFile(path).catch((e) => {if (!missing(e)) throw e; return undefined}) }
/** Compile only facts scheduled for this take. Episode synopsis and legacy audio are not shot directions. */
export function buildNikoShotPrompt(plan:Plan,ordinal:number,scene:string,line:string,speaker?:string,voice?:string):string {
  const audio=plan.nativeAudio
  if(!audio)throw Error('Falta audio nativo.')
  const single=plan.scenes.length===1
  if(audio.shotAudio && audio.shotAudio.length!==plan.scenes.length)throw Error('Indica un bloque de audio por toma.')
  const scoped=audio.shotAudio?.[ordinal-1]??(single?audio:undefined)
  const action=scene.replace(/\[speaker:[^\]]+\]/giu,'').replace(line || '\0','').trim()
  const spoken=speaker && line
    ? 'Only '+speaker+' speaks '+audio.language+' in '+(voice??audio.voice)+': <d>'+line+'</d>\n'
      + 'Clearly visible speaking mouth. Finish speaking before the final second; all other characters listen.'
    : 'No spoken dialogue. All mouths remain closed.'
  return [
    ...(plan.visualStyle ? ['Visual style: '+plan.visualStyle] : []),
    ...(single ? [plan.videoPrompt] : []),
    action, spoken,
    ...(scoped ? ['Ambient audio: '+scoped.soundscape+'. Music: '+scoped.music+'.']
      : ['Audio: use only the physical sounds described in this shot. No additional score.']),
  ].filter(Boolean).join('\n')
}

/** One resumable director step: no accepted artifact can be regenerated on resume. */
export async function produceNikoDirector(root: string, plan: Plan, signal: AbortSignal,
  deps: NikoProductionDeps): Promise<{ completed: number; total: number; master?: string }> {
  const total = plan.scenes.length
  if (!total
        || total > 240
        || !plan.nativeAudio
        || plan.guideWav
        || (plan.dialogue && plan.dialogue.length !== total))
    throw Error('Plan del director incompatible.')
  if(plan.nativeAudio.shotAudio && plan.nativeAudio.shotAudio.length!==total)throw Error('Indica un bloque de audio por toma.')
  const { characterReferences: refs = [], ...plain } = plan
  const planSha = hash(JSON.stringify({ plain, refs: refs.map(r => ({ name:r.name,sha:hash(r.png) })), pin:deps.pin,
    profile:'niko-pinned22-v1' }))
  const episodeId = planSha.slice(0, 32), folder = join(root, episodeId)
  const lock = folder.toLowerCase()
  if (active.has(lock)) throw Error('Este episodio ya se está produciendo.')
  active.add(lock)
  try {
    signal.throwIfAborted()
    await mkdir(folder, { recursive:true })
    const store = createH3ReceiptStore(folder)
    const groupPath = join(folder, 'group.png')
    let group: Buffer = await optional(groupPath) ?? Buffer.alloc(0)
    if (!group.length) { group = await deps.lease(deps.drawGroup); await writeFile(groupPath, group, { flag:'wx' }) }
    const groupSha = hash(group)
    const revision = hash(JSON.stringify({ planSha,groupSha }))
    const preview = async (kind: NikoPreview['kind'], ordinal: number, data: Buffer, sha: string) => {
      if (!deps.preview || signal.aborted || data.length > 24_000_000 || hash(data) !== sha) return
      try { await deps.preview({ kind,ordinal,total,revision,sha,data }) }
      catch { signal.throwIfAborted() /* preview transport failure cannot invalidate accepted work */ }
    }
    await preview('reference',0,group,groupSha)
    const state = { location:'planned-scene',castSha:groupSha,objectsSha:hash(plan.imagePrompt),styleSha:hash(plan.videoPrompt) }
    const paths: string[] = []
    let previous: Awaited<ReturnType<typeof store.accepted>> = undefined
    for(let ordinal=1;ordinal<=total;ordinal++) {
      const saved = await store.accepted(revision, ordinal)
      if(saved){
        const path = join(folder,'h3-receipts-v1','attempts',saved.candidate.attemptId,'video.mp4')
        paths.push(path); previous=saved
        if (deps.preview && saved.candidate.video.bytes <= 24_000_000) {
          await preview('accepted',ordinal,await readFile(path),saved.candidate.video.sha)
        }
        continue
      }
      const shotId=`shot-${ordinal}`, scene=plan.scenes[ordinal-1] ?? '', line=plan.dialogue?.[ordinal-1]?.trim() ?? ''
      const speaker=line ? /\[speaker:\s*([^\]]+)\]/iu.exec(scene)?.[1]?.trim() : undefined
      if(line&&!speaker) throw Error('Falta nombre del hablante en el plan de dirección.')
      const voice = speaker ? resolveH3SpeakerVoice(plan.speakerVoices,speaker,!!plan.speakerVoices) : undefined
      let speakerPng:Buffer|undefined
      if(speaker){ speakerPng=refs.find(r=>r.name.trim().toLowerCase()===speaker.toLowerCase())?.png
        ?? await deps.resolveSpeaker?.(speaker,group)
      if(!speakerPng
        ||hash(speakerPng)===groupSha) throw Error('No hay referencia individual verificada para '+speaker) }
      const previo = previous?.candidate
      const prevDir = previo && join(folder,'h3-receipts-v1','attempts',previo.attemptId)
      const predecessor: Previous|undefined = previo && prevDir ? { accepted:true,tailSpeechFree:true,mode:'pinned22',
        episodeId,shotId:previo.shotId,planRevisionSha:revision,runtimeSha:deps.pin.workerSha,
        latent:{ ...previo.latent,path:join(prevDir,'av.safetensors') },
        videoSha:previo.video.sha,trimHeadFrames:ordinal===2?0:22,rawFrames:158 } : undefined
      const admission=selectH3Director({ planRevisionSha:revision,join:previous?'continue':'cut',start:state,
        ...(previo&&predecessor?{ predecessor:{ shotId:previo.shotId,accepted:true,sha:previo.video.sha,end:state,
          latent:{ mode:'pinned22',format:'niko-h3-av-safetensors',path:'av.safetensors',sha:previo.latent.sha,
            verifiedBytesSha:previo.latent.sha,
            clipSha:previo.video.sha,shotId:previo.shotId,planRevisionSha:revision,
            bytes:previo.latent.bytes,pin:deps.pin,fps:24,sampleRate:48000,rawFrames:158,videoSteps:47,audioSteps:263 } } }:{}),
        references:[{ label:'group',role:'group',sha:groupSha },
          ...(speakerPng&&speaker?[{ label:speaker,role:'speaker' as const,sha:hash(speakerPng) }]:[])],
        ...(speaker?{ speech:{ speaker,voiceId:voice?.voice??plan.nativeAudio.voice,
          literal:line,startFrame:previous?30:8,endFrame:134 } }:{}),
        fps:24,sampleRate:48000,pin:deps.pin,
        proofs:[{ mode:'pinned22',installed:true,available:true,evidence:'approved',pin:deps.pin,maxImageRefs:2 }] })
      if(admission.kind!=='render') throw Error(admission.detail)
      const pointer=join(folder,shotId+'.json'), renderRoot=join(folder,'renders')
      await mkdir(renderRoot,{ recursive:true })
      const pending=await optional(pointer)
      let attemptId:string
      let recovered:Buffer|undefined
      if(pending){
        attemptId=JSON.parse(pending.toString()).attemptId as string
        if(!/^[a-f0-9-]{36}$/u.test(attemptId)) throw Error('Intento previo inválido.')
        const prior=join(renderRoot,attemptId)
        recovered=await optional(join(prior,'candidate.json'))
        if(!recovered){
          const failure=await optional(join(prior,'prequeue-failure.json'))
          const queued=await optional(join(prior,'queued.json'))
          const mark:unknown=failure ? JSON.parse(failure.toString()) : undefined
          const expected={ attemptId,episodeId,shotId,planRevisionSha:revision,modelSha:deps.pin.checkpointSha,
            runtimeSha:deps.pin.workerSha,previousAcceptedLatentSha:predecessor?.latent.sha??null }
          if(queued || !verifiedNikoPrequeueFailure(mark,expected)) {
            throw Error('Intento previo incompleto; se conserva para recuperación.')
          }
          attemptId=randomUUID()
          const staged=pointer+'.'+attemptId+'.tmp'
          try{
            await writeFile(staged,JSON.stringify({ attemptId }),{ flag:'wx' })
            await rename(staged,pointer)
          }finally{await rm(staged,{ force:true }).catch(()=>{})}
        }
      }else{attemptId=randomUUID();await writeFile(pointer,JSON.stringify({ attemptId }),{ flag:'wx' })}
      let candidate: Candidate
      if(recovered){candidate=JSON.parse(recovered.toString()) as Candidate}
      else {
        const prompt=buildNikoShotPrompt(plan,ordinal,scene,line,speaker,voice?.voice)
        candidate=await deps.lease(()=>deps.render({ attemptId,
          attemptRoot:renderRoot,episodeId,shotId,planRevisionSha:revision,prompt,seed:42,group,speaker:speakerPng,predecessor }))
      }
      if(candidate.attemptId!==attemptId
        ||candidate.episodeId!==episodeId
        ||candidate.shotId!==shotId
        ||candidate.planRevisionSha!==revision
        ||candidate.runtimeSha!==deps.pin.workerSha
        ||candidate.status!=='candidate'
        ||candidate.modelSha!==deps.pin.checkpointSha
        ||candidate.previousAcceptedLatentSha!==(predecessor?.latent.sha??null)
        ||candidate.fps!==24
        ||candidate.rawFrames!==158
        ||candidate.trimHeadFrames!==admission.clocks.trimHead
        ||candidate.trimTailFrames!==0
        ||candidate.deliveredFrames!==admission.clocks.deliveredFrames
        ||candidate.audioSampleRate!==32000
        ||Math.abs(candidate.audioSamples-candidate.deliveredFrames*32000/24)>1) throw Error('Recibo o reloj del worker incorrecto.')
      const dir=join(folder,'h3-receipts-v1','attempts',attemptId)
      await mkdir(dir,{ recursive:true })
      for(const [source,name] of [[candidate.video.path,'video.mp4'],[candidate.latent.path,'av.safetensors']] as const){
        await copyFile(source,join(dir,name),constants.COPYFILE_EXCL).catch((e)=>{if(e.code!=='EEXIST')throw e})}
      const receipt: H3Candidate={ attemptId,planSha:revision,ordinal,shotId,video:{ sha:candidate.video.sha,bytes:candidate.video.bytes },
        latent:{ sha:candidate.latent.sha,bytes:candidate.latent.bytes },
        ...(previous?{ parent:{ ordinal:ordinal-1,acceptanceSha:previous.acceptanceSha } }:{}) }
      const recorded=await store.recordCandidate(receipt)
      const check=await deps.verify({ candidate:{ ...candidate,video:{ ...candidate.video,path:join(dir,'video.mp4') } },
        scene,line,speaker,group,speakerPng,language:plan.nativeAudio.language,
        timeline:{ ordinal,previousScene:plan.scenes[ordinal-2],futureScenes:plan.scenes.slice(ordinal,ordinal+3),
          visualStyle:plan.visualStyle },
        prior:previo&&prevDir?{ ...previo.video,path:join(prevDir,'video.mp4') }:undefined })
      if(!check.picture
        ||!check.voice
        ||!check.tailSpeechFree) throw Error('Candidato conservado; verificación audiovisual o margen de voz no concluyente.')
      previous=await store.accept(recorded,async()=>({ decision:'verified',picture:true,voice:true,clocks:true }))
      const acceptedPath=join(dir,'video.mp4')
      paths.push(acceptedPath)
      if (deps.preview && previous.candidate.video.bytes <= 24_000_000) {
        await preview('accepted',ordinal,await readFile(acceptedPath),previous.candidate.video.sha)
      }
      if(ordinal<total) return { completed:ordinal,total }
    }
    const output=join(folder,'master.mp4'), rawFrames=158+(total-1)*136, target=Math.round(plan.durationSeconds*24)
    if(target<rawFrames-12
        || target>rawFrames+12) throw Error('La duración pide replanificar tomas; no se recortará contenido arbitrariamente.')
    if(!await optional(output)) {
      const empty=Buffer.alloc(0)
      await preview('assembly',total,empty,hash(empty))
      await deps.assemble(paths,output,Math.min(rawFrames,target))
    }
    return { completed:total,total,master:output }
  } finally { active.delete(lock) }
}
