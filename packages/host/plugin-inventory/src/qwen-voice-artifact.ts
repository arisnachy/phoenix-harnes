import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join, isAbsolute, dirname } from 'node:path'
import { freemem } from 'node:os'
import type { LocalModelRuntimeManager } from './local-model/manager.js'
import { resolvePhoenixHome } from './local-model/node-runtime.js'

/** Voice design selected by the director for a stable digital actor, not the spoken material. */
export interface QwenVoiceArtifactInput {
  actorId: string
  gender: 'feminine' | 'masculine' | 'neutral'
  language: string
  voiceDesign: string
  text: string
}
interface VerifiedVoiceFiles { exe: string; weights: string; codec: string }
export interface QwenVoiceArtifactReceipt {
  wavPath: string
  receiptPath: string
  sha256: string
  seconds: number
}
interface VoiceArtifactDependencies {
  artifactRoot?: string
  verify(signal: AbortSignal): Promise<VerifiedVoiceFiles>
  run(exe: string, args: readonly string[], text: string, signal: AbortSignal, timeoutMs: number): Promise<void>
}

// Same immutable CPU assets and seed as the existing Qwen3-TTS provider.
// Keep separate from interactive speech; no playback and no daemon warmup.
const pinnedFiles = [
  ['qwen-tts.exe', '1cfed2e23327e31612b52ef4f0f692ef784588ef9e10e64e8f8d6df5428021f0'],
  ['models/qwen-talker-1.7b-voicedesign-Q8_0.gguf', '575610ab1ddcca4dca6bd9a64bcd859d93bbad8764f9cab24e1dbc0c51f62276'],
  ['models/qwen-tokenizer-12hz-Q8_0.gguf', '1883beeed99348fc35e23dd225e9082f93f6f8c109330a33d935baa8acdbfd94'],
] as const
// Desktop measured ~6.1 GiB peak decrease for CPU synthesis after release.
// 14 GiB is a conservative launch floor, not a new calibrated model setting.
const minimumAvailableBytes = 14 * 1024 ** 3

async function verifyInstalledVoice(signal: AbortSignal): Promise<VerifiedVoiceFiles> {
  if (process.platform !== 'win32') throw Error('Qwen3-TTS CPU local está disponible solo con la instalación Windows verificada.')
  const root = (await readFile(join(resolvePhoenixHome(), 'qwen-cinema-voice-root.txt'), { encoding: 'utf8', signal })).trim()
  if (!isAbsolute(root) || !/^[a-z]:[\\/]/iu.test(root)) throw Error('La instalación Qwen3-TTS no está en un disco local.')
  for (const [relative, expected] of pinnedFiles) {
    signal.throwIfAborted()
    const path = join(root, relative)
    const info = await stat(path)
    if (!info.isFile()) throw Error('Archivo Qwen3-TTS inválido.')
    const hash = createHash('sha256')
    for await (const bytes of createReadStream(path, { signal })) hash.update(bytes as Buffer)
    if (hash.digest('hex') !== expected) throw Error('El archivo Qwen3-TTS no coincide con la instalación verificada.')
  }
  return { exe: join(root,pinnedFiles[0][0]), weights: join(root,pinnedFiles[1][0]), codec: join(root,pinnedFiles[2][0]) }
}

/** Cancellation/timeout stops only the owned child and does not settle before its close event. */
export async function runOwnedVoiceProcess(
  exe: string, args: readonly string[], text: string, signal: AbortSignal, timeoutMs: number,
  sampleAvailableBytes: () => number = freemem,
): Promise<void> {
  signal.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    const child = spawn(exe, [...args], {
      shell: false, windowsHide: true, stdio: ['pipe','ignore','ignore'],
      env: { ...process.env, QWENTTS_N_THREADS: '4' },
    })
    let failure: Error | undefined
    const stop = (error: unknown): void => {
      failure ??= error instanceof Error ? error : Error('Render local cancelado.', { cause: error })
      child.kill()
    }
    const abort = (): void => { stop(signal.reason) }
    const timer = setTimeout(() => { stop(Error('Qwen3-TTS excedió el tiempo de render.')) }, timeoutMs)
    const pressure = setInterval(() => {
      if (sampleAvailableBytes() < 8 * 1024 ** 3) stop(Error('RAM insuficiente durante el render de voz.'))
    }, 1000)
    signal.addEventListener('abort', abort, { once:true })
    child.once('error', (error) => { failure ??= error })
    child.stdin.on('error', (error) => { stop(error) })
    child.once('close', (code) => {
      clearTimeout(timer)
      clearInterval(pressure)
      signal.removeEventListener('abort', abort)
      if (failure !== undefined) reject(failure)
      else if (code !== 0) reject(Error('Qwen3-TTS no completó el proceso local.'))
      else resolve()
    })
    if (signal.aborted) abort()
    child.stdin.end(text, 'utf8')
  })
}

