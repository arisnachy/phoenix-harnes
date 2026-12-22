import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp,writeFile,mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { buildNikoShotPrompt, produceNikoDirector, type NikoProductionDeps } from '../src/local-h3-niko-production.ts'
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
    const media:string[]=[]
    const deps:NikoProductionDeps={
      pin,
      drawGroup:async()=>group,
      preview:async (item)=>{assert.equal(inside,false);media.push(item.kind==='accepted'?'accepted-'+item.ordinal:item.kind)},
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
    }
    const signal=new AbortController().signal
    assert.deepEqual(await produceNikoDirector(root,plan,signal,deps),{ completed:1,total:2 })
    const final=await produceNikoDirector(root,plan,signal,deps);assert.equal(final.completed,2);assert.ok(final.master)
    assert.deepEqual(trace,['rendershot-1','verify','rendershot-2','verify'])
    assert.deepEqual(media,['reference','accepted-1','reference','accepted-1','accepted-2','assembly'])
  }finally{await rm(root,{ recursive:true,force:true })}
})
for(const mode of ['normal','prequeue','ambiguous','queued','foreign'] as const){
  test('Niko resume: '+mode,async()=>{
    const root=await mkdtemp(join(tmpdir(),'phoenix-niko-'))
    try{
      const group=Buffer.from('group'), pin={ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:sha('model'),
        graphSha:sha('graph'),workerSha:sha('worker') }
      const plan={ workspace:root,imagePrompt:'Anime railway at dusk',
        videoPrompt:'Observe railway',scenes:['Look at the railway','Continue looking'],dialogue:['',''],
        nativeAudio:{ language:'Spanish',voice:'none',soundscape:'wind',music:'N/A' },durationSeconds:12 }
      const trace:string[]=[];let inside=false, priorAttempt:string|undefined, drawCount=0
      const deps:NikoProductionDeps={
        pin,
        drawGroup:async()=>{drawCount++;return group},
        lease:async<T>(fn:()=>Promise<T>)=>{assert.ok(!inside);inside=true;try{return await fn()}finally{inside=false}},
        render:async(input)=>{
          assert.equal(inside,true)
          if(mode!=='normal'&&!priorAttempt){
            priorAttempt=input.attemptId
            const attemptDir=join(input.attemptRoot,input.attemptId)
            await mkdir(attemptDir,{ recursive:true })
            if(mode!=='ambiguous')await writeFile(join(attemptDir,'prequeue-failure.json'),JSON.stringify({
              attemptId:input.attemptId,episodeId:input.episodeId,shotId:input.shotId,planRevisionSha:input.planRevisionSha,
              runtimeSha:mode==='foreign'?sha('foreign'):pin.workerSha,modelSha:pin.checkpointSha,
              previousAcceptedLatentSha:null,status:'prequeue-failed',postStarted:false,workerClosed:true,
            }))
            if(mode==='queued')await writeFile(join(attemptDir,'queued.json'),'{}')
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
      }
      const signal=new AbortController().signal
      if(mode!=='normal')await assert.rejects(produceNikoDirector(root,plan,signal,deps),/preflight failed/u)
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
    const old=buildNikoShotPrompt({ ...plan,nativeAudio:legacy },1,sample.past,'Hola.',speaker,sample.voice)
    assert.ok(!old.includes(sample.effect) && !old.includes('Reveal orchestra') && old.includes(sample.style))
    assert.throws(()=>buildNikoShotPrompt({ ...plan,nativeAudio:{ ...legacy,shotAudio:shotAudio.slice(0,1) } },1,sample.past,'Hola.'),
      /bloque de audio por toma/u)
  })
}
