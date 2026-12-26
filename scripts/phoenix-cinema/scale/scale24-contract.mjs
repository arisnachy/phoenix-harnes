/** Qualification only. 24-second route cannot open from the 16s renderer alone. */
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const int=Number.isSafeInteger;
const GIB=1024**3;
const requireThat=(c,m)=>{if(!c)throw Error(m)};
export function gateTwentyFour({contract,bound,availableRAMBytes,hardwareProfileSha,stream16Proof,operatorQualifiedOptIn}){
 requireThat(operatorQualifiedOptIn===true&&sha(hardwareProfileSha)&&contract.durationSeconds===24&&contract.total===6&&contract.editorialFrames===576&&contract.rawFrames===583&&contract.trimFrames===7,'24s exact six-shot qualification required');
 requireThat(bound.parts.length===6&&bound.parts.every(p=>p.sampledFrames<=124)&&bound.warnings.length===1&&bound.warnings[0]==='audio_dulling','Unexpected native grid or unresolved planning warning');
 // A prior 16s direct run is NOT sufficient. The independent streaming 16s
 // collector must already have been qualified on the same profile and AV cache.
 const p=stream16Proof;
 requireThat(p?.profileSha===hardwareProfileSha&&p.durationSeconds===16&&p.collector==='NGCollectVideo'&&p.rawFrames===396&&p.exactFrames===384&&p.verifiedMaster===true&&p.exclusiveLeaseVerified===true&&p.retainedLatentIdentityVerified===true&&p.audioReviewed===true&&p.visualReviewed===true&&sha(p.receiptSha)&&sha(p.rawMasterSha)&&sha(p.exactMasterSha),'Missing actual streaming 16s qualification');
 requireThat(int(p.peakVRAMBytes)&&p.peakVRAMBytes>0&&p.peakVRAMBytes<=11.75*GIB&&int(p.totalVRAMBytes)&&p.totalVRAMBytes>=12*GIB&&int(p.peakAdditionalSystemCommitBytes)&&p.peakAdditionalSystemCommitBytes>0,'Missing or unsafe measured memory evidence');
 // Measured peak is not a guarantee. Reserve 4 GiB plus at least 16 GiB
 // free at admission, retain live watchdog and abort if resource pressure rises.
 requireThat(int(availableRAMBytes)&&availableRAMBytes>=Math.max(16*GIB,p.peakAdditionalSystemCommitBytes+4*GIB),'Insufficient free system RAM for next qualification');
 return {allowed:true,candidateOnly:true,collector:'NGCollectVideo',deadlineMs:55*60_000,requireExclusiveLease:true,requireLiveResourceWatchdog:true,
  requireAudioDriftReview:true,requireExactTailSpeechProof:true,requireBoundedIndependentQA:true,approved:false};
}
