import { expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import AgentRegistry from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import LlmRuntime, { createUserMessage } from '@phoenix-ai/dsh-llm'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import { createPhoenixCanvasTool } from '../../../hardness/adapters/src/canvas-tool.ts'
import { createAssistantMailSendTool } from '../../../hardness/adapters/src/assistant-mail-tool.ts'
import { ownerAttachmentSend, consumeOwnerAttachmentGrant, type OwnerAttachmentPayload } from '../../../hardness/adapters/src/assistant-mail-attachment.ts'
import type { AssistantMailControl } from '../../../hardness/adapters/src/assistant-mail-runtime.ts'
import { MockAdapter, textResponse, toolCallResponse } from './mock-adapter.ts'

it.each(['approved','denied','changed-inbox','cancelled'] as const)('AgentMail trusts only the exact reviewed native attachment: %s', async (mode)=>{
  const ctx=new Context()
  const html='<!doctype html><html><body><h1>Native fixture</h1></body></html>'
  const seen:OwnerAttachmentPayload[]=[]
  let inboxId='sender@example.invalid'
  let cancel: (()=>void)|undefined
  const ask=vi.fn(async (_request: { reason?:string })=>{
    if(mode==='changed-inbox')inboxId='replacement@example.invalid'
    if(mode==='cancelled')cancel?.()
    return mode==='denied'?'rejected':'allowed-once'
  })
  const service={ status:async()=>({ state:'ready',inboxId,ownerEmail:'owner@example.invalid',connection:'connected' }),
    [ownerAttachmentSend]:async(grant:object)=>{seen.push(consumeOwnerAttachmentGrant(grant));return { messageId:'fixture-sent',threadId:'thread',from:inboxId,to:'owner@example.invalid' }},
  } as unknown as AssistantMailControl
  try{
    await ctx.plugin(LlmRuntime);await ctx.plugin(SessionStore);await ctx.plugin(SystemPrompt);await ctx.plugin(ToolRuntime)
    await ctx.plugin(AgentRegistry);await ctx.plugin(AgentLoop,{ agents:[] })
    ctx.provide('approval',{ request:ask } as never)
    ctx.tools.register(createPhoenixCanvasTool())
    ctx.tools.register(createAssistantMailSendTool(()=>service))
    const script=[toolCallResponse('fixture-web','phoenix_canvas',{ title:'Native fixture',html,purpose:'website' }),textResponse('website ready')]
    ctx.llm.registerAdapter(['mock'],new MockAdapter(script))
    const agent=ctx.agentLoop.create(SessionId('agentmail-attachment-'+mode),{ provider:'mock',model:'mock' })
    cancel=()=>{ agent.cancel({ kind:'user' }) }
    const send=(text:string)=>{agent.followup(createUserMessage({ source:{ kind:'user',clientTransport:'phoenix-mobile' },content:[{ type:'text',text }] }))}
    send('Crear una pagina ficticia');await agent.whenIdle()
    script.splice(0,script.length,toolCallResponse('fixture-mail','phoenix_mail_send',{ subject:'Website fixture',text:'Archivo separado.',
      attachment_artifact_ids:['phoenix-canvas:fixture-web'] }),textResponse('done'),textResponse('done'))
    send('Envia el HTML por correo como archivo');await agent.whenIdle()
    expect(ask).toHaveBeenCalledOnce()
    expect(ask.mock.calls[0]?.[0].reason).toContain('Native fixture.html')
    expect(ask.mock.calls[0]?.[0].reason).toContain('SHA-256')
    expect(seen).toHaveLength(mode==='approved'?1:0)
    if(mode==='approved'){
      expect(seen[0]?.attachments[0]?.data).toBe(html)
      expect(seen[0]?.to).toBe('owner@example.invalid')
      expect(typeof seen[0]?.token).toBe('symbol')
      expect(seen[0]?.key).toBe(`phoenix-chat-mail-${agent.id}-fixture-mail`)
    }
  }finally{await ctx.fiber.dispose()}
})
