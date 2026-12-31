import { describe,expect,it } from 'vitest'
import { MemoryWakeStore,WakeEngine,type WakeExecution } from '../src/wake-engine.ts'
const binding='a'.repeat(64),wrong='b'.repeat(64)
const rule={ title:'Report watch',source:'local-filesystem',eventType:'file.created',instruction:'Notify only',mode:'notify' as const,
  createdBy:'user' as const,targetAgentId:'owner-session',localFileBinding:binding }
const event={ id:'file-event-1',source:'local-filesystem',eventType:'file.created',occurredAt:'2026-12-31T08:00:00.000Z',attributes:{ path:'incoming/report.txt' } }

describe('owner-bound native file wake ingress',()=>{
  it('cannot be fired by generic ingress, wildcard triggers, wrong binding or a different rule',async()=>{
    const seen:WakeExecution[]=[],engine=new WakeEngine(new MemoryWakeStore(),{ execute:async (input)=>{seen.push(input);return { summary:'notified' }} })
    const bound=await engine.create(rule)
    await engine.create({ title:'Generic',source:'*',eventType:'*',createdBy:'harness',instruction:'Other' })
    expect((await engine.emit(event)).fired).toBe(0)
    expect((await engine.emitLocalFile(event,bound.id,wrong)).fired).toBe(0)
    expect((await engine.emitLocalFile(event,'another-rule',binding)).fired).toBe(0)
    expect((await engine.emitLocalFile(event,bound.id,binding)).fired).toBe(1)
    expect((await engine.emitLocalFile(event,bound.id,binding)).fired).toBe(0)
    expect(seen).toHaveLength(1);expect(seen[0]?.trigger.targetAgentId).toBe('owner-session')
  })
  it('requires a user-owned notify binding and deduplicates a repeated bound rule',async()=>{
    const engine=new WakeEngine(new MemoryWakeStore(),{ execute:async()=>({}) })
    const { localFileBinding:_binding,...unbound }=rule
    await expect(engine.create(unbound)).rejects.toThrow()
    await expect(engine.create({ ...rule,mode:'act' })).rejects.toThrow()
    await expect(engine.create({ ...rule,createdBy:'harness' })).rejects.toThrow()
    const first=await engine.create(rule),second=await engine.create({ ...rule,title:'Repeated' })
    expect(first.id).toBe(second.id)
  })
  it('caps concurrent live scoped rules while allowing an identical re-request',async()=>{
    const engine=new WakeEngine(new MemoryWakeStore(),{ execute:async()=>({}) })
    const originals=await Promise.all(Array.from({ length:32 },(_,index)=>engine.create({
      ...rule,localFileBinding:index.toString(16).padStart(64,'0'),
    })))
    await expect(engine.create({ ...rule,localFileBinding:'f'.repeat(64) })).rejects.toThrow('limit')
    expect((await engine.create({ ...rule,localFileBinding:'0'.repeat(64) })).id).toBe(originals[0]?.id)
    await engine.cancel(originals[0]!.id)
    await expect(engine.create({ ...rule,localFileBinding:'f'.repeat(64) })).resolves.toMatchObject({ status:'active' })
  })

})
