import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp,writeFile,mkdir,readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { buildNikoShotPrompt, buildNikoSpeechTimingDirective, produceNikoDirector, shotDelivery, type NikoProductionDeps } from '../src/local-h3-niko-production.ts'
const sha=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex')
test('one lease per take, visual verdict follows lease, resume reuses accepted AV',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-niko-'))
  try{
    const group=Buffer.from('group'), pin={ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:sha('model'),
      graphSha:sha('graph'),workerSha:sha('worker') }
    const plan={ workspace:root,imagePrompt:'Anime railway at dusk',
      videoPrompt:'Observe railway',scenes:['Look at the railway','Continue looking'],dialogue:['',''],
      nativeAudio:{ language:'Spanish',voice:'none',soundscape:'wind',music:'N/A' },durationSeconds:12 }
    const trace:string[]=[];let inside=false
    const media:string[]=[], phases:string[]=[]
    const deps:NikoProductionDeps={
      pin,
      drawGroup:async()=>group,
      preview:async (item)=>{
        assert.equal(inside,false)
        assert.equal(sha(item.data),item.sha)
        if(item.kind==='progress'){ phases.push(item.progress?.phase??'missing');return }
        if(item.kind==='candidate')trace.push('candidate-'+item.ordinal)
        media.push(item.kind==='accepted' || item.kind==='candidate' ? item.kind+'-'+item.ordinal : item.kind)
      },
      lease:async<T>(fn:()=>Promise<T>)=>{assert.ok(!inside);inside=true;try{return await fn()}finally{inside=false}},
      render:async(input)=>{
        assert.equal(inside,true)
        trace.push('render'+input.shotId)
        if(input.shotId==='shot-2'){assert.equal(input.predecessor?.accepted,true);assert.ok(input.predecessor?.latent.sha)}
        await mkdir(input.attemptRoot,{ recursive:true })
        const dir=join(input.attemptRoot,input.attemptId);await mkdir(dir)
        const v=join(dir,'take.mp4'),l=join(dir,'clip.safetensors'),
          vb=Buffer.from('video '+input.shotId),lb=Buffer.from('latent '+input.shotId)
        await writeFile(v,vb);await writeFile(l,lb)
        return { attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
          graphSha:sha('actual graph'),modelSha:pin.checkpointSha,runtimeSha:pin.workerSha,
          previousAcceptedLatentSha:input.predecessor?.latent.sha??null,status:'candidate' as const,
          video:{ path:v,sha:sha(vb),bytes:vb.length },
          latent:{ path:l,sha:sha(lb),bytes:lb.length,format:'niko-h3-av-safetensors' as const },
          fps:24,rawFrames:158,trimHeadFrames:input.predecessor?22:0,trimTailFrames:0,
          deliveredFrames:input.predecessor?136:158,audioSampleRate:32000,
          audioSamples:Math.round((input.predecessor?136:158)*32000/24) }
      },
      verify:async()=>{assert.equal(inside,false);trace.push('verify');return { picture:true,voice:true,tailSpeechFree:true }},
      assemble:async(paths,out)=>{assert.equal(inside,false);assert.equal(paths.length,2);await writeFile(out,'master')},
      reviewAssembledAudio:async(master,frames,clocks)=>{assert.equal(inside,false);assert.equal(await readFile(master,'utf8'),'master')
        assert.equal(frames,288);assert.deepEqual(clocks.map(c=>c.keepFrames),[158,130]);return 'Verified silent windows.' },
    }
    const signal=new AbortController().signal
    assert.deepEqual(await produceNikoDirector(root,plan,signal,deps),{ completed:1,total:2 })
    const final=await produceNikoDirector(root,plan,signal,deps);assert.equal(final.completed,2);assert.ok(final.master);assert.equal(final.finishWarning,'Verified silent windows.')
    assert.deepEqual(trace,['rendershot-1','candidate-1','verify','rendershot-2','candidate-2','verify'])
    assert.deepEqual(media,['reference','candidate-1','accepted-1','reference','accepted-1','candidate-2','accepted-2','assembly'])
    assert.deepEqual(phases,['references','rendering','review','references','rendering','review','assembly','review','done'])
    // A measured final-audio fault must not be delivered as an approved master or rerender silently.
    await assert.rejects(produceNikoDirector(root,plan,signal,{
      ...deps,reviewAssembledAudio:async()=>({ status:'needs-review' as const,warning:'Toma 1: repetición de sílaba detectada.' }),
    }),/NO ES ENTREGA APROBADA.*Toma 1/)
    assert.equal(await readFile(final.master!,'utf8'),'master')
    assert.equal(trace.filter(x=>x.startsWith('render')).length,2)
  }finally{await rm(root,{ recursive:true,force:true })}
})
for(const mode of ['normal','prequeue','persistent','ambiguous','queued','foreign','candidate','postqueue','ambient'] as const){
  test('Niko resume: '+mode,async()=>{
    const root=await mkdtemp(join(tmpdir(),'phoenix-niko-'))
    try{
      const group=Buffer.from('group'), pin={ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:sha('model'),
        graphSha:sha('graph'),workerSha:sha('worker') }
      const plan={ workspace:root,imagePrompt:'Anime railway at dusk',
        videoPrompt:'Observe railway',scenes:['Look at the railway','Continue looking'],dialogue:['',''],
        nativeAudio:{ language:'Spanish',voice:'none',soundscape:'wind',music:'N/A' },durationSeconds:12 }
      const trace:string[]=[];let inside=false, priorAttempt:string|undefined, drawCount=0, failures=0
      const deps:NikoProductionDeps={
        pin,
        drawGroup:async()=>{drawCount++;return group},
        lease:async<T>(fn:()=>Promise<T>)=>{assert.ok(!inside);inside=true;try{return await fn()}finally{inside=false}},
        render:async(input)=>{
          assert.equal(inside,true)
          if(mode!=='normal'&&mode!=='ambient'&&(!priorAttempt||mode==='persistent')){
            if(failures++>0)assert.notEqual(priorAttempt,input.attemptId)
            assert.equal(input.seed,42)
            assert.equal(input.shotId,'shot-1')
            priorAttempt=input.attemptId
            const attemptDir=join(input.attemptRoot,input.attemptId)
            await mkdir(attemptDir,{ recursive:true })
            if(mode==='postqueue'){
              const identity={ attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,
                planRevisionSha:input.planRevisionSha,runtimeSha:pin.workerSha,modelSha:pin.checkpointSha,graphSha:sha('actual graph'),previousAcceptedLatentSha:null }
              await writeFile(join(attemptDir,'attempt.json'),JSON.stringify({ ...identity,status:'prepared' }))
              await writeFile(join(attemptDir,'queued.json'),JSON.stringify({ ...identity,status:'queued',promptId:'12345678-1234-1234-1234-123456789abc' }))
              await writeFile(join(attemptDir,'comfy.log'),'worker ended after saving AV latent')
            }
            if(mode!=='ambiguous'&&mode!=='postqueue')await writeFile(join(attemptDir,'prequeue-failure.json'),JSON.stringify({
              attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
              runtimeSha:mode==='foreign'?sha('foreign'):pin.workerSha,modelSha:pin.checkpointSha,
              previousAcceptedLatentSha:null,status:'prequeue-failed',postStarted:false,workerClosed:true,
            }))
            if(mode==='queued')await writeFile(join(attemptDir,'queued.json'),'{}')
            if(mode==='candidate')await writeFile(join(attemptDir,'candidate.json'),'{}')
            throw Error('preflight failed')
          }
          assert.notEqual(input.attemptId,priorAttempt)
          trace.push('render'+input.shotId)
          if(input.shotId==='shot-2'){assert.equal(input.predecessor?.accepted,true);assert.ok(input.predecessor?.latent.sha)}
          await mkdir(input.attemptRoot,{ recursive:true })
          const dir=join(input.attemptRoot,input.attemptId);await mkdir(dir)
          const v=join(dir,'take.mp4'),l=join(dir,'clip.safetensors'),
            vb=Buffer.from('video '+input.shotId),lb=Buffer.from('latent '+input.shotId)
          await writeFile(v,vb);await writeFile(l,lb)
          const candidate={ attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
            graphSha:sha('actual graph'),modelSha:pin.checkpointSha,runtimeSha:pin.workerSha,
            previousAcceptedLatentSha:input.predecessor?.latent.sha??null,status:'candidate' as const,
            video:{ path:v,sha:sha(vb),bytes:vb.length },
            latent:{ path:l,sha:sha(lb),bytes:lb.length,format:'niko-h3-av-safetensors' as const },
            fps:24,rawFrames:158,trimHeadFrames:input.predecessor?22:0,trimTailFrames:0,
            deliveredFrames:input.predecessor?136:158,audioSampleRate:32000,
            audioSamples:Math.round((input.predecessor?136:158)*32000/24) }
          if(mode==='ambient')await writeFile(join(dir,'candidate.json'),JSON.stringify(candidate),{ flag:'wx' })
          return candidate
        },
        verify:async(input)=>{assert.equal(inside,false);trace.push('verify')
          if(mode==='ambient'&&input.candidate.shotId==='shot-2')return {
            picture:true,voice:true,tailSpeechFree:true,ambientSeam:{ status:'mismatch' as const,speechProof:{ prior:{ verified:true,line:'' },next:{ verified:true,line:'' } },measurement:{
              version:1 as const,previousVideoSha:input.prior!.sha,followingVideoSha:input.candidate.video.sha,
              previousFrames:158,followingFrames:136,speechFreeCertification:'caller-required' as const,
              passed:false,windowSamples:8000,previousRms:.008,nextRms:.002,deltaDb:20*Math.log10(.002/.008),boundaryStep:.01,
              previousEndFrame:158,nextStartFrame:0,previousEndSample:210667,nextStartSample:0 } } }
          return { picture:true,voice:true,tailSpeechFree:true }
        },
        assemble:async(paths,out)=>{assert.equal(inside,false);assert.equal(paths.length,2);await writeFile(out,'master')},
      }
      const signal=new AbortController().signal
      if(mode==='ambient'){
        assert.deepEqual(await produceNikoDirector(root,plan,signal,deps),{ completed:1,total:2 })
        await assert.rejects(produceNikoDirector(root,plan,signal,deps),/Empalme ac[uú]stico.*reparaci[oó]n localizada/iu)
        await assert.rejects(produceNikoDirector(root,plan,signal,deps),/Empalme ac[uú]stico.*reparaci[oó]n localizada/iu)
        assert.deepEqual(trace,['rendershot-1','verify','rendershot-2','verify'])
        return
      }
      if(mode!=='normal'&&mode!=='prequeue'&&mode!=='postqueue')await assert.rejects(produceNikoDirector(root,plan,signal,deps),
        mode==='persistent' ? /reintento de arranque/u : /preflight failed/u)
      if(mode==='persistent'){
        await assert.rejects(produceNikoDirector(root,plan,signal,deps),/reintento de arranque/u)
        assert.equal(failures,2)
        assert.equal(drawCount,1)
        return
      }
      if(mode==='candidate'){
        await assert.rejects(produceNikoDirector(root,plan,signal,deps),/Recibo o reloj/u)
        assert.equal(failures,1)
        return
      }
      if(mode==='ambiguous'||mode==='queued'||mode==='foreign'){
        await assert.rejects(produceNikoDirector(root,plan,signal,deps),/Intento previo incompleto/u)
        assert.equal(drawCount,1)
        assert.deepEqual(trace,[])
        return
      }
      assert.deepEqual(await produceNikoDirector(root,plan,signal,deps),{ completed:1,total:2 })
      const final=await produceNikoDirector(root,plan,signal,deps);assert.equal(final.completed,2);assert.ok(final.master)
      assert.deepEqual(trace,['rendershot-1','verify','rendershot-2','verify'])
      assert.equal(drawCount,1)
    }finally{await rm(root,{ recursive:true,force:true })}
  })

}

