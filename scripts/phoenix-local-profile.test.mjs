import test from 'node:test'
import assert from 'node:assert/strict'
import {prepareLocalProfile} from './phoenix-local-profile.mjs'
const fetcher=async()=>({ok:true,json:async()=>({data:[{id:'model-a'}]})})
test('local discovery and tool-validated profile without emitting credential values',async()=>{
  const options={engine:'strata',baseURL:'http://127.0.0.1:8080/v1',model:'model-a',contextWindow:16384,maxTokens:2048,env:{STRATA_LOCAL_API_KEY:'secret-test'},fetcher,
    probe:async()=>({toolRoundTrip:true,samples:[{visibleText:true}]})}
  const result=await prepareLocalProfile(options)
  assert.equal(result.profile.providers['strata-local'].models[0].contextWindow,16384)
  assert.ok(!JSON.stringify(result).includes('secret-test'))
  await assert.rejects(prepareLocalProfile({...options,probe:async()=>({toolRoundTrip:false,samples:[]})}),/failed/)
  await assert.rejects(prepareLocalProfile({...options,model:'not-installed'}),/absent/)
})

test('Argodrive and unified profiles use independent credentials and reject unverified evidence',async()=>{
  for(const [engine,key] of [['argodrive','ARGODRIVE_LOCAL_API_KEY'],['unified','PHOENIX_EXTERNAL_LOCAL_KEY']]){
    const options={engine,baseURL:'http://127.0.0.1:8082/v1',model:'model-a',contextWindow:2048,maxTokens:256,
      env:{[key]:'private-test'},fetcher:async(url,init)=>{
        assert.equal(init.headers.authorization,'Bearer private-test')
        assert.equal(init.redirect,'error')
        return fetcher()
      },probe:async()=>({toolRoundTrip:true,samples:[{visibleText:true}]})}
    const result=await prepareLocalProfile(options)
    assert.equal(result.profile.providers[engine+'-local'].apiKeyEnv,key)
    assert.ok(!JSON.stringify(result).includes('private-test'))
    await assert.rejects(prepareLocalProfile({...options,probe:async()=>({toolRoundTrip:true,samples:[]})}),/failed/)
    await assert.rejects(prepareLocalProfile({...options,baseURL:'http://192.168.1.1/v1'}),/loopback/)
  }
})
