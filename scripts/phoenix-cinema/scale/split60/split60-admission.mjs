/** DRAFT: candidate-only 60s qualification; CPU contract, no implicit activation. */
const G=2**30,H=/^[a-f0-9]{64}$/,K=/^[a-f0-9]{32}$/;
const must=(v,m)=>{if(!v)throw Error(m)};
const sha=x=>typeof x==='string'&&H.test(x),key=x=>typeof x==='string'&&K.test(x),int=Number.isSafeInteger;
const endpoints=[0,107,209,311,413,515,600,702,787,889,974,1076,1161,1263,1348,1450];
export const ranges=endpoints.slice(1).map((end,i)=>[endpoints[i],end,end-endpoints[i]+(i?22:0),i?22:0]);
export function planSplit60({contract,bound,profileSha,assetProofSha,graphSha,inputAssetsSha,seed}){
 must(contract?.durationSeconds===60&&contract.total===15&&contract.editorialFrames===1440&&contract.rawFrames===1450&&contract.trimFrames===10,'Expected 15 editorial shots of 4 seconds');
 must([profileSha,assetProofSha,graphSha,inputAssetsSha].every(sha)&&int(seed)&&seed===42,'Unbound model, input or seed');
 must(bound?.parts?.length===15&&bound.parts.every((p,i)=>p.index===i&&p.startFrame===ranges[i][0]&&p.endFrame===ranges[i][1]&&p.sampledFrames===ranges[i][2]&&p.headFrames===ranges[i][3])&&bound.warnings?.length===1&&bound.warnings[0]==='audio_dulling','Native frame contract changed');
 const stages=[{kind:'planner'},...bound.parts.flatMap(p=>[{kind:'encoder',index:p.index,part:p},{kind:'sampler',index:p.index,part:p}]),{kind:'collector',total:15}];
 return {state:'split60-plan',profileSha,assetProofSha,graphSha,inputAssetsSha,seed,stages,rawFrames:1450,exactFrames:1440,rawAudioSamples:1933333,exactAudioSamples:1920000,estimatedCollectionBytes:bound.estimatedCollectionBytes,approved:false};
}
export function gateSplit60({plan,proof24,qa24,availableRAMBytes,operatorQualifiedOptIn,proof24Sha}){
 must(plan?.state==='split60-plan'&&operatorQualifiedOptIn===true&&sha(proof24Sha),'Explicit candidate qualification required');
 const p=proof24,q=qa24;
 must(p?.state==='split24-candidate'&&p.verifiedMaster===false&&p.requiresIndependentQA===true&&p.profileSha===plan.profileSha&&p.assetProofSha===plan.assetProofSha&&sha(p.rawMasterSha)&&sha(p.exactMasterSha)&&p.total===6,'Missing actual same-profile split24 qualification');
 must(p.rawTechnical?.videoFrames===583&&p.rawTechnical.audioSamples===777333&&p.technical?.videoFrames===576&&p.technical.audioSamples===768000&&p.trimmedTailFrames===7,'Missing exact 24s AV delivery');
 must(q?.schemaVersion===1&&q.proof24Sha===proof24Sha&&q.candidateSha===p.exactMasterSha&&q.rawCandidateSha===p.rawMasterSha&&sha(q.receiptSha)&&q.independentAudio===true&&q.independentVisual===true&&q.qualificationEligible===true&&q.artisticApproved===false&&q.exactSpeechVerified===true&&(q.visualVerdict==='approved'||(q.visualVerdict==='not-certified'&&q.scopedLipUncertainty===true))&&q.confirmedVisualMismatch===false&&q.confirmedLipMismatch===false&&q.confirmedSeamMismatch===false&&q.noUnplannedVoice===true&&q.seamsVerified===true&&q.tailSpeechSafe===true&&q.audioDullingReviewed===true&&q.sourceSpeechPreserved===true&&q.identicalVideoStream===true&&sha(q.reviewedCandidateSha)&&q.reviewedCandidateSha!==p.exactMasterSha,'Missing independent 24s QA');
 must(q.noConfirmedPersistentAmbientDeterioration===true&&sha(q.assessorReplaySha)&&typeof q.assessorReplayPath==='string'&&q.assessorReplayPath.length>0&&(q.audioVerdict==='approved'&&q.ambientVerdict==='approved'&&q.ambientContinuityVerified===true||q.audioVerdict==='speech-approved-ambient-review'&&q.ambientVerdict==='not-certified'&&q.ambientContinuityVerified===false&&q.scopedAmbientUncertainty===true),'Ambient assessor replay missing or unresolved persistent deterioration');
 const ids=['planner',...Array.from({length:6},(_,i)=>['encoder-'+i,'sampler-'+i]).flat(),'collector'];
 must(p.phases?.length===14&&p.phases.every((f,i)=>f.phaseId===ids[i]&&f.kind===ids[i].split('-')[0]&&f.ownedChild===true&&f.exitConfirmed===true&&f.profileSha===p.profileSha&&f.modelManifestSha===p.assetProofSha&&sha(f.receiptSha)&&int(f.peakVRAMBytes)&&f.peakVRAMBytes>0&&f.peakVRAMBytes<=11.75*G&&int(f.peakAdditionalSystemCommitBytes)&&f.peakAdditionalSystemCommitBytes>0&&int(f.minAvailableRAMBytes)&&f.minAvailableRAMBytes>=4*G&&f.diffusionLoaded===(f.kind==='sampler')&&f.textEncoderLoaded===(f.kind==='encoder')&&f.vaeLoaded===['encoder','collector'].includes(f.kind)&&f.samplerCycles===(f.kind==='sampler'?1:0)&&int(f.startedAt)&&int(f.exitedAt)&&f.exitedAt>f.startedAt&&(i===0||p.phases[i-1].exitedAt<f.startedAt))&&new Set(p.phases.map(f=>f.pid)).size===14,'Unmeasured or unsafe previous stage');
 must(p.witnesses?.length===6&&p.witnesses.every((w,i)=>w.index===i&&key(w.upstreamKey)&&sha(w.latentSha256)&&w.tensorVerified===true&&[107,124].includes(w.sampledFrames)&&int(w.bytes)&&w.bytes>0&&w.bytes<=128*2**20),'Missing 24s latent evidence');
 const maximumObservedPhaseCommitBytes=Math.max(...p.phases.map(f=>f.peakAdditionalSystemCommitBytes));
 const collector=p.phases.at(-1);
 const collectionBudgetBytes=Math.ceil(Math.max(collector.peakAdditionalSystemCommitBytes*1450/583,plan.estimatedCollectionBytes+8*G));
 const requiredPhysicalRAMBytes=Math.max(16*G,maximumObservedPhaseCommitBytes+4*G,p.admission?.requiredPhysicalRAMBytes??Infinity,collectionBudgetBytes+4*G);
 must(int(availableRAMBytes)&&availableRAMBytes>=requiredPhysicalRAMBytes,'Insufficient qualified physical RAM');
 must(int(p.admission?.maxPacketBytes)&&p.admission.maxPacketBytes>0&&p.admission.maxPacketBytes<=512*2**20,'Missing observed encoder packet bound');
 const seconds=f=>(f.exitedAt-f.startedAt)/1000;
 const approximateSeconds=2.5*p.phases.slice(1,-1).reduce((n,f)=>n+seconds(f),0)+seconds(collector)*1450/583+seconds(p.phases[0]);
 return {allowed:true,candidateOnly:true,requiredPhysicalRAMBytes,maximumObservedPhaseCommitBytes,collectionBudgetBytes,
  maxPacketBytes:p.admission.maxPacketBytes,approximateSeconds,approved:false,
  requireExclusiveGpuLease:true,requireChildExitBeforeNext:true,requirePhaseRamRecheck:true,requireLiveResourceWatchdog:true,
  requireIndependentFinalQA:true,requireAudioDullingReview:true,estimateCaveat:'Actual 24s stage totals scaled by parts/frames, excluding final QA and asset hashes; collector is a guarded estimate, not peak guarantee'};
}
export function bindNativePart({plan,index,upstreamKey,prior,currentPromptKey,inputAssetsSha,packetBytes,maximumObservedPacketBytes}){
 must(plan?.state==='split60-plan'&&int(index)&&index>=0&&index<15&&key(upstreamKey)&&typeof currentPromptKey==='string'&&/^[a-f0-9]{12}$/.test(currentPromptKey)&&inputAssetsSha===plan.inputAssetsSha,'Part identity changed');
 must(index===0?prior===null:prior?.index===index-1&&sha(prior.latentSha256)&&prior.tensorVerified===true,'Missing immediate exact AV predecessor');
 if(packetBytes!==undefined)must(int(packetBytes)&&packetBytes>0&&int(maximumObservedPacketBytes)&&packetBytes<=maximumObservedPacketBytes,'Condition packet exceeds actually observed envelope; stop before DiT');
 return {profileSha:plan.profileSha,assetProofSha:plan.assetProofSha,graphSha:plan.graphSha,index,upstreamKey,previousLatentSha:prior?.latentSha256??null,sampledFrames:ranges[index][2]};
}