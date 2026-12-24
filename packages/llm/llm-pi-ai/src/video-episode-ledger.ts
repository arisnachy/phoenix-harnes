import { localVideoShotLengths } from '@phoenix-ai/dsh-llm'
import { createHash,randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isVideoMp4, recordWorkspaceVideoReceipt, recordWorkspaceVideoLanguage, parseH3ProductionDirections, parseNativeVideoAudio, parseVideoBrief, prepareEpisode, type H3ProductionDirections, type NativeVideoAudio } from './video-generation.js'
import { recallSeriesCastReference,parseSeriesCastSelector,parseSeriesArtSelections,resolveSeriesArtReferences,
  type SeriesArtSelection,type SeriesArtReference } from './series-character-refs.js'
import { parseStoryDraft, readHistoricalStoryPlan, readStoryContext, recordAcceptedStoryEvidence, recordStoryCheckpoint, storyCheckpointRevisionSha, type StoryDraft, type HistoricalStoryQuery } from './story-bible-sqlite.js'

import { parseEpisodeMusicPlan, pinEpisodeMusic, stageNativeEpisodeMusic, type EpisodeMusicPlan, type NativeSeriesMusicWitness } from './series-music-library.js'

export interface EpisodeKey {
  seriesId: string
  episode: number
}

export interface EpisodeDraft extends H3ProductionDirections {
  cast?: string
  characters?: string[]
  visualAssets?:SeriesArtSelection[]
  retainedEventContract?:true
  naturalEnding?:true
  imagePrompt: string
  videoPrompt: string
  scenes: string[]
  dialogue?: string[]
  nativeAudio?: NativeVideoAudio
  durationSeconds: number
  musicPlan?: EpisodeMusicPlan
  storyDraft?: StoryDraft
}

export interface EpisodeRenderJob extends Omit<EpisodeDraft, 'cast' | 'characters' | 'storyDraft' | 'visualAssets' | 'musicPlan'> {
  characterReferences?: readonly { name: string; png: Buffer }[]
  artReferences?:readonly SeriesArtReference[]
  universalCast?:true
  workspace: string
  series: { id: string; episode: number; cast: string }
  /** Internal production correlation, excluded from the Host render identity. */
  storyCheckpoint?: { revisionSha:string; completed:number }
}

export interface EpisodeStatus extends EpisodeKey {
  state: 'pending' | 'complete'
  durationSeconds: number
  cast: string
  completed: number
  total: number
  lastCompletedScene?: string
  nextScene?: string
  path?: string
  requiresNativeAudio?: true
  blockedShot?: string
  finishWarning?: string
  musicStatus?: EpisodeMusicStatus
  storyContext?: NonNullable<Awaited<ReturnType<typeof readStoryContext>>>
  /** This call stopped safely at a durable checkpoint; storage status has no transient marker. */
  leaseYielded?: true
}

type EpisodeMusicStatus = { status:'pinned'|'pending-evidence'|'pending-mixer'; identity:EpisodeMusicPlan['identity']; season:number; reason?:string }

type StoredEpisode = EpisodeKey & {
  version: 1
  draft: Omit<EpisodeDraft, 'cast'>
  cast: string
  completed: number
  artifact: string
  published: boolean
  musicStatus?: EpisodeMusicStatus
  finishWarning?: string
}

type Render = (plan: EpisodeRenderJob) => Promise<Buffer | {
  completed: number
  total: number
  master?: string
  finishWarning?: string
  storyEvidence?: unknown
  musicWitness?: NativeSeriesMusicWitness
}>
const episodeLocks = new Set<string>()
const transientRenderCodes = new Set(['EAGAIN', 'EBUSY', 'ETIMEDOUT'])

async function renderEpisodeStep(render: Render, job: EpisodeRenderJob, signal: AbortSignal,
  finish: boolean, completed: number, total: number): ReturnType<Render> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    try {
      return await render(job)
    } catch (error) {
      signal.throwIfAborted()
      if (!finish) throw error
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (attempt === 0 && code !== undefined && transientRenderCodes.has(code)) {
        await delay(250, undefined, { signal })
        continue
      }
      const reason = error instanceof Error ? error.message : 'error desconocido'
      throw Error('MiniMax no completó la toma ' + (completed + 1) + '/' + total
        + ' o su montaje. Tomas guardadas: ' + completed + '. Causa: ' + reason, { cause: error })
    }
  }
}
const validFinishWarning = (value: unknown): value is string => typeof value === 'string'
  && value.length > 0 && value.length <= 600 && !/[\u0000-\u001f\u007f]/u.test(value)

const noFile = (error: unknown): boolean => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
const artifactName = /^minimax-h3-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.mp4$/u

function validateKey(key: EpisodeKey): void {
  if (typeof key.seriesId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(key.seriesId)
    || !Number.isSafeInteger(key.episode) || key.episode < 1) throw Error('Serie o episodio inválido.')
}

