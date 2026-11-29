import test from 'node:test'
import assert from 'node:assert/strict'
import {localEndpoint,benchmarkLocal} from './phoenix-local-benchmark.mjs'

test('only literal loopback /v1 endpoints accepted',()=>{
  assert.equal(localEndpoint('http://127.0.0.1:8080/v1/'),'http://127.0.0.1:8080/v1')
  for(const input of ['https://example.com/v1','http://localhost:8080/v1','http://127.0.0.1:8080/api','http://user@127.0.0.1/v1']) assert.throws(()=>localEndpoint(input))
})

test('synthetic benchmark validates a complete tool exchange without executing tools',async()=>{
  const calls=[]
  const responses=[
    {choices:[{message:{content:'Blue sky'}}],usage:{completion_tokens:10}},
    {choices:[{message:{content:'Blue sky'}}],usage:{completion_tokens:10}},
    {choices:[{message:{content:null,tool_calls:[{id:'probe',type:'function',function:{name:'phoenix_probe',arguments:'{"value":7}'}}]}}]},
    {choices:[{message:{content:'PHOENIX_PROBE_731'}}]},
  ]
  const result=await benchmarkLocal({baseURL:'http://127.0.0.1:8080/v1',model:'test-model',fetcher:async(url,options)=>{
    calls.push({url,options})
    return {ok:true,json:async()=>responses.shift()}
  }})
  assert.equal(result.toolRoundTrip,true)
  assert.equal(calls.length,4)
  assert.equal(calls[0].options.redirect,'error')
  assert.equal(JSON.parse(calls[3].options.body).messages[2].tool_call_id,'probe')
})
