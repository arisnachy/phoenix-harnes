/** Host-only director admission. Evidence is supplied by Runtime, never by model tool arguments. */
export const h3DirectorCatalog = {
  pinned22: 'baseline-approved-on-qualified-pin',
  masked39: 'lab-candidate-until-promoted-on-exact-pin',
  geiruRelease12: 'not-qualified-default',
  ethanMultiRef: 'pending',
  mmh3Tools: 'pending',
  multishot: 'pending',
  hybrid: 'pending',
} as const

type Mode = 'pinned22' | 'masked39'
interface Pin {
  readonly gpu: string
  readonly core: string
  readonly checkpointSha: string
  readonly graphSha: string
  readonly workerSha: string
}
interface State {
  readonly location: string
  readonly castSha: string
  readonly objectsSha: string
  readonly styleSha: string
}
interface AcceptedLatent {
  readonly mode: Mode
  readonly format: 'niko-h3-av-safetensors'
  readonly path: string
  readonly sha: string
  readonly verifiedBytesSha: string
  readonly clipSha: string
  readonly shotId: string
  readonly planRevisionSha: string
  readonly bytes: number
  readonly pin: Pin
  readonly fps: number
  readonly sampleRate: number
  readonly rawFrames: number
  readonly videoSteps: number
  readonly audioSteps: number
  readonly cycle?: number
}
interface Predecessor {
  readonly shotId: string
  readonly accepted: boolean
  readonly sha: string
  readonly latent?: AcceptedLatent
  readonly end: State
}
interface Reference {
  readonly label: string
  readonly role: 'group' | 'speaker'
  readonly sha: string
}
interface Speech {
  readonly speaker: string
  readonly voiceId: string
  readonly literal: string
  readonly startFrame: number
  readonly endFrame: number
}
export interface NativeOriginalQualification {
  readonly seconds:12|15
  readonly rawFrames:number
  readonly proofSha:string
  readonly graphPolicySha:string
}
export interface RuntimeProof {
  readonly nativeQualification?:NativeOriginalQualification
  readonly mode: Mode
  readonly installed: boolean
  readonly available: boolean
  readonly evidence: 'approved' | 'lab'
  readonly pin: Pin
  readonly maxImageRefs: number
  readonly cycle?: number
}
export interface DirectorInput {
  readonly nativeQualification?:NativeOriginalQualification
  readonly planRevisionSha: string
  readonly join: 'continue' | 'cut' | 'scene-change'
  readonly preference?: Mode
  readonly start: State
  readonly predecessor?: Predecessor
  readonly references: readonly Reference[]
  readonly speech?: Speech
  readonly sampleRate: number
  readonly fps: number
  readonly pin: Pin
  readonly proofs: readonly RuntimeProof[]
}
interface Clocks {
  readonly fps: number
  readonly sampleRate: number
  readonly rawFrames: number
  readonly trimHead: number
  readonly trimTail: number
  readonly deliveredFrames: number
  readonly deliveredSamples: number
}
type Admission = {
  readonly kind: 'replan'
  readonly reason: 'runtime' | 'state' | 'reference' | 'clock' | 'dialogue'
  readonly detail: string
} | {
  readonly kind: 'render'
  readonly mode: Mode
  readonly clocks: Clocks
  readonly referenceOrder: readonly string[]
  readonly predecessorSha?: string
  readonly latent?: AcceptedLatent
  readonly carrySpeechAudio: false
}

const sha = (value: string | undefined): boolean => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value)
const samePin = (a: Pin, b: Pin) => a.gpu === b.gpu && a.core === b.core
  && a.checkpointSha === b.checkpointSha && a.graphSha === b.graphSha && a.workerSha === b.workerSha
const validState = (state: State) => !!state.location.trim() && sha(state.castSha) && sha(state.objectsSha) && sha(state.styleSha)
const sameState = (a: State, b: State) => a.location === b.location && a.castSha === b.castSha
  && a.objectsSha === b.objectsSha && a.styleSha === b.styleSha

