import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'

function requireDefined<T>(value:T|undefined|null):T {
  if(value===undefined||value===null)throw Error('Missing required H3 state.')
  return value
}


export interface H3ReviewTimeline {
  readonly ordinal: number
  readonly previousScene?: string | undefined
  readonly previousObservation?: string
  readonly futureScenes: readonly string[]
  readonly visualStyle?: string | undefined
  readonly visibleCast?:readonly string[]
  readonly openingAnchor?:string
}
interface VisualReference { readonly label: string; readonly png: Buffer; readonly sha: string; readonly groupMembers?: readonly string[] }
export interface VisualInput {
  readonly candidateSha: string
  readonly storyBoard: string
  readonly timeline?: H3ReviewTimeline
  readonly references: readonly VisualReference[]
  readonly rawFrames: number
  readonly trimHead: number
  readonly trimTail: number
  readonly sampleOrdinals?: readonly number[]
  readonly recheckUnclearNarrative?: true
  readonly boundaryFrame?: number
  readonly visualOnly?: boolean
  readonly speechExpected?: boolean
  /** Host independently verified ASR timing; canonical individual portrait is not yet established. */
  readonly speechIdentityPending?: true
  readonly speech?: { readonly speaker: string; readonly startFrame: number; readonly endFrame: number }
}
export interface VisualFrame { readonly frame: number; readonly png: Buffer }
const mouthObservations=['open','closed','other-open','other-closed','unclear'] as const
type MouthObservation=typeof mouthObservations[number]
interface MouthSampleState {
  readonly frame:number
  readonly observation:MouthObservation
  readonly otherSpeaker?:string
}
export interface Evidence {
  readonly check: 'cast' | 'props' | 'style' | 'continuity' | 'mouth' | 'narrative'
  readonly decision: 'match' | 'mismatch' | 'unclear'
  readonly frames: readonly number[]
  readonly reason: string
  readonly speaker?: string
  readonly mouthStates?:readonly MouthSampleState[]
}
// Only Host-generated, bounded public diagnostics cross this boundary, never backend error bodies.
export class H3LocalVisionFailure extends Error {
  readonly publicReason: string
  constructor(publicReason: string) {
    super(publicReason)
    this.publicReason = publicReason
  }
}

const instructions = 'Compara las referencias aprobadas y el storyboard con los fotogramas numerados del candidato. '
  + 'Devuelve solo JSON {findings:[{check,decision,frames,reason}]}; check: cast, props, style, continuity, y mouth solo si habla. '
  + 'decision: match, mismatch o unclear. Cita números de fotograma reales. Para props y continuidad compara inicio y final: '
  + 'geometría, orientación, posición, estado, colores e iluminación. Si algo no se distingue, usa unclear. '
  + 'En mouth describe cambios objetivos de boca e identidad dentro del intervalo ASR. No verifiques sincronización ni palabras. Nunca apruebes la toma.'
interface VisualDeps {
  readonly waitForMediaRestore: (signal: AbortSignal) => Promise<boolean>
  readonly localVisionAvailable: () => Promise<boolean>
  readonly extract: (frames: readonly number[], signal: AbortSignal) => Promise<readonly VisualFrame[]>
  // The Host must bind the current local-only vision route, not a provider chooser.
  readonly reviewLocal: (request: {
    readonly instructions: string
    readonly storyBoard: string
    readonly timeline?: H3ReviewTimeline
    readonly references: readonly VisualReference[]
    readonly frames: readonly VisualFrame[]
    readonly boundaryFrame?: number
    readonly visualOnly?: boolean
    readonly speechExpected?: boolean
    readonly speech?: VisualInput['speech']
  }, signal: AbortSignal) => Promise<unknown>
}

