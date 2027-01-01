import { describe,expect,it,vi } from 'vitest'
import { createProactivityExecutor } from '../src/proactivity-runtime.ts'
import { MemoryProactivityStore,ProactivityEngine } from '../src/proactivity-engine.ts'
import { prepareInitiativeDraft } from '../src/initiative-draft.ts'
import { runAmplifier } from '../../../core/tool-living/src/amplifier.ts'

const now=new Date('2026-12-31T05:35:00.000Z')
const text='Draft a useful original inventory process with a practical table, three synthetic tests and a reversible review procedure.'
const structured={ kind:'proposal',title:'Inventory review',problem:'Stock counts need a consistent verification method.',idea:'Prepare an original reusable inventory verification checklist.',next:'Review three fictional transactions without modifying production.',basis:'hypothesis',draft:{ kind:'document',body:text } }
function fixture(store=new MemoryProactivityStore(), output: unknown=structured, events: unknown[]=[]){
  const parent={ id:'background-owned',whenIdle:async()=>{},ctx:{ tools:{ schemas:()=>[{ name:'system_environment_inspect' },{ name:'phoenix_amplifier' },{ name:'bash' },{ name:'gmail_send' },{ name:'phoenix_office_create' }] } } }
  const start=vi.fn(async(_provider:string,_options:unknown)=>({ result:Promise.resolve({ stopReason:'completed',output:[],structured:output }),localAgent:{ session:{ events } },dispose:async()=>{} }))
  const executor=createProactivityExecutor({ get:()=>undefined,roots:()=>[],list:()=>[],create:async()=>({ agent:parent,dispose:async()=>{} }) } as never,{ getProvider:()=>({ capabilities:{ persona:true,toolFilter:true,outputSchema:true } }),start } as never,{ pollMs:1000,privateWorkProvider:'spawn',privateWorkResultChars:2000 })
  return { engine:new ProactivityEngine(store,executor),start }
}
const request={ title:'Finix',instruction:'Think about useful work.',createdBy:'user' as const,delivery:'work' as const,executionPolicy:'companion-local' as const,companionInitiative:true as const,targetAgentId:'owner-chat',runAt:now.toISOString(),recurrence:{ kind:'interval' as const,everyMs:300000 } }

describe('Finix draft structured work',()=>{
  it('offers the additional draft schema only to explicitly approved tasks and stores the real payload',async()=>{
    const f=fixture()
    const task=await f.engine.create({ ...request,companionInitiativeDrafts:true })
    await f.engine.runDue(now)
    expect(f.start.mock.calls[0]?.[0]).toBe('spawn')
    const schema=f.start.mock.calls[0]?.[1] as { outputSchema:{ properties:Record<string,unknown> } }
    expect(schema.outputSchema.properties).toHaveProperty('draft')
    const prompt=(f.start.mock.calls[0]?.[1] as { prompt:{ text:string }[] }).prompt.map(item=>item.text).join(' ')
    expect(prompt).toContain('do not repeat the same aggregate query without new evidence')
    expect(prompt).toContain('promptly call structured_output with one proposal')
    expect(prompt).toContain('otherwise omit the draft and propose that reversible test next')
    expect((await f.engine.get(task.id))?.history[0]).toMatchObject({ draft:{ body:text,mediaType:'text/plain' } })
    const options=f.start.mock.calls[0]?.[1] as { toolFilter:{ allow:string[] } }
    expect(options.toolFilter.allow).not.toContain('bash')
    expect(options.toolFilter.allow).not.toContain('gmail_send')
    expect(options.toolFilter.allow).not.toContain('phoenix_office_create')
  })
  it('offers a table prototype only in approved draft mode and persists a real verified receipt through the executor', async () => {
    const payload = { id: 'trim-catalog', title: 'Fictitious catalog', kind: 'table', columns: ['item'], steps: [{ op: 'trim', column: 'item' }],
      fixtures: ['A', 'B', 'C'].map(item => ({ inputs: { rows: [{ item: ' '+item }] }, expected: { rows: [{ item }] } })) }
    const receipt = runAmplifier('table-recipe-test', JSON.stringify(payload))
    const events = [{ type: 'turn/start', data: { turn: 1 } },
      { type: 'tool/call', data: { name: 'phoenix_amplifier', callId: 'table', arguments: JSON.stringify({ operation: 'table-recipe-test', payload }) } },
      { type: 'tool/result', data: { message: { source: { callId: 'table' }, content: [{ isError: false, content: [{ type: 'text', text: JSON.stringify(receipt) }] }] } } }]
    const output = { ...structured, draft: { kind: 'table-tool' } }
    const allowed = fixture(new MemoryProactivityStore(), output, events)
    const task = await allowed.engine.create({ ...request, companionInitiativeDrafts: true })
    await allowed.engine.runDue(now)
    const options = allowed.start.mock.calls[0]?.[1] as {
      outputSchema: { properties: { draft: { properties: { kind: { enum: string[] } } } } }
      toolFilter: { allow: string[] }
    }
    expect(options.outputSchema.properties.draft.properties.kind.enum).toContain('table-tool')
    expect(options.toolFilter.allow).toContain('phoenix_amplifier')
    expect(options.toolFilter.allow).not.toContain('phoenix_tool_factory')
    expect(options.toolFilter.allow).not.toContain('bash')
    const history = (await allowed.engine.get(task.id))?.history[0]
    expect(history?.draft).toMatchObject({ kind: 'document', mediaType: 'text/plain' })
    expect(history?.draft && JSON.parse(history.draft.body)).toMatchObject({ schema: 'phoenix.inert-table-prototype.v1', definition: payload })
    const denied = fixture(new MemoryProactivityStore(), output, events)
    const privateTask = await denied.engine.create(request)
    await denied.engine.runDue(now)
    expect((await denied.engine.get(privateTask.id))?.history[0]).not.toHaveProperty('draft')
  })
  it('does not ask the child to generate more files once the approved quota is exhausted',async()=>{
    const store=new MemoryProactivityStore()
    let n=0
    const seed=new ProactivityEngine(store,{ execute:async()=>({ summary:'Propuesta por evaluar: Draft '+String(++n),draft:prepareInitiativeDraft({ kind:'proposal',draft:{ kind:'document',body:text+' Checklist '+String(n) } },true,[])! }) })
    const task=await seed.create({ ...request,companionInitiativeDrafts:true })
    for(let i=0;i<16;i++)await seed.runDue(new Date(now.getTime()+i*300000))
    const f=fixture(store)
    expect((await f.engine.get(task.id))?.history.filter(row=>row.draft!==undefined)).toHaveLength(16)
    await f.engine.runDue(new Date(now.getTime()+16*300000))
    const options=f.start.mock.calls[0]?.[1] as { outputSchema:{ properties:Record<string,unknown> } }
    expect(options.outputSchema.properties).not.toHaveProperty('draft')
  })
  it('keeps the existing read-only schema and ignores any unapproved draft',async()=>{
    const f=fixture()
    const task=await f.engine.create(request)
    await f.engine.runDue(now)
    const args=f.start.mock.calls[0] as unknown as [string,{ outputSchema:{ properties:Record<string,unknown> } }]
    expect(args[1].outputSchema.properties).not.toHaveProperty('draft')
    expect((await f.engine.get(task.id))?.history[0]).not.toHaveProperty('draft')
  })
})
