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


test('optical finish receipt proves separate axis scales, speed and residual without accepting a large jump',()=>{
  const base={ frames:302,fps:24,width:1280,height:720,audioPacketsIdentical:true,native720p:false,
    seams:[{ frame:144,match:true,color:true,scale:0.992,dx:3,dy:6 }] }
  const optical={ frame:144,scaleX:0.992,scaleY:1.006,velocityX:0.019,velocityY:0.018,
    residualX:0.001,residualY:0.004,displacement:0.12,support:151 }
  const proof={ ...base,optical:[optical] }
  assert.deepEqual(h3Original720pProof(proof),proof)
  for(const bad of [{ ...optical,scaleY:1.2 },{ ...optical,residualY:.03 },{ ...optical,displacement:5 },
    { ...optical,support:0 },{ ...optical,frame:145 }])
    assert.equal(h3Original720pProof({ ...base,optical:[bad] }),undefined)
})

test('verified adjacent pixel evidence qualifies continuous framing without a scene keyword',()=>{
  const shots=[
    { keepFrames:144,continuation:false,scene:'Father speaks.',anchor:'Bakery interior.' },
    { keepFrames:158,continuation:false,scene:'The shot continues the same framing, scale, lighting, positions and the same slow push-in speed.',anchor:'Identical medium close-up two-shot.' },
  ]
  const measured=[{ frame:144,pixelDifference:.019317,histogramDifference:.087577,colorShift:.020915 }]
  assert.deepEqual(planH3SeamFinish(shots,[144],measured),[{ frame:144,match:true }])
  assert.deepEqual(planH3SeamFinish(shots,[],measured),[{ frame:144,match:false }])
  assert.deepEqual(planH3SeamFinish(shots,[144],[{ ...measured[0]!,pixelDifference:.24 }]),[{ frame:144,match:false }])
  const change=[shots[0]!,{ ...shots[1]!,scene:'The lights go out.' }]
  assert.deepEqual(planH3SeamFinish(change,[144],measured),[{ frame:144,match:false }])
})

void test('a verified translated background is probed without authorizing a color match or intentional cut',()=>{
  const a={ keepFrames:144,continuation:false,scene:'Waiting',anchor:'Daylight' }
  const metric=[{ frame:144,pixelDifference:.093275,histogramDifference:.105967,colorShift:.024183 }]
  const probe=(scene:string,verified=[144])=>planH3SeamFinish([a,{ ...a,scene }],verified,metric)[0]
  assert.deepEqual(probe('Static shot'),{ frame:144,match:false,probe:true })
  assert.equal(probe('Static shot',[])?.probe,undefined)
  assert.equal(probe('Hard cut')?.probe,undefined)
  assert.equal(probe('Cambio de lugar')?.probe,undefined)
})

import { execFileSync } from 'node:child_process'
import { localH3JumpRegistration } from '../src/local-h3-finish-runtime.ts'
const py=process.env.PHOENIX_H3_TEST_PYTHON
void test('registers coherent motion across both sides and ignores flat, unrelated and already stable images',{ skip:!py },()=>{
  execFileSync(py!,['-I','-c','import numpy as np\n'+localH3JumpRegistration+String.raw`
r=np.random.default_rng(12)
a=r.normal(100,35,(240,432))
b=np.roll(a,-25,axis=0)
s,d=register_jump(a,b)
assert abs(s-1)<.001 and abs(d[1]+25)<.1
assert register_jump(a,a) is None
assert register_jump(a,r.normal(100,35,a.shape)) is None
assert register_jump(a,np.zeros_like(a)) is None
assert register_jump(a,np.roll(a,31,axis=0)) is None
`])
})
