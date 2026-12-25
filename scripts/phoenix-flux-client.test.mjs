import test from 'node:test'
import assert from 'node:assert/strict'
import { generateFluxPng } from './phoenix-flux-client.mjs'

const fixture = { prompt: 'cat', width: 1024, height: 1024, seed: 4 }
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64')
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
