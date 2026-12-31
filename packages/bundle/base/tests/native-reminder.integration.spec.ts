import { describe,expect,it } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import AgentRegistry from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import LlmRuntime from '@phoenix-ai/dsh-llm'
import SessionStore,{ SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import { MemoryProactivityStore,ProactivityEngine,NATIVE_REMINDER_INSTRUCTION } from '@phoenix-ai/dsh-hardness-adapters/src/proactivity-engine.ts'
import { createProactivityExecutor } from '@phoenix-ai/dsh-hardness-adapters/src/proactivity-runtime.ts'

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
