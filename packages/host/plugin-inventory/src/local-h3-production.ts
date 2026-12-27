import { localVideoShotLengths, normalizeH3ProductionText } from '@phoenix-ai/dsh-llm'
import { directShots } from './local-h3-shot-contract.js'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { assembleLocalH3Scenes } from './local-h3-assembly.js'
import { cleanLocalH3Shot, upscaleLocalH3Master } from './local-h3-finish-runtime.js'
import type { NativeH3SpeechBounds } from './local-h3-dialogue.js'
import { smoothLocalH3Motion } from './local-h3-motion.js'
import { singularityH3Profile } from './local-h3-ref2va.js'
import { assertSharedContinuityGuards, CANONICAL_CUT_MARKER } from './local-h3-continuity-contract.js'

// Keep compressed video packets; replace only audio, never the picture.
const silenceRepair = String.raw`import av,numpy as np,sys
from fractions import Fraction
src_path,dst_path,seconds,kind=sys.argv[1:]
rate=48000
rng=np.random.default_rng(821)
kernel=np.hanning(41 if kind=="wind" else 11 if kind=="rain" else 81).astype(np.float32)
kernel /= np.linalg.norm(kernel)
history=np.zeros(len(kernel)-1,dtype=np.float32)
with av.open(src_path) as src,av.open(dst_path,"w") as dst:
    stream=src.streams.video[0]
    video=dst.add_stream_from_template(stream)
    audio=dst.add_stream("aac",rate=rate)
    audio.layout="stereo"
    for packet in src.demux(stream):
        if packet.dts is not None:
            packet.stream=video
            dst.mux(packet)
    remaining=round(float(seconds)*rate)
    position=0
    while remaining:
        n=min(1024,remaining)
        values=np.concatenate((history,rng.standard_normal(n,dtype=np.float32)))
        history=values[-(len(kernel)-1):]
        bed=np.convolve(values,kernel,mode="valid")*(.008 if kind!="room" else .002)
        frame=av.AudioFrame.from_ndarray(np.stack((bed,bed)).astype(np.float32),format="fltp",layout="stereo")
        frame.pts,frame.time_base,frame.sample_rate=position,Fraction(1,rate),rate
        for packet in audio.encode(frame):
            dst.mux(packet)
        position+=n
        remaining-=n
    for packet in audio.encode():
        dst.mux(packet)
`

const extract = String.raw`import av,sys
from collections import deque
from fractions import Fraction
limit=int(sys.argv[2])
tail=deque(maxlen=22)
with av.open(sys.argv[1]) as src:
    for i,f in enumerate(src.decode(video=0)):
        if len(sys.argv)>4: tail.append(f)
        if i+1==limit:
            f.to_image().save(sys.argv[3])
            break
    else: raise ValueError("Missing transition frame")
if len(sys.argv)>4:
    assert len(tail)==22
    with av.open(sys.argv[4], "w") as output:
        video=output.add_stream("libx264", rate=24)
        video.width,video.height,video.pix_fmt=f.width,f.height,"yuv420p"
        video.options={"crf":"10","preset":"fast"}
        for i,frame in enumerate(tail):
            frame.pts,frame.time_base=i,Fraction(1,24)
            for packet in video.encode(frame):
                output.mux(packet)
        for packet in video.encode():
            output.mux(packet)
`
export type Plan = {
  series?: { id: string; episode: number; cast: string }
  storyCheckpoint?: { revisionSha:string; completed:number }
  standaloneRepair?:{ ordinal:number;direction:string;replacementScene?:string;resumeOnly?:true }
  standaloneReview?:{ candidateSha:string }
  standaloneMemoryQualification?:{ candidateSha:string }
  standaloneSingle15?:true
  standaloneSingle15Multi?:true
  dialogueTurns?:readonly { speakerId:string;text:string;delivery?:string }[]
  dialogueBeats?:readonly string[]
  requiredDialogueLiterals?:readonly string[]
  standalonePreencoderResume?:{ requestId:string;referenceSha:string }
  visualStyle?: string
  imagePrompt: string
  videoPrompt: string
  scenes: string[]
  dialogue?: string[]
  nativeAudio?: {
    speakerAppearance?: 'adult-woman' | 'adult-man' | 'girl' | 'boy'
    language: string
    voice: string
    soundscape: string
    music: string
    shotAudio?: readonly { soundscape: string; music: string }[]
  }
  speakerVoices?: readonly H3SpeakerVoice[]
  speechQuality?: 'verified-series'
  guideWav?: string
  actorVoiceGuide?: true
  characterReferences?: readonly { name: string; png: Buffer }[]
  artReferences?: readonly { kind:'scene'|'object'; name:string; png:Buffer; seriesId:string; version:string; sha256:string; ordinal:number }[]
  durationSeconds: number
  retainedEventContract?:true
  naturalEnding?:true
  universalCast?:true
  workspace: string
}
const speakerLabels = { 'adult-woman': 'an adult woman', 'adult-man': 'an adult man', girl: 'a girl', boy: 'a boy' } as const
export interface H3SpeakerVoice {
  speaker: string
  voice: string
  speakerAppearance?: keyof typeof speakerLabels
}

