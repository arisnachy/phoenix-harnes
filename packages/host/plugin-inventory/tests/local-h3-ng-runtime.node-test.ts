import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp,mkdir,writeFile,rm,realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { readQualifiedNgRuntime } from '../src/local-h3-ng-runtime.ts'

const sha=(text:string)=>createHash('sha256').update(text).digest('hex')
test('qualified runtime requires explicit local root and verifies each executable',async()=>{
  const tmp=await mkdtemp(join(tmpdir(),'phoenix-ng-runtime-'))
  try{
    const runtimeRoot=join(tmp,'runtime')
    await mkdir(runtimeRoot)
    for(const file of ['ng-worker.mjs','ng-progress.mjs','ng-seam-gate.py'])await writeFile(join(runtimeRoot,file),file)
    const marker=join(tmp,'marker.json')
    assert.equal(await readQualifiedNgRuntime(marker),undefined)
    const config={ version:2,runtimeRoot,workerSha:sha('ng-worker.mjs'),progressSha:sha('ng-progress.mjs'),seamSha:sha('ng-seam-gate.py') }
    await writeFile(marker,JSON.stringify(config))
    assert.equal((await readQualifiedNgRuntime(marker))?.root,await realpath(runtimeRoot))
    await writeFile(join(runtimeRoot,'ng-worker.mjs'),'tampered')
    await assert.rejects(readQualifiedNgRuntime(marker),/no validado/u)
    await writeFile(marker,JSON.stringify({ ...config,version:1 }))
    await assert.rejects(readQualifiedNgRuntime(marker),/invalido/u)
    await writeFile(marker,JSON.stringify({ ...config,runtimeRoot:'relative' }))
    await assert.rejects(readQualifiedNgRuntime(marker),/invalido/u)
  }finally{await rm(tmp,{ recursive:true,force:true })}
})
