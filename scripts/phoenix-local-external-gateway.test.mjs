import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createExternalLocalGateway} from './phoenix-local-external-gateway.mjs'
const G=1024**3
const env={PHOENIX_EXTERNAL_LOCAL_KEY:'gateway-test-key-1234',ARGODRIVE_LOCAL_API_KEY:'argo-test'}
const config={models:[
  {id:'argodrive/deepseek',engine:'argodrive',model:'deepseek',baseURL:'http://127.0.0.1:8082/v1',contextWindow:2048,maxTokens:256,minFreeRamGiB:4},
  {id:'strata/qwen',engine:'strata',model:'qwen',baseURL:'http://127.0.0.1:8080/v1',contextWindow:8192,maxTokens:512,minFreeRamGiB:2}
]}
const auth={authorization:'Bearer '+env.PHOENIX_EXTERNAL_LOCAL_KEY,'content-type':'application/json'}
test('gateway validates endpoints, configuration and secret',()=>{
  assert.throws(()=>createExternalLocalGateway(config,{env:{}}),/KEY/)
  assert.throws(()=>createExternalLocalGateway({models:[{...config.models[0],baseURL:'http://example.com/v1'}]},{env}),/loopback/)
  assert.throws(()=>createExternalLocalGateway({models:[{...config.models[0],baseURL:'http://127.0.0.1:17843/v1'}]},{env}),/itself/)
})
test('gateway authenticates, serializes engines, caps output, preserves transport and rejects RAM pressure',async()=>{
  let free=20*G,release,entered
  const arrived=new Promise(r=>{entered=r})
  const gate=new Promise(r=>{release=r})
  const {server}=createExternalLocalGateway(config,{env,free:()=>free,total:()=>64*G,fetcher:async(url,init)=>{
    assert.equal(url,'http://127.0.0.1:8082/v1/chat/completions')
    assert.equal(init.headers.authorization,'Bearer argo-test')
    assert.equal(init.redirect,'error')
    const body=JSON.parse(init.body)
    assert.equal(body.model,'deepseek')
    assert.equal(body.max_tokens,256)
    assert.equal(body.max_completion_tokens,undefined)
    entered()
    await gate
    return new Response('data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}})
  }})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  const base='http://127.0.0.1:'+server.address().port+'/v1'
  const chat=(model,extra={})=>fetch(base+'/chat/completions',{method:'POST',headers:auth,body:JSON.stringify({model,messages:[{role:'user',content:'test'}],...extra})})
  try{
    assert.equal((await fetch(base+'/models')).status,401)
    const list=await (await fetch(base+'/models',{headers:auth})).json()
    assert.equal(list.data.length,2)
    assert.equal((await chat('missing')).status,404)
    const first=chat('argodrive/deepseek',{stream:true,max_completion_tokens:1000})
    await arrived
    assert.equal((await chat('strata/qwen')).status,429)
    release()
    const result=await first
    assert.equal(result.headers.get('content-type'),'text/event-stream')
    assert.equal(await result.text(),'data: [DONE]\n\n')
    free=G
    assert.equal((await chat('strata/qwen')).status,503)
  }finally{
    release()
    server.closeAllConnections()
    await new Promise(r=>server.close(r))
  }
})
