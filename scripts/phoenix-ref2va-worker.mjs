
import { verifyAssets } from './phoenix-ref2va-verified-assets.mjs';
import { spawn } from 'node:child_process';

import { createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildRef2vaGraph, prepareRef2vaWav, ref2vaOutput, H3_DESKTOP_CHECKPOINT, H3_SINGULARITY_CHECKPOINT, H3_SINGULARITY_PROFILE, H3_ORIGINAL_PROFILE, H3_ORIGINAL_CHECKPOINT } from './phoenix-ref2va-workflow.mjs';

export { prepareRef2vaWav }

const assets = [
 ['diffusion_models',H3_DESKTOP_CHECKPOINT,20970379632,'64f57f77ed85df04f7c0989ab84a5c3c110fb43a40dbc9badfe8ab2d5baafbca'],
 ['text_encoders','qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',15687142551,'35a88d51044231fe332301d7a62aa81e3f2cba62febeb446e2c1e3e0ef76f2c6'],
 ['vae','minimax_h3_video_vae_int8_convrot.safetensors',2811065184,'52a2c8c73583c86e4f41cdcce3a6ad0ea562987bc0bf3d60a0cef5f5c8e60c0e'],
 ['vae','minimax_h3_audio_vae_fp32.safetensors',605254808,'8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48'],
 ['vae','minimax_h3_sol_vae_int8_convrot.safetensors',1988306504,'a742069ba173bc3aba64cf8d8289d073e0818f2753f2fc2768f0342645089682'],
 ['loras','AnyFlow2-H3-Ref2VA-33B-4step.pt',2781319449,'e5ece99e7dfafa23cffa0cb87f5361f60b48ba6cde1504331901546d08f22e09'],
];
export async function verifyRef2va(root, signal, preference) {
 const profile = preference?.id || process.env.PHOENIX_H3_PROFILE || 'hybrid-anyflow4';
 if (profile !== 'hybrid-anyflow4' && profile !== H3_SINGULARITY_PROFILE && profile !== H3_ORIGINAL_PROFILE) throw Error('Perfil Ref2VA desconocido.');
 const singularity = profile === H3_SINGULARITY_PROFILE;
 const selected = singularity ? [
  ['diffusion_models', H3_SINGULARITY_CHECKPOINT, 21054892728, '2299f7312f8e639581881c02a4579d3a1270f1540dacb264a4a39dd2e33f7d0e'],
  ...assets.filter(([kind]) => kind !== 'diffusion_models' && kind !== 'loras'),
 ] : profile === H3_ORIGINAL_PROFILE ? [
  ['diffusion_models',H3_ORIGINAL_CHECKPOINT,20970379616,'9255f52b6677845ad238f20dfaafa94727053694127ab7f255c048f0f9365779'],
  ...assets.filter(([kind])=>kind!=='diffusion_models'),
 ] : assets;
 if(!isAbsolute(root)) throw new Error('La carpeta Ref2VA no es válida.');
 root=await realpath(root);
 const runtime=join(root,'runtime','ComfyUI_windows_portable');
 const python=join(runtime,'python_embeded','python.exe');
 for(const file of [python,join(runtime,'ComfyUI','main.py'),...(!singularity ? [join(runtime,'ComfyUI','custom_nodes','AnyFlow2','__init__.py')] : []),
  join(runtime,'ComfyUI','custom_nodes','ComfyUI-Spark-H3','h3_sparse_attention','__init__.py')]){
  if(!(await stat(file)).isFile()) throw new Error('La instalación Ref2VA no está completa.');
 }
 const result=await verifyAssets(selected.map(([kind,name,size,expected])=>({file:join(root,'models',kind,name),size,expected})),
  join(root, singularity ? '.phoenix-ref2va-singularity-verified-v1.json' : profile===H3_ORIGINAL_PROFILE ? '.phoenix-ref2va-original-verified-v1.json' : '.phoenix-ref2va-verified-v1.json'),signal);
 return {root,runtime,python,profile,verification:result};
}
async function freePort(){
 const s=createServer();
 return await new Promise((resolve,reject)=>{
  s.once('error',reject);
  s.listen(0,'127.0.0.1',()=>{const a=s.address(); s.close(e=>e?reject(e):resolve(a.port));});
 });
}
function isPng(input){
 return Buffer.isBuffer(input) && input.length>=24 && input.length<=24*1024*1024
  && input.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
}
export async function renderRef2va(...args) {
 const takes=renderRef2vaTakes(...args);
 try { return (await takes.next()).value; }
 finally { await takes.return(); }
}

