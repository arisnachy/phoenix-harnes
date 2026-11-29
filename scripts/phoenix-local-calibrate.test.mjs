import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {calibrateLocal} from './phoenix-local-calibrate.mjs'
test('writes only allowlisted synthetic metrics and rejects remote endpoints',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-calibration-'))
  try{
    const options={root,baseURL:'http://127.0.0.1:8080/v1',model:'test',apiKey:'secret',
      probe:async()=>({toolRoundTrip:true,samples:[{elapsedMs:100,outputTokens:5,endToEndTokensPerSecond:50,visibleText:true,content:'private'}]})}
    const result=await calibrateLocal(options)
    const text=await readFile(result.file,'utf8')
    assert.ok(!text.includes('private')&&!text.includes('secret'))
    assert.equal(JSON.parse(text).samples[0].outputTokens,5)
    await assert.rejects(calibrateLocal({...options,baseURL:'https://example.com/v1'}))
  }finally{await rm(root,{recursive:true,force:true})}
})
