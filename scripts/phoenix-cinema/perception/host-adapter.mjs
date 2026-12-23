import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bindCpuEvidence, planPerceptionEvidence } from './perception-planner.mjs';
const script = fileURLToPath(new URL('./scene_probe.py', import.meta.url));
const exec = promisify(execFile);
const MAX_CANDIDATE_REVIEWS = 24;

/** Compare the exact adjacent frames on either side of a significant visible
 * edit, plus two context frames each way. Candidate locations are not verdicts.
 * Actual shot metadata should be supplied, not inferred from clip duration. */
export function visualReviewWindows(manifest,evidence,budget=MAX_CANDIDATE_REVIEWS){
 if(!Number.isSafeInteger(budget)||budget<1||budget>MAX_CANDIDATE_REVIEWS)throw Error('Invalid visual-review budget');
 const bound=bindCpuEvidence(manifest,evidence);
 const candidates=bound.cuts.filter(c=>!manifest.expectedBoundaries.includes(c.frame));
 const prioritized=[...candidates].sort((a,b)=>b.pixelDifference-a.pixelDifference||a.frame-b.frame);
 const windows=prioritized.slice(0,budget).sort((a,b)=>a.frame-b.frame).map(c=>{
  const first=Math.max(0,c.frame-2),last=Math.min(manifest.totalFrames-1,c.frame+2);
  const source=manifest.shots.find(s=>s.startFrame<=c.frame-1&&s.endFrame>c.frame-1);
  const target=manifest.shots.find(s=>s.startFrame<=c.frame&&s.endFrame>c.frame);
  const nearby=[...new Set([source.ordinal-1,source.ordinal,target.ordinal,target.ordinal+1])].filter(n=>n>0&&n<=manifest.shots.length);
  const samples=Array.from({length:last-first+1},(_,n)=>first+n);
  return {kind:'visible-cut-candidate',frame:c.frame,first,last,samples,observedShotOrdinal:source.ordinal,
   plannedNextContextOrdinals:nearby,metrics:{pixelDifference:c.pixelDifference,histogramDifference:c.histogramDifference,colorShift:c.colorShift},
   distanceToPlannedFrames:c.distanceToPlannedFrames,verdict:'not-issued'};
 });
 return {schema:1,candidateSha:manifest.candidateSha,approval:'not-issued',windows,unreviewedCandidateFrames:prioritized.slice(budget).map(c=>c.frame),candidateCount:candidates.length};
}

/** Host-owned adapter. All paths originate from the authenticated local runtime,
 * not a model/user string. Spawns no shell, downloads nothing, forces CPU.
 * Abort is propagated; optional missing/bad evidence never becomes approval. */
export async function collectVisibleCuts({python,allowedRoot,candidatePath,manifest,signal,timeoutMs=120000,reviewBudget=MAX_CANDIDATE_REVIEWS}){
 signal?.throwIfAborted();
 planPerceptionEvidence(manifest); // validate timing, contiguous ranges and status schema
 try{
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1000||timeoutMs>120000||!Number.isSafeInteger(reviewBudget)||reviewBudget<1||reviewBudget>MAX_CANDIDATE_REVIEWS)throw Error('Invalid CPU evidence bound');
  if(![python,allowedRoot,candidatePath].every(p=>typeof p==='string'&&isAbsolute(p)))throw Error('Expected absolute trusted paths');
  const [root,candidate,pythonPath]=await Promise.all([realpath(allowedRoot),realpath(candidatePath),realpath(python)]);
  const rel=relative(root,candidate);
  if(!rel||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel))throw Error('Candidate outside owned root');
  const args=['-I','-B',script,'--root',root,'--path',candidate,'--sha',manifest.candidateSha,'--frames',String(manifest.totalFrames),'--fps',String(manifest.fps),'--boundaries',JSON.stringify(manifest.expectedBoundaries)];
  const {stdout}=await exec(pythonPath,args,{signal,windowsHide:true,timeout:timeoutMs,maxBuffer:2097152,env:{...process.env,CUDA_VISIBLE_DEVICES:'',OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1'}});
  signal?.throwIfAborted();
  const probe=JSON.parse(stdout),bound=bindCpuEvidence(manifest,probe),review=visualReviewWindows(manifest,probe,reviewBudget);
  return {status:'measured',...review,boundaryMetrics:bound.boundaryMetrics};
 }catch(e){
  signal?.throwIfAborted();
  return {status:'unavailable',candidateSha:manifest.candidateSha,approval:'not-issued',windows:[],reason:'Local CPU visible-cut evidence unavailable; preserve semantic review and unknown evidence status.'};
 }
}