for(const sample of [
  { style:'2-D inked anime', past:'Ana, in her established green coat, watches the empty tracks.',
    present:'Ana waits, listening to soft rain.', future:'A silver train arrives with an air horn.',
    effect:'air horn', prop:'silver train', voice:'quiet warm voice' },
  { style:'stop-motion clay', past:'Milo, with the same yellow scarf, kneads by the cold oven.',
    present:'Milo closes the bakery door.', future:'A neon spaceship lands with a rocket hiss.',
    effect:'rocket hiss', prop:'neon spaceship', voice:'deep soft voice' },
]){
  test('shot compiler contains only the incident and sound assigned to the current take: '+sample.style,()=>{
    const speaker=sample.past.split(',')[0]!
    const plan={
      workspace:'test',imagePrompt:sample.past,videoPrompt:sample.past+' '+sample.future,
      scenes:[sample.past,sample.present,sample.future],dialogue:['Hola.','','Adiós.'],durationSeconds:18,
      visualStyle:sample.style,nativeAudio:{
        language:'Spanish',voice:'irrelevant ensemble voice',soundscape:'Rain, then '+sample.effect,music:'Reveal orchestra',
        shotAudio:[
          { soundscape:'quiet room tone',music:'N/A' }, { soundscape:'steady rain',music:'N/A' },
          { soundscape:sample.effect,music:'Reveal orchestra' },
        ],
      },
    }
    const first=buildNikoShotPrompt(plan,1,sample.past,'Hola.',speaker,sample.voice)
    assert.ok(first.includes(sample.style))
    assert.ok(first.includes(sample.past))
    assert.ok(first.includes(sample.voice))
    assert.ok(first.includes('quiet room tone'))
    assert.ok(!first.includes(sample.prop) && !first.includes(sample.effect) && !first.includes('Reveal orchestra'))
    assert.ok(!first.includes('Adiós.') && !first.includes('irrelevant ensemble voice'))
    const second=buildNikoShotPrompt(plan,2,sample.present,'')
    assert.ok(second.includes('steady rain') && second.includes('No spoken dialogue'))
    assert.ok(!second.includes(sample.past) && !second.includes(sample.effect) && !second.includes('<d>'))
    const third=buildNikoShotPrompt(plan,3,sample.future,'Adiós.',speaker,sample.voice)
    assert.ok(third.includes(sample.prop) && third.includes(sample.effect) && third.includes('Reveal orchestra'))
    const { shotAudio,...legacy }=plan.nativeAudio
    const score={ ...legacy,music:'Soft instrumental background throughout' }
    assert.ok(buildNikoShotPrompt({ ...plan,nativeAudio:score },2,sample.present,'').includes(score.music))
    assert.ok(!buildNikoShotPrompt({ ...plan,nativeAudio:{ ...score,shotAudio } },2,sample.present,'').includes(score.music))
    const late={ ...legacy,music:'Background only after reveal' }
    assert.ok(!buildNikoShotPrompt({ ...plan,nativeAudio:late },1,sample.past,'Hola.',speaker,sample.voice).includes(late.music))
    const old=buildNikoShotPrompt({ ...plan,nativeAudio:legacy },1,sample.past,'Hola.',speaker,sample.voice)
    assert.ok(!old.includes(sample.effect) && !old.includes('Reveal orchestra') && old.includes(sample.style))
    assert.throws(()=>buildNikoShotPrompt({ ...plan,nativeAudio:{ ...legacy,shotAudio:shotAudio.slice(0,1) } },1,sample.past,'Hola.'),
      /bloque de audio por toma/u)
  })
}

