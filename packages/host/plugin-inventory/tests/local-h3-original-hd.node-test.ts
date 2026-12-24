import assert from 'node:assert/strict'
import { test } from 'node:test'
import { h3Original720pProof, finishApprovedH3Original720p, planH3SeamFinish } from '../src/local-h3-finish-runtime.ts'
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

test('same-scene verified camera cuts are eligible for matching but intentional lighting changes are preserved',()=>{
  const shots=[
    { keepFrames:144,continuation:false,scene:'Ana watches.',anchor:'The platform at sunset.' },
    { keepFrames:158,continuation:false,scene:'Same platform. Warm golden dusk light remains unchanged.',anchor:'Slightly wider shot.' },
    { keepFrames:144,continuation:false,scene:'The lights go out as she leaves.',anchor:'Same platform.' },
    { keepFrames:144,continuation:true,scene:'Luis keeps walking.',anchor:'' },
    { keepFrames:144,continuation:false,scene:'The next morning in a different room.',anchor:'New location.' },
  ]
  assert.deepEqual(planH3SeamFinish(shots,[144,302,446,590]),[
    { frame:144,match:true },{ frame:302,match:false },{ frame:446,match:true },{ frame:590,match:false },
  ])
  assert.equal(planH3SeamFinish(shots,[302,446,590])[0]?.match,false)
})
test('a verified continuous camera axis qualifies the measured background even without the words same scene',()=>{
  const shots=[
    { keepFrames:144,continuation:false,scene:'Ana checks her watch.',anchor:'Train platform.' },
    { keepFrames:158,continuation:false,scene:'The camera cuts to a slightly wider three-quarter angle from the same side of the axis. Luis points toward the door.',anchor:'Warm dusk framing.' },
    { keepFrames:144,continuation:false,scene:'The next morning in a different room, on the same side of the axis.',anchor:'New location.' },
  ]
  assert.deepEqual(planH3SeamFinish(shots,[144,302]),[{ frame:144,match:true },{ frame:302,match:false }])
  assert.equal(planH3SeamFinish(shots,[])[0]?.match,false)
})
