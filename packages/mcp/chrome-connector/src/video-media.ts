/** Local, user-authorized video evidence: never fetches or downloads YouTube media. */
import { spawn } from 'node:child_process'
import { readFile, realpath, stat, lstat, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { resolveDshHome } from '@phoenix-ai/dsh-home-paths'
import { transcribeLocalMediaFile, selectVideoSpeechLanguage } from './video-audio.ts'

const CAPTURE_ROOT = join(tmpdir(), 'phoenix-video-captures')
const MAX_BYTES = 64 * 1024 * 1024
const MAX_AGE_MS = 60 * 60_000
const MEDIA_SUFFIXES = new Set(['.webm', '.mp4', '.mov', '.m4v', '.mkv'])
/** Decoded JPEG accompanied by its verified media timestamp. */
export type FrameEvidence = { atSeconds: number; jpeg: string }
/** Model-facing bounded evidence from an approved audio/video source. */
export type VideoMediaEvidence = {
  source: 'authorized-browser-capture' | 'approved-local-file'
  durationSeconds: number
  frames: FrameEvidence[]
  audio: { status: 'ok' | 'unavailable'; language?: string; transcript?: string; reason?: string; cueCount?: number;languageHint?:string;languageSource?:'explicit'|'production-plan'|'auto' }
}

/** Even distribution across a decoded clip, including very short recordings.
 * @param duration - Measured clip duration in seconds.
 * @param count - Requested number of sampled frames (up to eight).
 * @returns Bounded, deterministic timestamps in the source clip.
 */
export function videoFrameTimes(duration: number, count: number): number[] {
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isInteger(count) || count < 1 || count > 8) return []
  const length = Math.min(duration, 7200)
  const total = Math.min(count, Math.max(1, Math.floor(length * 2)))
  return Array.from({ length: total },
    (_, index) => Number(Math.max(0, (index + 0.5) * length / total).toFixed(2)))
}

/** Reject unapproved local paths and expired or forged capture descriptors.
 * @param path - Explicit, allowlisted local video; omitted means latest authorized recording.
 * @returns Verified media path and source classification.
 */
