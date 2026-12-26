import {createHash} from 'node:crypto';
const sha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const integer=Number.isSafeInteger;
const digest=o=>createHash('sha256').update(JSON.stringify(o)).digest('hex');
const requireThat=(c,m)=>{if(!c)throw Error(m)};

/** Windowing only bounds the scheduler; it never changes the immutable full project. */
export function planNativeWindows(contract,bound,{projectSha,modelSha,settingsSha,assetSha,maxParts=4}){
 requireThat([projectSha,modelSha,settingsSha,assetSha].every(sha)&&integer(maxParts)&&maxParts>=1&&maxParts<=4,'Unqualified window identity');
 requireThat(contract.durationSeconds===60&&contract.total===15&&contract.editorialFrames===1440&&contract.rawFrames===1450&&bound.parts.length===15&&bound.parts.every((p,i)=>p.index===i&&p.sampledFrames<=158&&p.headFrames===(i?22:0)),'Not qualified one-minute global plan');
 const scopeSha=digest({projectSha,modelSha,settingsSha,assetSha,editorialFrames:1440,rawFrames:1450});
 const windows=[];
 for(let start=0;start<bound.parts.length;start+=maxParts){
  const end=Math.min(start+maxParts,bound.parts.length),native=bound.parts.slice(start,end);
  windows.push({ordinal:windows.length+1,scopeSha,firstPart:start,lastExclusivePart:end,storyStartFrame:native[0].startFrame,
   storyEndFrame:native.at(-1).endFrame,previousPart:start?start-1:null,requiresPriorAVLatent:start>0,
   globalPartIndexes:native.map(p=>p.index),parts:native.map(p=>({...p})),requiresExclusiveLease:true,previewOnly:true});
 }
 return {scopeSha,projectSha,modelSha,settingsSha,assetSha,editorialFrames:1440,rawFrames:1450,windows,
  finalCollector:'NGCollectVideo',assemblyRequired:true,independentMasterQARequired:true,
  audioDriftWarning:bound.warnings.includes('audio_dulling'),renderReady:false};
}
/** A persisted window receipt is a candidate cache witness, never a visual approval. */
export function closeWindow(plan,index,records,prior){
 const w=plan.windows[index];
 requireThat(w&&Array.isArray(records)&&records.length===w.parts.length,'Incomplete native window');
 requireThat(index===0?prior===null:prior?.scopeSha===plan.scopeSha&&prior.windowOrdinal===index&&prior.lastPart===w.previousPart&&sha(prior.receiptSha),'Missing contiguous predecessor witness');
 requireThat(records.every((r,i)=>r.index===w.parts[i].index&&r.sampledFrames===w.parts[i].sampledFrames&&r.tensorVerified===true&&sha(r.latentSha256)&&/^[a-f0-9]{32}$/.test(r.upstreamKey)&&integer(r.bytes)&&r.bytes>0&&r.bytes<=128*1024*1024),'Unverified native latent');
 const base={schema:1,status:'candidate-cache',scopeSha:plan.scopeSha,windowOrdinal:index+1,lastPart:w.lastExclusivePart-1,
  previousWindowReceipt:prior?.receiptSha??null,records:structuredClone(records)};
 return {...base,receiptSha:digest(base)};
}
export function openWindow(plan,index,prior,actualPrior){
 const w=plan.windows[index];requireThat(w,'Invalid window ordinal');
 if(index===0){requireThat(prior===null&&actualPrior===null,'Unexpected initial latent');return {window:w,previous:null};}
 requireThat(prior?.status==='candidate-cache'&&prior.scopeSha===plan.scopeSha&&prior.windowOrdinal===index&&prior.lastPart===w.previousPart&&sha(prior.receiptSha),'Invalid predecessor');
 const base={...prior};delete base.receiptSha;requireThat(digest(base)===prior.receiptSha,'Changed predecessor receipt');
 const expected=prior.records.at(-1);
 requireThat(actualPrior?.index===expected.index&&actualPrior?.latentSha256===expected.latentSha256&&actualPrior?.upstreamKey===expected.upstreamKey&&actualPrior?.bytes===expected.bytes&&actualPrior?.sampledFrames===expected.sampledFrames,'Prior cache identity changed');
 return {window:w,previous:{...expected},bridge:'StartLoop.initial_iteration_value + NGChunkConditioning.previous',renderReady:false};
}
export function finalAssembly(plan,receipts,observations){
 requireThat(receipts.length===plan.windows.length,'Missing window');
 let prior=null;
 for(const [i,r] of receipts.entries()){
  const actual=i?observations.find(x=>x.index===plan.windows[i].previousPart):null;
  openWindow(plan,i,prior,actual);
  const verified=closeWindow(plan,i,r.records,prior);
  requireThat(verified.receiptSha===r.receiptSha,'Window receipt mutated');
  prior=r;
 }
 const records=receipts.flatMap(r=>r.records);
 requireThat(observations.length===records.length&&records.every(r=>observations.some(x=>x.index===r.index&&x.latentSha256===r.latentSha256&&x.upstreamKey===r.upstreamKey&&x.bytes===r.bytes&&x.sampledFrames===r.sampledFrames)),'Final latent cache verification failed');
 return {scopeSha:plan.scopeSha,records,collector:'NGCollectVideo',outputFrames:1450,editorialFrames:1440,trimFrames:10,requiresSpeechProofBeforeTrim:true,
  candidateOnly:true,requiresFinalVisualAudioSeamQA:true,requiresAudioDriftProof:plan.audioDriftWarning};
}
