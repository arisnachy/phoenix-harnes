/** Read-only pre-encoder recovery admission. One exact host claim; no general resume. */
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
const sha=b=>createHash('sha256').update(b).digest('hex'), hex=/^[a-f0-9]{64}$/, uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const fail=()=>{throw Error('Exact pre-encoder recovery evidence changed')};
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const checked=(path,max)=>{const s=lstatSync(path);if(!s.isFile()||s.isSymbolicLink()||s.size>max||!same(realpathSync(path),path))fail();return readFileSync(path)};
const list=(path,names)=>{const s=lstatSync(path);if(!s.isDirectory()||s.isSymbolicLink()||!same(realpathSync(path),path)||JSON.stringify(readdirSync(path).sort())!==JSON.stringify([...names].sort()))fail()};
export const pinnedFiles=['request.json','reference-0.png','claim','input-plan.json','api-graph.json','admission.json','preview.json','output/plan-keys.json','planner/graph.json','planner/phase-receipt.json'];
export function readPreencoderResume({root,requestPath,manifestPath,manifestSha,profileSha,assetProofSha}){
 const bytes=checked(manifestPath,8192);if(!hex.test(manifestSha)||sha(bytes)!==manifestSha)fail();const m=JSON.parse(bytes);
 if(m.version!==1||m.reason!=='Insufficient phase commit headroom before encoder-0'||!hex.test(m.requestId)||!uuid.test(m.qualificationId)||!uuid.test(m.jobId)||m.profileSha!==profileSha||m.assetProofSha!==assetProofSha||Object.keys(m.files??{}).length!==pinnedFiles.length||!pinnedFiles.every(x=>hex.test(m.files[x])))fail();
 const folder=join(root,'host-requests',m.requestId),job=join(root,'jobs',m.jobId);if(!same(requestPath,join(folder,'request.json'))||!same(manifestPath,join(folder,'preencoder-resume.json')))fail();
 list(job,['admission.json','api-graph.json','input-plan.json','preview.json','input','output','planner']);const inputDir=join(job,'input');const inputNames=readdirSync(inputDir);list(inputDir,inputNames.includes('3d')?['3d','reference-0.png']:['reference-0.png']);if(inputNames.includes('3d'))list(join(inputDir,'3d'),[]);list(join(job,'output'),['conditions','h3-director-resume','plan-keys.json']);list(join(job,'output','conditions'),[]);list(join(job,'output','h3-director-resume'),[]);
 const files={};for(const name of pinnedFiles){const path=name==='claim'?join(root,'host-requests','split60-attempt-'+m.qualificationId+'.json'):['request.json','reference-0.png'].includes(name)?join(folder,name):join(job,name);const b=checked(path, name==='reference-0.png'?32*2**20:2*2**20);if(sha(b)!==m.files[name])fail();files[name]=b;}
 if(sha(checked(join(job,'input','reference-0.png'),32*2**20))!==m.files['reference-0.png'])fail();
 const claim=JSON.parse(files.claim),request=JSON.parse(files['request.json']),r=JSON.parse(files['planner/phase-receipt.json']),pg=JSON.parse(files['planner/graph.json']);
 if(claim.requestId!==m.requestId||claim.qualificationId!==m.qualificationId||!Number.isSafeInteger(claim.at)||r.phaseId!=='planner'||r.kind!=='planner'||r.ordinal!==0||r.ownedChild!==true||r.exitConfirmed!==true||!Number.isSafeInteger(r.startedAt)||!Number.isSafeInteger(r.exitedAt)||r.startedAt<claim.at||r.exitedAt<=r.startedAt||r.profileSha!==profileSha||r.modelManifestSha!==assetProofSha||r.diffusionLoaded!==false||r.textEncoderLoaded!==false||r.vaeLoaded!==false||r.samplerCycles!==0||r.peakVRAMBytes>11.75*2**30||r.minAvailableRAMBytes<4*2**30||r.graphSha!==m.files['planner/graph.json']||request.plan?.approvedReferences?.length!==1||!same(request.plan.approvedReferences[0].path,join(folder,'reference-0.png'))||pg['9']?.class_type!=='PHOENIXNG60Scale60PlanKeys')fail();
 delete pg['9'];if(sha(JSON.stringify(pg))!==m.files['api-graph.json'])fail();
 return {job,id:m.jobId,files:m.files,receipt:{...r,receiptSha:m.files['planner/phase-receipt.json']},resumeClaimPath:join(folder,'preencoder-resume-claimed.json')};
}