function checkedCast(cast: unknown): string {
  if (typeof cast !== 'string' || cast.trim().length < 3 || cast.length > 800 || cast.includes('\0')) {
    throw Error('Ficha de personajes inválida.')
  }
  return cast
}

function checkDraft(draft: EpisodeDraft): Omit<EpisodeDraft, 'cast'> {
  const { durationSeconds, scenes, dialogue, imagePrompt, videoPrompt, characters } = draft
  const nativeAudio = parseNativeVideoAudio(draft.nativeAudio)
  const production = parseH3ProductionDirections(draft)
  if (production.speechQuality && !nativeAudio) throw Error('La serie verificada requiere audio nativo.')
  if (!Number.isInteger(durationSeconds) || durationSeconds < 5 || durationSeconds > 3600) {
    throw Error('Duración de episodio inválida.')
  }
  const musicPlan=parseEpisodeMusicPlan(draft.musicPlan,durationSeconds*24)
  if(musicPlan&&(!nativeAudio||![nativeAudio.music,...(nativeAudio.shotAudio??[]).map(a=>a.music)]
    .every(m=>/^(?:N\/A|none|no music|sin m[uú]sica)\.?$/iu.test(m.trim()))))
    throw Error('La musica editorial necesita audio nativo sin musica incorporada.')
  const total = localVideoShotLengths(durationSeconds, Array.isArray(scenes) ? scenes.length : undefined).length
  if (!Array.isArray(scenes) || scenes.length !== total || scenes.some(s => typeof s !== 'string' || s.length > 2000
    || s.includes('\0') || (total > 1 && !s.trim()))) throw Error('Se requiere una descripción por toma.')
  if (dialogue !== undefined && (!Array.isArray(dialogue) || dialogue.length !== total
    || dialogue.some(s => typeof s !== 'string' || s.length > 500 || s.includes('\0')))) {
    throw Error('Se requiere una línea de diálogo por toma.')
  }
  if (draft.cast !== undefined) checkedCast(draft.cast)
  if (characters !== undefined && (!Array.isArray(characters) || characters.length < 1 || characters.length > 2
    || characters.some(name => typeof name !== 'string' || !name.trim() || name.length > 218))) {
    throw Error('Indica uno o dos nombres o alias de personajes de la serie.')
  }
  for(const selector of characters??[])parseSeriesCastSelector('local',selector)
  const visualAssets=parseSeriesArtSelections(draft.visualAssets,total)
  const storyDraft = draft.storyDraft === undefined ? undefined : parseStoryDraft(draft.storyDraft,total)
  return { ...parseVideoBrief({ imagePrompt, videoPrompt }), ...production, durationSeconds, scenes,
    ...(storyDraft === undefined ? {} : { storyDraft }),
    ...(musicPlan===undefined?{}:{ musicPlan }),
    ...(visualAssets===undefined?{}:{ visualAssets }),
    ...(draft.retainedEventContract===true?{ retainedEventContract:true as const }:{}),
    ...(draft.retainedEventContract===true&&draft.naturalEnding===true?{ naturalEnding:true as const }:{}),
    ...(dialogue === undefined ? {} : { dialogue }), ...(characters === undefined ? {} : { characters }),
    ...(nativeAudio === undefined ? {} : { nativeAudio }) }
}

function shotPlanIssue(draft: StoredEpisode['draft']): string | undefined {
  if (draft.nativeAudio === undefined) return undefined
  const seen = new Set<string>()
  for (const [i, scene] of draft.scenes.entries()) {
    const direction = scene.trim() || draft.videoPrompt
    const line = draft.dialogue?.[i]?.trim()
    const marks = [...direction.matchAll(/\[speaker:\s*([^\[\]\r\n<>]{1,80})\]/giu)]
    const label = 'Toma ' + (i + 1) + ': '
    if (marks.length > 1) return label + 'usa un solo hablante y una sola marca [speaker: Nombre].'
    if (marks.length && (!line || !marks[0]?.[1]?.trim())) {
      return label + 'una marca [speaker: Nombre] requiere una frase literal en dialogue; quítala si la toma es silenciosa.'
    }
    if (/<\s*\/?\s*d\b/iu.test(direction) || (line && /<\s*\/?\s*d\b/iu.test(line))) {
      return label + 'separa la frase literal de las acotaciones y no incluyas marcas <d>.'
    }
    if (line && (draft.speechQuality === 'verified-series' || draft.speakerVoices !== undefined)) {
      const speaker = marks[0]?.[1]?.trim().normalize('NFKC').toLowerCase()
      if (!speaker || !draft.speakerVoices?.some(voice => voice.speaker.normalize('NFKC').toLowerCase() === speaker)) {
        return label + 'la voz debe corresponder a un hablante registrado de la serie.'
      }
    }
    const action = direction.toLowerCase()
    if (seen.has(action)) return label + 'describe una acción distinta para esta toma.'
    seen.add(action)
  }
  return undefined
}

