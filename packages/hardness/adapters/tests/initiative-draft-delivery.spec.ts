import { describe,expect,it,vi } from 'vitest'
import type { UserMessage } from '@phoenix-ai/dsh-llm'
import { MemoryProactivityStore,ProactivityEngine } from '../src/proactivity-engine.ts'
import { deliverFinixInitiativeNotice } from '../src/proactivity-runtime.ts'
import { prepareInitiativeDraft } from '../src/initiative-proposal.ts'
import type { InitiativeDraft } from '../src/initiative-draft.ts'

const now=new Date('2026-12-31T05:30:00.000Z')
const summary='Propuesta por evaluar: Inventario\nProblema: Falta validar existencias\nIdea: Crear una lista de revisión reutilizable\nPróxima prueba: Probar con tres datos ficticios.'
const draft=prepareInitiativeDraft({ kind:'proposal',draft:{ kind:'document',body:'Actual inventory checklist: record items, compare counts with the synthetic ledger, flag discrepancies, and review before deployment.' } },true,[])!
const ref={ attachmentId:'sha256:'+draft.sha256,mediaType:draft.mediaType,name:draft.name,bytes:draft.bytes }
const publicText=summary+'\nBorrador local: '+draft.name+' (archivo de revisión; no instalado).'

async function fixture(save:((value:InitiativeDraft)=>Promise<unknown>)=async()=>ref,allowed=true){
  const store=new MemoryProactivityStore(), executor={ execute:async()=>({ summary,draft }) }
  const engine=new ProactivityEngine(store,executor)
  const task=await engine.create({ title:'Draft review',instruction:'Create useful original local drafts',runAt:now.toISOString(),createdBy:'user',
    targetAgentId:'owner-chat',delivery:'work',executionPolicy:'companion-local',recurrence:{ kind:'interval',everyMs:300000 },companionInitiative:true,
    ...(allowed?{ companionInitiativeDrafts:true as const }:{}) })
  await engine.runDue(now)
  const pending:UserMessage[]=[],events:unknown[]=[]
  const followup=vi.fn((message:UserMessage)=>pending.push(message))
  const owner={ status:'idle',inbox:{ nextTurn:pending,nextStep:[] },session:{ events },followup }
  const other={ ...owner,followup:vi.fn() }
  const agents={ get:(id:string)=>id==='owner-chat'?owner:undefined,roots:()=>[other],list:()=>[other] }
  const saveDraft=vi.fn(save)
  const config={ pollMs:1000,privateWorkProvider:'spawn',privateWorkResultChars:2000,saveInitiativeDraft:saveDraft }
  const finished=new Date((await engine.get(task.id))!.history[0]!.finishedAt)
  const deliver=()=>deliverFinixInitiativeNotice(engine,agents as never,config as never,finished)
  return { engine,task,pending,events,followup,other,saveDraft,deliver }
}
describe('qualified initiative draft delivery',()=>{
  it('attaches only a committed draft for the exact owner and does not recreate or duplicate a visible notice',async()=>{
    const f=await fixture()
    await f.deliver()
    expect(f.saveDraft).toHaveBeenCalledExactlyOnceWith(draft)
    expect(f.other.followup).not.toHaveBeenCalled()
    expect(f.pending[0]?.content).toEqual([{ type:'text',text:publicText },{ type:'file',attachment:ref }])
    await f.deliver();expect(f.followup).toHaveBeenCalledOnce()
    f.pending.length=0
    f.events.push({ type:'assistant/message',data:{ message:{ source:{ provider:'phoenix-host',model:'finix-initiative' },content:[{ type:'text',text:publicText },{ type:'file',attachment:ref }] } } })
    await f.deliver()
    expect(f.followup).toHaveBeenCalledOnce()
    expect(f.saveDraft).toHaveBeenCalledOnce()
    expect((await f.engine.get(f.task.id))?.initiative?.deliveredNoticeId).toBeDefined()
  })
  it('keeps the legacy notice text-only and does not save unapproved draft bytes',async()=>{
    const f=await fixture(async()=>ref,false)
    await f.deliver()
    expect(f.saveDraft).not.toHaveBeenCalled()
    expect(f.pending[0]?.content).toEqual([{ type:'text',text:summary }])
  })
  it('never queues a mismatched draft attachment or one paused during storage',async()=>{
    const wrong=await fixture(async()=>({ ...ref,bytes:ref.bytes+1 }))
    await wrong.deliver()
    expect(wrong.followup).not.toHaveBeenCalled()
    let entered!:()=>void,finish!:(value:unknown)=>void
    const ready=new Promise<void>((resolve)=>{entered=resolve})
    const paused=await fixture(async()=>{entered();return new Promise((resolve)=>{finish=resolve})})
    const running=paused.deliver()
    await ready
    await paused.engine.pause(paused.task.id)
    finish(ref);await running
    expect(paused.followup).not.toHaveBeenCalled()
  })
})
