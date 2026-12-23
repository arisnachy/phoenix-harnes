import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { mkdtemp,writeFile,unlink,rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildH3WorldReceipt,diagnoseH3WorldEntity,h3WorldSchemaCorrection,h3WorldContinuityContext,loadH3WorldReceipt,saveH3WorldReceipt,type H3WorldObservationInput } from '../src/local-h3-world-state.ts'
import { observeH3WorldSamples } from '../src/local-h3-local-vision.ts'
const pixel=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489','hex')
const input=(ordinal:number,startFrame:number,previous?:H3WorldObservationInput['previous']):H3WorldObservationInput=>({
  candidateSha:'a'.repeat(64),ordinal,startFrame,endFrame:startFrame+96,decodedFrames:192,
  frames:[startFrame,startFrame+47,startFrame+95].map(frame=>({ frame,png:pixel })),...(previous?{ previous }:{}) })
const camera=(change='continuous')=>({ view:'front of cafe',axis:'east-west',mapping:'screen-left east',change })
const entity=(id:string,overrides={})=>({ id,role:'extra',identity:'Blue-shirt diner',visibility:'visible',
  visibilityReason:'Face and shirt visible',appearance:'blue shirt',location:{ space:'cafe',zone:'table',landmark:'table 2',grid:null },
  screen:[.3,.4],pose:'seated',action:'eating',motion:'unknown',destination:'unknown',holder:'unknown',...overrides })
const observed=(i:H3WorldObservationInput,entities:unknown[][],cut=false)=>({ complete:true,samples:i.frames.map((f,n)=>({
  frame:f.frame,camera:camera(cut&&n===0?'cut':'continuous'),entities:entities[n]??[] })) })