const sha = /^[a-f0-9]{64}$/u
const pngSignature = '89504e470d0a1a0a'
function png(data: Buffer, limit: number) {
  return Buffer.isBuffer(data) && data.length >= 24 && data.length <= limit && data.toString('hex', 0, 8) === pngSignature
}
/** Timing can be adapted only after the visual evidence is conclusive; ambiguity is not a defect. */
export function h3ConfirmedReviewMismatch(visual: 'consistent-samples' | 'visual-mismatch' | 'not-certified',
  voice: boolean | 'review', lateSpeech: boolean): boolean {
  return visual === 'visual-mismatch' || voice === false || (lateSpeech && visual === 'consistent-samples')
}
const wantedChecks = ['cast', 'props', 'style', 'continuity', 'mouth', 'narrative'] as const
/** Five evenly spaced samples avoid relying on a closed mouth at a phoneme boundary. */
export function h3SpeechSampleFrames(speech: NonNullable<VisualInput['speech']>): number[] {
  return [...new Set([0, .25, .5, .75, 1].map(fraction =>
    speech.startFrame + Math.floor((speech.endFrame - 1 - speech.startFrame) * fraction)))]
}
function framePlan(input: VisualInput) {
  const { rawFrames, trimHead, trimTail, speech } = input
  const end = rawFrames - trimTail - 1
  if (![rawFrames, trimHead, trimTail].every(Number.isSafeInteger)
    || ((rawFrames > 362 && rawFrames!==384 && rawFrames!==396 && rawFrames!==576)
      && !(input.visualOnly===true&&input.boundaryFrame!==undefined&&input.sampleOrdinals&&rawFrames<=10800))
    || trimHead < 0 || trimTail < 0
    || end <= trimHead + 2 || (speech && (!speech.speaker.trim() || speech.speaker.length > 80
      || ![speech.startFrame, speech.endFrame].every(Number.isSafeInteger)
      || speech.startFrame < trimHead || speech.startFrame + 1 >= speech.endFrame || speech.endFrame > end + 1))) {
    return undefined
  }
  if (input.sampleOrdinals) {
    const ordinals = input.sampleOrdinals
    if (speech || ordinals.length < 3 || ordinals.length > 5 || ordinals[0] !== trimHead
      || ordinals.at(-1) !== end || ordinals.some((n, i) => !Number.isSafeInteger(n)
        || n < trimHead || n > end || (i > 0 && n <= requireDefined(ordinals[i - 1])))) return undefined
    return [...ordinals]
  }
  return [...new Set([trimHead, input.timeline ? Math.floor((trimHead + end) / 2) : trimHead + 2, end, ...(speech
    ? h3SpeechSampleFrames(speech) : [])])].sort((a, b) => a - b)
}
/** Evaluate only temporal visual contrast of the actor matching the canonical reference within measured speech.
 * An open mouth alone, or a changing unidentified face, never proves attribution or synchronization. */
