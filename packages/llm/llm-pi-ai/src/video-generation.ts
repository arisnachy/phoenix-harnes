import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { copyFile, readFile, lstat, mkdir, realpath, writeFile } from 'node:fs/promises'

export function parseVideoBrief(value: unknown): { imagePrompt: string; videoPrompt: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Falta el guion del video.')
  const args = value as Record<string, unknown>
  if (Object.keys(args).some(k => k !== 'imagePrompt' && k !== 'videoPrompt')) throw new Error('Argumento de video no admitido.')
  function prompt(value: unknown): string {
    if (typeof value !== 'string' || value.trim().length < 3 || value.length > 2500 || value.includes('\0')) {
      throw new Error('El guion y la imagen de referencia deben tener entre 3 y 2500 caracteres.')
    }
    return value.trim()
  }
  return { imagePrompt: prompt(args.imagePrompt), videoPrompt: prompt(args.videoPrompt) }
}

export function isVideoMp4(bytes: Buffer): boolean {
  return bytes.length >= 12 && bytes.readUInt32BE(0) >= 12 && bytes.readUInt32BE(0) <= bytes.length
    && bytes.toString('ascii', 4, 8) === 'ftyp'
}

export async function saveWorkspaceVideo(cwd: string, data: Buffer | string): Promise<string> {
  if (typeof data !== 'string' && (!isVideoMp4(data) || data.length > 30_000_000)) throw new Error('MiniMax H3 no devolvió un MP4 válido.')
  let folder = await realpath(resolve(cwd))
  for (const part of ['.artifacts', 'generated-videos']) {
    const p = join(folder, part)
    await mkdir(p).catch((error: unknown) => { if ((error as NodeJS.ErrnoException | undefined)?.code !== 'EEXIST') throw error })
    const entry = await lstat(p)
    if (!entry.isDirectory() || entry.isSymbolicLink() || (await realpath(p)).toLowerCase() !== p.toLowerCase()) {
      throw new Error('La carpeta de resultados del espacio de trabajo no es segura.')
    }
    folder = p
  }
  const path = join(folder, 'minimax-h3-' + randomUUID() + '.mp4')
  if (typeof data === 'string') {
    await copyFile(data, path, 1)
    return path
  }
  await writeFile(path, data, { flag: 'wx' })
  return path
}

/**
 * Reuse a workspace's character and voice descriptions across episodes.
 * @param cwd - Authorized project directory.
 * @param raw - Video tool input including optional series metadata.
 * @returns Render plan and a receipt writer called only after a successful render.
 */
export async function prepareEpisode(cwd: string, raw: unknown) {
  if (!raw || typeof raw !== 'object' || !('seriesId' in raw)) return { brief: parseVideoBrief(raw) }
  const { seriesId, cast, episode, ...script } = raw as Record<string, unknown>
  if (typeof seriesId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(seriesId)
    || typeof episode !== 'number' || !Number.isSafeInteger(episode) || episode < 1) throw Error('Serie o episodio inválido.')
  if (cast !== undefined && (typeof cast !== 'string' || cast.trim().length < 3 || cast.length > 800 || cast.includes('\0'))) {
    throw Error('Ficha de personajes inválida.')
  }
  const base = parseVideoBrief(script)
  let folder = await realpath(resolve(cwd))
  for (const part of ['.artifacts', 'series', 'show-' + seriesId]) {
    const path = join(folder, part)
    await mkdir(path).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'EEXIST') throw e })
    const info = await lstat(path)
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== path) throw Error('Ruta de serie inválida.')
    folder = path
  }
  const file = join(folder, 'cast.txt')
  const info = await lstat(file).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e
    return undefined
  })
  if (info && (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 3200)) throw Error('Ficha insegura.')
  const saved = info ? await readFile(file, 'utf8') : undefined
  const canon = saved ?? cast
  if (typeof canon !== 'string' || !canon.trim() || canon.length > 800) throw Error('Indica el reparto al crear una serie.')
  if (saved && cast !== undefined && saved !== cast) throw Error('La serie ya tiene otro reparto. Reutilízalo o crea otra serie.')
  const enrich = (prompt: string) => canon + '\n' + prompt
  const brief = parseVideoBrief({
    ...script, imagePrompt: enrich(base.imagePrompt), videoPrompt: enrich(base.videoPrompt),
    ...(Array.isArray(script.scenes) ? { scenes: script.scenes.map(enrich) } : {}),
  })
  if (saved === undefined) await writeFile(file, canon, { flag: 'wx' })
  return {
    brief,
    series: { id: seriesId, episode, cast: canon },
    record: async (output: string) => {
      const receipt = join(folder, 'episode-' + episode + '-' + randomUUID() + '.json')
      await writeFile(receipt, JSON.stringify({ seriesId, episode, cast: canon, script, output }), { flag: 'wx' })
    },
  }
}

/** Spoken language and separate non-dialogue sound directions for a local H3 plan. */
export const H3_SPEAKER_APPEARANCES = ['adult-woman', 'adult-man', 'girl', 'boy'] as const

export interface NativeVideoAudio {
  speakerAppearance?: typeof H3_SPEAKER_APPEARANCES[number]
  language: string
  voice: string
  soundscape: string
  music: string
}

/**
 * Validate native audio directions before persisting a new plan or acquiring the GPU.
 * @param value - Untrusted tool or persisted plan value.
 * @returns Canonical directions, or undefined for a legacy plan without them.
 */
export function parseNativeVideoAudio(value: unknown): NativeVideoAudio | undefined {
  if (value === undefined) return undefined
  const bad = () => Error('Indica idioma, voz, ambiente y música (N/A si no hay música) para el audio nativo.')
  if (typeof value !== 'object' || value === null || Array.isArray(value)
    || Object.keys(value).some(key => !['language', 'voice', 'soundscape', 'music', 'speakerAppearance'].includes(key))) throw bad()
  const { language, voice, soundscape, music, speakerAppearance } = value as Record<string, unknown>
  const text = (input: unknown, max: number): string => {
    if (typeof input !== 'string' || !input.trim() || input.length > max || (/[<>]/u.test(input) || [...input].some(char => char.charCodeAt(0) < 32))) throw bad()
    return input.trim()
  }
  if (typeof language !== 'string' || !/^[A-Za-z][A-Za-z -]{1,30}[A-Za-z]$/u.test(language.trim())) throw bad()
  const appearance = H3_SPEAKER_APPEARANCES.find(candidate => candidate === speakerAppearance)
  if (speakerAppearance !== undefined && appearance === undefined) throw bad()
  return {
    language: language.trim(), voice: text(voice, 160), soundscape: text(soundscape, 240), music: text(music, 240),
    ...(appearance === undefined ? {} : { speakerAppearance: appearance }),
  }
}
