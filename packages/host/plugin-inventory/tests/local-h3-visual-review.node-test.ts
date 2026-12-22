import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { inspectH3CandidateVisual, type VisualFrame, type VisualInput } from '../src/local-h3-visual-review.ts'

const tinyPng = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex')
const ref = { png: tinyPng, sha: createHash('sha256').update(tinyPng).digest('hex') }
const signal = new AbortController().signal
const shot: VisualInput = {
  candidateSha: 'a'.repeat(64), storyBoard: 'Ana abre la puerta azul. La luz ámbar y el reloj no cambian.',
  references: [{ label: 'Escenario', ...ref }], rawFrames: 158, trimHead: 22, trimTail: 0,
  speech: { speaker: 'Ana', startFrame: 48, endFrame: 90 },
}
const evidence = (frame: number) => (['cast', 'props', 'style', 'continuity', 'mouth'] as const)
  .map(check => ({ check, decision: 'match' as const, frames: check === 'continuity' || check === 'props' || check === 'style' ? [22, frame, 157] : [frame],
    reason: 'Visible en este fotograma.', ...(check === 'mouth' ? { speaker: 'Ana', mouthClaim: { frame, interval: 'inside', observation: 'expected-speaking' } } : {}) }))

test('waits for restored local vision, then inspects exact retained frames with the reference bytes', async () => {
  const steps: string[] = []
  const result = await inspectH3CandidateVisual(shot, {
    waitForMediaRestore: async () => { steps.push('restored'); return true },
    localVisionAvailable: async () => { steps.push('local vision'); return true },
    extract: async (numbers) => {
      steps.push('frames')
      assert.deepEqual(numbers, [22, 24, 48, 58, 68, 78, 89, 157])
      return numbers.map(frame => ({ frame, png: tinyPng }))
    },
    reviewLocal: async (input) => {
      steps.push('review')
      assert.equal(input.references[0]?.png, tinyPng)
      assert.match(input.storyBoard, /puerta azul/u)
      assert.match(input.instructions, /No verifiques sincronización/u)
      assert.deepEqual(input.speech, { speaker: 'Ana', startFrame: 48, endFrame: 90 })
      return { findings: evidence(68) }
    },
  }, signal)
  assert.deepEqual(steps, ['restored', 'local vision', 'frames', 'review'])
  assert.equal(result.status, 'consistent-samples')
  assert.equal(result.candidateSha, shot.candidateSha)
  assert.equal(result.lipSyncVerified, false)
})

test('fails closed on missing vision, missing selected frame or fabricated evidence', async () => {
  const fail = async () => { throw Error('unexpected call') }
  const deps = { waitForMediaRestore: async () => true, localVisionAvailable: async () => true,
    extract: async (numbers: readonly number[]): Promise<VisualFrame[]> => numbers.map(frame => ({ frame, png: tinyPng })),
    reviewLocal: async () => ({ findings: evidence(999) }) }
  assert.equal((await inspectH3CandidateVisual(shot, { ...deps, localVisionAvailable: async () => false, extract: fail }, signal)).status,
    'not-certified')
  assert.equal((await inspectH3CandidateVisual(shot, { ...deps, extract: async () => [], reviewLocal: fail }, signal)).status,
    'not-certified')
  assert.equal((await inspectH3CandidateVisual(shot, deps, signal)).status, 'not-certified')
  assert.equal((await inspectH3CandidateVisual(shot, {
    ...deps, waitForMediaRestore: async () => false, localVisionAvailable: fail,
  }, signal)).status, 'not-certified')
  const bug = await inspectH3CandidateVisual(shot, {
    ...deps, reviewLocal: async () => ({ findings: evidence(68).map(x => x.check === 'props'
      ? { ...x, decision: 'mismatch', reason: 'El reloj cambió de forma.' } : x) }),
  }, signal)
  assert.equal(bug.status, 'visual-mismatch')
  assert.equal(bug.lipSyncVerified, false)
  const wrongSubject = await inspectH3CandidateVisual(shot, {
    ...deps, reviewLocal: async () => ({ findings: evidence(68).map(x => x.check === 'mouth' ? { ...x, speaker: 'Luis' } : x) }),
  }, signal)
  assert.equal(wrongSubject.status, 'not-certified')

})

test('host computes the half-open ASR interval, so frame 122 in [30,123) cannot be an outside-mouth mismatch',async()=>{
  const measured:VisualInput={ ...shot,speech:{ speaker:'Ana',startFrame:30,endFrame:123 } }
  const deps={ waitForMediaRestore:async()=>true,localVisionAvailable:async()=>true,
    extract:async(numbers:readonly number[])=>numbers.map(frame=>({ frame,png:tinyPng })) }
  const cases=[
    { decision:'mismatch',speaker:'Ana',mouthClaim:{ frame:122,interval:'outside',observation:'expected-speaking' },expected:'not-certified' },
    { decision:'mismatch',speaker:'Ana',mouthClaim:{ frame:122,interval:'inside',observation:'expected-speaking' },expected:'not-certified' },
    { decision:'match',speaker:'Ana',mouthClaim:{ frame:122,interval:'inside',observation:'expected-speaking' },expected:'consistent-samples' },
    { decision:'mismatch',speaker:'Luis',mouthClaim:{ frame:122,interval:'inside',observation:'other-speaking' },expected:'visual-mismatch' },
    { decision:'mismatch',speaker:'Ana',mouthClaim:{ frame:157,interval:'outside',observation:'expected-speaking' },expected:'not-certified' },
    { decision:'match',speaker:'Ana',mouthClaim:{ frame:121,interval:'inside',observation:'expected-speaking' },expected:'not-certified' },
  ] as const
  for(const c of cases){
    const result=await inspectH3CandidateVisual(measured,{ ...deps,reviewLocal:async()=>({ findings:evidence(122).map(x=>x.check==='mouth'
      ?{ ...x,decision:c.decision,speaker:c.speaker,frames:[c.mouthClaim.frame===157?157:122],
        mouthClaim:c.mouthClaim,reason:'El fotograma 122 está fuera del intervalo.' }:x) }) },signal)
    assert.equal(result.status,c.expected,JSON.stringify(c))
    assert.equal(result.lipSyncVerified,false)
    if(c.expected==='not-certified'&&'findings' in result)
      assert.equal(result.findings.find(x=>x.check==='mouth')?.decision,'unclear')
  }
})

test('recoverable timing plus inconclusive visual evidence is not a confirmed defective take',async()=>{
  const { h3ConfirmedReviewMismatch } = await import('../src/local-h3-visual-review.ts')
  assert.equal(h3ConfirmedReviewMismatch('not-certified', true, true),false)
  assert.equal(h3ConfirmedReviewMismatch('consistent-samples', true, true),true)
  assert.equal(h3ConfirmedReviewMismatch('visual-mismatch', true, false),true)
  assert.equal(h3ConfirmedReviewMismatch('not-certified', false, false),true)
  assert.equal(h3ConfirmedReviewMismatch('not-certified', 'review', false),false)
})