/**
 * Select a qualified adapter and protect the delivered audio/video clocks.
 * @param input - Validated shot state plus trusted, live runtime inventory.
 * @returns A dispatch receipt or an explicit reason to replan before GPU work.
 */
export function selectH3Director(input: DirectorInput): Admission {
  const replan = (reason: Extract<Admission, { kind: 'replan' }>['reason'], detail: string): Admission => ({
    kind: 'replan', reason, detail,
  })
  const { join, start, predecessor, pin, references, speech, fps, sampleRate } = input
  const native=input.nativeQualification
  const sameNative=(proof:NativeOriginalQualification|undefined)=>native
    ?!!proof&&proof.seconds===native.seconds&&proof.rawFrames===native.rawFrames
      &&proof.proofSha===native.proofSha&&proof.graphPolicySha===native.graphPolicySha
    :proof===undefined
  if(native&&(![12,15].includes(native.seconds)||native.rawFrames!==(native.seconds===12?294:362)
    ||!sha(native.proofSha)||!sha(native.graphPolicySha)||join==='continue'||predecessor
    ||pin.checkpointSha!=='9255f52b6677845ad238f20dfaafa94727053694127ab7f255c048f0f9365779'))
    return replan('runtime','Native Original qualification only permits an independent opening.')
  const findApproved = (mode: Mode) => input.proofs.find(proof => proof.mode === mode&&sameNative(proof.nativeQualification)
    && proof.installed === true && proof.available === true && proof.evidence === 'approved'
    && samePin(proof.pin, pin) && (mode !== 'masked39' || proof.cycle === 5))
  const latent = join === 'continue' ? predecessor?.latent : undefined
  // A continuing shot follows its accepted lineage even if another worker
  // became available. A new base may prefer the promoted masked adapter.
  const mode = input.preference ?? latent?.mode ?? (!native&&findApproved('masked39') ? 'masked39' : 'pinned22')
  const approved = findApproved(mode)
  if ((mode !== 'pinned22' && mode !== 'masked39') || native&&mode!=='pinned22' || !approved || pin.gpu !== 'RTX 3060 12GB' || !pin.core.trim()
    || ![pin.checkpointSha, pin.graphSha, pin.workerSha].every(sha)) {
    return replan('runtime', 'No hay una prueba aprobada para el worker, versión, tarjeta y grafo activos; no cambies de adaptador en silencio.')
  }
  if (!sha(input.planRevisionSha) || !validState(start) || (join !== 'continue' && join !== 'cut' && join !== 'scene-change')
    || (join === 'continue' && !predecessor)
    || (predecessor && (!predecessor.accepted || !sha(predecessor.sha) || !validState(predecessor.end)
      || (join !== 'scene-change' && !sameState(predecessor.end, start))))
    || (join === 'continue' && (!latent || latent.mode !== mode || latent.format !== 'niko-h3-av-safetensors'
      || !/^(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.safetensors$/iu.test(latent.path)
      || !Number.isSafeInteger(latent.bytes) || latent.bytes < 1 || !sha(latent.sha)
      || latent.verifiedBytesSha !== latent.sha || latent.clipSha !== predecessor?.sha
      || !latent.shotId.trim() || latent.shotId !== predecessor.shotId || latent.planRevisionSha !== input.planRevisionSha
      || !samePin(latent.pin, pin)
      || latent.fps !== 24 || latent.sampleRate !== 48000
      || (mode === 'masked39' ? latent.rawFrames !== 141 || latent.videoSteps !== 42 || latent.audioSteps !== 235 || latent.cycle !== 5
        : latent.rawFrames !== 158 || latent.videoSteps !== 47 || latent.audioSteps !== 263)))) {
    return replan('state', 'Revisa estado, corte y predecesor aprobado; no uses latentes de otra toma o de un candidato.')
  }
  if (!Number.isSafeInteger(approved.maxImageRefs) || references.length < 1 || references.length > Math.min(2, approved.maxImageRefs) || references[0]?.role !== 'group'
    || new Set(references.map(ref => ref.sha)).size !== references.length
    || references.some(ref => !sha(ref.sha) || !ref.label.trim()) || (references[1] && references[1].role !== 'speaker')
    || (speech && (references[1]?.label !== speech.speaker || !speech.voiceId.trim() || !speech.literal.trim()))) {
    return replan('reference', 'Falta referencia grupal o retrato exacto del hablante; no sustituyas con texto ni agregues imágenes no admitidas.')
  }
  if (fps !== 24 || sampleRate !== 48000) return replan('clock', 'El perfil aprobado requiere 24 fps y audio a 48 kHz.')
  const rawFrames = native?.rawFrames??(mode === 'masked39' ? 141 : 158)
  const trimHead = join !== 'continue' ? 0 : mode === 'masked39' ? 39 : 22
  const trimTail = 0
  if (speech && (!Number.isInteger(speech.startFrame) || !Number.isInteger(speech.endFrame)
    || speech.startFrame < trimHead + Math.ceil(.3 * fps) || speech.endFrame <= speech.startFrame
    || speech.endFrame > rawFrames - trimTail - Math.ceil(.08 * fps))) {
    return replan('dialogue', 'La frase queda fuera del margen de voz retenido; reubícala en el plan sin cambiar sus palabras.')
  }
  const deliveredFrames = rawFrames - trimHead - trimTail
  return {
    kind: 'render', mode, referenceOrder: references.map(ref => ref.sha), carrySpeechAudio: false,
    clocks: { fps, sampleRate, rawFrames, trimHead, trimTail, deliveredFrames, deliveredSamples: deliveredFrames * sampleRate / fps },
    ...(join === 'continue' && predecessor ? { predecessorSha: predecessor.sha } : {}),
    ...(latent ? { latent } : {}),
  }
}

/** Advisory preflight: replan the shot; never shorten or rewrite its literal dialogue here. */
export function assessLocalH3SpeechBudget(input: {
  readonly dialogue: string
  readonly durationSeconds: number
  readonly language?: string | undefined
  readonly delivery?: string | undefined
}): { status: 'ok' | 'replan'; words: number; maxWords: number; availableSeconds: number } {
  const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  const language = normalize(input.language ?? '')
  const delivery = normalize(input.delivery ?? '')
  const measured = Number.isFinite(input.durationSeconds) ? input.durationSeconds : 0
  // Leave room for getting into the line and the final expression/tail.
  const availableSeconds = Math.max(0, measured - 0.5 - 0.75)
  const text = input.dialogue.normalize('NFC').trim()
  const words = (text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’\-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu) ?? []).length
  const deliberate = /\b(?:slow(?:ly)?|whisper\w*|susurr\w*|despacio|lent\w*|pausad\w*|chuchot\w*|lentement)\b/u.test(delivery)
  const spanish = /^(?:es(?:[-_]|$)|spanish\b|espanol\b|castellano\b)/u.test(language)
  const english = /^(?:en(?:[-_]|$)|english\b|ingles\b)/u.test(language)
  const maxWords = Math.floor(availableSeconds * (deliberate ? 1.65 : spanish ? 2.5 : english ? 2.7 : 2.4))
  // Count unsegmented CJK text as character units independently of foreign names.
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu
  const characters = (text.match(cjk) ?? []).length
  const nonCjkWords = characters === 0 ? words : (text.replace(cjk, ' ').match(/[\p{L}\p{N}]+/gu) ?? []).length
  const overBudget = nonCjkWords + characters / 2 > maxWords
  const status = text.length === 0 || !overBudget ? 'ok' : 'replan'
  return { status, words, maxWords, availableSeconds }
}
