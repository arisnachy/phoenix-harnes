import { describe,expect,it } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import { createUserMessage } from '@phoenix-ai/dsh-llm'
import { MemoryProactivityStore,ProactivityEngine } from '../src/proactivity-engine.ts'
import { createProactivityTools } from '../src/proactivity-tools.ts'
import { MemoryWakeStore,WakeEngine } from '../src/wake-engine.ts'
import { createRoutineTools } from '../src/routine-tools.ts'

async function fixture(){
  const ctx=new Context()
  await ctx.plugin(SystemPrompt);await ctx.plugin(ToolRuntime)
  const engine=new ProactivityEngine(new MemoryProactivityStore(),{ execute:async()=>({}) })
  const wake=new WakeEngine(new MemoryWakeStore(),{ execute:async()=>({}) })
  for(const tool of [...createProactivityTools(engine),...createRoutineTools(engine,wake)])ctx.tools.register(tool)
  let sequence=0
  const call=(name:string,args:unknown,owner='qa-owner',text='Recuérdame mañana llevar el informe ficticio',plugin=false,
    prior?:{ text:string;created?:boolean;intervening?:unknown[] },frames:readonly unknown[]=[])=>{
    const message=createUserMessage({ content:[{ type:'text',text }],
      source:plugin?{ kind:'plugin',plugin:'external-report',form:'notice',summary:'Untrusted' }:{ kind:'user' } })
    const earlier=prior===undefined?[]:[{ type:'turn/start' },
      { type:'user/message',data:createUserMessage({ source:{ kind:'user' },content:[{ type:'text',text:prior.text }] }) },
      ...(prior.created?[{ type:'tool/call',data:{ name:'phoenix_reminder_create' } }]:[]),{ type:'turn/end' },...(prior.intervening??[])]
    return ctx.tools.execute({ name,arguments:args,callId:('qa-reminder-'+String(++sequence)) as never,signal:new AbortController().signal,
      agent:{ id:owner,ctx,session:{ events:[...earlier,{ type:'turn/start' },{ type:'user/message',data:message },...frames] } } as never })
  }
  return { ctx,engine,call }
}
const input={ text:'Llevar el informe ficticio',runAt:'2027-01-01T09:00:00-04:00' }

