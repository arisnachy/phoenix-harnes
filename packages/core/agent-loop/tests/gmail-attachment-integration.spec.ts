import { Buffer } from 'node:buffer'
import { expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import AgentRegistry from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import LlmRuntime, { createUserMessage, createToolResultMessage, CallId } from '@phoenix-ai/dsh-llm'
import SessionStore, { Session, SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import { createPhoenixCanvasTool } from '../../../hardness/adapters/src/canvas-tool.ts'
import { apply } from '../../../credentials/tool-google-workspace/src/index.ts'
import { attachmentRequested, resolveMailAttachments } from '@phoenix-ai/dsh-tools'
import { MockAdapter, textResponse, toolCallResponse } from './mock-adapter.ts'

it.each(['host-rpc', 'phoenix-mobile'] as const)('attaches a native website from SessionStore with fake Gmail: %s', async (transport) => {
  const ctx = new Context()
  const html = '<!doctype html><html><head><title>Bruma fixture</title></head><body><h1>Bruma fixture</h1></body></html>'
  const request = vi.fn(async (_input: { path: string; body?: string }) => ({ status: 200, ok: true, body: '{"id":"fixture-sent"}' }))
  const ask = vi.fn(async () => 'allowed-once')
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.provide('googleApi', { request } as never)
    ctx.provide('approval', { request: ask } as never)
    ctx.tools.register(createPhoenixCanvasTool())
    apply(ctx)
    const first = toolCallResponse('fixture-web', 'phoenix_canvas', { title: 'Bruma fixture', html, purpose: 'website' })
    const second = toolCallResponse('fixture-mail', 'gmail_send', { to: 'recipient@example.invalid', subject: 'Website fixture', body: 'Te adjunto el archivo.',
      attachment_artifact_ids: ['phoenix-canvas:fixture-web'] })
    const script = [first, textResponse('website created')]
    ctx.llm.registerAdapter(['mock'], new MockAdapter(script))
    const agent = ctx.agentLoop.create(SessionId('fixture-native-attachment'), { provider: 'mock', model: 'mock' })
    const send = (text: string) => { agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user', clientTransport: transport } })) }
    send('Crear una pagina web ficticia')
    await agent.whenIdle()
    const id = 'phoenix-canvas:fixture-web'
    const [attachment] = resolveMailAttachments([id], agent.session.events, agent.session.surface.nodes)
    expect(attachment?.data).toContain('Bruma fixture')
    expect(attachmentRequested(agent.session.events)).toBe(false)
    script.splice(0, script.length, second, textResponse('done'), textResponse('done'), textResponse('done'))
    send('Mandamela por correo como archivo adjunto')
    await agent.whenIdle()
    const userMessage = agent.session.events.findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
    expect(userMessage?.type === 'user/message' && userMessage.data.source.kind === 'user' && userMessage.data.source.clientTransport).toBe(transport)
    expect(request).toHaveBeenCalledOnce()
    expect(ask).toHaveBeenCalledOnce()
    const input = request.mock.calls[0]?.[0]
    const raw = JSON.parse(input?.body ?? '{}') as { raw: string }
    const mime = Buffer.from(raw.raw, 'base64url').toString('utf8')
    expect(mime).toContain('Content-Disposition: attachment; filename="Bruma fixture.html"')
    const boundary = /boundary="([^"]+)"/u.exec(mime)?.[1]
    const file = mime.split('--' + String(boundary))[2]?.split('\r\n\r\n')[1]?.trim() ?? ''
    expect(Buffer.from(file, 'base64').toString()).toBe(attachment?.data)
  } finally { await ctx.fiber.dispose() }
})


it('actual Session history keeps only unresolved attachment intent through recipient clarification; successful file send closes it', () => {
  const session=Session.create(SessionId('fixture-attachment-clarification'))
  let turn=0
  const begin=(text:string)=>{
    session.append('turn/start',{ turn:++turn })
    session.append('step/start',{ turn,step:1 })
    session.append('user/message',createUserMessage({ source:{ kind:'user',clientTransport:'phoenix-mobile' },content:[{ type:'text',text }] }),{ surfaceOp:'append' })
  }
  const end=()=>{session.append('step/end',{ turn,step:1 });session.append('turn/end',{ turn,reason:{ kind:'completed' } })}
  const success=(file:boolean)=>{
    const callId=CallId(`fixture-mail-${turn}`)
    const call=session.append('tool/call',{ turn,step:1,callId,name:'gmail_send',arguments:JSON.stringify(file?{ attachment_artifact_ids:['fixture'] }:{ body:'text' }) })
    session.append('tool/result',{ turn,step:1,message:createToolResultMessage({ callId,isError:false,content:[{ type:'text',text:'fixture response' }] }) },{ surfaceOp:'append',sourceEventSeqs:[call.seq] })
  }
  begin('envia el HTML por correo');expect(attachmentRequested(session.events)).toBe(true);end()
  begin('a owner@example.invalid');expect(attachmentRequested(session.events)).toBe(true);success(false);end()
  begin('si, en ese correo');expect(attachmentRequested(session.events)).toBe(true);success(true);end()
  begin('si envialo');expect(attachmentRequested(session.events)).toBe(false);end()
  begin('adjunta archivo');end();begin('no lo envies');expect(attachmentRequested(session.events)).toBe(false);end()
  begin('a other@example.invalid');expect(attachmentRequested(session.events)).toBe(false);end()
  begin('adjunta archivo');end();begin('revisa el adjunto y responde al cliente');expect(attachmentRequested(session.events)).toBe(false);end()
})
