/** Owned local 16s cache re-collection; no new latent sampling. */
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFileSync,writeFileSync,mkdirSync,realpathSync,lstatSync,createWriteStream} from 'node:fs';
import {join,basename,dirname,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {freemem} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
const root=dirname(fileURLToPath(import.meta.url)),exec=promisify(execFile);
const hash=b=>createHash('sha256').update(b).digest('hex'),hex=/^[a-f0-9]{64}$/,uuid=/^[a-f0-9-]{36}$/;
const [reqPath,py]=process.argv.slice(2);
if(process.env.PHOENIX_NG_GPU_LEASE!=='held-by-phoenix'||process.env.PHOENIX_NG_STREAM16_QUALIFIED!=='host-opt-in'||!py||!isAbsolute(py))throw Error('Requires real owning host GPU lease and explicit streaming qualification.');
const rb=readFileSync(reqPath);
if(rb.length>65536||hash(rb)!==process.env.PHOENIX_NG_STREAM16_REQUEST_SHA)throw Error('Unpinned cache request.');
const req=JSON.parse(rb);
if(!uuid.test(req.jobId)||![req.profileSha,req.graphSha,req.receiptSha,req.assetProofSha].every(x=>typeof x==='string'&&hex.test(x))||req.assetProofSha!==process.env.PHOENIX_NG_STREAM16_ASSET_PROOF_SHA||!Array.isArray(req.witnesses)||req.witnesses.length!==4)throw Error('Invalid exact cache identity.');
const job=join(root,'jobs',req.jobId),output=join(job,'output'),input=join(job,'input');
const safe=(path,limit)=>{const s=lstatSync(path);if(s.isSymbolicLink()||!s.isFile()||s.size>limit||realpathSync(path).toLowerCase()!==path.toLowerCase())throw Error('Unsafe owned file');return readFileSync(path)};
if(realpathSync(job).toLowerCase()!==job.toLowerCase()||realpathSync(output).toLowerCase()!==output.toLowerCase()||realpathSync(input).toLowerCase()!==input.toLowerCase())throw Error('Unexpected job path');
const receiptBytes=safe(join(job,'receipt.json'),65536),receipt=JSON.parse(receiptBytes);
const graph=JSON.parse(safe(join(job,'api-graph.json'),65536));
if(hash(receiptBytes)!==req.receiptSha||hash(JSON.stringify(graph))!==req.graphSha||receipt.graphSha!==req.graphSha||receipt.completed!==4||receipt.total!==4||receipt.plannedFrames!==384||receipt.rawPlannedFrames!==396||receipt.modelSha!=='2299f7312f8e639581881c02a4579d3a1270f1540dacb264a4a39dd2e33f7d0e')throw Error('Not verified original 16s native cache.');
const history=JSON.parse(safe(join(job,'history.json'),1024*1024));
if(history.status?.status_str!=='success'||history.status?.completed!==true)throw Error('Original sampling not complete.');
function verifyCache(){for(const [i,w] of req.witnesses.entries()){
 if(w.index!==i||!(/^[a-f0-9]{32}$/.test(w.upstreamKey))||!hex.test(w.latentSha256)||w.sampledFrames!==receipt.chunks[i].sampled||w.bytes<=0||w.bytes>128*1024**2)throw Error('Invalid cache witness');
 const b=safe(join(output,'h3-director-resume',w.upstreamKey+'.pt'),128*1024**2);
 if(b.length!==w.bytes||hash(b)!==w.latentSha256)throw Error('Cache changed');
}}
verifyCache();
const proofId=randomUUID(),sandbox=join(job,'stream-proof-'+proofId);mkdirSync(sandbox);mkdirSync(join(sandbox,'user'));mkdirSync(join(sandbox,'temp'));
if(graph['9']?.class_type!=='PHOENIXNGProjectRender'||graph['10']?.class_type!=='SaveVideo')throw Error('Unqualified original graph');
graph['9']={class_type:'PHOENIXNGCachedStream16',inputs:{sequence:['8',0],witnesses:JSON.stringify(req.witnesses)}};
graph['10']={class_type:'SaveVideo',inputs:{...graph['10'].inputs,filename_prefix:'stream-proof-'+proofId}};
writeFileSync(join(sandbox,'recollect-graph.json'),JSON.stringify(graph),{flag:'wx'});
const abort=new AbortController(),cancel=()=>abort.abort(Error('Streaming cancelled'));
process.once('disconnect',cancel);process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
process.on('message',m=>{if(m?.type==='abort')cancel()});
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
const args=['-B',join(root,'launch-cpu.py'),'--base-directory',join(root,'comfy'),'--lowvram','--reserve-vram','1','--listen','127.0.0.1','--port',String(port),'--disable-auto-launch','--offline','--disable-all-custom-nodes','--whitelist-custom-nodes','ComfyUI-MiniMaxH3-Director','PHOENIX-NG-Streaming','--input-directory',input,'--output-directory',output,'--user-directory',join(sandbox,'user'),'--temp-directory',join(sandbox,'temp'),'--extra-model-paths-config',join(root,'models.yaml')];
const child=spawn(py,args,{cwd:sandbox,windowsHide:true,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',PHOENIX_NG_STREAM_ENABLE:'qualification-only',PHOENIX_NG_STREAM_OUTPUT:output},stdio:['ignore','pipe','pipe']});
child.stdout.pipe(createWriteStream(join(sandbox,'stdout.log')));child.stderr.pipe(createWriteStream(join(sandbox,'stderr.log')));
let line='';
child.stderr.on('data',b=>{line+=b.toString('utf8');const lines=line.split(/[\r\n]/);line=lines.pop();for(const l of lines){const x=l.replace(/\x1b\[[0-9;]*m/g,'');if(/Requested to load MiniMaxH3\s*$/.test(x)||/^\s*\d+%\|[^|]*\|\s*\d+\/\d+\s+\[/.test(x))abort.abort(Error('Unexpected DiT sampling during cache re-collection'));}});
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
 if(/Requested to load MiniMaxH3\s*$/m.test(log))throw Error('Unexpected diffusion load');
 const raw=result.outputs?.['10'];const files=[...(raw?.videos??[]),...(raw?.images??[])];
 if(files.length!==1||files[0].type!=='output'||basename(files[0].filename)!==files[0].filename||!files[0].filename.startsWith('stream-proof-'+proofId))throw Error('Unexpected output');
 const rawMaster=join(output,files[0].filename),exactMaster=join(output,'exact-stream-'+proofId+'.mp4');
 const trimmed=JSON.parse((await exec(py,['-B',join(root,'exact_media.py'),'trim',rawMaster,'396','--target',exactMaster,'--editorial','384'],{signal:abort.signal,windowsHide:true,timeout:180000,maxBuffer:65536})).stdout);
 verifyCache();
 const candidate={state:'stream16-candidate',profileSha:req.profileSha,sourceReceiptSha:req.receiptSha,sourceGraphSha:req.graphSha,assetProofSha:req.assetProofSha,collector:'NGCollectVideo',durationSeconds:16,rawFrames:396,exactFrames:384,
  rawMaster,exactMaster,rawMasterSha:hash(safe(rawMaster,128*1024**2)),exactMasterSha:hash(safe(exactMaster,128*1024**2)),trimmed,
  peakVRAMBytes:peak.gpuUsedBytes,totalVRAMBytes:peak.gpuTotalBytes,peakAdditionalSystemCommitBytes:Math.max(0,peak.systemCommitBytes-baseline.systemCommitBytes),
  telemetrySamples:samples,retainedLatentIdentityVerified:true,verifiedMaster:false,requiresIndependentQA:true};
 writeFileSync(join(sandbox,'stream-candidate.json'),JSON.stringify(candidate,null,2),{flag:'wx'});
 console.log(JSON.stringify(candidate));
}finally{
 if(child.exitCode===null&&child.signalCode===null)child.kill();
 await Promise.race([stopped,delay(12000,null,{ref:false})]);
 if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await stopped;}
 if(process.connected)process.disconnect();
}
