import test from 'node:test'
import assert from 'node:assert/strict'
import { crc32, deflateSync } from 'node:zlib'
import { generateFluxPng } from './phoenix-flux-client.mjs'

const fixture = { prompt: 'cat', width: 1024, height: 1024, seed: 4 }
function chunk(type, data) {
  const name=Buffer.from(type), frame=Buffer.alloc(12+data.length)
  frame.writeUInt32BE(data.length);name.copy(frame,4);data.copy(frame,8)
  frame.writeUInt32BE(crc32(Buffer.concat([name,data])),8+data.length)
  return frame
}
function imagePng(width,height,raw=Buffer.alloc((3*width+1)*height)) {
  const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4)
  header[8]=8;header[9]=2
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))])
}
const png = imagePng(fixture.width,fixture.height)
const uuid = 'f22cbc3e-e55a-45d8-b93b-f46e7fae3595'
const response = x => Response.json(x)

test('only uses loopback, then retrieves actual bounded PNG output from the submitted job', async () => {
  const paths = []
  const data = await generateFluxPng(fixture, {
    port: 18188,
    signal: new AbortController().signal,
    fetchImpl: async (url, init) => {
      assert.equal(url.hostname, '127.0.0.1')
      assert.equal(init.redirect, 'error')
      paths.push(url.pathname)
      if (url.pathname === '/prompt') {
        assert.equal(JSON.parse(init.body).prompt.text.inputs.text, 'cat')
        return response({ prompt_id: uuid })
      }
      if (url.pathname.startsWith('/history/')) return response({ [uuid]: { outputs: { output: { images: [{ filename: 'phoenix-flux_00001_.png', subfolder: '', type: 'output' }] } } } })
      return new Response(png, { headers: { 'Content-Type': 'image/png' } })
    },
  })
  assert.deepEqual(paths, ['/prompt', '/history/' + uuid, '/view'])
  assert.deepEqual(data, png)
})

test('rejects a malicious filename and does not fetch it', async () => {
  const paths = []
  await assert.rejects(generateFluxPng(fixture, {
    port: 18188,
    signal: new AbortController().signal,
    fetchImpl: async (url) => {
      paths.push(url.pathname)
      if (url.pathname === '/prompt') return response({ prompt_id: uuid })
      return response({ [uuid]: { outputs: { output: { images: [{ filename: '../private.png', subfolder: '', type: 'output' }] } } } })
    },
  }), /Unrecognized/)
  assert.equal(paths.length, 2)
})

test('rejects before any network request when cancelled', async () => {
  const ctl = new AbortController()
  ctl.abort()
  let calls = 0
  await assert.rejects(generateFluxPng(fixture, { port: 18188, signal: ctl.signal, fetchImpl: async () => { calls++; throw new Error('Unexpected') } }), { name: 'AbortError' })
  assert.equal(calls, 0)
})

test('uploads two references separately and binds their exact receipts to one local graph',async()=>{
  const names=[]
  const result=await generateFluxPng({...fixture,reference:new Blob([png],{type:'image/png'}),secondaryReference:new Blob([png],{type:'image/png'})},{
    port:18188,signal:new AbortController().signal,fetchImpl:async(url,init)=>{
      assert.equal(url.hostname,'127.0.0.1')
      if(url.pathname==='/upload/image'){
        const name=init.body.get('image').name;names.push(name)
        return response({name,subfolder:'',type:'input'})
      }
      if(url.pathname==='/prompt'){
        const graph=JSON.parse(init.body).prompt
        assert.equal(names.length,2);assert.notEqual(names[0],names[1])
        assert.equal(graph.reference.inputs.image,names[0]);assert.equal(graph.secondaryReference.inputs.image,names[1])
        return response({prompt_id:uuid})
      }
      if(url.pathname.startsWith('/history/'))return response({[uuid]:{outputs:{output:{images:[{filename:'phoenix-flux_00001_.png',subfolder:'',type:'output'}]}}}})
      return new Response(png)
    }})
  assert.deepEqual(result,png)
})