/** Reject an unsupported Singularity timeline before saving or dispatching it. */
export function singularityShotPlanIssue(seconds: number, count: number, allowStandaloneSplit24=false,
  allowStandaloneSplit60=false): string | undefined {
  if (localVideoShotLengths(seconds, count,allowStandaloneSplit24,allowStandaloneSplit60).every(length => length <= 6)) return undefined
  const required = Math.ceil(seconds / 6)
  if (required > 240 || Math.floor(seconds / required) < 5) {
    return 'SINGULARITY_SHOT_LIMIT: el perfil admite 5–6 s por toma, hasta 240 tomas; la duración de '
      + seconds + ' s no cabe en una sola producción con este perfil.'
  }
  return 'SINGULARITY_SHOT_LIMIT: conserva durationSeconds=' + seconds + ' y el mismo guion. Envía scenes con '
    + required + (seconds % 6 === 0 ? ' tomas de 6 s' : ' tomas de 5–6 s') + ' y dialogue con ' + required + ' entradas (usa "" en tomas sin habla). '
    + 'Distribuye las acciones y frases literales en el nuevo plan; no repitas el plan de ' + count + ' tomas.'
}

function repairShotDraft(value: StoredEpisode, raw: unknown, singularity: boolean): StoredEpisode['draft'] {
  if (value.completed !== 0 || value.published) throw Error('No se puede reemplazar un plan con tomas verificadas.')
  if (value.draft.nativeAudio === undefined) throw Error('Repara primero el audio nativo del plan guardado.')
  if (!raw || typeof raw !== 'object' || !('scenes' in raw) || !('dialogue' in raw)
    || Object.keys(raw).some(k => k !== 'scenes' && k !== 'dialogue')
    || !Array.isArray(raw.scenes) || !Array.isArray(raw.dialogue)) throw Error('repairShots requiere scenes y dialogue.')
  const needsRepartition = singularity
    && singularityShotPlanIssue(value.draft.durationSeconds, value.draft.scenes.length) !== undefined
  if (!needsRepartition && raw.scenes.length !== value.draft.scenes.length) throw Error('Conserva el número de tomas del episodio al reparar.')
  const { storyDraft: _previousStory, ...previousDraft } = value.draft
  const next = checkDraft({ ...previousDraft, scenes: raw.scenes, dialogue: raw.dialogue })
  if (needsRepartition) {
    const spoken = (lines?: string[]) => (lines ?? []).map(line => line.trim()).filter(Boolean).join(' ')
    if (spoken(next.dialogue) !== spoken(value.draft.dialogue)) {
      throw Error('Conserva el diálogo literal y su orden al repartir el mismo episodio en más tomas.')
    }
  }
  if (value.draft.dialogue?.some(line => line.trim()) && !next.dialogue?.some(line => line.trim())) {
    throw Error('Conserva el diálogo nativo en el guion corregido.')
  }
  if (JSON.stringify(next.scenes) === JSON.stringify(value.draft.scenes)
    && JSON.stringify(next.dialogue) === JSON.stringify(value.draft.dialogue)) {
    throw Error('Corrige la toma antes de reenviar el plan; no repitas los mismos argumentos.')
  }
  const issue = (singularity ? singularityShotPlanIssue(next.durationSeconds, next.scenes.length) : undefined)
    ?? shotPlanIssue(next)
  if (issue) throw Error(issue)
  return next
}