/** Resolve one explicit cast voice; never split a free-form voice list. */
export function resolveH3SpeakerVoice(
  entries: readonly H3SpeakerVoice[] | undefined, speaker: string | undefined, required: boolean,
): H3SpeakerVoice | undefined {
  const key = (value: string) => value.trim().normalize('NFKC').toLowerCase()
  if (entries === undefined && !required) return undefined
  const names = new Set<string>()
  let selected: H3SpeakerVoice | undefined
  for (const entry of entries ?? []) {
    const speakerName=normalizeH3ProductionText(entry.speaker,'speaker'),voice=normalizeH3ProductionText(entry.voice,'voice')
    const label = key(speakerName)
    if (names.has(label)) throw Error('Ficha de voz de reparto duplicada.')
    if(entry.speakerAppearance !== undefined && !Object.hasOwn(speakerLabels, entry.speakerAppearance))
      throw Error('speakerAppearance: apariencia de hablante invalida.')
    names.add(label)
    if (speaker && key(speaker) === label) selected = { ...entry,speaker:speakerName,voice }
  }
  if (!selected) throw Error('La toma hablada necesita una ficha de voz del hablante indicado.')
  return selected
}

/** A single procedural bed is safe only for known ambiance and bounded, verified speech. */
export function localH3ContinuousBed(nativeAudio: Plan['nativeAudio'], dialogue: readonly string[] | undefined,
  bounds: readonly (NativeH3SpeechBounds | undefined)[]): 'rain' | 'wind' | undefined {
  if (!nativeAudio || !dialogue || dialogue.length !== bounds.length
      || !/^(?:n\/?a|none|no music|sin m[uú]sica)\.?$/iu.test(nativeAudio.music.trim())) return undefined
  if (dialogue.some((line, i) => {
    const bound = bounds[i]
    return line.trim() && (!bound || !Number.isFinite(bound.start) || !Number.isFinite(bound.end)
      || bound.start < 0 || bound.end <= bound.start || bound.end > 6.6)
  })) return undefined
  const sound = nativeAudio.soundscape.trim()
  if (/^(?:(?:gentle|quiet|soft|light|steady) )?rain(?: (?:on|over) (?:the )?[a-z -]+)?\.?$/iu.test(sound)
      && !/\b(?:and|with|then)\b/iu.test(sound)) return 'rain'
  if (/^(?:(?:gentle|quiet|soft|light|steady|rooftop) )?(?:wind|breeze)(?: (?:on|over) (?:the )?[a-z -]+)?\.?$/iu.test(sound)
      && !/\b(?:and|with|then)\b/iu.test(sound)) return 'wind'
  return undefined
}

/** Build the visual cast direction from the explicit, shared speaking role. */
export function h3SpeakerVisualDirection(role: keyof typeof speakerLabels | undefined): string {
  return role ? 'The speaking character is ' + speakerLabels[role] + '. Preserve this character across shots.' : ''
}
const active = new Set<string>()
// Detección canónica de marcas compartida por todas las rutas H3 (fuente única de verdad).
const startsNewScene = CANONICAL_CUT_MARKER

/**
 * @param scenes - Shot directions with optional deliberate cuts.
 * @param dialogue - Literal dialogue per shot.
 * @param verifiedNative - Whether native dialogue verification is active.
 * @returns Visual and audio finishing eligibility.
 */
export function localH3FinishPlan(scenes: readonly string[], dialogue: readonly string[] | undefined, verifiedNative: boolean) {
  return scenes.map((scene, i) => ({
    matchPrevious: i > 0 && !startsNewScene.test(scene),
    ambientOnly: verifiedNative && dialogue?.[i]?.trim() === '',
  }))
}

/**
 * @param seconds - Requested runtime.
 * @param requestedShots - Optional explicit two-shot edit for shorts.
 * @returns Shot lengths at 24 fps.
 */