test('background diner keeps stable world identity and activity when camera cut reverses screen coordinates',()=>{
  const a=input(1,0)
  const first=buildH3WorldReceipt(a,observed(a,Array.from({ length:3 },()=>[entity('new-1')])))!
  assert.ok(first)
  assert.equal(first.samples[2]?.entities[0]?.id,'e1')
  const b=input(2,96,first)
  const second=buildH3WorldReceipt(b,observed(b,Array.from({ length:3 },()=>[entity('e1',{ screen:[.9,.4] })]),true))!
  assert.ok(second)
  assert.equal(second.samples[2]?.entities[0]?.action,'eating')
  assert.equal(second.samples[2]?.entities[0]?.location?.zone,'table')
  assert.equal(second.findings.length,0)
  assert.equal(second.previousReceiptSha,first.receiptSha)
  const noShow=buildH3WorldReceipt(b,observed(b,[[],[],[]],true))!
  assert.equal(noShow.samples[2]?.entities[0]?.visibility,'unknown')
  assert.equal(noShow.samples[2]?.entities[0]?.action,'unknown')
  assert.equal(noShow.lastKnown[0]?.entity.action,'eating')
  assert.equal(noShow.lastKnown[0]?.frame,95)
})
test('causal motion is supported by actual observed movement and destination, not a future plan',()=>{
  const a=input(1,0)
  const shots=[
    [entity('new-1',{ action:'walking',pose:'standing',motion:'towards door',destination:'doorway' })],
    [entity('new-1',{ action:'crossing doorway',pose:'standing',motion:'through door',destination:'patio',
      location:{ space:'cafe',zone:'doorway',landmark:'door A',grid:null } })],
    [entity('new-1',{ action:'standing',pose:'standing',location:{ space:'cafe',zone:'patio',landmark:'door A',grid:null } })]]
  const receipt=buildH3WorldReceipt(a,observed(a,shots))!
  assert.ok(receipt)
  assert.ok(receipt.transitions.some(t=>t.kind==='motion'&&t.evidence.includes('doorway')))
  assert.ok(receipt.transitions.some(t=>t.kind==='action'))
  const future=Object.assign({},a,{ planned:{ future:'character wearing a red shirt on moon' } })
  const memory=buildH3WorldReceipt(future,observed(a,shots))!
  assert.equal(memory.receiptSha,receipt.receiptSha)
  assert.ok(!h3WorldContinuityContext(memory).includes('red shirt'))
})
test('unexplained interior to exterior jump is flagged despite camera cut and matching identity',()=>{
  const a=input(1,0),first=buildH3WorldReceipt(a,observed(a,Array.from({ length:3 },()=>[entity('new-1')])))!
  const b=input(2,96,first)
  const second=buildH3WorldReceipt(b,observed(b,Array.from({ length:3 },()=>[entity('e1',{
    location:{ space:'outside',zone:'ladder',landmark:'dome',grid:null } })]),true))!
  assert.ok(second.findings.some(f=>f.kind==='contradiction'&&f.entity==='e1'))
})
test('fails closed on invented frame, unstable identity, ungrounded hidden position and forged previous receipt',()=>{
  const a=input(1,0),raw=observed(a,Array.from({ length:3 },()=>[entity('new-1')]))
  const first=buildH3WorldReceipt(a,raw)!
  assert.equal(buildH3WorldReceipt({ ...a,frames:[...a.frames.slice(0,2),{ frame:90,png:pixel }] },raw),undefined)
  assert.equal(buildH3WorldReceipt(a,observed(a,[[entity('new-1',{ visibility:'out-of-frame' })],[],[]])),undefined)
  const b=input(2,96,first)
  assert.equal(buildH3WorldReceipt(b,observed(b,[[entity('e1',{ identity:'Unknown different person' })],[],[]])),undefined)
  assert.equal(buildH3WorldReceipt({ ...b,previous:{ ...first,receiptSha:'b'.repeat(64) } },observed(b,[[],[],[]])),undefined)
})
test('observer uses exclusively local pinned route and exact decoded PNG evidence; no GPU execution',async()=>{
  const a=input(1,0)
  let calls=0
  const base={ baseURL:'http://127.0.0.1:17842/v1',manager:{ snapshot:()=>({ phase:'running',selectedModelId:'local' }),
    selectedModelMetadata:()=>({ id:'local',backend:'strata',vision:true }),waitForMediaRestore:async()=>{} },
  mediaLeaseReleased:()=>true,fetcher:async(url:unknown,opts?:RequestInit)=>{
    calls++
    assert.equal(String(url),'http://127.0.0.1:17842/v1/chat/completions')
    const body=JSON.parse(String(opts?.body))
    assert.equal(body.messages[1].content.filter((v:{ type:string })=>v.type==='image_url').length,3)
    return new Response(JSON.stringify({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(observed(a,
      Array.from({ length:3 },()=>[entity('new-1')])) ) } }] }))
  } }
  assert.ok(await observeH3WorldSamples(a,base,new AbortController().signal))
  assert.equal(await observeH3WorldSamples(a,{ ...base,mediaLeaseReleased:()=>false },new AbortController().signal),undefined)
  assert.equal(calls,1)
})

test('persistent checkpoint is immutable and bound to exact media, shot range and previous receipt',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'phoenix-h3-world-test-')),master=join(dir,'master.mp4'),path=join(dir,'shot.json')
  const media=Buffer.from('fixture bytes; not a decoded production video')
  const candidateSha=createHash('sha256').update(media).digest('hex')
  const a={ ...input(1,0),candidateSha }
  const receipt=buildH3WorldReceipt(a,observed(a,Array.from({ length:3 },()=>[entity('new-1')])))!
  const expected={ candidateSha,ordinal:1,startFrame:0,endFrame:96,previousReceiptSha:null }
  const signal=new AbortController().signal
  try{
    await writeFile(master,media)
    await saveH3WorldReceipt(path,master,receipt,signal)
    assert.deepEqual(await loadH3WorldReceipt(path,master,expected,signal),receipt)
    await assert.rejects(saveH3WorldReceipt(path,master,receipt,signal),{ code:'EEXIST' })
    await assert.rejects(loadH3WorldReceipt(path,master,{ ...expected,endFrame:95 },signal))
    await writeFile(master,Buffer.from('different candidate'))
    await assert.rejects(loadH3WorldReceipt(path,master,expected,signal))
  }finally{await unlink(path).catch(()=>{});await unlink(master).catch(()=>{});await rmdir(dir)}
})

