
import test from 'node:test';
import assert from 'node:assert/strict';
import {planPerceptionEvidence,bindCpuEvidence} from './perception-planner.mjs';

const sha='a'.repeat(64);
const base={candidateSha:sha,totalFrames:192,fps:24,shots:[
  {ordinal:1,startFrame:0,endFrame:96,dialogue:false},
  {ordinal:2,startFrame:96,endFrame:192,dialogue:true}
],expectedBoundaries:[96],existing:{visual:'match',audio:'match',mouth:'unknown',continuity:'match'},
providers:{cpuProbe:'verified',offlineASR:'verified',sam2:'missing',depthSmall:'missing',mediaPipe:'missing',syncNet:'unverified',coTracker:'verified'}};
test('simple approved visual and speech evidence is reused; mouths are not certified',()=>{
 const result=planPerceptionEvidence(base);
 assert.equal(result.approval,'not-issued');
 assert.deepEqual(result.tasks.filter(t=>t.action==='run').map(t=>t.kind),['cuts-color']);
 assert.equal(result.tasks.find(t=>t.kind==='lip-sync').action,'unavailable');
 assert.equal(result.tasks.find(t=>t.kind==='asr').action,'reuse');
});
test('targeted review only: track license block, depth only qualified small, no gpu while leased',()=>{
 const result=planPerceptionEvidence({...base,existing:{visual:'unknown',audio:'unknown',mouth:'unknown',continuity:'unknown'},
 reasons:[{kind:'tracking',ordinal:2},{kind:'depth',ordinal:1},{kind:'pose',ordinal:2}],
 providers:{...base.providers,sam2:'verified',depthSmall:'verified',mediaPipe:'verified'}});
 assert.equal(result.tasks.find(t=>t.kind==='co-tracker').action,'blocked-license');
 assert.equal(result.tasks.find(t=>t.kind==='sam2-mask-track').action,'defer-gpu');
 assert.equal(result.tasks.find(t=>t.kind==='relative-depth').action,'defer-gpu');
 assert.equal(result.tasks.find(t=>t.kind==='pose').action,'run');
 assert.equal(result.tasks.find(t=>t.kind==='asr').action,'run');
 assert.equal(result.tasks.find(t=>t.kind==='pose').windows[0].startFrame,96);
});
test('reject invalid timeline and unbound findings',()=>{
 assert.throws(()=>planPerceptionEvidence({...base,shots:[{ordinal:1,startFrame:1,endFrame:96,dialogue:false}]}));
 assert.throws(()=>planPerceptionEvidence({...base,candidateSha:'not-hash'}));
 assert.throws(()=>planPerceptionEvidence({...base,reasons:[{kind:'pose',ordinal:4}]}));
 assert.throws(()=>bindCpuEvidence(base,{schema:1,candidateSha:'b'.repeat(64),totalFrames:192,fps:24,certification:'candidate-only',boundaryMetrics:[{frame:96,pixelDifference:0,histogramDifference:0,colorShift:0}],expectedBoundaries:[96],cuts:[]}));
 assert.throws(()=>bindCpuEvidence(base,{schema:1,candidateSha:sha,totalFrames:192,fps:24,certification:'candidate-only',boundaryMetrics:[{frame:96,pixelDifference:0,histogramDifference:0,colorShift:0}],expectedBoundaries:[96],cuts:[{frame:192,pixelDifference:1,histogramDifference:1,colorShift:1}]}));
});
test('CPU candidates do not approve or establish physical continuity',()=>{
 const e=bindCpuEvidence(base,{schema:1,candidateSha:sha,totalFrames:192,fps:24,certification:'candidate-only',boundaryMetrics:[{frame:96,pixelDifference:0,histogramDifference:0,colorShift:0}],expectedBoundaries:[96],cuts:[
 {frame:96,pixelDifference:.8,histogramDifference:.8,colorShift:.5},{frame:151,pixelDifference:.7,histogramDifference:.5,colorShift:.32}
 ]});
 assert.equal(e.certification,'candidate-only');
 assert.equal(e.cuts[0].relation,'near-planned-boundary');
 assert.equal(e.cuts[1].relation,'unexpected-candidate');
 assert.equal(e.approval,'not-issued');
});

test('three-minute timeline stays bounded, candidate cuts request exact bounded review windows',()=>{
 const shots=Array.from({length:45},(_,i)=>({ordinal:i+1,startFrame:i*96,endFrame:(i+1)*96,dialogue:false}));
 const input={...base,totalFrames:4320,shots,expectedBoundaries:shots.slice(1).map(s=>s.startFrame)};
 const r=planPerceptionEvidence(input);
 assert.equal(r.tasks.find(t=>t.kind==='cuts-color').windows.length,45);
 const b=bindCpuEvidence(input,{schema:1,candidateSha:sha,totalFrames:4320,fps:24,expectedBoundaries:input.expectedBoundaries,cuts:[{frame:95,pixelDifference:.3,histogramDifference:.4,colorShift:.1}],boundaryMetrics:input.expectedBoundaries.map(frame=>({frame,pixelDifference:.01,histogramDifference:.01,colorShift:.01})),certification:'candidate-only'});
 assert.deepEqual(b.cuts[0].reviewWindow,{startFrame:89,endFrame:102});
 assert.equal(b.approval,'not-issued');
});
test('requires exact fps, declared boundary metrics and candidate-only schema',()=>{
 const valid={schema:1,candidateSha:sha,totalFrames:192,fps:24,expectedBoundaries:[96],cuts:[],boundaryMetrics:[{frame:96,pixelDifference:0,histogramDifference:0,colorShift:0}],certification:'candidate-only'};
 assert.throws(()=>bindCpuEvidence(base,{...valid,fps:23}));
 assert.throws(()=>bindCpuEvidence(base,{...valid,boundaryMetrics:[]}));
 assert.throws(()=>bindCpuEvidence(base,{...valid,certification:'approved'}));
});