export function shotLengths(seconds: number, requestedShots?: number): number[] {
  return localVideoShotLengths(seconds, requestedShots)
}

/**
 * @param finish - Eligible scene and ambient boundaries from the production plan.
 * @param lengths - Kept duration of each shot in seconds.
 * @param bounds - Observed bounds for verified spoken takes.
 * @returns An opt-in mask that always excludes unknown or nearby speech and deliberate cuts.
 */
export function localH3MotionFlags(finish: ReturnType<typeof localH3FinishPlan>, lengths: readonly number[],
  bounds: readonly (NativeH3SpeechBounds | undefined)[]): string {
  return finish.map((shot, i) => {
    const left = bounds[i - 1]
    const right = bounds[i]
    const tailQuiet = finish[i - 1]?.ambientOnly === true || (!!left && left.end < (lengths[i - 1] ?? 0) - .65)
    // Allow for the maximum removal of a silent reference flash from the next shot.
    const headQuiet = shot.ambientOnly || (!!right && right.start > .95)
    return shot.matchPrevious && tailQuiet && headQuiet ? '1' : '0'
  }).join('')
}

async function exists(path: string) {
  const info = await lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e
    return undefined
  })
  if (info && (!info.isFile() || info.nlink !== 1 || info.isSymbolicLink())) throw Error('Archivo de producción inválido.')
  return Boolean(info)
}

/**
 * Commit one shot per GPU lease.
 * @param media - Verified hybrid installation.
 * @param plan - Screenplay.
 * @param signal - Cancellation from chat.
 * @param draw - Qwen reference renderer.
 * @param render - Hybrid renderer.
 * @param verifyDialogue - Optional local verifier for explicit native dialogue.
 * @param finishProfile - Optional provisioned CPU upscale profile.
 * @returns Progress or the finished master.
 */
