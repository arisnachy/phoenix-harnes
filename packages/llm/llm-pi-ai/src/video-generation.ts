import { normalizeH3ProductionText } from '@phoenix-ai/dsh-llm'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { basename, dirname, join, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { open, copyFile, readFile, lstat, mkdir, realpath, writeFile } from 'node:fs/promises'
import { resolveDshHome } from '@phoenix-ai/dsh-home-paths'

export function parseVideoBrief(value: unknown): { imagePrompt: string; videoPrompt: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Falta el guion del video.')
  const args = value as Record<string, unknown>
  if (Object.keys(args).some(k => k !== 'imagePrompt' && k !== 'videoPrompt')) throw new Error('Argumento de video no admitido.')
  function prompt(field: 'imagePrompt' | 'videoPrompt'): string {
    const value=args[field]
    const label=field==='imagePrompt'?'Imagen de referencia (imagePrompt)':'Guion de video (videoPrompt)'
    if(value===undefined)throw Error(label+': falta el campo obligatorio.')
    if(typeof value!=='string')throw Error(label+': debe ser texto.')
    if(value.includes('\0'))throw Error(label+': contiene un carácter nulo no permitido.')
    if(!value.trim())throw Error(label+': está vacío.')
    if(value.trim().length<3)throw Error(label+': mínimo 3 caracteres de texto.')
    if(value.length>2500)throw Error(label+': contiene '+value.length+' caracteres; máximo 2500.')
    return value.trim()
  }
  return { imagePrompt: prompt('imagePrompt'), videoPrompt: prompt('videoPrompt') }
}

export function isVideoMp4(bytes: Buffer): boolean {
  return bytes.length >= 12 && bytes.readUInt32BE(0) >= 12 && bytes.readUInt32BE(0) <= bytes.length
    && bytes.toString('ascii', 4, 8) === 'ftyp'
}

/** Record only a generated result in the Host's private receipt registry. */
export async function recordWorkspaceVideoReceipt(path:string,spokenLanguage?:string):Promise<void>{
  const actual=await realpath(path),filename=basename(actual),folder=dirname(actual)
  if(!/^minimax-h3-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.mp4$/iu.test(filename)||basename(folder)!=='generated-videos'||basename(dirname(folder))!=='.artifacts')throw Error('Ruta de resultado de video no valida.')
  const info=await lstat(actual)
  if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||info.size<128||info.size>64*1024*1024)return
  const data=await readFile(actual)
  if(!isVideoMp4(data)||data.length!==info.size)throw Error('El resultado no es un MP4 registrado valido.')
  const home=resolveDshHome();await mkdir(home,{ recursive:true })
  const registry=join(await realpath(home),'generated-media-receipts')
  await mkdir(registry).catch((error:unknown)=>{if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error})
  const dir=await lstat(registry)
  if(!dir.isDirectory()||dir.isSymbolicLink()||(await realpath(registry)).toLowerCase()!==registry.toLowerCase())throw Error('Registro de medios no seguro.')
  const sha256=createHash('sha256').update(data).digest('hex')
  const language=typeof spokenLanguage==='string'&&/^[A-Za-z][A-Za-z -]{1,30}[A-Za-z]$/u.test(spokenLanguage.trim())
    ?spokenLanguage.trim():undefined
  const receipt=JSON.stringify({ kind:'phoenix-generated-video-v1',path:actual,bytes:data.length,sha256,...(language?{ spokenLanguage:language }:{}) })
  await writeFile(join(registry,filename+'.json'),receipt,{ flag:'wx' })
}
/** Attach planned spoken language to an older, already hash-bound output.
 * Never overwrite the original media receipt, authorize another path or imply actual speech. */