export function assessH3MouthSampleStates(raw:unknown,frames:readonly number[],speech:NonNullable<VisualInput['speech']>):Evidence|undefined {
  if(!Array.isArray(raw)||raw.length!==frames.length||frames.length<2
    ||JSON.stringify(frames)!==JSON.stringify(h3SpeechSampleFrames(speech)))return undefined
  const seen=new Set<number>(),states:MouthSampleState[]=[]
  for(const value of raw){
    if(!value||typeof value!=='object'||Object.keys(value).some(k=>!['frame','observation','otherSpeaker'].includes(k))
      ||!Number.isSafeInteger(value.frame)||!frames.includes(value.frame)||seen.has(value.frame)
      ||!mouthObservations.includes(value.observation))return undefined
    const other=value.observation==='other-open'||value.observation==='other-closed'
    if(other&& (typeof value.otherSpeaker!=='string'||!value.otherSpeaker.trim()||value.otherSpeaker.length>80
      ||value.otherSpeaker.trim().normalize('NFKC').toLowerCase()===speech.speaker.normalize('NFKC').toLowerCase().trim()))return undefined
    if(!other&&value.otherSpeaker!==undefined)return undefined
    seen.add(value.frame)
    states.push({ frame:value.frame,observation:value.observation,...(other?{ otherSpeaker:value.otherSpeaker.trim() }:{}) })
  }
  states.sort((a,b)=>a.frame-b.frame)
  const openFrames=states.filter(s=>s.observation==='open').map(s=>s.frame)
  const closedFrames=states.filter(s=>s.observation==='closed').map(s=>s.frame)
  const otherKnown=states.filter(s=>s.observation==='other-open'||s.observation==='other-closed')
  const others=new Set(otherKnown.map(s=>s.otherSpeaker))
  const summary=states.map((s,i)=>String.fromCharCode(65+i)+'='+s.observation).join(', ')
  const base={ check:'mouth' as const,frames:[...frames],mouthStates:states }
  // open/closed are only emitted when expected identity is unambiguous and all others are closed or absent.
  if(openFrames.length&&closedFrames.length&&states.every(s=>s.observation==='open'||s.observation==='closed'))
    return { ...base,decision:'match',speaker:speech.speaker,
      reason:'Contraste visible de boca abierta ('+openFrames.join(', ')+') y cerrada ('+closedFrames.join(', ')
        +') de la identidad esperada; '+summary+'. No certifica sincronía exacta.' }
  if(others.size===1&&!openFrames.length&&states.every(s=>s.observation!=='unclear')
    &&otherKnown.some(s=>s.observation==='other-open')&&otherKnown.some(s=>s.observation==='other-closed')){
    const speaker=otherKnown[0]?.otherSpeaker
    if(speaker)return { ...base,decision:'mismatch',speaker,
      reason:'Contraste visible de un único otro personaje mientras el esperado permanece cerrado o ausente; '+summary+'.' }
  }
  return { ...base,decision:'unclear',reason:'Contraste o identidad insuficiente en ASR: '+summary+'. No se verifica sincronía.' }
}
function asFindings(raw: unknown, frames: readonly number[], speech: VisualInput['speech'],
  timeline?: H3ReviewTimeline, boundary?:number): Evidence[] | undefined {
  if (!raw || typeof raw !== 'object' || Object.keys(raw).length !== 1 || !('findings' in raw)
    || !Array.isArray(raw.findings) || raw.findings.length !== (speech ? 5 : 4) + (timeline ? 1 : 0)) return undefined
  const seen = new Set<string>()
  const findings: Evidence[] = []
  for (const item of raw.findings) {
    if (!item || typeof item !== 'object'
      || Object.keys(item).some(k => !['check', 'decision', 'frames', 'reason', 'speaker', 'mouthStates'].includes(k))
      || ('mouthStates' in item && item.check !== 'mouth')
      || ('speaker' in item && (item.check !== 'mouth' || typeof item.speaker !== 'string' || item.speaker.length > 80))
      || !wantedChecks.includes(item.check) || (item.check === 'mouth' && !speech) || (item.check === 'narrative' && !timeline) || seen.has(item.check)
      || (item.decision !== 'match' && item.decision !== 'mismatch' && item.decision !== 'unclear')
      || typeof item.reason !== 'string' || !item.reason.trim() || item.reason.length > 320
      || !Array.isArray(item.frames) || item.frames.length < 1 || item.frames.length > frames.length
      || item.frames.some((frame: unknown) => typeof frame !== 'number' || !frames.includes(frame))) return undefined
    if ((item.check === 'continuity' || item.check === 'props' || item.check === 'style' || item.check === 'narrative') && item.decision === 'match'
      && (boundary===undefined?(!item.frames.includes(frames[0]) || !item.frames.includes(frames[frames.length - 1]))
        :(!item.frames.includes(boundary-1)||!item.frames.includes(boundary)))) return undefined
    if (item.check === 'mouth' && speech) {
      seen.add(item.check)
      const assessed=assessH3MouthSampleStates(item.mouthStates,item.frames,speech)
      if(assessed?.decision==='unclear'&&item.reason.startsWith('Boca detalle:'))
        findings.push({ ...assessed,reason:(item.reason+' '+assessed.reason).slice(0,500) })
      else findings.push(assessed??{ check:'mouth',decision:'unclear',frames:[...item.frames],
        reason:'Faltan estados objetivos de boca en las muestras reales ASR.' })
      continue
    }
    seen.add(item.check)
    findings.push({
      check: item.check, decision: item.decision, frames: [...item.frames], reason: item.reason,
      ...(typeof item.speaker === 'string' ? { speaker: item.speaker } : {}),
    })
  }
  return findings
}

/**
 * Compare bounded samples after restoring the local vision model. Still
 * frames can assess mouth visibility, not synchronization or an approval.
 * @param input - Trusted accepted-plan state and exact candidate/reference hashes.
 * @param deps - Host-bound local extractor and exact local-only visual model.
 * @param signal - Cancellation for the review.
 * @returns Sample evidence; no result certifies lipsync or authorizes acceptance.
 */
type H3VisualReviewResult =
  | { candidateSha:string;lipSyncVerified:false;status:'not-certified';reason:string }
  | {
    candidateSha:string
    lipSyncVerified:false
    status:'not-certified'|'visual-mismatch'|'consistent-samples'
    frames:number[]
    findings:Evidence[]
    reason?:string
  }
