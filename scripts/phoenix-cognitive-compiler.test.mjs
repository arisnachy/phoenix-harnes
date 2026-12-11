import test from 'node:test'
import assert from 'node:assert/strict'
import { compileCandidate, digest, requiredDomains, reviewCandidate } from './phoenix-cognitive-compiler.mjs'

const original = 'Always answer naturally in the human language.\n\nUse authorized tools only when needed.'
const sections = [
  { name: 'identity', kind: 'authored', text: original },
  { name: 'user-profile', kind: 'runtime', text: 'Runtime values must remain intact.' },
]
const variant = {
  name: 'identity', sourceSha256: digest(original), text: 'Reply naturally in the user language; use authorized tools only as needed.',
  mapping: original.split('\n\n').map((text, source) => ({ source, target: 0, sourceSha256: digest(text) })),
}

test('keeps original source and dynamic context unchanged', () => {
  const before = structuredClone(sections)
  const candidate = compileCandidate(sections, [variant])
  assert.deepEqual(sections, before)
  assert.equal(candidate.sections[0].text, variant.text)
  assert.deepEqual(candidate.sections[1], sections[1])
  assert.ok(candidate.candidateChars < candidate.originalChars)
  assert.equal(candidate.applied, false)
})

test('rejects stale, incomplete and runtime variants', () => {
  assert.throws(() => compileCandidate(sections, [{ ...variant, sourceSha256: 'stale' }]), /Stale/)
  assert.throws(() => compileCandidate(sections, [{ ...variant, mapping: variant.mapping.slice(0, 1) }]), /Uncovered/)
  assert.throws(() => compileCandidate(sections, [{ ...variant, name: 'user-profile', sourceSha256: digest(sections[1].text), text: 'Short' }]), /ineligible/)
})

test('requires exact model/runtime/hardware and all repeated comparison domains', () => {
  const candidate = compileCandidate(sections, [variant])
  const expected = { modelDigest: 'fixture-model', runtimeVersion: 'fixture-runtime', hardwareKey: 'fixture-device' }
  const evidence = { ...expected, sourceSha256: candidate.sourceSha256, candidateSha256: candidate.candidateSha256,
    baselineTokens: 150, candidateTokens: 100, baselineColdTtftMs: 12000, candidateColdTtftMs: 8000,
    baselineWarmTtftMs: 1200, candidateWarmTtftMs: 1000,
    cases: requiredDomains.map(domain => ({ id: domain, domain, baseline: [true, true, true], candidate: [true, true, true] })) }
  assert.equal(reviewCandidate(candidate, undefined, expected).eligibleForReview, false)
  assert.equal(reviewCandidate(candidate, evidence, expected).eligibleForReview, true)
  assert.equal(reviewCandidate(candidate, evidence, expected).applied, false)
  for (const bad of [
    { ...evidence, modelDigest: 'other' },
    { ...evidence, candidateSha256: 'stale' },
    { ...evidence, cases: evidence.cases.slice(1) },
    { ...evidence, candidateTokens: 151 },
    { ...evidence, candidateWarmTtftMs: 1400 },
    { ...evidence, cases: [{ ...evidence.cases[0], candidate: [true, true, false] }, ...evidence.cases.slice(1)] },
  ]) assert.equal(reviewCandidate(candidate, bad, expected).eligibleForReview, false)
})