for(const mode of ['confirmed','uncertain','resolve-uncertain','exhausted','restart'] as const){
  test('bounded Niko quality retry: '+mode, async()=>{
    const root=await mkdtemp(join(tmpdir(),'niko-quality-'))
    const pin={ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:sha('model'),graphSha:sha('graph'),workerSha:sha('worker') }
    const plan={ workspace:root,imagePrompt:'An animated character in a dark room',videoPrompt:'End event with lightning',
      scenes:['Character looks to the doorway.','Lightning outside.'],dialogue:['',''],durationSeconds:12,
      nativeAudio:{ language:'Spanish',voice:'none',soundscape:'eventual thunder',music:'N/A' } }
    const draws:number[]=[]
    const rendered:Array<{ seed:number;prompt:string;shotId:string;attemptId:string }>=[]
    const ctl=new AbortController()
    let firstShotReviews=0
    const deps:NikoProductionDeps={
      pin,drawGroup:async()=>{draws.push(1);return Buffer.from('shared group')},
      lease:async fn=>fn(),
      render:async (input)=>{
        rendered.push(input)
        const dir=join(input.attemptRoot,input.attemptId)
        await mkdir(dir)
        const video=Buffer.from('video '+input.attemptId), latent=Buffer.from('latent '+input.attemptId)
        const videoPath=join(dir,'take.mp4'), latentPath=join(dir,'clip.safetensors')
        await writeFile(videoPath,video);await writeFile(latentPath,latent)
        const frames=input.predecessor?136:158
        const candidate={ attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,
          planRevisionSha:input.planRevisionSha,runtimeSha:pin.workerSha,modelSha:pin.checkpointSha,
          previousAcceptedLatentSha:input.predecessor?.latent.sha??null,status:'candidate' as const,graphSha:sha('graph real'),
          video:{ path:videoPath,sha:sha(video),bytes:video.length },
          latent:{ path:latentPath,sha:sha(latent),bytes:latent.length,format:'niko-h3-av-safetensors' as const },
          fps:24,rawFrames:158,trimHeadFrames:158-frames,trimTailFrames:0,deliveredFrames:frames,
          audioSampleRate:32000,audioSamples:Math.round(frames*32000/24) }
        await writeFile(join(dir,'candidate.json'),JSON.stringify(candidate))
        return candidate
      },
      verify:async ({ candidate })=>{
        if(candidate.shotId==='shot-1')firstShotReviews++
        if(candidate.shotId==='shot-2' || (mode==='resolve-uncertain'&&firstShotReviews===2) || (rendered.length===2 && mode!=='exhausted')){
          return { picture:true,voice:true,tailSpeechFree:true }
        }
        if(mode==='restart')ctl.abort(new Error('checkpoint interruption'))
        return { picture:false,voice:true,tailSpeechFree:true,confirmedMismatch:mode!=='uncertain'&&mode!=='resolve-uncertain',
          reason:'Never put this reason or future lightning into the render.' }
      },
      assemble:async (_paths,out)=>{await writeFile(out,'master')},
    }
    const run=(signal=new AbortController().signal)=>produceNikoDirector(root,plan,signal,deps)
    try{
      if(mode==='restart'){
        await assert.rejects(run(ctl.signal),/checkpoint interruption/u)
        assert.deepEqual(rendered.map(r=>r.seed),[42])
      }
      if(mode==='uncertain'||mode==='exhausted'){
        const expected={ code:'PHOENIX_H3_QA_TERMINAL',
          message:mode==='uncertain'?/No se pudo confirmar/u:/único reintento/u }
        await assert.rejects(run(),expected)
        await assert.rejects(run(),expected)
        if(mode==='uncertain'){await assert.rejects(run(),expected);assert.equal(firstShotReviews,2)}
        assert.deepEqual(rendered.map(r=>r.seed),mode==='uncertain'?[42]:[42,43])
      }else if(mode==='resolve-uncertain'){
        assert.equal((await run()).completed,1);assert.equal(firstShotReviews,2);assert.equal(rendered.length,1)
        assert.equal((await run()).completed,2);assert.deepEqual(rendered.map(r=>r.seed),[42,42])
      }else{
        assert.equal((await run()).completed,1)
        assert.equal((await run()).completed,2)
        assert.deepEqual(rendered.map(r=>[r.shotId,r.seed]),[['shot-1',42],['shot-1',43],['shot-2',42]])
      }
      if(rendered[1]&&mode!=='resolve-uncertain'){
        assert.equal(rendered[0]!.prompt,rendered[1].prompt)
        assert.notEqual(rendered[0]!.attemptId,rendered[1].attemptId)
      }
      assert.ok(!rendered[0]!.prompt.includes('lightning'))
      assert.equal(draws.length,1)
    }finally{await rm(root,{ recursive:true,force:true })}
  })
}

test('adds a concrete speech deadline to every continuing spoken take, not only trimmed tails',()=>{
  const line='Nadie sube a las once. Solo baja.'
  const directive=buildNikoSpeechTimingDirective(136,136,true,line)
  assert.match(directive,/4\.25 seconds/u)
  assert.match(directive,/1\.42 seconds/u)
  assert.match(directive,/visible/u)
  assert.equal(buildNikoSpeechTimingDirective(136,136,true,''),'')
  assert.match(buildNikoSpeechTimingDirective(158,142,false,line),/5\.34 seconds/u)
})