export async function inspectH3CandidateVisual(input: VisualInput, deps: VisualDeps, signal: AbortSignal):Promise<H3VisualReviewResult> {
  const base = { candidateSha: input.candidateSha, lipSyncVerified: false as const }
  const unavailable = (reason: string) => ({ ...base, status: 'not-certified' as const, reason })
  signal.throwIfAborted()
  const frames = framePlan(input)
  const boundary=input.boundaryFrame
  if(boundary!==undefined&&(!Number.isSafeInteger(boundary)||!frames?.includes(boundary-1)||!frames.includes(boundary)))
    return unavailable('Falta el par exacto de fotogramas del empalme.')
  // A repair may carry the validated original/replacement scene, up to 1000
  // characters of correction, and the full style and cast in its opening guide.
  // The review must consume that same content, not discard evidence at a smaller limit.
  if ((input.timeline?.openingAnchor?.length??0)>4400)
    return unavailable('Referencia de apertura supera el limite de revision (4400 caracteres).')
  if (input.storyBoard.length>2800)
    return unavailable('Storyboard supera el limite de revision (2800 caracteres).')
  if ((input.visualOnly && (input.speech || input.speechExpected)) || !sha.test(input.candidateSha) || !frames
    || !input.storyBoard.trim()
    || (input.timeline && (!Number.isSafeInteger(input.timeline.ordinal) || input.timeline.ordinal < 1
      || input.timeline.ordinal > 240 || input.timeline.futureScenes.length > 239
      || input.timeline.futureScenes.some(scene => typeof scene !== 'string' || scene.length > 1600)
      || (input.timeline.previousObservation?.length??0)>4000
      || (input.timeline.previousScene?.length ?? 0) > 2800 || (input.timeline.visualStyle?.length ?? 0) > 1600
      || (input.timeline.visibleCast?.length??0)>2
      || input.timeline.visibleCast?.some(name=>!name.trim()||name.length>80)))
    || input.references.length < 1 || input.references.length > (input.timeline ? 4 : 2) || input.references.some(ref =>
    !ref.label.trim() || ref.label.length > 80 || !png(ref.png, 4 * 1024 * 1024)
      || createHash('sha256').update(ref.png).digest('hex') !== ref.sha)) return unavailable('Plan o referencia incompleta.')
  try {
    if (!await deps.waitForMediaRestore(signal)) return unavailable('MiniMax aún no ha liberado la cesión de GPU.')
    signal.throwIfAborted()
    if (!await deps.localVisionAvailable()) return unavailable('No hay visión local confirmada en el modelo activo.')
    const sampled = await deps.extract(frames, signal)
    if (sampled.length !== frames.length || sampled.some((frame, i) => frame.frame !== frames[i] || !png(frame.png, 300_000))) {
      return unavailable('Faltan fotogramas reales en la ventana retenida.')
    }
    signal.throwIfAborted()
    let findings = asFindings(await deps.reviewLocal({
      instructions: instructions + (input.timeline
        ? ' Añade un hallazgo obligatorio narrative. Inspecciona principio, mitad y final de la toma actual: '
          + 'si una acción, personaje, objeto, movimiento, cambio de estado o revelación reservada para otro plano aparece antes de tiempo, '
          + 'falta una acción obligatoria, se invierte la dirección sin motivación o cambia el lugar/estilo sin un corte previsto, marca mismatch. '
          + 'No confundas un elemento persistente con un evento futuro. Compara el último fotograma anterior si está disponible. '
          + 'Los cambios previstos son válidos. Si la evidencia no basta, usa unclear; no inventes lo que no se ve.' : ''),
      storyBoard: input.storyBoard, references: input.references, frames: sampled,
      ...(input.timeline ? { timeline: input.timeline } : {}),
      ...(input.boundaryFrame!==undefined ? { boundaryFrame:input.boundaryFrame } : {}),
      ...(input.visualOnly ? { visualOnly:true } : {}),
      ...(input.speechExpected ? { speechExpected:true } : {}),
      ...(input.speech ? { speech: input.speech } : {}),
    }, signal), frames, input.speech, input.timeline,boundary)
    signal.throwIfAborted()
    if (!findings) return unavailable('La respuesta visual no incluye evidencia válida de los fotogramas.')
    const missingSpeechBounds=input.speechExpected===true&&!input.speech
    let examinedFrames=frames
    // An unclear action is not a confirmed defect. Re-read the same retained
    // candidate once with two additional chronological samples, never a new render.
    // Keep the original actor, mouth, and speech evidence; do not use image-only
    // evidence to clear a dialogue or identity failure.
    if(input.recheckUnclearNarrative&&input.timeline&&boundary===undefined&&!missingSpeechBounds
      &&findings.some(f=>f.check==='narrative'&&f.decision==='unclear')
      &&findings.every(f=>f.check==='narrative'||f.decision==='match')){
      const end=input.rawFrames-input.trimTail-1
      const ordinals=[...new Set([0,.25,.5,.75,1].map(t=>input.trimHead+Math.floor((end-input.trimHead)*t)))]
      if(ordinals.length===5&&ordinals.some(n=>!frames.includes(n))){
        const { speech:_speech,speechExpected:_expected,speechIdentityPending:_identity,
          recheckUnclearNarrative:_recheck,...visualInput }=input
        const second=await inspectH3CandidateVisual({ ...visualInput,visualOnly:true,sampleOrdinals:ordinals },deps,signal)
        if('findings' in second){
          const narrative=second.findings.find(f=>f.check==='narrative')
          if(narrative&&narrative.decision!=='unclear'&&second.findings.every(f=>f.check==='narrative'||f.decision==='match')){
            findings=findings.map(f=>f.check==='narrative'?narrative:f)
            examinedFrames=[...new Set([...frames,...ordinals])].sort((a,b)=>a-b)
          }
        }
      }
    }
    const status = findings.some(item => item.decision === 'mismatch') ? 'visual-mismatch' as const
      : missingSpeechBounds||findings.some(item => item.decision === 'unclear') ? 'not-certified' as const : 'consistent-samples' as const
    return { ...base, status, frames:examinedFrames, findings, ...(status==='not-certified'?{
      reason:[...(missingSpeechBounds?[input.speechIdentityPending?'Boca: intervalo ASR verificado; falta retrato individual canónico confirmado para identificar al hablante.':'Boca: falta intervalo ASR verificado para el diálogo esperado.']:[]),
        ...findings.filter(f=>f.decision==='unclear').map(f=>(f.check==='mouth'?'Boca':f.check)+': '+f.reason)].join('; ').slice(0,500),
    }:{}) }
  } catch (error) {
    signal.throwIfAborted()
    return unavailable(error instanceof H3LocalVisionFailure ? error.publicReason : 'No se pudo completar la inspección visual local.')
  }
}