/** Reframe existing beats without changing story events or spoken text. */
function reframeSingularityDraft(value: StoredEpisode): StoredEpisode['draft'] {
  const { durationSeconds, scenes, dialogue, videoPrompt } = value.draft
  const wanted = Math.ceil(durationSeconds / 6)
  const baseIssue = shotPlanIssue(value.draft)
  if (baseIssue) throw Error(baseIssue)
  if (wanted > 240 || Math.floor(durationSeconds / wanted) < 5) {
    throw Error(singularityShotPlanIssue(durationSeconds, scenes.length))
  }
  const lengths = localVideoShotLengths(durationSeconds, wanted)
  const reframed: string[] = []
  const speech: string[] = []
  const marker = /\[speaker:\s*[^\[\]\r\n<>]{1,80}\]/giu
  for (const [beat, original] of scenes.entries()) {
    const from = Math.floor(beat * wanted / scenes.length)
    const until = Math.floor((beat + 1) * wanted / scenes.length)
    const count = until - from
    const direction = original.trim() || videoPrompt
    const cut = direction.match(/^\[(?:cut|scene change)\]\s*/iu)?.[0].trim()
    const speakers = Array.from(direction.matchAll(marker), match => match[0])
    const line = dialogue?.[beat] ?? ''
    if (speakers.length > 1 || (speakers.length && !line.trim())) {
      throw Error('SINGULARITY_REFRAME_REVIEW: corrige manualmente el hablante de la toma ' + (beat + 1) + '.')
    }
    const action = direction.replace(/^\[(?:cut|scene change)\]\s*/iu, '').replace(marker, '').trim()
    const talk = Math.floor(count / 2)
    const speechSeconds = lengths[from + talk]
    if (speechSeconds === undefined) throw Error('SINGULARITY_REFRAME_REVIEW: encuadre fuera del plan.')
    const words = line.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)?.length ?? 0
    const letters = line.match(/[\p{L}\p{N}]/gu)?.length ?? 0
    // A conservative planning heuristic, not a claim about decoded speech duration.
    if (words > Math.floor(2.4 * speechSeconds) || letters > 9 * speechSeconds) {
      throw Error('SINGULARITY_REFRAME_REVIEW: la frase literal de la toma ' + (beat + 1)
        + ' no cabe con margen en ' + speechSeconds + ' s. Revisa con repairShots sin truncar ni duplicar el diálogo.')
    }
    if (count === 1) {
      reframed.push(original)
      speech.push(line)
      continue
    }
    for (let part = 0; part < count; part++) {
      const framing = part === talk
        ? 'Frame the central action of this beat once.'
        : part < talk ? 'Frame the setup immediately before the central action; do not perform it yet.'
          : 'Hold on the immediate aftermath or an existing detail; do not repeat the central action.'
      const prefix = part === 0 && cut ? cut + ' ' : ''
      const label = 'Beat ' + (beat + 1) + ', framing ' + (part + 1) + '/' + count + '. '
      const suffix = part === talk && speakers[0] ? ' ' + speakers[0] : ''
      const shot = prefix + label + framing + ' Keep the same continuity; add no event or character. Existing beat: ' + action + suffix
      if (shot.length > 2000) {
        throw Error('SINGULARITY_REFRAME_REVIEW: la toma ' + (beat + 1) + ' requiere un encuadre manual para no truncarla.')
      }
      reframed.push(shot)
      speech.push(part === talk ? line : '')
    }
  }
  const { storyDraft: _previousStory, ...previousDraft } = value.draft
  const plan = checkDraft({ ...previousDraft, scenes: reframed, ...(dialogue === undefined ? {} : { dialogue: speech }) })
  const issue = singularityShotPlanIssue(plan.durationSeconds, plan.scenes.length) ?? shotPlanIssue(plan)
  if (issue) throw Error(issue)
  return plan
}

async function namedReferences(root: string, seriesId: string, selectors: string[] | undefined) {
  if (!selectors) return undefined
  const refs = await Promise.all(selectors.map(async (selector) => {
    const result = await recallSeriesCastReference(root, seriesId, selector)
    if (!result) throw Error('No hay referencia guardada para el personaje ' + selector + '. Créala primero con Qwen-Image.')
    return result
  }))
  if (new Set(refs.map(r => r.character.id)).size !== refs.length
    ||new Set(refs.map(r=>r.character.name.normalize('NFKC').toLowerCase())).size!==refs.length)
    throw Error('No repitas un personaje con otro alias.')
  return refs.map(r => ({ name: r.character.name, png: r.png }))
}

async function childFolder(root: string, parts: readonly string[], create: boolean): Promise<string | undefined> {
  for (const part of parts) {
    const p = join(root, part)
    if (create) await mkdir(p).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error })
    const info = await lstat(p).catch((error: unknown) => { if (!create && noFile(error)) return undefined; throw error })
    if (info === undefined) return undefined
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(p) !== p) throw Error('Ruta local de episodio insegura.')
    root = p
  }
  return root
}

async function regular(file: string) {
  const info = await lstat(file).catch((error: unknown) => { if (noFile(error)) return undefined; throw error })
  if (info !== undefined && (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)) {
    throw Error('Archivo local de episodio inseguro.')
  }
  return info
}

async function readEpisode(folder: string, key: EpisodeKey): Promise<StoredEpisode | undefined> {
  const file = join(folder, 'episode-' + key.episode + '.json')
  const info = await regular(file)
  if (info === undefined) return undefined
  if (info.size > 4_000_000) throw Error('Plan de episodio demasiado grande.')
  const value = JSON.parse(await readFile(file, 'utf8')) as StoredEpisode
  if (!value || value.version !== 1 || value.seriesId !== key.seriesId || value.episode !== key.episode
    || !Number.isSafeInteger(value.completed) || value.completed < 0 || typeof value.published !== 'boolean'
    || typeof value.artifact !== 'string' || !artifactName.test(value.artifact)) throw Error('Plan de episodio inválido.')
  const draft = checkDraft(value.draft)
  checkedCast(value.cast)
  if (value.completed > draft.scenes.length || (value.published && value.completed !== draft.scenes.length)) {
    throw Error('Progreso de episodio inválido.')
  }
  if (value.finishWarning !== undefined && (!value.published || !validFinishWarning(value.finishWarning))) {
    throw Error('Aviso de montaje de episodio inválido.')
  }
  return { ...value, draft }
}