test('reports exact safe schema issue and retries only once without inventing a chain',async()=>{
  const a=input(1,0)
  const opts={ baseURL:'http://127.0.0.1:17842/v1',manager:{ snapshot:()=>({ phase:'running',selectedModelId:'local' }),selectedModelMetadata:()=>({ id:'local',backend:'strata',vision:true }),waitForMediaRestore:async()=>{} },mediaLeaseReleased:()=>true }
  const diagnostics:unknown[]=[]
  let calls=0
  const receipt=await observeH3WorldSamples(a,{ ...opts,onDiagnostic:d=>diagnostics.push(d),fetcher:async(_url,init)=>{
    calls++
    const body=JSON.parse(String(init?.body))
    if(calls===2)assert.match(body.messages[0].content,/Muestra 1, entidad 1/)
    if(calls===2)assert.match(body.messages[0].content,/screen:.*normalizados/)
    const raw=calls===1?observed(a,[[entity('new-1',{ screen:null })],[],[]]):observed(a,[[entity('new-1')],[],[]])
    return new Response(JSON.stringify({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(raw) } }] }))
  } },new AbortController().signal)
  assert.ok(receipt)
  assert.deepEqual(diagnostics,[{ attempt:1,category:'schema',issue:{ code:'invalid-entity',sample:0,entity:0,details:[{ field:'screen',violation:'visible-requires-screen' }] } },{ attempt:2,category:'observed' }])
  assert.equal(calls,2)
})
test('an independent later observation preserves its explicit chain gap and cannot bridge another candidate',()=>{
  const b=input(2,96)
  const data=observed(b,[[entity('new-1')],[],[]])
  assert.equal(buildH3WorldReceipt(b,data),undefined)
  const receipt=buildH3WorldReceipt({ ...b,allowIndependentObservation:true },data)!
  assert.ok(receipt)
  assert.equal(receipt.chainStartOrdinal,2)
  assert.equal(receipt.previousReceiptSha,null)
  const c={ ...input(3,192,receipt),decodedFrames:288 }
  assert.equal(buildH3WorldReceipt(c,observed(c,[[],[],[]])),undefined)
  assert.match(h3WorldContinuityContext(receipt),/"chainStartOrdinal":2/)
  const wrong={ ...input(3,192,receipt),candidateSha:'b'.repeat(64),decodedFrames:288 }
  assert.equal(buildH3WorldReceipt(wrong,observed(wrong,[[],[],[]])),undefined)
})

test('entity schema diagnostics name exact fields, never values, and do not normalize observations',()=>{
  const a=input(1,0)
  const invalid=entity('new-1',{ visibility:'occluded',screen:[22,30],holder:'unrecognized secret',appearance:'untrusted raw detail',location:{ space:'unknown',zone:'cafe',landmark:'unknown',grid:[.5,.3] } })
  const issues=diagnoseH3WorldEntity(invalid)
  assert.ok(issues.some(x=>x.field==='screen'&&x.violation==='invalid-coordinate-pair'))
  assert.ok(issues.some(x=>x.field==='screen'&&x.violation==='hidden-must-be-null'))
  assert.ok(issues.some(x=>x.field==='location.grid'&&x.violation==='invalid-coordinate-triple'))
  assert.ok(issues.some(x=>x.field==='holder'&&x.violation==='invalid-holder-id'))
  assert.ok(issues.some(x=>x.field==='appearance'&&x.violation==='hidden-must-be-unknown'))
  const correction=h3WorldSchemaCorrection({ code:'invalid-entity',sample:2,entity:3,details:issues })
  assert.match(correction,/Muestra 3, entidad 4/)
  assert.ok(!correction.includes('unrecognized secret')&&!correction.includes('untrusted raw detail'))
  assert.equal(buildH3WorldReceipt(a,observed(a,[[invalid],[],[]])),undefined)
  const unclear=entity('new-1',{ location:{ space:'unknown',zone:'cafe',landmark:'unknown',grid:[.1,.2,.3] } })
  assert.deepEqual(diagnoseH3WorldEntity(unclear),[{ field:'location.grid',violation:'grid-without-landmarks' }])
})