const extractScript = String.raw`import av,base64,io,json,sys
path,requested,raw_frames,detail=sys.argv[1:]
wanted=set(json.loads(requested))
limit=int(raw_frames)
out=[]
with av.open(path) as src:
    video=src.streams.video[0]
    video.thread_count=1
    i=-1
    for i,f in enumerate(src.decode(video=0)):
        if i>=limit: raise ValueError('unexpected raw frame count')
        if i in wanted:
            im=f.to_image()
            if detail=='native':
                if im.width>1920 or im.height>1080: raise ValueError('native frame too large')
            else: im.thumbnail((432,288))
            memory=io.BytesIO()
            im.save(memory,format='PNG')
            if detail=='native' and len(memory.getvalue())>4*1024*1024: raise ValueError('native PNG too large')
            out.append({'frame':i,'png':base64.b64encode(memory.getvalue()).decode('ascii')})
    if len(out)!=len(wanted) or i!=limit-1: raise ValueError('missing frames')
print(json.dumps(out))
`

/**
 * CPU-only PyAV adapter. Worker output is addressed under a private Host root.
 * @param python - Absolute path to the already configured media interpreter.
 * @param workspace - Canonical, private workspace authorized by the Host.
 * @param path - Exact candidate video path obtained from the receipt, not from Qwen.
 * @param rawFrames - Verified decoded frame count for this candidate.
 * @param frames - Bounded sorted frame ordinals.
 * @param signal - Cancellation.
 * @returns PNG samples without changing the candidate or the GPU lease.
 */
