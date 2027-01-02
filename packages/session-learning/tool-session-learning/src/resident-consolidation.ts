/** Resident consolidation of the canonical learning ledger.
 * Derived snapshots contain only counts; no model calls or extra memory store. */
import type { CognitiveMemoryRecord } from '@phoenix-ai/dsh-session-learning'
import { decodeExperienceAggregate } from './experience.ts'
import { reviewCognition } from './cognitive-review.ts'

const LIMIT = 256
type Review = ReturnType<typeof reviewCognition>

/**
 * Consolidate current active evidence for one owning conversation.
 * @param records - Canonical memory snapshot to sample.
 * @param owner - Session ID that must own sampled records.
 * @param projectId - Exact project scope, or undefined for unscoped records.
 * @param now - Observation timestamp used to exclude expired records.
 * @returns Bounded evidence counts and suggested review categories, with no external actions.
 */
export function consolidateScope(records: readonly CognitiveMemoryRecord[], owner: string, projectId: string | undefined, now: number) {
  const active = records.filter(record => record.sessionId === owner && record.projectId === projectId
    && record.status === 'active' && (record.validUntil === undefined || record.validUntil > now))
    .sort((a, b) => b.lastObservedAt - a.lastObservedAt).slice(0, LIMIT)
  const seen = new Set<string>()
  const reviews: Review[] = []
  for (const record of active) {
    const experience = decodeExperienceAggregate(record)
    if (experience === undefined || experience.projectId !== projectId || seen.has(experience.key)) continue
    seen.add(experience.key)
    reviews.push(reviewCognition(experience))
  }
  const count = (action: Review['agency']['next']) => reviews.filter(review => review.agency.next === action).length
  const pending = active.filter(record => record.kind === 'pending' || record.kind === 'mission').length
  return {
    schema: 'phoenix.cognition.consolidation.v1', observedAt: now, sampledRecords: active.length,
    autobiographical: active.filter(record => record.layers.includes('autobiographical')).length,
    prospective: pending, technicalEpisodes: reviews.length,
    qualityVerified: reviews.reduce((sum, review) => sum + review.evidence.verified, 0),
    reusable: count('reuse'), diagnose: count('diagnose'), verify: count('verify'), compare: count('compare'),
    curiosity: count('diagnose') > 0 ? 'investigate-recurring-friction' : pending > 0 ? 'review-existing-missions' : count('compare') > 0 ? 'compare-verified-alternatives' : 'no-evidence-backed-opportunity',
    source: 'canonical-active-memory', autonomousExternalActions: false,
  } as const
}

/** Maintains a bounded resident projection; each read rechecks canonical active memory
 * so forgotten or superseded records cannot survive in model-facing output. */
export class ResidentConsolidation {
  private readonly scopes = new Map<string, { owner: string; projectId: string | undefined }>()
  private readonly snapshots = new Map<string, ReturnType<typeof consolidateScope>>()
  private completedCycles = 0
  private readonly dirty = new Set<string>()
  private lastNight?: number

  constructor(private readonly read: () => readonly CognitiveMemoryRecord[]) {}

  /**
   * Remember a scope for the next local cycle, evicting the oldest after the limit.
   * @param owner - Session ID that owns the scope.
   * @param projectId - Exact project scope, or undefined for unscoped records.
   */
  observe(owner: string, projectId: string | undefined): void {
    const key = JSON.stringify([owner, projectId ?? null])
    this.dirty.add(key)
    this.scopes.delete(key)
    this.scopes.set(key, { owner, projectId })
    if (this.scopes.size > 32) {
      const oldest = this.scopes.keys().next().value
      if (oldest !== undefined) { this.dirty.delete(oldest); this.scopes.delete(oldest); this.snapshots.delete(oldest) }
    }
  }

  /**
   * One cheap local cycle; no network, tool execution or model inference.
   * @param now - Timestamp applied to every observed scope in this cycle.
   */
  cycle(now = Date.now()): void {
    if (this.scopes.size === 0) return
    const local = new Date(now)
    const day = new Date(local.getFullYear(), local.getMonth(), local.getDate()).getTime()
    const nightly = local.getHours() < 6 && this.lastNight !== day
    if (!nightly && !this.dirty.size) return
    // Partition once instead of scanning the entire archive for every conversation.
    const buckets = new Map<string, CognitiveMemoryRecord[]>()
    for (const key of this.scopes.keys()) {
      if (nightly || this.dirty.has(key)) buckets.set(key, [])
    }
    for (const record of this.read()) {
      const key = JSON.stringify([record.sessionId, record.projectId ?? null])
      buckets.get(key)?.push(record)
    }
    for (const [key, records] of buckets) {
      const scope = this.scopes.get(key)
      if (scope) this.snapshots.set(key, consolidateScope(records, scope.owner, scope.projectId, now))
      this.dirty.delete(key)
    }
    if (nightly) this.lastNight = day
    this.completedCycles += 1
  }

  /**
   * Expose scoped fresh evidence and whether a resident cycle actually ran.
   * @param owner - Session ID that must own the inspected records.
   * @param projectId - Exact project scope used to select records.
   * @param now - Timestamp used to re-evaluate expiration before returning evidence.
   * @returns Fresh counts and the timestamp and count of completed resident cycles.
   */
  inspect(owner: string, projectId: string | undefined, now = Date.now()) {
    const key = JSON.stringify([owner, projectId ?? null])
    const lastCycleAt = this.snapshots.get(key)?.observedAt ?? null
    return { ...consolidateScope(this.read(), owner, projectId, now), lastCycleAt, completedCycles: this.completedCycles }
  }

  /**
   * Forget observed scopes and cached snapshots, and reset the cycle counter.
   */
  clear(): void {
    this.scopes.clear()
    this.snapshots.clear()
    this.dirty.clear()
    delete this.lastNight
    this.completedCycles = 0
  }
}

/**
 * Adapt interaction to explicit current instructions; never infer private mental states.
 * @param text - Current user text, inspected only within its leading 2,048 characters.
 * @returns Flags for explicit correction, action, and frustration without an inferred emotion.
 */
export function explicitInteractionSignals(text: string) {
  const source = text.slice(0, 2048).normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLowerCase()
  const correction = /^(?:eso (?:esta mal|es incorrecto)|corrijo\b|te dije que no\b|that is wrong\b|correction\b)/u.test(source.trim())
  const action = /^(?:termina|completa|arregla|corrige|implementa|dejalo|finish|complete|fix|implement)\b/u.test(source.trim())
  const feeling = /^(?:estoy (?:frustrado|frustrada|molesto|molesta)|i am (?:frustrated|upset))\b/u.test(source.trim())
  return { correction, action, explicitFrustration: feeling, inferredEmotion: false } as const
}

/**
 * Compose guidance only for explicit interaction signals present in the current text.
 * @param text - Current user text to inspect.
 * @returns Space-separated guidance for matching signals, or an empty string.
 */
export function interactionGuidance(text: string): string {
  const signals = explicitInteractionSignals(text)
  return [
    signals.correction ? 'The current user explicitly corrects a prior result. Recheck the concrete result before reusing it.' : '',
    signals.action ? 'The current user explicitly requests execution or completion. Prefer authorized concrete work over a proposal; report verified results and real blockers.' : '',
    signals.explicitFrustration ? 'The user explicitly expresses frustration. Acknowledge briefly and focus on resolving the issue; do not infer additional emotions.' : '',
  ].filter(Boolean).join(' ')
}
