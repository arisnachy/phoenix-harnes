/** Exact runtime, artifact, device and options for one benchmark arm. */
export interface QualificationIdentity {
  version: string
  artifact: string
  hardware: string
  profile: string
}

/** Receipt from one externally measured PHOENIX desktop turn, without private prompt content. */
export interface QualificationRun {
  identity: QualificationIdentity
  contextDigest: string
  userTask: string
  desktop: boolean
  stable: boolean
  complete: boolean
  fullContext: boolean
  normalizedToolsVerified: boolean
  quality: number
  tailSkip: number
  omittedExperts: boolean
  gpu: boolean
  ttftMs: number
  decode: number
}

/** Matched evidence measured against the existing stable engine. */
export interface QualificationInput {
  candidate: QualificationIdentity
  baseline: QualificationIdentity
  /** Optional exclusive decode target for this exact hardware/model qualification. */
  minimumMedianDecode?: number
  pairs: readonly {
    kind: 'short' | 'long' | 'tools'
    candidate: QualificationRun
    baseline: QualificationRun
  }[]
}

const digest = /^[\da-f]{64}$/u
const version = /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/u
const validIdentity = (id: QualificationIdentity): boolean =>
  version.test(id.version) && [id.artifact, id.hardware, id.profile].every(value => digest.test(value))
const sameIdentity = (a: QualificationIdentity, b: QualificationIdentity): boolean =>
  a.version === b.version && a.artifact === b.artifact && a.hardware === b.hardware && a.profile === b.profile
const validRun = (r: QualificationRun, id: QualificationIdentity): boolean =>
  sameIdentity(r.identity, id) && digest.test(r.contextDigest) && r.userTask.trim().length > 0
  && r.desktop && r.stable && r.complete && r.fullContext
  && r.tailSkip === 0 && !r.omittedExperts && r.gpu
  && Number.isFinite(r.quality) && r.quality >= 0 && r.quality <= 1
  && Number.isFinite(r.ttftMs) && r.ttftMs > 0 && Number.isFinite(r.decode) && r.decode > 0

// The evidence gate supplies at least three observations to every median.
function median(values: number[]): number {
  values.sort((a, b) => a - b)
  const midpoint = values.length / 2
  const middle = values.slice(Math.ceil(midpoint) - 1, Math.floor(midpoint) + 1)
  if (middle.length === 1) middle.push(...middle)
  return middle.reduce((sum, value) => sum + value) / 2
}

/**
 * Gate promotion without starting a server, running calibration or persisting a profile.
 * The trusted caller must collect real receipts and bind digests to exact effective settings.
 * @param input - Collected paired receipts, including failures, and expected identities.
 * @returns Whether the evidence allows replacing the last stable profile.
 */
export function qualifyRustingStrata(input: QualificationInput):
  { promote: true } | { promote: false; reason: 'identity' | 'evidence' | 'insufficient' | 'performance' } {
  if (!validIdentity(input.candidate) || !validIdentity(input.baseline)
    || input.candidate.hardware !== input.baseline.hardware || input.candidate.artifact !== input.baseline.artifact) {
    return { promote: false, reason: 'identity' }
  }
  const seen = new Set<string>()
  const byKind = { short: [] as [number, number][], long: [] as [number, number][], tools: [] as [number, number][] }
  for (const pair of input.pairs) {
    const { candidate: c, baseline: b, kind } = pair
    if (!Object.hasOwn(byKind, kind) || seen.has(c.userTask) || !validRun(c, input.candidate) || !validRun(b, input.baseline)
      || c.contextDigest !== b.contextDigest || c.userTask !== b.userTask || c.quality < b.quality
      || (kind === 'tools' && (!c.normalizedToolsVerified || !b.normalizedToolsVerified))) {
      return { promote: false, reason: 'evidence' }
    }
    seen.add(c.userTask)
    byKind[kind].push([c.decode / b.decode, c.ttftMs / b.ttftMs])
  }
  const groups = Object.values(byKind)
  if (groups.some(group => group.length < 3)) return { promote: false, reason: 'insufficient' }
  const minimum = input.minimumMedianDecode
  if (minimum !== undefined && (!Number.isFinite(minimum) || minimum <= 0)) return { promote: false, reason: 'evidence' }
  if (minimum !== undefined && median(input.pairs.map(pair => pair.candidate.decode)) <= minimum) {
    return { promote: false, reason: 'performance' }
  }
  if (groups.some(group => median(group.map(row => row[0])) < 1.1 || median(group.map(row => row[1])) > 1)) {
    return { promote: false, reason: 'performance' }
  }
  return { promote: true }
}
