/** Owned 16s three-process qualification; no live activation by this source. */
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFileSync,writeFileSync,mkdirSync,realpathSync,lstatSync,createWriteStream,createReadStream,readdirSync,copyFileSync,constants} from 'node:fs';
import {join,basename,dirname,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {freemem} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
const root=dirname(fileURLToPath(import.meta.url)),exec=promisify(execFile);
const hash=b=>createHash('sha256').update(b).digest('hex'),hex=/^[a-f0-9]{64}$/,uuid=/^[a-f0-9-]{36}$/;
const [reqPath,py]=process.argv.slice(2);
if(process.env.PHOENIX_NG_GPU_LEASE!=='held-by-phoenix'||process.env.PHOENIX_NG_SPLIT4_QUALIFIED!=='host-opt-in'||!py||!isAbsolute(py))throw Error('Requires real owning host GPU lease and explicit streaming qualification.');
const abort=new AbortController(),cancel=()=>abort.abort(Error('Streaming cancelled'));
process.once('disconnect',cancel);process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
process.on('message',m=>{if(m?.type==='abort')cancel()});
const rb=readFileSync(reqPath);
if(rb.length>65536||hash(rb)!==process.env.PHOENIX_NG_SPLIT4_REQUEST_SHA)throw Error('Unpinned cache request.');
const req=JSON.parse(rb);
if(!uuid.test(req.jobId)||![req.profileSha,req.graphSha,req.receiptSha,req.assetProofSha].every(x=>typeof x==='string'&&hex.test(x))||req.assetProofSha!==process.env.PHOENIX_NG_SPLIT4_ASSET_PROOF_SHA||!Array.isArray(req.witnesses)||req.witnesses.length!==4)throw Error('Invalid exact cache identity.');
const job=join(root,'jobs',req.jobId),output=join(job,'output'),input=join(job,'input');
const safe=(path,limit)=>{const s=lstatSync(path);if(s.isSymbolicLink()||!s.isFile()||s.size>limit||realpathSync(path).toLowerCase()!==path.toLowerCase())throw Error('Unsafe owned file');return readFileSync(path)};
if(realpathSync(job).toLowerCase()!==job.toLowerCase()||realpathSync(output).toLowerCase()!==output.toLowerCase()||realpathSync(input).toLowerCase()!==input.toLowerCase())throw Error('Unexpected job path');
const verifiedInputAssets=()=>{
 if(!Array.isArray(req.inputAssets)||!req.inputAssets.length)throw Error('Input assets must be pinned');
 const seen=new Set();
 for(const a of req.inputAssets){
  if(typeof a.name!=='string'||basename(a.name)!==a.name||a.name.includes('..')||seen.has(a.name)||!hex.test(a.sha)||!Number.isSafeInteger(a.bytes)||a.bytes<1||a.bytes>128*1024**2)throw Error('Unsafe input asset');
  seen.add(a.name);const b=safe(join(input,a.name),128*1024**2);
  if(b.length!==a.bytes||hash(b)!==a.sha)throw Error('Original input asset changed');
 }
};
verifiedInputAssets();
const receiptBytes=safe(join(job,'receipt.json'),65536),receipt=JSON.parse(receiptBytes);
const graph=JSON.parse(safe(join(job,'api-graph.json'),65536));
if(hash(receiptBytes)!==req.receiptSha||hash(JSON.stringify(graph))!==req.graphSha||receipt.graphSha!==req.graphSha||receipt.completed!==4||receipt.total!==4||receipt.plannedFrames!==384||receipt.rawPlannedFrames!==396||receipt.modelSha!=='2299f7312f8e639581881c02a4579d3a1270f1540dacb264a4a39dd2e33f7d0e')throw Error('Not verified original 16s native cache.');
const graphInputNames=Object.values(graph).filter(n=>['NGContextImage','NGContextAudio','NGContextVideo'].includes(n.class_type)).map(n=>n.inputs[n.class_type.slice('NGContext'.length).toLowerCase()]);
if(graphInputNames.length!==req.inputAssets.length||graphInputNames.some(name=>typeof name!=='string'||!req.inputAssets.some(a=>a.name===name)))throw Error('Input asset list does not match graph');
const manifestBytes=safe(join(root,'model-assets-sha256-v1.json'),65536);
const configBytes=safe(join(root,'models.yaml'),65536);
if(hash(manifestBytes)!==req.assetProofSha||hash(configBytes)!==req.modelsConfigSha)throw Error('Model manifest or search config changed');
const manifest=JSON.parse(manifestBytes),modelConfig=JSON.parse(configBytes);
if(manifest.version!==1||manifest.models?.length!==4||!modelConfig.media||!isAbsolute(modelConfig.media.base_path))throw Error('Unqualified model registry');
const expectedNodes=[['1','unet_name','diffusion_models'],['2','clip_name','text_encoders'],['3','vae_name','vae'],['4','vae_name','vae']];
const verifiedModelAssets=[];
for(const [id,field,category] of expectedNodes){
 const m=manifest.models.find(x=>x.nodeId===id);
 if(!m||m.name!==graph[id]?.inputs?.[field]||basename(m.name)!==m.name||!hex.test(m.sha256)||!Number.isSafeInteger(m.bytes)||m.bytes<1)throw Error('Loaded model identity changed');
 const sub=modelConfig.media[category];
 if(typeof sub!=='string'||basename(sub)!==sub||sub.includes('..'))throw Error('Unexpected model directory');
 const p=join(modelConfig.media.base_path,sub,m.name);
 const canonical=realpathSync(p);
 const physical=req.physicalModels?.find(x=>x.nodeId===id);
 if(!physical||typeof physical.canonicalPath!=='string'||!isAbsolute(physical.canonicalPath)||canonical.toLowerCase()!==physical.canonicalPath.toLowerCase()||physical.sha256!==m.sha256||physical.bytes!==m.bytes)throw Error('Physical checkpoint path not pinned');
 const st=lstatSync(p);
 if(!st.isFile()||st.isSymbolicLink()||st.size!==m.bytes||Math.abs(st.mtimeMs-Date.parse(m.lastWriteUtc))>1)throw Error('Physical model metadata changed');
 const shaFile=createHash('sha256');for await(const buffer of createReadStream(p,{highWaterMark:8*1024**2,signal:abort.signal}))shaFile.update(buffer);
 const stAfter=lstatSync(p);
 if(stAfter.size!==st.size||stAfter.mtimeMs!==st.mtimeMs||shaFile.digest('hex')!==m.sha256)throw Error('Physical model SHA changed');
 verifiedModelAssets.push({nodeId:id,name:m.name,bytes:m.bytes,sha256:m.sha256,mtimeMs:st.mtimeMs,canonicalPath:canonical});
}
const history=JSON.parse(safe(join(job,'history.json'),1024*1024));
if(history.status?.status_str!=='success'||history.status?.completed!==true)throw Error('Original sampling not complete.');
function verifyCache(){for(const [i,w] of req.witnesses.entries()){
 if(w.index!==i||!(/^[a-f0-9]{32}$/.test(w.upstreamKey))||!hex.test(w.latentSha256)||w.sampledFrames!==receipt.chunks[i].sampled||w.bytes<=0||w.bytes>128*1024**2)throw Error('Invalid cache witness');
 const b=safe(join(output,'h3-director-resume',w.upstreamKey+'.pt'),128*1024**2);
 if(b.length!==w.bytes||hash(b)!==w.latentSha256)throw Error('Cache changed');
}}
verifyCache();
const originals=[receipt.rawMaster,receipt.master].map(path=>{if(typeof path!=='string'||dirname(path).toLowerCase()!==output.toLowerCase())throw Error('Original master path mismatch');return {path,sha:hash(safe(path,128*1024**2))}});
if(originals[0].sha!==req.originalRawMasterSha||originals[1].sha!==req.originalExactMasterSha)throw Error('Original candidate bytes differ from maintenance request');
// The corrected packet request is already pinned by host; enforce the same exact selected plan.
const originalDoc=JSON.parse(graph['8'].inputs.shots),editedDoc=JSON.parse(req.shots);
const before={...originalDoc},after={...editedDoc};delete before.part_prompts;delete after.part_prompts;
if(hash(Buffer.from(req.shots,'utf8'))!==req.correctedShotsDocumentSha||JSON.stringify(before)!==JSON.stringify(after)||req.correctedKeys?.length!==4||req.correctedKeys.some(k=>!(/^[a-f0-9]{32}$/.test(k)))||req.correctedKeys.slice(0,3).some((k,i)=>k!==req.witnesses[i].upstreamKey)||req.correctedKeys[3]===req.witnesses[3].upstreamKey||editedDoc.part_prompts?.at(-1)?.index!==3||editedDoc.part_prompts?.at(-1)?.key!==req.originalPromptKey)throw Error('Invalid exact fourth scope');
const proofId=randomUUID(),sandbox=join(job,'split-proof-'+proofId),out=join(sandbox,'output'),cache=join(out,'h3-director-resume'),conditions=join(out,'conditions');
for(const p of [sandbox,out,cache,conditions])mkdirSync(p);
for(const w of req.witnesses.slice(0,3)){
 const src=join(output,'h3-director-resume',w.upstreamKey+'.pt'),dest=join(cache,w.upstreamKey+'.pt');
 copyFileSync(src,dest,constants.COPYFILE_EXCL);
 if(hash(safe(dest,128*1024**2))!==w.latentSha256)throw Error('Copied predecessor identity mismatch');
}
const existingCorrected=join(output,'h3-director-resume',req.correctedKeys[3]+'.pt');
const existingCorrectedSha=hash(safe(existingCorrected,128*1024**2)); // actual prior R79 selective correction baseline
if(existingCorrectedSha!==process.env.PHOENIX_NG_SPLIT4_BASELINE_LATENT_SHA)throw Error('Baseline corrected cache not pinned');
const binding={profileSha:req.profileSha,graphSha:hash(JSON.stringify(req.shots)),assetProofSha:req.assetProofSha,index:3,upstreamKey:req.correctedKeys[3],previousLatentSha:req.witnesses[2].latentSha256,sampledFrames:req.witnesses[3].sampledFrames};
graph['8'].inputs.shots=req.shots;const baseGraph=structuredClone(graph);delete baseGraph['9'];delete baseGraph['10'];
const path=binding.upstreamKey+'.safetensors';const prior=JSON.stringify(req.witnesses[2]);
const phaseInput={sequence:['8',0],index:3,prior,binding:JSON.stringify(binding),path};
const opts={windowsHide:true,timeout:10000,maxBuffer:8192};
async function telemetry(){const gpu=await exec('nvidia-smi',['--query-gpu=name,memory.used,memory.total','--format=csv,noheader,nounits'],opts);const row=gpu.stdout.trim().split(/\r?\n/).find(x=>x.includes('RTX 3060'))?.split(',').map(x=>x.trim());if(!row||!Number.isFinite(+row[1])||!Number.isFinite(+row[2]))throw Error('Missing GPU telemetry');const m=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command','(Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory).CommittedBytes'],opts);const commit=Number(m.stdout.trim());if(!Number.isSafeInteger(commit)||commit<=0)throw Error('Missing system commit');return {gpuUsedBytes:+row[1]*2**20,gpuTotalBytes:+row[2]*2**20,systemCommitBytes:commit,availableRAMBytes:freemem()}}
const phaseReceipts=[];
function onlySampler(log){let n=-1,starts=0;const steps=[];for(const line of log.split(/[\r\n]/)){const m=line.match(/^\s*\d+%\|[^|]*\|\s*(\d+)\/8\s+\[/);if(!m)continue;const next=+m[1];if(next===0&&n!==0){starts++;n=0;continue;}if(next===n)continue;if(next!==n+1)throw Error('Bad sampler order');steps.push(next);n=next;}return starts===1&&steps.join(',')==='1,2,3,4,5,6,7,8';}
async function runPhase(kind,g,deadlineMs){
 abort.signal.throwIfAborted();if(freemem()<8*2**30)throw Error('Insufficient physical free RAM before phase');
 verifiedInputAssets();verifyCache();const start=await telemetry();const samples=[{at:Date.now(),...start}];
 const phase=join(sandbox,kind);mkdirSync(phase);mkdirSync(join(phase,'user'));mkdirSync(join(phase,'temp'));
 writeFileSync(join(phase,'graph.json'),JSON.stringify(g),{flag:'wx'});
 const port=await new Promise((res,rej)=>{const s=createServer();s.once('error',rej);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>res(p))})});
 const args=['-B',join(root,'launch-cpu.py'),'--base-directory',join(root,'comfy'),'--lowvram','--reserve-vram','1','--listen','127.0.0.1','--port',String(port),'--disable-auto-launch','--offline','--disable-all-custom-nodes','--whitelist-custom-nodes','ComfyUI-MiniMaxH3-Director','PHOENIX-NG-Split','--input-directory',input,'--output-directory',out,'--user-directory',join(phase,'user'),'--temp-directory',join(phase,'temp'),'--extra-model-paths-config',join(root,'models.yaml')];
 const startedAt=Date.now(),child=spawn(py,args,{cwd:phase,windowsHide:true,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',PHOENIX_NG_WINDOW_ENABLE:'qualification-only',PHOENIX_NG_WINDOW_OUTPUT:out,PHOENIX_NG_CONDITION_PROFILE_SHA:binding.profileSha,PHOENIX_NG_CONDITION_GRAPH_SHA:binding.graphSha,PHOENIX_NG_CONDITION_ASSET_SHA:binding.assetProofSha},stdio:['ignore','pipe','pipe']});
 const stdout=createWriteStream(join(phase,'stdout.log')),stderr=createWriteStream(join(phase,'stderr.log'));child.stdout.pipe(stdout);child.stderr.pipe(stderr);
 let exit=null;const closed=new Promise((resolve,reject)=>{child.once('close',(code,signal)=>{exit={code,signal};resolve()});child.once('error',reject)});
 const http=async(path,body)=>{abort.signal.throwIfAborted();const r=await fetch('http://127.0.0.1:'+port+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.any([abort.signal,AbortSignal.timeout(30000)])}:{signal:AbortSignal.any([abort.signal,AbortSignal.timeout(30000)])});if(!r.ok)throw Error('Local phase request failed');return r.json()};
 let result,completedAt;
 try{
  let stats;for(let i=0;i<150;i++){try{stats=await http('/system_stats');break}catch{}if(exit)throw Error('Owned process exited');await delay(800,null,{signal:abort.signal})}
  if(!stats?.devices?.some(d=>/RTX 3060/i.test(d.name)))throw Error('Wrong GPU');const q=await http('/queue');if(q.queue_pending?.length||q.queue_running?.length)throw Error('Foreign queue');const submit=await http('/prompt',{prompt:g,client_id:proofId});
  const deadline=Date.now()+deadlineMs;while(Date.now()<deadline){await delay(2000,null,{signal:abort.signal});const s=await telemetry();samples.push({at:Date.now(),...s});if(s.availableRAMBytes<4*2**30)throw Error('Physical RAM reserve exhausted');const h=await http('/history/'+submit.prompt_id);result=h[submit.prompt_id];if(result?.status?.completed||result?.status?.status_str==='error')break;}
  if(result){const encoded=JSON.stringify(result);if(Buffer.byteLength(encoded)<=2*2**20)writeFileSync(join(phase,'history.json'),encoded,{flag:'wx'});}
  if(result?.status?.status_str!=='success'||!result.status.completed){
   const failure=result?.status?.messages?.find(x=>Array.isArray(x)&&x[0]==='execution_error')?.[1];
   const node=typeof failure?.node_type==='string'&&/^[A-Za-z0-9_ -]{1,80}$/.test(failure.node_type)?' ('+failure.node_type+')':'';
   throw Error('Etapa '+kind+' no concluyo'+node+'. Se conservan las etapas anteriores; no se repite automaticamente.');
  }
  completedAt=Date.now();samples.push({at:Date.now(),...await telemetry()});
 }finally{
  if(!exit)child.kill();await Promise.race([closed,delay(12000,null,{ref:false})]);if(!exit){child.kill('SIGKILL');await closed;}
 }
 const exitedAt=Date.now();if(!exit||!child.pid)throw Error('Owned process exit not confirmed');
 // Child is an intentional one-job local server: non-zero/signal on owned teardown
 // is expected, but never counts as prompt success; result.status above is required.
 await delay(1000,null,{signal:abort.signal});const post=await telemetry();samples.push({at:Date.now(),...post});
 const log=readFileSync(join(phase,'stderr.log'),'utf8').replace(/\x1b\[[0-9;]*m/g,'')+'\n'+readFileSync(join(phase,'stdout.log'),'utf8');
 const diffusion=/Model storage policy:.*\\\\diffusion_models\\\\|Requested to load MiniMaxH3\s*$|Model MiniMaxH3 prepared/m.test(log),text=/Model storage policy:.*\\\\text_encoders\\\\|MiniMaxH3TEModel_/m.test(log),vae=/Requested to load MiniMaxH3(?:Video|Audio)VAE|Model MiniMaxH3(?:Video|Audio)VAE prepared/m.test(log);
 if(kind==='encoder'&&(diffusion||!text||!vae)||kind==='sampler'&&(!diffusion||text||vae||!onlySampler(log))||kind==='collector'&&(diffusion||text||!vae)||kind!=='sampler'&&/\|\s*[1-8]\/8\s+\[/.test(log))throw Error('Unexpected phase model dependency');
 if(post.availableRAMBytes<8*2**30)throw Error('Owned teardown did not restore RAM reserve');
 const r={kind,ownedChild:true,pid:child.pid,startedAt,completedAt,exitedAt,exitConfirmed:true,exit,profileSha:req.profileSha,modelManifestSha:req.assetProofSha,graphSha:hash(JSON.stringify(g)),diffusionLoaded:diffusion,textEncoderLoaded:text,vaeLoaded:vae,samplerCycles:kind==='sampler'?1:0,telemetry:samples,peakVRAMBytes:Math.max(...samples.map(x=>x.gpuUsedBytes)),peakAdditionalSystemCommitBytes:Math.max(...samples.map(x=>x.systemCommitBytes))-start.systemCommitBytes,minAvailableRAMBytes:Math.min(...samples.map(x=>x.availableRAMBytes))};
 writeFileSync(join(phase,'phase-receipt.json'),JSON.stringify(r),{flag:'wx'});phaseReceipts.push({...r,receiptSha:hash(safe(join(phase,'phase-receipt.json'),2**20))});return result;
}
try{
 const eg=structuredClone(baseGraph);eg['9']={class_type:'PHOENIXNGEncoderPhase',inputs:phaseInput};await runPhase('encoder',eg,15*60_000);
 const witness=JSON.parse(safe(join(conditions,binding.upstreamKey+'.json'),65536));if(JSON.stringify(witness.binding)!==JSON.stringify(binding)||hash(safe(join(conditions,path),512*2**20))!==witness.sha256||lstatSync(join(conditions,path)).size!==witness.bytes)throw Error('Encoder packet proof mismatch');
 const sg=structuredClone(baseGraph);sg['9']={class_type:'PHOENIXNGSamplerPhase',inputs:{...phaseInput,witness:JSON.stringify(witness)}};await runPhase('sampler',sg,20*60_000);
 const sr=JSON.parse(safe(join(out,'window-receipt-3.json'),65536));const fourth=sr.records?.[0];if(sr.state!=='candidate-cache'||sr.records?.length!==1||fourth.index!==3||fourth.tensorVerified!==true||fourth.upstreamKey!==binding.upstreamKey||fourth.sampledFrames!==binding.sampledFrames||hash(safe(join(cache,fourth.upstreamKey+'.pt'),128*2**20))!==fourth.latentSha256)throw Error('Exact fresh fourth AV proof missing');
 const witnesses=[...req.witnesses.slice(0,3),fourth],cg=structuredClone(baseGraph);cg['9']={class_type:'PHOENIXNGFinalCollect',inputs:{sequence:['8',0],witnesses:JSON.stringify(witnesses)}};cg['10']={class_type:'SaveVideo',inputs:{...graph['10'].inputs,filename_prefix:'split-proof-'+proofId}};
 const result=await runPhase('collector',cg,15*60_000);const files=[...(result.outputs?.['10']?.videos??[]),...(result.outputs?.['10']?.images??[])];if(files.length!==1||files[0].type!=='output'||basename(files[0].filename)!==files[0].filename||!files[0].filename.startsWith('split-proof-'+proofId))throw Error('Unexpected final output');
 const rawMaster=join(out,files[0].filename),exactMaster=join(out,'exact-split-'+proofId+'.mp4');const trimmed=JSON.parse((await exec(py,['-B',join(root,'exact_media.py'),'trim',rawMaster,'396','--target',exactMaster,'--editorial','384'],{signal:abort.signal,windowsHide:true,timeout:180000,maxBuffer:65536})).stdout);
 verifyCache();verifiedInputAssets();for(const orig of originals)if(hash(safe(orig.path,128*2**20))!==orig.sha)throw Error('Original master changed');if(hash(safe(existingCorrected,128*2**20))!==existingCorrectedSha)throw Error('Original corrected baseline changed');for(const w of witnesses)if(hash(safe(join(cache,w.upstreamKey+'.pt'),128*2**20))!==w.latentSha256)throw Error('Final exact AV cache changed');
 const parity=JSON.parse((await exec(py,['-B',join(root,'compare-av-latents.py'),existingCorrected,existingCorrectedSha,join(cache,fourth.upstreamKey+'.pt'),fourth.latentSha256],{signal:abort.signal,windowsHide:true,timeout:120000,maxBuffer:65536,env:{...process.env,CUDA_VISIBLE_DEVICES:''}})).stdout);if(parity.state!=='native-latent-parity'||parity.baselineSha!==existingCorrectedSha||parity.candidateSha!==fourth.latentSha256||parity.requiresIndependentVisualAudioQA!==true)throw Error('Missing exact latent parity report');
 const candidate={state:'split4-candidate',latentParity:parity,verifiedMaster:false,requiresIndependentQA:true,profileSha:req.profileSha,assetProofSha:req.assetProofSha,sourceReceiptSha:req.receiptSha,sourceGraphSha:req.graphSha,verifiedModelAssets,phases:phaseReceipts,witnesses,packet:witness,baselineSamePromptSeedLatentSha:existingCorrectedSha,newFourthLatentSha:fourth.latentSha256,rawMaster,exactMaster,rawMasterSha:hash(safe(rawMaster,128*2**20)),exactMasterSha:hash(safe(exactMaster,128*2**20)),trimmed,peakVRAMBytes:Math.max(...phaseReceipts.map(x=>x.peakVRAMBytes)),peakAdditionalSystemCommitBytes:Math.max(...phaseReceipts.map(x=>x.peakAdditionalSystemCommitBytes))};writeFileSync(join(sandbox,'split-candidate.json'),JSON.stringify(candidate,null,2),{flag:'wx'});console.log(JSON.stringify(candidate));
}finally{if(process.connected)process.disconnect()}