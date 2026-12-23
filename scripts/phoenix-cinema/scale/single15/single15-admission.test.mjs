import test from 'node:test';import assert from 'node:assert/strict';
import {prepareSingle15,planSingle15,gateSingle15,bindNativePart} from './single15-admission.mjs';
import {convert} from './single15-fresh-plan.mjs';
const H='a'.repeat(64),K='b'.repeat(32),G=2**30;
const fixture={director:{project_seconds:15,chunk_seconds:15,width:864,height:480,mode:'ref2va',pin_frames:'22',continuity:'video_audio',shots:JSON.stringify({format:'h3-director-shots',schema_version:1,shots:[{id:'one',start:0,end:15,text:'One continuous action'}]})},contexts:[{media:'image',widgets:{context_id:'ref0'}}]};
const contract=prepareSingle15(fixture),preview={ok:true,fps:24,width:864,height:480,requested_frames:362,total_frames:362,issues:[],chunks:[{index:0,mode:'ref2va',story_start_f:0,story_end_f:362,delivered_frames:362,sampled_frames:362,head_frames:0,shots:[{shot_id:'one',shot_start_f:0,shot_end_f:360}],refs:[{ctx_id:'ref0'}]}]};
const args={contract,preview,profileSha:H,assetProofSha:H,graphSha:H,inputAssetsSha:H,seed:42},makePlan=()=>planSingle15(args);
test('native exactly one 362 frame shot, 360 editorial and exact PCM; reject split or capped',()=>{const p=makePlan();assert.equal(p.rawFrames,362);assert.equal(p.exactFrames,360);assert.equal(p.rawAudioSamples,482667);assert.equal(p.exactAudioSamples,480000);assert.equal(p.approved,false);for(const mutate of [x=>x.chunks.push(x.chunks[0]),x=>x.chunks[0].sampled_frames=158,x=>x.chunks[0].head_frames=22,x=>x.issues.push({code:'part_capped'}),x=>x.chunks[0].refs=[]]){const b=structuredClone(preview);mutate(b);assert.throws(()=>planSingle15({...args,preview:b}))}});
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
 const e=evidence(),gate=gateSingle15(e);assert.equal(gate.allowed,true);assert.equal(gate.approved,false);assert.equal(gate.requiredPhysicalRAMBytes,30*G);
 assert.ok(gate.maximumAdditionalCommitBytes>=26*G*362/124);assert.ok(gate.collectionBudgetBytes>=9*G);
 for(const mutate of [
  x=>x.qa24.scopedLipUncertainty=false,x=>x.qa24.exactSpeechVerified=false,x=>x.qa24.confirmedSeamMismatch=true,x=>x.qa24.audioDullingReviewed=false,
  x=>x.qa24.proof24Sha='1'.repeat(64),x=>x.proof24.technical.videoFrames=575,x=>x.proof24.phases[2].peakVRAMBytes=12*G,
  x=>x.proof24.phases[2].startedAt=1000,x=>x.proof24.phases[2].pid=x.proof24.phases[1].pid,
  x=>x.proof24.witnesses[2].tensorVerified=false,x=>x.availableRAMBytes=29*G,x=>x.operatorQualifiedOptIn=false]){
   const bad=evidence();mutate(bad);assert.throws(()=>gateSingle15(bad));
 }
});
test('single part binding rejects prior, other index and excess packet',()=>{const x={plan:makePlan(),index:0,upstreamKey:K,prior:null,currentPromptKey:'c'.repeat(12),inputAssetsSha:H,packetBytes:200,maximumObservedPacketBytes:200};assert.equal(bindNativePart(x).sampledFrames,362);assert.throws(()=>bindNativePart({...x,index:1}));assert.throws(()=>bindNativePart({...x,prior:{index:0}}));assert.throws(()=>bindNativePart({...x,packetBytes:201}))});
test('converter forbids four short editorial shots and preserves literal speech',()=>{const plan={durationSeconds:15,scenes:['[cast: Elena, Marcos] [speaker: Elena] Elena speaks: «Hola»'],dialogue:['Hola'],nativeAudio:{language:'Spanish'},speakerVoices:[{speaker:'Elena',voice:'Natural female voice'}],approvedReferences:[{id:'ref0',path:'reference-0.png',groupMembers:['Elena','Marcos']}]};const result=convert(plan),s=JSON.parse(result.director.shots).shots[0];assert.equal(result.director.chunk_seconds,15);assert.equal(s.start,0);assert.equal(s.end,15);assert.equal(s.spoken[0].text,'Hola');assert.throws(()=>convert({...plan,scenes:Array(4).fill(plan.scenes[0])}))});

test('actual repeated speech prompt structure compiles a single literal, one voice window and physical quiet tail',()=>{
 const literal='¿Una llave sobre la mesa?',base={durationSeconds:15,scenes:['[cast: Elena, Marcos] [speaker: Elena] Elena leans toward the table and asks the question. Marcos holds his cup.'],videoPrompt:'Elena looks at a key, then lifts her gaze to Marcos and asks, face visible.',dialogue:[literal],nativeAudio:{language:'Spanish',voice:'Natural adult woman',soundscape:'quiet cafe',music:'N/A'},speakerVoices:[{speaker:'Elena',voice:'Calm Spanish woman'}],approvedReferences:[{id:'ref0',path:'reference-0.png',groupMembers:['Elena','Marcos']}]};
 const f=convert(base),shot=JSON.parse(f.director.shots).shots[0];assert.equal(shot.spoken.length,1);assert.equal(shot.spoken[0].text,literal);assert.equal(f.director.idea.includes('asks the question'),false);assert.equal(shot.text.includes('asks the question'),false);assert.equal(shot.text.includes('speaks the line'),false);assert.equal(shot.text.includes(literal),false);assert.equal(shot.text.includes('Marcos holds his cup'),true);assert.match(shot.text,/During seconds \d+(?:\.\d+)? to \d+(?:\.\d+)?, Elena performs the one specified utterance/);assert.match(shot.text,/After this interval.*closed lips through the final frame/);assert.match(shot.text,/other visible people continue their own planned physical actions/);
 assert.throws(()=>convert({...base,scenes:[base.scenes[0]+' She repeats the question.']}));assert.throws(()=>convert({...base,scenes:[base.scenes[0]+' Marcos replies.']}));assert.throws(()=>convert({...base,scenes:[base.scenes[0]+' At 12 seconds Elena asks the question.']}));
});