export async function recordWorkspaceVideoLanguage(path:string,spokenLanguage:string|undefined):Promise<void>{
  if(!spokenLanguage||!/^[A-Za-z][A-Za-z -]{1,30}[A-Za-z]$/u.test(spokenLanguage.trim()))return
  try{
    const actual=await realpath(path),filename=basename(actual),folder=dirname(actual)
    if(!/^minimax-h3-[0-9a-f-]{36}\.mp4$/iu.test(filename)||basename(folder)!=='generated-videos'||basename(dirname(folder))!=='.artifacts')return
    const registry=join(await realpath(resolveDshHome()),'generated-media-receipts')
    const dir=await lstat(registry),file=join(registry,filename+'.json'),info=await lstat(file)
    if(!dir.isDirectory()||dir.isSymbolicLink()||(await realpath(registry)).toLowerCase()!==registry.toLowerCase()
      ||!info.isFile()||info.isSymbolicLink()||info.nlink!==1||info.size>4096)return
    const receipt=JSON.parse(await readFile(file,'utf8')) as { kind?:string;path?:string;bytes?:number;sha256?:string;spokenLanguage?:string }
    const videoInfo=await lstat(actual)
    if(!videoInfo.isFile()||videoInfo.isSymbolicLink()||videoInfo.nlink!==1
      ||videoInfo.size>64*1024*1024||videoInfo.size!==receipt.bytes)return
    const data=await readFile(actual)
    if(receipt.kind!=='phoenix-generated-video-v1'||receipt.path!==actual||receipt.bytes!==data.length||data.length>64*1024*1024
      ||receipt.sha256!==createHash('sha256').update(data).digest('hex')||receipt.spokenLanguage)return
    await writeFile(join(registry,filename+'.language.json'),JSON.stringify({
      kind:'phoenix-generated-video-language-v1',path:actual,sha256:receipt.sha256,spokenLanguage:spokenLanguage.trim(),
    }),{ flag:'wx' })
  }catch{ /* A missing or conflicting sidecar never prevents a verified review. */ }
}
export async function saveWorkspaceVideo(cwd: string, data: Buffer | string, spokenLanguage?:string): Promise<string> {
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
    await recordWorkspaceVideoReceipt(path,spokenLanguage)
    return path
  }
  await writeFile(path, data, { flag: 'wx' })
  await recordWorkspaceVideoReceipt(path,spokenLanguage)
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
  shotAudio?: readonly { soundscape: string; music: string }[]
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
    || Object.keys(value).some(key => !['language', 'voice', 'soundscape', 'music', 'speakerAppearance', 'shotAudio'].includes(key))) throw bad()
  const { language, voice, soundscape, music, speakerAppearance, shotAudio } = value as Record<string, unknown>
  const text = (input: unknown, max: number): string => {
    if (typeof input !== 'string' || !input.trim() || input.length > max || (/[<>]/u.test(input) || [...input].some(char => char.charCodeAt(0) < 32))) throw bad()
    return input.trim()
  }
  if (typeof language !== 'string' || !/^[A-Za-z][A-Za-z -]{1,30}[A-Za-z]$/u.test(language.trim())) throw bad()
  let scoped: NativeVideoAudio['shotAudio']
  if (shotAudio !== undefined) {
    if (!Array.isArray(shotAudio) || !shotAudio.length || shotAudio.length > 240) throw bad()
    scoped = shotAudio.map((entry:unknown) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)
        || Object.keys(entry).some(key => key!=='soundscape' && key!=='music')) throw bad()
      const { soundscape: ambience, music: score } = entry as Record<string,unknown>
      return { soundscape:text(ambience,240), music:text(score,240) }
    })
  }
  const appearance = H3_SPEAKER_APPEARANCES.find(candidate => candidate === speakerAppearance)
  if (speakerAppearance !== undefined && appearance === undefined) throw bad()
  return {
    language: language.trim(), voice: text(voice, 160), soundscape: text(soundscape, 240), music: text(music, 240),
    ...(scoped === undefined ? {} : { shotAudio: scoped }),
    ...(appearance === undefined ? {} : { speakerAppearance: appearance }),
  }
}

