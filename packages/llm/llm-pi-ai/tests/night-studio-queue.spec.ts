import { mkdtemp,realpath,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect,it } from 'vitest'
import { advanceStoredEpisode } from '../src/video-episode-ledger.ts'
import {
  configureNightStudio,enqueueNightStudioEpisode,readNightStudioQueue,advanceNightStudioTick,resumeNightStudioEpisode,
  nightStudioWindowState,
} from '../src/night-studio-queue.ts'

const owner='fixture-owner',signal=new AbortController().signal
const window={ timeZone:'America/Santo_Domingo',start:'01:00',end:'06:00' }
const start=Date.parse('2026-12-24T06:00:00Z'),outside=Date.parse('2026-12-24T10:00:00Z')
const one={ seriesId:'faro',episode:1 },two={ seriesId:'horizonte',episode:1 }
const draft={
  cast:'Elena, exploratory heroine with a red coat.',imagePrompt:'A rainy station',videoPrompt:'Station mystery',
  scenes:['Elena waits in the station','Elena opens a door'],durationSeconds:12,
  nativeAudio:{ language:'Spanish',voice:'Dominican Spanish narrator',soundscape:'Light rain',music:'N/A' },
}
const mp4=Buffer.from([0,0,0,12,102,116,121,112,105,115,111,109])
const fail=async()=>{throw Error('unexpected render')}
const admit=async()=>true

it('evaluates the IANA window, midnight spans, and DST without inventing a timer',()=>{
  expect(nightStudioWindowState(window,start)).toEqual({ open:true,nextEligibleAt:start })
  expect(nightStudioWindowState(window,outside)).toEqual({ open:false,nextEligibleAt:Date.parse('2026-12-25T05:00:00Z') })
  const overnight={ timeZone:'UTC',start:'23:00',end:'03:00' }
  expect(nightStudioWindowState(overnight,Date.parse('2026-12-24T01:00Z')).open).toBe(true)
  expect(nightStudioWindowState(overnight,Date.parse('2026-12-24T12:00Z')).nextEligibleAt).toBe(Date.parse('2026-12-24T23:00Z'))
  const gap={ timeZone:'America/New_York',start:'02:30',end:'04:00' }
  expect(nightStudioWindowState(gap,Date.parse('2026-03-08T06:59Z')).nextEligibleAt).toBe(Date.parse('2026-03-08T07:00Z'))
  const repeated={ timeZone:'America/New_York',start:'01:15',end:'01:45' }
  expect(nightStudioWindowState(repeated,Date.parse('2026-11-01T05:45Z')).nextEligibleAt).toBe(Date.parse('2026-11-01T06:15Z'))
  expect(()=>nightStudioWindowState({ ...window,start:'25:00' },start)).toThrow()
})

it('persists multiple existing productions, deduplicates, respects admission and resumes exact accepted progress',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'phoenix-night-')))
  try {
    await advanceStoredEpisode(root,one,draft,signal,async()=>({ completed:1,total:2 }))
    await advanceStoredEpisode(root,two,draft,signal,async()=>({ completed:0,total:2 }))
    await configureNightStudio(root,owner,{ window,enabled:true })
    const first=await enqueueNightStudioEpisode(root,owner,one)
    expect(await enqueueNightStudioEpisode(root,owner,one)).toEqual(first)
    await enqueueNightStudioEpisode(root,owner,two)
    expect((await readNightStudioQueue(root,owner))?.entries).toHaveLength(2)
    expect(await readNightStudioQueue(root,'other-owner')).toBeUndefined()
    const closed=await advanceNightStudioTick(root,owner,{ now:()=>outside,admit,render:fail,signal })
    expect(closed.status).toBe('outside-window')
    const denied=await advanceNightStudioTick(root,owner,{ now:()=>start,admit:async()=>false,render:fail,signal })
    expect(denied.status).toBe('admission-deferred')
    let renders=0
    const tick=await advanceNightStudioTick(root,owner,{ now:()=>start,admit,signal,render:async (plan)=>{
      renders++;expect(plan.series.id).toBe(one.seriesId);expect(plan.scenes).toEqual(draft.scenes);return mp4
    } })
    expect(tick.status).toBe('checkpoint')
    expect(renders).toBe(1)
    const persisted=await readNightStudioQueue(root,owner)
    expect(persisted?.entries[0]).toMatchObject({ state:'complete',completed:2,total:2 })
    await advanceNightStudioTick(root,owner,{ now:()=>start,admit,signal,render:async (plan)=>{
      renders++;expect(plan.series.id).toBe(two.seriesId);return { completed:1,total:2 }
    } })
    expect(renders).toBe(2)
    expect((await readNightStudioQueue(root,owner))?.entries[1]).toMatchObject({ state:'ready',completed:1 })
  }finally{await rm(root,{ recursive:true,force:true })}
})

