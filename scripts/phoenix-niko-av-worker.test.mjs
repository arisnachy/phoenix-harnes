import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildNikoPinned22Graph, assertNikoSockets, parseNikoOutputs, validateNikoLatentHeader } from './phoenix-niko-av-worker.mjs'

test('approved pinned22 graph loads actual latent and trims audio and video together', () => {
  const g = buildNikoPinned22Graph({prompt:'A walks toward B.',seed:43,continuation:true,speakerRef:true})
  assert.equal(g['5'].inputs.length,158)
  assert.equal(g['5'].inputs.width,864)
  assert.equal(g['5'].inputs.height,480)
  assert.deepEqual(g['5'].inputs['ref_images.ref_image_1'],['36',0])
  assert.equal(g['9'].inputs.steps,8)
  assert.deepEqual(g['11'].inputs.positive,['32',0])
  assert.deepEqual(g['11'].inputs.latent_image,['32',2])
  assert.deepEqual(g['31'].inputs,{latent_path:'predecessor.safetensors',stock_format:false,clip_index:1,folder:'input'})
  assert.deepEqual(g['32'].inputs,{context_length:'22',audio_vae:['4',0],hold:'pinned',conditioning:['5',0],vae:['3',0],latent:['5',1],context_latent:['31',0],sound_release:12,geiru_drop:false,audio_context_length:18})
  assert.deepEqual(g['14'].inputs,{images:['33',0],audio:['33',1],fps:24})
  assert.deepEqual(g['34'].inputs.latent,['11',0])
  assert.deepEqual(g['34'].inputs.pin_frames,['32',1])
  assert.ok(!Object.values(g).some(n=>n.class_type==='LoadVideo'))
  const first=buildNikoPinned22Graph({prompt:'First shot.',seed:42,continuation:false,speakerRef:true})
  assert.equal(first['31'].inputs.clip_index,0)
  assert.throws(()=>buildNikoPinned22Graph({prompt:'First shot.',seed:42,continuation:false,speakerRef:'yes'}),/input/i)
})
test('runtime object_info rejects missing sockets and wrong output type',()=>{
  const g=buildNikoPinned22Graph({prompt:'Test shot.',seed:1,continuation:true,speakerRef:true})
  const schema={}
  for (const n of Object.values(g)) {
    schema[n.class_type]??={input:{required:{},optional:{}},output:['ANY','ANY','ANY','ANY']}
    for(const k of Object.keys(n.inputs))schema[n.class_type].input.required[k]=['ANY',{}]
  }
  schema.MiniMaxH3MotionContext.output=['CONDITIONING','INT','LATENT','INT']
  schema.MiniMaxH3MotionContextTrim.output=['IMAGE','AUDIO']
  schema.MiniMaxH3MotionContextLoadLatent.output=['LATENT','INT','INT']
  assert.doesNotThrow(()=>assertNikoSockets(g,schema))
  const ref = schema.MiniMaxH3ReferenceToVideo.input
  delete ref.required['ref_images.ref_image_0']
  delete ref.required['ref_images.ref_image_1']
  // Actual ComfyUI 0.47 /object_info places prefix and max inside the template.
  const template={input:{required:{ref_image:['IMAGE',{}]}},prefix:'ref_image_',min:0,max:9}
  ref.optional.ref_images=['COMFY_AUTOGROW_V3',{template}]
  assert.doesNotThrow(()=>assertNikoSockets(g,schema))
  template.max=1
  assert.throws(()=>assertNikoSockets(g,schema),/ref_images\.ref_image_1/u)
  template.max=9
  template.input.required.ref_image[0]='AUDIO'
  assert.throws(()=>assertNikoSockets(g,schema),/ref_images\.ref_image_0/u)
  template.input.required.ref_image[0]='IMAGE'
  delete schema.MiniMaxH3MotionContext.input.required.context_latent
  assert.throws(()=>assertNikoSockets(g,schema),/context_latent/)
  schema.MiniMaxH3MotionContext.input.required.context_latent=['LATENT',{}]
  schema.MiniMaxH3MotionContext.output[2]='IMAGE'
  assert.throws(()=>assertNikoSockets(g,schema),/output/)
})
test('history requires the exact isolated MP4 and latent descriptors',()=>{
  const job={status:{status_str:'success',completed:true},outputs:{'15':{images:[{filename:'take_00001_.mp4',subfolder:'',type:'output'}]},'34':{latents:[{filename:'clip_00001.safetensors',subfolder:'',type:'output'}]}}}
  assert.deepEqual(parseNikoOutputs(job),{video:'take_00001_.mp4',latent:'clip_00001.safetensors'})
  const escaped=structuredClone(job);escaped.outputs['34'].latents[0].subfolder='..'
  assert.throws(()=>parseNikoOutputs(escaped),/latent/i)
  const incomplete=structuredClone(job);delete incomplete.outputs['34']
  assert.throws(()=>parseNikoOutputs(incomplete),/latent/i)
})
test('sidecar requires the native AV tensor layout and expected pin',()=>{
  const h={__metadata__:{format:'h3_motion_context_av_v1',pin_frames:'22',geiru_drop:'0'},audio:{dtype:'F32',shape:[1,32,2,263],data_offsets:[0,67328]},video:{dtype:'F32',shape:[1,24,47,30,54],data_offsets:[67328,7376768]}}
  assert.doesNotThrow(()=>validateNikoLatentHeader(h,7376768,22))
  assert.throws(()=>validateNikoLatentHeader(h,7376768,0),/pin/i)
  assert.throws(()=>validateNikoLatentHeader({...h,audio:{...h.audio,shape:[1,32,2,235]}},7376768,22),/layout/i)
})


test('rejects renamed video or another local worker claiming the port',async()=>{
  const { assertNikoOwnership }=await import('./phoenix-niko-av-worker.mjs')
  const job={status:{status_str:'success',completed:true},outputs:{'15':{images:[{filename:'take_00001_Xmp4',subfolder:'',type:'output'}]},'34':{latents:[{filename:'clip_00001.safetensors',subfolder:'',type:'output'}]}}}
  assert.throws(()=>parseNikoOutputs(job),/video/i)
  const stats={system:{argv:['main.py','--listen','127.0.0.1','--output-directory','C:/test/ours','--input-directory','C:/test/in']},devices:[{name:'RTX 3060'}]}
  assert.doesNotThrow(()=>assertNikoOwnership(stats,'C:/test/ours','C:/test/in'))
  assert.throws(()=>assertNikoOwnership(stats,'C:/test/theirs','C:/test/in'),/owner/i)
})

