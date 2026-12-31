/** Automatic invariant audit. Produces repeatable review candidates from the
 * existing atlas, never code, permission requests or production changes. */
import { createHash } from 'node:crypto'
import { inspectCapabilityDependencies, type HardnessAtlasSnapshot } from '@phoenix-ai/dsh-hardness'

/** Bounded evidence-based improvement proposal tied to one capability and revision, not a production change.
 */
export type FinixImprovement = {
  readonly capability: string
  readonly revision: string
  readonly reason: 'missing-dependency' | 'dependency-not-ready' | 'repeated-failure' | 'degraded-capability'
  readonly missingDependencies: number
  readonly unresolvedCases: number
  readonly state: 'review-required'
  readonly mayApply: false
  readonly investigation?: FinixInvestigation
}

/** Only confirmed graph metadata, not a replayed failing invocation. */
export type FinixInvestigation = {
  readonly outcome: 'structural-blocker' | 'reproduction-required'
  readonly missing: number
  readonly unverified: number
  readonly cycles: number
  readonly bounded: boolean
  readonly nextStep: 'restore-verified-dependency' | 'review-dependency-graph' | 'replay-verified-fixtures'
  readonly mayExecute: false
}

const SAFE_REF = /^[a-z0-9][a-z0-9._:-]{0,95}$/iu
const revision = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** Inspect only metadata and outcomes; a denied permission is not a defect.
 * Evidence recorded in the registry is a lead, not independent certification.
 * @param snapshot - Read-only capability atlas and verification evidence.
 * @param excluded - Revisions already proposed or reviewed.
 * @returns Highest-priority eligible improvement or undefined.
 */
export function discoverFinixImprovement(
  snapshot: HardnessAtlasSnapshot, excluded: ReadonlySet<string> = new Set(),
): FinixImprovement | undefined {
  const dependencyIndex = new Map(snapshot.capabilities.map(item => [item.id, item]))
  const outcomes = new Map<string, Map<string, 'passed' | 'failed'>>()
  // A later successful verification clears that case; duplicate failures are one case.
  for (const row of snapshot.evidence) {
    if (row.outcome !== 'passed' && row.outcome !== 'failed') continue
    const key = JSON.stringify([row.capabilityId, row.descriptorVersion])
    let cases = outcomes.get(key)
    if (!cases) { cases = new Map(); outcomes.set(key, cases) }
    cases.set(row.caseId, row.outcome)
  }
  const candidates: Array<{ plan: FinixImprovement; severity: number }> = []
  for (const descriptor of snapshot.capabilities) {
    if (descriptor.status === 'deprecated' || !SAFE_REF.test(descriptor.id)) continue
    // Structural audit deliberately has no permission context: absent grants are not defects.
    const issues = inspectCapabilityDependencies(descriptor, dependencyIndex)
    const missing = issues.filter(issue => issue.kind === 'missing').length
    const unverified = issues.filter(issue => issue.kind === 'unverified').length
    const cycles = issues.filter(issue => issue.kind === 'cycle').length
    const bounded = !issues.some(issue => issue.kind === 'limit')
    const cases = outcomes.get(JSON.stringify([descriptor.id, descriptor.version]))
    const failed = [...(cases ?? [])].filter(([, result]) => result === 'failed').map(([caseId]) => caseId).sort()
    const degraded = descriptor.status === 'broken' || descriptor.status === 'quarantined'
    if (issues.length === 0 && failed.length < 2 && !degraded) continue
    const reason = missing ? 'missing-dependency' : issues.length ? 'dependency-not-ready'
      : failed.length >= 2 ? 'repeated-failure' : 'degraded-capability'
    const hash = revision([descriptor.id, descriptor.version, descriptor.status, issues, failed])
    if (excluded.has(hash)) continue
    const investigation: FinixInvestigation = {
      outcome: issues.length ? 'structural-blocker' : 'reproduction-required', missing, unverified, cycles, bounded,
      nextStep: !bounded || cycles ? 'review-dependency-graph' : missing || unverified ? 'restore-verified-dependency'
        : 'replay-verified-fixtures', mayExecute: false,
    }
    candidates.push({ severity: (issues.length ? 300 : 0) + (degraded ? 200 : 0) + Math.min(failed.length, 100), plan: {
      capability: descriptor.id, revision: hash,
      reason, missingDependencies: missing, unresolvedCases: failed.length, state: 'review-required', mayApply: false, investigation,
    } })
  }
  return candidates.sort((a, b) => b.severity - a.severity || a.plan.capability.localeCompare(b.plan.capability))[0]?.plan
}

/** Restore only the bounded public proposal shape, not unknown ledger data.
 * @param value - Untrusted stored proposal candidate.
 * @returns Valid bounded proposal or undefined.
 */
export function parseFinixImprovement(value: unknown): FinixImprovement | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const v = value as Partial<FinixImprovement>
  const { capability, revision: hash, reason, missingDependencies, unresolvedCases } = v
  if (typeof capability !== 'string' || !SAFE_REF.test(capability) || typeof hash !== 'string' || !/^[a-f0-9]{64}$/u.test(hash)
    || (reason !== 'missing-dependency' && reason !== 'dependency-not-ready' && reason !== 'repeated-failure' && reason !== 'degraded-capability')
    || typeof missingDependencies !== 'number' || !Number.isSafeInteger(missingDependencies) || missingDependencies < 0
    || typeof unresolvedCases !== 'number' || !Number.isSafeInteger(unresolvedCases) || unresolvedCases < 0
    || v.state !== 'review-required' || v.mayApply !== false) return undefined
  if (reason === 'missing-dependency' && missingDependencies < 1 || reason === 'repeated-failure' && unresolvedCases < 2) return undefined
  const investigation = v.investigation === undefined ? undefined : parseInvestigation(v.investigation)
  if (v.investigation !== undefined && (investigation === undefined || investigation.missing !== missingDependencies)) return undefined
  if (reason === 'dependency-not-ready' && (investigation === undefined || investigation.outcome !== 'structural-blocker')) return undefined
  return { capability, revision: hash, reason, missingDependencies, unresolvedCases, state: 'review-required', mayApply: false,
    ...(investigation ? { investigation } : {}) }
}

function parseInvestigation(value: unknown): FinixInvestigation | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const v = value as Partial<FinixInvestigation>
  const { missing, unverified, cycles, bounded, outcome, nextStep } = v
  const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 4097
  if (!count(missing) || !count(unverified) || !count(cycles) || typeof bounded !== 'boolean' || v.mayExecute !== false) return undefined
  const structural = missing > 0 || unverified > 0 || cycles > 0 || !bounded
  const expected = !bounded || cycles ? 'review-dependency-graph' : missing || unverified ? 'restore-verified-dependency'
    : 'replay-verified-fixtures'
  if (outcome !== (structural ? 'structural-blocker' : 'reproduction-required') || nextStep !== expected) return undefined
  return { missing, unverified, cycles, bounded, outcome, nextStep, mayExecute: false }
}
