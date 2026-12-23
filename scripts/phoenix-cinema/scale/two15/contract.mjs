/** DRAFT: CPU-only two continuous-native-take qualification. No runtime activation. */
import {createHash} from 'node:crypto';
const G=2**30,HEX=/^[a-f0-9]{64}$/,KEY=/^[a-f0-9]{32}$/;
const digest=x=>typeof x==='string'&&HEX.test(x),key=x=>typeof x==='string'&&KEY.test(x),int=Number.isSafeInteger;
const requireThat=(v,msg)=>{if(!v)throw Error(msg)};
const sha=x=>createHash('sha256').update(typeof x==='string'?x:JSON.stringify(x)).digest('hex');
export function prepareTwo15(fixture){
 const f=structuredClone(fixture),d=f?.director;
 requireThat(d?.project_seconds===30&&d.chunk_seconds===15&&d.width===864&&d.height===480&&d.mode==='ref2va'&&d.continuity==='video_audio'&&String(d.pin_frames)==='22','Need explicit two native takes of 15 seconds');
 const doc=JSON.parse(d.shots);requireThat(doc.format==='h3-director-shots'&&doc.schema_version===1&&doc.shots?.length===2&&doc.shots.every((s,i)=>s.id&&s.start===i*15&&s.end===(i+1)*15&&s.text?.trim())&&new Set(doc.shots.map(s=>s.id)).size===2&&doc.shots[0].text!==doc.shots[1].text&&f.contexts?.length===1,'Need two distinct editorial shots and single approved reference');
 d.project_seconds=736/24;return {fixture:f,shotIds:doc.shots.map(s=>s.id),rawFrames:736,exactFrames:720,rawAudioSamples:981333,exactAudioSamples:960000,trimFrames:16};
}
/** The expected 362+374 layout is deliberately strict until the actual CPU plan proves it. */
export function bindTwo15({contract,preview,keys,profileSha,assetProofSha,graphSha,inputAssetsSha,referenceSha,plannerEvidenceSha,seed}){
 requireThat([profileSha,assetProofSha,graphSha,inputAssetsSha,referenceSha,plannerEvidenceSha].every(digest)&&seed===42,'Missing exact source/CPU planner evidence');
 requireThat(preview?.ok===true&&preview.width===864&&preview.height===480&&preview.fps===24&&preview.requested_frames===736&&preview.total_frames===736&&preview.chunks?.length===2&&preview.issues?.every(i=>i.code==='audio_dulling')&&keys?.state==='planned-only'&&keys.records?.length===2,'Not a qualified two-take CPU plan');
 const expected=[[0,362,362,0],[362,736,396,22]],seen=new Set();
 const parts=preview.chunks.map((c,i)=>{
  const [start,end,sampled,head]=expected[i],r=keys.records[i];
  requireThat(c.index===i&&c.mode==='ref2va'&&c.story_start_f===start&&c.story_end_f===end&&c.delivered_frames===end-start&&c.sampled_frames===sampled&&c.head_frames===head&&c.sampled_frames===c.delivered_frames+c.head_frames&&(sampled-5)%17===0&&r.index===i&&r.storyStartFrame===start&&r.storyEndFrame===end&&r.sampledFrames===sampled&&r.headFrames===head&&r.prompt===c.prompt&&key(r.upstreamKey)&&c.refs?.some(x=>x.ctx_id===contract.fixture.contexts[0].widgets.context_id),'Native frame/key/reference mismatch');
  for(const s of c.shots??[]){const n=contract.shotIds.indexOf(s.shot_id);requireThat(n>=0&&s.shot_start_f===n*360&&s.shot_end_f===(n+1)*360,'Editorial identity changed');seen.add(n)}
  return {index:i,startFrame:start,endFrame:end,sampledFrames:sampled,headFrames:head,upstreamKey:r.upstreamKey,promptSha:sha(c.prompt)};
 });
 requireThat(seen.size===2&&new Set(parts.map(p=>p.upstreamKey)).size===2,'Missing distinct editorial/latent identity');
 const plan={state:'two15-plan',profileSha,assetProofSha,graphSha,inputAssetsSha,referenceSha,plannerEvidenceSha,seed,parts,shotIds:[...contract.shotIds],rawFrames:736,exactFrames:720,rawAudioSamples:981333,exactAudioSamples:960000,trimFrames:16,warnings:preview.issues.map(i=>i.code),estimatedCollectionBytes:2*736*864*480*3*4,approved:false};
 return {...plan,planBindingSha:sha(plan)};
}
function phaseSafe(f,id,profile,assets){
 const kind=id.split('-')[0];return f?.phaseId===id&&f.kind===kind&&f.ownedChild===true&&f.exitConfirmed===true&&f.profileSha===profile&&f.modelManifestSha===assets&&digest(f.receiptSha)&&int(f.pid)&&int(f.startedAt)&&int(f.exitedAt)&&f.exitedAt>f.startedAt&&int(f.peakVRAMBytes)&&f.peakVRAMBytes>0&&f.peakVRAMBytes<=11.75*G&&int(f.minAvailableRAMBytes)&&f.minAvailableRAMBytes>=4*G&&int(f.peakAdditionalSystemCommitBytes)&&f.peakAdditionalSystemCommitBytes>0&&f.diffusionLoaded===(kind==='sampler')&&f.textEncoderLoaded===(kind==='encoder')&&f.vaeLoaded===['encoder','collector'].includes(kind)&&f.samplerCycles===(kind==='sampler'?1:0);
}
function observedSpeech(e,shaValue){
 return e?.candidateSha===shaValue&&(e.plannedCount===0||e.plannedCount===1)&&e.qualificationEligible===true&&e.verdict===(e.plannedCount?'once-confirmed':'silent-confirmed')&&e.observed?.length>=2&&e.observed.every(v=>v.valid===true&&v.exact===true&&v.count===e.plannedCount&&digest(v.receiptSha)&&typeof v.engine==='string'&&v.engine.trim())&&new Set(e.observed.map(v=>v.engine.trim().toLowerCase())).size===e.observed.length&&new Set(e.observed.map(v=>v.receiptSha)).size===e.observed.length&&(e.plannedCount===0||e.observed.every(v=>Number.isFinite(v.start)&&Number.isFinite(v.end)&&v.end>v.start&&Math.min(e.observed[0].end,v.end)-Math.max(e.observed[0].start,v.start)>=.5*Math.min(e.observed[0].end-e.observed[0].start,v.end-v.start)));
}
function qualityEligible(q,{rawSha,exactSha,referenceSha,planSha}){
 return q?.schemaVersion===1&&q.rawCandidateSha===rawSha&&q.candidateSha===exactSha&&q.referenceSha===referenceSha&&q.planSha===planSha&&digest(q.receiptSha)&&q.independentAudio===true&&q.independentVisual===true&&q.exactSpeechVerified===true&&observedSpeech(q.speechOccurrences?.raw,rawSha)&&observedSpeech(q.speechOccurrences?.exact,exactSha)&&q.speechOccurrences.raw.plannedCount===q.speechOccurrences.exact.plannedCount&&q.noUnplannedVoice===true&&q.tailSpeechSafe===true&&q.confirmedVisualMismatch===false&&q.confirmedLipMismatch===false&&q.noConfirmedPersistentAmbientDeterioration===true&&q.qualificationEligible===true&&(q.visualVerdict==='approved'||q.visualVerdict==='not-certified'&&q.scopedLipUncertainty===true)&&(q.audioVerdict==='approved'||q.audioVerdict==='speech-approved-ambient-review'&&q.scopedAmbientUncertainty===true);
}
/** A real standalone single15 receipt is a measured baseline, NEVER a first global latent. */
export function admitTwo15({plan,proof15,proof15Sha,review15,packetProof,availableRAMBytes,commitHeadroomBytes,operatorQualifiedOptIn}){
 const p=proof15,q=review15;
 requireThat(plan?.state==='two15-plan'&&operatorQualifiedOptIn===true&&digest(proof15Sha)&&p?.state==='single15-candidate'&&p.verifiedMaster===false&&p.requiresIndependentQA===true&&p.profileSha===plan.profileSha&&p.assetProofSha===plan.assetProofSha&&p.referenceSha===plan.referenceSha&&p.completed===1&&p.total===1&&p.technical?.videoFrames===360&&p.technical.audioSamples===480000&&p.rawTechnical?.videoFrames===362&&p.rawTechnical.audioSamples===482667&&digest(p.planSha)&&digest(p.rawMasterSha)&&digest(p.exactMasterSha),'Missing completed same-reference native15 baseline');
 requireThat(q?.proof15Sha===proof15Sha&&qualityEligible(q,{rawSha:p.rawMasterSha,exactSha:p.exactMasterSha,referenceSha:p.referenceSha,planSha:p.planSha}),'Missing independent native15 review');
 const ids=['planner','encoder-0','sampler-0','collector'];
 requireThat(p.phases?.length===4&&p.phases.every((f,i)=>phaseSafe(f,ids[i],p.profileSha,p.assetProofSha)&&(i===0||p.phases[i-1].exitedAt<f.startedAt))&&new Set(p.phases.map(f=>f.pid)).size===4,'Missing isolated measured native15 stages');
 const w=p.witnesses?.[0];requireThat(p.witnesses?.length===1&&w?.index===0&&w.sampledFrames===362&&key(w.upstreamKey)&&digest(w.latentSha256)&&w.tensorVerified===true&&int(w.bytes)&&w.bytes>0&&w.bytes<=128*2**20,'Missing exact native15 latent');
 requireThat(packetProof?.upstreamKey===w.upstreamKey&&packetProof.graphSha===p.graphSha&&packetProof.assetProofSha===p.assetProofSha&&digest(packetProof.receiptSha)&&digest(packetProof.packetSha)&&int(packetProof.bytes)&&packetProof.bytes>0&&packetProof.bytes<=512*2**20,'Missing measured exact native15 condition packet');
 requireThat(int(p.admission?.requiredPhysicalRAMBytes)&&p.admission.requiredPhysicalRAMBytes>=16*G&&int(availableRAMBytes)&&availableRAMBytes>=p.admission.requiredPhysicalRAMBytes,'Insufficient actual physical memory before qualification');
 const priorEncoder=p.phases[1].peakAdditionalSystemCommitBytes,priorSampler=p.phases[2].peakAdditionalSystemCommitBytes,priorCollector=p.phases[3].peakAdditionalSystemCommitBytes;
 const ratio=396/362,ceil=Math.ceil;
 const phaseCommitCaps={encoder0:priorEncoder,sampler0:priorSampler,prefixCollector:priorCollector,encoder1:ceil(priorEncoder*ratio),sampler1:ceil(priorSampler*ratio),collector:ceil(Math.max(priorCollector*736/362,plan.estimatedCollectionBytes+8*G))};
 requireThat(int(commitHeadroomBytes)&&commitHeadroomBytes>=Math.max(...Object.values(phaseCommitCaps))+4*G,'Insufficient measured commit headroom before qualification');
 return {candidateOnly:true,approved:false,requiredPhysicalRAMBytes:p.admission.requiredPhysicalRAMBytes,phaseCommitCaps,maxPacketBytes:Math.min(512*2**20,ceil(packetProof.bytes*ratio)),maxLatentBytes:128*2**20,minimumLiveRAMBytes:4*G,minimumCommitReserveBytes:4*G,maximumVRAMBytes:11.75*G,requireExclusiveGpuLease:true,requireFreshStageTelemetry:true,requireFirstPrefixReview:true,priorProof15Sha:proof15Sha,priorLatentSha:w.latentSha256,planBindingSha:plan.planBindingSha,estimateCaveat:'Expanded phase ceilings from measured native15 actual peaks, not a guarantee; retain all original resource reserves and fail closed.'};
}
/** Must check current global first cache and review, not prior independent 15s output. */
export function bindSecondTake({plan,admission,checkpoint,review,availableRAMBytes,commitHeadroomBytes}){
 const a=plan.parts[0],b=plan.parts[1],c=checkpoint;
 requireThat(admission?.candidateOnly===true&&admission.planBindingSha===plan.planBindingSha&&c?.state==='two15-prefix-candidate'&&c.planBindingSha===plan.planBindingSha&&c.profileSha===plan.profileSha&&c.assetProofSha===plan.assetProofSha&&c.graphSha===plan.graphSha&&c.inputAssetsSha===plan.inputAssetsSha&&c.referenceSha===plan.referenceSha&&c.upstreamKey===a.upstreamKey&&c.promptSha===a.promptSha&&c.index===0&&c.sampledFrames===362&&c.tensorVerified===true&&digest(c.latentSha)&&digest(c.receiptSha)&&digest(c.rawPreviewSha)&&digest(c.editorialPreviewSha)&&c.rawFrames===362&&c.editorialFrames===360&&c.rawAudioSamples===482667&&c.editorialAudioSamples===480000&&c.ownedChildrenExited===true&&c.exclusiveGpuReleased===true,'Missing reviewed global first exact AV checkpoint');
 requireThat(review?.prefixReceiptSha===c.receiptSha&&review?.latentSha===c.latentSha&&qualityEligible(review,{rawSha:c.rawPreviewSha,exactSha:c.editorialPreviewSha,referenceSha:c.referenceSha,planSha:plan.planBindingSha}),'First native take has not passed independent evidence review');
 requireThat(int(availableRAMBytes)&&availableRAMBytes>=admission.requiredPhysicalRAMBytes&&int(commitHeadroomBytes)&&commitHeadroomBytes>=Math.max(admission.phaseCommitCaps.encoder1,admission.phaseCommitCaps.sampler1)+4*G,'Insufficient fresh memory for second native take');
 return {profileSha:plan.profileSha,assetProofSha:plan.assetProofSha,graphSha:plan.graphSha,index:1,upstreamKey:b.upstreamKey,previousLatentSha:c.latentSha,sampledFrames:b.sampledFrames,headFrames:22,prefixReceiptSha:c.receiptSha,reviewReceiptSha:review.receiptSha,requireNewExclusiveGpuLease:true,approved:false};
}
