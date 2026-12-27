import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPulseArgs,buildPulseRequest,parsePulseReply } from '../src/local-experts/pulse.ts'
const paths={ executable:'C:/local/llama-server.exe',model:'E:/models/PULSE-Q5_K_M.gguf',projector:'E:/models/mmproj-F16.gguf' }
test('PULSE uses local Vicuna vision, exact chosen files, bounded context and offline auth',()=>{
  const args=buildPulseArgs(paths,48123,'secret')
  assert.ok(args.includes('--offline'))
  assert.equal(args[args.indexOf('--host')+1],'127.0.0.1')
  assert.equal(args[args.indexOf('--chat-template')+1],'vicuna')
  assert.equal(args[args.indexOf('--model')+1],paths.model)
  assert.equal(args[args.indexOf('--mmproj')+1],paths.projector)
  assert.equal(args[args.indexOf('--ctx-size')+1],'4096')
})
test('PULSE receives original raster rather than invented samples with an abstention instruction',()=>{
  const bytes=Buffer.from('89504e470d0a1a0a','hex')
  const marker='<__media_12345678901234567890__>'
  const body=buildPulseRequest({ mime:'image/png',bytes },marker)
  assert.deepEqual(body.prompt.multimodal_data,[bytes.toString('base64')])
  assert.equal(body.prompt.prompt_string.split(marker).length,2)
  assert.match(JSON.stringify(body),/do not invent/i)
  assert.throws(()=>buildPulseRequest({ mime:'image/png',bytes:Buffer.from('bad') },marker))
})
test('inference result cannot be forged from status or blank reply',()=>{
  assert.equal(parsePulseReply({ stop_type:'eos',content:'Poor image quality; uncertain.' }),'Poor image quality; uncertain.')
  assert.throws(()=>parsePulseReply({ stop_type:'limit',content:'partial' }))
  assert.throws(()=>parsePulseReply({ stop_type:'eos',content:'' }))
})