test('classifies the exact failed local job and safe graph node without exposing raw diagnostics', async () => {
  const paths=[]
  await assert.rejects(generateFluxPng(fixture,{
    port:18188,signal:new AbortController().signal,fetchImpl:async(url)=>{
      paths.push(url.pathname)
      if(url.pathname==='/prompt')return response({prompt_id:uuid})
      return response({[uuid]:{status:{status_str:'error',messages:[
        ['execution_error',{prompt_id:uuid,node_id:'sample',node_type:'SamplerCustomAdvanced',exception_type:'torch.OutOfMemoryError',exception_message:'CUDA out of memory. private C:\\secret.txt',traceback:['private payload']}]
      ]}}})
    }
  }),error=>{
    assert.equal(error.code,'PHOENIX_FLUX_GPU_MEMORY')
    assert.equal(error.nodeId,'sample')
    assert.match(error.message,/VRAM/)
    assert.match(error.message,/SamplerCustomAdvanced/)
    assert.doesNotMatch(error.message,/secret|private payload/)
    return true
  })
  assert.deepEqual(paths,['/prompt','/history/'+uuid])
})

test('does not trust unrelated job diagnostics or raw engine exception content',async()=>{
  await assert.rejects(generateFluxPng(fixture,{
    port:18188,signal:new AbortController().signal,fetchImpl:async(url)=>{
      if(url.pathname==='/prompt')return response({prompt_id:uuid})
      return response({[uuid]:{status:{status_str:'error',messages:[
        ['execution_error',{prompt_id:'a-different-job',node_id:'sample',exception_message:'CUDA out of memory'}],
        ['execution_error',{prompt_id:uuid,node_id:'unknown',node_type:'EXFILTRATE private',exception_message:'private C:\\secret.txt'}]
      ]}}})
    }
  }),error=>{
    assert.equal(error.code,'PHOENIX_FLUX_EXECUTION')
    assert.equal(error.nodeId,undefined)
    assert.doesNotMatch(error.message,/EXFILTRATE|secret|VRAM/)
    return true
  })
})
for (const [type,message,code] of [
  ['FileNotFoundError','missing checkpoint','PHOENIX_FLUX_DEPENDENCY'],
  ['RuntimeError','CUDA error: illegal memory access','PHOENIX_FLUX_CUDA'],
]) test('classifies '+code+' without including raw error text',async()=>{
  await assert.rejects(generateFluxPng(fixture,{
    port:18188,signal:new AbortController().signal,fetchImpl:async(url)=>{
      if(url.pathname==='/prompt')return response({prompt_id:uuid})
      return response({[uuid]:{status:{status_str:'error',messages:[
        ['execution_error',{prompt_id:uuid,node_id:'model',exception_type:type,exception_message:message}]
      ]}}})
    }
  }),error=>{
    assert.equal(error.code,code);assert.match(error.message,/UNETLoader/)
    assert.ok(!error.message.includes(message));return true
  })
})
for (const [name,output,problem] of [
  ['wrong dimensions',imagePng(512,512),/dimensiones/],
  ['truncated PNG',png.subarray(0,png.length-6),/PNG/],
  ['invalid scanlines',imagePng(1024,1024,Buffer.alloc(8)),/PNG/],
  ['wrong checksum',Buffer.from(png.map((v,i)=>i===29?v^1:v)),/PNG/],
]) test('rejects '+name+' even with a valid PNG signature',async()=>{
  await assert.rejects(generateFluxPng(fixture,{
    port:18188,signal:new AbortController().signal,fetchImpl:async(url)=>{
      if(url.pathname==='/prompt')return response({prompt_id:uuid})
      if(url.pathname.startsWith('/history/'))return response({[uuid]:{outputs:{output:{images:[{filename:'phoenix-flux_00001_.png',subfolder:'',type:'output'}]}}}})
      return new Response(output)
    }
  }),problem)
})
test('preflights every image and graph constraint before the first local upload',async()=>{
  const image=new Blob([png],{type:'image/png'})
  for(const args of [
    {...fixture,width:4096,reference:image},
    {...fixture,prompt:' ',reference:image},
    {...fixture,seed:-1,reference:image},
    {...fixture,profile:'unqualified',reference:image},
    {...fixture,reference:image,secondaryReference:new Blob(['bad'],{type:'text/plain'})},
    {...fixture,reference:image,secondaryReference:new Blob([],{type:'image/png'})},
    {...fixture,profile:'flux3-klein-int8',prompt:'Use <ref_image_1>',reference:image},
    {...fixture,profile:'flux3-klein-int8',prompt:'Use <ref_image_0>'},
  ]){
    let requests=0
    await assert.rejects(generateFluxPng(args,{port:18188,signal:new AbortController().signal,fetchImpl:async()=>{requests++;throw Error('network attempted before preflight')}}),/FLUX|profile/)
    assert.equal(requests,0)
  }
})