async function writeEpisode(folder: string, value: StoredEpisode): Promise<void> {
  const file = join(folder, 'episode-' + value.episode + '.json')
  const temp = join(folder, randomUUID() + '.tmp')
  try {
    await writeFile(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
    // The legacy episode JSON remains the authoritative operational checkpoint.
    // Reconcile its SQLite story index immediately, before another render.
    await recordStoryCheckpoint(folder, value)
  } finally {
    await rm(temp, { force: true })
  }
}

async function validMaster(file: string): Promise<boolean> {
  const info = await regular(file)
  if (info === undefined) return false
  const handle = await open(file, 'r')
  try {
    const header = Buffer.alloc(12)
    const { bytesRead } = await handle.read(header, 0, 12, 0)
    if (bytesRead !== 12 || header.readUInt32BE(0) < 12 || header.readUInt32BE(0) > info.size
      || header.toString('ascii', 4, 8) !== 'ftyp') throw Error('Montaje de episodio inválido.')
    return true
  } finally {
    await handle.close()
  }
}

async function publish(root: string, value: StoredEpisode, source: Buffer | string, signal: AbortSignal): Promise<void> {
  const folder = await childFolder(root, ['.artifacts', 'generated-videos'], true)
  if (folder === undefined) throw Error('No se encontró una carpeta de videos válida.')
  const target = join(folder, value.artifact)
  if (await validMaster(target)) {
    await recordWorkspaceVideoLanguage(target,value.draft.nativeAudio?.language)
    return
  }
  const temp = join(folder, randomUUID() + '.tmp')
  try {
    if (typeof source === 'string') {
      if (!await validMaster(source)) throw Error('Falta el MP4 de MiniMax H3.')
      await copyFile(source, temp, 1)
    } else {
      if (!isVideoMp4(source) || source.length > 30_000_000) throw Error('MiniMax H3 no devolvió un MP4 válido.')
      await writeFile(temp, source, { flag: 'wx', signal })
    }
    signal.throwIfAborted()
    await rename(temp, target)
    await recordWorkspaceVideoReceipt(target,value.draft.nativeAudio?.language).catch(()=>{})
  } finally {
    await rm(temp, { force: true })
  }
}

function requiresNativeAudio(draft: StoredEpisode['draft']): boolean {
  return draft.nativeAudio === undefined && draft.dialogue?.some(line => line.trim() !== '') === true
}

async function view(root: string, value: StoredEpisode): Promise<EpisodeStatus> {
  const { seriesId, episode, cast, completed, draft } = value
  if (requiresNativeAudio(draft)) return {
    seriesId, episode, cast, completed: 0, total: draft.scenes.length,
    durationSeconds: draft.durationSeconds, state: 'pending', requiresNativeAudio: true,
    ...(draft.scenes[0] === undefined ? {} : { nextScene: draft.scenes[0] }),
  }
  const series = await childFolder(root, ['.artifacts', 'series', 'show-' + seriesId], false)
  const storyContext = series === undefined ? undefined
    : await readStoryContext(series, seriesId, episode, { revisionSha:storyCheckpointRevisionSha(value),
      completed:value.completed,published:value.published })
  const status: EpisodeStatus = {
    seriesId, episode, cast, completed, total: draft.scenes.length,
    durationSeconds: draft.durationSeconds, state: value.published ? 'complete' : 'pending',
    ...(storyContext === undefined ? {} : { storyContext }),
    ...(value.musicStatus===undefined?{}:{ musicStatus:value.musicStatus }),
    ...(completed > 0 ? { lastCompletedScene: draft.scenes[completed - 1] } : {}),
    ...(completed < draft.scenes.length ? { nextScene: draft.scenes[completed] } : {}),
  }
  if (!value.published) {
    const blockedShot = shotPlanIssue(draft)
    return blockedShot === undefined ? status : { ...status, blockedShot }
  }
  const folder = await childFolder(root, ['.artifacts', 'generated-videos'], false)
  const path = folder && join(folder, value.artifact)
  if (!path || !await validMaster(path)) throw Error('No se encontró el montaje publicado de este episodio.')
  return { ...status, path, ...(value.finishWarning === undefined ? {} : { finishWarning: value.finishWarning }) }
}

/** Find the earliest unfinished chapter or the latest completed one without launching a render.
 * @param cwd - Authorized workspace.
 * @param seriesId - Stable series identifier.
 * @returns Saved episode status when present.
 */
export async function currentEpisode(cwd: string, seriesId: string): Promise<EpisodeStatus | undefined> {
  validateKey({ seriesId, episode: 1 })
  const root = await realpath(resolve(cwd))
  const folder = await childFolder(root, ['.artifacts', 'series', 'show-' + seriesId], false)
  if (!folder) return undefined
  const numbers = (await readdir(folder)).map(name => Number(/^episode-([1-9]\d*)\.json$/u.exec(name)?.[1]))
    .filter(Number.isSafeInteger).sort((a, b) => a - b)
  let latest: StoredEpisode | undefined
  for (const episode of numbers) {
    const value = await readEpisode(folder, { seriesId, episode })
    if (!value) continue
    if (!value.published || requiresNativeAudio(value.draft)) return view(root, value)
    latest = value
  }
  return latest ? view(root, latest) : undefined
}

/** Read the authored universe at a story clock and separate audience cursor.
 * @param cwd - Authorized workspace.
 * @param seriesId - Stable project slug.
 * @param query - Narrative and presentation clocks.
 * @returns Scoped planned history, never a canon certificate.
 */
export async function readSeriesStoryHistory(cwd:string,seriesId:string,query:HistoricalStoryQuery){
  validateKey({ seriesId,episode:1 })
  const root=await realpath(resolve(cwd))
  const folder=await childFolder(root,['.artifacts','series','show-'+seriesId],false)
  return folder===undefined?undefined:await readHistoricalStoryPlan(folder,seriesId,query)
}

/**
 * Read one episode's saved progress, without creating files or renting the GPU.
 * @param cwd - Authorized workspace.
 * @param key - Stable series slug and episode number.
 * @returns Verified progress or no saved episode.
 */
export async function readStoredEpisodeStatus(cwd: string, key: EpisodeKey): Promise<EpisodeStatus | undefined> {
  validateKey(key)
  const root = await realpath(resolve(cwd))
  const folder = await childFolder(root, ['.artifacts', 'series', 'show-' + key.seriesId], false)
  if (folder === undefined) return undefined
  const value = await readEpisode(folder, key)
  return value === undefined ? undefined : await view(root, value)
}

function episodePlanIdentity(value: StoredEpisode,references?:readonly { name:string;png:Buffer }[]): string {
  return createHash('sha256').update(JSON.stringify({
    version:value.version,seriesId:value.seriesId,episode:value.episode,draft:value.draft,cast:value.cast,artifact:value.artifact,
    references:references?.map(r=>({ name:r.name,sha:createHash('sha256').update(r.png).digest('hex') }))??[],
  })).digest('hex')
}

/** Read the exact saved plan identity and current verified ledger checkpoint.
 * @param cwd - Authorized workspace.
 * @param key - Existing series and episode.
 * @returns Immutable plan identity and current ledger status, or absent.
 */
export async function readStoredEpisodeCheckpoint(cwd:string,key:EpisodeKey):Promise<{ planSha:string;status:EpisodeStatus }|undefined>{
  validateKey(key)
  const root=await realpath(resolve(cwd))
  const folder=await childFolder(root,['.artifacts','series','show-'+key.seriesId],false)
  if(!folder)return undefined
  const value=await readEpisode(folder,key)
  if(!value)return undefined
  const references=await namedReferences(root,key.seriesId,value.draft.characters)
  return { planSha:episodePlanIdentity(value,references),status:await view(root,value) }
}

/**
 * Save a complete episode plan once and continue it in bounded render calls.
 * @param cwd - Authorized workspace.
 * @param key - Stable series slug and episode number.
 * @param input - Initial draft, identical re-submission, or undefined to resume.
 * @param signal - Cancellation signal for the current call.
 * @param render - Existing GPU-managed MiniMax render entry point.
 * @param options - Continue on persisted progress without requiring another chat turn.
 * @returns Persisted progress, or the same workspace artifact on repeated completion.
 */
export async function advanceStoredEpisode(
  cwd: string, key: EpisodeKey, input: EpisodeDraft | undefined, signal: AbortSignal, render: Render,
  options: {
    finish?: boolean
    legacyAudio?: NativeVideoAudio
    repairShots?: unknown
    singularity?: boolean
    /** Soft admission budget; an already dispatched shot may finish and persist. */
    leaseBudgetMs?: number
    /** Host/test clock, never a model-provided tool argument. */
    monotonicNow?: () => number
    /** Host-owned queue pin; never a model-supplied revision. */
    expectedPlanSha?: string
  } = {},
): Promise<EpisodeStatus> {
  validateKey(key)
  signal.throwIfAborted()
  const { leaseBudgetMs, monotonicNow = () => performance.now() } = options
  if (leaseBudgetMs !== undefined && (!Number.isSafeInteger(leaseBudgetMs) || leaseBudgetMs <= 0)) {
    throw Error('Presupuesto de render inválido.')
  }
  if(options.expectedPlanSha!==undefined&&(!/^[a-f0-9]{64}$/u.test(options.expectedPlanSha)
    ||input!==undefined||options.repairShots!==undefined||options.legacyAudio!==undefined)){
    throw Error('La cola requiere el plan exacto guardado, sin reemplazos.')
  }
  const checked = input === undefined ? undefined : checkDraft(input)
  const legacyAudio = parseNativeVideoAudio(options.legacyAudio)
  if (legacyAudio !== undefined && checked !== undefined) {
    throw Error('La actualización de audio nativo solo se usa al reanudar un episodio guardado.')
  }
  if (checked !== undefined && requiresNativeAudio(checked)) {
    throw Error('El diálogo requiere la configuración de audio nativo.')
  }
  const repair = options.repairShots
  if (repair !== undefined && (checked !== undefined || legacyAudio !== undefined)) {
    throw Error('Usa repairShots solo al reanudar, sin reemplazar el reparto ni el audio nativo.')
  }
  const singularity = options.singularity === true
  const preflight = checked === undefined ? undefined
    : (singularity ? singularityShotPlanIssue(checked.durationSeconds, checked.scenes.length) : undefined)
      ?? shotPlanIssue(checked)
  if (preflight !== undefined) throw Error(preflight)
  const root = await realpath(resolve(cwd))
  const parts = ['.artifacts', 'series', 'show-' + key.seriesId]
  const identity = join(root, ...parts, String(key.episode))
  const lock = process.platform === 'win32' ? identity.toLowerCase() : identity
  if (episodeLocks.has(lock)) throw Error('Este episodio ya se está generando.')
  episodeLocks.add(lock)
  try {
    const folder = await childFolder(root, parts, checked !== undefined)
    if (folder === undefined) throw Error('No hay plan guardado para este episodio.')
    let value = await readEpisode(folder, key)
    // Recover an interrupted JSON-to-index projection only on the authorized
    // advance path. Status queries remain read-only and never create a Bible.
    if (value !== undefined) await recordStoryCheckpoint(folder, value)
    let references
    let artReferences:SeriesArtReference[]|undefined
    if (value === undefined) {
      if (checked === undefined) throw Error('No hay plan guardado para este episodio.')
      references = await namedReferences(root, key.seriesId, checked.characters)
      artReferences=await resolveSeriesArtReferences(root,checked.visualAssets)
      if(checked.musicPlan)await pinEpisodeMusic(root,key.seriesId,key.episode,checked.musicPlan.season,checked.musicPlan.identity,signal)
      const seeded = await prepareEpisode(root, {
        ...key, cast: input?.cast, imagePrompt: checked.imagePrompt, videoPrompt: checked.videoPrompt,
      })
      if (seeded.series === undefined) throw Error('No se pudo asociar el reparto.')
      value = {
        ...key, version: 1, draft: checked, cast: seeded.series.cast, completed: 0,
        artifact: 'minimax-h3-' + randomUUID() + '.mp4', published: false,
        ...(checked.musicPlan?{ musicStatus:{ status:'pinned' as const,identity:checked.musicPlan.identity,season:checked.musicPlan.season } }:{}),
      }
      await writeEpisode(folder, value)
    } else if (checked !== undefined && (JSON.stringify(checked) !== JSON.stringify(value.draft)
      || (input?.cast !== undefined && input.cast !== value.cast))) throw Error('Este episodio ya tiene otro plan guardado.')
    if (repair !== undefined) {
      const draft = repairShotDraft(value, repair, singularity)
      signal.throwIfAborted()
      value = { ...value, draft, artifact: 'minimax-h3-' + randomUUID() + '.mp4' }
      await writeEpisode(folder, value)
    }
    if (requiresNativeAudio(value.draft)) {
      if (legacyAudio === undefined) {
        throw Error('Este episodio usa un plan antiguo sin audio nativo. Reanuda con nativeAudio para verificar el diálogo.')
      }
      // Old shots were not verified. Put the corrected draft in a distinct
      // production and artifact identity without deleting the original files.
      signal.throwIfAborted()
      value = {
        ...value, draft: { ...value.draft, nativeAudio: legacyAudio }, completed: 0, published: false,
        artifact: 'minimax-h3-' + randomUUID() + '.mp4',
      }
      await writeEpisode(folder, value)
    } else if (legacyAudio !== undefined) {
      throw Error('El episodio ya tiene audio nativo o no contiene diálogo; reanuda sin nativeAudio.')
    }
    if (singularity && checked === undefined && repair === undefined && legacyAudio === undefined
      && !value.published && value.completed === 0
      && singularityShotPlanIssue(value.draft.durationSeconds, value.draft.scenes.length) !== undefined) {
      if(options.expectedPlanSha!==undefined)throw Error('La cola requiere una revisión explícita del plan incompatible.')
      const draft = reframeSingularityDraft(value)
      signal.throwIfAborted()
      value = { ...value, draft, artifact: 'minimax-h3-' + randomUUID() + '.mp4' }
      await writeEpisode(folder, value)
    }
    const total = value.draft.scenes.length
    if (value.published) return await view(root, value)
    const blocked = (singularity ? singularityShotPlanIssue(value.draft.durationSeconds, total) : undefined)
      ?? shotPlanIssue(value.draft)
    if (blocked) throw Error(blocked + (value.completed === 0
      ? ' Reanuda el mismo episodio con resume=true, seriesId=' + key.seriesId + ', episode=' + key.episode
        + ' y repairShots={scenes, dialogue}. No vuelvas a crear la serie.'
      : ' Conserva las tomas verificadas; no reemplaces el plan guardado.'))
    const brief = parseVideoBrief({
      imagePrompt: value.cast + '\n' + value.draft.imagePrompt,
      videoPrompt: value.cast + '\n' + value.draft.videoPrompt,
    })
    references ??= await namedReferences(root, key.seriesId, value.draft.characters)
    artReferences??=await resolveSeriesArtReferences(root,value.draft.visualAssets)
    const { characters: _characters, storyDraft: _storyDraft, visualAssets:_visualAssets,
      musicPlan:_musicPlan, ...renderDraft } = value.draft
    const job = {
      ...renderDraft, ...brief, workspace: root,
      ...(references === undefined ? {} : { characterReferences: references }),
      ...(value.draft.characters?.some(name=>name.startsWith('@universal::'))?{ universalCast:true as const }:{}),
      ...(artReferences===undefined?{}:{ artReferences }),
      series: { id: key.seriesId, episode: key.episode, cast: value.cast },
    }
    // The first shot always starts. Yield only between verified checkpoints,
    // never abort a good take just because this tool lease is almost spent.
    const deadline = options.finish && leaseBudgetMs !== undefined ? monotonicNow() + leaseBudgetMs : undefined
    do {
      const revisionSha=storyCheckpointRevisionSha(value)
      const result = await renderEpisodeStep(render, { ...job,storyCheckpoint:{ revisionSha,completed:value.completed } },
        signal, options.finish === true, value.completed, total)
      signal.throwIfAborted()
      const source = Buffer.isBuffer(result) ? result : result.master
      if (!Buffer.isBuffer(result) && result.storyEvidence !== undefined) {
        if (!Number.isSafeInteger(result.completed)||result.completed<value.completed||result.completed>total||result.total!==total)
          throw Error('Progreso de evidencia narrativa inválido.')
        await recordAcceptedStoryEvidence(folder,key.seriesId,key.episode,revisionSha,result.completed,result.storyEvidence)
      }
      if (source !== undefined) {
        await publish(root, value, source, signal)
        const warning = Buffer.isBuffer(result) ? undefined : result.finishWarning
        value = { ...value, published: true, completed: total,
          ...(validFinishWarning(warning) ? { finishWarning: warning } : {}),
        }
        const music:EpisodeMusicPlan|undefined=value.draft.musicPlan
        if(music){
          const base:{ identity:EpisodeMusicPlan['identity']; season:number }={ identity:music.identity,season:music.season }
          value={ ...value,musicStatus:{ ...base,status:'pending-evidence',
            reason:'Montaje nativo conservado; faltan evidencias audiovisuales independientes.' } }
          await writeEpisode(folder,value)
          if(!Buffer.isBuffer(result)&&result.musicWitness?.frames===value.draft.durationSeconds*24){
            try{
              const published=join(root,'.artifacts','generated-videos',value.artifact)
              const info=await lstat(published)
              if(!info.isFile()||info.isSymbolicLink()||info.size>128*1024*1024)throw Error('Unsafe native master.')
              await stageNativeEpisodeMusic(root,key.seriesId,key.episode,music,await readFile(published,{ signal }),
                value.draft.dialogue??[],result.musicWitness,signal)
              value={ ...value,musicStatus:{ ...base,status:'pending-mixer',
                reason:'Musica aprobada preparada; falta calificar el mezclador local.' } }
            }catch{signal.throwIfAborted()}
          }
        }
      } else {
        if (Buffer.isBuffer(result) || result.total !== total || !Number.isSafeInteger(result.completed)
          || result.completed < value.completed || result.completed >= total
          || (options.finish && result.completed === value.completed)) {
          throw Error('MiniMax no avanzó en la toma ' + (value.completed + 1) + '/' + total + ': progreso inválido.')
        }
        value = { ...value, completed: result.completed }
      }
      await writeEpisode(folder, value)
      signal.throwIfAborted()
      if (!value.published && deadline !== undefined && monotonicNow() >= deadline) {
        return { ...await view(root, value), leaseYielded: true }
      }
    } while (options.finish && !value.published)
    return await view(root, value)
  } finally {
    episodeLocks.delete(lock)
  }
}
