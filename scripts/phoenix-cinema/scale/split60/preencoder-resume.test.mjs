import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readPreencoderResume } from './preencoder-resume.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'phoenix-resume-test-')),requestId='a'.repeat(64),qualificationId='12345678-1234-1234-1234-123456789abc',jobId='12345678-1234-1234-1234-123456789abd',profileSha='b'.repeat(64),assetProofSha='c'.repeat(64);
 const folder=join(root,'host-requests',requestId),job=join(root,'jobs',jobId),files={};
 for(const d of [folder,join(job,'input'),join(job,'output','conditions'),join(job,'output','h3-director-resume'),join(job,'planner')])mkdirSync(d,{recursive:true});
 function put(name,b){const p=name==='claim'?join(root,'host-requests','split60-attempt-'+qualificationId+'.json'):['request.json','reference-0.png'].includes(name)?join(folder,name):join(job,name);const s=typeof b==='string'?b:JSON.stringify(b);writeFileSync(p,s);files[name]=sha(s);return s}
 put('claim',{requestId,qualificationId,at:1});put('request.json',{plan:{approvedReferences:[{path:join(folder,'reference-0.png')}]}});const image=put('reference-0.png','fake PNG');writeFileSync(join(job,'input','reference-0.png'),image);const graph={'8':{class_type:'NGH3Director'}};put('api-graph.json',graph);put('planner/graph.json',{...graph,'9':{class_type:'PHOENIXNG60Scale60PlanKeys'}});put('planner/phase-receipt.json',{kind:'planner',phaseId:'planner',ordinal:0,ownedChild:true,exitConfirmed:true,startedAt:2,exitedAt:3,profileSha,modelManifestSha:assetProofSha,diffusionLoaded:false,textEncoderLoaded:false,vaeLoaded:false,samplerCycles:0,peakVRAMBytes:1024,minAvailableRAMBytes:5*2**30,graphSha:files['planner/graph.json']});for(const n of ['input-plan.json','admission.json','preview.json','output/plan-keys.json'])put(n,{});
 const manifestPath=join(folder,'preencoder-resume.json'),m={version:1,reason:'Insufficient phase commit headroom before encoder-0',requestId,qualificationId,jobId,profileSha,assetProofSha,files};const b=JSON.stringify(m);writeFileSync(manifestPath,b);return {args:{root,requestPath:join(folder,'request.json'),manifestPath,manifestSha:sha(b),profileSha,assetProofSha},m,job,folder};
}
test('returns only the exact completed CPU planner and existing job',()=>{const f=fixture(),r=readPreencoderResume(f.args);assert.equal(r.job,f.job);assert.equal(r.receipt.receiptSha,f.m.files['planner/phase-receipt.json']);assert.equal(r.id,f.m.jobId)});
test('rejects changed copied reference, phase already created, and mismatched manifest',()=>{let f=fixture();writeFileSync(join(f.job,'input','reference-0.png'),'changed');assert.throws(()=>readPreencoderResume(f.args));f=fixture();mkdirSync(join(f.job,'encoder-0'));assert.throws(()=>readPreencoderResume(f.args));f=fixture();assert.throws(()=>readPreencoderResume({...f.args,manifestSha:'f'.repeat(64)}));});

test('permits only an empty planner-created 3d input directory',()=>{const f=fixture(),d=join(f.job,'input','3d');mkdirSync(d);assert.equal(readPreencoderResume(f.args).id,f.m.jobId);writeFileSync(join(d,'unexpected.bin'),'new');assert.throws(()=>readPreencoderResume(f.args));});
