/** Bounded local qualification. No GPU, file or process actions in this contract. */
const G=2**30,H=/^[a-f0-9]{64}$/,K=/^[a-f0-9]{32}$/;
const must=(v,m)=>{if(!v)throw Error(m)};
const sha=x=>typeof x==='string'&&H.test(x),key=x=>typeof x==='string'&&K.test(x),int=Number.isSafeInteger;
const ranges=[[0,107,107,0],[107,209,124,22],[209,294,107,22],[294,396,124,22],[396,481,107,22],[481,583,124,22]];
export function planSplit24({contract,bound,profileSha,assetProofSha,graphSha,inputAssetsSha,seed}){
 must(contract?.durationSeconds===24&&contract.total===6&&contract.editorialFrames===576&&contract.rawFrames===583&&contract.trimFrames===7,'Expected six editorial shots of 4 seconds');
 must([profileSha,assetProofSha,graphSha,inputAssetsSha].every(sha)&&int(seed)&&seed>=0,'Unbound model, input or plan');
 must(bound?.parts?.length===6&&bound.parts.every((p,i)=>p.index===i&&p.startFrame===ranges[i][0]&&p.endFrame===ranges[i][1]&&p.sampledFrames===ranges[i][2]&&p.headFrames===ranges[i][3])&&bound.warnings?.length===1&&bound.warnings[0]==='audio_dulling','Native frame contract changed');
 const stages=bound.parts.flatMap(p=>[{kind:'encoder',index:p.index,part:p},{kind:'sampler',index:p.index,part:p}]);stages.push({kind:'collector',total:6});
 return {state:'split24-plan',profileSha,assetProofSha,graphSha,inputAssetsSha,seed,stages,rawFrames:583,exactFrames:576,rawAudioSamples:Math.round(583/24*32000),exactAudioSamples:768000,approved:false};
}
export function gateSplit24({plan,proof16,qa16,availableRAMBytes,operatorQualifiedOptIn}){
 must(plan?.state==='split24-plan'&&operatorQualifiedOptIn===true,'Explicit candidate qualification required');
 const p=proof16;
 must(p?.state==='split4-candidate'&&p.verifiedMaster===false&&p.requiresIndependentQA===true&&p.profileSha===plan.profileSha&&p.assetProofSha===plan.assetProofSha&&p.latentParity?.exactTensorEquality===true&&p.latentParity.baselineSha===p.baselineSamePromptSeedLatentSha&&p.latentParity.candidateSha===p.newFourthLatentSha&&p.latentParity.requiresIndependentVisualAudioQA===true,'Missing same-profile actual split16 tensor parity');
 must(p.trimmed?.before?.videoFrames===396&&p.trimmed.after?.videoFrames===384&&p.trimmed.before.audioSamples===528000&&p.trimmed.after.audioSamples===512000&&sha(p.rawMasterSha)&&sha(p.exactMasterSha),'Missing exact 16s AV delivery');
 must(qa16?.candidateSha===p.exactMasterSha&&qa16.rawCandidateSha===p.rawMasterSha&&sha(qa16.receiptSha)&&qa16.independentAudio===true&&qa16.independentVisual===true&&['not-certified','approved'].includes(qa16.visualVerdict)&&qa16.confirmedVisualMismatch===false&&qa16.confirmedLipMismatch===false&&qa16.confirmedSeamMismatch===false&&qa16.rawPixelsAndPCMEquivalent===true&&qa16.noUnplannedVoice===true&&qa16.seamsVerified===true&&qa16.tailSpeechSafe===true,'Independent prior 16s review missing or confirmed defect');
 must(p.phases?.length===3&&p.phases.every((f,i)=>f.kind===['encoder','sampler','collector'][i]&&f.ownedChild===true&&f.exitConfirmed===true&&f.profileSha===p.profileSha&&f.modelManifestSha===p.assetProofSha&&sha(f.receiptSha)&&int(f.peakVRAMBytes)&&f.peakVRAMBytes>0&&f.peakVRAMBytes<=11.75*G&&int(f.peakAdditionalSystemCommitBytes)&&f.peakAdditionalSystemCommitBytes>0&&int(f.minAvailableRAMBytes)&&f.minAvailableRAMBytes>=4*G&&f.diffusionLoaded===(i===1)&&f.textEncoderLoaded===(i===0)&&f.vaeLoaded!==(i===1)&&f.samplerCycles===(i===1?1:0)&&int(f.startedAt)&&int(f.exitedAt)&&f.exitedAt>f.startedAt&&(i===0||p.phases[i-1].exitedAt<f.startedAt))&&new Set(p.phases.map(f=>f.pid)).size===3,'Unmeasured or unsafe stage');
 const commit=Math.max(...p.phases.map(f=>f.peakAdditionalSystemCommitBytes)),ram=Math.max(16*G,commit+4*G);
 must(int(availableRAMBytes)&&availableRAMBytes>=ram,'Insufficient physical RAM after releasing prior model');
 const seconds=p.phases.map(f=>(f.exitedAt-f.startedAt)/1000);
 // One sample per stage, not a sustained throughput guarantee. Native sampler
 // uses <=124 frames, each independent phase starts from a stopped process.
 const approximateSeconds=6*(seconds[0]+seconds[1])+seconds[2]*583/396;
 return {allowed:true,candidateOnly:true,requiredPhysicalRAMBytes:ram,maximumObservedPhaseCommitBytes:commit,
  maxPacketBytes:p.packet.bytes,approximateSeconds,evidenceSamplesByStage:{encoder:1,sampler:1,collector:1},
  estimateCaveat:' excludes planning/model asset hash/QA; collector extrapolated by frames; per-shot actual timings replace this estimate',
  requireExclusiveGpuLease:true,requireChildExitBeforeNext:true,requirePhaseRamRecheck:true,requireLiveResourceWatchdog:true,requireIndependentFinalQA:true,requireAudioDullingReview:true,approved:false};
}
export function bindNativePart({plan,index,upstreamKey,prior,currentPromptKey,inputAssetsSha,packetBytes,maximumObservedPacketBytes}){
 must(plan?.state==='split24-plan'&&int(index)&&index>=0&&index<6&&key(upstreamKey)&&typeof currentPromptKey==='string'&&/^[a-f0-9]{12}$/.test(currentPromptKey)&&inputAssetsSha===plan.inputAssetsSha,'Part identity changed');
 must(index===0?prior===null:prior?.index===index-1&&sha(prior.latentSha256)&&prior.tensorVerified===true,'Missing immediate exact AV predecessor');
 if(packetBytes!==undefined)must(int(packetBytes)&&packetBytes>0&&int(maximumObservedPacketBytes)&&packetBytes<=maximumObservedPacketBytes,'Condition packet exceeds actually observed envelope; stop before DiT');
 return {profileSha:plan.profileSha,assetProofSha:plan.assetProofSha,graphSha:plan.graphSha,index,upstreamKey,previousLatentSha:prior?.latentSha256??null,sampledFrames:ranges[index][2]};
}
