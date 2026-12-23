import {createHash} from 'node:crypto';
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const int=Number.isSafeInteger;
const fail=m=>{throw Error(m)};
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const FPS=24;

/** Bounded independent QA, not the render windows. Review 12s cores with
 * up to 2s physical context on either side, never exceeding the validated
 * 16s local speech decoder limit. Identity is always the assembled master. */
export function planWindowQA({masterSha,frames,physicalSeams,shots}){
 if(!sha(masterSha)||frames!==1440||!Array.isArray(shots)||shots.length!==15||!Array.isArray(physicalSeams)||physicalSeams.length!==14)fail('Not exact one-minute candidate');
 if(shots.some((s,i)=>s.ordinal!==i+1||s.startFrame!==i*96||s.endFrame!==(i+1)*96||typeof s.expectedSpeech!=='string'))fail('Invalid editorial timing');
 if(physicalSeams.some((f,i)=>!int(f)||f<2||f+3>=frames||(i&&physicalSeams[i-1]>=f)))fail('Invalid native seam geometry');
 const seams=[...new Set([...physicalSeams,...shots.slice(1).map(s=>s.startFrame)])].sort((a,b)=>a-b);
 const windows=[];
 for(let start=0;start<frames;start+=288){
  const end=Math.min(frames,start+288),extractStart=Math.max(0,start-48),extractEnd=Math.min(frames,end+48);
  const coreShots=shots.filter(s=>s.startFrame>=start&&s.endFrame<=end).map(s=>({...s}));
  const coreSeams=seams.filter(f=>f>=start&&f<end);
  const samples=[...new Set([...coreShots.flatMap(s=>[s.startFrame,Math.floor((s.startFrame+s.endFrame-1)/2),s.endFrame-1]),...coreSeams.flatMap(f=>[f-2,f-1,f,f+1,f+2])])].sort((a,b)=>a-b);
  if(extractEnd-extractStart>384||samples.some(f=>f<extractStart||f>=extractEnd))fail('QA window exceeded bounds');
  windows.push({ordinal:windows.length+1,masterSha,coreStartFrame:start,coreEndFrame:end,extractStartFrame:extractStart,extractEndFrame:extractEnd,
   exactFrames:extractEnd-extractStart,absoluteVisualSamples:samples,requiredShotOrdinals:coreShots.map(s=>s.ordinal),requiredSeams:coreSeams,
   requiredSpeech:coreShots.filter(s=>s.expectedSpeech.trim()).map(s=>({ordinal:s.ordinal,text:s.expectedSpeech,firstFrame:s.startFrame,lastExclusive:s.endFrame})),
   localAudioMaxSeconds:(extractEnd-extractStart)/FPS});
 }
 return {masterSha,frames,windows,requiresIndependentMasterQA:true,renderReady:false};
}
export function verifyWindowQA({window,receipt}){
 if(!receipt||receipt.masterSha!==window.masterSha||receipt.ordinal!==window.ordinal||!sha(receipt.extractionSha)||receipt.exactFrames!==window.exactFrames||receipt.extractionStartFrame!==window.extractStartFrame||receipt.extractionEndFrame!==window.extractEndFrame)fail('Wrong extracted media identity');
 if(!Array.isArray(receipt.shots)||!Array.isArray(receipt.seams)||!Array.isArray(receipt.speech)||!Array.isArray(receipt.visualFrames))fail('Missing review evidence');
 const exactUnique=(actual,expected)=>actual.length===expected.length&&new Set(actual).size===actual.length&&actual.every(x=>expected.includes(x));
 if(!exactUnique(receipt.visualFrames,window.absoluteVisualSamples)||!exactUnique(receipt.shots.map(x=>x.ordinal),window.requiredShotOrdinals)||!exactUnique(receipt.seams.map(x=>x.frame),window.requiredSeams)||!exactUnique(receipt.speech.map(x=>x.ordinal),window.requiredSpeech.map(x=>x.ordinal)))fail('Incomplete evidence coverage');
 if([...receipt.shots,...receipt.seams].some(x=>x.status!=='pass'||!sha(x.evidenceSha)))fail('Unresolved visual or seam review');
 for(const s of receipt.speech){
  const expected=window.requiredSpeech.find(x=>x.ordinal===s.ordinal);
  if(s.status!=='pass'||!sha(s.firstAsrSha)||!sha(s.secondAsrSha)||s.firstAsrSha===s.secondAsrSha||s.firstText!==expected.text||s.secondText!==expected.text)fail('Independent dialogue not corroborated');
  for(const range of [s.firstLocalRange,s.secondLocalRange]){
   if(!Array.isArray(range)||range.length!==2||!range.every(Number.isFinite)||range[0]<0||range[1]<=range[0]||range[1]>window.localAudioMaxSeconds)fail('Bad ASR times');
   const first=window.extractStartFrame+range[0]*FPS,last=window.extractStartFrame+range[1]*FPS;
   if(first<expected.firstFrame||last>expected.lastExclusive)fail('Speech falls outside editorial shot');
  }
 }
 // Extra words/silence/ambience must be explicitly reviewed, even in windows with
 // no scripted speech. The digest is tied to same exact extraction.
 if(receipt.ambientStatus!=='pass'||!sha(receipt.ambientEvidenceSha)||receipt.noUnexpectedSpeech!==true||!sha(receipt.unexpectedSpeechEvidenceSha))fail('Missing sound review');
 return {state:'window-evidence-complete',masterSha:window.masterSha,ordinal:window.ordinal,evidenceSha:digest(receipt),receipt:structuredClone(receipt)};
}
export function collectWindowQA(plan,proofs){
 if(proofs.length!==plan.windows.length)fail('QA windows missing');
 const verified=proofs.map((r,i)=>verifyWindowQA({window:plan.windows[i],receipt:r.receipt}));
 if(verified.some((r,i)=>r.evidenceSha!==proofs[i].evidenceSha))fail('QA evidence history changed');
 return {masterSha:plan.masterSha,frames:plan.frames,completeWindowEvidence:true,requiresIndependentMasterReview:true,requiresAudioDriftReview:true,approved:false};
}
