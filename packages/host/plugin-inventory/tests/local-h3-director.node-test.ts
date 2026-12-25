import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assessLocalH3SpeechBudget, selectH3Director, type DirectorInput, type RuntimeProof } from '../src/local-h3-director.ts'

const sha = (s: string) => s.repeat(64)
const state = { location: 'hall', castSha: sha('a'), objectsSha: sha('b'), styleSha: sha('c') }
const pin = { gpu: 'RTX 3060 12GB', core: '0.47', checkpointSha: sha('d'), graphSha: sha('e'), workerSha: sha('f') }
const approved: RuntimeProof = { mode: 'pinned22', installed: true, available: true, evidence: 'approved', pin, maxImageRefs: 2 }
const candidate: RuntimeProof = { ...approved, mode: 'masked39', evidence: 'lab', cycle: 5 }
const latent = (mode: 'pinned22' | 'masked39') => ({
  mode, format: 'niko-h3-av-safetensors' as const, sha: sha('2'), verifiedBytesSha: sha('2'), clipSha: sha('1'),
  shotId: 'shot-1', planRevisionSha: sha('a'), bytes: 4096, path: 'accepted/a.safetensors',
  pin, fps: 24, sampleRate: 48000, rawFrames: mode === 'masked39' ? 141 : 158,
  videoSteps: mode === 'masked39' ? 42 : 47, audioSteps: mode === 'masked39' ? 235 : 263,
  ...(mode === 'masked39' ? { cycle: 5 } : {}),
})
const request: DirectorInput = {
  planRevisionSha: sha('a'), join: 'continue', start: state,
  predecessor: { shotId: 'shot-1', accepted: true, sha: sha('1'), end: state, latent: latent('pinned22') },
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
  const maskedRequest = { ...request, preference: 'masked39' as const, proofs: [promoted],
    predecessor: { ...request.predecessor!, latent: latent('masked39') } }
  const result = selectH3Director(maskedRequest)
  assert.equal(result.kind, 'render')
  if (result.kind === 'render') {
    assert.equal(result.mode, 'masked39')
    assert.equal(result.clocks.deliveredFrames, 102)
    assert.equal(result.clocks.deliveredSamples, 204000)
  }
  assert.equal(selectH3Director({ ...maskedRequest, proofs: [{ ...promoted, cycle: 4 }] }).kind, 'replan')
  assert.equal(selectH3Director({ ...maskedRequest, predecessor: { ...request.predecessor!, latent: { ...latent('masked39'), sha: '' } } }).kind, 'replan')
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


test('requires exact accepted AV ancestry for both modes and plans an untrimmed first masked base', () => {
  const promoted = { ...candidate, evidence: 'approved' as const }
  const result = selectH3Director({ ...request, join: 'scene-change', proofs: [approved, promoted] })
  assert.equal(result.kind, 'render')
  if (result.kind === 'render') {
    assert.equal(result.mode, 'masked39')
    assert.equal(result.clocks.rawFrames, 141)
    assert.equal(result.clocks.trimHead, 0)
  }
  const masked = { ...request, proofs: [approved, promoted], predecessor: { ...request.predecessor!, latent: latent('masked39') } }
  const continued = selectH3Director(masked)
  assert.equal(continued.kind, 'render')
  if (continued.kind === 'render') assert.equal(continued.mode, 'masked39')
  assert.equal(selectH3Director({ ...masked, proofs: [approved] }).kind, 'replan')
  assert.deepEqual(selectH3Director({ ...masked, proofs: [promoted, approved] }), continued)
  assert.equal(selectH3Director({ ...request, predecessor: { ...request.predecessor!,
    latent: { ...latent('pinned22'), verifiedBytesSha: sha('8') } },
  }).kind, 'replan')
  for (const broken of [
    { ...latent('masked39'), rawFrames: 158 },
    { ...latent('masked39'), videoSteps: 47 },
    { ...latent('masked39'), audioSteps: 234 },
    { ...latent('masked39'), fps: 30 },
    { ...latent('masked39'), clipSha: sha('9') },
    { ...latent('masked39'), shotId: 'other-shot' },
    { ...latent('masked39'), planRevisionSha: sha('9') },
    { ...latent('masked39'), verifiedBytesSha: sha('9') },
    { ...latent('masked39'), cycle: 4 },
    { ...latent('masked39'), path: '../foreign-latent.safetensors' },
    { ...latent('masked39'), pin: { ...pin, core: 'other' } },
  ]) assert.equal(selectH3Director({ ...masked, predecessor: { ...request.predecessor!, latent: broken } }).kind, 'replan')
  assert.equal(selectH3Director({ ...request, predecessor: { shotId: 'shot-1', accepted: true, end: state, sha: sha('1') } }).kind, 'replan')
})

test('replans whispered Spanish mystery dialogue that does not fit a six-second shot', () => {
  const dialogue = 'Si el reloj vuelve a sonar esta noche, no dejes que nadie abra esa puerta.'
  const input = { dialogue, durationSeconds: 6, language: 'es-DO', delivery: 'susurrando' }
  const result = assessLocalH3SpeechBudget(input)
  assert.equal(result.status, 'replan')
  assert.ok(result.availableSeconds < 6)
  assert.ok(result.words > result.maxWords)
  assert.equal(input.dialogue, dialogue)
  assert.equal(assessLocalH3SpeechBudget({ ...input, dialogue: 'No abras, Yaritza.' }).status, 'ok')
})

test('uses actual usable duration and explicit slow English delivery for animated sci-fi', () => {
  const input = { dialogue: 'Commander, the last shuttle is ready and the entire crew is waiting for your signal to depart now.', durationSeconds: 6, language: 'English', delivery: 'says it slowly' }
  assert.equal(assessLocalH3SpeechBudget(input).status, 'replan')
  assert.equal(assessLocalH3SpeechBudget({ ...input, durationSeconds: 15 }).status, 'ok')
  assert.equal(assessLocalH3SpeechBudget({ ...input, dialogue: 'Go, X Æ A-12.' }).status, 'ok')
  assert.equal(assessLocalH3SpeechBudget({ ...input, dialogue: '', durationSeconds: 0 }).status, 'ok')
})

test('native Original admission requires an exact duration proof and cannot authorize a latent sequel',()=>{
  const { predecessor:_prior,...base }=request
  const originalPin={ ...pin,checkpointSha:'9255f52b6677845ad238f20dfaafa94727053694127ab7f255c048f0f9365779' }
  const qualification={ seconds:12 as const,rawFrames:294,proofSha:sha('1'),graphPolicySha:sha('2') }
  const proof:RuntimeProof={ ...approved,pin:originalPin,nativeQualification:qualification }
  const input:DirectorInput={ ...base,join:'cut',pin:originalPin,nativeQualification:qualification,proofs:[proof] }
  const result=selectH3Director(input)
  assert.equal(result.kind,'render')
  if(result.kind==='render')assert.equal(result.clocks.deliveredFrames,294)
  assert.equal(selectH3Director({ ...input,proofs:[{ ...approved,pin:originalPin }] }).kind,'replan')
  assert.equal(selectH3Director({ ...input,join:'continue',predecessor:request.predecessor! }).kind,'replan')
  assert.equal(selectH3Director({ ...input,nativeQualification:{ ...qualification,rawFrames:362 } }).kind,'replan')
  assert.equal(selectH3Director({ ...input,proofs:[{ ...proof,evidence:'lab' }] }).kind,'replan')
  assert.equal(selectH3Director({ ...input,proofs:[{ ...proof,nativeQualification:{ ...qualification,proofSha:sha('3') } }] }).kind,'replan')
})