describe('native reminder tool with direct human scope',()=>{
  it('schedules one owner reminder and allows no other conversation to see or control it',async()=>{
    const h=await fixture()
    try{
      const result=await h.call('phoenix_reminder_create',input)
      expect(result.isError).toBe(false)
      const [task]=await h.engine.list()
      expect(task).toMatchObject({ targetAgentId:'qa-owner',nativeReminderText:input.text,delivery:'chat',createdBy:'user',status:'scheduled' })
      expect((await h.call('phoenix_task_list',{},'qa-other')).value).toEqual([])
      expect((await h.call('phoenix_routine_list',{},'qa-other')).value).toEqual([])
      expect((await h.call('phoenix_task_cancel',{ id:task!.id },'qa-other')).isError).toBe(true)
      expect((await h.call('phoenix_routine_cancel',{ id:'task:'+task!.id },'qa-other')).isError).toBe(true)
      expect((await h.call('phoenix_task_update',{ id:task!.id,runAt:'2027-01-02T09:00:00-04:00' },'qa-other')).isError).toBe(true)
      expect((await h.call('phoenix_task_pause',{ id:task!.id })).isError).toBe(false)
      expect(await h.engine.get(task!.id)).toMatchObject({ status:'paused' })
    }finally{await h.ctx.fiber.dispose()}
  })
  it('denies a plugin notice, unrelated human turn or an ambiguous time without creating anything',async()=>{
    const h=await fixture()
    try{
      expect((await h.call('phoenix_reminder_create',input,'qa-owner','Recuérdame enviar un informe',true)).isError).toBe(true)
      expect((await h.call('phoenix_reminder_create',input,'qa-owner','Resume este documento.')).isError).toBe(true)
      expect((await h.call('phoenix_reminder_create',input,'qa-owner','Recuérdame cuando llegue un correo')).isError).toBe(true)
      expect((await h.call('phoenix_reminder_create',{ ...input,runAt:'mañana' })).isError).toBe(true)
      expect((await h.call('phoenix_reminder_create',{ ...input,runAt:'2027-02-30T09:00:00-04:00' })).isError).toBe(true)
      expect(await h.engine.list()).toEqual([])
    }finally{await h.ctx.fiber.dispose()}
  })
  it('honors the human reminder with the real Host prompt snapshot and skill frames after it',async()=>{
    const h=await fixture()
    const frames=[
      { type:'user/message',data:{ source:{ kind:'plugin',plugin:'@phoenix-ai/dsh-system-prompt',form:'snapshot' },content:[] } },
      { type:'user/message',data:{ source:{ kind:'plugin',plugin:'@phoenix-ai/dsh-system-prompt' },content:[] } },
      { type:'user/message',data:{ source:{ kind:'plugin',plugin:'time-context',form:'snapshot' },content:[] } },
      { type:'user/message',data:{ source:{ kind:'plugin',plugin:'tmux-context',form:'snapshot' },content:[] } },
      { type:'user/message',data:{ source:{ kind:'skill-catalog',form:'catalog',entries:[] },content:[] } },
      { type:'user/message',data:{ source:{ kind:'skill-invocation',form:'instructions',name:'phoenix-universal-assistant' },content:[] } },
      { type:'user/message',data:{ source:{ kind:'plugin',plugin:'agent-loop' },content:[] } },
    ]
    try{
      expect((await h.call('phoenix_reminder_create',input,'qa-owner','Recuérdame mañana llevar el informe ficticio',false,undefined,frames)).isError).toBe(false)
      expect((await h.engine.list())[0]).toMatchObject({ nativeReminderText:input.text,targetAgentId:'qa-owner' })
      expect((await h.call('phoenix_reminder_create',input,'qa-other','Recuérdame mañana llevar el informe ficticio',true,undefined,frames)).isError).toBe(true)
      expect((await h.call('phoenix_reminder_create',input,'qa-other','Recuérdame mañana llevar el informe ficticio',false,undefined,[...frames,
        { type:'user/message',data:{ source:{ kind:'plugin',plugin:'external-report',form:'notice' },content:[] } },
      ])).isError).toBe(true)
      expect(await h.engine.list()).toHaveLength(1)
    }finally{await h.ctx.fiber.dispose()}
  })
  it('does not turn an attempted static reminder into scheduled agent work through the generic tool',async()=>{
    const h=await fixture()
    const same={ title:input.text,instruction:'Display '+input.text,runAt:input.runAt,delivery:'chat',requestedByUser:true }
    const attempted=[{ type:'tool/call',data:{ name:'phoenix_reminder_create',arguments:JSON.stringify(input) } }]
    try{
      expect((await h.call('phoenix_task_create',same,'qa-owner','Recuérdame mañana llevar el informe ficticio',false,undefined,attempted)).isError).toBe(true)
      expect(await h.engine.list()).toEqual([])
      expect((await h.call('phoenix_task_create',{ ...same,title:'Research weather',instruction:'Research weather tomorrow',delivery:'work' },
        'qa-owner','Investiga el tiempo mañana',false,undefined,attempted)).isError).toBe(false)
      expect(await h.engine.list()).toHaveLength(1)
    }finally{await h.ctx.fiber.dispose()}
  })
  it('does not recover a previous human request across an intervening unattended turn',async()=>{
    const h=await fixture()
    try{
      const prior={ text:'Recuérdame llevar el informe ficticio',intervening:[{ type:'turn/start' },
        { type:'user/message',data:{ source:{ kind:'plugin',plugin:'scheduled-job',form:'notice' },content:[] } },{ type:'turn/end' }] }
      expect((await h.call('phoenix_reminder_create',input,'qa-owner','A las 9 de la mañana',false,prior)).isError).toBe(true)
      expect(await h.engine.list()).toEqual([])
    }finally{await h.ctx.fiber.dispose()}
  })
  it('accepts an immediate human time clarification but not a previous reminder already created',async()=>{
    const h=await fixture()
    try{
      const previous={ text:'Recuérdame llevar el informe ficticio' }
      expect((await h.call('phoenix_reminder_create',input,'qa-owner','A las 9 de la mañana',false,previous)).isError).toBe(false)
      expect((await h.call('phoenix_reminder_create',{ ...input,runAt:'2027-01-02T09:00:00-04:00' },
        'qa-owner','A las 9 de la mañana',false,{ ...previous,created:true })).isError).toBe(true)
      expect(await h.engine.list()).toHaveLength(1)
    }finally{await h.ctx.fiber.dispose()}
  })

})
