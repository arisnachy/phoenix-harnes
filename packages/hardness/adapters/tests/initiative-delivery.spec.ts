import { describe, expect, it, vi } from 'vitest'
import { createUserMessage, type UserMessage } from '@phoenix-ai/dsh-llm'
import { MemoryProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
import { deliverFinixInitiativeNotice } from '../src/proactivity-runtime.ts'

const now = new Date('2026-12-30T22:30:00.000Z')
const summary = 'Propuesta por evaluar: Monitor local\nProblema: Fallos repetidos en informes\nIdea: Probar un monitor de resultados locales\nPróxima prueba: Ejecutar un caso aislado'
async function fixture(result = summary) {
  const store = new MemoryProactivityStore()
  const executor = { execute: async () => ({ summary:result }) }
  const engine = new ProactivityEngine(store, executor)
  const task = await engine.create({
    title:'Local initiative', instruction:'Review local work', runAt:now.toISOString(),
    createdBy:'user', targetAgentId:'owner-chat', delivery:'work', executionPolicy:'companion-local',
    recurrence:{ kind:'interval', everyMs:300_000 }, companionInitiative:true,
  })
  await engine.runDue(now)
  const pending: UserMessage[] = []
  const events: unknown[] = []
  const followup = vi.fn((message:UserMessage)=>{ pending.push(message) })
  const owner = { status:'idle', inbox:{ nextTurn:pending, nextStep:[] }, session:{ events }, followup }
  const other = { ...owner, followup:vi.fn() }
  let busy = false, missing = false
  const get = vi.fn((id:string)=>id==='owner-chat' && !missing ? owner : undefined)
  const agents = { get, roots:()=>[other], list:()=>[other] }
  const config = { pollMs:1000,privateWorkProvider:'spawn',privateWorkResultChars:2000,
    foregroundPriority:{ isBusy:()=>busy, subscribe:()=>()=>{} } }
  // The real engine records finishedAt from wall clock; only this synthetic
  // test's occurrence is historical. Evaluate delivery just after that receipt.
  const finished = new Date((await engine.get(task.id))!.history[0]!.finishedAt)
  const deliver = (at = finished)=>deliverFinixInitiativeNotice(engine,agents as never,config,at)
  const restart = async()=>{
    const restored=new ProactivityEngine(store,executor)
    await restored.list()
    await deliverFinixInitiativeNotice(restored,agents as never,config,finished)
  }
  return { engine,task,owner,other,pending,events,followup,get,deliver,restart,finished,
    busy:()=>{busy=true}, idle:()=>{busy=false}, removeTarget:()=>{missing=true} }
}

describe('Finix native initiative delivery',()=>{
  it('delivers a persisted result only to the authorized chat, never the unrelated root, and does not requeue it',async()=>{
    const f = await fixture()
    await f.deliver()
    expect(f.get).toHaveBeenCalledWith('owner-chat')
    expect(f.other.followup).not.toHaveBeenCalled()
    expect(f.pending[0]?.source).toMatchObject({ kind:'plugin',plugin:'hardness-finix-initiative',form:'notice' })
    expect(f.pending[0]?.content).toEqual([{ type:'text',text:summary }])
    await f.deliver()
    expect(f.followup).toHaveBeenCalledOnce()
    f.pending.length=0
    f.events.push({ type:'assistant/message',data:{ message:{ source:{ provider:'phoenix-host',model:'finix-initiative' },content:[{ type:'text',text:summary }] } } })
    await f.deliver()
    expect(f.followup).toHaveBeenCalledOnce()
    const receipt = (await f.engine.get(f.task.id))?.initiative?.deliveredNoticeId
    expect(receipt).toBe((await f.engine.get(f.task.id))?.history[0]?.idempotencyKey)
    f.get.mockClear()
    await f.deliver()
    expect(f.get).not.toHaveBeenCalled()
    await f.restart()
    expect(f.get).not.toHaveBeenCalled()
  })
  it('defers for foreground, queued human input, and missing target without falling back',async()=>{
    const f=await fixture()
    f.busy()
    await f.deliver()
    expect(f.followup).not.toHaveBeenCalled()
    f.idle()
    f.pending.push(createUserMessage({ content:[{ type:'text',text:'Hola' }],source:{ kind:'user' } }))
    await f.deliver()
    expect(f.followup).not.toHaveBeenCalled()
    f.pending.length=0
    f.removeTarget()
    await expect(f.deliver()).resolves.toBeUndefined()
    expect(f.other.followup).not.toHaveBeenCalled()
  })
  it('does not deliver paused, cancelled or more than one day old notices',async()=>{
    const f=await fixture()
    await f.deliver(new Date(f.finished.getTime()+86_400_001))
    expect(f.followup).not.toHaveBeenCalled()
    await f.engine.pause(f.task.id)
    await f.deliver()
    expect(f.followup).not.toHaveBeenCalled()
    await f.engine.cancel(f.task.id)
    await f.deliver()
    expect(f.followup).not.toHaveBeenCalled()
  })
  it('keeps no-material results silent',async()=>{
    const f=await fixture('NO_MATERIAL_UPDATE')
    await f.deliver()
    expect(f.followup).not.toHaveBeenCalled()
  })
})

describe('named initiative notice selection', () => {
  async function portfolio(firstSilent: boolean, resultSummary = summary, firstOwner = 'owner-chat') {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), {
      execute: async ({ task }) => ({ summary: firstSilent && task.title === 'Quiet' ? 'NO_MATERIAL_UPDATE' : resultSummary }),
    })
    const create = (name: string) => engine.create({ title: name, instruction: 'Review ' + name, runAt: now.toISOString(),
      createdBy: 'user', targetAgentId: name === 'Quiet' ? firstOwner : 'owner-chat', delivery: 'work', executionPolicy: 'companion-local',
      recurrence: { kind: 'interval', everyMs: 300_000 }, companionInitiative: true, companionInitiativeName: name })
    const first = await create('Quiet')
    const second = await create('Useful')
    await engine.runDue(now)
    const pending: UserMessage[] = [], events: unknown[] = []
    const owner = { status: 'idle', inbox: { nextTurn: pending, nextStep: [] }, session: { events },
      followup: (message: UserMessage) => { pending.push(message) } }
    const agents = { get: (id: string) => id === 'owner-chat' ? owner : undefined, roots: () => [], list: () => [] }
    const config = { pollMs: 1000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000 }
    const finished = new Date((await engine.get(second.id))!.history[0]!.finishedAt)
    const deliver = () => deliverFinixInitiativeNotice(engine, agents as never, config, finished)
    return { engine, first, second, events, pending, deliver }
  }

  it('delivers a later useful initiative when the first scheduled initiative was silent', async () => {
    const f = await portfolio(true)
    await f.deliver()
    expect(f.pending).toHaveLength(1)
    expect(f.pending[0]?.content).toEqual([{ type: 'text', text: summary + '\nIniciativa: Useful' }])
  })

  it('does not starve another initiative after acknowledging an identical first result', async () => {
    const f = await portfolio(false)
    await f.deliver()
    expect(f.pending[0]?.content).toEqual([{ type: 'text', text: summary + '\nIniciativa: Quiet' }])
    f.pending.length = 0
    f.events.push({ type: 'assistant/message', data: { message: { source: { provider: 'phoenix-host', model: 'finix-initiative' },
      content: [{ type: 'text', text: summary + '\nIniciativa: Quiet' }] } } })
    await f.deliver()
    expect((await f.engine.get(f.first.id))?.initiative?.deliveredNoticeId).toBeDefined()
    expect(f.pending).toHaveLength(0)
    await f.deliver()
    expect(f.pending[0]?.content).toEqual([{ type: 'text', text: summary + '\nIniciativa: Useful' }])
    expect((await f.engine.get(f.second.id))?.initiative?.deliveredNoticeId).toBeUndefined()
  })
  it('does not starve the second authorized owner when the first is unavailable', async () => {
    const f = await portfolio(false, summary, 'missing-owner')
    await f.deliver()
    expect(f.pending).toHaveLength(1)
    expect(f.pending[0]?.content).toEqual([{ type: 'text', text: summary + '\nIniciativa: Useful' }])
    expect((await f.engine.get(f.first.id))?.initiative?.deliveredNoticeId).toBeUndefined()
  })

  it('does not drop a valid long result after adding the initiative name', async () => {
    const result = summary + '\n' + 'x'.repeat(1999 - summary.length)
    const f = await portfolio(false, result)
    await f.deliver()
    expect(f.pending).toHaveLength(1)
    const content = f.pending[0]?.content[0]
    expect(content?.type).toBe('text')
    if (content?.type !== 'text') throw new Error('Expected a text notice')
    expect(content.text.length).toBeLessThanOrEqual(2000)
    expect(content.text).toContain('Iniciativa: Quiet')
    expect(content.text).toContain('[resumen abreviado]')
    expect(content.text).toContain('Propuesta por evaluar: Monitor local')
  })
  it('keeps different abbreviated result tails distinguishable for notice deduplication', async () => {
    const prefix = summary + '\n' + 'x'.repeat(1998 - summary.length)
    const a = await portfolio(false, prefix + 'a')
    const b = await portfolio(false, prefix + 'b')
    await a.deliver()
    await b.deliver()
    expect(a.pending).toHaveLength(1)
    expect(b.pending).toHaveLength(1)
    expect(a.pending[0]?.content).not.toEqual(b.pending[0]?.content)
  })
})