export function inspectWav(audio: Buffer): number {
  if (audio.length < 44 || audio.toString('ascii',0,4) !== 'RIFF' || audio.toString('ascii',8,12) !== 'WAVE'
    || audio.readUInt32LE(4)+8 !== audio.length) throw Error('WAV local inválido.')
  let frameSize = 0
  let rate = 0
  let data = 0
  let cursor = 12
  while (cursor + 8 <= audio.length) {
    const name = audio.toString('ascii', cursor, cursor+4)
    const bytes = audio.readUInt32LE(cursor+4)
    const offset = cursor+8
    if (offset+bytes > audio.length) throw Error('WAV local truncado.')
    if (name === 'fmt ') {
      if (frameSize !== 0 || bytes < 16 || audio.readUInt16LE(offset) !== 1 || audio.readUInt16LE(offset+2) !== 1
        || audio.readUInt16LE(offset+14) !== 16) throw Error('WAV PCM mono no válido.')
      rate = audio.readUInt32LE(offset+4)
      frameSize = audio.readUInt16LE(offset+12)
      if (rate < 8000 || rate > 96000 || frameSize !== 2 || audio.readUInt32LE(offset+8) !== rate*frameSize) throw Error('WAV PCM no válido.')
    } else if (name === 'data') {
      if (data !== 0 || bytes === 0) throw Error('WAV sin datos únicos.')
      data = bytes
    }
    cursor = offset+bytes+(bytes%2)
  }
  if (cursor !== audio.length || frameSize !== 2 || data < frameSize || data%frameSize !== 0 || rate === 0) throw Error('WAV local incompleto.')
  return data/frameSize/rate
}

const defaultDependencies = (): VoiceArtifactDependencies => ({
  verify: verifyInstalledVoice,
  run: runOwnedVoiceProcess,
})

/** Host-only render artifact, held under the existing local manager lease until child exit. */
export async function renderQwenVoiceArtifact(
  local: Pick<LocalModelRuntimeManager,'withOwnedMemoryTurn'>,
  input: QwenVoiceArtifactInput,
  signal: AbortSignal,
  deps: VoiceArtifactDependencies = defaultDependencies(),
): Promise<QwenVoiceArtifactReceipt> {
  signal.throwIfAborted()
  // Only the tested Spanish profile is admitted; unsupported locales do not silently switch voices.
  if (!/^[a-z0-9][a-z0-9_-]{0,79}$/iu.test(input.actorId) || !/^es(?:-(?:419|[a-z]{2}))?$/iu.test(input.language)
    || !['masculine','feminine','neutral'].includes(input.gender) || !input.voiceDesign.trim()
    || input.voiceDesign.length > 500 || !input.text.trim() || input.text.length > 360) throw Error('Diseño o frase de voz local inválido.')
  if (local.withOwnedMemoryTurn === undefined) throw Error('No hay relevo seguro de memoria para Qwen3-TTS.')
  const files = await deps.verify(signal)
  signal.throwIfAborted()
  return await local.withOwnedMemoryTurn(async () => {
    signal.throwIfAborted()
    const artifactRoot = deps.artifactRoot??join(dirname(files.exe),'cinema-voice-artifacts')
    await mkdir(artifactRoot,{ recursive:true })
    const dir = join(artifactRoot,randomUUID())
    await mkdir(dir)
    const wavPath = join(dir,'original.wav')
    const receiptPath = join(dir,'receipt.json')
    try {
      // The approved casting prompt is identity material; do not impose a human age or timbre.
      const style = input.voiceDesign
      await deps.run(files.exe,['--model',files.weights,'--codec',files.codec,'--instruct',style,'--lang','Spanish','--seed','42','-o',wavPath],
        input.text,signal,180_000)
      signal.throwIfAborted()
      const info = await stat(wavPath)
      if (!info.isFile() || info.size > 32*1024**2) throw Error('WAV local fuera de límites.')
      const audio = await readFile(wavPath,{ signal })
      const seconds = inspectWav(audio)
      const sha256 = createHash('sha256').update(audio).digest('hex')
      await writeFile(receiptPath, JSON.stringify({
        schema:1, model:'qwen3-tts-cpu', seed:42, actorId:input.actorId, gender:input.gender,
        language:input.language, voiceDesign:input.voiceDesign, sha256, seconds,
      }),{ flag:'wx',signal })
      // Seal before runtime restoration. A restore failure does not erase the valid original.
      return { wavPath,receiptPath,sha256,seconds }
    } catch (error: unknown) {
      await rm(dir,{ recursive:true,force:true })
      throw error
    }
  },signal,{ minimumAvailableBytes,waitMs:120_000 })
}