test('runtime fingerprint changes with external pack content',async()=>{
  const { fingerprintNikoRuntime }=await import('./phoenix-niko-av-worker.mjs')
  const { mkdir,mkdtemp,writeFile,rm }=await import('node:fs/promises')
  const { join }=await import('node:path')
  const { tmpdir }=await import('node:os')
  const root=await mkdtemp(join(tmpdir(),'niko-fingerprint-'))
  try {
    for(const x of ['comfy','comfy_extras','comfy_api','comfy_execution','comfy_config','app','utils','custom_nodes/NikoMotionContext','custom_nodes/ComfyUI-Spark-H3'])await mkdir(join(root,x),{recursive:true})
    await writeFile(join(root,'main.py'),'main')
    await writeFile(join(root,'custom_nodes/NikoMotionContext','nodes.py'),'original')
    const a=await fingerprintNikoRuntime(root,new AbortController().signal)
    await writeFile(join(root,'custom_nodes/NikoMotionContext','nodes.py'),'modified')
    assert.notEqual(await fingerprintNikoRuntime(root,new AbortController().signal),a)
  } finally { await rm(root,{recursive:true,force:true}) }
})

test('GPU admission waits for two consecutive qualified samples rather than one transient idle',async()=>{
  const { waitForNikoGpuIdle }=await import('./phoenix-niko-av-worker.mjs')
  let t=0,calls=0
  const rows=[{used:2500,util:0},{used:1500,util:10},{used:1500,util:40},{used:1600,util:20},{used:1599,util:19}]
  await waitForNikoGpuIdle({gpu:async()=>rows[calls++],signal:new AbortController().signal,now:()=>t,pause:async ms=>{t+=ms}})
  assert.equal(calls,5)
  assert.equal(t,4000)
})

test('busy GPU preflight is bounded and durably records exact prequeue identity, never reserves port',async()=>{
  const { prepareNikoWorkerStart }=await import('./phoenix-niko-av-worker.mjs')
  const { mkdtemp,readFile }=await import('node:fs/promises')
  const { join }=await import('node:path')
  const { tmpdir }=await import('node:os')
  const work=await mkdtemp(join(tmpdir(),'niko-prequeue-gpu-'))
  const identity={attemptId:'attempt-1',episodeId:'episode-1',shotId:'shot-1',planRevisionSha:'a'.repeat(64),graphSha:'b'.repeat(64),modelSha:'c'.repeat(64),runtimeSha:'d'.repeat(64),previousAcceptedLatentSha:null}
  let t=0,calls=0
  await assert.rejects(prepareNikoWorkerStart({work,identity,signal:new AbortController().signal,gpu:async()=>({used:1601,util:0}),getPort:async()=>{calls++;return 12345},now:()=>t,pause:async ms=>{t+=ms}}),/GPU is busy/)
  assert.equal(calls,0)
  assert.equal(t,20000)
  assert.deepEqual(JSON.parse(await readFile(join(work,'prequeue-failure.json'),'utf8')),{...identity,status:'prequeue-failed',workerClosed:true,postStarted:false})
  await assert.rejects(readFile(join(work,'queued.json')), {code:'ENOENT'})
})

test('invalid sample and cancelled lease fail closed, and a port failure is known prequeue',async()=>{
  const {prepareNikoWorkerStart}=await import('./phoenix-niko-av-worker.mjs')
  const {mkdtemp,readFile}=await import('node:fs/promises')
  const {join}=await import('node:path')
  const {tmpdir}=await import('node:os')
  for(const mode of ['invalid','cancelled','port']){
    const work=await mkdtemp(join(tmpdir(),'niko-preflight-'))
    const controller=new AbortController()
    let t=0,portCalls=0
    if(mode==='cancelled')controller.abort()
    await assert.rejects(prepareNikoWorkerStart({work,identity:{attemptId:mode},signal:controller.signal,
      gpu:async()=>({used:mode==='invalid'?NaN:1000,util:1}),
      getPort:async()=>{portCalls++;throw Error('Port unavailable')},now:()=>t,pause:async ms=>{t+=ms}}))
    const row=JSON.parse(await readFile(join(work,'prequeue-failure.json'),'utf8'))
    assert.equal(row.attemptId,mode)
    assert.equal(row.postStarted,false)
    assert.equal(row.workerClosed,true)
    assert.equal(portCalls,mode==='port'?1:0)
  }
})

