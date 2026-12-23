// Standalone locally isolated evaluation worker. No dependencies other than Node and reviewed local Comfy.
import {spawn,execFile} from 'node:child_process';
import {createPreviewReader} from './preview-reader.mjs';
import {verifyHostConfig,UPSTREAM_COMMIT} from './provision-contract.mjs';
import {createNGProgress,historyFromJob} from './ng-progress.mjs';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
const exec=promisify(execFile);
import {readFileSync,writeFileSync,mkdirSync,copyFileSync,realpathSync,statSync,existsSync,createWriteStream,readdirSync} from 'node:fs';
import {join,dirname,basename,isAbsolute,resolve,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
const root=dirname(fileURLToPath(import.meta.url));

const SHA='2299f7312f8e639581881c02a4579d3a1270f1540dacb264a4a39dd2e33f7d0e';
const mode=process.argv[2], planPath=process.argv[3];
if(!['--dry-run','--render'].includes(mode)||!planPath)throw Error('Usage: node ng-worker.mjs --dry-run|--render <request.json>');
if(mode==='--render'&&process.env.PHOENIX_NG_GPU_LEASE!=='held-by-phoenix')throw Error('Render must run under PHOENIX controlled GPU lease');
const config=await verifyHostConfig(process.env.PHOENIX_NG_HOST_CONFIG,process.env.PHOENIX_NG_HOST_CONFIG_SHA256);
const py=config.pythonPath;
const req=JSON.parse(readFileSync(planPath,'utf8').replace(/^\uFEFF/,''));
new URL('http://127.0.0.1'); // no other network targets permitted
const hash=x=>createHash('sha256').update(x).digest('hex');
const text=x=>typeof x==='string'?x:'';
function convert(plan){
 if(plan.director&&Array.isArray(plan.contexts))return plan;
 const scenes=Array.isArray(plan.scenes)?plan.scenes:[], duration=Number(plan.durationSeconds);
 if(![8,12].includes(duration)||scenes.length!==duration/4)throw Error('Qualification contract: 8 or 12 seconds of editorial 4s scenes');
 const language=String(plan.nativeAudio?.language||'Spanish');
 const languageTag=/espa|spanish|castellano/i.test(language)?'Spanish':language;
 const dialogue=Array.isArray(plan.dialogue)?plan.dialogue.map(v=>typeof v==='string'?v:text(v.text)):[];
 const refs=Array.isArray(plan.approvedReferences)?plan.approvedReferences:[];
 const contexts=refs.map((r,i)=>({media:'image',widgets:{image:basename(r.path),name:text(r.name)||'Character'+(i+1),description:text(r.description)||'Preserve exact identity and outfit',content:'character',usage:'reference',preserve:'high',context_id:text(r.id)||'ref'+i}}));
 const speakerName=v=>text(v?.speakerId||v?.speaker||v?.name);
 const voiceFor=name=>{
  const values=plan.speakerVoices;
  const candidate=Array.isArray(values)?values.find(v=>speakerName(v).toLowerCase()===name.toLowerCase()):values?.[name];
  return typeof candidate==='string'?candidate:text(candidate?.voice||candidate?.description)||text(plan.nativeAudio?.voice)||'a natural adult on-screen voice';
 };
 const normalizeLine=v=>typeof v==='string'?{text:v}:v||{};
 const expected=dialogue.filter(Boolean);
 const shotDoc=scenes.map((scene,i)=>{
  const raw=typeof scene==='string'?scene:text(scene.text||scene.prompt||scene.videoPrompt);
  if(!raw.trim())throw Error('Empty video scene');
  const marker=raw.match(/\[speaker:\s*([^\]]+)\]/i)?.[1]?.trim()||speakerName(scene);
  const byScene=typeof scene==='object'&&scene!==null&&Object.hasOwn(scene,'dialogue')?(Array.isArray(scene.dialogue)?scene.dialogue:[scene.dialogue]):null;
  let explicit=byScene??(dialogue.length===scenes.length?[dialogue[i]]:dialogue.filter(d=>d&&raw.includes(d)));
  const spoken=explicit.map(normalizeLine).filter(v=>typeof v.text==='string'&&v.text.trim()).map(v=>{
    const speaker=speakerName(v)||marker;
    const ref=contexts.find(c=>c.widgets.context_id.toLowerCase()===speaker.toLowerCase()||c.widgets.name.toLowerCase()===speaker.toLowerCase())??(contexts.length===1?contexts[0]:null);
    const onScreen=speaker||ref?.widgets.name||'the visible speaking character';
    if(speaker&&ref&&contexts.length===1&&speaker.toLowerCase()!==ref.widgets.name.toLowerCase()&&speaker.toLowerCase()!==ref.widgets.context_id.toLowerCase())throw Error('Speaker does not match the only approved character reference: '+speaker);
    const voice=text(v.voice)||voiceFor(onScreen);
    return {schema_version:1,text:v.text,speaker_id:ref?.widgets.context_id||'',voice:ref?voice:('The visible on-screen character '+onScreen+', '+voice),language:text(v.language)||languageTag,delivery:'says',onScreen};
  });
  let visual=raw.replace(/\[speaker:[^\]]+\]/gi,'').replace(/\[cast:\s*([^\]]+)\]/gi,' Cast: $1. ').replace(/\[anchor:\s*([^\]]+)\]/gi,' Continuity anchor: $1. ');
  for(const r of spoken){
    // Remove the already-assigned utterance so H3 never receives it twice; keep the speaker/action visual.
    visual=visual.replaceAll(r.text,'').replace(/(?:says|whispers|speaks|dice|susurra)\s*:\s*["“”«»]*\s*(?=$|[.;])?/gi,' visibly speaks with natural synchronized mouth movement ').replace(/["“”«»]+\s*$/g,'').trim();
    if(!r.speaker_id)visual+=' The visible character '+r.onScreen+' speaks the line, with synchronized mouth movements, not as off-screen narration.';
  }
  return {id:'shot_'+(i+1),start:i*4,end:(i+1)*4,text:visual,spoken:spoken.map(({onScreen,...line})=>line),media:contexts.map(c=>({schema_version:1,context_id:c.widgets.context_id,role:'context'}))};
 });
 const actual=shotDoc.flatMap(s=>s.spoken.map(v=>v.text));
 if(expected.length&&JSON.stringify(actual)!==JSON.stringify(expected))throw Error('Explicit dialogue not mapped exactly to shots');
 let idea=text(plan.videoPrompt)||text(plan.imagePrompt);for(const line of actual)idea=idea.replaceAll(line,'');
 return {director:{idea,shots:JSON.stringify({format:'h3-director-shots',schema_version:1,shots:shotDoc}),project_seconds:duration,chunk_seconds:4,width:864,height:480,mode:'ref2va',continuity:'video_audio',pin_frames:'22',soundscape:text(plan.nativeAudio?.soundscape)||'Continuous matching ambience',music:text(plan.nativeAudio?.music)||'N/A',style:['Anime','Cinematic','Documentary','Photorealistic'].includes(plan.visualStyle)?plan.visualStyle:'None',output:'video'},contexts};
}
const fixture=convert(req.plan??req), duration=Number(fixture.director.project_seconds), total=duration/4, frames=duration*24, rawFrames=duration===12?294:192; if(![8,12].includes(duration)||fixture.director.chunk_seconds!==4||fixture.director.continuity!=='video_audio'||fixture.director.pin_frames!=='22')throw Error('Invalid qualification duration or continuity'); const id=randomUUID(), job=join(config.jobsRoot,id);
mkdirSync(job,{recursive:true});
for(const x of ['input','output','temp','user'])mkdirSync(join(job,x));
const sourceDir=req.inputDir?realpathSync(req.inputDir):null;
const refs=req.plan?.approvedReferences??req.approvedReferences??[];
for(const c of fixture.contexts){
 if(!['image','audio','video','text'].includes(c.media))throw Error('Context type denied');
 if(c.media==='text')continue;
 const name=c.widgets?.[c.media];if(typeof name!=='string'||basename(name)!==name||name.includes('..'))throw Error('Context source must be one safe basename');
 const declared=refs.find(r=>basename(r.path)===name);
 const src=declared?realpathSync(declared.path):sourceDir?realpathSync(join(sourceDir,name)):null;
 if(!src||!statSync(src).isFile()||(!declared&&relative(sourceDir,src).startsWith('..')))throw Error('Context must be an explicitly approved local file');
 copyFileSync(src,join(job,'input',name));
}
const node=(class_type,inputs)=>({class_type,inputs});
const graph={'1':node('UNETLoader',{unet_name:'Minimax-h3_SingularityV3_x_10ErosMaxRaw_ref2va_TurboFusion8s_pruned_int8_convrot.safetensors',weight_dtype:'default'}),'2':node('CLIPLoader',{clip_name:'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',type:'minimax',device:'default'}),'3':node('VAELoader',{vae_name:'minimax_h3_video_vae_int8_convrot.safetensors'}),'4':node('VAELoader',{vae_name:'minimax_h3_audio_vae_fp32.safetensors'})};
const links={model_ref2va:['1',0],clip:['2',0],vae:['3',0],audio_vae:['4',0]},count={};
for(const [i,c] of fixture.contexts.entries()){const key=String(20+i); const n=count[c.media]??0;count[c.media]=n+1;graph[key]=node('NGContext'+c.media[0].toUpperCase()+c.media.slice(1),c.widgets);links['context_'+c.media+'.'+c.media+'_'+n]=[key,0]}
graph['7']=node('NGContextConnector',links);graph['8']=node('NGH3Director',{context:['7',0],...fixture.director,mode:'ref2va',width:864,height:480,prepend_text:'',seed:42,steps:8,sampler_name:'euler',scheduler:'simple',shift_video:12,shift_audio:3,turbo:false,turbo_lora_fl2va:'none',turbo_lora_ref2va:'none',ref_image_size:'match',resize_method:'crop',resume:true,resume_delete_done:false,spectrum:false,output:'video'});
graph['9']=node('PHOENIXNGProjectRender',{sequence:['8',0]});graph['10']=node('SaveVideo',{video:['9',0],filename_prefix:'ng-'+id,format:'mp4','format.codec':'h264'});
writeFileSync(join(job,'input-plan.json'),JSON.stringify(fixture,null,2));writeFileSync(join(job,'api-graph.json'),JSON.stringify(graph,null,2));
const port=await new Promise((res,rej)=>{let s=createServer();s.once('error',rej);s.listen(0,'127.0.0.1',()=>{let p=s.address().port;s.close(()=>res(p))})});
const url='http://127.0.0.1:'+port, gpu=mode==='--render';
const modelsConfig=join(job,'models.yaml');writeFileSync(modelsConfig,JSON.stringify({media:{base_path:config.modelsRoot,diffusion_models:'diffusion_models',text_encoders:'text_encoders',vae:'vae',loras:'loras'}}),{flag:'wx'});
const args=['-B',join(root,'launch-cpu.py'),config.comfyRoot,config.depsRoot,'--base-directory',config.comfyRoot,...(gpu?['--lowvram','--reserve-vram','1']:['--cpu']),'--listen','127.0.0.1','--port',String(port),'--disable-auto-launch','--offline','--disable-all-custom-nodes','--whitelist-custom-nodes','ComfyUI-MiniMaxH3-Director','PHOENIX-NG-Take-Preview','--input-directory',join(job,'input'),'--output-directory',join(job,'output'),'--user-directory',join(job,'user'),'--temp-directory',join(job,'temp'),'--extra-model-paths-config',modelsConfig];
const env={...process.env,PYTHONDONTWRITEBYTECODE:'1',PHOENIX_NG_PREVIEW_OUTPUT:join(job,'output'),PHOENIX_NG_PREVIEW_ENABLE:'qualification-only'};delete env.PYTHONPATH;delete env.PYTHONHOME;if(!gpu)env.CUDA_VISIBLE_DEVICES='';
const abort=new AbortController();const cancel=()=>abort.abort(new Error('PHOENIX aborted NG worker'));
process.once('SIGTERM',cancel); process.once('SIGINT',cancel);process.once('disconnect',cancel);
process.on('message',m=>{if(m==='abort'||m?.type==='abort'||m?.type==='cancel')cancel()});
const child=spawn(py,args,{cwd:job,windowsHide:true,env,stdio:['ignore','pipe','pipe']});child.stdout.pipe(createWriteStream(join(job,'stdout.log')));child.stderr.pipe(createWriteStream(join(job,'stderr.log')));
let result;const stopped=new Promise(resolve=>{child.once('exit',(code,signal)=>resolve({code,signal}));child.once('error',err=>resolve({err:String(err)}))});
async function http(path,body){abort.signal.throwIfAborted();const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(30000)]);const resp=await fetch(url+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal}:{signal});const data=await resp.json();if(!resp.ok)throw Error(JSON.stringify(data));return data}
try{
 let stats;for(let i=0;i<150;i++){try{stats=await http('/system_stats');break}catch{}if(child.exitCode!==null)throw Error('Comfy exited');await delay(800,null,{signal:abort.signal})}
 if(!stats?.devices?.some(d=>gpu?/RTX 3060/i.test(d.name):d.type==='cpu'))throw Error('Wrong device');
 const info=await http('/object_info');for(const v of Object.values(graph))if(!info[v.class_type])throw Error('Missing '+v.class_type);
 const preview=await http('/ng/plan',fixture);writeFileSync(join(job,'preview.json'),JSON.stringify(preview,null,2));
 if(!preview.ok||preview.requested_frames!==frames||preview.total_frames!==rawFrames||preview.chunks?.length!==total||preview.chunks.some((c,i)=>c.mode!=='ref2va'||c.sampled_frames>158||c.head_frames!==(i?22:0)))throw Error('Invalid planned editorial parts or H3 frame grid');
 const expectedShots=new Set(preview.chunks.flatMap(c=>c.shots.map(s=>s.shot_id+':'+s.shot_start_f+':'+s.shot_end_f)));if(expectedShots.size!==total||Array.from({length:total},(_,i)=>':'+i*96+':'+(i+1)*96).some(k=>![...expectedShots].some(s=>s.endsWith(k))))throw Error('Editorial timing changed');
 try{const doc=JSON.parse(fixture.director.shots);const lines=doc.shots.flatMap(v=>v.spoken||[]);for(const line of lines){const prompts=preview.chunks.map(c=>c.prompt).join('\n');const matches=prompts.split(line.text).length-1;if(matches!==1||!preview.chunks.some(c=>c.prompt.includes('['+line.language+']')&&c.prompt.includes(line.text)))throw Error('Compiled dialogue is missing, duplicated or wrongly tagged: '+line.text)}}catch(e){if(!(e instanceof SyntaxError))throw e}
 const receipt={job,modelSha:SHA,upstream:UPSTREAM_COMMIT,runtimeTreeHashes:config.treeHashes,hostConfigSha256:process.env.PHOENIX_NG_HOST_CONFIG_SHA256,planSha:hash(JSON.stringify(fixture)),graphSha:hash(JSON.stringify(graph)),plannedFrames:frames,rawPlannedFrames:preview.total_frames,chunks:preview.chunks.map(c=>({start:c.start_s,end:c.end_s,head:c.head_frames,sampled:c.sampled_frames})),completed:0,total};
 if(!gpu){result=receipt;process.exitCode=0;}
 else{
   // Real events from the owned fresh sampler only; validated completed receipts are the ETA history.
   const historyRows=[];
   for(const id0 of readdirSync(config.jobsRoot,{withFileTypes:true}).filter(d=>d.isDirectory()&&/^[a-f0-9-]{36}$/i.test(d.name)&&existsSync(join(config.jobsRoot,d.name,'receipt.json'))).sort((a,b)=>statSync(join(config.jobsRoot,b.name,'receipt.json')).mtimeMs-statSync(join(config.jobsRoot,a.name,'receipt.json')).mtimeMs).slice(0,32).map(d=>d.name)){
     try{historyRows.push(historyFromJob(join(config.jobsRoot,id0)))}catch{}
   }
   const tracker=createNGProgress({config:{modelSha:SHA,width:864,height:480,steps:8,chunks:receipt.chunks},history:historyRows,
     emit:event=>{if(process.connected)process.send(event,()=>{})}});
   child.stderr.on('data',b=>tracker.push(b)); child.stderr.once('end',()=>tracker.flush());
   const pollPreview=createPreviewReader({outputDir:join(job,'output'),chunks:receipt.chunks});
   if(process.connected)process.send({type:'ng-job-start',jobId:id},()=>{});
   const emitPreview=()=>{for(const item of pollPreview())if(process.connected)process.send({...item,jobId:id},()=>{})};
   const queue=await http('/queue');if(queue.queue_pending?.length||queue.queue_running?.length)throw Error('New queue not empty');
   const submitted=await http('/prompt',{prompt:graph,client_id:id});receipt.promptId=submitted.prompt_id;
   const deadline=Date.now()+25*60*1000;let history;
   while(Date.now()<deadline){await delay(2000,null,{signal:abort.signal});emitPreview();const h=await http('/history/'+receipt.promptId);history=h[receipt.promptId];if(history?.status?.completed||history?.status?.status_str==='error')break;}
   emitPreview();
   writeFileSync(join(job,'history.json'),JSON.stringify(history,null,2));if(history?.status?.status_str!=='success'||!history.status.completed)throw Error('Render not completed');
   const out=history.outputs?.['10'];const records=[...(out?.videos??[]),...(out?.images??[])];if(records.length!==1||records[0].type!=='output'||basename(records[0].filename)!==records[0].filename||!records[0].filename.endsWith('.mp4'))throw Error('Unexpected output receipt');
   const output=realpathSync(join(job,'output',records[0].subfolder||'',records[0].filename));if(relative(join(job,'output'),output).startsWith('..')||!statSync(output).isFile()||statSync(output).size===0)throw Error('Invalid output file');
   tracker.setPhase('mounting'); const rawMeasured=await exec(py,['-B',join(root,'probe-media.py'),output,String(rawFrames)],{windowsHide:true,signal:abort.signal,timeout:120000,maxBuffer:65536});receipt.rawTechnical=JSON.parse(rawMeasured.stdout);receipt.rawMaster=output;let delivered=output;if(rawFrames!==frames){delivered=join(job,'output','exact-12s.mp4');await exec(py,['-B',join(root,'trim-tail.py'),output,delivered],{windowsHide:true,signal:abort.signal,timeout:180000,maxBuffer:65536});receipt.trimmedTailFrames=rawFrames-frames;receipt.requiresFinalSpeechCheck=true;}const measured=await exec(py,['-B',join(root,'probe-media.py'),delivered,String(frames)],{windowsHide:true,signal:abort.signal,timeout:120000,maxBuffer:65536});receipt.technical=JSON.parse(measured.stdout);receipt.completed=total;receipt.master=delivered;receipt.bytes=statSync(delivered).size;writeFileSync(join(job,'receipt.json'),JSON.stringify(receipt,null,2));result=receipt;
 }
}catch(e){result={job,completed:0,total,error:String(e),cancelled:abort.signal.aborted};process.exitCode=1}
finally{if(child.exitCode===null&&child.signalCode===null)child.kill();let exited=await Promise.race([stopped,delay(12000,null,{ref:false}).then(()=>null)]);if(!exited){child.kill('SIGKILL');exited=await stopped;}if(!exited||exited.err){result={job,completed:0,total,error:'worker process termination not confirmed'};process.exitCode=1;}if(result)console.log(JSON.stringify(result));if(process.connected)process.disconnect();}
