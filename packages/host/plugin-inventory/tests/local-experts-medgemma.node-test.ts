import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildMedGemmaArgs, buildMedGemmaRequest, parseMedGemmaReply, runMedGemmaSequence } from '../src/local-experts/medgemma.ts'

const paths = { executable: 'E:/experts/runtime/llama-server.exe', model: 'E:/experts/weights.gguf', projector: 'E:/experts/mmproj.gguf' }
test('MedGemma uses the exact local paths, loopback only, offline and Q8 KV', () => {
  const fast=buildMedGemmaArgs('medgemma-fast',paths,49123,'fixture-key')
  const big=buildMedGemmaArgs('medgemma-image',paths,49123,'fixture-key')
  const arg = (args:readonly string[], flag:string) => args[args.indexOf(flag)+1]
  assert.equal(arg(fast,'--host'),'127.0.0.1')
  assert.equal(arg(fast,'--model'),paths.model)
  assert.equal(arg(fast,'--mmproj'),paths.projector)
  assert.equal(arg(fast,'--cache-type-k'),'q8_0')
  assert.equal(arg(big,'--cache-type-v'),'q8_0')
  assert.ok(fast.includes('--offline'))
  assert.ok(fast.includes('--no-webui'))
  assert.ok(fast.includes('--log-disable'))
  assert.ok(big.includes('--cpu-moe'))
  assert.ok(!fast.includes('--cpu-moe'))
  assert.throws(()=>buildMedGemmaArgs('medgemma-fast',paths,0,'fixture-key'),/invalid/)
})

test('medical input is local text or validated image bytes with preliminary-use instruction', () => {
  const png=Buffer.from('89504e470d0a1a0a','hex')
  const body=buildMedGemmaRequest('medgemma-image','es-DO',{ question:'Describe esta imagen',images:[{ mime:'image/png',bytes:png }] })
  assert.equal(body.model,'phoenix-medgemma-image')
  assert.match(body.messages[0]?.content as string,/revisión profesional/i)
  assert.match(body.messages[0]?.content as string,/es-DO/)
  assert.deepEqual(body.messages[1]?.content,[{ type:'text',text:'Describe esta imagen' },{ type:'image_url',image_url:{ url:'data:image/png;base64,'+png.toString('base64') } }])
  assert.throws(()=>buildMedGemmaRequest('medgemma-fast','es-DO',{ question:'bad',images:[{ mime:'image/png',bytes:Buffer.from('not png') }] }),/invalid-image/)
  assert.throws(()=>buildMedGemmaRequest('medgemma-fast','es-DO',{ question:' ' }),/invalid-question/)
})

test('never publish missing/truncated content or internal reasoning as a completed medical result', () => {
  const valid={ choices:[{ finish_reason:'stop',message:{ content:'Hallazgo preliminar.',reasoning_content:'internal' } }] }
  assert.equal(parseMedGemmaReply(valid).text,'Hallazgo preliminar.')
  assert.equal(parseMedGemmaReply(valid).medicalUse,'research-support-only')
  assert.throws(()=>parseMedGemmaReply({ choices:[{ finish_reason:'length',message:{ content:'partial' } }] }),/invalid-response/)
  assert.throws(()=>parseMedGemmaReply({ choices:[{ finish_reason:'stop',message:{ reasoning_content:'only thought' } }] }),/invalid-response/)
  assert.throws(()=>parseMedGemmaReply({ choices:[{ finish_reason:'stop',message:{ content:'<think>internal</think>' } }] }),/invalid-response/)
})

test('medical sequence validates fixture before sending second independent request',async()=>{
  const seen:string[]=[]
  const requests=[buildMedGemmaRequest('medgemma-fast','es-DO',{ question:'Fixture' }),buildMedGemmaRequest('medgemma-fast','es-DO',{ question:'User' })]
  const results=await runMedGemmaSequence(requests,async (request)=>{
    const q=String(request.messages[1]?.content)
    seen.push(q)
    return { choices:[{ finish_reason:'stop',message:{ content:q+' output' } }] }
  },(result)=>{seen.push('validated '+result.text)},new AbortController().signal)
  assert.deepEqual(seen,['Fixture','validated Fixture output','User'])
  assert.equal(results[1]?.text,'User output')
  seen.length=0
  await assert.rejects(runMedGemmaSequence(requests,async (request)=>{
    seen.push(String(request.messages[1]?.content))
    return { choices:[{ finish_reason:'length',message:{ content:'partial' } }] }
  },()=>{throw Error('invalid fixture accepted')},new AbortController().signal),/medgemma-invalid-response/)
  assert.deepEqual(seen,['Fixture'])
})