export async function produce(media: {
  root: string
  python: string
  profile?: string
  repairSilentAudio?: (source: string, target: string, seconds: number, ambience: string) => Promise<void>
}, plan: Plan, signal: AbortSignal,
draw: () => Promise<Buffer>,
render: (image: Buffer, prompt: string, seconds: number, previous?: Buffer,
  namedRefs?: readonly Buffer[], seed?: number, previousTail?: Buffer) => Promise<Buffer> | AsyncIterable<Buffer>,
verifyDialogue?: (video: Buffer, line: string, language: string, signal: AbortSignal, speaker?: string,
  onVerifiedSpeech?: (bounds: NativeH3SpeechBounds) => void, retainedEnd?: number) => Promise<boolean | 'review'>,
finishProfile?: string) {
  const contracts = directShots(plan)
  const temporal = media.profile === singularityH3Profile
  const lengths = shotLengths(plan.durationSeconds, plan.scenes.length)
  if (temporal && (process.env.PHOENIX_H3_RESOLUTION === '768p' || lengths.some(seconds => seconds > 6))) {
    throw Error('Singularity en RTX 3060 usa 480p y tomas de hasta 6 segundos; conserva el guion y reparte el mismo video en más tomas.')
  }
  if (plan.scenes.length !== lengths.length) throw Error('Se requiere un guion por toma de ' + lengths.join(', ') + ' segundos.')
  const lines = plan.dialogue
  if (lines && (lines.length !== lengths.length || lines.some(line => typeof line !== 'string' || line.length > 500 || line.includes('\0')))) {
    throw Error('Diálogo inválido. Usa una línea por toma.')
  }
  const visualStyle = plan.visualStyle===undefined?undefined:normalizeH3ProductionText(plan.visualStyle,'visualStyle')
  const styleLock = visualStyle ? 'Locked visual style for every frame of this shot: ' + visualStyle + '. Preserve rendering medium, linework, palette, and identity.' : ''
  const strictSpeech = plan.speechQuality === 'verified-series'
  if (strictSpeech && (!verifyDialogue || !plan.nativeAudio)) throw Error('Falta la verificación local de audio de la serie.')
  // Contrato común de continuidad: toda ruta, sin depender de la duración ni de la calificación del perfil.
  const continuityContract = assertSharedContinuityGuards(plan.scenes)
  const finish = localH3FinishPlan(plan.scenes, lines, !!verifyDialogue && !!plan.nativeAudio)
  const scenes = plan.scenes.map(scene => scene.trim().replace(/^\[(?:cut|scene change)\]\s*/iu, ''))
  if (scenes.length > 1 && (scenes.some(scene => !scene) || new Set(scenes.map(scene => scene.toLowerCase())).size !== scenes.length)) {
    throw Error('Describe una acción distinta en cada toma.')
  }
  const { characterReferences: refs = [], ...storedPlan } = plan
  if (refs.length > 2 || (refs.length > 0 && !plan.series)) throw Error('Selecciona hasta dos personajes de la serie.')
  const refReceipts = refs.map(({ name, png }) => ({ name, hash: createHash('sha256').update(png).digest('hex') }))
  const speakers: Array<string | undefined> = []
  const appearances: Array<H3SpeakerVoice['speakerAppearance']> = []
  const timedTracks: Array<{ original: string; timed: string; sound: string }> = []
  const compile = (scene: string, i: number) => {
    const continuation = finish[i]?.matchPrevious === true
    const line = lines?.[i]?.trim()
    if (plan.nativeAudio !== undefined) {
      const { language, shotAudio } = plan.nativeAudio
      if (shotAudio && shotAudio.length !== scenes.length) throw Error('Indica un bloque de audio por toma.')
      const { soundscape, music } = shotAudio?.[i] ?? plan.nativeAudio
      const direction = scene || (scenes.length === 1 ? plan.videoPrompt : '')
      if ([direction, line].some(text => text && /<\s*\/?\s*d\b/iu.test(text))) {
        throw Error('Deja el diálogo literal separado y sin marcas dentro de las acotaciones.')
      }
      const marks = [...direction.matchAll(/\[speaker:\s*([^\[\]\r\n<>]{1,80})\]/giu)]
      const mark = marks[0]
      if (marks.length > 1 || (mark && (!line || !mark[1]?.trim()))) throw Error('Usa un hablante por toma con diálogo.')
      speakers[i] = mark?.[1]?.trim()
      const castVoice = line ? resolveH3SpeakerVoice(plan.speakerVoices, speakers[i], strictSpeech) : undefined
      const voice = line ? castVoice?.voice ?? plan.nativeAudio.voice : ''
      const appearance = line
        ? castVoice?.speakerAppearance ?? (castVoice === undefined ? plan.nativeAudio.speakerAppearance : undefined)
        : undefined
      appearances[i] = appearance
      const headings = [
        /(?:^|\n)\s*(?:subject_definitions|summary|retention_analysis|detailed_description)\s*:/iu,
        /(?:^|\n)\s*(?:integrated_multimodal_description|overall_soundscape|non_diegetic_music)\s*:/iu,
      ]
      if ([direction, line, voice, soundscape, music].some(text => text && headings.some(field => field.test(text)))) {
        throw Error('Usa los campos de MiniMax por separado; no los repitas dentro del guion.')
      }
      const definitions = [
        (continuation && temporal) ? '<Picture 1> is the exact final frame; <Video 1> is the last 22 silent frames of the previous shot.' : '<Picture 1> is the cast and setting reference.',
        ...[h3SpeakerVisualDirection(appearance)].filter(Boolean),
        ...(continuation && !temporal ? ['<Picture 2> is the last retained frame of the previous shot.'] : []),
        ...refs.map(({ name }, position) => '<Picture ' + (position + (continuation && !temporal ? 3 : 2)) + '> is the approved reference for ' + JSON.stringify(name) + '.'),
      ]
      const retention = [
        '<Picture 1>: fully_preserved - preserve character identity, clothing and setting.',
        ...(continuation && !temporal ? ['<Picture 2>: fully_preserved - start from its pose, composition and lighting.'] : []),
        ...refs.map((_ref, position) => '<Picture ' + (position + (continuation && !temporal ? 3 : 2)) + '>: fully_preserved - retain character identity.'),
      ]

      const speaker = speakers[i] ?? 'the visible speaker'
      const words = line?.replace(/\s+/gu, ' ').replace(/[.?!…]+$/u, end => end.match(/[?!]/u)?.[0] ?? '.')
      const literal = words && !/[.!?]$/u.test(words) ? words + '.' : words
      const speech = line
        ? 'In a steady close view, ' + speaker + ' (S1) faces the camera, lips clearly visible. The listeners remain quiet. '
          + speaker + ' (S1) speaks once at a natural pace in ' + voice + ' <d>[' + language + '] ' + literal
          + '</d> The mouth comes to rest. The remaining action plays over ambience and effects.'
        : 'The characters keep their mouths closed. The soundtrack carries ambience, music and physical effects.'
      const seconds = lengths[i] ?? 5
      const begin = seconds > 6 ? 2 : 1
      const end = Math.min(seconds - 1, begin + Math.max(2, Math.ceil((words?.split(' ').length ?? 0) / 2)))
      const ambience = soundscape.trim() || 'Quiet ambience and soft sounds from the visible action.'
      const timed = line
        ? '[0s-' + begin + 's] Keep the established eyeline, body orientation and framing. Lips at rest. [' + begin + 's-' + end + 's] '
          + speaker + ' (S1) speaks once in ' + voice + ' <d>[' + language + '] ' + literal + '</d>'
          + '\n[' + end + 's-' + seconds + 's] Hold a closed-mouth reaction while the visible action continues.'
        : '[0s-' + seconds + 's] The characters keep their mouths closed during the visible action.'
      const continuous = /[.!?]$/u.test(ambience) ? ambience : ambience + '.'
      timedTracks[i] = {
        original: speech,
        timed,
        sound: continuous + ' Carry the ambient bed from the first frame to the last.'
          + (line ? '\n[' + begin + 's-' + end + 's] One clear voice over the same ambient bed.' : ''),
      }
      const shot = mark ? direction.replace(mark[0], () => speech) : [direction, speech].join(' ')
      return [
        'subject_definitions:\n' + definitions.join('\n'),
        'summary:\n[reference generation] A single audiovisual shot follows the reference and the direction below.' + (styleLock ? ' ' + styleLock : ''),
        'retention_analysis:\n' + retention.join('\n'),
        'detailed_description:\n[Shot 1] ' + shot,
        'overall_soundscape:\n' + soundscape,
        'non_diegetic_music:\n' + music,
      ].join('\n\n')
    }
    return [
      continuation
        ? (temporal ? '<Picture 1> is the exact final frame; <Video 1> is the preceding 22 silent frames. Continue the action without resetting camera, pose, or light.' : '<Picture 2> is the final frame of the previous shot: start from its pose, position, and lighting. <Picture 1> is the cast and setting reference. Continue the action from <Picture 2>.')
        : '<Picture 1> is the cast and setting reference.',
      ...refs.map(({ name }, position) => '<Picture ' + (position + (continuation && !temporal ? 3 : 2)) + '> is ' + JSON.stringify(name) + ', a character reference.'),
      styleLock,
      scenes.length === 1 ? plan.videoPrompt : '',
      scene,
      'Generate synchronized native audio: scene ambience and timed sound effects. If music is requested, sustain the same motif and leave space for the voice.',
      line ? 'Spoken dialogue (say exactly once): ' + JSON.stringify(line) + ' Clear close-mic native pronunciation; lips closed after the line.'
        : lines ? 'Soundscape: ambience and effects. The characters remain silent.' : '',
    ].filter(Boolean).join('\n')
  }
  const prompts = scenes.map(compile)
  // Keep the old identity so updated prompting does not orphan completed clips and review files.
  const renderPrompts = scenes.map((scene, i) => {
    const prompt = compile(contracts[i]?.direction || scene, i)
      .replace('<Picture 1>: fully_preserved - preserve character identity, clothing and setting.',
        '<Picture 1>: retain identity, wardrobe and design. Follow the current shot for framing, gesture and position.')
    const track = timedTracks[i]
    if (!track || !plan.nativeAudio) return prompt
    const structured = prompt.replace(track.original, () => track.timed)
      .replace('overall_soundscape:\n' + plan.nativeAudio.soundscape, () => 'overall_soundscape:\n' + track.sound)
    return !finish[i]?.matchPrevious ? structured : structured.replace('detailed_description:\n[Shot 1] ', () =>
      'detailed_description:\n[Shot 1] ' + (temporal
        ? 'At 0.00s match <Picture 1> exactly; continue the movement from <Video 1> without replaying or widening the shot. '
        : 'At 0.00s match <Picture 2>. ') + 'For continuous action preserve exposure, light direction, palette and motion pace. ')
  })
  if (renderPrompts.some(p => p.length > 2500)) throw Error('Acorta el guion por toma.')
  const identity = [verifyDialogue && plan.nativeAudio ? 'native-shot-audio-v4-verified' : 'native-shot-audio-v2', plan.workspace, plan.imagePrompt, prompts, lengths]
  if (strictSpeech) identity.push('verified-series-speech-v1')
  if (temporal) identity.push('singularity-v3-turbofusion8-temporal-v1')
  if (process.env.PHOENIX_H3_RESOLUTION === '768p') identity.push('768p')
  if (refReceipts.length > 0) identity.push(JSON.stringify(refReceipts))
  const key = createHash('sha256').update(JSON.stringify(plan.series ? [...identity, plan.series] : identity)).digest('hex')
  const castKey = plan.series && createHash('sha256')
    .update(JSON.stringify([plan.workspace, plan.series.id, plan.series.cast])).digest('hex')
  const dir = join(media.root, 'production-' + key)
  if (active.has(dir)) throw Error('Esta producción está en curso.')
  active.add(dir)
  try {
    await mkdir(dir, { recursive: true })
    if ((await lstat(dir)).isSymbolicLink()) throw Error('Ruta de producción inválida.')
    const run = async (script: string, ...args: string[]) => promisify(execFile)(media.python,
      ['-I', '-c', script, ...args], { signal, windowsHide: true, cwd: media.root })
    const commit = async (file: string, data: Buffer | string) => {
      const temp = join(dir, randomUUID())
      await writeFile(temp, data, { signal, flag: 'wx' })
      signal.throwIfAborted()
      await rename(temp, file)
    }
    const contractPath = join(dir, 'visual-plan-v1.json')
    const contractData = JSON.stringify({ source: 'planned', contracts, lengths })
    if (!await exists(contractPath)) await commit(contractPath, contractData)
    else if ((await readFile(contractPath, 'utf8')) !== contractData) throw Error('El contrato visual de esta producción cambió.')
    const clips = lengths.map((s, i) => ({ path: join(dir, i + '.mp4'), keepFrames: s * 24 }))
    const script = join(dir, 'script.json')
    if (!await exists(script)) {
      await commit(script, JSON.stringify({
        ...storedPlan, lengths, clips, continuityContract, ...(refReceipts.length ? { characterReferences: refReceipts } : {}),
      }, null, 2))
    }
    const wantsUpscale = process.env.PHOENIX_H3_RESOLUTION !== '768p'
    const master = join(dir, wantsUpscale && finishProfile ? 'master-finish-v1-hdn.mp4' : 'master-finish-v1.mp4')
    const total = clips.length
    let rendered = false
    for (const [i, clip] of clips.entries()) {
      if (await exists(clip.path)) {
        if (strictSpeech && await exists(join(dir, String(i) + '.speech-uncertain'))) {
          throw Error('La toma ' + (i + 1) + ' está pendiente de verificar. No se generó un montaje final.')
        }
        continue
      }
      if (rendered) return { completed: i, total }
      const review = join(dir, i + '.review.mp4')
      const uncertain = join(dir, String(i) + '.speech-uncertain')
      const retryReceipt = join(dir, String(i) + '.review-retry')
      const prompt = renderPrompts[i]
      if (!prompt) throw Error('Falta el guion de la toma.')
      const last = clips[i - 1]
      const anchor = join(dir, 'cast.png')
      if (!await exists(anchor)) {
        const library = castKey && join(media.root, 'series-' + castKey + '.png')
        if (library && !await exists(library)) await commit(library, await draw())
        await commit(anchor, library ? await readFile(library) : await draw())
      }
      let previous: Buffer | undefined
      let previousTail: Buffer | undefined
      if (last && finish[i]?.matchPrevious) {
        const frame = join(dir, randomUUID() + '.png')
        const tail = temporal ? join(dir, randomUUID() + '.mp4') : undefined
        try {
          await run(extract, last.path, String(last.keepFrames), frame, ...(tail ? [tail] : []))
          previous = await readFile(frame)
          if (tail) previousTail = await readFile(tail)
        } finally {
          await unlink(frame).catch(() => {})
          if (tail) await unlink(tail).catch(() => {})
        }
      }
      const namedImages = refs.length ? refs.map(ref => ref.png) : undefined
      const anchorImage = await readFile(anchor)
      const line = lines?.[i]?.trim()
      const language = plan.nativeAudio?.language
      const cursor = join(dir, i + '.next-seed')
      const savedSeed = await exists(cursor) ? Number(await readFile(cursor, 'utf8')) : 42
      if (!Number.isSafeInteger(savedSeed) || savedSeed < 42 || savedSeed > 0x7ffffffe) throw Error('Semilla de reintento inválida.')
      const keptSeconds = clip.keepFrames / 24
      const reserve = !temporal && finish[i]?.matchPrevious && finish[i]?.ambientOnly ? 1 : 0
      const renderSeconds = Math.min(15, Math.max(5, keptSeconds + reserve))
      let renderPrompt = prompt
      if (line === '') {
        const incompatible = h3SpeakerVisualDirection(appearances[i])
        if (incompatible) renderPrompt = renderPrompt.replace('\n' + incompatible + '\n', '\n')
        const constraint = '\nNo speech, whispers, vocals or dialogue. Music, if requested above, is strictly instrumental.'
        if (renderPrompt.length + constraint.length <= 2500) renderPrompt += constraint
      }
      const start = (n: number) => render(anchorImage, renderPrompt, renderSeconds, previous, namedImages, n, previousTail)
      const receipt = await exists(retryReceipt)
      let speechBounds: NativeH3SpeechBounds | undefined
      const verify = async (take: Buffer) => {
        signal.throwIfAborted()
        speechBounds = undefined
        if (!verifyDialogue || !language) return true
        const decision = await verifyDialogue(take, line ?? '', language, signal, speakers[i],
          (bounds) => { speechBounds = bounds }, temporal && line ? keptSeconds - .08 : undefined)
        // Verify the retained shot, not dialogue the encoder would later trim.
        const bound = speechBounds as NativeH3SpeechBounds | undefined
        if (temporal && line && decision === true && bound && bound.end > keptSeconds - .08) return 'review'
        return decision
      }
      let output: Buffer | undefined
      let fallback: Buffer | undefined
      // An explicitly empty script line is different from omitted dialogue.
      const silent = line === '' && !!language && !!verifyDialogue
      const rejected = join(dir, i + '.rejected-voice.mp4')
      const repaired = join(dir, i + '.audio-repaired')
      let unexpectedVoice: Buffer | undefined
      let seed = savedSeed
      if (await exists(review)) {
        const kept = await readFile(review)
        const decision = await verify(kept)
        if (decision === true) output = kept
        else if (decision === 'review') fallback = kept
        seed = Math.max(43, savedSeed)
        if (!output && !receipt) {
          await commit(retryReceipt, String(seed))
        }
      }
      async function* candidates() {
        const first = await start(seed)
        if (!Buffer.isBuffer(first)) { yield* first; return }
        yield first
        if (seed === savedSeed && !receipt) {
          const second = await start(seed + 1)
          if (Buffer.isBuffer(second)) yield second
          else yield* second
        }
      }
      let tried = 0
      const hasPriorReview = await exists(review)
      if (!output && !(hasPriorReview && receipt)) {
        for await (const take of candidates()) {
          const decision = await verify(take)
          signal.throwIfAborted()
          tried++
          if (decision === true) { output = take; break }
          if (silent && decision === false && !unexpectedVoice) {
            if (!await exists(rejected)) await commit(rejected, take)
            unexpectedVoice = take
          }
          if (decision === 'review' && !fallback) {
            fallback = take
            if (!await exists(review)) await commit(review, take)
          }
          await commit(cursor, String(seed + tried))
          if (!hasPriorReview && fallback && tried === 1) await commit(retryReceipt, String(seed + tried))
          if (tried >= (hasPriorReview ? 1 : 2)) break
        }
      }
      if (!output && !fallback && silent && unexpectedVoice) {
        const working = join(dir, randomUUID() + '.ambient.mp4')
        try {
          const ambience = plan.nativeAudio?.soundscape ?? ''
          const kind = /\b(?:rain|lluvia)\b/iu.test(ambience) ? 'rain'
            : /\b(?:wind|viento|breeze)\b/iu.test(ambience) ? 'wind' : 'room'
          if (media.repairSilentAudio) await media.repairSilentAudio(rejected, working, keptSeconds, kind)
          else await run(silenceRepair, rejected, working, String(keptSeconds), kind)
          const candidate = await readFile(working)
          if (await verify(candidate) === true) {
            await commit(repaired, kind)
            output = candidate
          }
        } catch { signal.throwIfAborted() }
        finally { await unlink(working).catch(() => {}) }
      }
      if (!output && fallback && !strictSpeech) {
        await commit(uncertain, String(i + 1))
        output = fallback
        speechBounds = undefined
      }
      if (!output) {
        throw Error('No se pudo verificar el diálogo de la toma ' + (i + 1) + ' tras los intentos previstos. Se conservaron las tomas anteriores.')
      }
      await commit(clip.path, output)
      if (speechBounds) await commit(join(dir, i + '.speech.json'), JSON.stringify(speechBounds))
      rendered = true
    }
    if (!await exists(master)) {
      const list = join(dir, randomUUID() + '.edit-finish-v1.json')
      const edit: Array<{ path: string; keepFrames: number; autoMatch?: true }> = []
      for (const [i, clip] of clips.entries()) {
        const cleaned = join(dir, i + '.finish-v1.mp4')
        if (!await exists(cleaned)) {
          const working = join(dir, randomUUID() + '.mp4')
          try {
            const result = await run(cleanLocalH3Shot, clip.path, working)
            if (result.stdout.trim() === 'accepted' && await exists(working)) await rename(working, cleaned)
          } catch { signal.throwIfAborted() }
          finally { await unlink(working).catch(() => {}) }
        }
        edit.push({ ...clip, path: await exists(cleaned) ? cleaned : clip.path,
          ...(finish[i]?.matchPrevious && finish[i]?.ambientOnly ? { autoMatch: true as const } : {}) })
      }
      const temp = join(dir, randomUUID() + '.mp4')
      const flags = finish.map(shot => Number(shot.matchPrevious) + 2 * Number(shot.ambientOnly)).join('')
      const bounds = await Promise.all(clips.map(async (_clip, i) => {
        const file = join(dir, i + '.speech.json')
        if (!await exists(file)) return undefined
        try {
          const value: unknown = JSON.parse(await readFile(file, 'utf8'))
          if (!value || typeof value !== 'object' || !('start' in value) || !('end' in value)) return undefined
          const { start, end } = value
          return typeof start === 'number' && typeof end === 'number' && start >= 0 && end > start && end <= 16
            ? { start, end } : undefined
        } catch { return undefined }
      }))
      const bed = temporal && clips.length > 1 ? localH3ContinuousBed(plan.nativeAudio, lines, bounds) : undefined
      const assembly = !bed ? edit : edit.map((clip, i) => ({ ...clip, bed, speech: bounds[i] ?? null }))
      await commit(list, JSON.stringify(assembly))
      const motion = localH3MotionFlags(finish, lengths, bounds)
      const assembled = await run(assembleLocalH3Scenes, list, temp, join(dir, 'cast.png'), flags)
        .finally(() => unlink(list).catch(() => {}))
      const lengthsOut = /^kept frames: ([0-9,]+)$/mu.exec(assembled.stdout)?.[1]?.split(',').map(Number)
      const matchedTrims = /^anchor trims: ([0-9,]+)$/mu.exec(assembled.stdout)?.[1]?.split(',').map(Number)
      let final = temp
      if (lengthsOut?.length === clips.length && motion.includes('1')) {
        const cuts: number[] = []
        let position = 0
        lengthsOut.forEach((keep, i) => {
          if (i > 0 && motion[i] === '1' && !matchedTrims?.[i]) cuts.push(position)
          position += keep
        })
        const candidate = join(dir, randomUUID() + '.mp4')
        try {
          const result = cuts.length ? await run(smoothLocalH3Motion, temp, candidate, cuts.join(',')) : undefined
          if (result && /^[1-9][0-9]*$/u.test(result.stdout.trim()) && await exists(candidate)) final = candidate
        } catch { signal.throwIfAborted() }
        if (final !== candidate) await unlink(candidate).catch(() => {})
      }
      if (wantsUpscale && finishProfile) {
        const candidate = join(dir, randomUUID() + '.mp4')
        try {
          const result = await run(upscaleLocalH3Master, final, candidate, finishProfile)
          if (result.stdout.trim() !== 'upscaled' || !await exists(candidate)) throw Error('La exportación a 768p no pasó la verificación.')
          if (final !== temp) await unlink(final)
          final = candidate
        } catch (error) {
          await unlink(candidate).catch(() => {})
          signal.throwIfAborted()
          throw error
        }
      }
      signal.throwIfAborted()
      await rename(final, master)
      if (final !== temp) await unlink(temp).catch(() => {})
    }
    const uncertainShots = (await Promise.all(clips.map(async (_, i) =>
      await exists(join(dir, String(i) + '.speech-uncertain')) ? i + 1 : undefined))).filter((i): i is number => i !== undefined)
    const repairedShots = (await Promise.all(clips.map(async (_, i) =>
      await exists(join(dir, i + '.audio-repaired')) ? i + 1 : undefined))).filter((i): i is number => i !== undefined)
    const warnings = [
      ...(wantsUpscale && !finishProfile ? ['Se guardó en resolución nativa: el escalador 768p no está disponible.'] : []),
      ...(repairedShots.length ? ['Se sustituyó el audio no previsto por ambiente local en las tomas '
        + repairedShots.join(', ') + '; no se conservaron los efectos o música de esas pistas.'] : []),
      ...(uncertainShots.length ? ['El video está montado; no se pudo confirmar el diálogo de las tomas ' + uncertainShots.join(', ') + '.'] : []),
    ]
    return { completed: total, total, master, ...(warnings.length ? { finishWarning: warnings.join(' ') } : {}) }
  } finally {
    active.delete(dir)
  }
}