/** Optional strict production directions generated by Phoenix, never a free-form voice list. */
export interface H3ProductionDirections {
  visualStyle?: string
  speakerVoices?: readonly { speaker: string; voice: string; speakerAppearance?: typeof H3_SPEAKER_APPEARANCES[number] }[]
  speechQuality?: 'verified-series'
}

const actingStyles = {
  serious: 'deliberate rhythm, restrained intensity',
  comic: 'playful timing, crisp pauses and expressive pitch changes',
  playful: 'light spontaneous rhythm, bright and curious',
  tender: 'gentle warmth, soft attacks and natural breaths',
  dramatic: 'dynamic phrasing, controlled emotional contrast',
  reserved: 'understated delivery, subtle changes in breath',
} as const

/** Compile new casting notes once. Saved voices return unchanged on replay. */
function castVoice(entry: Record<string, unknown>, visualStyle?: string): string {
  const base = normalizeH3ProductionText(entry.voice, 'voice')
  const { ageYears, speakerAppearance } = entry
  const actingStyle = entry.actingStyle === 'playful-cartoon' ? 'playful' : entry.actingStyle
  if (actingStyle === undefined && ageYears === undefined) return base
  if (actingStyle !== undefined && (typeof actingStyle !== 'string' || !Object.hasOwn(actingStyles, actingStyle))) {
    throw Error('Registro de interpretación desconocido.')
  }
  const child = speakerAppearance === 'girl' || speakerAppearance === 'boy'
  if (ageYears !== undefined && (typeof ageYears !== 'number' || !Number.isSafeInteger(ageYears) || ageYears < 0
    || ageYears > 125 || (speakerAppearance !== undefined && child !== (ageYears < 18)))) {
    throw Error('La edad vocal debe coincidir con la ficha del personaje.')
  }
  const role = typeof speakerAppearance === 'string' ? speakerAppearance.replace('-', ' ') : ''
  const style = actingStyle === undefined ? '' : actingStyles[actingStyle as keyof typeof actingStyles]
  const anime = /\banim[eé]\b|アニメ/iu.test(visualStyle ?? '') ? 'Anime voice acting' : 'Character voice'
  const age = typeof ageYears === 'number' ? 'sounding age ' + ageYears : ''
  const notes = [anime, role, age, style].filter(Boolean).join(', ')
  return normalizeH3ProductionText(base + '. ' + notes, 'voice')
}

export function parseH3ProductionDirections(
  raw: { visualStyle?: unknown; speakerVoices?: unknown; speechQuality?: unknown },
): H3ProductionDirections {
  const visualStyle = raw.visualStyle === undefined ? undefined : normalizeH3ProductionText(raw.visualStyle,'visualStyle')
  if (raw.speechQuality !== undefined && raw.speechQuality !== 'verified-series') throw Error('Calidad de voz inválida.')
  let speakerVoices: H3ProductionDirections['speakerVoices']
  if (raw.speakerVoices !== undefined) {
    if (!Array.isArray(raw.speakerVoices) || raw.speakerVoices.length < 1 || raw.speakerVoices.length > 12) throw Error('Falta el reparto de voces.')
    const names = new Set<string>()
    speakerVoices = raw.speakerVoices.map((entry: unknown) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)
        || Object.keys(entry).some(k => !['speaker', 'voice', 'speakerAppearance', 'ageYears', 'actingStyle'].includes(k))) throw Error('Ficha de voz inválida.')
      const { speaker, speakerAppearance } = entry as Record<string, unknown>
      const name = normalizeH3ProductionText(speaker,'speaker')
      const normalized = name.normalize('NFKC').toLowerCase()
      if (names.has(normalized)) throw Error('Ficha de voz duplicada.')
      names.add(normalized)
      const appearance = H3_SPEAKER_APPEARANCES.find(value => value === speakerAppearance)
      if (speakerAppearance !== undefined && appearance === undefined) throw Error('Apariencia de hablante inválida.')
      return { speaker: name, voice: castVoice(entry as Record<string, unknown>, visualStyle),
        ...(appearance === undefined ? {} : { speakerAppearance: appearance }) }
    })
  }
  if (raw.speechQuality === 'verified-series' && (!visualStyle || !speakerVoices)) throw Error('La serie verificada requiere estilo y voces individuales.')
  return { ...(visualStyle === undefined ? {} : { visualStyle }), ...(speakerVoices === undefined ? {} : { speakerVoices }),
    ...(raw.speechQuality === undefined ? {} : { speechQuality: raw.speechQuality }) }
}
/** Natural closure is preferred for non-exact productions. Explicit user clocks
 * prevail; a deliberate flexible-closure request permits the final native handle. */
