import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { verifyH3FocusedPortrait, describeH3PortraitSubject } from '../src/local-h3-local-vision.ts'
const source=Buffer.from('89504e470d0a1a0a0000000d49484452000004000000040008060000001f15c489','hex')
const portrait=Buffer.from(source);portrait[24]=9
const sha=(value:Buffer)=>createHash('sha256').update(value).digest('hex')
const id='strata:qwen4-test'
const manager={ snapshot:()=>({ phase:'running',selectedModelId:id }),selectedModelMetadata:()=>({ backend:'strata',id,vision:true }),waitForMediaRestore:async()=>{} }
const common={ manager,baseURL:'http://127.0.0.1:17842/v1',mediaLeaseReleased:()=>true }
const signal=new AbortController().signal
const proof={ decision:'match',aHair:'long dark hair',bHair:'long dark hair',aClothing:'cream sweater',bClothing:'cream sweater',headComplete:true,visiblePeopleB:1 }
const input={ source,portrait,subject:'Elena',scene:'Elena (long dark hair, cream sweater) next to Mateo.' }
const answer=(v:unknown)=>Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(v) } }] })
test('focused generated portrait uses actual source, named actor and exact candidate, with pinned provenance',async()=>{
  const result=await verifyH3FocusedPortrait(input,{ ...common,fetcher:async(_url,opts)=>{
    const q=JSON.parse(String(opts?.body));assert.equal(q.model,id);const content=q.messages[1].content
    assert.match(content[0].text,/Elena/);assert.match(content[0].text,/Mateo/)
    assert.equal(content[1].image_url.url,'data:image/png;base64,'+source.toString('base64'))
    assert.equal(content[3].image_url.url,'data:image/png;base64,'+portrait.toString('base64'))
    return answer(proof)
  } },signal)
  assert.equal(result.status,'match');assert.equal(result.sourceSha,sha(source));assert.equal(result.portraitSha,sha(portrait));assert.equal(result.modelId,id)
})
test('rejects swapped, incomplete, multi-person and malformed proof',async()=>{
  for(const [v,status] of [[{ ...proof,decision:'mismatch' },'mismatch'],[{ ...proof,headComplete:false },'mismatch'],[{ ...proof,visiblePeopleB:2 },'mismatch'],[{ ...proof,decision:'unclear' },'unclear'],[{ ...proof,aHair:'' },'unclear'],[{ ...proof,unexpected:true },'unclear']] as const){
    const result=await verifyH3FocusedPortrait(input,{ ...common,fetcher:async()=>answer(v) },signal);assert.equal(result.status,status)
  }
})
test('no comparison if candidate equals source or route changes',async()=>{
  let calls=0;const fetcher:typeof fetch=async()=>{calls++;return answer(proof)}
  assert.equal((await verifyH3FocusedPortrait({ ...input,portrait:source },{ ...common,fetcher },signal)).status,'unclear')
  assert.equal((await verifyH3FocusedPortrait(input,{ ...common,mediaLeaseReleased:()=>false,fetcher },signal)).status,'unclear');assert.equal(calls,0)
})

test('describes exactly one observed named actor without copying scene actions into image instructions',async()=>{
  const body={ match:'unique',subject:'Elena',appearance:'young woman',hair:'long dark hair',clothing:'cream knitted sweater',position:'left' }
  const result=await describeH3PortraitSubject({ source,subject:'Elena',scene:input.scene },{ ...common,fetcher:async()=>answer(body) },signal)
  assert.equal(result?.description,'young woman, long dark hair, cream knitted sweater on the left');assert.equal(result?.sourceSha,sha(source))
  for(const value of [{ ...body,match:'ambiguous' },{ ...body,subject:'Mateo' },{ ...body,clothing:'x'.repeat(81) }]){
    assert.equal(await describeH3PortraitSubject({ source,subject:'Elena',scene:input.scene },{ ...common,fetcher:async()=>answer(value) },signal),undefined)
  }
})

test('focused identity recognizes named animal actors and counts them instead of requiring human hair and garments',async()=>{
  const result=await verifyH3FocusedPortrait({ ...input,subject:'Mañango',scene:'A white grey cartoon cat with one pink bow sits beside Abril.' },
    { ...common,fetcher:async(_url,opts)=>{
      const q=JSON.parse(String(opts?.body))
      const system=q.messages[0].content
      assert.match(system,/fur pattern/i)
      assert.match(system,/visiblePeopleB counts all visible actors/i)
      assert.match(system,/animals and fictional characters/i)
      return answer({ ...proof,aHair:'white grey fur',bHair:'white grey fur',aClothing:'pink bow',bClothing:'pink bow' })
    } },signal)
  assert.equal(result.status,'match')
})

void test('retry only inconclusive portrait comparisons once without a new render',async()=>{
  for(const [decisions,expected,count] of [
    [['unclear','match'],'match',2], [['unclear','unclear'],'unclear',2],
    [['mismatch','match'],'mismatch',1], [['match'],'match',1],
  ] as const){
    let calls=0
    const result=await verifyH3FocusedPortrait(input,{ ...common,fetcher:async()=>answer({ ...proof,decision:decisions[calls++] }) },signal)
    assert.equal(result.status,expected)
    assert.equal(calls,count)
  }
})
