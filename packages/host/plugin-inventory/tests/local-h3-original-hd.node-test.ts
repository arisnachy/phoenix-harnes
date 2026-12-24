import assert from 'node:assert/strict'
import { test } from 'node:test'
import { h3Original720pProof, finishApprovedH3Original720p } from '../src/local-h3-finish-runtime.ts'
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

test('an HD finish must prove exact 24fps, 720p and unchanged audio without claiming native generation',()=>{
  const proof={ frames:243,fps:24,width:1280,height:720,audioPacketsIdentical:true,native720p:false }
  assert.deepEqual(h3Original720pProof(proof),proof)
  for(const bad of [{ ...proof,frames:0 },{ ...proof,frames:1.5 },{ ...proof,fps:30 },{ ...proof,width:1296 },
    { ...proof,height:480 },{ ...proof,audioPacketsIdentical:false },{ ...proof,native720p:true },{ ...proof,unexpected:'extra' }])
    assert.equal(h3Original720pProof(bad),undefined)
})

test('an existing file outside the production root cannot be passed to the finish process',async()=>{
  const base=await mkdtemp(join(tmpdir(),'phoenix-h3-hd-test-'))
  try{
    const root=join(base,'production');await mkdir(root)
    const path=join(base,'outside.mp4');await writeFile(path,'protected fixture')
    await assert.rejects(finishApprovedH3Original720p(join(base,'not-run.exe'),root,path,new AbortController().signal),/fuera/)
    assert.equal(await readFile(path,'utf8'),'protected fixture')
  }finally{await rm(base,{ recursive:true,force:true })}
})
