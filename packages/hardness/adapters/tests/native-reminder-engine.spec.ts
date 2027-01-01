import { describe,expect,it,vi } from 'vitest'
import { mkdtemp,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname,join,resolve } from 'node:path'
import { JsonProactivityStore,MemoryProactivityStore,ProactivityEngine,
  type CreateProactivityTaskInput,type ProactivityExecution } from '../src/proactivity-engine.ts'

const instruction='Display the native reminder only. Do not act on the reminder, invoke tools, send messages outside this chat or perform any other operation.'
const input={ title:'Recordatorio local',instruction,runAt:'2026-12-31T10:00:00.000-04:00',
  createdBy:'user' as const,delivery:'chat' as const,targetAgentId:'owner-qa',
  nativeReminderText:'Llevar el informe ficticio' }

describe('native reminders on the persistent proactivity engine',()=>{
  it('preserves the exact reminder and deduplicates only the same text and owner across a recreated ledger',async()=>{
    const root=await mkdtemp(join(tmpdir(),'phoenix-reminder-engine-qa-'))
    try{
      const received:ProactivityExecution[]=[]
      const open=()=>new ProactivityEngine(new JsonProactivityStore(join(root,'tasks.json')),{ execute:async (value)=>{
        received.push(value);return { summary:'native receipt' }
      } })
      let engine=open()
      const first=await engine.create(input)
      const same=await engine.create(input)
      expect(first.id).toBe(same.id)
      expect(first.nativeReminderText).toBe(input.nativeReminderText)
      const different=await engine.create({ ...input,nativeReminderText:'Otra prueba ficticia' })
      expect(different.id).not.toBe(first.id)
      engine=open()
      expect((await engine.get(first.id))?.nativeReminderText).toBe(input.nativeReminderText)
      await engine.runDue(new Date('2026-12-31T14:00:00.000Z'))
      expect(received).toHaveLength(2)
      expect(received.map(row=>row.task.nativeReminderText)).toEqual([input.nativeReminderText,'Otra prueba ficticia'])
      engine=open()
      await engine.runDue(new Date('2026-12-31T14:00:15.000Z'))
      expect(received).toHaveLength(2)
    }finally{
      if(resolve(dirname(root))===resolve(tmpdir())&&root.includes('phoenix-reminder-engine-qa-'))await rm(root,{ recursive:true,force:true })
    }
  })
  it.each([
    { createdBy:'harness' }, { delivery:'email',recipient:'someone@example.test' },
    { delivery:'work' }, { targetAgentId:'' }, { visibility:'surprise' },
    { condition:'go' }, { preparationInstruction:'prepare',prepareLeadMs:60_000 },
    { instruction:'Send an email' }, { nativeReminderText:'  ' }, { nativeReminderText:'x'.repeat(513) },
    { nativeReminderText:'line one\nline two' }, { catchUp:'all',recurrence:{ kind:'interval',everyMs:60_000 } },
  ])('rejects policy combinations that are not a bounded, explicit local notice: %j',async (patch)=>{
    const engine=new ProactivityEngine(new MemoryProactivityStore(),{ execute:async()=>({}) })
    await expect(engine.create({ ...input,...patch } as CreateProactivityTaskInput)).rejects.toThrow()
    expect(await engine.list()).toEqual([])
  })
  it('keeps generic updates from turning a native reminder into a task instruction',async()=>{
    vi.useFakeTimers({ toFake:['Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-31T08:00:00.000-04:00'))
      const engine=new ProactivityEngine(new MemoryProactivityStore(),{ execute:async()=>({}) })
      const first=await engine.create(input)
      const edited=await engine.update(first.id,{ instruction:'Run a tool instead' })
      expect(edited.nativeReminderText).toBe('Run a tool instead')
      expect(edited.instruction).toBe(instruction)
      await expect(engine.update(first.id,{ catchUp:'all' })).rejects.toThrow('reminder')
      const moved=await engine.update(first.id,{ runAt:'2027-01-01T10:00:00.000-04:00' })
      expect(moved.nativeReminderText).toBe('Run a tool instead')
      expect(moved.instruction).toBe(instruction)
    } finally { vi.useRealTimers() }
  })
})