// Keep graph nodes warm only for the two seeds of one shot, inside its GPU lease.
export async function* renderRef2vaTakes(media, reference, prompt, signal, seconds=5, previous, guide, namedRefs=[], seed=42, previousTail) {
 if(!isPng(reference)) throw new Error('Ref2VA requiere una referencia PNG válida.');
 const wav = guide === undefined ? undefined : prepareRef2vaWav(guide, seconds);
 if (!Array.isArray(namedRefs) || namedRefs.length>2 || namedRefs.some(img=>!isPng(img) || img.length>10*1024*1024)) {
  throw new Error('Ref2VA requiere hasta dos referencias PNG de personaje válidas.');
 }
 const singularity=media.profile===H3_SINGULARITY_PROFILE;
 if (singularity && previous && (!isPng(previous) || !Buffer.isBuffer(previousTail)
  || previousTail.length<100 || previousTail.length>5*1024*1024
  || previousTail.toString('ascii',4,8)!=='ftyp')) {
  throw Error('Singularity requiere los 22 fotogramas previos del corte local, sin pista de audio.');
 }
 if (previousTail && (!previous || !singularity)) throw Error('Referencia temporal inesperada.');
 const graph = buildRef2vaGraph(prompt, seed, seconds, Boolean(previous), wav !== undefined, namedRefs.length, process.env.PHOENIX_H3_RESOLUTION || '480p', media.profile);
 const work=await mkdtemp(join(media.root,'phoenix-ref2va-'));
 await mkdir(join(work,'input')); await mkdir(join(work,'output'));
 if(previous && !singularity) await writeFile(join(work,'input','previous.png'),previous,{signal,flag:'wx'});
 if(previousTail) await writeFile(join(work,'input','previous.mp4'),previousTail,{signal,flag:'wx'});
 for(const [i,image] of namedRefs.entries()) {
  await writeFile(join(work,'input','character-ref-'+i+'.png'),image,{signal,flag:'wx'});
 }
 await writeFile(join(work,'input','reference.png'),singularity && previous ? previous : reference,{signal,flag:'wx'});
 if (wav !== undefined) await writeFile(join(work, 'input', 'guide.wav'), wav, { signal, flag: 'wx' });
 const modelPaths={ref2va:{base_path:join(media.root,'models'),
  ...(media.checkpoint ? {} : {diffusion_models:'diffusion_models'}),
  text_encoders:'text_encoders',vae:'vae',loras:'loras'},
  ...(media.checkpoint ? {verifiedCheckpoint:{base_path:dirname(media.checkpoint),diffusion_models:'.'}} : {})};
 await writeFile(join(work,'models.yaml'),JSON.stringify(modelPaths),{flag:'wx',signal});
 const port=await freePort();
 const url='http://127.0.0.1:'+port;
 let deadline=AbortSignal.any([signal,AbortSignal.timeout(18*60*1000)]);
 deadline.throwIfAborted();
 const child=spawn(media.python,[
  '-s','ComfyUI/main.py','--listen','127.0.0.1','--port',String(port),'--lowvram','--reserve-vram','1',
  '--disable-auto-launch','--disable-metadata','--preview-method','none','--extra-model-paths-config',
  join(work,'models.yaml'),'--input-directory',join(work,'input'),'--output-directory',join(work,'output'),
 ],{cwd:media.runtime,windowsHide:true,stdio:['ignore','pipe','pipe']});
 let failed;
 let closed=false;
 const done=new Promise(resolve=>child.once('close',()=>{closed=true;resolve();}));
 child.once('error',e=>{failed=e;});
 let log='';
 const collect=b=>{log=(log+b.toString()).slice(-24000);};
 child.stdout.on('data',collect); child.stderr.on('data',collect);
 async function call(path,init={}) {
  deadline.throwIfAborted();
  if(failed || closed) throw new Error('El proceso Ref2VA salió inesperadamente.',{cause:failed});
  const r=await fetch(url+path,{...init,signal:AbortSignal.any([deadline,AbortSignal.timeout(6500)]),redirect:'error'});
  if(!r.ok) throw new Error('ComfyUI rechazó la solicitud: HTTP '+r.status);
  return await r.json();
 }
 try {
  let status;
  for(let i=0;i<70;i++){
   try{status=await call('/system_stats');break;}catch(e){if(closed || failed) throw e;}
   await sleep(1500,undefined,{signal:deadline});
  }
  if(!status?.devices?.some(d=>typeof d.name==='string' && /RTX 3060/i.test(d.name))) {
   throw new Error('La copia probada de Ref2VA debe iniciar con la RTX 3060, no en CPU.');
  }
  for(let attempt=0;attempt<2;attempt++){
   if(attempt) deadline=AbortSignal.any([signal,AbortSignal.timeout(18*60*1000)]);
   graph['11'].inputs.noise_seed=seed+attempt;
   const r=await call('/prompt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt:graph})});
   if(!/^[0-9a-f-]{36}$/i.test(r.prompt_id??'')) throw new Error('ComfyUI no aceptó la toma.');
   for(;;){
    const h=(await call('/history/'+r.prompt_id))[r.prompt_id];
    if(h?.status?.status_str==='error'){
     const detail=h.status.messages?.find(m=>m[0]==='execution_error')?.[1]?.exception_message;
     throw new Error('Ref2VA no terminó la toma.'+(typeof detail==='string'?' '+detail.slice(0,300):''));
    }
    if(h?.status?.completed){
     const file=join(work,'output',ref2vaOutput(h));
     const st=await stat(file);
     if(!st.isFile() || st.size<100 || st.size>25*1024*1024) throw new Error('El MP4 de Ref2VA no es válido.');
     const bytes=await readFile(file,{signal:deadline});
     if(bytes.toString('ascii',4,8)!=='ftyp') throw new Error('El video no tiene cabecera MP4.');
     yield bytes;
     break;
    }
    await sleep(600,undefined,{signal:deadline});
   }
  }
 } finally {
  if(!closed && child.pid) child.kill();
  await done;
  await writeFile(join(work,'comfy-last.log'),log,{flag:'wx'}).catch(()=>{});
 }
}
