import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {planWindowQA,verifyWindowQA,collectWindowQA} from './qa-contract.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
const shots=Array.from({length:15},(_,i)=>({ordinal:i+1,startFrame:i*96,endFrame:(i+1)*96,expectedSpeech:i%3===0?'Hola.':''}));
const plan=planWindowQA({masterSha:sha('synthetic master'),frames:1440,physicalSeams:[107,209,311,413,515,600,702,787,889,974,1076,1161,1263,1348],shots});
function fixture(w){
 return {masterSha:w.masterSha,ordinal:w.ordinal,extractionSha:sha('clip '+w.ordinal),exactFrames:w.exactFrames,extractionStartFrame:w.extractStartFrame,extractionEndFrame:w.extractEndFrame,visualFrames:w.absoluteVisualSamples,
  shots:w.requiredShotOrdinals.map(ordinal=>({ordinal,status:'pass',evidenceSha:sha('shot '+ordinal)})),
  seams:w.requiredSeams.map(frame=>({frame,status:'pass',evidenceSha:sha('seam '+frame)})),
  speech:w.requiredSpeech.map(s=>({ordinal:s.ordinal,status:'pass',firstAsrSha:sha('local first '+s.ordinal),secondAsrSha:sha('local second '+s.ordinal),firstText:s.text,secondText:s.text,firstLocalRange:[(s.firstFrame-w.extractStartFrame+24)/24,(s.firstFrame-w.extractStartFrame+48)/24],secondLocalRange:[(s.firstFrame-w.extractStartFrame+25)/24,(s.firstFrame-w.extractStartFrame+49)/24]})),
  ambientStatus:'pass',ambientEvidenceSha:sha('ambience '+w.ordinal),noUnexpectedSpeech:true,unexpectedSpeechEvidenceSha:sha('extra speech '+w.ordinal)};
}
test('five bounded overlapping QA windows cover every editorial shot/native and editorial seam',()=>{
 assert.equal(plan.windows.length,5);
 assert.deepEqual(plan.windows.map(w=>w.exactFrames),[336,384,384,384,336]);
 assert.equal(plan.windows.flatMap(w=>w.requiredShotOrdinals).length,15);
 const seams=[...new Set(plan.windows.flatMap(w=>w.requiredSeams))];assert.ok(seams.includes(107)&&seams.includes(96));
 const proofs=plan.windows.map(window=>verifyWindowQA({window,receipt:fixture(window)}));
 const result=collectWindowQA(plan,proofs);assert.equal(result.completeWindowEvidence,true);assert.equal(result.approved,false);assert.equal(result.requiresAudioDriftReview,true);
});
test('reject missing samples, wrong extraction, missing speech and out-of-range timing',()=>{
 const w=plan.windows[1],good=fixture(w);
 for(const mutate of [r=>r.visualFrames.pop(),r=>r.masterSha=sha('other'),r=>r.speech=[],r=>r.speech[0].firstLocalRange=[0,.25],r=>r.noUnexpectedSpeech=false]){
  const r=structuredClone(good);mutate(r);assert.throws(()=>verifyWindowQA({window:w,receipt:r}));
 }
});
