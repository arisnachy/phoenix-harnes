import test from 'node:test';
import assert from 'node:assert/strict';
import {collectVisibleCuts,visualReviewWindows} from './host-adapter.mjs';
const sha='1'.repeat(64), metric={pixelDifference:.32,histogramDifference:.31,colorShift:.2};
const manifest={candidateSha:sha,totalFrames:192,fps:24,expectedBoundaries:[96,107],shots:[{ordinal:1,startFrame:0,endFrame:96,dialogue:false},{ordinal:2,startFrame:96,endFrame:192,dialogue:true}],existing:{},providers:{}};
const probe=(frames)=>({schema:1,candidateSha:sha,totalFrames:192,fps:24,certification:'candidate-only',expectedBoundaries:[96,107],boundaryMetrics:[96,107].map(frame=>({frame,...metric})),cuts:frames.map(frame=>({frame,...metric}))});
test('actual frame review covers edit on both sides, not nominal seam, including near-boundary edits',()=>{
 const r=visualReviewWindows(manifest,probe([90,93,96,107]));
 assert.deepEqual(r.windows.map(w=>w.frame),[90,93]);
 assert.deepEqual(r.windows[0].samples,[88,89,90,91,92]);
 assert.deepEqual(r.windows[0].plannedNextContextOrdinals,[1,2]);
 assert.equal(r.approval,'not-issued');
});
test('bounds edge cut windows and marks candidates not reviewed due to budget',()=>{
 const r=visualReviewWindows(manifest,probe([1,188,191]),2);
 assert.deepEqual(r.windows[0].samples,[0,1,2,3]);
 assert.deepEqual(r.unreviewedCandidateFrames,[191]);
 assert.equal(r.candidateCount,3);
 assert.deepEqual(visualReviewWindows(manifest,probe([191])).windows[0].samples,[189,190,191]);
});
test('wrong candidate evidence never becomes a review',()=>{
 assert.throws(()=>visualReviewWindows(manifest,{...probe([90]),candidateSha:'3'.repeat(64)}));
});
test('missing configured executable returns unavailable; cancellation is propagated',async()=>{
 const result=await collectVisibleCuts({python:'not-absolute',allowedRoot:'not-absolute',candidatePath:'not-absolute',manifest});
 assert.equal(result.status,'unavailable'); assert.equal(result.approval,'not-issued');
 const ac=new AbortController(); ac.abort();
 await assert.rejects(collectVisibleCuts({python:'no',allowedRoot:'no',candidatePath:'no',manifest,signal:ac.signal}));
});
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
test('optional locally provisioned Python executes wrapper end to end on synthetic media',{skip:!process.env.PHOENIX_CINEMA_TEST_PYTHON},async()=>{
 const python=process.env.PHOENIX_CINEMA_TEST_PYTHON;
 const dir=await mkdtemp(join(tmpdir(),'phoenix-cinema-test-'));
 try{
  const path=join(dir,'fixture.mp4');
  execFileSync(python,['-I','-B','-c',`import sys,av,numpy as np
with av.open(sys.argv[1],'w') as out:
 s=out.add_stream('libx264',rate=24)
 s.width=96; s.height=54; s.pix_fmt='yuv420p'; s.thread_count=1
 for i in range(12):
  px=np.full((54,96,3),20 if i<6 else 230,dtype=np.uint8)
  for packet in s.encode(av.VideoFrame.from_ndarray(px,format='rgb24')): out.mux(packet)
 for packet in s.encode(): out.mux(packet)`,path],{windowsHide:true,timeout:20000,env:{...process.env,CUDA_VISIBLE_DEVICES:'',OMP_NUM_THREADS:'1'}});
  const candidateSha=createHash('sha256').update(await readFile(path)).digest('hex');
  const input={...manifest,candidateSha,totalFrames:12,expectedBoundaries:[8],shots:[{ordinal:1,startFrame:0,endFrame:8,dialogue:false},{ordinal:2,startFrame:8,endFrame:12,dialogue:false}]};
  const result=await collectVisibleCuts({python,allowedRoot:dir,candidatePath:path,manifest:input});
  assert.equal(result.status,'measured'); assert.equal(result.approval,'not-issued');
  assert.deepEqual(result.windows.map(w=>w.frame),[6]);
  assert.deepEqual(result.windows[0].samples,[4,5,6,7,8]);
 }finally{await rm(dir,{recursive:true,force:true});}
});