for(const mode of ['fresh','legacy','legacy-started','tampered','uncertain'] as const){
  test('adaptive overlap: '+mode+' preserves accepted video and exact join across turns',async()=>{
    const root=await mkdtemp(join(tmpdir(),'niko-adaptive-'))
    try{
      const pin={ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:sha('model'),graphSha:sha('graph'),workerSha:sha('worker') }
      const plan={ workspace:root,imagePrompt:'Ana stands on the platform.',videoPrompt:'Ana waits and walks.',
        scenes:['Ana waits.','Ana smiles [speaker: Ana] Hola.','Ana walks toward the stairs.'],
        dialogue:['','Hola.',''],durationSeconds:18,
        nativeAudio:{ language:'Spanish',voice:'adult female',soundscape:'rain',music:'N/A' } }
      const trace:string[]=[];let old=mode==='legacy'||mode==='legacy-started';let revision:string|undefined;let episodeId:string|undefined
      const deps:NikoProductionDeps={ pin,drawGroup:async()=>Buffer.from('group'),resolveSpeaker:async()=>Buffer.from('portrait'),
        lease:async fn=>fn(),
        render:async (input)=>{
          trace.push(input.shotId)
          revision=input.planRevisionSha;episodeId=input.episodeId
          if(input.shotId==='shot-2')assert.ok(input.predecessor)
          if(input.shotId==='shot-3'){assert.equal(input.predecessor,undefined);assert.match(input.prompt,/Intentional camera cut/u)}
          const dir=join(input.attemptRoot,input.attemptId);await mkdir(dir)
          const v=join(dir,'take.mp4'),l=join(dir,'av.safetensors'),vb=Buffer.from('video'+input.attemptId),lb=Buffer.from('latent'+input.attemptId)
          await writeFile(v,vb);await writeFile(l,lb)
          const frames=input.predecessor?136:158
          const candidate={ attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
            graphSha:sha('graph'),modelSha:pin.checkpointSha,runtimeSha:pin.workerSha,previousAcceptedLatentSha:input.predecessor?.latent.sha??null,
            status:'candidate' as const,video:{ path:v,sha:sha(vb),bytes:vb.length },latent:{ path:l,sha:sha(lb),bytes:lb.length,format:'niko-h3-av-safetensors' as const },
            fps:24,rawFrames:158,trimHeadFrames:158-frames,trimTailFrames:0,deliveredFrames:frames,
            audioSampleRate:32000,audioSamples:Math.round(frames*32000/24) }
          await writeFile(join(dir,'candidate.json'),JSON.stringify(candidate));return candidate
        },
        verify:async ({ candidate,followingContinuation,prior })=>{
          if(candidate.shotId==='shot-2'){
            assert.equal(followingContinuation,true)
            if(old)return { picture:true,voice:true,tailSpeechFree:false,confirmedMismatch:true,
              reason:'Voz correcta, pero cruza el margen de continuidad: 5.12s > 4.75s.' }
            return { picture:mode!=='uncertain',voice:true,tailSpeechFree:false,confirmedMismatch:mode!=='uncertain',
              lateOverlap:{ start:1.25,end:5.12 } }
          }
          if(candidate.shotId==='shot-3')assert.ok(prior)
          return { picture:true,voice:true,tailSpeechFree:true }
        },
        assemble:async(paths,out,frames,clocks)=>{
          assert.equal(paths.length,3);assert.equal(frames,434);assert.deepEqual(clocks.map(c=>c.keepFrames),[158,136,140])
          await writeFile(out,'master')
        },
      }
      const run=()=>produceNikoDirector(root,plan,new AbortController().signal,deps)
      assert.deepEqual(await run(),{ completed:1,total:3 })
      if(mode==='uncertain'){
        await assert.rejects(run(),/No se pudo confirmar.*video_media_inspect.*video\.mp4.*SHA-256: [a-f0-9]{64}/u)
        assert.deepEqual(trace,['shot-1','shot-2']);return
      }
      if(old){
        await assert.rejects(run(),/único reintento/u);old=false
        assert.deepEqual(trace,['shot-1','shot-2','shot-2'])
        if(mode==='legacy-started'){
          const dir=join(root,episodeId!)
          const pointer=JSON.parse(await readFile(join(dir,'shot-2.json'),'utf8')) as { attemptId:string }
          const attemptDir=join(dir,'h3-receipts-v1','attempts',pointer.attemptId)
          const oldVerdict=JSON.parse(await readFile(join(attemptDir,'confirmed-mismatch.json'),'utf8')) as Record<string,unknown>
          const { reason:_, ...identity }=oldVerdict
          await writeFile(join(attemptDir,'late-overlap-reverification.json'),JSON.stringify({ ...identity,status:'reverification-started' }))
          await writeFile(join(attemptDir,'late-overlap-reverification-v2.json'),JSON.stringify({ ...identity,verifier:'focused-visual-v2',status:'reverification-started' }))
          await writeFile(join(attemptDir,'late-overlap-reverification-v2-result.json'),JSON.stringify({ ...identity,verifier:'focused-visual-v2',status:'reverification-result',check:{ picture:false,voice:true,tailSpeechFree:false,confirmedMismatch:true,reason:'Escena: evidencia no válida.' } }))
        }
      }
      assert.deepEqual(await run(),{ completed:2,total:3 })
      assert.ok(revision&&episodeId)
      const marker=join(root,episodeId,'join-override-2.json')
      if(mode==='tampered'){
        await writeFile(marker,JSON.stringify({ version:1,ordinal:2,planRevisionSha:revision }))
        await assert.rejects(run(),/Recibo de unión alterado/u);return
      }
      const final=await run();assert.ok(final.master);assert.ok(final.finishWarning)
      assert.deepEqual(trace,(mode==='legacy'||mode==='legacy-started')?['shot-1','shot-2','shot-2','shot-3']:['shot-1','shot-2','shot-3'])
      await run();assert.equal(trace.at(-1),'shot-3')
    }finally{await rm(root,{ recursive:true,force:true })}
  })
}

