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
const speechFrames=[48,58,68,78,89]
const states=(frames:readonly number[])=>frames.map((frame,i)=>({ frame,identity:'expected',mouth:i===2?'open':'closed',other:'none',otherSpeaker:'' }))
const evidence = (frame: number) => (['cast', 'props', 'style', 'continuity', 'mouth'] as const)
  .map(check => ({ check, decision: 'match' as const,
    frames: check==='mouth'?speechFrames:check === 'continuity' || check === 'props' || check === 'style' ? [22, frame, 157] : [frame],
    reason: 'Visible en este fotograma.', ...(check === 'mouth' ? { mouthStates:states(speechFrames) } : {}) }))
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
    ...deps, reviewLocal: async () => ({ findings: evidence(68).map(x => x.check === 'mouth' ? { ...x, mouthStates:states(speechFrames).map(s=>({ ...s,identity:'unclear',mouth:'unclear' })) } : x) }),
  }, signal)
  assert.equal(wrongSubject.status, 'not-certified')

})

test('host computes half-open ASR without a model speech inference, and never treats end-exclusive frame as evidence',async()=>{
  const measured:VisualInput={ ...shot,speech:{ speaker:'Ana',startFrame:30,endFrame:123 } }
  const deps={ waitForMediaRestore:async()=>true,localVisionAvailable:async()=>true,
    extract:async(numbers:readonly number[])=>numbers.map(frame=>({ frame,png:tinyPng })) }
  const frames=[30,53,76,99,122]
  const valid=await inspectH3CandidateVisual(measured,{ ...deps,reviewLocal:async()=>({ findings:evidence(122).map(x=>x.check==='mouth'
    ?{ ...x,frames,mouthStates:states(frames),reason:'El fotograma 122 está fuera del intervalo.' }:x) }) },signal)
  assert.equal(valid.status,'consistent-samples')
  assert.equal(valid.lipSyncVerified,false)
  const invalid=await inspectH3CandidateVisual(measured,{ ...deps,reviewLocal:async()=>({ findings:evidence(122).map(x=>x.check==='mouth'
    ?{ ...x,frames,mouthStates:states(frames).map(s=>s.frame===122?{ ...s,frame:123 }:s) }:x) }) },signal)
  assert.equal(invalid.status,'not-certified')
})
test('recoverable timing plus inconclusive visual evidence is not a confirmed defective take',async()=>{
  const { h3ConfirmedReviewMismatch } = await import('../src/local-h3-visual-review.ts')
  assert.equal(h3ConfirmedReviewMismatch('not-certified', true, true),false)
  assert.equal(h3ConfirmedReviewMismatch('consistent-samples', true, true),true)
  assert.equal(h3ConfirmedReviewMismatch('visual-mismatch', true, false),true)
  assert.equal(h3ConfirmedReviewMismatch('not-certified', false, false),true)
  assert.equal(h3ConfirmedReviewMismatch('not-certified', 'review', false),false)
})

test('actual Mira mouth sample pattern confirms visible contrast, not lip synchronization',async()=>{
  const { assessH3MouthSampleStates }=await import('../src/local-h3-visual-review.ts')
  const frames=[74,93,113,133,153]
  const states=frames.map((frame,i)=>({ frame,identity:'expected',mouth:[2,3].includes(i)?'open':'closed',other:'none',otherSpeaker:'' }))
  const speech={ speaker:'Mira',startFrame:74,endFrame:154 }
  assert.equal(assessH3MouthSampleStates(states,frames,speech)?.decision,'match')
  assert.equal(assessH3MouthSampleStates(states.map(s=>({ ...s,mouth:'closed' })),frames,speech)?.decision,'unclear')
  assert.equal(assessH3MouthSampleStates(states.map(s=>({ ...s,other:'unclear' })),frames,speech)?.decision,'unclear')
  assert.equal(assessH3MouthSampleStates(states.map(s=>({ ...s,frame:s.frame===133?154:s.frame })),frames,speech),undefined)
  assert.equal(assessH3MouthSampleStates(states.map(s=>({ ...s,mouth:'closed',other:s.mouth,otherSpeaker:'Luis' })),frames,speech)?.decision,'mismatch')
  assert.equal(assessH3MouthSampleStates(states.map(s=>({ ...s,other:s.mouth,otherSpeaker:'Luis' })),frames,speech)?.decision,'unclear')
})
