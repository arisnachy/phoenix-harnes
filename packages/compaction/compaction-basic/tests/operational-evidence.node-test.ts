import assert from 'node:assert/strict'
import { test } from 'node:test'
import { operationalEvidence, operationalEvidenceMatches, operationalEvidenceText } from '../src/operational-evidence.ts'

const goal = { seq: 1, type: 'goal/change', data: { operation: 'create', goal: {
  id: 'goal-A', revision: 1, objective: 'Fix the cut without changing approved shots', phase: 'active',
} } }
const gate = { seq: 2, type: 'goal/completion-gate', data: {
  goalId: 'goal-A', revision: 1, artifactFingerprint: 'master-sha256',
  checks: { requirements: 'pass' },
  evidenceLedger: [{ criterionId: 'shot-2', status: 'verified', evidence: ['receipt-2'] }],
} }

test('restores exact operational evidence from persisted canonical events and rejects tampering', () => {
  const events = [goal, gate, { seq: 3, type: 'assistant/message', data: { reasoning: 'private-not-consulted' } }]
  const snapshot = operationalEvidence(events)!
  assert.equal(operationalEvidenceMatches(snapshot, JSON.parse(JSON.stringify(events))), true)
  assert.match(operationalEvidenceText(snapshot), /receipt-2/)
  assert.match(operationalEvidenceText(snapshot), /Fix the cut without changing approved shots/)
  assert.doesNotMatch(operationalEvidenceText(snapshot), /private-not-consulted/)
  assert.equal(operationalEvidenceMatches({ ...snapshot, receipts: [] }, events), false)
  assert.equal(operationalEvidenceMatches(snapshot, [{ ...goal, data: { ...goal.data, goal: { ...goal.data.goal, phase: 'blocked' } } }, gate]), false)
})

test('false-pass or a newer revision invalidates the previous evidence', () => {
  const original = operationalEvidence([goal, gate])!
  const rejected = [goal, gate, { seq: 3, type: 'goal/false-pass', data: { goalId: 'goal-A', revision: 1 } }]
  assert.equal(operationalEvidenceMatches(original, rejected), false)
  assert.match(operationalEvidenceText(operationalEvidence(rejected)!), /"invalidated":true/)
  assert.doesNotMatch(operationalEvidenceText(operationalEvidence(rejected)!), /receipt-2/)
  const edited = [goal, gate, { ...goal, seq: 4, data: { ...goal.data, goal: { ...goal.data.goal, revision: 2 } } }]
  assert.equal(operationalEvidenceMatches(original, edited), false)
  assert.doesNotMatch(operationalEvidenceText(operationalEvidence(edited)!), /master-sha256/)
})

test('preserves the current mission goal lock and evidence without assistant reasoning', () => {
  const start = { seq: 5, type: 'hardness/kernel', data: { kind: 'started', missionId: 'm', revision: 1, status: 'ACTIVE',
    goal: { objective: 'Deliver', acceptanceCriteria: [{ id: 'verify', mandatory: true }] } } }
  const criteria = { seq: 6, type: 'hardness/kernel', data: { kind: 'criterion', missionId: 'm', revision: 1, criterionId: 'verify', status: 'TESTED', evidence: ['test-A'] } }
  const snapshot = operationalEvidence([start, criteria])!
  assert.match(operationalEvidenceText(snapshot), /"status":"TESTED"/)
  assert.match(operationalEvidenceText(snapshot), /test-A/)
  assert.match(operationalEvidenceText(snapshot), /"mandatory":true/)
  const recovered = [start, criteria, { seq: 7, type: 'hardness/kernel', data: { kind: 'resumed', missionId: 'm', revision: 1, status: 'ACTIVE' } }]
  assert.equal(operationalEvidenceMatches(snapshot, recovered), false)
  assert.equal(operationalEvidence([]), undefined)
})
