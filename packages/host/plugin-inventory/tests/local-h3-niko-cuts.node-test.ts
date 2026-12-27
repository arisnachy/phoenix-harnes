import { mkdtemp,mkdir,writeFile,readFile,readdir,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { produceNikoDirector, repairNikoShot, repairNikoLastIndependent, buildNikoShotPrompt, type NikoProductionDeps } from '../src/local-h3-niko-production.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { adaptNikoLateTail, compileNikoTimeline, nikoSpeechDeadline } from '../src/local-h3-niko-timeline.ts'

const plan={ workspace:'unused',imagePrompt:'A female traveler stands still at a railway platform.',
  videoPrompt:'A journey',visualStyle:'Hand-drawn anime',
  scenes:['[cast: Aitana] Aitana watches the tracks.',
    '[cut] [cast: Braulio] [anchor: Braulio stands in his office by a closed window.] Braulio gets up.',
    '[cut] [cast: Aitana, Vidal] [anchor: Aitana and Vidal stand at the railway platform.] They speak.'],
  dialogue:['','',''],nativeAudio:{ language:'Spanish',voice:'none',soundscape:'wind',music:'N/A' },durationSeconds:18 }

test('three deliberately cut shots are fresh bases; fit the clock by trimming only independent silent tails',()=>{
  const timeline=compileNikoTimeline(plan)
  assert.equal(timeline.cutAware,true)
  assert.deepEqual(timeline.shots.map(s=>s.deliveredFrames),[158,158,158])
  assert.deepEqual(timeline.shots.map(s=>s.keepFrames),[144,144,144])
  assert.deepEqual(timeline.shots.map(s=>s.baseOrdinal),[1,2,3])
  assert.deepEqual(timeline.shots[2]?.returning,['Aitana'])
  assert.equal(timeline.shots[1]?.anchor,'Braulio stands in his office by a closed window.')
  assert.equal(timeline.targetFrames,432)
})

test('fails before any generation with ambiguous anchors/cast or impossible duration',()=>{
  assert.throws(()=>compileNikoTimeline({ ...plan,scenes:['[cast: Aitana] watches','[cut] Braulio speaks','[cut] other'] }),/anchor|ancla|cast|reparto/u)
  assert.throws(()=>compileNikoTimeline({ ...plan,durationSeconds:12 }),/duración/u)
})

test('continuous predecessor never trimmed; after cut a base feeds exact next continuation',()=>{
  const timeline=compileNikoTimeline({ ...plan,scenes:['[cast: Aitana] waits','[cut] [cast: Braulio] [anchor: Braulio is seated.] Braulio rises',
    '[cast: Braulio] Braulio walks'],durationSeconds:18 })
  assert.deepEqual(timeline.shots.map(s=>s.deliveredFrames),[158,158,136])
  assert.deepEqual(timeline.shots.map(s=>s.keepFrames),[148,158,126])
  assert.deepEqual(timeline.shots.map(s=>s.baseOrdinal),[1,2,2])
  assert.deepEqual(timeline.shots.map(s=>s.continuation),[false,false,true])
})

for(const unfinished of [false,true]) test('new cut anchors preserve accepted AV during '+(unfinished?'unfinished final cut recovery':'delivered final cut repair'),async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-cut-'))
  const hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex')
  try{
    const pin={ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:hash('model'),graphSha:hash('graph'),workerSha:hash('worker') }
    const draws:number[]=[],verified:number[]=[],renders:number[]=[]
    let inside=false
    const deps:NikoProductionDeps={
      pin,drawGroup:async()=>{throw Error('Legacy draw must not run with cuts.')},
      lease:async<T>(fn:()=>Promise<T>)=>{assert.ok(!inside);inside=true;try{return await fn()}finally{inside=false}},
      drawScene:async (input)=>{
        assert.ok(inside);draws.push(input.ordinal)
        if(input.ordinal===3)assert.equal(input.references[0]?.png.toString(),'portrait-Aitana')
        assert.ok(!input.prompt.includes('Braulio gets up.'))
        return Buffer.from('group-'+input.ordinal)
      },
      verifyAnchor:async (input)=>{
        assert.ok(!inside);verified.push(input.ordinal)
        return { status:'match' }
      },
      resolveSpeaker:async name=>Buffer.from('portrait-'+name),
      prepareOpeningGuide:async (input)=>{
        assert.ok(!inside)
        assert.equal(input.prior.sha,hash('take-'+(input.ordinal-1)))
        assert.equal(input.prior.lastKeptFrame,143)
        assert.match(input.prompt,/Accepted predecessor evidence:/)
        assert.match(input.prompt,/The blue cup is stationary/)
        assert.match(input.prompt,/Background diner eats at frame 72/)
        await input.onCandidate?.({ png:Buffer.from('guide-review-'+input.ordinal),stage:'prior-crop',status:'unclear',reason:'Cup was cropped out.' })
        return Buffer.from('guide-'+input.ordinal)
      },
      render:async (input)=>{
        assert.ok(inside);assert.equal(verified.length,3);assert.equal(input.predecessor,undefined)
        const ordinal=Number(input.shotId.split('-')[1]);renders.push(ordinal)
        assert.equal(input.group.toString(),'group-'+ordinal)
        assert.equal(input.openingGuide?.toString(),ordinal===1?undefined:'guide-'+ordinal)
        await mkdir(input.attemptRoot,{ recursive:true });const dir=join(input.attemptRoot,input.attemptId);await mkdir(dir)
        const v=join(dir,'take.mp4'),l=join(dir,'sidecar.safetensors'),vb=Buffer.from('take-'+ordinal),lb=Buffer.from('av-'+ordinal)
        await writeFile(v,vb);await writeFile(l,lb)
        return { attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
          graphSha:hash('graph'),modelSha:pin.checkpointSha,runtimeSha:pin.workerSha,previousAcceptedLatentSha:null,
          status:'candidate',video:{ path:v,sha:hash(vb),bytes:vb.length },latent:{ path:l,sha:hash(lb),bytes:lb.length,format:'niko-h3-av-safetensors' },
          fps:24,rawFrames:158,trimHeadFrames:0,trimTailFrames:0,deliveredFrames:158,
          audioSampleRate:32000,audioSamples:Math.round(158*32000/24) }
      },
      verify:async (input)=>{
        assert.ok(!inside);assert.equal(input.trimTailFrames,14)
        const clock=compileNikoTimeline(plan).shots[input.timeline.ordinal-1]
        assert.deepEqual(input.timeline.visibleCast,clock?.cast)
        assert.equal(input.group.toString(),input.timeline.ordinal===1?'group-1':'guide-'+input.timeline.ordinal)
        assert.equal(input.timeline.openingAnchor,clock?.anchor)
        if(input.timeline.ordinal===1)assert.equal(input.prior,undefined)
        else{
          assert.equal(input.prior?.sha,hash('take-'+(input.timeline.ordinal-1)))
          assert.equal(input.prior?.frames,158)
          assert.equal(input.prior?.lastKeptFrame,143)
          assert.equal(input.timeline.previousScene,compileNikoTimeline(plan).shots[input.timeline.ordinal-2]?.scene)
          assert.match(input.timeline.previousObservation??'',/Background diner eats at frame 72/)
        }
        if(input.timeline.ordinal===3){
          assert.equal(input.identityRefs?.[0]?.name,'Aitana')
          if(unfinished)return { picture:false,voice:true,tailSpeechFree:true,confirmedMismatch:true,reason:'Wrong camera' }
        }
        return { picture:true,voice:true,tailSpeechFree:true,continuityFindings:[{ check:'props',frames:[143],reason:'The blue cup is stationary' },{ check:'continuity',frames:[0,72,143],reason:'Background diner eats at frame 72; same seat throughout' }] }
      },
      assemble:async(paths,out,target,clocks)=>{
        assert.equal(paths.length,3);assert.equal(target,432);assert.deepEqual(clocks.map(c=>c.keepFrames),[144,144,144])
        await writeFile(out,'master')
      },
    }
    const signal=new AbortController().signal
    assert.deepEqual(await produceNikoDirector(root,plan,signal,deps),{ completed:1,total:3 })
    const episode=(await readdir(root)).find(name=>/^[a-f0-9]{32}$/u.test(name))!
    const memory=JSON.parse(await readFile(join(root,episode,'shot-1-continuity-v1.json'),'utf8'))
    assert.equal(memory.observed.videoSha,hash('take-1'))
    assert.equal(memory.observed.lastKeptFrame,143)
    assert.equal(memory.exitEvidenceStatus,'observed-samples')
    assert.equal(memory.exitEvidence[0].reason,'The blue cup is stationary')
    assert.equal(memory.observedSamples[1].frames[1],72)
    assert.match(memory.observedSamples[1].reason,/Background diner/)
    assert.equal(memory.planned.current.action,'Aitana watches the tracks.')
    assert.match(memory.planned.future[0].action,/Braulio gets up/)
    assert.equal(memory.planned.future[0].status,'planned')
    assert.deepEqual(await produceNikoDirector(root,plan,signal,deps),{ completed:2,total:3 })
    const guideReviews=join(root,episode,'shot-2-opening-guide-v1.png.reviews')
    const reviewFiles=await readdir(guideReviews)
    assert.ok(reviewFiles.includes(hash('guide-review-2')+'.png'))
    const guideEvidence=JSON.parse(await readFile(join(guideReviews,reviewFiles.find(name=>name.endsWith('.json'))!),'utf8'))
    assert.equal(guideEvidence.reason,'Cup was cropped out.')
    assert.equal(guideEvidence.status,'unclear')
    assert.ok(guideEvidence.promptLength>0)
    if(unfinished)await assert.rejects(produceNikoDirector(root,plan,signal,deps),/defecto confirmado/u)
    else assert.ok((await produceNikoDirector(root,plan,signal,deps)).master)
    assert.deepEqual(draws,[1,2,3]);assert.deepEqual(verified,[1,2,3]);assert.deepEqual(renders,unfinished?[1,2,3,3]:[1,2,3])
    const originalFinal=unfinished?{ master:undefined }:await produceNikoDirector(root,plan,signal,deps)
    const originalBytes=originalFinal.master?await readFile(originalFinal.master):undefined
    const repairedRender:string[]=[]
    const repairedReviews:string[]=[]
    if(!unfinished){
      let guideRequested=false
      await assert.rejects(repairNikoLastIndependent(root,plan,{ ordinal:3,direction:'No saved repair exists.',resumeOnly:true },signal,{
        ...deps,prepareOpeningGuide:async()=>{guideRequested=true;throw Error('unexpected new image')},
      }),/reparacion guardada/u)
      assert.equal(guideRequested,false)
    }
    const rejectedGuide=Buffer.from('rejected-guide')
    const repaired=await repairNikoLastIndependent(root,plan,{ ordinal:3,direction:'Keep the same axis and wardrobe.',replacementScene:'Aitana and Vidal sit facing each other in a fixed medium shot.' },signal,{
      ...deps,drawGroup:async()=>{throw Error('no drawing original references')},
      drawScene:async()=>{throw Error('no drawing original references')},
      resolveSpeaker:async()=>{throw Error('no re-resolving original')},
      prepareOpeningGuide:async (input)=>{
        await input.onCandidate?.({ png:rejectedGuide,stage:'prior-crop',status:'unclear',reason:'Hands hidden.' })
        await input.onCandidate?.({ png:Buffer.from('guide-3'),stage:'reference-edit',status:'match' })
        return Buffer.from('guide-3')
      },
      render:async (input)=>{
        repairedRender.push(input.shotId)
        if(unfinished){
          assert.match(input.prompt,/They speak\./)
          assert.match(input.prompt,/Wrong camera/)
          assert.doesNotMatch(input.prompt,/Aitana and Vidal sit facing each other/)
        }else{
          assert.match(input.prompt,/Aitana and Vidal sit facing each other/)
          assert.doesNotMatch(input.prompt,/They speak\./)
        }
        assert.match(input.prompt,/<Picture 1>.*approved opening composition/)
        assert.match(input.prompt,/Aitana, Vidal/)
        assert.equal(input.predecessor,undefined)
        assert.equal(input.openingGuide?.toString(),'guide-3')
        assert.equal(input.group.toString(),'guide-3')
        await mkdir(input.attemptRoot,{ recursive:true });const dir=join(input.attemptRoot,input.attemptId);await mkdir(dir)
        const v=join(dir,'take.mp4'),l=join(dir,'sidecar.safetensors'),vb=Buffer.from('repaired-three'),lb=Buffer.from('repaired-av')
        await writeFile(v,vb);await writeFile(l,lb)
        return { attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
          graphSha:hash('graph'),modelSha:pin.checkpointSha,runtimeSha:pin.workerSha,previousAcceptedLatentSha:null,
          status:'candidate',video:{ path:v,sha:hash(vb),bytes:vb.length },latent:{ path:l,sha:hash(lb),bytes:lb.length,format:'niko-h3-av-safetensors' },
          fps:24,rawFrames:158,trimHeadFrames:0,trimTailFrames:0,deliveredFrames:158,
          audioSampleRate:32000,audioSamples:Math.round(158*32000/24) }
      },
      verify:async (input)=>{
        assert.equal(input.prior?.sha,hash('take-2'));assert.equal(input.timeline.ordinal,3)
        return { picture:true,voice:true,tailSpeechFree:true,continuityFindings:[{ check:'props',frames:[143],reason:'The blue cup is stationary' },{ check:'continuity',frames:[0,72,143],reason:'Background diner eats at frame 72; same seat throughout' }] }
      },
      assemble:async(paths,out,target,clocks)=>{
        assert.deepEqual(await Promise.all(paths.map(async p=>(await readFile(p)).toString())),['take-1','take-2','repaired-three'])
        assert.equal(target,432);assert.equal(clocks.length,3);await writeFile(out,'repair-master')
      },
      reviewAssembledAudio:async(master,target,clocks)=>{assert.equal(await readFile(master,'utf8'),'repair-master');assert.equal(target,432);assert.equal(clocks.length,3);repairedReviews.push('audio');return undefined},
      reviewAssembledVisual:async(master,target,clocks,refs)=>{assert.equal(await readFile(master,'utf8'),'repair-master');assert.equal(target,432);assert.equal(clocks.length,3);assert.equal(refs.at(-1)?.png.toString(),'guide-3');repairedReviews.push('visual');return { status:'consistent-samples',boundaries:[],reason:'' }
      },
    })
    assert.deepEqual(repairedRender,['shot-1'])
    assert.deepEqual(repairedReviews,['audio','visual'])
    const repairFolder=(await readdir(root)).find(n=>n.startsWith('repair-v1-'))!
    const reviewFolder=join(root,repairFolder,'guide-review-v1')
    const reports=await Promise.all((await readdir(reviewFolder)).filter(n=>n.endsWith('.json')).map(async n=>JSON.parse(await readFile(join(reviewFolder,n),'utf8'))))
    assert.equal(reports.length,2)
    const rejected=reports.find(r=>r.status==='unclear')
    assert.equal(rejected.reason,'Hands hidden.')
    assert.deepEqual(await readFile(join(reviewFolder,rejected.sha+'.png')),rejectedGuide)
    assert.notEqual(repaired.master,originalFinal.master)
    if(originalFinal.master)assert.deepEqual(await readFile(originalFinal.master),originalBytes)
    assert.equal(await readFile(repaired.master!,'utf8'),'repair-master')
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('mid-plan repair re-renders one shot in place, conserves the accepted prefix and resumes pending shots',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-repair-mid-'))
  const hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex')
  try{
    const pin={ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:hash('model'),graphSha:hash('graph'),workerSha:hash('worker') }
    const renders:number[]=[],seeds:number[]=[],prompts:string[]=[]
    const assemblies:{ paths:string[];target:number;clocks:{ deliveredFrames:number;keepFrames:number;continuation:boolean }[] }[]=[]
    let phase:'fail'|'repair'='fail'
    const deps:NikoProductionDeps={
      pin,drawGroup:async()=>{throw Error('Legacy draw must not run with cuts.')},
      lease:async<T>(fn:()=>Promise<T>)=>fn(),
      drawScene:async input=>Buffer.from('group-'+input.ordinal),
      verifyAnchor:async()=>({ status:'match' }),
      resolveSpeaker:async name=>Buffer.from('portrait-'+name),
      prepareOpeningGuide:async input=>Buffer.from('guide-'+input.ordinal),
      render:async (input)=>{
        const ordinal=Number(input.shotId.split('-')[1]);renders.push(ordinal);seeds.push(input.seed);prompts.push(input.prompt)
        assert.equal(input.group.toString(),'group-'+ordinal)
        assert.equal(input.openingGuide?.toString(),ordinal===1?undefined:'guide-'+ordinal)
        await mkdir(input.attemptRoot,{ recursive:true });const dir=join(input.attemptRoot,input.attemptId);await mkdir(dir)
        const v=join(dir,'take.mp4'),l=join(dir,'sidecar.safetensors')
        const vb=Buffer.from(phase==='repair'&&ordinal===2?'take-2-repaired':'take-'+ordinal),lb=Buffer.from('av-'+ordinal)
        await writeFile(v,vb);await writeFile(l,lb)
        return { attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
          graphSha:hash('graph'),modelSha:pin.checkpointSha,runtimeSha:pin.workerSha,previousAcceptedLatentSha:null,
          status:'candidate',video:{ path:v,sha:hash(vb),bytes:vb.length },latent:{ path:l,sha:hash(lb),bytes:lb.length,format:'niko-h3-av-safetensors' },
          fps:24,rawFrames:158,trimHeadFrames:0,trimTailFrames:0,deliveredFrames:158,
          audioSampleRate:32000,audioSamples:Math.round(158*32000/24) }
      },
      verify:async (input)=>{
        if(phase==='fail'&&input.timeline.ordinal===2)
          return { picture:false,voice:true,tailSpeechFree:true,confirmedMismatch:true,reason:'Wrong coat color on Braulio.' }
        return { picture:true,voice:true,tailSpeechFree:true,continuityFindings:[{ check:'props',frames:[143],reason:'The blue cup is stationary' }] }
      },
      assemble:async(paths,out,target,clocks)=>{
        assemblies.push({ paths:[...paths],target,
          clocks:clocks.map(c=>({ deliveredFrames:c.deliveredFrames,keepFrames:c.keepFrames,continuation:c.continuation })) })
        await writeFile(out,'master-midplan')
      },
    }
    const signal=new AbortController().signal
    const first=await produceNikoDirector(root,plan,signal,deps)
    assert.equal(first.completed,1);assert.equal(first.total,3)
    await assert.rejects(produceNikoDirector(root,plan,signal,deps),/defecto confirmado/u)
    assert.deepEqual(renders,[1,2,2]);assert.deepEqual(seeds,[42,42,43])
    const episode=(await readdir(root)).find(name=>/^[a-f0-9]{32}$/u.test(name))!
    const folder=join(root,episode)
    const shot1Pointer=await readFile(join(folder,'shot-1.json'))
    const shot2Pointer=await readFile(join(folder,'shot-2.json'))
    const guide2=await readFile(join(folder,'shot-2-opening-guide-v1.png'))
    phase='repair'
    const direction='Keep the same coat color and camera axis as shot 1.'
    const repaired=await repairNikoShot(root,plan,{ ordinal:2,direction },signal,deps)
    assert.ok(repaired.master);assert.equal(repaired.completed,3);assert.equal(repaired.total,3)
    assert.deepEqual(renders,[1,2,2,2,3]);assert.deepEqual(seeds,[42,42,43,44,42])
    assert.ok(prompts.some(prompt=>prompt.includes('Editorial repair: '+direction)))
    assert.equal(await readFile(repaired.master!,'utf8'),'master-midplan')
    assert.equal(assemblies.length,1)
    const assembly=assemblies[0];assert.ok(assembly)
    assert.equal(assembly.target,432)
    assert.deepEqual(assembly.clocks.map(c=>c.keepFrames),[144,144,144])
    assert.deepEqual(assembly.clocks.map(c=>c.deliveredFrames),[158,158,158])
    assert.deepEqual(assembly.clocks.map(c=>c.continuation),[false,false,false])
    const takes=await Promise.all(assembly.paths.map(async path=>await readFile(path,'utf8')))
    assert.deepEqual(takes,['take-1','take-2-repaired','take-3'])
    assert.deepEqual(await readFile(join(folder,'shot-1.json')),shot1Pointer)
    assert.deepEqual(await readFile(join(folder,'shot-2.json')),shot2Pointer)
    assert.deepEqual(await readFile(join(folder,'shot-2-opening-guide-v1.png')),guide2)
    const entries=await readdir(folder)
    const lineage=entries.find(name=>/^shot-2-repair-[a-f0-9]{16}\.json$/u.test(name))
    assert.ok(lineage)
    const repairPointer=JSON.parse(await readFile(join(folder,lineage!),'utf8')) as { attemptId:string }
    assert.match(repairPointer.attemptId,/^[a-f0-9-]{36}$/u)
    assert.ok(entries.some(name=>/^shot-2-repair-[a-f0-9]{16}-opening-guide-v1\.png$/u.test(name)))
    const registry=JSON.parse(await readFile(join(folder,'shot-repair-v1.json'),'utf8')) as
      { repairs:Record<string,{ status:string;findings:string[];originalScene:string;acceptedAttemptId?:string }> }
    assert.equal(registry.repairs['2']?.status,'accepted')
    assert.equal(registry.repairs['2']?.findings.length,2)
    assert.equal(registry.repairs['2']?.acceptedAttemptId,repairPointer.attemptId)
    assert.ok(registry.repairs['2']?.originalScene.includes('Braulio gets up.'))
    const again=await produceNikoDirector(root,plan,signal,deps)
    assert.equal(again.master,repaired.master)
    assert.deepEqual(renders,[1,2,2,2,3]);assert.equal(assemblies.length,1)
    const tampered=JSON.parse(await readFile(join(folder,'shot-repair-v1.json'),'utf8')) as
      { repairs:Record<string,{ revision:string }> }
    tampered.repairs['2']!.revision='0'.repeat(64)
    await writeFile(join(folder,'shot-repair-v1.json'),JSON.stringify(tampered))
    await assert.rejects(produceNikoDirector(root,plan,signal,deps),/otra revisión/u)
    assert.deepEqual(renders,[1,2,2,2,3])
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('mid-plan repair validates its inputs before touching any saved production',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-repair-bound-'))
  const empty={} as unknown as NikoProductionDeps
  const signal=new AbortController().signal
  try{
    await assert.rejects(repairNikoShot(root,plan,{ ordinal:0,direction:'Keep the coat.' },signal,empty),/fuera del plan/u)
    await assert.rejects(repairNikoShot(root,plan,{ ordinal:4,direction:'Keep the coat.' },signal,empty),/fuera del plan/u)
    await assert.rejects(repairNikoShot(root,plan,{ ordinal:2,direction:'   ' },signal,empty),/Dirección de reparación inválida/u)
    await assert.rejects(repairNikoShot(root,plan,{ ordinal:2,direction:'Keep the coat.',replacementScene:'[cast: Aitana] bad' },signal,empty),/inválida/u)
    await assert.rejects(repairNikoShot(root,plan,{ ordinal:2,direction:'Keep the coat.' },signal,empty),/producción guardada/u)
    const continuous={ ...plan,scenes:['[cast: Aitana] Aitana watches the tracks.','[cast: Aitana] Aitana sits down slowly.','[cast: Aitana] Aitana closes her eyes.'] }
    await assert.rejects(repairNikoShot(root,continuous,{ ordinal:2,direction:'Keep the coat.' },signal,empty),/cortes independientes/u)
    assert.equal((await readdir(root)).length,0)
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('first-shot failure repairs in place with a fresh lineage and no opening guide',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-repair-first-'))
  const hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex')
  try{
    const pin={ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:hash('model'),graphSha:hash('graph'),workerSha:hash('worker') }
    const renders:number[]=[],seeds:number[]=[]
    let phase:'fail'|'repair'='fail'
    const deps:NikoProductionDeps={
      pin,drawGroup:async()=>{throw Error('Legacy draw must not run with cuts.')},
      lease:async<T>(fn:()=>Promise<T>)=>fn(),
      drawScene:async input=>Buffer.from('group-'+input.ordinal),
      verifyAnchor:async()=>({ status:'match' }),
      resolveSpeaker:async name=>Buffer.from('portrait-'+name),
      prepareOpeningGuide:async input=>Buffer.from('guide-'+input.ordinal),
      render:async (input)=>{
        const ordinal=Number(input.shotId.split('-')[1]);renders.push(ordinal);seeds.push(input.seed)
        assert.equal(input.group.toString(),'group-'+ordinal)
        assert.equal(input.openingGuide?.toString(),ordinal===1?undefined:'guide-'+ordinal)
        await mkdir(input.attemptRoot,{ recursive:true });const dir=join(input.attemptRoot,input.attemptId);await mkdir(dir)
        const v=join(dir,'take.mp4'),l=join(dir,'sidecar.safetensors'),vb=Buffer.from('take-'+ordinal),lb=Buffer.from('av-'+ordinal)
        await writeFile(v,vb);await writeFile(l,lb)
        return { attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
          graphSha:hash('graph'),modelSha:pin.checkpointSha,runtimeSha:pin.workerSha,previousAcceptedLatentSha:null,
          status:'candidate',video:{ path:v,sha:hash(vb),bytes:vb.length },latent:{ path:l,sha:hash(lb),bytes:lb.length,format:'niko-h3-av-safetensors' },
          fps:24,rawFrames:158,trimHeadFrames:0,trimTailFrames:0,deliveredFrames:158,
          audioSampleRate:32000,audioSamples:Math.round(158*32000/24) }
      },
      verify:async (input)=>{
        if(phase==='fail'&&input.timeline.ordinal===1)
          return { picture:false,voice:true,tailSpeechFree:true,confirmedMismatch:true,reason:'Missing railway platform anchor.' }
        return { picture:true,voice:true,tailSpeechFree:true,continuityFindings:[{ check:'props',frames:[143],reason:'The blue cup is stationary' }] }
      },
      assemble:async(paths,out)=>{assert.equal(paths.length,3);await writeFile(out,'master-firstplan')},
    }
    const signal=new AbortController().signal
    await assert.rejects(produceNikoDirector(root,plan,signal,deps),/defecto confirmado/u)
    assert.deepEqual(renders,[1,1]);assert.deepEqual(seeds,[42,43])
    phase='repair'
    const repaired=await repairNikoShot(root,plan,{ ordinal:1,direction:'Restore the platform anchor exactly as shot 1 opens.' },signal,deps)
    assert.ok(repaired.master);assert.equal(repaired.completed,3)
    assert.deepEqual(renders,[1,1,1,2,3]);assert.deepEqual(seeds,[42,43,44,42,42])
    const episode=(await readdir(root)).find(name=>/^[a-f0-9]{32}$/u.test(name))!
    const folder=join(root,episode)
    const entries=await readdir(folder)
    assert.ok(entries.some(name=>/^shot-1-repair-[a-f0-9]{16}\.json$/u.test(name)))
    const registry=JSON.parse(await readFile(join(folder,'shot-repair-v1.json'),'utf8')) as
      { repairs:Record<string,{ status:string;findings:string[] }> }
    assert.equal(registry.repairs['1']?.status,'accepted')
    assert.equal(registry.repairs['1']?.findings.length,2)
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('scope a visual correction before rendering, and preserve uncertainty',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-anchor-'))
  try{
    let draw=0,verify=0,render=0
    const deps:NikoProductionDeps={
      pin:{ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:'a'.repeat(64),graphSha:'b'.repeat(64),workerSha:'c'.repeat(64) },
      drawGroup:async()=>Buffer.from('legacy'),
      drawScene:async()=>Buffer.from('anchor-'+(++draw)),
      lease:async fn=>fn(),
      verifyAnchor:async()=>({ status:++verify===1?'mismatch':'unclear',reason:'Prop not certified' }),
      resolveSpeaker:async name=>Buffer.from(name),
      render:async()=>{render++;throw Error('Must not render unverified image')},
      verify:async()=>({ picture:false,voice:false,tailSpeechFree:false }),
      assemble:async()=>{},
    }
    await assert.rejects(produceNikoDirector(root,plan,new AbortController().signal,deps),/no certificado/u)
    assert.equal(draw,2);assert.equal(render,0)
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('independent cuts require only the real retained audio margin, not a latent overlap',()=>{
  const spokenEnd=6.2
  assert.ok(nikoSpeechDeadline(158,0,false)>spokenEnd)
  assert.ok(nikoSpeechDeadline(158,0,true)<spokenEnd)
  assert.ok(nikoSpeechDeadline(158,14,false)<spokenEnd)
})

test('detects natural-language cuts instead of silently treating them as latent continuations',()=>{
  const natural={ ...plan,scenes:['Renata waits by the tracks.','Cut to Damián on a bench.','Corte a Solís en la oficina.'] }
  assert.throws(()=>compileNikoTimeline(natural),/indica \[cast:/u)
})

test('a slow camera move does not imply a slow speaking voice',()=>{
  const basic={ ...plan,durationSeconds:6,scenes:['Camera slowly pushes toward Renata. [speaker: Renata] She speaks calmly.'],
    dialogue:['El tren de las once llegó vacío y nadie bajó.'],
    speakerVoices:[{ speaker:'Renata',voice:'A calm adult woman Spanish voice' }] }
  assert.doesNotThrow(()=>compileNikoTimeline(basic))
  assert.throws(()=>compileNikoTimeline({ ...basic,speakerVoices:[{ speaker:'Renata',voice:'A slow whisper' }] }),/Replanifica/u)
})

test('late verified full dialogue can preserve prefix and replace only following latent join with independent cut',async()=>{
  const { adaptNikoLateOverlap }=await import('../src/local-h3-niko-timeline.ts')
  const continuous={ ...plan,scenes:['Aitana waits.','Aitana speaks. [speaker: Aitana] Hola.','Aitana walks.'],dialogue:['','Hola.',''] }
  const baseline=compileNikoTimeline(continuous)
  const adapted=adaptNikoLateOverlap(continuous,baseline,2,{ start:1.25,end:5.12 })
  assert.ok(adapted)
  assert.deepEqual(adapted.shots.map(s=>s.deliveredFrames),[158,136,158])
  assert.deepEqual(adapted.shots.map(s=>s.keepFrames),[158,136,140])
  assert.deepEqual(adapted.shots.map(s=>s.continuation),[false,true,false])
  assert.deepEqual(adapted.shots.map(s=>s.baseOrdinal),[1,1,1])
  assert.equal(adapted.targetFrames,434)
  assert.ok(adapted.finishWarning)
  assert.equal(adaptNikoLateOverlap(continuous,baseline,2,{ start:1.25,end:5.64 }),undefined)
  assert.equal(adaptNikoLateOverlap(continuous,baseline,2,{ start:1.25,end:4.2 }),undefined)
  assert.equal(adaptNikoLateOverlap(continuous,baseline,3,{ start:1.25,end:5.12 }),undefined)
})

test('a verified final line may retain existing frames to avoid cutting words',()=>{
  const plan={ workspace:'x',imagePrompt:'Mira opens a book',videoPrompt:'Mira opens a book',scenes:['Mira opens a book [speaker: Mira] Qué extraño.'],dialogue:['Qué extraño'],durationSeconds:6,
    nativeAudio:{ language:'Spanish',voice:'young female',soundscape:'library',music:'N/A' } }
  const timeline=compileNikoTimeline(plan)
  assert.equal(timeline.targetFrames,144)
  const extended=adaptNikoLateTail(plan,timeline,1,{ start:3.78,end:6.22 })
  assert.equal(extended?.targetFrames,152)
  assert.equal(extended?.shots[0]?.keepFrames,152)
  assert.match(extended?.finishWarning??'',/6\.333/u)
  assert.equal(adaptNikoLateTail(plan,timeline,1,{ start:3.78,end:6.6 }),undefined)
  assert.equal(adaptNikoLateTail(plan,timeline,1,{ start:3.78,end:5.5 }),undefined)
})

test('rejects missing literal dialogue and unmarked reverse camera cuts before rendering',()=>{
  const conversational={ ...plan,durationSeconds:12,scenes:['Maya [speaker: Maya] greets Leo.',
    'Same conversation, now from a reverse over-the-shoulder angle: [speaker: Leo] answers.'] }
  const { dialogue: _omittedDialogue,...withoutDialogue }=conversational
  assert.throws(()=>compileNikoTimeline(withoutDialogue),/frase literal/u)
  assert.throws(()=>compileNikoTimeline({ ...conversational,dialogue:['Hola.','Qué gusto.'] }),/corte/u)
  assert.throws(()=>compileNikoTimeline({ ...conversational,scenes:['Maya [speaker: Maya] speaks. Leo begins to answer as the shot ends.',
    '[speaker: Leo] answers.'],dialogue:['Hola.','Qué gusto.'],
  speakerVoices:[{ speaker:'Maya',voice:'Woman' },{ speaker:'Leo',voice:'Man' }] }),/otra voz/u)
  assert.doesNotThrow(()=>compileNikoTimeline({ ...conversational,scenes:[
    '[cast: Maya, Leo] Maya [speaker: Maya] greets Leo.',
    '[cut] [cast: Leo] [anchor: Leo holds his cup facing Maya.] [speaker: Leo] answers.' ],
  dialogue:['Hola.','Qué gusto.'] }))
})

test('upgrades unfinished cut identity crops without trusting old bad crops or replacing an approved base',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  const root=await mkdtemp(join(tmpdir(),'phoenix-anchor-migration-'))
  const hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex')
  try{
    const two={ ...plan,durationSeconds:12,scenes:['[cast: Aitana] Aitana waits.',
      '[cut] [cast: Aitana] [anchor: Aitana sits by the window.] She looks outside.'],dialogue:['',''] }
    const timeline=compileNikoTimeline(two)
    const oldCrop=join(root,'anchor-1-actor-'+hash('aitana').slice(0,16)+'.png')
    const first=Buffer.from('old-good-group')
    await writeFile(join(root,'anchor-1.png'),first)
    await writeFile(oldCrop,'bogus background')
    await writeFile(join(root,'anchor-2.png'),'old wrong identity')
    const draws:number[]=[],crops:string[]=[]
    const deps={
      drawGroup:async()=>{throw Error('No legacy draw')},
      drawScene:async(input: { ordinal:number;prompt:string;references:readonly { name:string;png:Buffer }[] })=>{
        draws.push(input.ordinal)
        assert.equal(input.references[0]?.png.toString(),'valid-portrait')
        assert.match(input.prompt,/female traveler/u)
        return Buffer.from('corrected-anchor')
      },
      verifyAnchor:async()=>({ status:'match' as const }),
      lease:async<T>(fn:()=>Promise<T>)=>fn(),
      resolveSpeaker:async(_name:string,group:Buffer)=>{crops.push(group.toString());return Buffer.from('valid-portrait')},
    }
    const signal=new AbortController().signal
    const result=await prepareNikoAnchors(root,two,timeline,deps,signal)
    assert.equal(result.get(1)?.png.toString(),'old-good-group')
    assert.equal(result.get(1)?.identityPolicy,2)
    assert.equal(result.get(2)?.png.toString(),'corrected-anchor')
    assert.deepEqual(draws,[2])
    assert.equal(await readFile(oldCrop,'utf8'),'bogus background')
    await writeFile(join(root,'shot-1.json'),'{"attemptId":"active"}')
    await prepareNikoAnchors(root,two,timeline,deps,signal)
    assert.deepEqual(draws,[2]);assert.equal(crops.length,2)
  }finally{await rm(root,{ recursive:true,force:true })}
})
test('binds independent reference roles to actual image sockets without blending identities',async()=>{
  const { nikoReferenceDirective }=await import('../src/local-h3-niko-production.ts')
  const spoken=nikoReferenceDirective(['Lucía','Marco'],'Lucía')
  assert.match(spoken,/<Picture 1>.*opening composition/u)
  assert.match(spoken,/<Subject 1> is Lucía.*<Picture 2>/u)
  assert.match(spoken,/identity remains distinct/u)
  assert.doesNotMatch(nikoReferenceDirective(['Marco']),/<Picture 2>/u)
})

test('a stable same-location single-character cut tries exact approved pixels before drawing a new image',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  const root=await mkdtemp(join(tmpdir(),'phoenix-reframe-'))
  try{
    const two={ ...plan,durationSeconds:12,scenes:['[cast: Aitana] Aitana sits.',
      '[cut] [cast: Aitana] [anchor: Medium single shot of Aitana at the same table.] She looks up.'],dialogue:['',''] }
    const timeline=compileNikoTimeline(two)
    let draws=0,reframes=0
    const deps={
      drawGroup:async()=>{throw Error('Legacy draw not allowed')},
      drawScene:async()=>{draws++;return Buffer.from('approved-group')},
      reframeScene:async(input:{ group:Buffer;portrait:Buffer;ordinal:number;prompt:string })=>{
        reframes++;assert.equal(input.group.toString(),'approved-group')
        assert.equal(input.portrait.toString(),'approved-portrait')
        assert.equal(input.ordinal,2)
        return Buffer.from('real-reframed-pixels')
      },
      verifyAnchor:async()=>({ status:'match' as const }),
      lease:async<T>(fn:()=>Promise<T>)=>fn(),
      resolveSpeaker:async()=>Buffer.from('approved-portrait'),
    }
    const signal=new AbortController().signal
    const result=await prepareNikoAnchors(root,two,timeline,deps,signal)
    assert.equal(result.get(2)?.png.toString(),'real-reframed-pixels')
    assert.equal(draws,1);assert.equal(reframes,1)
    await writeFile(join(root,'shot-1.json'),'{"attemptId":"active"}')
    await prepareNikoAnchors(root,two,timeline,deps,signal)
    assert.equal(draws,1);assert.equal(reframes,1)
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('an uncertified crop recovers by editing the exact approved source once, and never accepts an unverified guide',async()=>{
  const module=await import('../src/local-h3-niko-anchors.ts')
  const original=Buffer.from('approved reference')
  const edited=Buffer.from('edited reference')
  const verified=Buffer.from('verified landscape')
  const calls:unknown[]=[]
  const request={ group:original,prompt:'Marco is seated at the same table; cup stays on the table.',ordinal:2 }
  const draw=async(input:unknown)=>{calls.push(input);return edited}
  const lease=async<T>(fn:()=>Promise<T>)=>fn()
  const recover=module.recoverH3OpeningGuide
  assert.equal(typeof recover,'function')
  assert.equal(await recover(request,draw,lease,async b=>b===edited?verified:undefined),verified)
  assert.deepEqual((calls[0] as { references:unknown }).references,[{ name:'Approved scene',png:original }])
  assert.equal(calls.length,1)
  assert.equal((calls[0] as { width:number }).width,1536)
  assert.equal((calls[0] as { height:number }).height,1024)
  assert.equal(await recover(request,draw,lease,async()=>undefined),undefined)
  assert.equal(calls.length,2)
  const previousFrame=Buffer.from('actual prior final frame')
  assert.equal(await recover({ ...request,previousFrame },draw,lease,async()=>verified),verified)
  assert.deepEqual((calls[2] as { references:unknown }).references,[{ name:'Previous retained frame',png:previousFrame }])
  assert.match((calls[2] as { prompt:string }).prompt,/eyeline/)
  const subjectContext=Buffer.from('subject and actual table')
  assert.equal(await recover({ ...request,previousFrame,subjectContext },draw,lease,async()=>verified),verified)
  assert.deepEqual((calls[3] as { references:unknown }).references,[{ name:'Previous retained subject context',png:subjectContext }])
  assert.equal(await recover({ ...request,previousFrame,singleSubject:true },draw,lease,async()=>verified),verified)
  assert.deepEqual((calls[4] as { references:unknown }).references,[{ name:'Previous retained frame',png:previousFrame }])
})


test('isolates a proven single subject while carrying the full-height physical context into an edit',async()=>{
  const { h3SubjectContextRect }=await import('../src/local-h3-niko-anchors.ts')
  const right=h3SubjectContextRect(864,480,{ left:520,top:20,width:190,height:200 })
  assert.ok(right)
  assert.equal(right.top,0);assert.equal(right.height,480)
  assert.ok(right.left>=340);assert.ok(right.left+right.width<=864)
  assert.ok(right.left<=520&&right.left+right.width>=710)
  const left=h3SubjectContextRect(864,480,{ left:70,top:20,width:190,height:200 })
  assert.ok(left&&left.left===0&&left.height===480)
  assert.equal(h3SubjectContextRect(864,480,{ left:-1,top:0,width:100,height:200 }),undefined)
})


test('reference edit corrects the evidenced local defect once rather than redrawing the entire composition',async()=>{
  const { recoverH3OpeningGuide }=await import('../src/local-h3-niko-anchors.ts')
  const original=Buffer.from('original'),first=Buffer.from('correct cast but hands are holding cup'),second=Buffer.from('correct hands')
  const calls:Array<{ references:readonly { name:string;png:Buffer }[];prompt:string }>=[]
  const result=await recoverH3OpeningGuide({ group:original,prompt:'Actor seated; hands rest beside cup.',ordinal:2 },
    async (input)=>{calls.push(input);return calls.length===1?first:second},async fn=>fn(),
    async candidate=>candidate===second?candidate:undefined,
    ()=>({ png:first,reason:'Hands are touching cup, instead of resting on the table.' }))
  assert.equal(result,second);assert.equal(calls.length,2)
  assert.equal(calls[1]?.references[0]?.png,first)
  assert.match(calls[1]?.prompt??'',/Hands are touching cup/)
})

test('two explicit four-second editorial cuts retain exact 96 frames each without latent overlap',()=>{
  const short={ ...plan,durationSeconds:8,scenes:plan.scenes.slice(0,2),dialogue:['',''] }
  const t=compileNikoTimeline(short)
  assert.equal(t.targetFrames,192)
  assert.deepEqual(t.shots.map(s=>s.keepFrames),[96,96])
  assert.deepEqual(t.shots.map(s=>s.continuation),[false,false])
  assert.throws(()=>compileNikoTimeline({ ...short,scenes:['Aitana waits.','Aitana walks.'] }),/replanificar/u)
})
test('short editorial prompt completes the action before the retained endpoint',()=>{
  const prompt=buildNikoShotPrompt({ ...plan,scenes:['Aitana turns.'],dialogue:[''],durationSeconds:4 },1,'Aitana turns.','',undefined,undefined,{
    cast:['Aitana'],speakerReference:false,continuation:false,deliveredFrames:158,keepFrames:96,followingContinuation:false,
  })
  assert.match(prompt,/Complete the planned action before 4\.00s/)
  assert.match(prompt,/Hold the final physical state through the remaining generated tail/)
})

test('publishes each saved reference immediately even when a later anchor cannot be verified',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-early-preview-'))
  const hash=(v:string)=>createHash('sha256').update(v).digest('hex')
  try{
    const trace:string[]=[]
    const two={ ...plan,durationSeconds:8,scenes:['[cast: Aitana] Aitana looks around.',
      '[cut] [cast: Aitana] [anchor: Aitana looks at a table.] Aitana looks down.'],dialogue:['',''] }
    const deps:NikoProductionDeps={
      pin:{ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:hash('model'),graphSha:hash('graph'),workerSha:hash('worker') },
      drawGroup:async()=>{throw Error('unexpected legacy image')},
      drawScene:async({ ordinal })=>{trace.push('draw-'+ordinal);return Buffer.from('image-'+ordinal)},
      verifyAnchor:async({ ordinal })=>{trace.push('verify-'+String(ordinal));return { status:ordinal===1?'match':'unclear',reason:'encuadre incierto' }},
      resolveSpeaker:async()=>Buffer.from('portrait'),
      lease:async<T>(fn:()=>Promise<T>)=>fn(),
      render:async()=>{throw Error('must not render without verified anchors')},
      verify:async()=>{throw Error('must not review video')},
      assemble:async()=>{throw Error('must not assemble')},
      preview:async(item)=>{if(item.kind==='reference')trace.push('preview-'+item.data.toString())},
    }
    await assert.rejects(produceNikoDirector(root,two,new AbortController().signal,deps),/Referencia conservada/u)
    assert.deepEqual(trace,['draw-1','preview-image-1','verify-1','draw-2','preview-image-2','verify-2','verify-2'])
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('preflight adds a missing speaker marker only for a uniquely declared visible voice with an explicit speech action',()=>{
  const two={ ...plan,durationSeconds:8,scenes:['[cast: Aitana] Aitana waits. [speaker: Aitana] She speaks.',
    '[cut] [cast: Aitana] [anchor: Aitana stands beside the desk.] Aitana leans closer and whispers, then watches the desk.'],
  dialogue:['Hola.','Qué extraño.'],speakerVoices:[{ speaker:'Aitana',voice:'Young woman speaking Spanish' }] }
  const timeline=compileNikoTimeline(two)
  assert.match(timeline.shots[1]?.scene??'',/\[speaker: Aitana\]/u)
  assert.deepEqual(timeline.shots.map(s=>s.keepFrames),[96,96])
  assert.throws(()=>compileNikoTimeline({ ...two,scenes:[two.scenes[0]!,
    '[cut] [cast: Aitana, Leo] [anchor: Aitana stands beside Leo.] Leo whispers.'] }),/hablante/u)
  assert.throws(()=>compileNikoTimeline({ ...two,scenes:[two.scenes[0]!,
    '[cut] [cast: Aitana] [anchor: Aitana stands beside the desk.] Aitana listens to a voice over the radio.'] }),/hablante/u)
})

test('NG editorial clock supports three exact four-second cuts without relaxing legacy worker constraints',()=>{
  const next=compileNikoTimeline({ ...plan,durationSeconds:12 },{ exactEditorialFrames:96 })
  assert.deepEqual(next.shots.map(s=>s.keepFrames),[96,96,96])
  assert.equal(next.targetFrames,288)
  assert.throws(()=>compileNikoTimeline({ ...plan,durationSeconds:11 },{ exactEditorialFrames:96 }),/exactas/u)
  assert.throws(()=>compileNikoTimeline({ ...plan,durationSeconds:12 }),/duración/u)
})
test('Both legacy and NG retain two visible people across an independent cut',()=>{
  const two={ ...plan,durationSeconds:8,dialogue:['',''],scenes:[
    '[cast: Lucia, Tomas] Lucia lifts a paper bag. Tomas keeps stacking bread.',
    '[cut] [cast: Lucia, Tomas] [anchor: Lucia holds the bag, Tomas stands at the shelf.] Lucia walks toward the door while Tomas stacks bread.',
  ] }
  const legacy=compileNikoTimeline({ ...two,durationSeconds:12 })
  assert.deepEqual(legacy.shots[1]?.cast,['Lucia','Tomas'])
  assert.deepEqual(legacy.shots[1]?.returning,['Lucia','Tomas'])
  assert.equal(legacy.targetFrames,288)
  const result=compileNikoTimeline(two,{ exactEditorialFrames:96 })
  assert.deepEqual(result.shots[1]?.returning,['Lucia','Tomas'])
  assert.equal(result.targetFrames,192)
})


test('flexible natural ending preserves the complete last native clip without changing earlier cuts',()=>{
  const p={ ...plan,durationSeconds:18,retainedEventContract:true as const,naturalEnding:true as const }
  const natural=compileNikoTimeline(p)
  assert.deepEqual(natural.shots.map(s=>s.keepFrames),[144,144,158])
  assert.equal(natural.targetFrames,446)
  assert.match(natural.finishWarning??'',/cierre audiovisual nativo/)
})

test('reference retry uses the observed concrete defect without rewriting the approved scene contract',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  const root=await mkdtemp(join(tmpdir(),'phoenix-anchor-feedback-'))
  try{
    const two={ ...plan,durationSeconds:12,scenes:['[cast: Aitana] Aitana waits.',
      '[cut] [cast: Aitana] [anchor: Aitana holds the book in her left hand.] She opens it.'],dialogue:['',''] }
    const timeline=compileNikoTimeline(two)
    const requestPrompts:string[]=[],verificationPrompts:string[]=[]
    const defect='props: Actual book is in her right hand, not her left hand.'
    const deps={
      drawGroup:async()=>{throw Error('Legacy draw not allowed')},
      drawScene:async(input:{ ordinal:number;prompt:string;seed:number })=>{
        if(input.ordinal===2)requestPrompts.push(input.prompt)
        return Buffer.from('group-'+input.ordinal+'-'+input.seed)
      },
      verifyAnchor:async(input:{ ordinal:number;prompt:string;png:Buffer })=>{
        if(input.ordinal===2)verificationPrompts.push(input.prompt)
        return input.png.toString()==='group-2-42'?{ status:'mismatch' as const,reason:defect }:{ status:'match' as const }
      },
      lease:async<T>(fn:()=>Promise<T>)=>fn(),
      resolveSpeaker:async()=>Buffer.from('approved-portrait'),
    }
    const result=await prepareNikoAnchors(root,two,timeline,deps,new AbortController().signal)
    assert.equal(result.get(2)?.png.toString(),'group-2-43')
    assert.equal(requestPrompts.length,2)
    assert.ok(requestPrompts[1]?.includes(defect),'retry must receive the observed evidence')
    assert.equal(verificationPrompts[0],verificationPrompts[1],'verification must retain the original contract')
    assert.equal(result.get(1)?.png.toString(),'group-1-42')
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('a single actor opening edit and its corrective retry both receive the true previous physical prop state',async()=>{
  const { recoverH3OpeningGuide }=await import('../src/local-h3-niko-anchors.ts')
  const group=Buffer.from('composition with wrongly sealed envelope')
  const retained=Buffer.from('actual preceding frame with open creased sheet and book')
  const first=Buffer.from('wrong hands'),fixed=Buffer.from('correct state')
  const calls:Array<{ references:readonly { name:string;png:Buffer }[];continuityReference?:Buffer;prompt:string }>=[]
  const result=await recoverH3OpeningGuide({ group,prompt:'Same library, book left and unfolded creased paper right. New medium view.',ordinal:3,previousFrame:retained,singleSubject:true },
    async (input)=>{calls.push(input);return calls.length===1?first:fixed},async fn=>fn(),
    async candidate=>candidate===fixed?candidate:undefined,
    ()=>({ png:first,reason:'The sheet and book are swapped.' }))
  assert.equal(result,fixed)
  assert.deepEqual(calls[0]?.references,[{ name:'Previous retained frame',png:retained }])
  assert.equal(calls[0]?.continuityReference,undefined,'do not reproduce two reference panels in the output')
  assert.deepEqual(calls[1]?.references,[{ name:'Previous retained frame',png:retained }])
  assert.equal(calls[1]?.continuityReference,undefined)
  assert.match(calls[0]?.prompt??'',/physical state/)
  assert.match(calls[1]?.prompt??'',/physical state/)
})

test('two temporary identities from the first scene reach both image edit and verification for the next cut',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  const root=await mkdtemp(join(tmpdir(),'phoenix-two-actors-'))
  try{
    const p={ ...plan,durationSeconds:12,dialogue:['',''],scenes:[
      '[cast: Ana, Luis] Ana checks her watch; Luis waits.',
      '[cut] [cast: Ana, Luis] [anchor: Ana and Luis stand by the same door, new side angle.] Luis points toward the door while Ana listens.',
    ] }
    const timeline=compileNikoTimeline(p)
    const references:string[][]=[],verified:string[][]=[]
    const anchors=await prepareNikoAnchors(root,p,timeline,{
      drawGroup:async()=>{throw Error('not expected')},
      drawScene:async(input)=>{assert.equal(input.universalCast,undefined);assert.equal(input.pairedSceneReference?.toString(),input.ordinal===2?'group-1':undefined);references.push(input.references.map(r=>r.name+':'+r.png.toString()));return Buffer.from('group-'+input.ordinal)},
      verifyAnchor:async(input)=>{verified.push(input.references.map(r=>r.name));return { status:'match' }},
      lease:async fn=>fn(),resolveSpeaker:async(name,group)=>{assert.equal(group.toString(),'group-1','verified returning actors reuse their canonical first-shot portraits');return Buffer.from('crop-'+name)},
    },new AbortController().signal)
    assert.deepEqual(references,[[],['Ana:crop-Ana','Luis:crop-Luis']])
    assert.deepEqual(verified,[[],['Ana','Luis']])
    assert.deepEqual([...anchors.get(2)!.identities.keys()],['ana','luis'])
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('dual-actor visual review preserves both canonical identities, group, prior frame and speaker label within four images',async()=>{
  const { nikoVisualIdentityReferences }=await import('../src/local-h3-niko-anchors.ts')
  const group=Buffer.from('group'),priorFrame=Buffer.from('prior'),speakerPng=Buffer.from('current Luis crop')
  const identityRefs=[{ name:'Ana',png:Buffer.from('canonical Ana') },{ name:'Luis',png:Buffer.from('canonical Luis') }]
  const refs=nikoVisualIdentityReferences({ group,priorFrame,speaker:'Luis',speakerPng,identityRefs })
  assert.equal(refs.length,4)
  assert.equal(refs.find(r=>r.label==='Luis')?.png,identityRefs[1]!.png)
  assert.equal(refs.find(r=>r.label==='Identidad aprobada: Ana')?.png,identityRefs[0]!.png)
  assert.ok(refs.some(r=>r.png===group));assert.ok(refs.some(r=>r.png===priorFrame))
  assert.equal(nikoVisualIdentityReferences({ group,priorFrame,speaker:'Luis',speakerPng,identityRefs:[identityRefs[1]!] }).find(r=>r.label==='Luis')?.png,speakerPng)
})

test('opening guide uses only the observed instant and camera, not a pending action outcome',async()=>{
  const { buildNikoObservedOpeningPrompt }=await import('../src/local-h3-niko-production.ts')
  const bridge={ scene:'Camera cuts to a wider angle. Ana lowers both hands to her sides.',
    opening:'Ana faces Luis with hands at hip height.',completed:['Ana checked the watch.'],
    pending:['Ana lowers both hands to her sides.','Luis raises his hand and speaks.'],reason:'Observed state confirms the opening.' }
  const result=buildNikoObservedOpeningPrompt(bridge,{ scene:'Camera cuts to a wider angle. Ana lowers her hands.',cast:['Ana','Luis'] },
    'Both on the same platform, arms at sides.','Anime')
  assert.ok(result)
  assert.match(result.prompt,/hands at hip height/u)
  assert.match(result.prompt,/Camera cuts to a wider angle/u)
  assert.doesNotMatch(result.prompt,/lowers both hands|arms at sides|raises his hand|checked the watch/u)
  assert.doesNotMatch(result.editorialDirection,/lowers both hands|raises his hand/u)
  assert.equal(buildNikoObservedOpeningPrompt(bridge,{ scene:'Hours later, new location.',cast:['Ana'] },'Same style.','Anime'),undefined)
})

test('deferred same-scene opening carries real eye state without requiring the literal word same',async()=>{
  const { buildNikoObservedOpeningPrompt }=await import('../src/local-h3-niko-production.ts')
  const scene='Medium wide two-shot. The cat puffs his chest and speaks. Static camera; distant thunder under steady rain.'
  const bridge={ scene,opening:'The girl hugs her knees with eyes closed; the cat sits upright, and the blanket stays on the cushion.',
    completed:['The girl flinched.'],pending:['The cat puffs his chest and speaks.'],reason:'Observed retained predecessor.' }
  const anchor='Girl left hugging knees eyes wide, cat right stiff feigning calm, blanket folded on cushion, rain on window'
  const clock={ scene,cast:['Girl','Cat'],anchor }
  const result=buildNikoObservedOpeningPrompt(bridge,clock,anchor+' Anime. Still opening frame only.','Anime',true)
  assert.ok(result)
  assert.match(result.prompt,/eyes closed/u)
  assert.match(result.prompt,/Static camera/u)
  assert.doesNotMatch(result.prompt,/eyes wide|stiff feigning calm|puffs his chest/u)
  assert.equal(buildNikoObservedOpeningPrompt(bridge,{ ...clock,scene:'Hours later, new location.' },anchor,'Anime',true),undefined)
})
test('verified returning identities are reused even when the new opening is not a paired scene edit',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  const root=await mkdtemp(join(tmpdir(),'phoenix-canonical-returning-'))
  try{
    const p={ ...plan,durationSeconds:12,dialogue:['',''],scenes:[
      '[cast: Ana, Luis] Ana holds a cup; Luis watches.',
      '[cut] [cast: Ana, Luis] [anchor: Ana and Luis in the same workshop, new angle.] Ana puts the cup down.',
    ] }
    const timeline=compileNikoTimeline(p)
    const anchors=await prepareNikoAnchors(root,p,timeline,{
      drawGroup:async()=>{throw Error('not expected')},
      drawScene:async input=>Buffer.from('group-'+input.ordinal),
      verifyAnchor:async(input)=>{
        if(input.ordinal===2)assert.deepEqual(input.references.map(r=>r.name),['Ana','Luis'])
        return { status:'match' }
      },
      lease:async fn=>fn(),resolveSpeaker:async(name,group)=>{
        if(group.toString()!=='group-1')throw Error('approved identity must not depend on a second group crop')
        return Buffer.from('crop-'+name)
      },
    },new AbortController().signal)
    assert.deepEqual([...anchors.get(2)!.identities.values()].map(png=>png.toString()),['crop-Ana','crop-Luis'])
    assert.equal(anchors.get(2)?.png.toString(),'group-2')
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('camera continuity routes a returning pair through one shared scene, never a split portrait board',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  const root=await mkdtemp(join(tmpdir(),'phoenix-camera-cut-shared-frame-'))
  try{
    const p={ ...plan,durationSeconds:12,dialogue:['',''],scenes:[
      '[cast: Marco, Bruno] Marco holds the brass key; Bruno watches.',
      '[cut] [cast: Marco, Bruno] [anchor: Both brothers stand together before the antique bookshelf, Marco holding a brass key.] Bruno leans toward the key.',
    ] }
    const timeline=compileNikoTimeline(p)
    const draws:(string|undefined)[]=[]
    await prepareNikoAnchors(root,p,timeline,{
      drawGroup:async()=>{throw Error('not expected')},
      drawScene:async (input)=>{draws.push(input.pairedSceneReference?.toString());return Buffer.from('scene-'+input.ordinal)},
      verifyAnchor:async()=>({ status:'match' }),lease:async fn=>fn(),
      resolveSpeaker:async name=>Buffer.from('crop-'+name),
    },new AbortController().signal)
    assert.deepEqual(draws,[undefined,'scene-1'])
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('a narrative scene change cannot accidentally inherit the old composition even if the cast returns',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  const root=await mkdtemp(join(tmpdir(),'phoenix-narrative-cut-new-frame-'))
  try{
    const p={ ...plan,durationSeconds:12,dialogue:['',''],scenes:[
      '[cast: Marco, Bruno] Marco and Bruno stand by the door.',
      '[scene change] [transition: hours later] [cast: Marco, Bruno] [anchor: Both brothers return by the same door at night.] Bruno opens it.',
    ] }
    const timeline=compileNikoTimeline(p)
    const draws:(string|undefined)[]=[]
    await prepareNikoAnchors(root,p,timeline,{
      drawGroup:async()=>{throw Error('not expected')},
      drawScene:async (input)=>{draws.push(input.pairedSceneReference?.toString());return Buffer.from('scene-'+input.ordinal)},
      verifyAnchor:async()=>({ status:'match' }),lease:async fn=>fn(),
      resolveSpeaker:async name=>Buffer.from('crop-'+name),
    },new AbortController().signal)
    assert.deepEqual(draws,[undefined,undefined])
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('a rejected shared scene is recomposed using only canonical actor references, with immutable evidence',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  const root=await mkdtemp(join(tmpdir(),'phoenix-pair-recompose-'))
  try{
    const p={ ...plan,durationSeconds:12,dialogue:['',''],scenes:[
      '[cast: Marco, Bruno] Marco and Bruno stand near a loose floorboard.',
      '[cut] [cast: Marco, Bruno] [anchor: Both brothers kneel next to the open floorboard.] Bruno holds the key.',
    ] }
    const timeline=compileNikoTimeline(p)
    const draws:{ ordinal:number;shared:string|undefined;refs:string[];prompt:string }[]=[]
    const deps={
      drawGroup:async()=>{throw Error('not expected')},
      drawScene:async (input:import('../src/local-h3-niko-anchors.ts').DrawSceneInput)=>{
        draws.push({ ordinal:input.ordinal,shared:input.pairedSceneReference?.toString(),
          refs:input.references.map(r=>r.png.toString()),prompt:input.prompt })
        return Buffer.from(input.ordinal===1?'approved-original':input.pairedSceneReference?'duplicated-actor':'new-composition')
      },
      verifyAnchor:async(input:import('../src/local-h3-niko-anchors.ts').VerifyAnchorInput)=>input.png.toString()==='duplicated-actor'
        ?{ status:'mismatch' as const,reason:'Marco appears twice; original standing pose and new kneeling pose coexist.' }
        :{ status:'match' as const },
      lease:async <T>(fn:()=>Promise<T>)=>fn(),
      resolveSpeaker:async(name:string)=>Buffer.from('crop-'+name),
    }
    const signal=new AbortController().signal
    const anchors=await prepareNikoAnchors(root,p,timeline,deps,signal)
    assert.equal(anchors.get(2)?.png.toString(),'new-composition')
    assert.deepEqual(draws.map(d=>d.shared),[undefined,'approved-original',undefined])
    assert.deepEqual(draws[2]?.refs,['crop-Marco','crop-Bruno'])
    assert.match(draws[2]?.prompt??'',/one instance/i)
    assert.equal(await readFile(join(root,'anchor-2-paired-v1.png'),'utf8'),'duplicated-actor')
    assert.equal(await readFile(join(root,'anchor-2-paired-v1-recompose-v1.png'),'utf8'),'new-composition')
    await prepareNikoAnchors(root,p,timeline,deps,signal)
    assert.equal(draws.length,3)
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('a stale paired opening defers to the real accepted predecessor before the second GPU render',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-deferred-opening-'))
  const hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex')
  try{
    const p={ ...plan,durationSeconds:12,dialogue:['',''],scenes:[
      '[cast: Marco, Bruno] Marco and Bruno stand near a loose floorboard.',
      '[cut] [cast: Marco, Bruno] [anchor: Both brothers kneel next to the open floorboard.] Bruno holds the key.',
    ] }
    const pin={ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:hash('model'),graphSha:hash('graph'),workerSha:hash('worker') }
    const renders:number[]=[],draws:number[]=[],guides:number[]=[]
    let allowGuide=false
    const deps:NikoProductionDeps={
      pin,drawGroup:async()=>{throw Error('not expected')},lease:async fn=>fn(),
      drawScene:async (input)=>{draws.push(input.ordinal);return Buffer.from('group-'+input.ordinal)},
      verifyAnchor:async input=>input.ordinal===2?{ status:'mismatch',reason:'One boy appears twice.' }:{ status:'match' },
      resolveSpeaker:async name=>Buffer.from('portrait-'+name),
      reviewActionBridge:async (input)=>{
        assert.equal(input.prior.sha,hash('take-1'))
        assert.deepEqual(input.editorialCut,{ anchor:'Both brothers kneel next to the open floorboard.',cast:['Marco','Bruno'] })
        return { scene:input.scene,opening:'Both brothers kneel at the floorboard.',completed:['Knelt'],pending:['Bruno holds the key'],reason:'No physical jump.' }
      },
      prepareOpeningGuide:async (input)=>{
        guides.push(input.ordinal)
        assert.equal(input.ordinal,2)
        assert.equal(input.prior.sha,hash('take-1'))
        assert.equal(input.prior.lastKeptFrame,143)
        assert.equal(input.deferredOpening,true)
        assert.deepEqual(input.references.map(r=>r.name),['Marco','Bruno'])
        return allowGuide?Buffer.from('verified-real-opening'):undefined
      },
      render:async (input)=>{
        const ordinal=Number(input.shotId.split('-')[1]);renders.push(ordinal)
        assert.equal(input.openingGuide?.toString(),ordinal===1?undefined:'verified-real-opening')
        if(ordinal===2)assert.equal(input.group.toString(),'verified-real-opening')
        await mkdir(input.attemptRoot,{ recursive:true });const dir=join(input.attemptRoot,input.attemptId);await mkdir(dir)
        const v=join(dir,'take.mp4'),l=join(dir,'sidecar.safetensors'),vb=Buffer.from('take-'+ordinal),lb=Buffer.from('av-'+ordinal)
        await writeFile(v,vb);await writeFile(l,lb)
        return { attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
          graphSha:hash('graph'),modelSha:pin.checkpointSha,runtimeSha:pin.workerSha,previousAcceptedLatentSha:null,
          status:'candidate',video:{ path:v,sha:hash(vb),bytes:vb.length },
          latent:{ path:l,sha:hash(lb),bytes:lb.length,format:'niko-h3-av-safetensors' },
          fps:24,rawFrames:158,trimHeadFrames:0,trimTailFrames:0,deliveredFrames:158,
          audioSampleRate:32000,audioSamples:Math.round(158*32000/24) }
      },
      verify:async input=>({ picture:true,voice:true,tailSpeechFree:true,continuityFindings:[
        { check:'props',frames:[143],reason:input.timeline.ordinal===1?'Both kneel at open floorboard':'Key stays in Bruno hand' },
      ] }),
      assemble:async(paths,out)=>{assert.equal(paths.length,2);await writeFile(out,'master')},
      reviewAssembledVisual:async (_master,_frames,_clocks,refs)=>{
        assert.equal(refs[1]?.png.toString(),'verified-real-opening')
        return { status:'consistent-samples',boundaries:[],reason:'' }
      },
    }
    const signal=new AbortController().signal
    assert.deepEqual(await produceNikoDirector(root,p,signal,deps),{ completed:1,total:2 })
    assert.deepEqual(renders,[1]);assert.deepEqual(draws,[1,2]);assert.deepEqual(guides,[])
    const ep=(await readdir(root)).find(name=>/^[a-f0-9]{32}$/u.test(name))!
    const first=await readFile(join(root,ep,'shot-1.json'))
    await assert.rejects(produceNikoDirector(root,p,signal,deps),/composici.n inicial fiel/u)
    assert.deepEqual(renders,[1]);assert.deepEqual(guides,[2])
    allowGuide=true
    assert.ok((await produceNikoDirector(root,p,signal,deps)).master)
    assert.deepEqual(renders,[1,2]);assert.deepEqual(draws,[1,2]);assert.deepEqual(guides,[2,2])
    assert.deepEqual(await readFile(join(root,ep,'shot-1.json')),first)
    assert.equal(await readFile(join(root,ep,'anchor-2-paired-v1.png'),'utf8'),'group-2')
    await writeFile(join(root,ep,'shot-2-opening-guide-v1.png'),'changed frame')
    await assert.rejects(produceNikoDirector(root,p,signal,deps),/Invalid deferred opening receipt/u)
    assert.deepEqual(renders,[1,2])
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('deferred multi-actor guide retries from the actual predecessor rather than a rejected collage',async()=>{
  const { recoverH3OpeningGuide }=await import('../src/local-h3-niko-anchors.ts')
  const refs:string[]=[]
  const actual=Buffer.from('actual retained pair'),invalid=Buffer.from('duplicated people')
  const result=await recoverH3OpeningGuide({
    group:Buffer.from('obsolete opening'),prompt:'Two actors kneel by the floorboard.',ordinal:2,
    previousFrame:actual,previousFrameOnly:true,
  },async (input)=>{refs.push(input.references[0]!.png.toString());return refs.length===1?invalid:Buffer.from('correct image')},
  async fn=>fn(),async png=>png===invalid?undefined:png,()=>({ png:invalid,reason:'One duplicate actor' }))
  assert.deepEqual(refs,[actual.toString(),actual.toString()])
  assert.equal(result?.toString(),'correct image')
})

test('native long candidate clock is only admitted by an explicit independent qualification',()=>{
  const p={ ...plan,scenes:['Aitana holds a key and looks at Vidal.'],dialogue:[''],durationSeconds:12 }
  assert.throws(()=>compileNikoTimeline(p),/duraci.n/u)
  const native=compileNikoTimeline(p,{ nativeOriginalSeconds:12 })
  assert.equal(native.shots[0]?.deliveredFrames,294)
  assert.equal(native.shots[0]?.keepFrames,288)
  assert.equal(native.targetFrames,288)
  const fifteen=compileNikoTimeline({ ...p,durationSeconds:15 },{ nativeOriginalSeconds:15 })
  assert.equal(fifteen.shots[0]?.deliveredFrames,362)
  assert.equal(fifteen.targetFrames,360)
  assert.throws(()=>compileNikoTimeline({ ...p,scenes:['Aitana sits.','Vidal stands.'],dialogue:['',''] },{ nativeOriginalSeconds:12 }),
    /independent|independiente/u)
  assert.throws(()=>compileNikoTimeline({ ...p,durationSeconds:15 },{ nativeOriginalSeconds:12 }),/duraci.n|duration/u)
})

test('qualified standalone native production verifies the longer worker clock and keeps its exact editorial frames',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-native-long-production-'))
  const hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex')
  try{
    const p={ ...plan,durationSeconds:12,dialogue:[''],scenes:['Aitana stands beside Vidal and both look at the key.'] }
    const pin={ gpu:'RTX 3060 12GB',core:'0.47.0',
      checkpointSha:'9255f52b6677845ad238f20dfaafa94727053694127ab7f255c048f0f9365779',
      graphSha:hash('normal-graph'),workerSha:hash('runtime') }
    const nativeQualification={ seconds:12 as const,rawFrames:294,proofSha:hash('pilot-proof'),graphPolicySha:hash('native-graph') }
    let renders=0
    const deps:NikoProductionDeps={
      pin,nativeQualification,drawGroup:async()=>Buffer.from('group'),lease:async fn=>fn(),
      render:async (input)=>{
        renders++
        assert.deepEqual(input.nativeQualification,nativeQualification)
        assert.equal(input.predecessor,undefined)
        await mkdir(input.attemptRoot,{ recursive:true });const dir=join(input.attemptRoot,input.attemptId);await mkdir(dir)
        const v=join(dir,'take.mp4'),l=join(dir,'sidecar.safetensors'),vb=Buffer.from('long-take'),lb=Buffer.from('long-av')
        await writeFile(v,vb);await writeFile(l,lb)
        return { attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
          graphSha:nativeQualification.graphPolicySha,modelSha:pin.checkpointSha,runtimeSha:pin.workerSha,previousAcceptedLatentSha:null,
          status:'candidate',video:{ path:v,sha:hash(vb),bytes:vb.length },
          latent:{ path:l,sha:hash(lb),bytes:lb.length,format:'niko-h3-av-safetensors' },
          fps:24,rawFrames:294,trimHeadFrames:0,trimTailFrames:0,deliveredFrames:294,audioSampleRate:32000,audioSamples:392000 }
      },
      verify:async (input)=>{assert.equal(input.trimTailFrames,6);return { picture:true,voice:true,tailSpeechFree:true }},
      assemble:async (paths,out,target,clocks)=>{
        assert.equal(paths.length,1);assert.equal(target,288);assert.equal(clocks[0]?.deliveredFrames,294)
        await writeFile(out,'master')
      },
    }
    const signal=new AbortController().signal
    assert.ok((await produceNikoDirector(root,p,signal,deps)).master)
    assert.equal(renders,1)
    assert.ok((await produceNikoDirector(root,p,signal,deps)).master)
    assert.equal(renders,1)
    const { nativeQualification:_ignored,...unqualified }=deps
    await assert.rejects(produceNikoDirector(root,p,signal,unqualified),/duraci.n/u)
    assert.equal(renders,1)
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('a verified pair returns after an object-only insert without cropping the characters again',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  const root=await mkdtemp(join(tmpdir(),'phoenix-reappearing-pair-'))
  try{
    const p={ ...plan,durationSeconds:18,dialogue:['','',''],scenes:[
      '[cast: Ana, Luis] Ana and Luis watch the closed suitcase.',
      '[cut] [cast: none] [anchor: A close-up of the open suitcase on the bench.] A clock glows.',
      '[cut] [cast: Ana, Luis] [anchor: Ana and Luis look toward the open suitcase on the bench.] Ana quietly reacts.',
    ] }
    const timeline=compileNikoTimeline(p)
    const verified:number[]=[]
    const deps={
      drawGroup:async()=>{throw Error('not expected')},
      drawScene:async(input:{ ordinal:number })=>Buffer.from('group-'+input.ordinal),
      verifyAnchor:async(input:{ ordinal:number;references:readonly { name:string;png:Buffer }[] })=>{
        if(input.ordinal===3)assert.deepEqual(input.references.map(r=>r.png.toString()),['crop-Ana','crop-Luis'])
        verified.push(input.ordinal);return { status:'match' as const }
      },
      lease:async<T>(fn:()=>Promise<T>)=>fn(),
      resolveSpeaker:async(name:string,group:Buffer)=>{
        assert.equal(group.toString(),'group-1','return after insert must reuse the approved identity, not crop the new shot')
        return Buffer.from('crop-'+name)
      },
    }
    const anchors=await prepareNikoAnchors(root,p,timeline,deps,new AbortController().signal)
    assert.deepEqual(verified,[1,2,3])
    assert.equal(anchors.get(2)?.identities.size,0)
    assert.deepEqual([...anchors.get(3)!.identities.values()].map(png=>png.toString()),['crop-Ana','crop-Luis'])
    const records=(await readdir(root)).filter(name=>name.startsWith('anchor-3-identity-v2-canonical-v1-'))
    assert.equal(records.length,2)
    for(const path of records){
      const mark=JSON.parse(await readFile(join(root,path),'utf8')) as { sourceGroupSha:string;status:string }
      assert.equal(mark.sourceGroupSha,createHash('sha256').update('group-1').digest('hex'))
      assert.equal(mark.status,'match')
    }
    // On recovery, even with a first-shot pointer, the stored policy and receipts remain authoritative.
    const oldCrop=join(root,'anchor-3-identity-v2-actor-v2-'+createHash('sha256').update('ana').digest('hex').slice(0,16)+'.png')
    await writeFile(oldCrop,'clipped previous candidate')
    await writeFile(join(root,'shot-1.json'),'{}')
    const replay=await prepareNikoAnchors(root,p,timeline,{ ...deps,drawScene:async()=>{throw Error('must not redraw')} },new AbortController().signal)
    assert.deepEqual([...replay.get(3)!.identities.values()].map(png=>png.toString()),['crop-Ana','crop-Luis'])
    assert.equal(await readFile(oldCrop,'utf8'),'clipped previous candidate')
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('a flexible independent mid-scene cut may retain a corroborated late line without touching subsequent clips',()=>{
  const flexible={ ...plan,retainedEventContract:true as const,naturalEnding:true as const,
    scenes:['[cast: Aitana] Aitana watches the tracks.',
      '[cut] [cast: Braulio] [anchor: Braulio stands in his office by a closed window.] [speaker: Braulio] Braulio speaks softly.',
      '[cut] [cast: Aitana] [anchor: Aitana stands at the railway platform.] Aitana waits.'],
    dialogue:['','Eso brilla. La maleta se está abriendo.',''] }
  const baseline=compileNikoTimeline(flexible)
  assert.deepEqual(baseline.shots.map(s=>s.keepFrames),[144,144,158])
  const extended=adaptNikoLateTail(flexible,baseline,2,{ start:1.9,end:6.4 })
  assert.deepEqual(extended?.shots.map(s=>s.keepFrames),[144,156,158])
  assert.equal(extended?.targetFrames,baseline.targetFrames+12)
  assert.deepEqual(extended?.shots[0],baseline.shots[0]);assert.deepEqual(extended?.shots[2],baseline.shots[2])
  assert.deepEqual(extended?.continuity,baseline.continuity)
  const { naturalEnding:_naturalEnding,...fixed }=flexible
  assert.equal(adaptNikoLateTail(fixed,baseline,2,{ start:1.9,end:6.4 }),undefined)
  const continuing={ ...baseline,shots:baseline.shots.map((s,i)=>i===2?{ ...s,continuation:true }:s) }
  assert.equal(adaptNikoLateTail(flexible,continuing,2,{ start:1.9,end:6.4 }),undefined)
  assert.equal(adaptNikoLateTail(flexible,baseline,2,{ start:1.9,end:6.55 }),undefined)
})

test('return from an object insert preserves authored framing instead of treating the macro endpoint as the next composition',async()=>{
  const { buildNikoObservedOpeningPrompt }=await import('../src/local-h3-niko-production.ts')
  const bridge={ scene:'Elena murmurs to Tomas.',opening:'A gold watch rests on dark cloth in an open suitcase.',
    completed:[],pending:['Elena murmurs to Tomas.'],reason:'A motivated cut returns to both characters.' }
  const anchor='medium two-shot of Elena and Tomas on the bench, open suitcase between them'
  const result=buildNikoObservedOpeningPrompt(bridge,{ scene:bridge.scene,cast:['Elena','Tomas'],anchor },'Same station.','Anime')
  assert.ok(result)
  assert.match(result.prompt,/medium two-shot of Elena and Tomas on the bench/u)
  assert.match(result.prompt,/gold watch rests on dark cloth/u)
  assert.match(result.prompt,/framing only/u)
})

test('a returning cast uses accepted wide geometry and one verified opening for both render and master review',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-returning-wide-'))
  const hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex')
  try{
    const p={ ...plan,scenes:[
      '[cast: Ana, Luis] Ana and Luis watch the closed suitcase.',
      '[cut] [cast: none] [anchor: Close-up of the open suitcase on the same bench.] The clock glows.',
      '[cut] [cast: Ana, Luis] [anchor: Medium two-shot on the same bench, suitcase between Ana and Luis.] Ana reacts.',
    ],dialogue:['','',''] }
    const pin={ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:hash('model'),graphSha:hash('graph'),workerSha:hash('worker') }
    const signal=new AbortController().signal
    const guides:number[]=[],renders:number[]=[]
    const deps:NikoProductionDeps={
      pin,drawGroup:async()=>{throw Error('legacy group')},drawScene:async input=>Buffer.from('group-'+input.ordinal),
      lease:async<T>(fn:()=>Promise<T>)=>fn(),resolveSpeaker:async name=>Buffer.from('portrait-'+name),
      verifyAnchor:async()=>({ status:'match' }),
      prepareOpeningGuide:async (input)=>{
        guides.push(input.ordinal)
        if(input.ordinal===3){
          assert.equal(input.requireDistinctOpening,true)
          assert.equal(input.prior.sha,hash('video-2'))
          assert.equal(input.historicalWide?.sha,hash('video-1'))
          assert.equal(input.historicalWide?.lastKeptFrame,143)
          assert.equal(await readFile(input.historicalWide!.path,'utf8'),'video-1')
        }
        return Buffer.from('guide-'+input.ordinal)
      },
      render:async (input)=>{
        const ordinal=Number(input.shotId.split('-')[1]);renders.push(ordinal)
        if(ordinal===3){assert.equal(input.group.toString(),'guide-3');assert.equal(input.openingGuide?.toString(),'guide-3')}
        const dir=join(input.attemptRoot,input.attemptId);await mkdir(dir,{ recursive:true })
        const v=join(dir,'take.mp4'),l=join(dir,'sidecar.safetensors'),vb=Buffer.from('video-'+ordinal),lb=Buffer.from('av-'+ordinal)
        await writeFile(v,vb);await writeFile(l,lb)
        return { attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
          graphSha:hash('graph'),modelSha:pin.checkpointSha,runtimeSha:pin.workerSha,previousAcceptedLatentSha:null,
          status:'candidate',video:{ path:v,sha:hash(vb),bytes:vb.length },latent:{ path:l,sha:hash(lb),bytes:lb.length,format:'niko-h3-av-safetensors' },
          fps:24,rawFrames:158,trimHeadFrames:0,trimTailFrames:0,deliveredFrames:158,
          audioSampleRate:32000,audioSamples:Math.round(158*32000/24) }
      },
      verify:async()=>({ picture:true,voice:true,tailSpeechFree:true }),
      assemble:async(_paths,out)=>{await writeFile(out,'master')},
      reviewAssembledVisual:async(_v,_f,_c,refs)=>{assert.equal(refs[2]?.png.toString(),'guide-3');return { status:'consistent-samples',boundaries:[],reason:'' }},
    }
    assert.deepEqual(await produceNikoDirector(root,p,signal,deps),{ completed:1,total:3 })
    assert.deepEqual(await produceNikoDirector(root,p,signal,deps),{ completed:2,total:3 })
    assert.ok((await produceNikoDirector(root,p,signal,deps)).master)
    assert.deepEqual(guides,[2,3]);assert.deepEqual(renders,[1,2,3])
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('dual-reference return editing retains both independently identified sources even on a bounded correction',async()=>{
  const { recoverH3OpeningGuide }=await import('../src/local-h3-niko-anchors.ts')
  const wide=Buffer.from('historical wide'),actual=Buffer.from('current object detail'),bad=Buffer.from('bad chain')
  const calls:{ primary:Buffer;secondary:Buffer|undefined }[]=[]
  const result=await recoverH3OpeningGuide({ group:wide,ordinal:4,prompt:'Restore current object state in the earlier staging.',
    currentPhysicalReference:actual },async (input)=>{
    calls.push({ primary:input.references[0]!.png,secondary:input.continuityReference })
    return calls.length===1?bad:Buffer.from('corrected candidate')
  },async fn=>fn(),async png=>png===bad?undefined:png,()=>({ png:bad,reason:'Incorrect chain connection' }))
  assert.deepEqual(calls,[{ primary:wide,secondary:actual },{ primary:bad,secondary:actual }])
  assert.equal(result?.toString(),'corrected candidate')
})

test('dialogue-only ordinal repair upgrade keeps the verified visual guide and accepted prefix',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-voice-repair-guide-'))
  const oldDirection='Repair only this shot using sealed QA findings. Preserve the original plan, approved previous shots, literal dialogue and observed continuity.'
  const nextDirection=oldDirection+' Bind vocal acting to the sole literal and close lips with no extra speech outside it.'
  const h=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex')
  const audioPlan={ ...plan,scenes:[plan.scenes[0]!,plan.scenes[1]!+' [speaker: Braulio] He murmurs.',plan.scenes[2]!],
    dialogue:['','Muy bien.',''] }
  let phase:'original'|'voice-fail'|'fixed'='original'
  const draws:number[]=[],renders:number[]=[]
  const deps:NikoProductionDeps={
    pin:{ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:h('model'),graphSha:h('graph'),workerSha:h('worker') },
    drawGroup:async()=>{throw Error('unexpected draw')},lease:async fn=>fn(),
    drawScene:async input=>Buffer.from('group-'+input.ordinal),verifyAnchor:async()=>({ status:'match' }),
    resolveSpeaker:async name=>Buffer.from('portrait-'+name),
    prepareOpeningGuide:async (input)=>{draws.push(input.ordinal);return Buffer.from('guide-'+input.ordinal+'-'+draws.length)},
    render:async (input)=>{
      const n=Number(input.shotId.split('-')[1]);renders.push(n)
      const dir=join(input.attemptRoot,input.attemptId);await mkdir(dir,{ recursive:true })
      const vb=Buffer.from('video-'+n+'-'+phase),lb=Buffer.from('latent-'+n+'-'+phase)
      const v=join(dir,'take.mp4'),l=join(dir,'av.safetensors');await writeFile(v,vb);await writeFile(l,lb)
      return { attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
        graphSha:h('graph'),modelSha:h('model'),runtimeSha:h('worker'),previousAcceptedLatentSha:null,status:'candidate',
        video:{ path:v,sha:h(vb),bytes:vb.length },latent:{ path:l,sha:h(lb),bytes:lb.length,format:'niko-h3-av-safetensors' },
        fps:24,rawFrames:158,trimHeadFrames:0,trimTailFrames:0,deliveredFrames:158,
        audioSampleRate:32000,audioSamples:Math.round(158*32000/24) }
    },
    verify:async input=>input.timeline.ordinal===2&&phase!=='fixed'
      ?{ picture:phase==='voice-fail',voice:false,tailSpeechFree:false,confirmedMismatch:phase==='original',reason:'voice not certified' }
      :{ picture:true,voice:true,tailSpeechFree:true },
    assemble:async(_paths,out)=>{await writeFile(out,'qualified-fixture')},
  }
  try{
    const signal=new AbortController().signal
    await produceNikoDirector(root,audioPlan,signal,deps)
    await assert.rejects(produceNikoDirector(root,audioPlan,signal,deps),/defecto confirmado/u)
    phase='voice-fail'
    await assert.rejects(repairNikoShot(root,audioPlan,{ ordinal:2,direction:oldDirection },signal,deps),/se conservó el candidato/u)
    const folder=join(root,(await readdir(root)).find(n=>/^[a-f0-9]{32}$/u.test(n))!)
    const oldLineage=h(JSON.stringify({ ordinal:2,direction:oldDirection })).slice(0,16)
    const newLineage=h(JSON.stringify({ ordinal:2,direction:nextDirection })).slice(0,16)
    const oldGuide=join(folder,'shot-2-repair-'+oldLineage+'-opening-guide-v1.png')
    const saved=await readFile(oldGuide),prefix=await readFile(join(folder,'shot-1.json'))
    const previouslyDrawn=draws.filter(n=>n===2).length
    phase='fixed'
    const renderedBefore=renders.length
    await writeFile(oldGuide,'tampered guide')
    await assert.rejects(repairNikoShot(root,audioPlan,{ ordinal:2,direction:nextDirection },signal,deps),
      /guía visual de reparación anterior alterado/u)
    assert.equal(renders.length,renderedBefore)
    assert.equal(draws.filter(n=>n===2).length,previouslyDrawn)
    await writeFile(oldGuide,saved)
    const outcome=await repairNikoShot(root,audioPlan,{ ordinal:2,direction:nextDirection },signal,deps)
    assert.ok(outcome.master)
    assert.equal(draws.filter(n=>n===2).length,previouslyDrawn)
    assert.deepEqual(await readFile(join(folder,'shot-2-repair-'+newLineage+'-opening-guide-v1.png')),saved)
    assert.deepEqual(await readFile(oldGuide),saved)
    assert.deepEqual(await readFile(join(folder,'shot-1.json')),prefix)
    assert.equal(renders.filter(n=>n===1).length,1)
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('FLUX repairs an exact rejected opening instead of redrawing and reuses the sealed correction on resume',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  const root=await mkdtemp(join(tmpdir(),'phoenix-flux-local-edit-'))
  try{
    const p={ ...plan,durationSeconds:12,scenes:['[cast: Aitana] Aitana holds one bag.',
      '[cut] [cast: Aitana] [anchor: Aitana is at the door.] She opens it.'],dialogue:['',''] }
    const timeline=compileNikoTimeline(p),signal=new AbortController().signal
    let draws=0,edits=0
    const defect='props: two bags instead of one'
    const deps={
      drawGroup:async()=>{throw Error('legacy draw')},
      drawScene:async(input:{ ordinal:number;seed:number })=>{draws++;return Buffer.from(input.ordinal===1?'two-bags-'+input.seed:'second')},
      verifyAnchor:async(input:{ png:Buffer;prompt:string })=>input.png.toString().startsWith('two-bags')
        ?{ status:'mismatch' as const,reason:defect }:{ status:'match' as const },
      resolveSpeaker:async()=>Buffer.from('portrait'),
      lease:async<T>(fn:()=>Promise<T>)=>fn(),
    }
    // Existing two rejected originals are preserved as-is during migration.
    await assert.rejects(prepareNikoAnchors(root,p,timeline,deps,signal),/Referencia inicial incorrecta/)
    assert.equal(draws,2)
    const repair={ ...deps,repairScene:async(input:{ candidate:Buffer;prompt:string;finding:string;ordinal:number })=>{
      edits++;assert.equal(input.candidate.toString(),'two-bags-43');assert.equal(input.finding,defect);assert.equal(input.ordinal,1)
      return Buffer.from('exact-corrected-one-bag')
    } }
    const result=await prepareNikoAnchors(root,p,timeline,repair,signal)
    assert.equal(result.get(1)?.png.toString(),'exact-corrected-one-bag')
    assert.equal(edits,1);assert.equal(draws,3)
    assert.equal(await readFile(join(root,'anchor-1.png'),'utf8'),'two-bags-42')
    assert.equal(await readFile(join(root,'anchor-1-retry.png'),'utf8'),'two-bags-43')
    await prepareNikoAnchors(root,p,timeline,repair,signal)
    assert.equal(edits,1);assert.equal(draws,3)
    await writeFile(join(root,'anchor-1-localized-repair-v1.png'),'tampered')
    await assert.rejects(prepareNikoAnchors(root,p,timeline,repair,signal),/Recibo de referencia alterado/)
    assert.equal(edits,1)
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('a fresh FLUX mismatch edits once from the first actual image and never redraws after a rejected edit',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  const root=await mkdtemp(join(tmpdir(),'phoenix-flux-first-edit-'))
  try{
    const p={ ...plan,durationSeconds:12,scenes:['[cast: Aitana] Aitana waits.',
      '[cut] [cast: Aitana] [anchor: Aitana at the door.] She opens it.'],dialogue:['',''] }
    const timeline=compileNikoTimeline(p),signal=new AbortController().signal
    let draws=0,edits=0
    const deps={
      drawGroup:async()=>{throw Error('legacy draw')},
      drawScene:async()=>{draws++;return Buffer.from('first image')},
      verifyAnchor:async()=>({ status:'mismatch' as const,reason:'props: duplicated bag' }),
      resolveSpeaker:async()=>Buffer.from('portrait'),lease:async<T>(fn:()=>Promise<T>)=>fn(),
      repairScene:async(input:{ candidate:Buffer })=>{edits++;assert.equal(input.candidate.toString(),'first image');return Buffer.from('still bad')},
    }
    for(let i=0;i<2;i++)await assert.rejects(prepareNikoAnchors(root,p,timeline,deps,signal),/referencia localizada/)
    assert.equal(draws,1);assert.equal(edits,1)
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('repairs a later independent opening from its actual failed pixels without changing the approved first opening',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  const root=await mkdtemp(join(tmpdir(),'phoenix-flux-later-edit-'))
  try{
    const p={ ...plan,durationSeconds:12,scenes:['[cast: Aitana] Aitana waits.',
      '[cut] [cast: Aitana] [anchor: Aitana at the door.] She opens it.'],dialogue:['',''] }
    const timeline=compileNikoTimeline(p),signal=new AbortController().signal
    let edits=0,draws=0
    const deps={
      drawGroup:async()=>{throw Error('legacy draw')},
      drawScene:async(input:{ ordinal:number;seed:number })=>{
        draws++;return Buffer.from(input.ordinal===1?'approved-first':'wrong-style-'+input.seed)
      },
      verifyAnchor:async(input:{ png:Buffer })=>input.png.toString().startsWith('wrong-style')
        ?{ status:'mismatch' as const,reason:'style: inconsistent linework' }:{ status:'match' as const },
      resolveSpeaker:async()=>Buffer.from('portrait'),lease:async<T>(fn:()=>Promise<T>)=>fn(),
      repairScene:async(input:{ candidate:Buffer;ordinal:number;finding:string })=>{
        edits++;assert.equal(input.ordinal,2);assert.equal(input.candidate.toString(),'wrong-style-43')
        assert.equal(input.finding,'style: inconsistent linework');return Buffer.from('corrected-second')
      },
    }
    const result=await prepareNikoAnchors(root,p,timeline,deps,signal)
    assert.equal(result.get(1)?.png.toString(),'approved-first')
    assert.equal(result.get(2)?.png.toString(),'corrected-second')
    assert.equal(edits,1);assert.equal(draws,3)
    await prepareNikoAnchors(root,p,timeline,deps,signal)
    assert.equal(edits,1);assert.equal(draws,3)
    assert.equal(await readFile(join(root,'anchor-1.png'),'utf8'),'approved-first')
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('re-evaluates immutable localized identity rejection once after a real verifier upgrade, without redrawing',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  const root=await mkdtemp(join(tmpdir(),'phoenix-flux-identity-review-'))
  try{
    const p={ ...plan,durationSeconds:12,scenes:['[cast: Aitana] Aitana waits.',
      '[cut] [cast: Aitana] [anchor: Aitana at the door.] She opens it.'],dialogue:['',''] }
    const timeline=compileNikoTimeline(p),signal=new AbortController().signal
    let edits=0,draws=0,reviews=0
    const original={
      drawGroup:async()=>{throw Error('legacy draw')},
      drawScene:async(input:{ ordinal:number;seed:number })=>{
        draws++;return Buffer.from(input.ordinal===1?'approved-first':'wrong-style-'+input.seed)
      },
      verifyAnchor:async(input:{ png:Buffer })=>input.png.toString().startsWith('wrong-style')
        ?{ status:'mismatch' as const,reason:'style: linework mismatch' }:input.png.toString()==='corrected-second'
          ?{ status:'mismatch' as const,reason:'Identidad individual no confirmada: Aitana' }:{ status:'match' as const },
      resolveSpeaker:async()=>Buffer.from('portrait'),lease:async<T>(fn:()=>Promise<T>)=>fn(),
      repairScene:async()=>{edits++;return Buffer.from('corrected-second')},
    }
    await assert.rejects(prepareNikoAnchors(root,p,timeline,original,signal),/referencia localizada/)
    const listing=await readdir(root)
    const receipt=listing.find(n=>n.startsWith('anchor-2-')&&n.endsWith('-localized-repair-v1.verdict.json'))
    assert.ok(receipt)
    const originalReceipt=await readFile(join(root,receipt))
    const newer={ ...original,focusedIdentityReviewV2:true as const,verifyAnchor:async(input:{ png:Buffer })=>{
      if(input.png.toString()==='corrected-second'){reviews++;return { status:'match' as const }}
      return original.verifyAnchor(input)
    } }
    const upgraded=await prepareNikoAnchors(root,p,timeline,newer,signal)
    assert.equal(upgraded.get(2)?.png.toString(),'corrected-second')
    await prepareNikoAnchors(root,p,timeline,newer,signal)
    assert.equal(edits,1);assert.equal(draws,3);assert.equal(reviews,1)
    assert.deepEqual(await readFile(join(root,receipt)),originalReceipt)
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('an anatomical defect triggers one fresh composition, never a pixel edit of the malformed body',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  const root=await mkdtemp(join(tmpdir(),'phoenix-anatomy-recompose-'))
  try{
    const p={ ...plan,durationSeconds:12,scenes:['[cast: Aitana] Aitana waits.',
      '[cut] [cast: Aitana] [anchor: Aitana at the door.] She opens it.'],dialogue:['',''] }
    const timeline=compileNikoTimeline(p),signal=new AbortController().signal
    let draws=0,edits=0
    const deps={
      drawGroup:async()=>{throw Error('legacy draw')},
      drawScene:async(input:{ ordinal:number;seed:number;prompt:string;pairedSceneReference?:Buffer })=>{
        draws++;if(input.ordinal===1&&input.seed===42)return Buffer.from('malformed-body')
        if(input.ordinal===1){
          assert.match(input.prompt,/fresh.*composition/i)
          assert.equal(input.pairedSceneReference,undefined)
          return Buffer.from('corrected-body')
        }
        return Buffer.from('second')
      },
      verifyAnchor:async(input:{ png:Buffer })=>input.png.toString()==='malformed-body'
        ?{ status:'mismatch' as const,reason:'Topología de actores: body fused to another actor' }
        :{ status:'match' as const },
      resolveSpeaker:async()=>Buffer.from('portrait'),lease:async<T>(fn:()=>Promise<T>)=>fn(),
      repairScene:async()=>{edits++;throw Error('do not edit fused geometry')},
    }
    const anchors=await prepareNikoAnchors(root,p,timeline,deps,signal)
    assert.equal(anchors.get(1)?.png.toString(),'corrected-body')
    assert.equal(edits,0)
    assert.equal(draws,3)
    assert.equal(await readFile(join(root,'anchor-1.png'),'utf8'),'malformed-body')
    await prepareNikoAnchors(root,p,timeline,deps,signal)
    assert.equal(draws,3)
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('a failed localized repair reports exact shot and observed defect both initially and on replay',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  const root=await mkdtemp(join(tmpdir(),'phoenix-anchor-repair-diagnosis-'))
  try{
    const p={ ...plan,durationSeconds:12,scenes:['[cast: Aitana] Aitana sits.',
      '[cut] [cast: Aitana] [anchor: Aitana hugs her knees.] She looks up.'],dialogue:['',''] }
    const timeline=compileNikoTimeline(p),signal=new AbortController().signal
    let draws=0,edits=0
    const finding='cast: Aitana is sitting straight instead of hugging her knees'
    const deps={ drawGroup:async()=>{throw Error('legacy draw')},
      drawScene:async(input:{ ordinal:number;seed:number })=>{draws++;return Buffer.from(input.ordinal===1?'approved-first':'wrong-pose-'+input.seed)},
      verifyAnchor:async(input:{ png:Buffer })=>input.png.toString()==='approved-first'?{ status:'match' as const }:{ status:'mismatch' as const,reason:finding },
      resolveSpeaker:async()=>Buffer.from('portrait'),lease:async<T>(fn:()=>Promise<T>)=>fn(),
      repairScene:async()=>{edits++;return Buffer.from('still-wrong-pose')},
    }
    for(let replay=0;replay<2;replay++){
      await assert.rejects(prepareNikoAnchors(root,p,timeline,deps,signal),(error)=>{
        assert.ok(error instanceof Error);assert.match(error.message,/referencia localizada/iu)
        assert.match(error.message,/toma 2/iu);assert.ok(error.message.includes(finding));return true
      })
    }
    assert.equal(draws,3);assert.equal(edits,1)
    assert.equal(await readFile(join(root,'anchor-1.png'),'utf8'),'approved-first')
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('localized repair compiler makes the observed pose correction override preservation, while retaining correct details',async()=>{
  const { buildNikoLocalizedRepairPrompt }=await import('../src/local-h3-niko-anchors.ts')
  const finding='cast: Abril is seated upright instead of hugging her knees'
  const prompt=buildNikoLocalizedRepairPrompt({ prompt:'Abril left hugging knees, cat right, cream blanket between them',finding })
  assert.match(prompt,/Change.*specifically.*observed discrepancy/iu)
  assert.match(prompt,/preserve.*correct.*faces.*poses.*camera/iu)
  assert.match(prompt,/override.*preservation/iu)
  assert.ok(prompt.includes(finding));assert.ok(prompt.includes('cream blanket'))
  assert.doesNotMatch(prompt,/Preserve the same faces, body proportions, poses, camera/iu)
})
test('new targeted repair policy recovers a previously rejected pose exactly once and never alters prior receipts',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  const root=await mkdtemp(join(tmpdir(),'phoenix-old-pose-repair-'))
  try{
    const p={ ...plan,durationSeconds:12,scenes:['[cast: Aitana] Aitana sits.',
      '[cut] [cast: Aitana] [anchor: Aitana hugs her knees.] She looks up.'],dialogue:['',''] }
    const timeline=compileNikoTimeline(p),signal=new AbortController().signal
    let draws=0,oldEdits=0,newEdits=0
    const finding='cast: Aitana is sitting straight instead of hugging her knees'
    const deps={ drawGroup:async()=>{throw Error('legacy draw')},
      drawScene:async(input:{ ordinal:number;seed:number })=>{draws++;return Buffer.from(input.ordinal===1?'approved-first':'wrong-pose-'+input.seed)},
      verifyAnchor:async(input:{ png:Buffer })=>['approved-first','correct-pose-v2'].includes(input.png.toString())?{ status:'match' as const }:{ status:'mismatch' as const,reason:finding },
      resolveSpeaker:async()=>Buffer.from('portrait'),lease:async<T>(fn:()=>Promise<T>)=>fn(),
      repairScene:async()=>{oldEdits++;return Buffer.from('still-wrong-pose-v1')},
    }
    await assert.rejects(prepareNikoAnchors(root,p,timeline,deps,signal),/referencia localizada/u)
    const names=await readdir(root),old=names.find(n=>n.startsWith('anchor-2')&&n.endsWith('-localized-repair-v1.verdict.json'))!
    const evidence=await readFile(join(root,old)),before=await readFile(join(root,'anchor-1.png'))
    const upgraded={ ...deps,repairPromptV2:true as const,repairScene:async(input:import('../src/local-h3-niko-anchors.ts').RepairSceneInput)=>{
      newEdits++;assert.equal(input.candidate.toString(),'still-wrong-pose-v1');assert.equal(input.finding,finding);assert.equal(input.seed,45)
      return Buffer.from('correct-pose-v2')
    } }
    for(let replay=0;replay<2;replay++){
      const result=await prepareNikoAnchors(root,p,timeline,upgraded,signal)
      assert.equal(result.get(2)?.png.toString(),'correct-pose-v2')
    }
    assert.equal(draws,3);assert.equal(oldEdits,1);assert.equal(newEdits,1)
    assert.deepEqual(await readFile(join(root,old)),evidence);assert.deepEqual(await readFile(join(root,'anchor-1.png')),before)
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('universal cast defers later same-scene images and qualifies the actual retained opening before rendering',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-universal-deferred-production-'))
  const hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex')
  try{
    const p={ ...plan,universalCast:true as const,characterReferences:[{ name:'Marco',png:Buffer.from('portrait-Marco') },{ name:'Bruno',png:Buffer.from('portrait-Bruno') }],durationSeconds:12,dialogue:['',''],scenes:[
      '[cast: Marco, Bruno] Marco and Bruno stand near a loose floorboard.',
      '[cut] [cast: Marco, Bruno] [anchor: Both brothers kneel next to the open floorboard.] Bruno holds the key.',
    ] }
    const pin={ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:hash('model'),graphSha:hash('graph'),workerSha:hash('worker') }
    const renders:number[]=[],draws:number[]=[],guides:number[]=[]
    let allowGuide=false
    const deps:NikoProductionDeps={
      pin,drawGroup:async()=>{throw Error('not expected')},lease:async fn=>fn(),
      drawScene:async (input)=>{draws.push(input.ordinal);return Buffer.from('group-'+input.ordinal)},
      verifyAnchor:async input=>input.ordinal===2?{ status:'mismatch',reason:'One boy appears twice.' }:{ status:'match' },
      resolveSpeaker:async name=>Buffer.from('portrait-'+name),
      reviewActionBridge:async (input)=>{
        assert.equal(input.prior.sha,hash('take-1'))
        assert.deepEqual(input.editorialCut,{ anchor:'Both brothers kneel next to the open floorboard.',cast:['Marco','Bruno'] })
        return { scene:input.scene,opening:'Both brothers kneel at the floorboard.',completed:['Knelt'],pending:['Bruno holds the key'],reason:'No physical jump.' }
      },
      prepareOpeningGuide:async (input)=>{
        guides.push(input.ordinal)
        assert.equal(input.ordinal,2)
        assert.equal(input.prior.sha,hash('take-1'))
        assert.equal(input.prior.lastKeptFrame,143)
        assert.equal(input.deferredOpening,true)
        assert.deepEqual(input.references.map(r=>r.name),['Marco','Bruno'])
        return allowGuide?Buffer.from('verified-real-opening'):undefined
      },
      render:async (input)=>{
        const ordinal=Number(input.shotId.split('-')[1]);renders.push(ordinal)
        assert.equal(input.openingGuide?.toString(),ordinal===1?undefined:'verified-real-opening')
        if(ordinal===2)assert.equal(input.group.toString(),'verified-real-opening')
        await mkdir(input.attemptRoot,{ recursive:true });const dir=join(input.attemptRoot,input.attemptId);await mkdir(dir)
        const v=join(dir,'take.mp4'),l=join(dir,'sidecar.safetensors'),vb=Buffer.from('take-'+ordinal),lb=Buffer.from('av-'+ordinal)
        await writeFile(v,vb);await writeFile(l,lb)
        return { attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
          graphSha:hash('graph'),modelSha:pin.checkpointSha,runtimeSha:pin.workerSha,previousAcceptedLatentSha:null,
          status:'candidate',video:{ path:v,sha:hash(vb),bytes:vb.length },
          latent:{ path:l,sha:hash(lb),bytes:lb.length,format:'niko-h3-av-safetensors' },
          fps:24,rawFrames:158,trimHeadFrames:0,trimTailFrames:0,deliveredFrames:158,
          audioSampleRate:32000,audioSamples:Math.round(158*32000/24) }
      },
      verify:async input=>({ picture:true,voice:true,tailSpeechFree:true,continuityFindings:[
        { check:'props',frames:[143],reason:input.timeline.ordinal===1?'Both kneel at open floorboard':'Key stays in Bruno hand' },
      ] }),
      assemble:async(paths,out)=>{assert.equal(paths.length,2);await writeFile(out,'master')},
      reviewAssembledVisual:async (_master,_frames,_clocks,refs)=>{
        assert.equal(refs[1]?.png.toString(),'verified-real-opening')
        return { status:'consistent-samples',boundaries:[],reason:'' }
      },
    }
    const signal=new AbortController().signal
    assert.deepEqual(await produceNikoDirector(root,p,signal,deps),{ completed:1,total:2 })
    assert.deepEqual(renders,[1]);assert.deepEqual(draws,[1]);assert.deepEqual(guides,[])
    const ep=(await readdir(root)).find(name=>/^[a-f0-9]{32}$/u.test(name))!
    const first=await readFile(join(root,ep,'shot-1.json'))
    await assert.rejects(produceNikoDirector(root,p,signal,deps),/composici.n inicial fiel/u)
    assert.deepEqual(renders,[1]);assert.deepEqual(guides,[2])
    allowGuide=true
    assert.ok((await produceNikoDirector(root,p,signal,deps)).master)
    assert.deepEqual(renders,[1,2]);assert.deepEqual(draws,[1]);assert.deepEqual(guides,[2,2])
    assert.deepEqual(await readFile(join(root,ep,'shot-1.json')),first)
    assert.equal((await readdir(join(root,ep))).includes('anchor-2-paired-v1.png'),false)
    await writeFile(join(root,ep,'shot-2-opening-guide-v1.png'),'changed frame')
    await assert.rejects(produceNikoDirector(root,p,signal,deps),/Invalid deferred opening receipt/u)
    assert.deepEqual(renders,[1,2])
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('four qualified independent 15s shots preserve 60s and never reuse a short latent',()=>{
  const scenes=[...plan.scenes,'[cut] [cast: Aitana] [anchor: Aitana waits by the train.] Aitana waves goodbye.']
  const request={ ...plan,durationSeconds:60,scenes,dialogue:['','','',''] }
  const timeline=compileNikoTimeline(request,{ nativeOriginalSeconds:15 })
  assert.equal(timeline.targetFrames,1440)
  assert.deepEqual(timeline.shots.map(s=>[s.deliveredFrames,s.keepFrames,s.continuation]),
    Array.from({ length:4 },()=>[362,360,false]))
  assert.throws(()=>compileNikoTimeline(request))
  assert.throws(()=>compileNikoTimeline({ ...request,scenes:scenes.map(s=>s.replace('[cut]','')) },
    { nativeOriginalSeconds:15 }),/independientes/)
})

void test('native video prompt preserves rigid object geometry, component contact and support throughout the shot',()=>{
  const p={ ...plan,scenes:['Aitana adjusts a small mechanism with a tool.'],dialogue:[''],durationSeconds:6 }
  const prompt=buildNikoShotPrompt(p,1,p.scenes[0]??'Aitana adjusts a mechanism.','',undefined,undefined)
  assert.match(prompt,/whole object.*component/iu)
  assert.match(prompt,/tool.*scale/iu)
  assert.match(prompt,/gravity/iu)
  assert.match(prompt,/shape.*deform/iu)
})


void test('the native compiler binds only scoped approved prop designs to the actual composition and retains authored physical states outside dialogue',()=>{
  const png=Buffer.from('approved object'),sha256=createHash('sha256').update(png).digest('hex')
  const scene='[prop: small gear | brass rigid gear on the bench; component moves, housing stays supported] Aitana lifts the gear.'
  const p={ ...plan,scenes:[scene,plan.scenes[1]??'Other scene'],dialogue:['',''],durationSeconds:12,
    artReferences:[{ kind:'object' as const,name:'small gear',png,sha256,seriesId:'demo',version:'1',ordinal:1 },
      { kind:'object' as const,name:'later suitcase',png,sha256,seriesId:'demo',version:'1',ordinal:2 }] }
  const prompt=buildNikoShotPrompt(p,1,scene,'',undefined,undefined)
  assert.match(prompt,/<Subject 1> is the object small gear.*<Picture 1>/u)
  assert.match(prompt,/<Subject 1>.*fully_preserved.*design/u)
  assert.match(prompt,/small gear: brass rigid gear on the bench; component moves, housing stays supported/u)
  assert.doesNotMatch(prompt,/\[prop:|later suitcase|<Picture 3>/u)
})

void test('rejects malformed or duplicate physical prop metadata before a GPU lease',()=>{
  const p={ ...plan,scenes:['[prop: gear | brass][prop: gear | wooden] Aitana waits.'],dialogue:[''],durationSeconds:6 }
  assert.throws(()=>compileNikoTimeline(p),/prop.*duplicad/iu)
  assert.throws(()=>compileNikoTimeline({ ...p,scenes:['[prop: gear] Aitana waits.'] }),/prop.*inválid/iu)
})


void test('new same-setting one-actor cuts carry the exact approved object design into generation and verification',async()=>{
  const { prepareNikoAnchors }=await import('../src/local-h3-niko-anchors.ts')
  type Input=import('../src/local-h3-niko-anchors.ts').DrawSceneInput
  type Review=import('../src/local-h3-niko-anchors.ts').VerifyAnchorInput
  const root=await mkdtemp(join(tmpdir(),'phoenix-object-design-'))
  try{
    const p={ ...plan,durationSeconds:12,scenes:['[cast: Aitana] Aitana lifts only the lid.',
      '[cut] [cast: Aitana] [anchor: Same workshop, Aitana holds the round lid above the original box.] Aitana lowers the lid.'],dialogue:['',''] }
    const draws:Input[]=[],reviews:Review[]=[]
    const deps={ propDesignContinuityV1:true as const,drawGroup:async()=>Buffer.from('unexpected'),
      drawScene:async(input:Input)=>{draws.push(input);return Buffer.from('scene-'+input.ordinal)},
      verifyAnchor:async(input:Review)=>{reviews.push(input);return { status:'match' as const }},
      resolveSpeaker:async()=>Buffer.from('portrait'),lease:async<T>(fn:()=>Promise<T>)=>fn() }
    await prepareNikoAnchors(root,p,compileNikoTimeline(p),deps,new AbortController().signal)
    assert.equal(draws[1]?.designReference?.toString(),'scene-1')
    assert.equal(reviews.find(r=>r.ordinal===2)?.designReference?.toString(),'scene-1')
    assert.equal(draws[0]?.designReference,undefined)
  }finally{await rm(root,{ recursive:true,force:true })}
})

void test('opening holds the camera before a move but respects editorial discontinuities',async()=>{
  const { lockH3OpeningCamera }=await import('../src/local-h3-niko-production.ts')
  assert.equal(lockH3OpeningCamera('Mismo lugar. Acercamiento lento al reloj.'),true)
  assert.equal(lockH3OpeningCamera('Camera cuts to a wider angle.'),false)
  assert.equal(lockH3OpeningCamera('Contraplano del actor.'),false)
  assert.equal(lockH3OpeningCamera('Salto temporal.'),false)
})