test('final verified short phrase preserves actual rendered tail and master on restart',async()=>{
  const root=await mkdtemp(join(tmpdir(),'niko-tail-'))
  try{
    const pin={ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:sha('model'),graphSha:sha('graph'),workerSha:sha('worker') }
    const plan={ workspace:root,imagePrompt:'Mira opens a book',videoPrompt:'Mira opens a book',scenes:['Mira opens a book [speaker: Mira] Qué extraño.'],dialogue:['Qué extraño'],durationSeconds:6,
      nativeAudio:{ language:'Spanish',voice:'young female',soundscape:'library',music:'N/A' } }
    let renders=0,verifies=0,assemblies=0
    const deps:NikoProductionDeps={ pin,drawGroup:async()=>Buffer.from('group'),resolveSpeaker:async()=>Buffer.from('portrait'),lease:async f=>f(),
      render:async (input)=>{
        renders++; const dir=join(input.attemptRoot,input.attemptId);await mkdir(dir)
        const v=join(dir,'take.mp4'),l=join(dir,'av.safetensors'),vb=Buffer.from('video'),lb=Buffer.from('latent')
        await writeFile(v,vb);await writeFile(l,lb)
        const c={ attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
          graphSha:sha('graph'),modelSha:pin.checkpointSha,runtimeSha:pin.workerSha,previousAcceptedLatentSha:null,status:'candidate' as const,
          video:{ path:v,sha:sha(vb),bytes:vb.length },latent:{ path:l,sha:sha(lb),bytes:lb.length,format:'niko-h3-av-safetensors' as const },
          fps:24,rawFrames:158,trimHeadFrames:0,trimTailFrames:0,deliveredFrames:158,audioSampleRate:32000,audioSamples:210667 }
        await writeFile(join(dir,'candidate.json'),JSON.stringify(c)); return c
      },
      verify:async()=>{verifies++;return { picture:true,voice:true,tailSpeechFree:false,confirmedMismatch:true,
        lateTail:{ start:3.78,end:6.22 } }},
      assemble:async(_paths,out,frames,clocks)=>{assemblies++;assert.equal(frames,152);assert.equal(clocks[0]?.keepFrames,152);await writeFile(out,'master')},
    }
    const run=()=>produceNikoDirector(root,plan,new AbortController().signal,deps)
    const final=await run();assert.ok(final.master);assert.match(final.finishWarning??'',/6\.333/u)
    assert.equal(renders,1);assert.equal(verifies,1);assert.equal(assemblies,1)
    const replay=await run();assert.equal(replay.master,final.master);assert.match(replay.finishWarning??'',/6\.333/u)
    assert.equal(renders,1);assert.equal(verifies,1);assert.equal(assemblies,1)
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('a one-shot editorial repair emits its action and literal line once, without speaker metadata leaking',()=>{
  const line='Entonces deberíamos venir más seguido.'
  const scene='Marco smiles and speaks: [speaker: Marco] Editorial repair: keep the cup on the table.'
  const plan={ workspace:'unused',imagePrompt:'Cafe',videoPrompt:scene,scenes:[scene],dialogue:[line],durationSeconds:6,
    nativeAudio:{ language:'Spanish',voice:'warm adult male',soundscape:'quiet café',music:'N/A' } }
  const guided=(seconds:number,continuation=false)=>buildNikoShotPrompt(plan,1,scene,line,'Marco',undefined,{
    cast:['Marco'],speakerReference:false,continuation,deliveredFrames:158,keepFrames:144,followingContinuation:false,actorSeconds:seconds })
  assert.ok(guided(3.52).includes('[0.00s-3.52s]'))
  assert.ok(guided(3.52,true).includes('[0.92s-4.44s]'))
  assert.throws(()=>guided(7),/guía vocal/u)
  const prompt=buildNikoShotPrompt(plan,1,scene,line,'Marco')
  assert.equal(prompt.match(/Editorial repair:/gu)?.length,1)
  assert.equal(prompt.includes('[speaker:'),false)
  assert.equal(prompt.match(/Entonces deberíamos venir más seguido\./gu)?.length,1)
  assert.ok(prompt.includes('<d>[Spanish] '+line+'</d>'))
})

test('short speech has a single utterance and a physical quiet tail instead of filling all available time',()=>{
  const line='El último tren se fue.'
  const directive=buildNikoSpeechTimingDirective(158,142,false,line)
  assert.match(directive,/single utterance/u)
  assert.match(directive,/approximately [0-9.]+ seconds/u)
  assert.match(directive,/quiet breathing/u)
  assert.match(directive,/5\.34 seconds/u)
  assert.equal(directive.includes(line),false)
  const long=buildNikoSpeechTimingDirective(158,142,false,'Esta es una frase extensa que requiere respirar y hablar con naturalidad.')
  assert.match(long,/5\.34 seconds/u)
  assert.match(long,/single utterance/u)
})

test('native Ref2VA director uses the six-section proven workflow with stable speaker and exact audio windows',()=>{
  const line='Mira la puerta.'
  const plan={ workspace:'test',imagePrompt:'Ana left, Luis center, Vera right',videoPrompt:'A quiet station',
    scenes:['Ana glances at the clock.','Luis looks at the door. [speaker: Luis] He lowers his gaze.'],dialogue:['Se apagó la luz.',line],
    durationSeconds:12,visualStyle:'Hand-drawn anime',speakerVoices:[{ speaker:'Ana',voice:'adult female' },{ speaker:'Luis',voice:'adult male' }],
    nativeAudio:{ language:'Spanish',voice:'adult male',soundscape:'quiet wind room tone',music:'N/A',
      shotAudio:[{ soundscape:'quiet wind',music:'N/A' },{ soundscape:'quiet wind',music:'N/A' }] } }
  const prompt=buildNikoShotPrompt(plan,2,plan.scenes[1]!,line,'Luis','adult male',{
    cast:['Ana','Luis','Vera'],speakerReference:true,continuation:true,deliveredFrames:136,keepFrames:136,followingContinuation:true,anchorDescription:'Ana green coat, Luis brown coat and round glasses, Vera purple coat.' })
  const sections=['subject_definitions','summary','retention_analysis','detailed_description','overall_soundscape','non_diegetic_music']
  assert.deepEqual([...prompt.matchAll(/^([a-z_]+):$/gmu)].map(m=>m[1]),sections)
  assert.match(prompt,/<Subject 2>.*Luis.*<Picture 2>/u)
  assert.match(prompt,/<Subject 2> \(S2\).*<d>\[Spanish\] Mira la puerta\.<\/d>/u)
  assert.match(prompt,/\[0s-2\.92s\]/u)
  assert.match(prompt,/Ana green coat, Luis brown coat and round glasses, Vera purple coat\./u)
  assert.match(prompt,/\[2\.92s-[0-9.]+s\]/u)
  assert.equal(prompt.split(line).length-1,1)
  assert.ok(prompt.indexOf('He lowers his gaze.')>prompt.indexOf('</d>'))
  assert.ok(!prompt.includes('Se apagó la luz.'))
})

test('speech direction after the speaker marker belongs inside the spoken window, not the silent tail',()=>{
  const scene='Two travelers face each other. [speaker: Ella] She lifts her eyes to him and speaks softly; he listens silently. She folds her arms afterward.'
  const line='Se apagó la luz'
  const plan={ workspace:'test',imagePrompt:'Two travelers face each other.',videoPrompt:'Night station',
    scenes:[scene,'He looks at the door.'],dialogue:[line,''],durationSeconds:12,
    nativeAudio:{ language:'Spanish',voice:'adult female',soundscape:'quiet wind',music:'N/A' } }
  const prompt=buildNikoShotPrompt(plan,1,scene,line,'Ella','adult female',{
    cast:['Ella','El'],speakerReference:true,continuation:false,deliveredFrames:158,keepFrames:158,followingContinuation:true })
  const speechStart=prompt.indexOf('[2.00s-3.67s]')
  const tailStart=prompt.indexOf('[3.67s-6.58s]')
  assert.ok(speechStart>=0&&tailStart>speechStart)
  assert.ok(prompt.indexOf('speaks softly')>speechStart&&prompt.indexOf('speaks softly')<tailStart)
  assert.ok(prompt.indexOf('She folds her arms afterward.')>tailStart)
  assert.equal(prompt.split(line).length-1,1)
})

test('director-only cast and anchor syntax never enters H3 spoken directions',()=>{
  const name='Cient\u00edfico',line='No lo toques.'
  const scene='[cut][anchor: Man waits by microscope][cast: '+name+'] He stops her wrist. [speaker: '+name+']'
  const plan={ workspace:'test',imagePrompt:'Lab',videoPrompt:'Lab story',scenes:['She looks.',scene],
    dialogue:['Est\u00e1 vivo.',line],durationSeconds:12,
    speakerVoices:[{ speaker:name,voice:'adult male' }],
    nativeAudio:{ language:'Spanish',voice:'adult male',soundscape:'equipment hum',music:'N/A' } }
  const prompt=buildNikoShotPrompt(plan,2,scene,line,name,'adult male',{
    cast:[name],speakerReference:true,continuation:false,deliveredFrames:158,keepFrames:144,
    followingContinuation:false,openingGuide:true,anchorDescription:'Man waits by microscope' })
  const detail=prompt.split('detailed_description:\n')[1]!.split('\n\noverall_soundscape:')[0]!
  assert.doesNotMatch(detail,/\[(?:cast:|anchor:|cut\]|speaker:)/iu)
  assert.doesNotMatch(detail,new RegExp(name,'u'))
  assert.match(detail,/<Subject 1> \(S1\).*<d>\[Spanish\] No lo toques\.<\/d>/u)
  assert.match(detail,/He stops her wrist\./u)
  assert.match(prompt,/Approved opening details: Man waits by microscope/u)
  assert.equal(prompt.split(line).length-1,1)
})


test('new retained-event contract schedules dramatic sound in the retained interval, not the discarded handle',()=>{
  const plan={ workspace:'test',imagePrompt:'A rainy lighthouse',videoPrompt:'The man reacts',durationSeconds:12,
    scenes:['Elena holds the key.','[speaker: Tomas] Tomas answers quietly. A distant thunderclap rolls away.'],
    dialogue:['','Open it.'],nativeAudio:{ language:'English',voice:'older male',soundscape:'rain',music:'N/A' },retainedEventContract:true as const }
  const context={ cast:['Tomas'],speakerReference:true,continuation:false,deliveredFrames:158,keepFrames:144,followingContinuation:false }
  const prompt=buildNikoShotPrompt(plan,2,plan.scenes[1]!,plan.dialogue[1]!,'Tomas','older male',context)
  assert.match(prompt,/s-6\.00s\] A distant thunderclap rolls away\./)
  assert.match(prompt,/natural sound decays resolve by 6\.00s/)
  assert.match(prompt,/\[6\.00s-6\.58s\] Preserve the resulting still state and steady environmental ambience only/)
  assert.equal((prompt.match(/<d>/g)??[]).length,1)
})
test('unresolved causal seam preserves candidate but cannot deliver a verified master',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-niko-'))
  try{
    const group=Buffer.from('group'), pin={ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:sha('model'),
      graphSha:sha('graph'),workerSha:sha('worker') }
    const plan={ workspace:root,imagePrompt:'Anime railway at dusk',
      videoPrompt:'Observe railway',scenes:['Look at the railway','Continue looking'],dialogue:['',''],
      nativeAudio:{ language:'Spanish',voice:'none',soundscape:'wind',music:'N/A' },durationSeconds:12 }
    const trace:string[]=[];let inside=false
    const media:string[]=[], phases:string[]=[]
    const deps:NikoProductionDeps={
      pin,
      drawGroup:async()=>group,
      preview:async (item)=>{
        assert.equal(inside,false)
        assert.equal(sha(item.data),item.sha)
        if(item.kind==='progress'){ phases.push(item.progress?.phase??'missing');return }
        if(item.kind==='candidate')trace.push('candidate-'+item.ordinal)
        media.push(item.kind==='accepted' || item.kind==='candidate' ? item.kind+'-'+item.ordinal : item.kind)
      },
      lease:async<T>(fn:()=>Promise<T>)=>{assert.ok(!inside);inside=true;try{return await fn()}finally{inside=false}},
      render:async(input)=>{
        assert.equal(inside,true)
        trace.push('render'+input.shotId)
        if(input.shotId==='shot-2'){assert.equal(input.predecessor?.accepted,true);assert.ok(input.predecessor?.latent.sha)}
        await mkdir(input.attemptRoot,{ recursive:true })
        const dir=join(input.attemptRoot,input.attemptId);await mkdir(dir)
        const v=join(dir,'take.mp4'),l=join(dir,'clip.safetensors'),
          vb=Buffer.from('video '+input.shotId),lb=Buffer.from('latent '+input.shotId)
        await writeFile(v,vb);await writeFile(l,lb)
        return { attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
          graphSha:sha('actual graph'),modelSha:pin.checkpointSha,runtimeSha:pin.workerSha,
          previousAcceptedLatentSha:input.predecessor?.latent.sha??null,status:'candidate' as const,
          video:{ path:v,sha:sha(vb),bytes:vb.length },
          latent:{ path:l,sha:sha(lb),bytes:lb.length,format:'niko-h3-av-safetensors' as const },
          fps:24,rawFrames:158,trimHeadFrames:input.predecessor?22:0,trimTailFrames:0,
          deliveredFrames:input.predecessor?136:158,audioSampleRate:32000,
          audioSamples:Math.round((input.predecessor?136:158)*32000/24) }
      },
      verify:async()=>{assert.equal(inside,false);trace.push('verify');return { picture:true,voice:true,tailSpeechFree:true }},
      assemble:async(paths,out)=>{assert.equal(inside,false);assert.equal(paths.length,2);await writeFile(out,'master')},
      reviewAssembledVisual:async()=>({ status:'blocked' as const,boundaries:[144],reason:'Required transfer was not observed.' }),
    }
    const signal=new AbortController().signal
    assert.deepEqual(await produceNikoDirector(root,plan,signal,deps),{ completed:1,total:2 })
    await assert.rejects(produceNikoDirector(root,plan,signal,deps),/Required transfer was not observed/u)
    await assert.rejects(produceNikoDirector(root,plan,signal,deps),/Required transfer was not observed/u)
    assert.deepEqual(trace,['rendershot-1','candidate-1','verify','rendershot-2','candidate-2','verify'])
    assert.equal(media.filter(m=>m==='assembly').length,1)
    assert.ok(!phases.includes('done'));assert.equal(trace.filter(t=>t.startsWith('render')).length,2)
  }finally{await rm(root,{ recursive:true,force:true })}
})


test('semantic causal preflight rejects a missing physical action before drawing or leasing GPU',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-niko-causal-'))
  try{
    let drawn=0,leased=0
    const plan={ workspace:root,imagePrompt:'Woman holds a cup',videoPrompt:'She gives the cup to the man',
      scenes:['She extends the cup but keeps holding it','The man is already holding the cup'],dialogue:['',''],
      nativeAudio:{ language:'Spanish',voice:'none',soundscape:'wind',music:'N/A' },durationSeconds:12 }
    const deps:NikoProductionDeps={
      pin:{ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:sha('model'),graphSha:sha('graph'),workerSha:sha('worker') },
      reviewPlan:async(p)=>{assert.deepEqual(p.scenes,plan.scenes);throw Error('Missing causal transfer')},
      drawGroup:async()=>{drawn++;throw Error('Unexpected draw')},
      lease:async<T>(fn:()=>Promise<T>)=>{leased++;return fn()},
      render:async()=>{throw Error('Unexpected render')},verify:async()=>{throw Error('Unexpected verify')},
      assemble:async()=>{throw Error('Unexpected assemble')},
    }
    await assert.rejects(produceNikoDirector(root,plan,new AbortController().signal,deps),/Missing causal transfer/u)
    assert.equal(drawn,0);assert.equal(leased,0)
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('visual-only custody evidence prevents prop teleportation without telling the speaker to repeat it',()=>{
  const plan={ workspace:'test',imagePrompt:'A rainy lighthouse',videoPrompt:'The man reacts',durationSeconds:12,
    scenes:['Elena holds the key.','[speaker: Tomas] Tomas answers quietly.'],dialogue:['','No lo sé.'],
    nativeAudio:{ language:'Spanish',voice:'older male',soundscape:'rain',music:'N/A' } }
  const context={ cast:['Tomas'],speakerReference:true,continuation:false,deliveredFrames:158,keepFrames:144,followingContinuation:false,
    physicalCustody:'key was last observed held by woman in green coat in shot 1.',repairCustody:true }
  const prompt=buildNikoShotPrompt(plan,2,plan.scenes[1]!,plan.dialogue[1]!,'Tomas','older male',context)
  const retention=prompt.split('retention_analysis:\n')[1]?.split('detailed_description:\n')[0]??''
  assert.match(retention,/key was last observed held by woman in green coat/)
  assert.match(retention,/authored visible handover changes possession/)
  assert.equal((prompt.match(/<d>/g)??[]).length,1)
  assert.equal(prompt.split('No lo sé.').length-1,1)
})

test('allocates a natural pause budget for a multi-phrase line instead of starting two seconds late',()=>{
  const line='Muchas gracias, mocita. Justo lo que necesitaba.'
  const scene='The man holds his cup, looks at the woman and smiles. [speaker: Senor] He nods gently.'
  const plan={ workspace:'test',imagePrompt:'Cafe',videoPrompt:'A cup changes hands.',scenes:['Offer the cup.',scene],dialogue:['Aqui tiene.',line],durationSeconds:12,
    nativeAudio:{ language:'es-419',voice:'adult male',soundscape:'quiet room',music:'N/A' } }
  const prompt=buildNikoShotPrompt(plan,2,scene,line,'Senor','adult male',{
    cast:['Senor'],speakerReference:true,continuation:false,deliveredFrames:158,keepFrames:144,followingContinuation:false,openingGuide:true })
  const windows=[...prompt.matchAll(/\[([\d.]+)s-([\d.]+)s\]/gu)]
  assert.ok(Number(windows[1]?.[1])<=1)
  assert.ok(Number(windows[1]?.[2])<=5.42)
  assert.ok(Number(windows[1]?.[2])-Number(windows[1]?.[1])>=3.9)
  assert.equal(prompt.split(line).length-1,1)
  assert.match(prompt,/natural pace/u)
})

test('original AnyFlow pilot emits one natural literal without token-like dialogue labels',()=>{
  const line='Se apagó la luz.'
  const scene='Ana glances at the clock. [speaker: Ana] She clenches her hand and speaks with a worried voice; Luis raises his eyebrows. Luis and Vera listen silently.'
  const plan={ workspace:'test',imagePrompt:'Ana left, Luis center, Vera right',videoPrompt:'A quiet station',scenes:[scene],dialogue:[line],durationSeconds:6,
    nativeAudio:{ language:'Spanish',voice:'adult female Latin American Spanish',soundscape:'quiet room tone',music:'N/A' } }
  const context={ cast:['Ana','Luis','Vera'],speakerReference:true,continuation:false,deliveredFrames:158,keepFrames:144,followingContinuation:false,plainDialogue:true }
  const prompt=buildNikoShotPrompt(plan,1,scene,line,'Ana',undefined,context)
  assert.equal(prompt.split(line).length-1,1)
  assert.match(prompt,/<Subject 1> Ana says exactly once/u)
  assert.ok(prompt.includes('"'+line+'"'))
  assert.doesNotMatch(prompt,/<d>|\[Spanish\]|\(S1\)/u)
  assert.match(prompt,/Luis and Vera listen silently/u)
  assert.match(prompt,/worried voice/u)
  assert.match(prompt,/clenches her hand/u)
  assert.match(prompt,/Luis raises his eyebrows/u)
  assert.match(prompt,/same single utterance, not extra dialogue/u)
  assert.ok(prompt.indexOf('worried voice')<prompt.indexOf('Luis and Vera listen silently'))
  assert.match(buildNikoShotPrompt(plan,1,scene,line,'Ana',undefined,{ ...context,plainDialogue:false }),/<d>\[Spanish\]/u)
})

test('speaker-safe shot compiler protects the actual vocal window and preserves later physical action',()=>{
  const line='The delivery is here.'
  const scene='[speaker: Ana] Ana faces the camera and says the line. After speaking, she raises the parcel to the shelf.'
  const plan={ workspace:'test',imagePrompt:'Ana with a parcel',videoPrompt:'A quiet workshop',scenes:[scene,'The door opens.'],
    dialogue:[line,''],durationSeconds:12,nativeAudio:{ language:'English',voice:'adult female',soundscape:'room tone',music:'N/A' } }
  for(const continuation of [false,true]){
    const prompt=buildNikoShotPrompt(plan,1,scene,line,'Ana',undefined,{
      cast:['Ana'],speakerReference:true,continuation,deliveredFrames:158,keepFrames:144,followingContinuation:false,
      actorSeconds:3.2,plainDialogue:true })
    const detail=prompt.split('detailed_description:\n')[1]!.split('overall_soundscape:')[0]!
    const finish=continuation?'4.12s':'3.20s'
    assert.ok(detail.includes('Keep the speaking mouth unobstructed throughout the entire supplied voice window.'))
    assert.ok(detail.includes('Only non-occluding gestures during speech'))
    assert.ok(detail.includes('After the complete line at '+finish+' execute any deferred physical action'))
    assert.ok(detail.indexOf('raises the parcel')>detail.indexOf('['+finish+'-'))
    assert.equal(prompt.split(line).length-1,1)
    assert.doesNotMatch(detail,/Mañango|blanket|manta/u)
  }
  const noVoice=buildNikoShotPrompt({ ...plan,dialogue:['',''] },1,'She raises the parcel.','')
  assert.doesNotMatch(noVoice,/speaking mouth unobstructed/u)
})

test('a later murmur after a speaker marker is confined to the sole utterance, never the quiet tail',()=>{
  const scene="[speaker: Elena] The fluorescent light flickers and passengers drift past with closed lips. Elena's mouth is visible as she stares at the watch and murmurs to Tomas. The passengers keep walking. She closes her mouth."
  const line='Sus agujas van al revés.'
  const plan={ workspace:'test',imagePrompt:'Two siblings in a station',videoPrompt:'Night station',scenes:[scene,'Train arrives'],dialogue:[line,''],durationSeconds:12,
    nativeAudio:{ language:'Spanish',voice:'adult female',soundscape:'station ambience',music:'N/A' } }
  const context={ cast:['Elena','Tomas'],speakerReference:true,continuation:false,deliveredFrames:158,keepFrames:144,followingContinuation:false,plainDialogue:true }
  for(const plainDialogue of [true,false]){
    const prompt=buildNikoShotPrompt(plan,1,scene,line,'Elena',undefined,{ ...context,plainDialogue })
    const detail=prompt.split('detailed_description:\n')[1]!.split('overall_soundscape:')[0]!
    const windows=[...detail.matchAll(/\[\d+(?:\.\d+)?s-\d+(?:\.\d+)?s\]/gu)]
    assert.equal(prompt.split(line).length-1,1)
    assert.ok(windows.length>=3)
    const start=windows[1]!.index!,end=windows[2]!.index!
    assert.ok(detail.indexOf('fluorescent light flickers')<start)
    assert.ok(detail.indexOf('murmurs to Tomas')>start&&detail.indexOf('murmurs to Tomas')<end)
    assert.ok(detail.indexOf('The passengers keep walking')>end)
    assert.doesNotMatch(detail.slice(end),/murmurs|speaks|whispers/u)
  }
})

test('speech direction immediately before the marker is not a second pre-dialogue utterance',()=>{
  const scene='Ana glances at the door. Ana whispers. [speaker: Ana] Luis listens without speaking. Ana lowers her gaze.'
  const line='Vamos.'
  const plan={ workspace:'test',imagePrompt:'Two people',videoPrompt:'Night station',scenes:[scene,'Train arrives'],dialogue:[line,''],durationSeconds:12,
    nativeAudio:{ language:'Spanish',voice:'adult female',soundscape:'station ambience',music:'N/A' } }
  const prompt=buildNikoShotPrompt(plan,1,scene,line,'Ana',undefined,{ cast:['Ana','Luis'],speakerReference:true,continuation:false,deliveredFrames:158,keepFrames:144,followingContinuation:false,plainDialogue:true })
  const detail=prompt.split('detailed_description:\n')[1]!.split('overall_soundscape:')[0]!
  const windows=[...detail.matchAll(/\[\d+(?:\.\d+)?s-\d+(?:\.\d+)?s\]/gu)]
  assert.ok(detail.indexOf('Ana glances')<windows[1]!.index!)
  assert.ok(detail.indexOf('Ana whispers')>windows[1]!.index!&&detail.indexOf('Ana whispers')<windows[2]!.index!)
  assert.ok(detail.indexOf('Luis listens without speaking')>windows[2]!.index!)
  assert.equal(prompt.split(line).length-1,1)
})

test('targeted vocal repair can change only explicit delivery, never casting or spoken words',()=>{
  const scene='Actor lowers head [delivery: gentle sadness].',line='Hola.'
  assert.equal(shotDelivery(scene,line,{ ordinal:3,direction:'Keep body and camera exactly.' }),'gentle sadness')
  assert.equal(shotDelivery(scene,line,{ ordinal:3,direction:'Preserve the scene. [delivery: measured clear articulation]' }),'measured clear articulation')
  assert.equal(shotDelivery(scene,line,{ ordinal:3,direction:'Preserve action',replacementScene:'Actor lowers head. [delivery: warm reassurance]' }),'warm reassurance')
  assert.throws(()=>shotDelivery(scene,line,{ ordinal:3,direction:'[delivery: slow]',replacementScene:'Actor pauses. [delivery: fast]' }),/indicaci.n/u)
})

test('Original keeps voice metadata outside speech and ends the speaking interval on the exact literal',()=>{
  const line='Hola, soy Ken. Hoy armo algo grande.'
  const scene='Ken turns. [speaker: Ken] Ken habla con los brazos alzados.'
  const voice='Voz masculina de caricatura, tono jugueton, espanol latinoamericano neutro.'
  const plan={ workspace:'test',imagePrompt:'Ken',videoPrompt:'Ken turns.',scenes:[scene],dialogue:[line],durationSeconds:6,
    nativeAudio:{ language:'Spanish',voice,soundscape:'Room tone',music:'N/A' } }
  for(const guide of [{},{ actorSeconds:3 }]){
    const prompt=buildNikoShotPrompt(plan,1,scene,line,'Ken',voice,{ ...guide,cast:['Ken'],speakerReference:true,continuation:false,
      deliveredFrames:158,keepFrames:144,followingContinuation:false,plainDialogue:true })
    assert.equal(prompt.split(line).length,2)
    assert.ok(prompt.split('summary:')[0]?.includes(voice))
    assert.ok(!prompt.split('detailed_description:')[1]?.includes(voice))
    assert.match(prompt.split(JSON.stringify(line))[1]??'',/^\s*\[\d+(?:\.\d+)?s-/u)
  }
})

test('non-plainDialogue mode places no extra prose after </d>.',()=>{
  const line='Hola, ya estamos listos.'
  const scene='Ken smiles. [speaker: Ken] Ken habla claro.'
  const voice='Voz masculina latinoamericana.'
  const plan={ workspace:'test',imagePrompt:'Ken',videoPrompt:'Ken smiles.',scenes:[scene],dialogue:[line],durationSeconds:6,
    nativeAudio:{ language:'Spanish',voice,soundscape:'Room tone',music:'N/A' } }
  const prompt=buildNikoShotPrompt(plan,1,scene,line,'Ken',voice,{ cast:['Ken'],speakerReference:true,continuation:false,
    deliveredFrames:158,keepFrames:144,followingContinuation:false,plainDialogue:false })
  const afterTag=prompt.split('</d>.')[1]??''
  assert.ok(!afterTag.includes('The tagged line is the sole audible dialogue'))
  assert.match(afterTag,/^\s*\[\d+(?:\.\d+)?s-/u)
})

void test('camera and expressive staging stay outside the single literal voice cue',()=>{
  const scene='Camera tracks a hand lifting a book. [speaker: Ada] [delivery: quiet relief] She speaks.'
  const line='Lo encontré.'
  const plan={ workspace:'test',imagePrompt:'Library',videoPrompt:scene,scenes:[scene],dialogue:[line],durationSeconds:6,
    retainedEventContract:true as const,nativeAudio:{ language:'Spanish',voice:'Adult',soundscape:'Room',music:'N/A' } }
  const text=buildNikoShotPrompt(plan,1,scene,line,'Ada',undefined,{ cast:['Ada'],speakerReference:true,continuation:false,
    deliveredFrames:158,keepFrames:144,followingContinuation:false,plainDialogue:true })
  const retention=text.split('retention_analysis:')[1]?.split('detailed_description:')[0]??''
  assert.match(retention,/preserve eyelines/u)
  assert.match(retention,/facial tension/u)
  assert.match(retention,/preserve occluded objects/u)
  assert.equal(text.split(line).length,2)
  assert.equal(text.split('quiet relief').length,2)
})

void test('confirmed dialogue defect uses a guide-only rendering instruction, not a second text-to-speech cue',()=>{
  const line='Con cuidado.'
  const scene='Maritza stands by the box. [speaker: Maritza] Maritza says the line and lifts the lid. She holds it level.'
  const plan={ workspace:'test',imagePrompt:'Maritza by a blue box',videoPrompt:scene,scenes:[scene],durationSeconds:6,dialogue:[line],nativeAudio:{ language:'Spanish',voice:'adult female',soundscape:'room tone',music:'N/A' } }
  const context={ cast:['Maritza'],speakerReference:true,continuation:false,deliveredFrames:158,keepFrames:144,followingContinuation:false,actorSeconds:0.96,plainDialogue:true }
  const ordinary=buildNikoShotPrompt(plan,1,scene,line,'Maritza',undefined,context)
  assert.ok(ordinary.includes(JSON.stringify(line)))
  const repaired=buildNikoShotPrompt(plan,1,scene,line,'Maritza',undefined,{ ...context,guideOnlyRepair:true })
  assert.ok(!repaired.includes(line))
  assert.match(repaired,/supplied audio.*sole audible dialogue/iu)
  assert.match(repaired,/\[0\.96s-/u)
  assert.match(repaired,/lifts the lid/u)
  assert.match(repaired,/Lips remain closed/u)
  assert.throws(()=>buildNikoShotPrompt(plan,1,scene,line,'Maritza',undefined,{ cast:context.cast,speakerReference:true,continuation:false,deliveredFrames:158,keepFrames:144,followingContinuation:false,plainDialogue:true,guideOnlyRepair:true }),/guía vocal/u)
})

for(const resolves of [true,false]) void test('a versioned narrative verifier reopens one exact old inconclusive candidate without another render: '+String(resolves),async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-niko-'))
  try{
    const pin={ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:sha('model'),graphSha:sha('graph'),workerSha:sha('worker') }
    const plan={ workspace:root,imagePrompt:'Anime railway at dusk',videoPrompt:'Observe railway',
      scenes:['Look at the railway','Continue looking'],dialogue:['',''],
      nativeAudio:{ language:'Spanish',voice:'none',soundscape:'wind',music:'N/A' },durationSeconds:12 }
    let rendered=0,reviews=0,clear=false
    const deps:NikoProductionDeps={
      pin,drawGroup:async()=>Buffer.from('group'),lease:async fn=>fn(),
      render:async (input)=>{
        rendered++
        await mkdir(input.attemptRoot,{ recursive:true });const dir=join(input.attemptRoot,input.attemptId);await mkdir(dir)
        const vb=Buffer.from('video'),lb=Buffer.from('latent'),v=join(dir,'take.mp4'),l=join(dir,'clip.safetensors')
        await writeFile(v,vb);await writeFile(l,lb)
        const candidate={ attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
          graphSha:sha('actual graph'),modelSha:pin.checkpointSha,runtimeSha:pin.workerSha,previousAcceptedLatentSha:null,
          status:'candidate' as const,video:{ path:v,sha:sha(vb),bytes:vb.length },
          latent:{ path:l,sha:sha(lb),bytes:lb.length,format:'niko-h3-av-safetensors' as const },
          fps:24,rawFrames:158,trimHeadFrames:0,trimTailFrames:0,deliveredFrames:158,audioSampleRate:32000,
          audioSamples:Math.round(158*32000/24) }
        await writeFile(join(dir,'candidate.json'),JSON.stringify(candidate));return candidate
      },
      verify:async (input)=>{
        reviews++
        assert.equal(input.candidate.video.sha,sha('video'))
        return { picture:clear,voice:true,tailSpeechFree:true,confirmedMismatch:false,reason:'narrative: Required action not distinguishable.' }
      },
      assemble:async()=>{throw Error('Do not assemble a partial test')},
    }
    const signal=new AbortController().signal
    await assert.rejects(produceNikoDirector(root,plan,signal,deps),/comprobaci.n visual/u)
    assert.equal(reviews,2);assert.equal(rendered,1)
    await assert.rejects(produceNikoDirector(root,plan,signal,deps),/revisi.n independiente acotada/u)
    assert.equal(reviews,2)
    clear=resolves
    const upgraded={ ...deps,denseNarrativeRecovery:true as const }
    if(resolves)assert.deepEqual(await produceNikoDirector(root,plan,signal,upgraded),{ completed:1,total:2 })
    else {
      await assert.rejects(produceNikoDirector(root,plan,signal,upgraded),/comprobaci.n visual/u)
      await assert.rejects(produceNikoDirector(root,plan,signal,upgraded),/revisi.n independiente acotada/u)
    }
    assert.equal(reviews,3);assert.equal(rendered,1)
  }finally{await rm(root,{ recursive:true,force:true })}
})
