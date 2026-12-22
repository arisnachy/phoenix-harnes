import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { findH3SpeakerCrop } from '../src/local-h3-local-vision.ts'

const selectedModelId = 'strata:qwen4-test'
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000004000000040008060000001f15c489', 'hex')
const input = { png, sha: createHash('sha256').update(png).digest('hex'), speaker: 'Ana', traits: 'Adult, green coat and blue ribbon.' }
const manager = {
  snapshot: () => ({ phase: 'running', selectedModelId }),
  selectedModelMetadata: () => ({ backend: 'strata', id: selectedModelId, vision: true }),
  waitForMediaRestore: async () => {},
}
const common = { baseURL: 'http://127.0.0.1:17842/v1', manager, mediaLeaseReleased: () => true }
const answer = (content: object): typeof fetch => async () =>
  Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }] })
const signal = new AbortController().signal
const unique={ match:'unique',speaker:'Ana',visiblePeople:1,identity:'match',face:'visible',otherPeopleInBox:false,coordinateSystem:'pixels',box:[102,204,308,615] }

test('only returns a CPU crop of the original group image at an exact bounded, unambiguous box', async () => {
  const result = await findH3SpeakerCrop(input, { ...common, fetcher: answer(unique),
    cropPng: async (original, rect) => {
      assert.equal(original, png)
      assert.deepEqual(rect, { left: 102, top: 204, width: 206, height: 411 })
      const crop = Buffer.from(png)
      crop.writeUInt32BE(rect.width, 16); crop.writeUInt32BE(rect.height, 20)
      return crop
    } }, signal)
  assert.equal(result?.speaker, 'Ana')
  assert.equal(result?.sourceSha, input.sha)
})

test('does not crop ambiguous, ungrounded, other-person or scene-wide results', async () => {
  for (const data of [
    { ...unique, match: 'ambiguous' },
    { ...unique, speaker: 'Otra' },
    { ...unique, box: [-1,204,308,615] },
    { ...unique, box: [0,0,1024,1024] },
  ]) {
    let attempts = 0
    assert.equal(await findH3SpeakerCrop(input, { ...common, fetcher: answer(data),
      cropPng: async () => { attempts++; return png } }, signal), undefined)
    assert.equal(attempts, 0)
  }
})

test('pixel schema is corrected once; ambiguous identity never triggers a new guess',async()=>{
  const cropPng=async (_original:Buffer,rect:{ width:number;height:number })=>{
    const crop=Buffer.from(png);crop.writeUInt32BE(rect.width,16);crop.writeUInt32BE(rect.height,20);return crop
  }
  let calls=0,diagnostic=''
  const fetcher:typeof fetch=async(_url,options)=>{
    calls++
    const body=JSON.parse(String(options?.body))
    assert.match(body.messages[0].content,/1024.*1024/u)
    if(calls===2)assert.match(body.messages[0].content,/Corrección/u)
    return answer(calls===1?{ ...unique,box:[.1,.2,.3,.6] }:unique)('',{})
  }
  const result=await findH3SpeakerCrop(input,{ ...common,fetcher,cropPng,onDiagnostic:(r)=>{diagnostic=r} },signal)
  assert.equal(calls,2);assert.ok(result);assert.equal(diagnostic,'')
  calls=0
  const unresolved=await findH3SpeakerCrop(input,{ ...common,fetcher:async()=>{calls++;return answer({ ...unique,match:'ambiguous' })('',{})},
    cropPng,onDiagnostic:(r)=>{diagnostic=r} },signal)
  assert.equal(unresolved,undefined);assert.equal(calls,1);assert.match(diagnostic,/ambigua/u)
})

test('only an explicitly verified sole actor can use a larger distinct crop',async()=>{
  for(const mode of ['sole','multiple','uncertain'] as const){
    let calls=0,crops=0,diagnostic=''
    const fetcher:typeof fetch=async()=>{
      calls++
      if(calls===1)return answer({ ...unique,visiblePeople:mode==='multiple'?2:1,box:[70,70,950,950] })('',{})
      return answer({ sameIdentity:mode==='sole',face:'visible',otherPeople:false,portrait:true })('',{})
    }
    const result=await findH3SpeakerCrop(input,{ ...common,fetcher,onDiagnostic:(r)=>{diagnostic=r},
      cropPng:async(_original,rect)=>{crops++
        const crop=Buffer.from(png);crop.writeUInt32BE(rect.width,16);crop.writeUInt32BE(rect.height,20);return crop} },signal)
    assert.equal(!!result,mode==='sole')
    assert.equal(calls,mode==='multiple'?1:2)
    assert.equal(crops,mode==='multiple'?0:1)
    if(mode!=='sole')assert.ok(diagnostic)
    else assert.notEqual(result?.sha,input.sha)
  }
})