/** Only host-registered outputs, not arbitrary files or receipts from the workspace. */
async function registeredGeneratedVideo(actual:string):Promise<{ spokenLanguage?:string }|undefined>{
  try{
    const filename=basename(actual),folder=dirname(actual),parent=dirname(folder)
    if(!/^minimax-h3-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.mp4$/iu.test(filename)||basename(folder)!=='generated-videos'||basename(parent)!=='.artifacts')return undefined
    const registry=join(await realpath(resolveDshHome()),'generated-media-receipts')
    const dir=await lstat(registry)
    if(!dir.isDirectory()||dir.isSymbolicLink()||(await realpath(registry)).toLowerCase()!==registry.toLowerCase())return undefined
    const entry=join(registry,filename+'.json'),info=await lstat(entry)
    if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||info.size>4096)return undefined
    const r=JSON.parse(await readFile(entry,'utf8')) as { kind?:string;path?:string;bytes?:number;sha256?:string;spokenLanguage?:string }
    const file=await lstat(actual)
    if(r.kind!=='phoenix-generated-video-v1'||r.path!==actual||!file.isFile()||file.isSymbolicLink()||file.nlink!==1||file.size<128||file.size>MAX_BYTES||r.bytes!==file.size||typeof r.sha256!=='string')return undefined
    if(createHash('sha256').update(await readFile(actual)).digest('hex')!==r.sha256)return undefined
    if(typeof r.spokenLanguage==='string')return { spokenLanguage:r.spokenLanguage }
    // Sidecars supplement old immutable receipts only when path and digest match.
    try{
      const side=join(registry,filename+'.language.json'),st=await lstat(side)
      if(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<=4096){
        const extra=JSON.parse(await readFile(side,'utf8')) as { kind?:string;path?:string;sha256?:string;spokenLanguage?:string }
        if(extra.kind==='phoenix-generated-video-language-v1'&&extra.path===actual&&extra.sha256===r.sha256
          &&typeof extra.spokenLanguage==='string')return { spokenLanguage:extra.spokenLanguage }
      }
    }catch{ /* Missing language metadata does not change media authorization. */ }
    return {}
  }catch{return undefined}
}
export async function videoMediaInput(path?: string): Promise<{ path: string; source: VideoMediaEvidence['source'];spokenLanguage?:string }> {
  if (path !== undefined) {
    if (!isAbsolute(path) || !MEDIA_SUFFIXES.has(extname(path).toLowerCase())) throw new Error('VIDEO_FILE_NOT_APPROVED')
    const roots = (process.env.PHOENIX_VIDEO_ALLOWED_DIRS ?? '').split(process.platform === 'win32' ? ';' : ':')
      .map(value => value.trim()).filter(Boolean)
    const actual = await realpath(path)
    const own=await registeredGeneratedVideo(actual)
    if (roots.length === 0 && !own) throw new Error('VIDEO_ALLOWED_DIRS_NOT_CONFIGURED')
    let approved = !!own
    for (const root of roots) {
      try {
        const rootPath = await realpath(root)
        const relation = relative(rootPath, actual)
        if (relation !== '..' && !relation.startsWith('..' + sep) && !isAbsolute(relation) && relation !== '') {
          approved = true
          break
        }
      } catch { /* A missing approved root cannot grant access. */ }
    }
    if (!approved) throw new Error('VIDEO_FILE_NOT_APPROVED')
    const details = await stat(actual)
    if (!details.isFile() || details.size < 128 || details.size > MAX_BYTES) throw new Error('VIDEO_FILE_SIZE_INVALID')
    return { path: actual, source: 'approved-local-file',...(own?.spokenLanguage?{ spokenLanguage:own.spokenLanguage }:{}) }
  }
  let marker: unknown
  try { marker = JSON.parse(await readFile(join(CAPTURE_ROOT, 'latest.json'), 'utf8')) } catch {
    throw new Error('VIDEO_CAPTURE_NOT_FOUND: start an authorized tab capture in MiniBrowser')
  }
  if (!marker || typeof marker !== 'object') throw new Error('VIDEO_CAPTURE_INVALID')
  const value = marker as Record<string, unknown>
  if (typeof value.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(value.id)
    || typeof value.createdAt !== 'number' || Date.now() - value.createdAt > MAX_AGE_MS
    || value.createdAt > Date.now() + 60_000) throw new Error('VIDEO_CAPTURE_EXPIRED_OR_INVALID')
  const expected = resolve(CAPTURE_ROOT, 'capture-' + value.id + '.webm')
  const actual = await realpath(expected)
  if (actual !== expected) throw new Error('VIDEO_CAPTURE_PATH_INVALID')
  const details = await stat(actual)
  if (!details.isFile() || details.size < 128 || details.size > MAX_BYTES) throw new Error('VIDEO_CAPTURE_BYTES_INVALID')
  return { path: actual, source: 'authorized-browser-capture' }
}

type CommandResult = { output: Buffer; stderr: string; code: number }
async function execute(command: string, args: string[], timeout = 30_000, maxOutput = 5_000_000): Promise<CommandResult> {
  return await new Promise((resolvePromise, reject) => {
    const output: Buffer[] = []
    let size = 0, stderr = '', finished = false
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false })
    const finish = (error?: Error, code = -1) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolvePromise({ output: Buffer.concat(output), stderr, code })
    }
    const timer = setTimeout(() => { child.kill(); finish(new Error('VIDEO_DECODER_TIMEOUT')) }, timeout)
    child.stdout.on('data', (bytes: Buffer) => {
      size += bytes.length
      if (size > maxOutput) { child.kill(); finish(new Error('VIDEO_DECODER_OUTPUT_LIMIT')) }
      else output.push(bytes)
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4000) })
    child.once('error', () => { finish(new Error('VIDEO_DECODER_UNAVAILABLE')) })
    child.once('close', (code) => { finish(undefined, code ?? -1) })
  })
}
let cachedDecoder: Promise<string> | undefined
/** Cached, bounded decoder discovery: FFmpeg PATH/config or uv imageio-ffmpeg.
 * @returns Verified local FFmpeg executable path.
 */
