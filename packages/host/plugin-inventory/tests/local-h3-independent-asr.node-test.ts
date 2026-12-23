import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { H3_INDEPENDENT_ASR_FILES, resolveH3IndependentAsrDirectory } from '../src/local-h3-independent-asr.ts'

test('verified local ASR marker requires canonical path and all pinned file digests, without fallback on invalid marker',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-asr-marker-')),signal=new AbortController().signal
  try{
    const model=join(root,'model'),marker=join(root,'marker.json')
    await mkdir(model)
    const directory=await realpath(model)
    const sha256:Record<string,string>={}
    for(const name of H3_INDEPENDENT_ASR_FILES){
      await writeFile(join(directory,name),name)
      sha256[name]=createHash('sha256').update(name).digest('hex')
    }
    const config={ version:1,model:'parakeet-v3-int8',directory,sha256 }
    const options={ marker,environmentDirectory:'legacy-explicit' }
    assert.equal(await resolveH3IndependentAsrDirectory(signal,options),'legacy-explicit')
    await writeFile(marker,JSON.stringify(config))
    assert.equal(await resolveH3IndependentAsrDirectory(signal,options),directory)
    await writeFile(join(directory,'tokens.txt'),'bad content')
    assert.equal(await resolveH3IndependentAsrDirectory(signal,options),undefined)
    await writeFile(join(directory,'tokens.txt'),'tokens.txt')
    await writeFile(marker,JSON.stringify({ ...config,directory:directory+'/../model' }))
    assert.equal(await resolveH3IndependentAsrDirectory(signal,options),undefined)
    await writeFile(marker,JSON.stringify({ ...config,sha256:{ ...sha256,'tokens.txt':'a'.repeat(64) } }))
    assert.equal(await resolveH3IndependentAsrDirectory(signal,options),undefined)
    await writeFile(marker,JSON.stringify(config))
    await rm(join(directory,'decoder.int8.onnx'))
    assert.equal(await resolveH3IndependentAsrDirectory(signal,options),undefined)
    const abort=new AbortController()
    abort.abort()
    await assert.rejects(resolveH3IndependentAsrDirectory(abort.signal,options))
  }finally{await rm(root,{ recursive:true,force:true })}
})
