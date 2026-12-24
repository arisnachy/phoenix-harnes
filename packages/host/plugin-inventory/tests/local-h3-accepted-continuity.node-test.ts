import { formatAcceptedCinemaExperience, formatPhysicalCustodyEvidence } from '../src/local-h3-cinema-adaptive.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { buildH3WorldReceipt } from '../src/local-h3-world-state.ts'
import { buildAcceptedH3Continuity, selectLastApprovedWideAnchor, verifyAcceptedH3Continuity } from '../src/local-h3-accepted-continuity.ts'
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const h=(x:string)=>x.repeat(64)
function fixture(ordinal=1,scene='lighthouse'){
  const candidate={ attemptId:'attempt-a',planSha:h('a'),ordinal,shotId:'shot-'+ordinal,video:{ sha:h('b'),bytes:4 },latent:{ sha:h('c'),bytes:4 },...(ordinal>1?{ parent:{ ordinal:ordinal-1,acceptanceSha:h('e') } }:{}) }
  const candidateSha=hash(candidate),acceptanceSha=hash({ candidate,candidateSha })
  const pixel=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489','hex')
  const frames=[0,47,95].map(frame=>({ frame,png:pixel }))
  const entity=(id:string,role:string,identity:string,holder='unknown')=>({ id,role,identity,visibility:'visible',visibilityReason:'seen in frame',
    appearance:identity,location:{ space:'room',zone:'table',landmark:'table',grid:null },screen:[.3,.4],pose:'standing',action:'waiting',motion:'unknown',destination:'unknown',holder })
  const endpoint={ camera:{ view:'room',axis:'east',mapping:'screen left',change:'continuous',framing:'wide',lighting:'warm lamp' },entities:[
    entity('new-1','principal','green coat'),entity('new-2','extra','blue sweater'),entity('new-3','prop','brass key','new-1')] }
  const world=buildH3WorldReceipt({ candidateSha:candidate.video.sha,ordinal,startFrame:0,endFrame:96,decodedFrames:96,frames,
    ...(ordinal>1?{ allowIndependentObservation:true as const }:{}) },
  { complete:true,samples:frames.map(f=>({ ...endpoint,frame:f.frame })) })!
  return { accepted:{ candidate,candidateSha,acceptanceSha },retainedFrames:96,sceneKey:scene,world }
}
test('accepted endpoint preserves extra, prop, camera and observed light; sound remains unknown',()=>{
  const x=fixture(),r=buildAcceptedH3Continuity(x as never)
  assert.ok(r);assert.equal(r.endpoint?.entities.length,3)
  assert.equal(r.endpoint?.camera.framing,'wide');assert.equal(r.endpoint?.camera.lighting,'warm lamp')
  assert.equal(r.sound.status,'unverified');assert.equal(r.wideAnchor?.frame,95)
  assert.equal(r.endpoint?.identityScope,r.worldReceiptSha)
  assert.equal(r.source,'accepted-observation');assert.equal(verifyAcceptedH3Continuity(r),true)
})
test('wrong acceptance or evidence digest and different retained endpoint fail closed',()=>{
  const x=fixture()
  assert.equal(buildAcceptedH3Continuity({ ...x,accepted:{ ...x.accepted,acceptanceSha:h('9') } } as never),undefined)
  assert.equal(buildAcceptedH3Continuity({ ...x,world:{ ...x.world,receiptSha:h('9') } } as never),undefined)
  assert.equal(buildAcceptedH3Continuity({ ...x,retainedFrames:95 } as never)?.endpoint,undefined)
  assert.equal(buildAcceptedH3Continuity({ ...x,world:undefined } as never)?.endpoint,undefined)
})
test('return to a scene uses latest earlier accepted wide anchor only, never future or another scene',()=>{
  const a=buildAcceptedH3Continuity(fixture(1,'lighthouse') as never)!
  const b=buildAcceptedH3Continuity(fixture(2,'cafe') as never)!
  const c=buildAcceptedH3Continuity(fixture(3,'lighthouse') as never)!
  assert.equal(selectLastApprovedWideAnchor([a,b,c],{ revisionSha:h('a'),sceneKey:'lighthouse',beforeOrdinal:3 })?.ordinal,1)
  assert.equal(selectLastApprovedWideAnchor([a,b,c],{ revisionSha:h('a'),sceneKey:'lighthouse',beforeOrdinal:4 })?.ordinal,3)
  assert.equal(selectLastApprovedWideAnchor([a,b,c],{ revisionSha:h('9'),sceneKey:'lighthouse',beforeOrdinal:4 }),undefined)
  assert.equal(selectLastApprovedWideAnchor([{ ...c,receiptSha:h('9') }],{ revisionSha:h('a'),sceneKey:'lighthouse',beforeOrdinal:4 }),undefined)
})
test('sound evidence is independent from the visual plan and bound to the exact retained clock',()=>{
  const x=fixture()
  const a={ source:'independent-audio-observation',candidateSha:x.accepted.candidate.video.sha,startFrame:72,endFrame:96,description:'measured room tone' }
  const sound={ ...a,proofSha:hash(a) }
  assert.equal(buildAcceptedH3Continuity({ ...x,sound } as never)?.sound.status,'observed-sample')
  assert.equal(buildAcceptedH3Continuity({ ...x,sound:{ ...sound,endFrame:95 } } as never)?.sound.status,'unverified')
})

test('only real accepted endpoint receipts inform subsequent same-revision staging; no canon or audio certification',()=>{
  const a=buildAcceptedH3Continuity(fixture(1,'lighthouse') as never)!
  const b=buildAcceptedH3Continuity(fixture(2,'cafe') as never)!
  const c=buildAcceptedH3Continuity(fixture(3,'lighthouse') as never)!
  const context=formatAcceptedCinemaExperience([a,b,c],{ revisionSha:h('a'),beforeOrdinal:3,sceneKey:'lighthouse' })
  assert.match(context,/not artistic preference, lip sync, audio or canon approval/)
  assert.match(context,/same-scene observed history/)
  assert.match(context,/predecessor observation only/)
  assert.match(context,/blue sweater/)
  assert.match(context,/brass key/)
  assert.doesNotMatch(context,/"ordinal":3/)
  assert.equal(formatAcceptedCinemaExperience([a,b],{ revisionSha:h('9'),beforeOrdinal:3 }),'')
  assert.equal(formatAcceptedCinemaExperience([{ ...a,receiptSha:h('9') }],{ revisionSha:h('a'),beforeOrdinal:2 }),'')
})

test('last observed custody survives a close-up with no visible prop, without inventing its present location',()=>{
  const a=buildAcceptedH3Continuity(fixture(1,'lighthouse') as never)!
  const b=buildAcceptedH3Continuity({ ...fixture(2,'lighthouse'),world:undefined } as never)!
  const evidence=formatPhysicalCustodyEvidence([a,b],{ revisionSha:h('a'),beforeOrdinal:3 })
  assert.match(evidence,/brass key/)
  assert.match(evidence,/green coat/)
  assert.match(evidence,/last observed/)
  assert.match(evidence,/visible transfer/)
  assert.equal(formatPhysicalCustodyEvidence([a,b],{ revisionSha:h('9'),beforeOrdinal:3 }),'')
  assert.equal(formatPhysicalCustodyEvidence([a,b],{ revisionSha:h('a'),beforeOrdinal:1 }),'')
})
