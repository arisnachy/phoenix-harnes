/** Separate candidate-only native 15s contract; no implicit activation. */
const G=2**30,H=/^[a-f0-9]{64}$/,K=/^[a-f0-9]{32}$/;
const must=(v,m)=>{if(!v)throw Error(m)};const sha=x=>typeof x==='string'&&H.test(x),key=x=>typeof x==='string'&&K.test(x),int=Number.isSafeInteger;
export function prepareSingle15(fixture){
 const f=structuredClone(fixture),d=f?.director;must(d?.project_seconds===15&&d.chunk_seconds===15&&d.width===864&&d.height===480&&d.mode==='ref2va'&&d.continuity==='video_audio'&&String(d.pin_frames)==='22','Invalid single15 geometry');
 const doc=JSON.parse(d.shots);must(doc.format==='h3-director-shots'&&doc.schema_version===1&&doc.shots?.length===1&&doc.shots[0].start===0&&doc.shots[0].end===15&&doc.shots[0].text?.trim()&&Array.isArray(f.contexts)&&f.contexts.length===1,'Exact one editorial shot and group or character image required');
 d.project_seconds=362/24;return {fixture:f,shotId:doc.shots[0].id};
}
export function planSingle15({contract,preview,profileSha,assetProofSha,graphSha,inputAssetsSha,seed}){
 must([profileSha,assetProofSha,graphSha,inputAssetsSha].every(sha)&&seed===42,'Missing source binding');
 const c=preview?.chunks?.[0];must(preview?.ok===true&&preview.fps===24&&preview.width===864&&preview.height===480&&preview.requested_frames===362&&preview.total_frames===362&&preview.chunks.length===1&&c.index===0&&c.mode==='ref2va'&&c.story_start_f===0&&c.story_end_f===362&&c.delivered_frames===362&&c.sampled_frames===362&&c.head_frames===0&&preview.issues?.length===0,'Native 15s plan must contain exactly one uncapped 362-frame sample');
 must(c.shots?.length===1&&c.shots[0].shot_id===contract.shotId&&c.shots[0].shot_start_f===0&&c.shots[0].shot_end_f===360&&c.refs?.some(r=>r.ctx_id===contract.fixture.contexts[0].widgets.context_id),'Editorial shot or approved image changed');
 return {state:'single15-plan',profileSha,assetProofSha,graphSha,inputAssetsSha,seed,rawFrames:362,exactFrames:360,rawAudioSamples:482667,exactAudioSamples:480000,estimatedCollectionBytes:2*362*864*480*3*4,approved:false};
}
export function gateSingle15({plan,proof24,qa24,availableRAMBytes,operatorQualifiedOptIn,proof24Sha}){
 must(plan?.state==='single15-plan'&&operatorQualifiedOptIn===true&&sha(proof24Sha),'Explicit candidate qualification required');
 const p=proof24,q=qa24;
 must(p?.state==='split24-candidate'&&p.verifiedMaster===false&&p.requiresIndependentQA===true&&p.profileSha===plan.profileSha&&p.assetProofSha===plan.assetProofSha&&sha(p.rawMasterSha)&&sha(p.exactMasterSha)&&p.total===6,'Missing actual same-profile split24 qualification');
 must(p.rawTechnical?.videoFrames===583&&p.rawTechnical.audioSamples===777333&&p.technical?.videoFrames===576&&p.technical.audioSamples===768000&&p.trimmedTailFrames===7,'Missing exact 24s AV delivery');
 must(q?.schemaVersion===1&&q.proof24Sha===proof24Sha&&q.candidateSha===p.exactMasterSha&&q.rawCandidateSha===p.rawMasterSha&&sha(q.receiptSha)&&q.independentAudio===true&&q.independentVisual===true&&q.qualificationEligible===true&&q.artisticApproved===false&&q.exactSpeechVerified===true&&(q.visualVerdict==='approved'||(q.visualVerdict==='not-certified'&&q.scopedLipUncertainty===true))&&q.confirmedVisualMismatch===false&&q.confirmedLipMismatch===false&&q.confirmedSeamMismatch===false&&q.noUnplannedVoice===true&&q.seamsVerified===true&&q.tailSpeechSafe===true&&q.audioDullingReviewed===true&&q.sourceSpeechPreserved===true&&q.identicalVideoStream===true&&sha(q.reviewedCandidateSha)&&q.reviewedCandidateSha!==p.exactMasterSha,'Missing independent 24s QA');
 must(q.noConfirmedPersistentAmbientDeterioration===true&&sha(q.assessorReplaySha)&&typeof q.assessorReplayPath==='string'&&q.assessorReplayPath.length>0&&(q.audioVerdict==='approved'&&q.ambientVerdict==='approved'&&q.ambientContinuityVerified===true||q.audioVerdict==='speech-approved-ambient-review'&&q.ambientVerdict==='not-certified'&&q.ambientContinuityVerified===false&&q.scopedAmbientUncertainty===true),'Ambient assessor replay missing or unresolved persistent deterioration');
 const ids=['planner',...Array.from({length:6},(_,i)=>['encoder-'+i,'sampler-'+i]).flat(),'collector'];
 must(p.phases?.length===14&&p.phases.every((f,i)=>f.phaseId===ids[i]&&f.kind===ids[i].split('-')[0]&&f.ownedChild===true&&f.exitConfirmed===true&&f.profileSha===p.profileSha&&f.modelManifestSha===p.assetProofSha&&sha(f.receiptSha)&&int(f.peakVRAMBytes)&&f.peakVRAMBytes>0&&f.peakVRAMBytes<=11.75*G&&int(f.peakAdditionalSystemCommitBytes)&&f.peakAdditionalSystemCommitBytes>0&&int(f.minAvailableRAMBytes)&&f.minAvailableRAMBytes>=4*G&&f.diffusionLoaded===(f.kind==='sampler')&&f.textEncoderLoaded===(f.kind==='encoder')&&f.vaeLoaded===['encoder','collector'].includes(f.kind)&&f.samplerCycles===(f.kind==='sampler'?1:0)&&int(f.startedAt)&&int(f.exitedAt)&&f.exitedAt>f.startedAt&&(i===0||p.phases[i-1].exitedAt<f.startedAt))&&new Set(p.phases.map(f=>f.pid)).size===14,'Unmeasured or unsafe previous stage');
 must(p.witnesses?.length===6&&p.witnesses.every((w,i)=>w.index===i&&key(w.upstreamKey)&&sha(w.latentSha256)&&w.tensorVerified===true&&[107,124].includes(w.sampledFrames)&&int(w.bytes)&&w.bytes>0&&w.bytes<=128*2**20),'Missing 24s latent evidence');
 const maximumObservedPhaseCommitBytes=Math.max(...p.phases.map(f=>f.peakAdditionalSystemCommitBytes));
 const requiredPhysicalRAMBytes=Math.max(16*G,maximumObservedPhaseCommitBytes+4*G,p.admission?.requiredPhysicalRAMBytes??Infinity);
 must(int(availableRAMBytes)&&availableRAMBytes>=requiredPhysicalRAMBytes,'Insufficient measured qualified physical RAM');
 const maximumAdditionalCommitBytes=Math.ceil(maximumObservedPhaseCommitBytes*362/124);
 const collectionBudgetBytes=Math.ceil(Math.max(p.phases.at(-1).peakAdditionalSystemCommitBytes,plan.estimatedCollectionBytes+8*G));
 must(int(p.admission?.maxPacketBytes)&&p.admission.maxPacketBytes>0&&p.admission.maxPacketBytes<=512*2**20,'Missing observed packet baseline');
 const maxPacketBytes=Math.min(512*2**20,Math.ceil(p.admission.maxPacketBytes*362/107));
 return {allowed:true,candidateOnly:true,requiredPhysicalRAMBytes,maximumObservedPhaseCommitBytes,maximumAdditionalCommitBytes,collectionBudgetBytes,maxPacketBytes,approved:false,requireExclusiveGpuLease:true,requireChildExitBeforeNext:true,requireLiveResourceWatchdog:true,requireIndependentFinalQA:true,estimateCaveat:'Experimental expanded cap derived from measured 24s maximum times native frame ratio, not a peak prediction; physical floor unchanged; reserve and measured commit rechecked for every stage'};
}
export function bindNativePart({plan,index,upstreamKey,prior,currentPromptKey,inputAssetsSha,packetBytes,maximumObservedPacketBytes}){
 must(plan?.state==='single15-plan'&&index===0&&prior===null&&key(upstreamKey)&&typeof currentPromptKey==='string'&&/^[a-f0-9]{12}$/.test(currentPromptKey)&&inputAssetsSha===plan.inputAssetsSha,'Native single15 part identity changed');
 if(packetBytes!==undefined)must(int(packetBytes)&&packetBytes>0&&int(maximumObservedPacketBytes)&&packetBytes<=maximumObservedPacketBytes,'Condition packet exceeds qualification cap');
 return {profileSha:plan.profileSha,assetProofSha:plan.assetProofSha,graphSha:plan.graphSha,index,upstreamKey,previousLatentSha:null,sampledFrames:362};
}
