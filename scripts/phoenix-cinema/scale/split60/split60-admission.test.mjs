import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {prepareScale,confirmScalePreview} from '../ng-scale-contract.mjs';
import {planSplit60,gateSplit60,bindNativePart} from './split60-admission.mjs';
const H='a'.repeat(64),K='b'.repeat(32),G=2**30;
const fixture=JSON.parse(fs.readFileSync(new URL('../synthetic-cpu-plan-fixtures.json',import.meta.url)))['60'];
const contract=prepareScale({durationSeconds:60,fixture:fixture.fixture});const bound=confirmScalePreview(contract,fixture.preview);
const makePlan=()=>planSplit60({contract,bound,profileSha:H,assetProofSha:H,graphSha:H,inputAssetsSha:H,seed:42});
test('15 bounded native windows, 32 ordered phases, exact editorial frames and samples',()=>{const p=makePlan();assert.equal(p.stages.length,32);assert.equal(p.exactFrames,1440);assert.equal(p.rawFrames,1450);assert.equal(p.rawAudioSamples,1933333);assert.equal(p.exactAudioSamples,1920000);assert.equal(p.approved,false)});
function evidence(){
 const p=makePlan(),ids=['planner',...Array.from({length:6},(_,i)=>['encoder-'+i,'sampler-'+i]).flat(),'collector'];
 const proof24={state:'split24-candidate',verifiedMaster:false,requiresIndependentQA:true,profileSha:H,assetProofSha:H,total:6,
  rawMasterSha:H,exactMasterSha:H,rawTechnical:{videoFrames:583,audioSamples:777333},technical:{videoFrames:576,audioSamples:768000},trimmedTailFrames:7,
  phases:ids.map((phaseId,i)=>{const kind=phaseId.split('-')[0];return {phaseId,kind,ownedChild:true,exitConfirmed:true,pid:100+i,profileSha:H,modelManifestSha:H,receiptSha:H,peakVRAMBytes:10*G,peakAdditionalSystemCommitBytes:(kind==='collector'?9:kind==='sampler'?26:kind==='encoder'?21:3)*G,minAvailableRAMBytes:8*G,diffusionLoaded:kind==='sampler',textEncoderLoaded:kind==='encoder',vaeLoaded:['encoder','collector'].includes(kind),samplerCycles:kind==='sampler'?1:0,startedAt:i*1000,exitedAt:i*1000+500}}),
  witnesses:Array.from({length:6},(_,index)=>({index,upstreamKey:K,latentSha256:H,tensorVerified:true,sampledFrames:index%2?124:107,bytes:1024})),
  admission:{requiredPhysicalRAMBytes:30*G,maxPacketBytes:28883864}};
 const qa24={schemaVersion:1,proof24Sha:H,candidateSha:H,rawCandidateSha:H,receiptSha:H,independentAudio:true,independentVisual:true,qualificationEligible:true,artisticApproved:false,audioVerdict:'speech-approved-ambient-review',exactSpeechVerified:true,visualVerdict:'not-certified',scopedLipUncertainty:true,confirmedVisualMismatch:false,confirmedLipMismatch:false,confirmedSeamMismatch:false,noUnplannedVoice:true,seamsVerified:true,tailSpeechSafe:true,audioDullingReviewed:true,ambientContinuityVerified:false,ambientVerdict:'not-certified',scopedAmbientUncertainty:true,noConfirmedPersistentAmbientDeterioration:true,assessorReplayPath:'review/assessor.json',assessorReplaySha:H,sourceSpeechPreserved:true,identicalVideoStream:true,reviewedCandidateSha:'b'.repeat(64)};
 return {plan:p,proof24,qa24,proof24Sha:H,availableRAMBytes:32*G,operatorQualifiedOptIn:true};
}

test('scoped lip uncertainty qualifies only a new experimental candidate, never approves art',()=>{
 const e=evidence(),gate=gateSplit60(e);assert.equal(gate.allowed,true);assert.equal(gate.approved,false);assert.equal(gate.requiredPhysicalRAMBytes,30*G);
 assert.ok(gate.collectionBudgetBytes>=9*G*1450/583);
 for(const mutate of [
  x=>x.qa24.scopedLipUncertainty=false,x=>x.qa24.exactSpeechVerified=false,x=>x.qa24.confirmedSeamMismatch=true,x=>x.qa24.audioDullingReviewed=false,
  x=>x.qa24.proof24Sha='1'.repeat(64),x=>x.proof24.technical.videoFrames=575,x=>x.proof24.phases[2].peakVRAMBytes=12*G,
  x=>x.proof24.phases[2].startedAt=1000,x=>x.proof24.phases[2].pid=x.proof24.phases[1].pid,
  x=>x.proof24.witnesses[2].tensorVerified=false,x=>x.availableRAMBytes=29*G,x=>x.operatorQualifiedOptIn=false]){
   const bad=evidence();mutate(bad);assert.throws(()=>gateSplit60(bad));
 }
});
test('rejects nonqualified native windows, 12x5 and missing predecessor',()=>{
 const args={contract,bound,profileSha:H,assetProofSha:H,graphSha:H,inputAssetsSha:H,seed:42};
 assert.throws(()=>planSplit60({...args,contract:{...contract,total:12}}));
 const bad=structuredClone(bound);bad.parts[1].sampledFrames=141;assert.throws(()=>planSplit60({...args,bound:bad}));
 const input={plan:makePlan(),index:14,upstreamKey:K,prior:{index:13,latentSha256:H,tensorVerified:true},currentPromptKey:'c'.repeat(12),inputAssetsSha:H,packetBytes:200,maximumObservedPacketBytes:200};
 assert.equal(bindNativePart(input).sampledFrames,124);
 assert.throws(()=>bindNativePart({...input,prior:{...input.prior,index:12}}));
 assert.throws(()=>bindNativePart({...input,packetBytes:201}));
});
test('ambient uncertainty requires exact reviewed derivative, actual replay and no persistent confirmed shift',()=>{
 for(const change of [
  x=>x.qa24.noConfirmedPersistentAmbientDeterioration=false,
  x=>x.qa24.scopedAmbientUncertainty=false,
  x=>x.qa24.ambientVerdict='unknown',
  x=>x.qa24.assessorReplaySha='',
  x=>x.qa24.assessorReplayPath='',
  x=>x.qa24.reviewedCandidateSha=x.proof24.exactMasterSha,
  x=>x.qa24.audioVerdict='approved',
  x=>x.qa24.ambientContinuityVerified=true]){
    const e=evidence();change(e);assert.throws(()=>gateSplit60(e));
 }
 assert.equal(gateSplit60(evidence()).approved,false)
})