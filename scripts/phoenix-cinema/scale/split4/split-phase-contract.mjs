/** CPU-only proof contract. Never launches a process, never approves media.
 * Caller must supervise owned children under the exclusive host GPU lease,
 * sample real telemetry, and pin the immutable receipts outside model context.
 */
const GIB=2**30;
const requireThat=(value,message)=>{if(!value)throw Error(message)};
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const key=x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x);
const integer=x=>Number.isSafeInteger(x)&&x>=0;
export function phasesFor({durationSeconds,total}){
 requireThat((durationSeconds===16&&total===4)||(durationSeconds===24&&total===6),'Only qualified short scales');
 return [...Array.from({length:total},(_,index)=>({kind:'sample',first:index,last:index+1,previous:index===0?null:index-1})),{kind:'collect',first:0,last:total}];
}
function measure(p){
 const s=p.telemetry;
 requireThat(Array.isArray(s)&&s.length>=2&&s.every((x,i)=>integer(x.at)&&integer(x.gpuUsedBytes)&&integer(x.gpuTotalBytes)&&x.gpuTotalBytes>=12*GIB&&x.gpuUsedBytes<=x.gpuTotalBytes&&integer(x.systemCommitBytes)&&integer(x.availableRAMBytes)&&(!i||x.at>s[i-1].at)),'Missing real telemetry');
 requireThat(s.every(x=>x.gpuTotalBytes===s[0].gpuTotalBytes)&&s.every(x=>x.availableRAMBytes>=4*GIB),'Unsafe phase reserve or GPU identity');
 requireThat(s[0].at<=p.startedAt&&s.at(-1).at>=p.completedAt,'Telemetry must span owned work');
 return {peakVRAMBytes:Math.max(...s.map(x=>x.gpuUsedBytes)),totalVRAMBytes:s[0].gpuTotalBytes,
  peakAdditionalSystemCommitBytes:Math.max(...s.map(x=>x.systemCommitBytes))-s[0].systemCommitBytes,
  minimumAvailableRAMBytes:Math.min(...s.map(x=>x.availableRAMBytes)),baseAvailableRAMBytes:s[0].availableRAMBytes};
}
export function validateSplit16({hardwareProfileSha,modelManifestSha,phases,cacheWitnesses,final,exclusiveLeaseVerified}){
 requireThat(sha(hardwareProfileSha)&&sha(modelManifestSha)&&exclusiveLeaseVerified===true&&phases?.length===5&&cacheWitnesses?.length===4,'Incomplete same-profile split qualification');
 const measured=[],identities=new Set();
 for(const [index,p] of phases.entries()){
  requireThat(p.profileSha===hardwareProfileSha&&p.modelManifestSha===modelManifestSha&&p.ownedChild===true&&p.exitConfirmed===true&&p.exitCode===0&&integer(p.pid)&&p.pid>0&&integer(p.startedAt)&&integer(p.completedAt)&&integer(p.exitedAt)&&p.startedAt<p.completedAt&&p.completedAt<=p.exitedAt&&sha(p.receiptSha),'Unowned or unfinished phase');
  requireThat(!identities.has(p.pid),'Same process reused instead of irreversible teardown');identities.add(p.pid);
  requireThat(index===0||phases[index-1].exitedAt<p.startedAt,'Overlapping processes');
  if(index<4){const w=cacheWitnesses[index];
   requireThat(p.kind==='sample'&&p.index===index&&p.samplerCycles===1&&w?.index===index&&key(w.upstreamKey)&&sha(w.latentSha256)&&integer(w.bytes)&&w.bytes>0&&w.bytes<=128*2**20&&w.tensorVerified===true&&p.cacheSha===w.latentSha256,'No exact owned native part');
   requireThat(index===0?p.previousCacheSha===null:p.previousCacheSha===cacheWitnesses[index-1].latentSha256,'Broken AV predecessor identity');
  }else requireThat(p.kind==='collect'&&p.samplerCycles===0&&p.diffusionLoads===0&&p.textEncoderLoads===0&&p.collector==='NGCollectVideo'&&p.cacheShaList?.length===4&&p.cacheShaList.every((x,i)=>x===cacheWitnesses[i].latentSha256),'Collector loaded forbidden weights or wrong prefix');
  measured.push(measure(p));
 }
 requireThat(final?.rawFrames===396&&final.exactFrames===384&&final.rawAudioSamples===528000&&final.exactAudioSamples===512000&&sha(final.rawMasterSha)&&sha(final.exactMasterSha)&&sha(final.receiptSha),'Exact delivery not established');
 requireThat(measured.every(x=>x.totalVRAMBytes===measured[0].totalVRAMBytes),'Hardware changed');
 return {state:'split16-candidate',profileSha:hardwareProfileSha,modelManifestSha,collector:'NGCollectVideo',durationSeconds:16,rawFrames:396,exactFrames:384,
  exclusiveLeaseVerified:true,retainedLatentIdentityVerified:true,receiptSha:final.receiptSha,rawMasterSha:final.rawMasterSha,exactMasterSha:final.exactMasterSha,
  peakVRAMBytes:Math.max(...measured.map(x=>x.peakVRAMBytes)),totalVRAMBytes:measured[0].totalVRAMBytes,
  peakAdditionalSystemCommitBytes:Math.max(...measured.map(x=>x.peakAdditionalSystemCommitBytes)),minimumAvailableRAMBytes:Math.min(...measured.map(x=>x.minimumAvailableRAMBytes)),
  measuredPhases:measured,verifiedMaster:false,audioReviewed:false,visualReviewed:false};
}
export function nextRequiredPhysicalRAM(proof){
 requireThat(proof?.state==='split16-candidate'&&integer(proof.peakAdditionalSystemCommitBytes),'No actual split-phase evidence');
 return Math.max(16*GIB,proof.peakAdditionalSystemCommitBytes+4*GIB);
}