import {describe, expect, it} from 'vitest'
import {parseInstalledStrata, strataHealthMatches} from '../src/local-model/strata-runtime.ts'
const catalog = {families:[{title:'Qwen',sizes:[
  {id:'q2_0',model:'Q2',installed:true,on_this_pc:'fits',memory_gb:28},
  {id:'different',model:'Q2',installed:true,on_this_pc:'does not fit'},
  {id:'catalog-only',model:'Q2',installed:true,on_this_pc:'fits'}]}]}
const config = {model:'q2_0',model_name:'Qwen',host:'127.0.0.1',api_key_set:false,ready:true,context:8192,disk_bytes:100}
describe('Strata exact installed model admission',()=>{
  it('requires the live catalog and installed config, not names',()=>{
    const entries = parseInstalledStrata(catalog,{installed:{models:[config]}})
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({id:'strata:q2_0',backend:'strata',contextWindow:8192,maxTokens:2048})
  })
  it('rejects broken, authenticated and non-loopback configs',()=>{
    for(const patch of [{ready:false},{api_key_set:true},{host:'0.0.0.0'},{context:0}])
      expect(parseInstalledStrata(catalog,{installed:{models:[{...config,...patch}]}})).toEqual([])
  })
  it('does not mark another model, unloaded engine or changed context active',()=>{
    const model = parseInstalledStrata(catalog,{installed:{models:[config]}})[0]!
    const health = {service:'strata',loaded:true,model:'Qwen',max_context:8192,api_key:false}
    expect(strataHealthMatches(health,model)).toBe(true)
    for(const patch of [{loaded:false},{model:'Other'},{max_context:4096},{service:'other'}])
      expect(strataHealthMatches({...health,...patch},model)).toBe(false)
  })
})