export function preferNaturalH3Ending(request:string,mode:unknown):boolean{
  if(mode!==undefined&&mode!=='natural'&&mode!=='exact')throw Error('Política de cierre inválida.')
  const text=request.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  const flexible=new RegExp(String.raw`\b(?:no importa.{0,45}(?:pase|segundos|dure)|puede.{0,35}(?:extender|durar|pasarse)|`
    +String.raw`duracion flexible|allow.{0,35}(?:extra|longer)|flexible duration)\b`,'u').test(text)
  if(flexible&&mode!=='exact')return true
  if(/\b(?:exactamente|exact[oa]s?|exactly|precisely|estrictamente|sin exceder|no mas de|no longer than)\b/u.test(text))return false
  return mode==='natural'||(mode===undefined&&!!text.trim())
}

const DIALOGUE_SCRIPT_LEAK_RE = new RegExp(
  String.raw`\[(?:speaker|cast|anchor|cut|scene\s+change|delivery|shot|stage)\b[^\]]*\]|`
    + String.raw`<(?:Picture|Video|Audio|Subject|d)\b[^>]*>|`
    + String.raw`\b(?:Voice|Acting|Prompt|Camera|Lighting|Soundscape|Music|Subject|Picture)\s*:`,
  'iu',
)

/** Strip pure parenthetical/bracketed stage directions so MiniMax never vocalizes script cues. */
export function sanitizeH3DialogueLine(line: string): string {
  const cleaned = line
    .replace(/\((?:susurrando|en voz baja|riendo|ri[eé]ndose|llorando|gritando|pausa|whispering|laughing|crying|sighing|smiling|softly|angrily|sadly)[^)]*\)/giu, ' ')
    .replace(/\*[^*]{1,60}\*/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  return cleaned
}

/** Reject unmistakable English clauses declared as Spanish before a new render.
 * This is a conservative language-consistency guard, not a general language detector:
 * names, brief ambiguous interjections and Spanish code-switching are preserved. */
export function assertH3DialogueLanguage(audio:NativeVideoAudio|undefined,lines:readonly string[],field='Toma'):void {
  const issues:string[]=[]
  for(const [index,line] of lines.entries()){
    if(!line.trim())continue
    if(DIALOGUE_SCRIPT_LEAK_RE.test(line)){
      issues.push(`${field} ${index+1}: dialogue contiene instrucciones internas o etiquetas del guion. Escribe únicamente lo que pronuncia el personaje.`)
      continue
    }
  }
  if(!audio||!/(?:^|\b)(?:spanish|español|espanol)(?:\b|$)/iu.test(audio.language)){
    if(issues.length)throw Error('Replanifica antes de generar. '+issues.join(' '))
    return
  }
  for(const [index,line] of lines.entries()){
    const text=line.normalize('NFKC').toLowerCase().replace(/[’‘]/gu,"'")
    if(!text.trim())continue
    const spanishWords=new RegExp(String.raw`\b(?:el|la|los|las|del|de|que|para|por|con|porque|se|me|te|nos|mi|tu|su|ya|`
      +String.raw`usted|ustedes|yo|ella|pero|esto|eso|vamos|aquí|allá|ahora)\b`,'gu')
    const spanish=new Set(text.match(spanishWords)??[])
    const englishClause=new RegExp(String.raw`\b(?:i (?:am|was|were|will|can|could|just|have|had|need|want|know|think|`
      +String.raw`love|feel|don't|didn't|can't|won't)|(?:you|we|they) (?:are|were|will|can|have|need|want|know|think|`
      +String.raw`don't|can't)|(?:he|she|it) (?:is|was|will|can|has|had|doesn't)|(?:has|have|had) (?:nothing|something|`
      +String.raw`anything|to|been)|(?:i'm|i've|i'll|you're|we're|they're|it's|that's|what's|there's)\s+[a-z]+|`
      +String.raw`thank you|good morning|good night|get out|come here|let's go)\b`,'u').test(text)
    if(spanish.size<2&&(englishClause||/^(?:hello|goodbye|thanks)[.!?…\s]*$/u.test(text)))
      issues.push(`${field} ${index+1}: dialogue contradice el idioma español declarado. Conserva la intención y escribe la frase literal en español; no cambies el idioma ni las tomas.`)
  }
  if(issues.length)throw Error('Replanifica antes de generar. '+issues.join(' '))
}
/** Default new Spanish productions to Latin American pronunciation. The language
 * marker stays Spanish; acoustic direction lives only in each voice card.
 * Do not rewrite saved episodes or explicit regional requests. */