export async function extractH3VisualFrames(python: string, workspace: string, path: string,
  rawFrames: number, frames: readonly number[], signal: AbortSignal, nativeDetail=false, masterBoundary=false): Promise<VisualFrame[]> {
  signal.throwIfAborted()
  if (!isAbsolute(python) || !isAbsolute(path) || !Number.isSafeInteger(rawFrames) || rawFrames < 1
    || (rawFrames > 362 && rawFrames!==384 && rawFrames!==396 && rawFrames!==576) && !(masterBoundary&&rawFrames<=10800)
    || frames.length < 1 || frames.length > (nativeDetail?3:8) || new Set(frames).size !== frames.length
    || frames.some(frame => !Number.isSafeInteger(frame) || frame < 0 || frame >= rawFrames)) throw Error('Ventana de inspección inválida.')
  const root = await realpath(workspace)
  const subpath = relative(root, path)
  if (!subpath || subpath === '..' || subpath.startsWith('..' + sep) || isAbsolute(subpath) || !/\.mp4$/iu.test(path)) {
    throw Error('Ruta de candidato fuera del espacio autorizado.')
  }
  let cursor = root
  const parts = subpath.split(sep)
  for (const [index, part] of parts.entries()) {
    cursor = join(cursor, part)
    const info = await lstat(cursor)
    const actual = await realpath(cursor)
    const same = process.platform === 'win32' ? actual.toLowerCase() === cursor.toLowerCase() : actual === cursor
    if (!same || info.isSymbolicLink() || (index < parts.length - 1 ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)) {
      throw Error('Candidato local con ruta insegura.')
    }
  }
  const result = await promisify(execFile)(python, ['-I', '-c', extractScript, cursor, JSON.stringify(frames), String(rawFrames),nativeDetail?'native':'preview'],
    { signal, windowsHide: true, timeout: masterBoundary?120_000:20_000, maxBuffer: nativeDetail?18_000_000:3_500_000, encoding: 'utf8' })
  const decoded = JSON.parse(result.stdout) as { frame: number; png: string }[]
  return decoded.map(sample => ({ frame: sample.frame, png: Buffer.from(sample.png, 'base64') }))
}


/** One CPU composite at original crop pixel scale; labels are outside the source pixels. */
const contactSheetScript=String.raw`import base64,io,json,sys,os
from PIL import Image,ImageDraw,ImageFont
items=json.loads(sys.stdin.read())
images=[]
for row in items:
    im=Image.open(io.BytesIO(base64.b64decode(row['png']))).convert('RGB')
    if row.get('maxPanel'):
        cap=row['maxPanel']
        # Enlarge small observed objects using exact nearest pixel replication;
        # this board is an input composition, never a canonical asset.
        if max(im.size)<cap//2:
            scale=max(1,(cap//2)//max(im.size))
            im=im.resize((im.width*scale,im.height*scale),Image.Resampling.NEAREST)
        im.thumbnail((cap,cap),Image.Resampling.LANCZOS)
    images.append((row['label'],im))
w=max(im.width for _,im in images)+16
h=max(im.height for _,im in images)+48
cols=min((2 if len(images)==4 else len(images)) if items[0].get('maxPanel') else len(images),max(1,1920//w))
rows=(len(images)+cols-1)//cols
if w*cols>1920 or h*rows>1440: raise ValueError('contact sheet too large')
sheet=Image.new('RGB',(w*cols,h*rows),'black')
draw=ImageDraw.Draw(sheet)
try: font=ImageFont.truetype(os.path.join(os.environ.get('WINDIR','C:\\Windows'),'Fonts','arial.ttf'),26)
except Exception: font=ImageFont.load_default()
for i,(label,im) in enumerate(images):
    x=(i%cols)*w;y=(i//cols)*h
    draw.text((x+8,y+4),label,font=font,fill='white')
    px=x+(w-im.width)//2;py=y+40+(h-48-im.height)//2
    sheet.paste(im,(px,py))
    if sheet.crop((px,py,px+im.width,py+im.height)).tobytes()!=im.tobytes(): raise ValueError('panel pixels changed')
memory=io.BytesIO()
sheet.save(memory,format='PNG')
if len(memory.getvalue())>4*1024*1024: raise ValueError('contact sheet PNG too large')
sys.stdout.buffer.write(memory.getvalue())
`
export async function composeH3FaceContactSheet(python:string,panels:readonly { label:string;png:Buffer }[],
  signal:AbortSignal,maxPanel?:number):Promise<Buffer>{
  signal.throwIfAborted()
  if(maxPanel!==undefined&&(!Number.isSafeInteger(maxPanel)||maxPanel<128||maxPanel>600))throw Error('Tamaño de panel inválido.')
  if(!isAbsolute(python)||panels.length<1||panels.length>5||new Set(panels.map(p=>p.label)).size!==panels.length
    ||panels.some(p=>! /^[A-E]$/u.test(p.label)||!png(p.png,4*1024*1024)))throw Error('Panel de contacto inválido.')
  return composeH3ContactSheet(python,panels,signal,maxPanel)
}

