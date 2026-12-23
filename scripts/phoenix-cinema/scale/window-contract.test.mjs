import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {prepareScale,confirmScalePreview} from './ng-scale-contract.mjs';
import {planNativeWindows,closeWindow,openWindow,finalAssembly} from './window-contract.mjs';
const sha=s=>createHash('sha256').update(s).digest('hex');
const data=JSON.parse(fs.readFileSync(new URL('./synthetic-cpu-plan-fixtures.json',import.meta.url)))['60'];
const c=prepareScale({durationSeconds:60,fixture:data.fixture}),b=confirmScalePreview(c,data.preview);
const p=planNativeWindows(c,b,{projectSha:sha('fixture'),modelSha:sha('model'),settingsSha:sha('settings'),assetSha:sha('assets')});
const records=b.parts.map(x=>({index:x.index,sampledFrames:x.sampledFrames,tensorVerified:true,latentSha256:sha('synthetic one '+x.index),upstreamKey:sha('window '+x.index).slice(0,32),bytes:4096}));
test('actual CPU planner 15 chunks, split windows without changing global part/order',()=>{
 assert.deepEqual(p.windows.map(w=>w.globalPartIndexes),[[0,1,2,3],[4,5,6,7],[8,9,10,11],[12,13,14]]);
 assert.deepEqual(p.windows.map(w=>[w.storyStartFrame,w.storyEndFrame]),[[0,413],[413,787],[787,1161],[1161,1450]]);
 assert.equal(p.audioDriftWarning,true);
 assert.equal(p.renderReady,false);
});
test('synthetic candidate cache receipts can be verified in order only; no final approval',()=>{
 let prior=null;const receipts=[];
 for(let i=0;i<p.windows.length;i++){
  const w=p.windows[i];const opened=openWindow(p,i,prior,i?records[w.previousPart]:null);
  assert.equal(opened.previous?.index??null,w.previousPart);
  prior=closeWindow(p,i,records.slice(w.firstPart,w.lastExclusivePart),prior);receipts.push(prior);
 }
 const result=finalAssembly(p,receipts,records);
 assert.equal(result.collector,'NGCollectVideo');assert.equal(result.candidateOnly,true);assert.equal(result.trimFrames,10);assert.equal(result.requiresAudioDriftProof,true);
 assert.throws(()=>finalAssembly(p,receipts,records.slice(1)),/Final latent/);
 const forged=structuredClone(receipts[0]);forged.records[3].latentSha256=sha('wrong');
 assert.throws(()=>openWindow(p,1,forged,records[3]),/Changed predecessor/);
 assert.throws(()=>openWindow(p,1,receipts[0],records[2]),/Prior cache/);
});