it('pauses only after the active checkpoint and never starts another concurrent queue tick',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'phoenix-night-pause-')))
  try{
    await advanceStoredEpisode(root,one,draft,signal,async()=>({ completed:0,total:2 }))
    await configureNightStudio(root,owner,{ window,enabled:true })
    await enqueueNightStudioEpisode(root,owner,one)
    const entered=Promise.withResolvers<undefined>(),finished=Promise.withResolvers<undefined>()
    const first=advanceNightStudioTick(root,owner,{ now:()=>start,admit,signal,render:async()=>{
      entered.resolve(undefined);await finished.promise;return { completed:1,total:2 }
    } })
    await entered.promise
    expect((await advanceNightStudioTick(root,owner,{ now:()=>start,admit,signal,render:fail })).status).toBe('busy')
    await configureNightStudio(root,owner,{ window,enabled:false })
    finished.resolve(undefined)
    expect((await first).status).toBe('checkpoint')
    expect((await readNightStudioQueue(root,owner))?.entries[0]?.completed).toBe(1)
    expect((await advanceNightStudioTick(root,owner,{ now:()=>start,admit,signal,render:fail })).status).toBe('paused')
    await configureNightStudio(root,owner,{ window,enabled:true })
    await advanceNightStudioTick(root,owner,{ now:()=>start,admit,signal,render:async()=>mp4 })
    expect((await readNightStudioQueue(root,owner))?.entries[0]?.completed).toBe(2)
  }finally{await rm(root,{ recursive:true,force:true })}
})

it('recovers a dead process claim from the real ledger without repeating accepted checkpoints and rejects plan replacement',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'phoenix-night-restart-')))
  try{
    const { createHash }=await import('node:crypto')
    const { writeFile,readFile }=await import('node:fs/promises')
    const { readStoredEpisodeStatus }=await import('../src/video-episode-ledger.ts')
    await advanceStoredEpisode(root,one,draft,signal,async()=>({ completed:0,total:2 }))
    await configureNightStudio(root,owner,{ window,enabled:true })
    const entry=await enqueueNightStudioEpisode(root,owner,one)
    const persisted=await readNightStudioQueue(root,owner)
    if(!persisted)throw Error('Missing exact durable queue')
    const file=join(root,'.artifacts','series','night-studio-v1',createHash('sha256').update(owner).digest('hex')+'.json')
    // Simulate a prior process that committed the episode checkpoint but
    // crashed before committing the queue claim completion. No real process is killed.
    await writeFile(file,JSON.stringify({ ...persisted,claim:{ id:'prior-attempt',entryId:entry.id,pid:999999 } }))
    await advanceStoredEpisode(root,one,undefined,signal,async()=>({ completed:1,total:2 }))
    let renderCalls=0
    const recovered=await advanceNightStudioTick(root,owner,{ now:()=>start,admit,signal,definitelyDead:()=>true,render:async()=>{
      renderCalls++;expect((await readStoredEpisodeStatus(root,one))?.completed).toBe(1);return mp4
    } })
    expect(recovered.status).toBe('checkpoint');expect(renderCalls).toBe(1)
    expect((await readNightStudioQueue(root,owner))?.entries[0]).toMatchObject({ completed:2,state:'complete' })
    await advanceStoredEpisode(root,two,draft,signal,async()=>({ completed:0,total:2 }))
    await enqueueNightStudioEpisode(root,owner,two)
    const episodeFile=join(root,'.artifacts','series','show-'+two.seriesId,'episode-1.json')
    const changed=JSON.parse(await readFile(episodeFile,'utf8')) as { draft:typeof draft }
    changed.draft.imagePrompt='Different unapproved reference'
    await writeFile(episodeFile,JSON.stringify(changed))
    const blocked=await advanceNightStudioTick(root,owner,{ now:()=>start,admit,signal,render:fail })
    expect(blocked).toMatchObject({ status:'blocked',entry:{ reason:'plan-changed' } })
  }finally{await rm(root,{ recursive:true,force:true })}
})


