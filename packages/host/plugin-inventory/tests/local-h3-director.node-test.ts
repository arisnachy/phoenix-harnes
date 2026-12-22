import assert from 'node:assert/strict'
import { test } from 'node:test'
import { selectH3Director, type DirectorInput, type RuntimeProof } from '../src/local-h3-director.ts'

const sha = (s: string) => s.repeat(64)
const state = { location: 'hall', castSha: sha('a'), objectsSha: sha('b'), styleSha: sha('c') }
const pin = { gpu: 'RTX 3060 12GB', core: '0.47', checkpointSha: sha('d'), graphSha: sha('e'), workerSha: sha('f') }
const approved: RuntimeProof = { mode: 'pinned22', installed: true, available: true, evidence: 'approved', pin, maxImageRefs: 2 }
const candidate: RuntimeProof = { ...approved, mode: 'masked39', evidence: 'lab', cycle: 5 }
const request: DirectorInput = {
  join: 'continue', start: state,
  predecessor: { accepted: true, sha: sha('1'), end: state, latentSha: sha('2') },
  references: [{ label: 'cast', role: 'group', sha: sha('3') }, { label: 'Ana', role: 'speaker', sha: sha('4') }],
  speech: { speaker: 'Ana', voiceId: 'ana-do', literal: 'Mira la puerta.', startFrame: 48, endFrame: 90 },
  sampleRate: 48000, fps: 24, pin, proofs: [candidate, approved],
}

test('selects verified pinned22 by default, never accidentally promoting lab or uninstalled methods', () => {
  const result = selectH3Director(request)
  assert.equal(result.kind, 'render')
  if (result.kind === 'render') {
    assert.equal(result.mode, 'pinned22')
    assert.deepEqual(result.clocks, { fps: 24, sampleRate: 48000, rawFrames: 158, trimHead: 22, trimTail: 0,
      deliveredFrames: 136, deliveredSamples: 272000 })
    assert.equal(result.carrySpeechAudio, false)
  }
  assert.equal(selectH3Director({ ...request, proofs: [{ ...approved, installed: false }] }).kind, 'replan')
  assert.equal(selectH3Director({ ...request, pin: { ...pin, workerSha: sha('0') } }).kind, 'replan')
  assert.equal(selectH3Director({ ...request, preference: 'masked39' }).kind, 'replan')
})

test('admits exact masked39 only when promoted against the live pin and mask cycle', () => {
  const promoted = { ...candidate, evidence: 'approved' as const }
  const result = selectH3Director({ ...request, preference: 'masked39', proofs: [promoted] })
  assert.equal(result.kind, 'render')
  if (result.kind === 'render') {
    assert.equal(result.mode, 'masked39')
    assert.equal(result.clocks.deliveredFrames, 102)
    assert.equal(result.clocks.deliveredSamples, 204000)
  }
  assert.equal(selectH3Director({ ...request, preference: 'masked39', proofs: [{ ...promoted, cycle: 4 }] }).kind, 'replan')
  assert.equal(selectH3Director({ ...request, preference: 'masked39', proofs: [promoted],
    predecessor: { ...request.predecessor!, latentSha: '' } }).kind, 'replan')
})

test('distinguishes deliberate cut from a reset and fails closed on unsafe reference, clocks or dialogue', () => {
  const cut = selectH3Director({ ...request, join: 'cut' })
  assert.equal(cut.kind, 'render')
  if (cut.kind === 'render') {
    assert.equal(cut.clocks.trimHead, 0)
    assert.equal(cut.predecessorSha, undefined)
  }
  assert.equal(selectH3Director({ ...request, join: 'cut', start: { ...state, location: 'elsewhere' } }).kind, 'replan')
  assert.equal(selectH3Director({ ...request, join: 'scene-change', start: { ...state, location: 'elsewhere' } }).kind, 'render')
  assert.equal(selectH3Director({ ...request, speech: { ...request.speech!, startFrame: 23 } }).kind, 'replan')
  assert.equal(selectH3Director({ ...request, speech: { ...request.speech!, endFrame: 158 } }).kind, 'replan')
  assert.equal(selectH3Director({ ...request, sampleRate: 44100 }).kind, 'replan')
  assert.equal(selectH3Director({ ...request, references: request.references.slice(0, 1) }).kind, 'replan')
  assert.equal(selectH3Director({ ...request, references: [...request.references, { label: 'door', role: 'group', sha: sha('5') }] }).kind, 'replan')
})