test('high utilization is admissible only as verified WDDM desktop graphics within unchanged VRAM gate',async()=>{
  const {waitForNikoGpuIdle,assessNikoDesktopGraphics}=await import('./phoenix-niko-av-worker.mjs')
  const roots={windows:'C:\\Windows',programFiles:'C:\\Program Files',programFilesX86:'C:\\Program Files (x86)'}
  const engine={name:'pid_12952_luid_0x00000000_0x0000AABB_phys_0_eng_0_engtype_3D',util:35,pid:12952,process:'chrome.exe',path:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'}
  assert.deepEqual(assessNikoDesktopGraphics({roots,engines:[engine]}),{ok:true,kinds:['3D']})
  for(const bad of [
    {...engine,name:engine.name.replace('3D','Compute_0')},
    {...engine,path:'C:\\Users\\Someone\\chrome.exe'},
    {...engine,process:'python.exe'},
    {...engine,path:null},
    {...engine,pid:99999},
    {...engine,util:0},
  ])assert.equal(assessNikoDesktopGraphics({roots,engines:[bad]}).ok,false)
  const graphics=async()=>assessNikoDesktopGraphics({roots,engines:[engine]})
  let t=0,calls=0
  await waitForNikoGpuIdle({gpu:async()=>({used:815,util:45}),desktopGraphics:async()=>{calls++;return graphics()},signal:new AbortController().signal,now:()=>t,pause:async ms=>{t+=ms}})
  assert.equal(calls,2)
  t=0;calls=0
  await assert.rejects(waitForNikoGpuIdle({gpu:async()=>({used:1601,util:45}),desktopGraphics:async()=>{calls++;return graphics()},signal:new AbortController().signal,now:()=>t,pause:async ms=>{t+=ms}}),/GPU is busy/)
  assert.equal(calls,0)
})

test('unknown desktop evidence resets admission and never exposes process names in failure',async()=>{
  const {waitForNikoGpuIdle}=await import('./phoenix-niko-av-worker.mjs')
  let t=0,calls=0
  await assert.rejects(waitForNikoGpuIdle({gpu:async()=>({used:900,util:45}),desktopGraphics:async()=>{calls++;return calls%2===1?{ok:true,kinds:['3D']}:{ok:false,kinds:['Compute_0']}},signal:new AbortController().signal,now:()=>t,pause:async ms=>{t+=ms}}),/GPU is busy.*900.*45.*Compute_0/)
})

test('guided independent cut locks the approved opening without replacing ordered reference slots',()=>{
  const graph=buildNikoPinned22Graph({prompt:'Same scene, new crop.',seed:42,continuation:false,speakerRef:true,openingGuide:true})
  assert.equal(graph['37'].class_type,'LoadImage')
  assert.equal(graph['37'].inputs.image,'opening-guide.png')
  assert.equal(graph['38'].class_type,'MiniMaxH3AddGuide')
  assert.deepEqual(graph['38'].inputs,{positive:['5',0],vae:['3',0],latent:['5',1],image:['37',0],frame_idx:0})
  assert.deepEqual(graph['32'].inputs.conditioning,['38',0])
  assert.deepEqual(graph['5'].inputs['ref_images.ref_image_0'],['16',0])
  assert.deepEqual(graph['5'].inputs['ref_images.ref_image_1'],['36',0])
  assert.throws(()=>buildNikoPinned22Graph({prompt:'Continue.',seed:42,continuation:true,speakerRef:true,openingGuide:true}),/guide/i)
})
test('accepts the full six-section director prompt beyond the legacy 2500-character cap', () => {
  const prompt = [
    'subject_definitions:\n<Picture 1>: cast, costumes and position.',
    'summary:\nContinuous cinematic two-shot at night.',
    'retention_analysis:\n' + 'Preserve the approved wardrobe, lighting, scene, and objects. '.repeat(21),
    'detailed_description:\n[Shot 1] ' + 'The actors face each other and remain in the same camera axis. '.repeat(20) + '<d>[Spanish] Se apagó la luz.</d>',
    'overall_soundscape:\nNight breeze and crickets.',
    'non_diegetic_music:\nN/A',
  ].join('\n\n')
  assert.ok(prompt.length > 2500 && prompt.length < 4096)
  const graph = buildNikoPinned22Graph({prompt, seed:42, continuation:false, speakerRef:true})
  assert.equal(graph['5'].inputs.prompt, prompt)
  assert.throws(() => buildNikoPinned22Graph({prompt:'a'.repeat(8193),seed:42,continuation:false,speakerRef:true}),/prompt/i)
})

test('active queued render tolerates a transient unreadable GPU sample and still collects its exact history',async()=>{
  const worker=await import('./phoenix-niko-av-worker.mjs')
  assert.equal(typeof worker.pollNikoQueuedJob,'function')
  let samples=0, histories=0
  const complete={status:{status_str:'success',completed:true}}
  const result=await worker.pollNikoQueuedJob({
    gpu:async()=>{samples++;if(samples===1)throw Error('Unqualified GPU');return {used:11500,util:98}},
    history:async()=>{histories++;return histories===2?complete:undefined},
    signal:new AbortController().signal,pause:async()=>{}
  })
  assert.equal(result.job,complete)
  assert.equal(result.peakVRAM,11500)
  assert.equal(result.telemetryMisses,1)
  assert.equal(histories,2)
})

test('active queued render does not mask a confirmed hardware identity change or cancellation',async()=>{
  const worker=await import('./phoenix-niko-av-worker.mjs')
  assert.equal(typeof worker.pollNikoQueuedJob,'function')
  const signal=new AbortController().signal
  const identityError=Object.assign(Error('GPU identity changed'),{code:'NIKO_GPU_IDENTITY_CHANGED'})
  await assert.rejects(worker.pollNikoQueuedJob({gpu:async()=>{throw identityError},history:async()=>undefined,signal,pause:async()=>{}}),/identity changed/)
  const aborted=new AbortController();aborted.abort()
  await assert.rejects(worker.pollNikoQueuedJob({gpu:async()=>({used:0,util:0}),history:async()=>undefined,signal:aborted.signal,pause:async()=>{}}),{name:'AbortError'})
})

test('original profile retains the Niko verified clock and references with separate AnyFlow2', () => {
  const g=buildNikoPinned22Graph({prompt:'Ana speaks, Luis listens.',seed:42,continuation:false,speakerRef:true,profile:'original-anyflow4'});
  assert.equal(g['1'].inputs.unet_name,'minimax_h3_ref2va_pruned_int8_convrot.safetensors');
  assert.equal(g['9'].class_type,'AnyFlow2Sigmas');
  assert.equal(g['9'].inputs.steps,4);
  assert.equal(g['5'].inputs.length,158);
  assert.equal(g['32'].inputs.context_length,'22');
  assert.deepEqual(g['5'].inputs['ref_images.ref_image_1'],['36',0]);
  assert.deepEqual(g['14'].inputs,{images:['33',0],audio:['33',1],fps:24});
});

test('signed ChatGPT packaged desktop 3D qualifies, not compute, spoofed path or unverified package',async()=>{
  const {assessNikoDesktopGraphics}=await import('./phoenix-niko-av-worker.mjs');
  const roots={windows:'C:\\Windows',programFiles:'C:\\Program Files',programFilesX86:'C:\\Program Files (x86)'};
  const engine={name:'pid_8248_luid_0x00000000_0x00013cbd_phys_0_eng_0_engtype_3D',pid:8248,util:41,process:'ChatGPT.exe',path:'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1218.6710.0_x64__2p2nqsd0c76g0\\app\\ChatGPT.exe',desktopPackage:{family:'OpenAI.Codex_2p2nqsd0c76g0',verified:true}};
  assert.equal(assessNikoDesktopGraphics({roots,engines:[engine]}).ok,true);
  for(const bad of [{...engine,desktopPackage:undefined},{...engine,path:'C:\\Temp\\ChatGPT.exe'},{...engine,desktopPackage:{family:'OpenAI.Codex_2p2nqsd0c76g0',verified:false}},{...engine,name:engine.name.replace('3D','Compute_0')}])assert.equal(assessNikoDesktopGraphics({roots,engines:[bad]}).ok,false);
});

test('native Original 12 and 15 second graphs retain the qualified graph except their frame clock',async()=>{
  const { H3_ORIGINAL_PROFILE }=await import('./phoenix-ref2va-workflow.mjs')
  const base={prompt:'A quiet shot.',seed:42,continuation:false,speakerRef:true,profile:H3_ORIGINAL_PROFILE}
  const legacy=buildNikoPinned22Graph(base)
  for(const [nativeSeconds,frames] of [[12,294],[15,362]]){
    const g=buildNikoPinned22Graph({...base,nativeSeconds})
    assert.equal(g['5'].inputs.length,frames)
    g['5'].inputs.length=158
    assert.deepEqual(g,legacy)
    assert.throws(()=>buildNikoPinned22Graph({...base,nativeSeconds,continuation:true}),/native/i)
    assert.throws(()=>buildNikoPinned22Graph({...base,nativeSeconds,openingGuide:true}),/native/i)
    assert.throws(()=>buildNikoPinned22Graph({...base,nativeSeconds,profile:undefined}),/native/i)
  }
})

test('native AV sidecars have the measured 12 and 15 second tensor layouts, not a padded six-second layout',()=>{
  for(const [nativeSeconds,audioSteps,videoSteps,bytes] of [[12,490,87,13655680],[15,603,107,16795008]]){
    const audioBytes=32*2*audioSteps*4
    const h={__metadata__:{format:'h3_motion_context_av_v1',pin_frames:'0',geiru_drop:'0'},
      audio:{dtype:'F32',shape:[1,32,2,audioSteps],data_offsets:[0,audioBytes]},
      video:{dtype:'F32',shape:[1,24,videoSteps,30,54],data_offsets:[audioBytes,bytes]}}
    assert.doesNotThrow(()=>validateNikoLatentHeader(h,bytes,0,nativeSeconds))
    assert.throws(()=>validateNikoLatentHeader(h,bytes-4,0,nativeSeconds),/layout/i)
    assert.throws(()=>validateNikoLatentHeader({...h,__metadata__:{...h.__metadata__,pin_frames:'22'}},bytes,22,nativeSeconds),/pin|native/i)
  }
})

test('native Original admission reads real immutable proof files and rejects changed artifacts and runtime',async()=>{
  const {mkdtemp,mkdir,writeFile,rm}=await import('node:fs/promises')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  const {createHash}=await import('node:crypto')
  const {readNikoNativeQualification,nikoNativeOriginalGraphPolicySha,nikoNativeAVLayout,ORIGINAL_MODEL_SHA}=await import('./phoenix-niko-av-worker.mjs')
  const root=await mkdtemp(join(tmpdir(),'niko-native-proof-'))
  const digest=b=>createHash('sha256').update(b).digest('hex')
  try{
    const seconds=12,layout=nikoNativeAVLayout(seconds),runtimeSha=digest('runtime')
    const directory=join(root,'native-original-qualification-v1','12')
    await mkdir(directory,{recursive:true})
    const video=Buffer.alloc(128,7)
    const h={__metadata__:{format:'h3_motion_context_av_v1',pin_frames:'0',geiru_drop:'0'},
      audio:{dtype:'F32',shape:[1,32,2,layout.audioSteps],data_offsets:[0,layout.audioBytes]},
      video:{dtype:'F32',shape:[1,24,layout.videoSteps,30,54],data_offsets:[layout.audioBytes,layout.bytes]}}
    const header=Buffer.from(JSON.stringify(h)),prefix=Buffer.alloc(8);prefix.writeBigUInt64LE(BigInt(header.length))
    const latent=Buffer.concat([prefix,header,Buffer.alloc(layout.bytes)])
    const runtime={profile:'original-anyflow4',modelSha:ORIGINAL_MODEL_SHA,runtimeSha}
    const candidate={status:'candidate',modelSha:runtime.modelSha,runtimeSha,graphSha:digest('actual-graph'),
      fps:24,rawFrames:294,deliveredFrames:294,trimHeadFrames:0,trimTailFrames:0,audioSampleRate:32000,
      audioSamples:392000,peakVRAM:10800,telemetryMisses:0,video:{sha:digest(video),bytes:video.length},
      latent:{sha:digest(latent),bytes:latent.length,format:'niko-h3-av-safetensors'}}
    const qa={profile:runtime.profile,notProductionApproval:true,videoSha:digest(video),rawFrames:294,fps:24,editorialFrames:288,
      retainedPcmByteIdentical:true,asr:{textVerified:true,expected:'hola',first:'hola',second:'hola',bounds:{start:1,end:2}},
      performance:{peakVRAMMiB:10800,telemetryMisses:0}}
    const cand=Buffer.from(JSON.stringify(candidate)),qb=Buffer.from(JSON.stringify(qa))
    const manifest={version:1,approvedForCandidate:true,scope:'independent-opening-only',seconds,...runtime,
      graphPolicySha:nikoNativeOriginalGraphPolicySha(seconds),candidateSha:digest(cand),qaSha:digest(qb)}
    for(const [name,data] of [['video.mp4',video],['av.safetensors',latent],['candidate.json',cand],
      ['qa.json',qb],['manifest.json',Buffer.from(JSON.stringify(manifest))]])await writeFile(join(directory,name),data)
    const proof=await readNikoNativeQualification(root,seconds,runtime,new AbortController().signal)
    assert.equal(proof.seconds,12);assert.equal(proof.rawFrames,294)
    assert.equal(proof.proofSha,digest(JSON.stringify(manifest)))
    await assert.rejects(readNikoNativeQualification(root,seconds,{...runtime,runtimeSha:digest('different')},new AbortController().signal),/qualification/i)
    await writeFile(join(directory,'video.mp4'),Buffer.alloc(128,8))
    await assert.rejects(readNikoNativeQualification(root,seconds,runtime,new AbortController().signal),/qualification/i)
  }finally{await rm(root,{recursive:true,force:true})}
})

test('protected audio runtime retains the immutable base fingerprint and a distinct effective variant fingerprint',async()=>{
 const {fingerprintNikoRuntime,fingerprintNikoProtectedRuntime}=await import('./phoenix-niko-av-worker.mjs')
 const {mkdir,mkdtemp,writeFile,rm}=await import('node:fs/promises')
 const {join}=await import('node:path')
 const {tmpdir}=await import('node:os')
 const root=await mkdtemp(join(tmpdir(),'niko-protected-fingerprint-'))
 const signal=new AbortController().signal
 try{
  for(const x of ['comfy','comfy_extras','comfy_api','comfy_execution','comfy_config','app','utils','custom_nodes/NikoMotionContext','custom_nodes/ComfyUI-Spark-H3','custom_nodes/AnyFlow2'])await mkdir(join(root,x),{recursive:true})
  await writeFile(join(root,'main.py'),'main')
  await writeFile(join(root,'custom_nodes/NikoMotionContext','nodes.py'),'original')
  const base=await fingerprintNikoRuntime(root,signal,'original-anyflow4')
  assert.equal(typeof fingerprintNikoProtectedRuntime,'function')
  await assert.rejects(fingerprintNikoProtectedRuntime(root,signal),/custom nodes/)
  await mkdir(join(root,'custom_nodes/PhoenixH3LockedDialogue'))
  const node=join(root,'custom_nodes/PhoenixH3LockedDialogue','__init__.py')
  await writeFile(node,'locked-audio-v1')
  const variant=await fingerprintNikoProtectedRuntime(root,signal)
  assert.equal(variant.baseRuntimeSha,base)
  assert.notEqual(variant.runtimeSha,base)
  await assert.rejects(fingerprintNikoRuntime(root,signal,'original-anyflow4'),/custom nodes/)
  await writeFile(node,'tampered locked audio')
  const changed=await fingerprintNikoProtectedRuntime(root,signal)
  assert.equal(changed.baseRuntimeSha,base)
  assert.notEqual(changed.runtimeSha,variant.runtimeSha)
  await mkdir(join(root,'custom_nodes/Unauthorized'))
  await assert.rejects(fingerprintNikoProtectedRuntime(root,signal),/custom nodes/)
 }finally{await rm(root,{recursive:true,force:true})}
})
test('protected graph evidence binds the actual recipe, variant and protected guide without accepting legacy or continuation receipts',async()=>{
 const {verifyNikoProtectedGraphEvidence,nikoProtectedGraphPolicySha,ORIGINAL_MODEL_SHA}=await import('./phoenix-niko-av-worker.mjs')
 const {createHash}=await import('node:crypto')
 const digest=x=>createHash('sha256').update(x).digest('hex')
 const recipe={prompt:'A quiet shot with dialogue.',seed:44,speakerRef:true,openingGuide:true,voiceStartFrame:10}
 const runtime={profile:'original-anyflow4',modelSha:ORIGINAL_MODEL_SHA,baseRuntimeSha:digest('base'),runtimeSha:digest('variant')}
 const graph=buildNikoPinned22Graph({prompt:recipe.prompt,seed:recipe.seed,continuation:false,speakerRef:true,openingGuide:true,profile:runtime.profile,voiceGuide:true,protectedAudio:{voiceStartFrame:10}})
 const candidate={status:'candidate',graphSha:digest(JSON.stringify(graph)),modelSha:runtime.modelSha,runtimeSha:runtime.runtimeSha,previousAcceptedLatentSha:null,actorVoiceGuideSha:digest('voice'),fps:24,rawFrames:158,deliveredFrames:158,trimHeadFrames:0,trimTailFrames:0,audioSampleRate:32000,audioSamples:210667,peakVRAM:10886,telemetryMisses:0}
 const evidence={recipe,runtime,candidate,voiceGuideSha:candidate.actorVoiceGuideSha}
 const actual=verifyNikoProtectedGraphEvidence(evidence)
 assert.equal(actual.graphSha,candidate.graphSha)
 assert.equal(actual.graphPolicySha,nikoProtectedGraphPolicySha(true,true))
 assert.notEqual(actual.graphPolicySha,nikoProtectedGraphPolicySha(false,true))
 for(const bad of [
  {...evidence,recipe:{...recipe,voiceStartFrame:11}},
  {...evidence,recipe:{...recipe,prompt:'Different line'}},
  {...evidence,runtime:{...runtime,runtimeSha:runtime.baseRuntimeSha}},
  {...evidence,candidate:{...candidate,previousAcceptedLatentSha:digest('prior')}},
  {...evidence,candidate:{...candidate,actorVoiceGuideSha:digest('different voice')}},
  {...evidence,candidate:{...candidate,rawFrames:362}},
  {...evidence,candidate:{...candidate,telemetryMisses:1}},
 ])assert.throws(()=>verifyNikoProtectedGraphEvidence(bad),/protected graph evidence/i)
})

test('protected candidate archive verifies exact AV files and all reference bytes against an independently pinned recipe',async()=>{
 const {readNikoProtectedCandidateEvidence,ORIGINAL_MODEL_SHA}=await import('./phoenix-niko-av-worker.mjs')
 const {mkdir,mkdtemp,writeFile,rm}=await import('node:fs/promises')
 const {join}=await import('node:path')
 const {tmpdir}=await import('node:os')
 const {createHash}=await import('node:crypto')
 const digest=b=>createHash('sha256').update(b).digest('hex')
 const root=await mkdtemp(join(tmpdir(),'niko-protected-archive-'))
 try{
  await mkdir(join(root,'input'));await mkdir(join(root,'output'))
  const recipe={prompt:'One original shot.',seed:44,speakerRef:true,openingGuide:true,voiceStartFrame:10}
  const runtime={profile:'original-anyflow4',modelSha:ORIGINAL_MODEL_SHA,baseRuntimeSha:digest('base'),runtimeSha:digest('variant')}
  const graph=buildNikoPinned22Graph({prompt:recipe.prompt,seed:44,continuation:false,speakerRef:true,openingGuide:true,profile:runtime.profile,voiceGuide:true,protectedAudio:{voiceStartFrame:10}})
  const image=Buffer.from('89504e470d0a1a0a000000000000000000000360000001e0','hex')
  const pcm=(ch,n)=>{const b=Buffer.alloc(44+n*ch*2);b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(ch,22);b.writeUInt32LE(32000,24);b.writeUInt32LE(64000*ch,28);b.writeUInt16LE(ch*2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);return b}
  const guide=pcm(1,32000),timeline=pcm(2,210667),start=Math.round(10*32000/24)
  for(let i=0;i<32000;i++){const v=Math.round(1000*Math.sin(.033*i));guide.writeInt16LE(v,44+i*2);timeline.writeInt16LE(v,44+(start+i)*4);timeline.writeInt16LE(v,46+(start+i)*4)}
  const video=Buffer.alloc(128,7),layout={audioBytes:67328,bytes:7376768}
  const header=Buffer.from(JSON.stringify({__metadata__:{format:'h3_motion_context_av_v1',pin_frames:'0',geiru_drop:'0'},audio:{dtype:'F32',shape:[1,32,2,263],data_offsets:[0,layout.audioBytes]},video:{dtype:'F32',shape:[1,24,47,30,54],data_offsets:[layout.audioBytes,layout.bytes]}})),prefix=Buffer.alloc(8);prefix.writeBigUInt64LE(BigInt(header.length))
  const latent=Buffer.concat([prefix,header,Buffer.alloc(layout.bytes)])
  const candidate={status:'candidate',graphSha:digest(JSON.stringify(graph)),modelSha:runtime.modelSha,runtimeSha:runtime.runtimeSha,previousAcceptedLatentSha:null,actorVoiceGuideSha:digest(guide),fps:24,rawFrames:158,deliveredFrames:158,trimHeadFrames:0,trimTailFrames:0,audioSampleRate:32000,audioSamples:210667,peakVRAM:10886,telemetryMisses:0,video:{sha:digest(video),bytes:video.length},latent:{sha:digest(latent),bytes:latent.length,format:'niko-h3-av-safetensors'}}
  const receipt=Buffer.from(JSON.stringify(candidate))
  for(const [name,b] of [['candidate.json',receipt],['input/cast-group.png',image],['input/speaker.png',image],['input/opening-guide.png',image],['input/voice-guide.wav',guide],['input/timeline.wav',timeline],['output/take_00001_.mp4',video],['output/clip_00001.safetensors',latent]])await writeFile(join(root,name),b)
  const pins={candidateSha:digest(receipt),groupSha:digest(image),speakerSha:digest(image),openingGuideSha:digest(image),voiceGuideSha:digest(guide),timelineSha:digest(timeline),preflightSha:digest('preflight'),ambience:'explicit-silence'}
  const args={attemptDir:root,runtime,recipe,pins,signal:new AbortController().signal}
  const verified=await readNikoProtectedCandidateEvidence(args)
  assert.equal(verified.candidateSha,pins.candidateSha);assert.equal(verified.graphSha,candidate.graphSha)
  assert.equal(verified.videoSha,candidate.video.sha);assert.equal(verified.latentSha,candidate.latent.sha)
  assert.equal(verified.timelineSha,pins.timelineSha)
  // New scoped qualification receipts also bind the actual preflight bytes.
  const preflight=Buffer.from(JSON.stringify({version:1,scope:'isolated-qualification-input',timelineSha:pins.timelineSha,voiceGuideSha:pins.voiceGuideSha,voiceStartFrame:10,ambience:'explicit-silence'}))
  const scopedRuntime={...runtime,scope:'protected-audio-qualification-only',approved:false,actorVoiceTrial:true,graphPolicySha:verified.graphPolicySha}
  const scopedCandidate={...candidate,scope:scopedRuntime.scope,baseRuntimeSha:runtime.baseRuntimeSha,timelineSha:pins.timelineSha,preflightSha:digest(preflight)}
  const scopedBytes=Buffer.from(JSON.stringify(scopedCandidate))
  const scopedArgs={...args,runtime:scopedRuntime,pins:{...pins,candidateSha:digest(scopedBytes),preflightSha:digest(preflight)}}
  await writeFile(join(root,'candidate.json'),scopedBytes)
  await assert.rejects(readNikoProtectedCandidateEvidence(scopedArgs),/protected candidate evidence/i)
  await writeFile(join(root,'input/preflight.json'),preflight)
  assert.equal((await readNikoProtectedCandidateEvidence(scopedArgs)).candidateSha,scopedArgs.pins.candidateSha)
  await writeFile(join(root,'input/preflight.json'),Buffer.from('{}'))
  await assert.rejects(readNikoProtectedCandidateEvidence(scopedArgs),/protected candidate evidence/i)
  await writeFile(join(root,'candidate.json'),receipt)
  await assert.rejects(readNikoProtectedCandidateEvidence({...args,pins:{...pins,timelineSha:digest('wrong')} }),/protected candidate evidence/i)
  await writeFile(join(root,'output/take_00001_.mp4'),Buffer.alloc(128,8))
  await assert.rejects(readNikoProtectedCandidateEvidence(args),/protected candidate evidence/i)
  await writeFile(join(root,'output/take_00001_.mp4'),video)
  await writeFile(join(root,'input/speaker.png'),Buffer.from('89504e470d0a1a0a000000000000000000000360000001e1','hex'))
  await assert.rejects(readNikoProtectedCandidateEvidence(args),/protected candidate evidence/i)
 }finally{await rm(root,{recursive:true,force:true})}
})

test('protected decoded audio evidence must match immutable artifacts, guide clock and every window',async()=>{
 const {validateNikoProtectedDecodedEvidence}=await import('./phoenix-niko-av-worker.mjs')
 const pins={videoSha:'a'.repeat(64),timelineSha:'b'.repeat(64),voiceGuideSha:'c'.repeat(64)}
 const expected={...pins,voiceStartFrame:10,cueStart:13333,cueSamples:32000}
 const metrics={correlation:.96,gain:1,referenceRms:.04,outputRms:.04}
 const regions=[]
 for(const [region,start,end] of [['lead',0,13333],['voice',13333,45333],['tail',45333,210667]]){
  for(let i=start;i<end;i+=16000){
   const stop=Math.min(i+16000,end)
   if(stop-i>=640)regions.push({region,start:i,end:stop,...metrics,passed:true})
  }
 }
 const measured={version:1,...expected,audioSamples:210667,sampleRate:32000,lagSamples:-133,peak:.6,full:metrics,speech:metrics,regions,passed:true}
 assert.doesNotThrow(()=>validateNikoProtectedDecodedEvidence(measured,expected))
 for(const change of [{videoSha:'d'.repeat(64)},{voiceGuideSha:'e'.repeat(64)},{cueSamples:31999},{lagSamples:321},{peak:1},{passed:false},{full:{...metrics,correlation:.2}},{regions:regions.slice(1)},{regions:regions.map((r,i)=>i===2?{...r,correlation:.2}:r)}]){
  assert.throws(()=>validateNikoProtectedDecodedEvidence({...measured,...change},expected),/protected decoded audio evidence/i)
 }
})
test('protected qualification rejects a production claim and requires the hash-bound ambient source and input proof',async()=>{
 const {validateNikoProtectedQualificationInput,nikoProtectedGraphPolicySha,ORIGINAL_MODEL_SHA}=await import('./phoenix-niko-av-worker.mjs')
 const {createHash}=await import('node:crypto')
 const digest=b=>createHash('sha256').update(b).digest('hex')
 const pcm=(ch,n)=>{const b=Buffer.alloc(44+n*ch*2);b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(ch,22);b.writeUInt32LE(32000,24);b.writeUInt32LE(64000*ch,28);b.writeUInt16LE(ch*2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);return b}
 const guide=pcm(1,32000),ambient=pcm(2,210667),mix=Buffer.from(ambient),start=Math.round(10*32000/24)
 for(let i=0;i<210667;i++){const n=Math.round(50*Math.sin(i*.01));for(let ch=0;ch<2;ch++){ambient.writeInt16LE(n,44+i*4+ch*2);mix.writeInt16LE(n,44+i*4+ch*2)}}
 for(let i=0;i<32000;i++){const n=Math.round(1000*Math.sin(i*.033));guide.writeInt16LE(n,44+i*2);for(let ch=0;ch<2;ch++){const p=44+(start+i)*4+ch*2;mix.writeInt16LE(mix.readInt16LE(p)+n,p)}}
 const voiceGuide={wav:guide,sha:digest(guide)}
 const proof={version:1,scope:'isolated-qualification-input',timelineSha:digest(mix),voiceGuideSha:voiceGuide.sha,voiceStartFrame:10,ambience:'verified-source',ambientSourceSha:digest(ambient)}
 const preflight=Buffer.from(JSON.stringify(proof))
 const protectedAudio={...proof,wav:mix,sha:proof.timelineSha,preflightSha:digest(preflight),preflight,ambientWav:ambient}
 const runtime={profile:'original-anyflow4',modelSha:ORIGINAL_MODEL_SHA,baseRuntimeSha:digest('base'),runtimeSha:digest('variant'),scope:'protected-audio-qualification-only',approved:false,actorVoiceTrial:true,graphPolicySha:nikoProtectedGraphPolicySha(true,true)}
 const input={runtime,voiceGuide,protectedAudio,speakerRef:true,openingGuide:true}
 assert.deepEqual(validateNikoProtectedQualificationInput(input),{voiceStartFrame:10,audioSamples:210667})
 for(const change of [{runtime:{...runtime,approved:true}},{runtime:{...runtime,nativeQualification:{seconds:15}}},{runtime:{...runtime,runtimeSha:runtime.baseRuntimeSha}},{runtime:{...runtime,graphPolicySha:digest('wrong')}},{predecessor:{}},{protectedAudio:{...protectedAudio,preflight:Buffer.from('{}')}},{protectedAudio:{...protectedAudio,ambientWav:Buffer.from(guide)}}])assert.throws(()=>validateNikoProtectedQualificationInput({...input,...change}),/protected.*qualification|protected audio/i)
 const adulterated=Buffer.from(mix);adulterated.writeInt16LE(800,44)
 const alteredProof={...proof,timelineSha:digest(adulterated)},alteredPreflight=Buffer.from(JSON.stringify(alteredProof))
 assert.throws(()=>validateNikoProtectedQualificationInput({...input,protectedAudio:{...protectedAudio,...alteredProof,wav:adulterated,sha:alteredProof.timelineSha,preflight:alteredPreflight,preflightSha:digest(alteredPreflight)}}),/protected.*qualification/i)
})

test('protected qualification node package must match the exact tested code, including installed bytes',async()=>{
 const {verifyNikoProtectedNodePack}=await import('./phoenix-niko-av-worker.mjs')
 const {mkdtemp,mkdir,writeFile,readFile,rm}=await import('node:fs/promises')
 const {join}=await import('node:path')
 const {tmpdir}=await import('node:os')
 const root=await mkdtemp(join(tmpdir(),'niko-locked-node-'))
 const signal=new AbortController().signal
 try{
  const folder=join(root,'custom_nodes','PhoenixH3LockedDialogue');await mkdir(folder,{recursive:true})
  const node=join(folder,'__init__.py')
  await writeFile(node,await readFile(new URL('./phoenix-cinema/ng-portable/protected-audio-node/__init__.py',import.meta.url)))
  assert.equal(await verifyNikoProtectedNodePack(root,signal),'eaa416d91d4d93b6759e763633b33e6cc78edb275d8f0dcb58f56a75735d3368')
  await writeFile(node,'changed');await assert.rejects(verifyNikoProtectedNodePack(root,signal),/protected.*node/i)
 }finally{await rm(root,{recursive:true,force:true})}
})
test('ordinary production worker refuses any unqualified protected-audio argument without touching the GPU or archive',async()=>{
 const {renderNikoPinned22Candidate,renderNikoProtectedQualificationCandidate}=await import('./phoenix-niko-av-worker.mjs')
 await assert.rejects(renderNikoPinned22Candidate({protectedAudio:{}}),/not qualified for production/i)
 await assert.rejects(renderNikoPinned22Candidate({runtime:{scope:'protected-audio-qualification-only'}}),/not qualified for production/i)
 await assert.rejects(renderNikoProtectedQualificationCandidate({runtime:{approved:true}}),/protected audio qualification/i)
})
test('native 15 protected qualification binds separate scope, base proof, full retained audio and preflight hashes',async()=>{
 const {validateNikoProtectedQualificationInput,nikoProtectedLongGraphPolicySha,ORIGINAL_MODEL_SHA}=await import('./phoenix-niko-av-worker.mjs')
 const {createHash}=await import('node:crypto')
 const digest=b=>createHash('sha256').update(b).digest('hex')
 const pcm=(ch,n)=>{const b=Buffer.alloc(44+n*ch*2);b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(ch,22);b.writeUInt32LE(32000,24);b.writeUInt32LE(64000*ch,28);b.writeUInt16LE(ch*2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);return b}
 const guide=pcm(1,32000),mix=pcm(2,482667),start=Math.round(28*32000/24)
 for(let i=0;i<32000;i++){const v=Math.round(900*Math.sin(i*.061));guide.writeInt16LE(v,44+i*2);mix.writeInt16LE(v,44+(start+i)*4);mix.writeInt16LE(v,46+(start+i)*4)}
 const voiceGuide={wav:guide,sha:digest(guide)},baseNativeProofSha=digest('base-15-proof')
 const proof={version:1,scope:'isolated-native15-qualification-input',nativeSeconds:15,baseNativeProofSha,timelineSha:digest(mix),voiceGuideSha:voiceGuide.sha,voiceStartFrame:28,ambience:'explicit-silence'}
 const preflight=Buffer.from(JSON.stringify(proof)),protectedAudio={...proof,wav:mix,sha:proof.timelineSha,preflightSha:digest(preflight),preflight}
 const runtime={profile:'original-anyflow4',modelSha:ORIGINAL_MODEL_SHA,baseRuntimeSha:digest('base'),runtimeSha:digest('variant'),scope:'protected-native15-qualification-only',protectedNativeSeconds:15,baseNativeProofSha,approved:false,actorVoiceTrial:true,graphPolicySha:nikoProtectedLongGraphPolicySha(true,true)}
 const input={runtime,voiceGuide,protectedAudio,speakerRef:true,openingGuide:true}
 assert.deepEqual(validateNikoProtectedQualificationInput(input),{voiceStartFrame:28,audioSamples:482667})
 for(const change of [{runtime:{...runtime,approved:true}},{runtime:{...runtime,scope:'protected-audio-qualification-only'}},{runtime:{...runtime,baseNativeProofSha:digest('different-proof')}},{runtime:{...runtime,protectedNativeSeconds:12}},{predecessor:{}},{openingGuide:false}])assert.throws(()=>validateNikoProtectedQualificationInput({...input,...change}),/protected.*qualification|protected audio/i)
})

test('native15 decoded and graph evidence reject a shortened or unqualified candidate clock',async()=>{
 const {validateNikoProtectedDecodedEvidence,verifyNikoProtectedGraphEvidence,buildNikoProtectedLongQualificationGraph,
  nikoProtectedLongGraphPolicySha,ORIGINAL_MODEL_SHA}=await import('./phoenix-niko-av-worker.mjs')
 const {createHash}=await import('node:crypto'),digest=b=>createHash('sha256').update(b).digest('hex')
 const voiceGuideSha=digest('guide'),baseNativeProofSha=digest('base-proof')
 const recipe={prompt:'Long scene',seed:42,speakerRef:true,openingGuide:true,voiceStartFrame:180}
 const runtime={scope:'protected-native15-qualification-only',protectedNativeSeconds:15,baseNativeProofSha,profile:'original-anyflow4',
  modelSha:ORIGINAL_MODEL_SHA,baseRuntimeSha:digest('base'),runtimeSha:digest('variant'),graphPolicySha:nikoProtectedLongGraphPolicySha(true,true)}
 const candidate={status:'candidate',scope:runtime.scope,modelSha:runtime.modelSha,runtimeSha:runtime.runtimeSha,
  baseRuntimeSha:runtime.baseRuntimeSha,baseNativeProofSha,previousAcceptedLatentSha:null,actorVoiceGuideSha:voiceGuideSha,
  graphSha:digest(JSON.stringify(buildNikoProtectedLongQualificationGraph(recipe))),fps:24,rawFrames:362,deliveredFrames:362,
  trimHeadFrames:0,trimTailFrames:0,audioSampleRate:32000,audioSamples:482667,telemetryMisses:0,peakVRAM:10800}
 assert.equal(verifyNikoProtectedGraphEvidence({recipe,runtime,candidate,voiceGuideSha}).graphPolicySha,runtime.graphPolicySha)
 assert.throws(()=>verifyNikoProtectedGraphEvidence({recipe,runtime,candidate:{...candidate,rawFrames:158},voiceGuideSha}))
 assert.throws(()=>verifyNikoProtectedGraphEvidence({recipe,runtime:{...runtime,baseNativeProofSha:digest('wrong')},candidate,voiceGuideSha}))
 const expected={nativeSeconds:15,videoSha:digest('video'),timelineSha:digest('timeline'),voiceGuideSha,voiceStartFrame:180,cueStart:240000,cueSamples:32000}
 const metrics={correlation:.99,gain:1,referenceRms:.02,outputRms:.02},regions=[]
 for(const [region,start,end] of [['lead',0,240000],['voice',240000,272000],['tail',272000,482667]]){
  for(let lo=start;lo<end;lo+=16000){const hi=Math.min(lo+16000,end);if(hi-lo>=640)regions.push({region,start:lo,end:hi,...metrics,passed:true})}
 }
 const measured={version:1,...expected,audioSamples:482667,sampleRate:32000,lagSamples:0,peak:.6,full:metrics,speech:metrics,regions,passed:true}
 assert.doesNotThrow(()=>validateNikoProtectedDecodedEvidence(measured,expected))
 assert.throws(()=>validateNikoProtectedDecodedEvidence({...measured,audioSamples:210667},expected))
 assert.throws(()=>validateNikoProtectedDecodedEvidence({...measured,regions:regions.slice(0,-1)},expected))
})

test('ordinary production worker rejects the native15 lab scope even without an audio argument',async()=>{
 const {renderNikoPinned22Candidate}=await import('./phoenix-niko-av-worker.mjs')
 await assert.rejects(renderNikoPinned22Candidate({runtime:{scope:'protected-native15-qualification-only',protectedNativeSeconds:15}}),/not qualified for production/i)
})

test('protected probe pins match the canonical checked-in scripts before rendering',async()=>{
 const {readFile}=await import('node:fs/promises'),{createHash}=await import('node:crypto')
 const worker=await readFile(new URL('./phoenix-niko-av-worker.mjs',import.meta.url),'utf8')
 const pin=worker.match(/probeSha=longProtected\?'([a-f0-9]{64})':'([a-f0-9]{64})'/u)
 assert.ok(pin,'missing protected probe pins')
 for(const [i,file] of [[1,'protected_audio_probe_native15.py'],[2,'protected_audio_probe.py']]){
  const source=await readFile(new URL('./phoenix-cinema/ng-portable/'+file,import.meta.url),'utf8')
  assert.equal(createHash('sha256').update(source.replace(/\r\n/gu,'\n')).digest('hex'),pin[i],file)
 }
})
test('native voice recovery never touches an existing candidate or qualification',async()=>{
  const {restoreProtectedTimeline}=await import('./phoenix-niko-av-worker.mjs')
  const {mkdtemp,writeFile,readFile,rm}=await import('node:fs/promises')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  for(const name of ['candidate.json','protected-audio-proof.json','accepted.json']){
    const work=await mkdtemp(join(tmpdir(),'protected-voice-'))
    try{
      await writeFile(join(work,name),'original')
      await assert.rejects(restoreProtectedTimeline({work}),/committed candidate/)
      assert.equal(await readFile(join(work,name),'utf8'),'original')
    }finally{await rm(work,{recursive:true,force:true})}
  }
})