export async function resolveVideoDecoder(): Promise<string> {
  cachedDecoder ??= (async () => {
    const configured = process.env.PHOENIX_VIDEO_FFMPEG?.trim() || 'ffmpeg'
    try {
      const result = await execute(configured, ['-version'], 7000, 5000)
      if (result.code === 0) return configured
    } catch { /* Try an isolated cached uv FFmpeg binary. */ }
    try {
      const installed=await execute('python',['-c','import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'],7000,10000)
      const path=installed.output.toString('utf8').trim()
      if(installed.code===0&&isAbsolute(path)&&(await execute(path,['-version'],7000,5000)).code===0)return path
    } catch { /* No existing Python decoder; use the offline uv cache below. */ }
    const provision = await execute('uv', ['run', '--offline', '--no-project', '--with', 'imageio-ffmpeg', 'python', '-c',
      'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'], 120_000, 10000)
    const path = provision.output.toString('utf8').trim()
    if (provision.code !== 0 || !isAbsolute(path)) throw new Error('VIDEO_FFMPEG_UNAVAILABLE: install ffmpeg or uv')
    const verify = await execute(path, ['-version'], 7000, 5000)
    if (verify.code !== 0) throw new Error('VIDEO_FFMPEG_UNAVAILABLE')
    return path
  })().catch((error: unknown) => { cachedDecoder = undefined; throw error })
  return await cachedDecoder
}

/** Analyze only a verified, explicitly authorized capture or approved local file.
 * @param input - Approved source, frame limit and audio seconds to inspect.
 * @returns Real JPEG frames and a bounded local speech transcription.
 */
export async function inspectVideoMedia(input: { path?: string
  frames: number
  audioSeconds: number
  language?:string }): Promise<VideoMediaEvidence> {
  const selected = await videoMediaInput(input.path)
  const language=selectVideoSpeechLanguage(input.language,selected.spokenLanguage)
  const decoder = await resolveVideoDecoder()
  const info = await execute(decoder, ['-hide_banner', '-i', selected.path], 15_000, 50000)
  const match = /Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(info.stderr)
  if (!match) throw new Error('VIDEO_DURATION_UNAVAILABLE: supplied media is not decodable')
  const duration = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('VIDEO_DURATION_INVALID')
  const frames: FrameEvidence[] = []
  for (const time of videoFrameTimes(duration, input.frames)) {
    try {
      const result = await execute(decoder, ['-hide_banner', '-loglevel', 'error',
        '-ss', String(time), '-i', selected.path, '-frames:v', '1',
        '-vf', 'scale=960:-2', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'], 20_000)
      if (result.code === 0 && result.output.length > 128
        && result.output[0] === 0xff && result.output[1] === 0xd8) {
        frames.push({ atSeconds: time, jpeg: result.output.toString('base64') })
      }
    } catch { /* Preserve any successfully decoded frames. */ }
  }
  let audio: VideoMediaEvidence['audio'] = { status:'unavailable', reason:'AUDIO_DISABLED' }
  if (input.audioSeconds >= 3) {
    const dir = await mkdtemp(join(tmpdir(), 'phoenix-video-analysis-'))
    const destination = join(dir, 'audio.wav')
    try {
      // Constrain transcription to real audio from the first requested seconds.
      const length = Math.min(90, Math.floor(input.audioSeconds), Math.ceil(duration))
      const wav = await execute(decoder, ['-y', '-hide_banner', '-loglevel', 'error',
        '-i', selected.path, '-vn', '-ac', '1', '-ar', '16000',
        '-t', String(length), destination], 90_000, 10000)
      if (wav.code !== 0) throw new Error('VIDEO_AUDIO_STREAM_UNAVAILABLE')
      const transcript = await transcribeLocalMediaFile(destination,language.hint)
      const cues = transcript.cues.slice(0, 200)
      const text = cues.map(cue => '[' + cue.start.toFixed(2) + 's] ' + cue.text).join('\n').slice(0, 24000)
      audio = text
        ? { status:'ok', transcript:text, cueCount:cues.length,
          ...(transcript.language ? { language:transcript.language } : {}) }
        : { status:'unavailable', reason:'VIDEO_AUDIO_SPEECH_NOT_DETECTED' }
    } catch (error) {
      audio = { status:'unavailable',reason: String(error).slice(0,160) }
    } finally {
      await rm(dir, { recursive:true,force:true })
    }
  }
  audio={ ...audio,languageSource:language.source,...(language.hint?{ languageHint:language.hint }:{}) }
  return { source:selected.source,durationSeconds:duration,frames,audio }
}
