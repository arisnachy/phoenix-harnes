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
interface Predecessor {
  readonly accepted: boolean
  readonly sha: string
  readonly latentSha?: string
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
export interface RuntimeProof {
  readonly mode: Mode
  readonly installed: boolean
  readonly available: boolean
  readonly evidence: 'approved' | 'lab'
  readonly pin: Pin
  readonly maxImageRefs: number
  readonly cycle?: number
}
export interface DirectorInput {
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
  readonly latentSha?: string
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
  const mode = input.preference ?? 'pinned22'
  const approved = input.proofs.find(proof => proof.mode === mode && proof.installed === true && proof.available === true
    && proof.evidence === 'approved' && samePin(proof.pin, pin) && (mode !== 'masked39' || proof.cycle === 5))
  if ((mode !== 'pinned22' && mode !== 'masked39') || !approved || pin.gpu !== 'RTX 3060 12GB' || !pin.core.trim()
    || ![pin.checkpointSha, pin.graphSha, pin.workerSha].every(sha)) {
    return replan('runtime', 'No hay una prueba aprobada para el worker, versión, tarjeta y grafo activos; no cambies de adaptador en silencio.')
  }
  if (!validState(start) || (join !== 'continue' && join !== 'cut' && join !== 'scene-change')
    || (join === 'continue' && !predecessor)
    || (predecessor && (!predecessor.accepted || !sha(predecessor.sha) || !validState(predecessor.end)
      || (join !== 'scene-change' && !sameState(predecessor.end, start))))
    || (mode === 'masked39' && (join !== 'continue' || !sha(predecessor?.latentSha)))) {
    return replan('state', 'Revisa estado, corte y predecesor aprobado; no uses latentes de otra toma o de un candidato.')
  }
  if (!Number.isSafeInteger(approved.maxImageRefs) || references.length < 1 || references.length > Math.min(2, approved.maxImageRefs) || references[0]?.role !== 'group'
    || new Set(references.map(ref => ref.sha)).size !== references.length
    || references.some(ref => !sha(ref.sha) || !ref.label.trim()) || (references[1] && references[1].role !== 'speaker')
    || (speech && (references[1]?.label !== speech.speaker || !speech.voiceId.trim() || !speech.literal.trim()))) {
    return replan('reference', 'Falta referencia grupal o retrato exacto del hablante; no sustituyas con texto ni agregues imágenes no admitidas.')
  }
  if (fps !== 24 || sampleRate !== 48000) return replan('clock', 'El perfil aprobado requiere 24 fps y audio a 48 kHz.')
  const rawFrames = mode === 'masked39' ? 141 : 158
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
    ...(mode === 'masked39' && predecessor?.latentSha ? { latentSha: predecessor.latentSha } : {}),
  }
}
