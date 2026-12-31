import { describe,expect,it } from 'vitest'
import { MemoryProactivityStore,ProactivityEngine } from '../src/proactivity-engine.ts'
import { createFinixAutonomyTool } from '../src/finix-autonomy-tool.ts'
import { prepareInitiativeDraft } from '../src/initiative-proposal.ts'

const now=new Date('2026-12-31T05:30:00.000Z')
const request={ title:'Finix',instruction:'Prepare original local review drafts.',createdBy:'user' as const,
  delivery:'work' as const,executionPolicy:'companion-local' as const,companionInitiative:true as const,
  targetAgentId:'owner-chat',runAt:now.toISOString(),recurrence:{ kind:'interval' as const,everyMs:300000 },catchUp:'latest' as const }
const draft=prepareInitiativeDraft({ kind:'proposal',draft:{ kind:'document',body:'An inert, original plan for a small inventory review, with three test cases and a checklist for local verification.' } },true,[])!
const result={ summary:'Propuesta por evaluar: Inventario\nProblema: Falta revisar existencias.\nIdea: Preparar un registro sencillo.\nPróxima prueba: Validar con datos ficticios.',draft }
const enabled={ ...request,companionInitiativeDrafts:true as const }
describe('Host-scoped draft ledger',()=>{
  it('does not retain an artifact from a read-only or legacy initiative',async()=>{
    const engine=new ProactivityEngine(new MemoryProactivityStore(),{ execute:async()=>result })
    const task=await engine.create(request)
    await engine.runDue(now)
    expect((await engine.get(task.id))?.history[0]).not.toHaveProperty('draft')
    await expect(engine.create(enabled)).rejects.toThrow()
  })
  it('persists a qualified draft only with approved mode, suppresses duplicate payloads and survives a cold reload',async()=>{
    const store=new MemoryProactivityStore()
    const engine=new ProactivityEngine(store,{ execute:async()=>result })
    const task=await engine.create(enabled)
    expect(task.initiative).toMatchObject({ draftsAllowed:true })
    await engine.runDue(now)
    expect((await engine.get(task.id))?.history[0]).toMatchObject({ draft })
    const cold=new ProactivityEngine(store,{ execute:async()=>result })
    expect((await cold.get(task.id))?.history[0]).toMatchObject({ draft })
    await cold.runDue(new Date(now.getTime()+300000))
    expect((await cold.get(task.id))?.history.filter(row=>'draft' in row)).toHaveLength(1)
  })
  it('never exceeds sixteen distinct drafts per approved initiative',async()=>{
    let count=0
    const engine=new ProactivityEngine(new MemoryProactivityStore(),{ execute:async()=>({ summary:result.summary,draft:prepareInitiativeDraft({ kind:'proposal',draft:{ kind:'document',body:draft.body+' Ref '+String(++count) } },true,[])! }) })
    const task=await engine.create(enabled)
    for(let i=0;i<17;i++)await engine.runDue(new Date(now.getTime()+i*300000))
    const history=(await engine.get(task.id))?.history??[]
    expect(history).toHaveLength(17)
    expect(history.filter(row=>row.draft!==undefined)).toHaveLength(16)
  })
  it('does not retain a draft after owner steering or a pause during the occurrence',async()=>{
    for(const action of ['steer','pause'] as const){
      let start!:()=>void,finish!:(value:typeof result)=>void
      const began=new Promise<void>((resolve)=>{start=resolve})
      const engine=new ProactivityEngine(new MemoryProactivityStore(),{
        execute:async()=>{start();return new Promise((resolve)=>{finish=resolve})} })
      const task=await engine.create(enabled)
      const running=engine.runDue(now)
      await began
      if(action==='steer')await engine.steerInitiative(task.id,'owner-chat','Revise the draft.')
      else await engine.pause(task.id)
      finish(result);await running
      expect((await engine.get(task.id))?.history.some(row=>'draft' in row)).toBe(false)
    }
  })
  it('does not create draft permission through a foreign non-initiative task',async()=>{
    const engine=new ProactivityEngine(new MemoryProactivityStore(),{ execute:async()=>result })
    await expect(engine.create({ ...request,companionInitiative:undefined,companionInitiativeDrafts:true } as never)).rejects.toThrow()
    await expect(engine.create({ ...enabled,createdBy:'harness' } as never)).rejects.toThrow()
  })
  it('exposes optional exact approval scope through the native start tool, not through steering',async()=>{
    const engine=new ProactivityEngine(new MemoryProactivityStore(),{ execute:async()=>result })
    const tool=createFinixAutonomyTool(engine)
    const args={ operation:'start',goal:'Prepare original local review drafts.',everyMinutes:5,drafts:true }
    expect(await tool.execute(args,{ agent:{ id:'owner-chat' } } as never)).toMatchObject({ drafts_allowed:true })
    const tasks=await engine.list()
    expect(tasks[0]?.initiative).toMatchObject({ draftsAllowed:true })
    await expect(tool.execute({ operation:'start',goal:args.goal,everyMinutes:5,drafts:false },{ agent:{ id:'owner-chat' } } as never)).rejects.toThrow()
  })
})
