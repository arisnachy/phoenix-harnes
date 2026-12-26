import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { findH3SpeakerCrop } from '../src/local-h3-local-vision.ts'
const selectedModelId='strata:qwen4-test'
const png=Buffer.from('89504e470d0a1a0a0000000d49484452000004000000040008060000001f15c489','hex')
const input={ png,sha:createHash('sha256').update(png).digest('hex'),speaker:'Manango',traits:'A cartoon cat with white fur and gray forehead, one pink bow.' }
const manager={ snapshot:()=>({ phase:'running',selectedModelId }),selectedModelMetadata:()=>({ backend:'strata',id:selectedModelId,vision:true }),waitForMediaRestore:async()=>{} }
const common={ baseURL:'http://127.0.0.1:17842/v1',manager,mediaLeaseReleased:()=>true }
const answer=(content:object)=>Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(content) } }] })
const cropPng=async(source:Buffer,rect:{ width:number;height:number })=>{
  assert.equal(source,png);const crop=Buffer.from(source)
  crop.writeUInt32BE(rect.width,16);crop.writeUInt32BE(rect.height,20);return crop
}
void test('localizer counts the sole talking animal as a character, and still verifies the actual individual portrait',async()=>{
  let reviews=0,locations=0
  const fetcher:typeof fetch=async(_url,opts)=>{
    const body=JSON.parse(String(opts?.body));const prompt=String(body.messages[0].content)
    if(prompt.includes('RECORTE REAL')){reviews++;return answer({ sameIdentity:true,face:'visible',otherPeople:false,portrait:true })}
    locations++
    // Reproduces the actual local Qwen output: old human-only wording returned zero despite unique cat identity.
    const universal=prompt.includes('visiblePeople es un nombre de campo histórico')&&prompt.includes('animales y personajes animados')
    return answer({ match:'unique',speaker:'Manango',visiblePeople:universal?1:0,identity:'match',face:'visible',otherPeopleInBox:false,coordinateSystem:'pixels',box:[102,204,350,615] })
  }
  const result=await findH3SpeakerCrop(input,{ ...common,fetcher,cropPng },new AbortController().signal)
  assert.ok(result);assert.equal(result.sourceSha,input.sha);assert.equal(locations,1);assert.equal(reviews,1)
})
void test('another animal in the proposed box still fails closed',async()=>{
  let crops=0
  const result=await findH3SpeakerCrop(input,{ ...common,fetcher:async()=>answer({ match:'unique',speaker:'Manango',visiblePeople:2,identity:'match',face:'visible',otherPeopleInBox:true,coordinateSystem:'pixels',box:[102,204,350,615] }),cropPng:async()=>{crops++;return png} },new AbortController().signal)
  assert.equal(result,undefined);assert.equal(crops,0)
})