it('retries only the same blocked revision and defers if admission crosses the end of the window',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'phoenix-night-retry-')))
  try{
    await advanceStoredEpisode(root,one,draft,signal,async()=>({ completed:0,total:2 }))
    await configureNightStudio(root,owner,{ window,enabled:true })
    const entry=await enqueueNightStudioEpisode(root,owner,one)
    let now=start
    const deferred=await advanceNightStudioTick(root,owner,{ now:()=>now,signal,admit:async()=>{now=outside;return true},render:fail })
    expect(deferred.status).toBe('outside-window')
    now=start
    const failed=await advanceNightStudioTick(root,owner,{ now:()=>now,admit,signal,render:fail })
    expect(failed).toMatchObject({ status:'blocked',entry:{ reason:'render-failed' } })
    expect((await readNightStudioQueue(root,owner))?.entries[0]?.completed).toBe(0)
    expect((await resumeNightStudioEpisode(root,owner,entry.id)).state).toBe('ready')
    const noProgress=await advanceNightStudioTick(root,owner,{ now:()=>now,admit,signal,render:async()=>({ completed:0,total:2 }) })
    expect(noProgress).toMatchObject({ status:'blocked',entry:{ reason:'no-progress' } })
    expect((await resumeNightStudioEpisode(root,owner,entry.id)).state).toBe('ready')
    const completed=await advanceNightStudioTick(root,owner,{ now:()=>now,admit,signal,render:async()=>mp4 })
    expect(completed).toMatchObject({ status:'checkpoint',entry:{ state:'complete' } })
    await expect(resumeNightStudioEpisode(root,owner,entry.id)).rejects.toThrow(/bloqueo/)
    expect((await advanceNightStudioTick(root,owner,{ now:()=>now,admit,signal,render:fail })).status).toBe('empty')
  }finally{await rm(root,{ recursive:true,force:true })}
})

it('rejects corrupt or transplanted durable queue records before any admission',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'phoenix-night-corrupt-')))
  try{
    const { createHash }=await import('node:crypto')
    const { writeFile }=await import('node:fs/promises')
    expect(await readNightStudioQueue(root,owner)).toBeUndefined()
    await expect(enqueueNightStudioEpisode(root,owner,one)).rejects.toThrow(/Configura/)
    await expect(configureNightStudio(root,owner,{ window:{ ...window,end:window.start },enabled:true })).rejects.toThrow(/Ventana/)
    expect(()=>nightStudioWindowState(window,NaN)).toThrow(/Reloj/)
    await configureNightStudio(root,owner,{ window,enabled:true })
    await expect(enqueueNightStudioEpisode(root,owner,one)).rejects.toThrow(/plan guardado/)
    await advanceStoredEpisode(root,one,draft,signal,async()=>({ completed:0,total:2 }))
    const entry=await enqueueNightStudioEpisode(root,owner,one)
    const queue=await readNightStudioQueue(root,owner)
    if(!queue)throw Error('Missing fixture')
    const file=join(root,'.artifacts','series','night-studio-v1',createHash('sha256').update(owner).digest('hex')+'.json')
    for(const data of [{ ...queue,owner:'wrong' },{ ...queue,version:2 },{ ...queue,entries:[entry,entry] },
      { ...queue,entries:[{ ...entry,planSha:'invalid' }] },{ ...queue,entries:[{ ...entry,completed:3 }] },
      { ...queue,entries:[{ ...entry,state:'blocked' }] },{ ...queue,claim:{ id:'test',entryId:'missing',pid:1 } }]){
      await writeFile(file,JSON.stringify(data))
      await expect(advanceNightStudioTick(root,owner,{ now:()=>start,admit,signal,render:fail })).rejects.toThrow()
    }
    await writeFile(file,JSON.stringify(queue))
    expect((await readNightStudioQueue(root,owner))?.entries).toEqual([entry])
  }finally{await rm(root,{ recursive:true,force:true })}
})

it('reconciles an independently completed saved episode without duplicate rendering',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'phoenix-night-reconcile-')))
  try{
    await advanceStoredEpisode(root,one,draft,signal,async()=>({ completed:0,total:2 }))
    await configureNightStudio(root,owner,{ window,enabled:true })
    await enqueueNightStudioEpisode(root,owner,one)
    await advanceStoredEpisode(root,one,undefined,signal,async()=>mp4)
    expect(await advanceNightStudioTick(root,owner,{ now:()=>start,admit,signal,render:fail })).toMatchObject({
      status:'checkpoint',entry:{ completed:2,state:'complete' },
    })
  }finally{await rm(root,{ recursive:true,force:true })}
})
