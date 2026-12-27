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
const states=(frames:readonly number[])=>frames.map((frame,i)=>({ frame,observation:i===2?'open':'closed' }))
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
    ...deps, reviewLocal: async () => ({ findings: evidence(68).map(x => x.check === 'mouth' ? { ...x, mouthStates:states(speechFrames).map(s=>({ ...s,observation:'unclear' })) } : x) }),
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
  const states=frames.map((frame,i)=>({ frame,observation:[2,3].includes(i)?'open':'closed' }))
  const speech={ speaker:'Mira',startFrame:74,endFrame:154 }
  assert.equal(assessH3MouthSampleStates(states,frames,speech)?.decision,'match')
  assert.equal(assessH3MouthSampleStates(states.map(s=>({ ...s,observation:'closed' })),frames,speech)?.decision,'unclear')
  assert.equal(assessH3MouthSampleStates(states.map(s=>({ ...s,observation:'unclear' })),frames,speech)?.decision,'unclear')
  assert.equal(assessH3MouthSampleStates(states.map(s=>({ ...s,frame:s.frame===133?154:s.frame })),frames,speech),undefined)
  assert.equal(assessH3MouthSampleStates(states.map(s=>({ ...s,observation:s.observation==='open'?'other-open':'other-closed',otherSpeaker:'Luis' })),frames,speech)?.decision,'mismatch')
  assert.equal(assessH3MouthSampleStates(states.map(s=>({ ...s,observation:'unclear' })),frames,speech)?.decision,'unclear')
})

test('a bounded visual-only master seam can use true frame numbers beyond a single clip',async()=>{
  const frames=[714,719,720,721,726]
  const { speech:_speech,...base }=shot
  const input:VisualInput={ ...base,rawFrames:1440,trimHead:714,trimTail:1440-727,visualOnly:true,
    boundaryFrame:720,sampleOrdinals:frames }
  let actual:readonly number[]=[]
  const result=await inspectH3CandidateVisual(input,{
    waitForMediaRestore:async()=>true,localVisionAvailable:async()=>true,
    extract:async(numbers)=>{actual=numbers;return numbers.map(frame=>({ frame,png:tinyPng }))},
    reviewLocal:async()=>({ findings:['cast','props','style','continuity'].map(check=>({ check,decision:'match',frames:[719,720],
      reason:'Same observed identity and physical state.' })) }),
  },signal)
  assert.deepEqual(actual,frames);assert.equal(result.status,'consistent-samples')
})

test('retained temporal panels include exactly 39 sequential real frames, never discarded handles',async()=>{
  const { collectH3RetainedTail,h3RetainedTailOrdinals }=await import('../src/local-h3-visual-review.ts')
  const img=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489','hex')
  const requested:number[][]=[],panels:string[][]=[]
  const result=await collectH3RetainedTail(158,143,async (frames)=>{
    requested.push([...frames]);return frames.map(frame=>({ frame,png:img }))
  },async (frames)=>{panels.push(frames.map(f=>f.label));return img})
  assert.deepEqual(requested.flat(),Array.from({ length:39 },(_,i)=>105+i))
  assert.ok(requested.every(batch=>batch.length<=8))
  assert.deepEqual(result.map(v=>[v.firstFrame,v.lastFrame]),[[105,117],[118,130],[131,143]])
  assert.deepEqual(panels.flat(),requested.flat().map(f=>'F'+f))
  assert.deepEqual(h3RetainedTailOrdinals(12,5),[0,1,2,3,4,5])
  await assert.rejects(collectH3RetainedTail(158,143,async frames=>frames.slice(1).map(frame=>({ frame,png:img })),async()=>img),
    /incompleto/)
  await assert.rejects(collectH3RetainedTail(158,143,async frames=>[...frames].reverse().map(frame=>({ frame,png:img })),async()=>img),
    /orden/)
})

// Repair prompts combine the validated replacement scene, direction and style.
// Keep the complete approved anchor; the reviewer must not silently truncate it.
test('review accepts complete bounded repair anchor and reports oversized fields before vision', async () => {
  const openingAnchor='A'.repeat(2350)
  const input:VisualInput={ ...shot,timeline:{ ordinal:2,previousScene:'Previous shot',futureScenes:[],openingAnchor,visibleCast:['Ana','Luis'] } }
  let called=false
  const deps={ waitForMediaRestore:async()=>true,localVisionAvailable:async()=>true,
    extract:async(numbers:readonly number[])=>numbers.map(frame=>({ frame,png:tinyPng })),
    reviewLocal:async (request:{ timeline?:{ openingAnchor?:string } })=>{
      called=true
      assert.equal(request.timeline?.openingAnchor,openingAnchor)
      return { findings:evidence(68) }
    } }
  const result=await inspectH3CandidateVisual(input,deps,signal)
  assert.equal(called,true)
  assert.notEqual(result.reason,'Plan o referencia incompleta.')
  called=false
  const rejected=await inspectH3CandidateVisual({ ...input,timeline:{ ...input.timeline!,openingAnchor:'A'.repeat(5000) } },deps,signal)
  assert.equal(called,false)
  assert.match(rejected.reason??'',/apertura/iu)
})

void test('one denser retained-frame review resolves narrative uncertainty without accepting unobserved action',async()=>{
  const { speech:_speech,...silentShot }=shot
  const input:VisualInput={ ...silentShot,trimHead:0,trimTail:14,
    timeline:{ ordinal:2,futureScenes:[] },recheckUnclearNarrative:true }
  for(const verdict of ['mismatch','match','unclear'] as const){
    const windows:number[][]=[]
    const res=await inspectH3CandidateVisual(input,{
      waitForMediaRestore:async()=>true,localVisionAvailable:async()=>true,
      extract:async (numbers)=>{windows.push([...numbers]);return numbers.map(frame=>({ frame,png:tinyPng }))},
      reviewLocal:async (req)=>{
        const frames=req.frames.map(f=>f.frame)
        return { findings:['cast','props','style','continuity','narrative'].map(check=>({
          check,decision:check==='narrative'?(windows.length===1?'unclear':verdict):'match',
          frames,reason:'Observed retained frame evidence.',
        })) }
      },
    },signal)
    assert.deepEqual(windows,[[0,71,143],[0,35,71,107,143]])
    assert.equal(res.status,verdict==='mismatch'?'visual-mismatch':verdict==='match'?'consistent-samples':'not-certified')
    assert.equal(res.candidateSha,input.candidateSha)
    assert.equal(res.lipSyncVerified,false)
  }
})
void test('a denser narrative review cannot override another visual failure or certify missing speech bounds',async()=>{
  const { speech:_speech,...silentShot }=shot
  const input:VisualInput={ ...silentShot,trimHead:0,trimTail:14,
    timeline:{ ordinal:2,futureScenes:[] },recheckUnclearNarrative:true }
  for(const speechExpected of [false,true]){
    let reviews=0
    const verdict=await inspectH3CandidateVisual({ ...input,speechExpected },{
      waitForMediaRestore:async()=>true,localVisionAvailable:async()=>true,
      extract:async numbers=>numbers.map(frame=>({ frame,png:tinyPng })),
      reviewLocal:async (req)=>{
        reviews++
        return { findings:['cast','props','style','continuity','narrative'].map(check=>({
          check,decision:reviews===1&&check==='narrative'?'unclear':reviews===2&&check==='props'?'mismatch':'match',
          frames:req.frames.map(f=>f.frame),reason:'Observed evidence.',
        })) }
      },
    },signal)
    assert.equal(verdict.status,'not-certified')
    assert.equal(reviews,speechExpected?1:2)
  }
})