/** Actual retained context for a cut: no discarded handle or imaginary frames. */
export type H3RetainedBoard={ firstFrame:number;lastFrame:number;png:Buffer }
export function h3RetainedTailOrdinals(rawFrames:number,lastKeptFrame:number):number[]{
  if(!Number.isSafeInteger(rawFrames)||rawFrames<1||!Number.isSafeInteger(lastKeptFrame)||lastKeptFrame<0||lastKeptFrame>=rawFrames)
    throw Error('Reloj de contexto retenido invalido.')
  const first=Math.max(0,lastKeptFrame-38)
  return Array.from({ length:lastKeptFrame-first+1 },(_,i)=>first+i)
}
export async function collectH3RetainedTail(rawFrames:number,lastKeptFrame:number,
  extract:(ordinals:readonly number[])=>Promise<VisualFrame[]>,
  compose:(panels:readonly { label:string;png:Buffer }[])=>Promise<Buffer>):Promise<H3RetainedBoard[]>{
  const ordinals=h3RetainedTailOrdinals(rawFrames,lastKeptFrame),samples:VisualFrame[]=[]
  for(let i=0;i<ordinals.length;i+=8){
    const batch=ordinals.slice(i,i+8),decoded=await extract(batch)
    if(decoded.length!==batch.length||decoded.some((v,j)=>v.frame!==batch[j]||!png(v.png,4*1024*1024)))
      throw Error('Contexto anterior incompleto o fuera de orden.')
    samples.push(...decoded)
  }
  const boards:H3RetainedBoard[]=[]
  for(let i=0;i<samples.length;i+=13){
    const slice=samples.slice(i,i+13)
    const board=await compose(slice.map(v=>({ label:'F'+v.frame,png:v.png })))
    if(!png(board,4*1024*1024))throw Error('Panel temporal invalido.')
    boards.push({ firstFrame:requireDefined(slice[0]).frame,lastFrame:requireDefined(slice.at(-1)).frame,png:board })
  }
  return boards
}
/** Do not use this observational board as a generation image. */
export async function composeH3TemporalContactSheet(python:string,panels:readonly { label:string;png:Buffer }[],
  signal:AbortSignal):Promise<Buffer>{
  signal.throwIfAborted()
  if(!isAbsolute(python)||panels.length<1||panels.length>13||new Set(panels.map(p=>p.label)).size!==panels.length||
    panels.some((p,i)=>!/^F\d{1,5}$/u.test(p.label)||!png(p.png,4*1024*1024)||
      (i>0&&Number(p.label.slice(1))!==Number(panels[i-1]?.label.slice(1))+1)))throw Error('Panel temporal invalido.')
  return composeH3ContactSheet(python,panels,signal,432)
}
async function composeH3ContactSheet(python:string,panels:readonly { label:string;png:Buffer }[],
  signal:AbortSignal,maxPanel?:number):Promise<Buffer>{
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(20_000)])
  return await new Promise<Buffer>((resolve,reject)=>{
    const child=spawn(python,['-I','-c',contactSheetScript],{ windowsHide:true,signal:deadline,stdio:['pipe','pipe','ignore'] })
    const chunks:Buffer[]=[];let count=0
    child.stdout.on('data',(b:Buffer)=>{
      count+=b.length
      if(count>4*1024*1024)child.kill()
      else chunks.push(b)
    })
    child.once('error',reject)
    child.stdin.on('error',reject)
    child.once('close',(code)=>{
      const result=Buffer.concat(chunks)
      if(code!==0||deadline.aborted||!png(result,4*1024*1024)||count!==result.length)reject(Error('No se pudo componer el contacto nativo.'))
      else resolve(result)
    })
    child.stdin.end(JSON.stringify(panels.map(p=>({ label:p.label,png:p.png.toString('base64'),...(maxPanel?{ maxPanel }:{}) }))))
  })
}