export function applyH3SpanishVoiceDefault(audio:NativeVideoAudio|undefined,production:H3ProductionDirections,
  humanRequest:string):{ nativeAudio:NativeVideoAudio|undefined;production:H3ProductionDirections }{
  const norm=(v:string)=>v.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  if(!audio)return { nativeAudio:audio,production }
  const requested=norm(humanRequest)
  const explicitSpanish=/\b(?:en|in)\s+(?:espanol|spanish|castellano)\b/u.test(requested)
    &&!/\b(?:no|sin|not|without)\s+(?:en|in)\s+(?:espanol|spanish|castellano)\b/u.test(requested)
    &&!/\b(?:bilingue|bilingual|multilingue|multilingual|ingles|english|frances|french|portugues|portuguese)\b/u.test(requested)
  const spanishLanguage=/\b(?:spanish|espanol|castellano)\b/u.test(norm(audio.language))
  if(explicitSpanish&&!spanishLanguage)throw Error('Replanifica antes de generar: el idioma del audio debe ser español, como indicó el usuario. No traduzcas el diálogo a inglés.')
  if(!spanishLanguage)return { nativeAudio:audio,production }
  const latin=new RegExp(String.raw`\b(?:latin[- ]american|latinoamerican[oa]?|latam|dominican[oa]?|mexican[oa]?|colombian[oa]?|`
    +String.raw`argentin[oa]?|caribbean|cariben[oa]?|puerto rican|chilean|peruvian|venezuelan|cuban[oa]?)\b`,'u')
  const iberian=/\b(?:castilian|peninsular|iberian|spain|espana|european spanish)\b/u
  const user=norm(humanRequest)
  const iberianVoice=new RegExp(String.raw`\b(?:acento|voz|espanol|accent|voice|spanish)\s+(?:de\s+|from\s+)?`
    +String.raw`(?:espana|spain|peninsular|castilian|iberian)\b`,'u')
  const explicitIberian=!latin.test(user)&&iberianVoice.test(user)
    &&!/\b(?:no|sin|evita|excepto|not|avoid|without)\b[^.!?]{0,35}\b(?:espana|spain|peninsular|castilian|iberian)\b/u.test(user)
  const qualify=(voice:string,max:number)=>{
    const v=norm(voice)
    if(explicitIberian)return voice
    if(iberian.test(v))throw Error('La voz del guion debe usar acento español latinoamericano, no peninsular, salvo petición expresa.')
    if(latin.test(v))return voice
    const qualified=voice+'; natural Latin American Spanish accent'
    if(qualified.length>max)throw Error('Acorta la ficha de voz manteniendo el timbre y acento latinoamericano.')
    return qualified
  }
  return { nativeAudio:{ ...audio,language:'Spanish',voice:qualify(audio.voice,160) },
    production:{ ...production,...(production.speakerVoices?{
      speakerVoices:production.speakerVoices.map(card=>({ ...card,voice:qualify(card.voice,480) })),
    }:{}) } }
}

