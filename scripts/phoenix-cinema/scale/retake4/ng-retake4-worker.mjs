/** Owned local 16s final native-part retake; only native part 4 may sample. */
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFileSync,writeFileSync,mkdirSync,realpathSync,lstatSync,createWriteStream,createReadStream} from 'node:fs';
import {join,basename,dirname,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {freemem} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
const root=dirname(fileURLToPath(import.meta.url)),exec=promisify(execFile);
const hash=b=>createHash('sha256').update(b).digest('hex'),hex=/^[a-f0-9]{64}$/,uuid=/^[a-f0-9-]{36}$/;
const [reqPath,py]=process.argv.slice(2);
if(process.env.PHOENIX_NG_GPU_LEASE!=='held-by-phoenix'||process.env.PHOENIX_NG_RETAKE4_QUALIFIED!=='host-opt-in'||!py||!isAbsolute(py))throw Error('Requires real owning host GPU lease and explicit streaming qualification.');
const abort=new AbortController(),cancel=()=>abort.abort(Error('Streaming cancelled'));
process.once('disconnect',cancel);process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
process.on('message',m=>{if(m?.type==='abort')cancel()});
const rb=readFileSync(reqPath);
if(rb.length>65536||hash(rb)!==process.env.PHOENIX_NG_RETAKE4_REQUEST_SHA)throw Error('Unpinned cache request.');
const req=JSON.parse(rb);
if(!uuid.test(req.jobId)||![req.profileSha,req.graphSha,req.receiptSha,req.assetProofSha].every(x=>typeof x==='string'&&hex.test(x))||req.assetProofSha!==process.env.PHOENIX_NG_RETAKE4_ASSET_PROOF_SHA||!Array.isArray(req.witnesses)||req.witnesses.length!==4)throw Error('Invalid exact cache identity.');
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
const proofId=randomUUID(),sandbox=join(job,'retake-proof-'+proofId);mkdirSync(sandbox);mkdirSync(join(sandbox,'user'));mkdirSync(join(sandbox,'temp'));
if(graph['9']?.class_type!=='PHOENIXNGProjectRender'||graph['10']?.class_type!=='SaveVideo')throw Error('Unqualified original graph');
const originalDoc=JSON.parse(graph['8'].inputs.shots),editedDoc=JSON.parse(req.shots);
const before={...originalDoc};delete before.part_prompts;
const after={...editedDoc};delete after.part_prompts;
if(hash(Buffer.from(req.shots,'utf8'))!==req.correctedShotsDocumentSha||JSON.stringify(before)!==JSON.stringify(after)||!Array.isArray(req.correctedKeys)||req.correctedKeys.length!==4||req.correctedKeys.some(k=>!(/^[a-f0-9]{32}$/.test(k)))||req.correctedKeys.slice(0,3).some((k,i)=>k!==req.witnesses[i].upstreamKey)||req.correctedKeys[3]===req.witnesses[3].upstreamKey)throw Error('Only exact own fourth part prompt may change');
const oldOverrides=originalDoc.part_prompts??[],newOverrides=editedDoc.part_prompts??[];
if(newOverrides.length!==oldOverrides.length+1||JSON.stringify(newOverrides.slice(0,-1))!==JSON.stringify(oldOverrides)||newOverrides.at(-1)?.index!==3||newOverrides.at(-1)?.key!==req.originalPromptKey||newOverrides.at(-1)?.by!=='user')throw Error('Unexpected override scope');
graph['8'].inputs.shots=req.shots;
graph['9']={class_type:'PHOENIXNGRetakeProject',inputs:{sequence:['8',0],proof:JSON.stringify({keys:req.correctedKeys,witnesses:req.witnesses})}};
graph['10']={class_type:'SaveVideo',inputs:{...graph['10'].inputs,filename_prefix:'retake-proof-'+proofId}};
writeFileSync(join(sandbox,'recollect-graph.json'),JSON.stringify(graph),{flag:'wx'});
const opts={windowsHide:true,timeout:10000,maxBuffer:8192};
async function telemetry(){
 const gpu=await exec('nvidia-smi',['--query-gpu=name,memory.used,memory.total','--format=csv,noheader,nounits'],opts);
 const row=gpu.stdout.trim().split(/\r?\n/).find(x=>x.includes('RTX 3060'))?.split(',').map(x=>x.trim());
 if(!row||!Number.isFinite(+row[1])||!Number.isFinite(+row[2]))throw Error('Missing real VRAM measurement');
 const mem=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command','(Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory).CommittedBytes'],opts);
 const commit=Number(mem.stdout.trim());if(!Number.isSafeInteger(commit)||commit<=0)throw Error('Missing real system commit measurement');
 return {gpuUsedBytes:+row[1]*1024**2,gpuTotalBytes:+row[2]*1024**2,systemCommitBytes:commit,availableRAMBytes:freemem()};
}
if(freemem()<8*1024**3)throw Error('Insufficient free RAM');
const baseline=await telemetry();let peak={...baseline};const samples=[{at:Date.now(),...baseline}];
function update(sample){samples.push({at:Date.now(),...sample});peak.gpuUsedBytes=Math.max(peak.gpuUsedBytes,sample.gpuUsedBytes);peak.systemCommitBytes=Math.max(peak.systemCommitBytes,sample.systemCommitBytes);peak.availableRAMBytes=Math.min(peak.availableRAMBytes,sample.availableRAMBytes);if(sample.availableRAMBytes<4*1024**3)throw Error('System RAM reserve exhausted')}
const port=await new Promise((res,rej)=>{const s=createServer();s.once('error',rej);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>res(p))})});
const args=['-B',join(root,'launch-cpu.py'),'--base-directory',join(root,'comfy'),'--lowvram','--reserve-vram','1','--listen','127.0.0.1','--port',String(port),'--disable-auto-launch','--offline','--disable-all-custom-nodes','--whitelist-custom-nodes','ComfyUI-MiniMaxH3-Director','PHOENIX-NG-Streaming','PHOENIX-NG-Retake4','--input-directory',input,'--output-directory',output,'--user-directory',join(sandbox,'user'),'--temp-directory',join(sandbox,'temp'),'--extra-model-paths-config',join(root,'models.yaml')];
const child=spawn(py,args,{cwd:sandbox,windowsHide:true,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',PHOENIX_NG_STREAM_ENABLE:'qualification-only',PHOENIX_NG_STREAM_OUTPUT:output,PHOENIX_NG_RETAKE_ENABLE:'qualification-only',PHOENIX_NG_RETAKE_OUTPUT:output},stdio:['ignore','pipe','pipe']});
child.stdout.pipe(createWriteStream(join(sandbox,'stdout.log')));child.stderr.pipe(createWriteStream(join(sandbox,'stderr.log')));
const stopped=new Promise(res=>{child.once('exit',()=>res());child.once('error',()=>res())});
const http=async(path,body)=>{abort.signal.throwIfAborted();const resp=await fetch('http://127.0.0.1:'+port+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.any([abort.signal,AbortSignal.timeout(30000)])}:{signal:AbortSignal.any([abort.signal,AbortSignal.timeout(30000)])});if(!resp.ok)throw Error('Local Comfy request failed');return resp.json()};
try{
 let stats;for(let i=0;i<150;i++){try{stats=await http('/system_stats');break}catch{}if(child.exitCode!==null)throw Error('Comfy exited');await delay(800,null,{signal:abort.signal})}
 if(!stats?.devices?.some(d=>/RTX 3060/i.test(d.name)))throw Error('Wrong device');
 const q=await http('/queue');if(q.queue_pending?.length||q.queue_running?.length)throw Error('Unexpected queue');
 const submitted=await http('/prompt',{prompt:graph,client_id:proofId});
 const deadline=Date.now()+20*60_000;let result;
 while(Date.now()<deadline){await delay(2000,null,{signal:abort.signal});update(await telemetry());const h=await http('/history/'+submitted.prompt_id);result=h[submitted.prompt_id];if(result?.status?.completed||result?.status?.status_str==='error')break;}
 if(result?.status?.status_str!=='success'||!result.status.completed)throw Error('Stream collection failed');
 abort.signal.throwIfAborted();verifyCache();
 const log=readFileSync(join(sandbox,'stderr.log'),'utf8').replace(/\x1b\[[0-9;]*m/g,'');
  const steps=[];let samplerStarts=0,last=-1;
 for(const line of log.split(/[\r\n]/)){
  const m=line.match(/^\s*\d+%\|[^|]*\|\s*(\d+)\/8\s+\[/);
  if(!m)continue;
  const n=Number(m[1]);
  if(n===0&&last!==0){samplerStarts++;last=0;continue;}
  if(n===last)continue;
  if(n!==last+1)throw Error('Invalid monitored sampler steps');
  last=n;steps.push(n);
 }
 if(samplerStarts!==1||steps.join(',')!=='1,2,3,4,5,6,7,8')throw Error('Exactly one fourth sampler was not proven');
 const logOut=readFileSync(join(sandbox,'stdout.log'),'utf8')+log;
 for(let i=0;i<3;i++)if(!logOut.includes('[PHOENIX retake] reused native part '+(i+1)+'/4: '+req.witnesses[i].upstreamKey))throw Error('Prefix reuse missing');
 if(!logOut.includes('[PHOENIX retake] sampled native part 4/4: '+req.correctedKeys[3]))throw Error('Fourth sampler receipt missing');
 const newLatent=safe(join(output,'h3-director-resume',req.correctedKeys[3]+'.pt'),128*1024**2);
 const raw=result.outputs?.['10'];const files=[...(raw?.videos??[]),...(raw?.images??[])];
 if(files.length!==1||files[0].type!=='output'||basename(files[0].filename)!==files[0].filename||!files[0].filename.startsWith('retake-proof-'+proofId))throw Error('Unexpected output');
 const rawMaster=join(output,files[0].filename),exactMaster=join(output,'exact-retake-'+proofId+'.mp4');
 const trimmed=JSON.parse((await exec(py,['-B',join(root,'exact_media.py'),'trim',rawMaster,'396','--target',exactMaster,'--editorial','384'],{signal:abort.signal,windowsHide:true,timeout:180000,maxBuffer:65536})).stdout);
 verifyCache();verifiedInputAssets();for(const orig of originals)if(hash(safe(orig.path,128*1024**2))!==orig.sha)throw Error('Original master changed');
 const candidate={state:'retake4-stream-candidate',prefixLatentsReused:3,sampledNativeParts:[4],newFourthKey:req.correctedKeys[3],newFourthLatentSha:hash(newLatent),oldFourthLatentSha:req.witnesses[3].latentSha256,originalMastersPreserved:originals,verifiedModelAssets,verifiedInputAssets:req.inputAssets,profileSha:req.profileSha,sourceReceiptSha:req.receiptSha,sourceGraphSha:req.graphSha,assetProofSha:req.assetProofSha,collector:'NGCollectVideo',durationSeconds:16,rawFrames:396,exactFrames:384,
  rawMaster,exactMaster,rawMasterSha:hash(safe(rawMaster,128*1024**2)),exactMasterSha:hash(safe(exactMaster,128*1024**2)),trimmed,
  peakVRAMBytes:peak.gpuUsedBytes,totalVRAMBytes:peak.gpuTotalBytes,peakAdditionalSystemCommitBytes:Math.max(0,peak.systemCommitBytes-baseline.systemCommitBytes),
  telemetrySamples:samples,retainedLatentIdentityVerified:true,verifiedMaster:false,requiresIndependentQA:true};
 writeFileSync(join(sandbox,'retake-candidate.json'),JSON.stringify(candidate,null,2),{flag:'wx'});
 console.log(JSON.stringify(candidate));
}finally{
 if(child.exitCode===null&&child.signalCode===null)child.kill();
 await Promise.race([stopped,delay(12000,null,{ref:false})]);
 if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await stopped;}
 if(process.connected)process.disconnect();
}
