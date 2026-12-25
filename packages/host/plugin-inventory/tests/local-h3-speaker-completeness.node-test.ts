import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { findH3SpeakerCrop } from '../src/local-h3-local-vision.ts'
const selectedModelId = 'strata:qwen4-test'
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000004000000040008060000001f15c489','hex')
const input = { png, sha:createHash('sha256').update(png).digest('hex'), speaker:'Manango',
  traits:'A cartoon cat.', completeHeadRequired:true as const }
const manager = { snapshot:()=>({ phase:'running', selectedModelId }),
  selectedModelMetadata:()=>({ backend:'strata', id:selectedModelId, vision:true }), waitForMediaRestore:async()=>{} }
const common = { baseURL:'http://127.0.0.1:17842/v1', manager, mediaLeaseReleased:()=>true }
const answer = (content:object)=>Response.json({ choices:[{ finish_reason:'stop', message:{ content:JSON.stringify(content) } }] })
const cropPng = async(_source:Buffer,rect:{ width:number;height:number })=>{
  const crop=Buffer.from(png);crop.writeUInt32BE(rect.width,16);crop.writeUInt32BE(rect.height,20);return crop
}
const location = { match:'unique',speaker:'Manango',visiblePeople:1,identity:'match',face:'visible',
  otherPeopleInBox:false,coordinateSystem:'pixels',box:[102,204,350,615] }
void test('strict opening crop rejects a visibly clipped head even if older portrait fields falsely approve',async()=>{
  const fetcher:typeof fetch=async(_url,opts)=>{
    const prompt=String(JSON.parse(String(opts?.body)).messages[0].content)
    if(!prompt.includes('RECORTE REAL'))return answer(location)
    const legacy={ sameIdentity:true,face:'visible',otherPeople:false,portrait:true }
    return answer(prompt.includes('headClearOfEdges')?{ ...legacy,headComplete:false,headClearOfEdges:false }:legacy)
  }
  assert.equal(await findH3SpeakerCrop(input,{ ...common,fetcher,cropPng },new AbortController().signal),undefined)
})
void test('strict opening can accept complete face only when both actual head flags are confirmed',async()=>{
  const fetcher:typeof fetch=async(_url,opts)=>{
    const prompt=String(JSON.parse(String(opts?.body)).messages[0].content)
    if(!prompt.includes('RECORTE REAL'))return answer(location)
    return answer({ sameIdentity:true,face:'visible',otherPeople:false,portrait:true,headComplete:true,headClearOfEdges:true })
  }
  const result=await findH3SpeakerCrop(input,{ ...common,fetcher,cropPng },new AbortController().signal)
  assert.ok(result);assert.equal(result.sourceSha,input.sha)
})