/** Read only MP4 box headers and track handlers, including extended sizes. No playback claims. */
export async function inspectVideoTracks(path: string): Promise<{ bytes: number; audio: boolean }> {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    const header = Buffer.alloc(16)
    let remaining = 8192
    let video = false
    let audio = false
    let media = false
    const invalid = () => new Error('MP4 incompleto o sin pista de video verificable. Comprueba el montaje antes de reintentar.')
    async function scan(start: number, end: number, depth: number): Promise<void> {
      let pos = start
      while (pos < end) {
        if (--remaining < 0 || end - pos < 8) throw invalid()
        const length = Math.min(16, end - pos)
        if ((await file.read(header, 0, length, pos)).bytesRead !== length) throw invalid()
        const kind = header.toString('latin1', 4, 8)
        const small = header.readUInt32BE()
        const offset = small === 1 ? 16 : 8
        if (length < offset || (pos === 0 && kind !== 'ftyp')) throw invalid()
        const span = small === 1 ? Number(header.readBigUInt64BE(8)) : small || end - pos
        if (!Number.isSafeInteger(span) || span < offset || span > end - pos) throw invalid()
        if (depth === 0 && kind === 'mdat' && span > offset) media = true
        if (kind === ['moov', 'trak', 'mdia'][depth]) await scan(pos + offset, pos + span, depth + 1)
        if (depth === 3 && kind === 'hdlr') {
          if (span < offset + 12 || (await file.read(header, 0, 4, pos + offset + 8)).bytesRead !== 4) throw invalid()
          const type = header.toString('latin1', 0, 4)
          video ||= type === 'vide'
          audio ||= type === 'soun'
        }
        pos += span
      }
    }
    await scan(0, size, 0)
    if (!media || !video) throw invalid()
    return { bytes: size, audio }
  } finally {
    await file.close()
  }
}

const runDecoder = promisify(execFile)

/** Sample the first five seconds locally. A decoder outage must never trigger another render. */
export async function sampleVideo(path: string, audio: boolean, signal: AbortSignal): Promise<string> {
  const options = { windowsHide: true, signal, timeout: 8000, maxBuffer: 131072, encoding: 'utf8' as const }
  try {
    let decoder = process.env.PHOENIX_VIDEO_FFMPEG?.trim() || 'ffmpeg'
    if (decoder === 'ffmpeg') {
      try {
        await runDecoder(decoder, ['-version'], options)
      } catch {
        signal.throwIfAborted()
        const found = await runDecoder('uv', ['run', '--offline', '--no-project', '--with', 'imageio-ffmpeg',
          'python', '-I', '-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'], options)
        decoder = found.stdout.trim()
      }
    }
    const { stdout, stderr } = await runDecoder(decoder, [
      '-nostdin', '-hide_banner', '-xerror', '-nostats', '-progress', 'pipe:1',
      '-protocol_whitelist', 'file', '-threads', '2', '-f', 'mov', '-i', path, '-t', '5',
      '-map', '0:v:0', ...(audio ? ['-map', '0:a:0', '-af', 'volumedetect'] : []), '-f', 'null', '-',
    ], options)
    const frames = Number([...stdout.matchAll(/^frame=\s*(\d+)/gmu)].at(-1)?.[1])
    if (!(frames > 0)) return 'No se pudieron verificar fotogramas en la muestra.'
    const peak = /max_volume:\s*(-?[\d.]+) dB/u.exec(stderr)?.[1]
    const sound = !audio ? '' : Number(peak) > -91
      ? ' Hay señal de audio en la muestra.' : ' Sin señal de audio confirmada en la muestra.'
    return 'Inicio decodificado (hasta 5 s): ' + frames + ' fotogramas.' + sound
  } catch {
    signal.throwIfAborted()
    return 'Decodificación sin confirmar. Conserva el archivo y revisa el reproductor antes de regenerar.'
  }
}
