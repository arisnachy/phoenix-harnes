import { describe,expect,it } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import AgentRegistry from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import LlmRuntime,{ CallId,LlmAdapter,createUserMessage,type LlmResolvedModelInfo,type StreamChunk } from '@phoenix-ai/dsh-llm'
import SessionStore,{ SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import { MemoryProactivityStore,ProactivityEngine,NATIVE_REMINDER_INSTRUCTION } from '@phoenix-ai/dsh-hardness-adapters/src/proactivity-engine.ts'
import { createProactivityExecutor } from '@phoenix-ai/dsh-hardness-adapters/src/proactivity-runtime.ts'

import { createNativeReminderTool } from '@phoenix-ai/dsh-hardness-adapters/src/proactivity-tools.ts'

// Script only the model's response; the actual Host constructs prompt snapshots,
// dispatches the registered tool, persists its task and performs native delivery.
describe('Native reminder through the actual agent request lifecycle',()=>{
  it('accepts a human request after the Host appends its real system snapshot, then delivers without another model request',async()=>{
    const ctx=new Context(),text='Llevar el informe ficticio',runAt=new Date(Date.now()+120_000).toISOString()
    try{
      await ctx.plugin(LlmRuntime);await ctx.plugin(SessionStore);await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime);await ctx.plugin(AgentRegistry);await ctx.plugin(AgentLoop,{ agents:[] })
      ctx.systemPrompt.context({ name:'qa-static-context',order:1,text:'Synthetic runtime context; no action requested.' })
      const adapter=new class extends LlmAdapter{
        requests=0
        override resolveModel(provider:string,model:string):Promise<LlmResolvedModelInfo>{
          return Promise.resolve({ provider,id:model,name:model })
        }
        async * stream():AsyncIterable<StreamChunk>{
          this.requests+=1
          if(this.requests===1){
            const id=CallId('qa-reminder-real-tool'),name='phoenix_reminder_create',args=JSON.stringify({ text,runAt })
            yield { type:'block-start',index:0,blockType:'tool-call' }
            yield { type:'tool-call-delta',index:0,id,name,argumentsDelta:args }
            yield { type:'block-end',index:0,block:{ type:'tool-call',id,name,arguments:args } }
            yield { type:'finish',reason:{ kind:'tool-calls' } }
          }else{
            yield { type:'block-start',index:0,blockType:'text' }
            yield { type:'text-delta',index:0,text:'Recordatorio solicitado.' }
            yield { type:'block-end',index:0,block:{ type:'text',text:'Recordatorio solicitado.' } }
            yield { type:'finish',reason:{ kind:'stop' } }
          }
        }
      }()
      ctx.llm.registerAdapter(['qa-reminder'],adapter)
      const owner=ctx.agentLoop.create(SessionId('qa-real-reminder'),{ provider:'qa-reminder',model:'qa-reminder' })
      const executor=createProactivityExecutor(ctx.agents,undefined,{ pollMs:1000,privateWorkProvider:'spawn',privateWorkResultChars:1000 })
      const engine=new ProactivityEngine(new MemoryProactivityStore(),executor)
      ctx.tools.register(createNativeReminderTool(engine))
      owner.followup(createUserMessage({ source:{ kind:'user' },content:[{ type:'text',text:'Recuérdame llevar el informe ficticio' }] }))
      await owner.whenIdle()
      const log=owner.session.events
      const human=log.findIndex(event=>event.type==='user/message'&&event.data.source.kind==='user')
      const snapshot=log.findIndex(event=>event.type==='user/message'&&event.data.source.kind==='plugin'
        &&event.data.source.plugin==='@phoenix-ai/dsh-system-prompt'&&event.data.source.form==='snapshot')
      const call=log.findIndex(event=>event.type==='tool/call'&&event.data.name==='phoenix_reminder_create')
      expect(human).toBeGreaterThan(-1);expect(snapshot).toBeGreaterThan(human);expect(call).toBeGreaterThan(snapshot)
      const tasks=await engine.list();expect(tasks).toHaveLength(1)
      expect(tasks[0]).toMatchObject({ nativeReminderText:text,status:'scheduled',targetAgentId:owner.id })
      expect(adapter.requests).toBe(2)
      await engine.runDue(new Date(runAt));await owner.whenIdle()
      expect(adapter.requests).toBe(2)
      expect(owner.session.events.filter(event=>event.type==='assistant/message'&&event.data.message.source.provider==='phoenix-host'
        &&event.data.message.source.model==='native-reminder')).toHaveLength(1)
      expect(await engine.get(tasks[0]!.id)).toMatchObject({ status:'completed' })
    }finally{await ctx.fiber.dispose()}
  })
})

describe('Native scheduled reminder, real Host without an LLM adapter',()=>{
  it.each([
    ['Enviar el informe ficticio a un contacto (solo recuerdo)','Enviar el informe ficticio a un contacto (solo recuerdo)'],
    ['Ver ![nota](https://example.invalid/p.png)','Ver \\!\\[nota\\](https://example.invalid/p.png)'],
  ])('commits the exact reminder to the owner chat once, even if delivery is retried: %s',async(text,visibleText)=>{
    const ctx=new Context()
    try{
      await ctx.plugin(LlmRuntime);await ctx.plugin(SessionStore);await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime);await ctx.plugin(AgentRegistry);await ctx.plugin(AgentLoop,{ agents:[] })
      const owner=ctx.agentLoop.create(SessionId('qa-owner-reminder'),{ provider:'unavailable-qa',model:'unavailable-qa' })
      const other=ctx.agentLoop.create(SessionId('qa-other-reminder'),{ provider:'unavailable-qa',model:'unavailable-qa' })
      const executor=createProactivityExecutor(ctx.agents,undefined,{ pollMs:1000,privateWorkProvider:'spawn',privateWorkResultChars:1000 })
      const engine=new ProactivityEngine(new MemoryProactivityStore(),executor)
      const scheduledFor='2026-12-31T13:30:00.000Z'
      const task=await engine.create({ title:'Recordatorio local',instruction:NATIVE_REMINDER_INSTRUCTION,
        runAt:scheduledFor,createdBy:'user',delivery:'chat',targetAgentId:owner.id,nativeReminderText:text })
      await engine.runDue(new Date(scheduledFor))
      const visible=()=>owner.session.events.filter(event=>event.type==='assistant/message')
      expect(visible()).toHaveLength(1)
      expect(visible()[0]?.data.message.source).toMatchObject({ provider:'phoenix-host',model:'native-reminder' })
      expect(visible()[0]?.data.message.content).toEqual([{ type:'text',text:'Recordatorio: '+visibleText+'\nProgramado: '+scheduledFor }])
      const after=await engine.get(task.id)
      expect(after?.status).toBe('completed')
      const receipt=after?.history[0]
      expect(receipt?.status).toBe('completed')
      await executor.execute({ task,phase:'deliver',scheduledFor,idempotencyKey:receipt!.idempotencyKey,instruction:NATIVE_REMINDER_INSTRUCTION })
      expect(visible()).toHaveLength(1)
      expect(other.session.events.some(event=>event.type==='assistant/message')).toBe(false)
      expect(owner.session.events.some(event=>event.type==='tool/call'||event.type==='request/header')).toBe(false)
    }finally{await ctx.fiber.dispose()}
  })
})
