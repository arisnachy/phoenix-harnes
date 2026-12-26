import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSplit60Marker } from '../src/local-h3-ng-scale60.ts'
import { assessNgBoundaryPlan60 } from '../src/local-h3-ng-batched60.ts'
import { assessNgBoundaryPlan } from '../src/local-h3-ng-continuity.ts'
import { assertNgEditorialClock,assertNgEditorialClockBeforeFallback } from '../src/local-h3-ng-clock-admission.ts'
import { compileNikoTimeline } from '../src/local-h3-niko-timeline.ts'
import { explicitStandaloneSplit60Request,localVideoShotLengths } from '../../../llm/llm/src/local-video-shot-lengths.ts'

const plan={ workspace:'unused',durationSeconds:60,imagePrompt:'A quiet cafe',videoPrompt:'A cafe conversation',
  nativeAudio:{ language:'Spanish',voice:'none',soundscape:'quiet rain',music:'N/A' },
  scenes:Array.from({ length:15 },()=>'Ana waits. [state-in: Ana holding a cup at table] [state-out: Ana holding a cup at table]') }

test('authorize explicit human one-minute clock alone; no ordinary fallback',async()=>{
  assert.ok(explicitStandaloneSplit60Request('Haz un anime de un minuto en quince tomas de cuatro segundos'))
  assert.ok(explicitStandaloneSplit60Request('60 segundos y 15 cortes'))
  assert.equal(explicitStandaloneSplit60Request('Haz un video de un minuto'),false)
  assert.equal(explicitStandaloneSplit60Request('60 segundos y 12 tomas'),false)
  assert.throws(()=>localVideoShotLengths(60,15,true),/5 a 15/)
  assert.deepEqual(localVideoShotLengths(60,15,false,true),Array(15).fill(4))
  assert.throws(()=>compileNikoTimeline(plan,{ exactEditorialFrames:96 }),/cuatro segundos/)
  assert.equal(compileNikoTimeline(plan,{ exactEditorialFrames:96,qualifiedSplit60:true }).targetFrames,1440)
  await assert.rejects(assertNgEditorialClock(plan,{ singularity:true,ref2vaAvailable:true,eligible:()=>true,enabled:async()=>false }))
  assert.throws(()=>assertNgEditorialClockBeforeFallback(plan))
  assert.throws(()=>parseSplit60Marker({ version:1,purpose:'split60-candidate-only' }))
})

test('review all fourteen boundaries exactly once using five bounded immutable windows',async()=>{
  const lengths:number[]=[]
  const fake:typeof assessNgBoundaryPlan=async(p)=>{
    lengths.push(p.scenes.length)
    return { boundaries:Array.from({ length:p.scenes.length-1 },(_,i)=>({
      from:i+1,to:i+2,narrativeDependencies:[i+1],visualDependencies:[i+1] })) } as Awaited<ReturnType<typeof assessNgBoundaryPlan>>
  }
  const options={ baseURL:'http://127.0.0.1:1/v1',manager:{ snapshot:()=>({ phase:'running',selectedModelId:'local' }) } }
  const before=JSON.stringify(plan)
  const out=await assessNgBoundaryPlan60(plan,options,new AbortController().signal,fake)
  assert.deepEqual(lengths,[4,4,4,4,3])
  assert.deepEqual(out.boundaries.map(b=>[b.from,b.to,b.visualDependencies[0]]),Array.from({ length:14 },(_,i)=>[i+1,i+2,i+1]))
  assert.equal(JSON.stringify(plan),before)
  const broken={ ...plan,scenes:[...plan.scenes] }
  broken.scenes[8]=(broken.scenes[8]??'').replace('state-in: Ana holding a cup at table','state-in: Ana outside the cafe')
  await assert.rejects(assessNgBoundaryPlan60(broken,options,new AbortController().signal,fake))
  assert.equal(lengths.length,10)
})

test('verified abbreviated endpoint in a later batch canonicalizes globally without changing original scenes',async()=>{
  const changed={ ...plan,scenes:[...plan.scenes] }
  changed.scenes[8]=(changed.scenes[8]??'').replace('state-in: Ana holding a cup at table','state-in: Ana holding a cup')
  const old=JSON.stringify(changed)
  const options={ baseURL:'http://127.0.0.1:1/v1',manager:{ snapshot:()=>({ phase:'running',selectedModelId:'local' }) } }
  const check:typeof assessNgBoundaryPlan=async(p)=>{
    const boundaries=p.scenes.slice(1).map((scene,i)=>({
      from:i+1,to:i+2,decision:'continuous',narrativeDependencies:[i+1],visualDependencies:[i+1],
      ...(scene.includes('[state-in: Ana holding a cup]')?{ authoredEndpointCheck:{
        relation:'next-subset',previousQuote:'Ana holding a cup at table',nextQuote:'Ana holding a cup',
        reason:'The same actor remains at the counter; entry omits only location.',
      } }:{}),
    }))
    return { boundaries } as Awaited<ReturnType<typeof assessNgBoundaryPlan>>
  }
  const out=await assessNgBoundaryPlan60(changed,options,new AbortController().signal,check)
  assert.equal(out.boundaries[7]?.from,8)
  assert.equal(out.boundaries[7]?.to,9)
  assert.match(out.canonicalScenes[8]??'',/\[state-in: Ana holding a cup at table\]/)
  assert.equal(JSON.stringify(changed),old)
})
