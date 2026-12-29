import { projectDelivery } from './delivery.ts'
import { projectProgress } from './progress.ts'
import { mediaForSession, readMediaChunk, type MobileMediaRef, type ReadMedia } from './media.ts'
import type { Agent } from '@phoenix-ai/dsh-agent'
import type { createUserMessage } from '@phoenix-ai/dsh-llm'
import type { Pairings } from './protocol.ts'

type Action = ReturnType<Pairings['authorize']>
type MessageFactory = typeof createUserMessage
export type NoteAttachment = Extract<Parameters<MessageFactory>[0]['content'][number],{ type:'file' }>['attachment']
export function visibleAssistantText(agent:Agent,seq:number):string|undefined{
  if(agent.status!=='idle'||!agent.session.surface.nodes.slice(-100).includes(seq))return undefined
  const row=agent.session.events.find(event=>event.seq===seq)
  if(row?.type!=='assistant/message')return undefined
  const text=row.data.message.content.flatMap(block=>block.type==='text'?[block.text]:[]).join('').trim()
  return text&&text.length<=4000?text:undefined
}
export function submitMobileMessage(agent:Agent,message:MessageFactory,text:string,note?:NoteAttachment) {
  const request = message({ content:[{ type:'text',text }],source:{ kind:'user',clientTransport:'phoenix-mobile',...(note?{ voiceNote:note }:{}) } })
  if(agent.status==='running')agent.steer(request)
  else agent.followup(request)
  return { status:'queued',id:request.id }
}

/** Use only a workspace-scoped resolver. Never return raw history, tool arguments or reasoning. */
export function sessionDispatch(
  workspace: string, resolve: (session: string) => Agent | undefined,
  message: typeof createUserMessage, readMedia?: ReadMedia,
) {
  return async (input: Action) => {
    if (input.workspace !== workspace) throw new Error('Workspace mismatch')
    const agent = resolve(input.session)
    if (!agent || agent.id !== input.session) throw new Error('Session unavailable')
    if (input.command.kind === 'session.stop') {
      if (agent.status === 'idle') return { status: 'idle' }
      agent.cancel({ kind: 'user' })
      return { status: 'stop-requested' }
    }
    if (input.command.kind === 'chat.send') {
      return submitMobileMessage(agent,message,input.command.text)
    }
    if (input.command.kind !== 'session.read' && input.command.kind !== 'attachment.read') throw new Error('Unsupported session action')
    const visible = new Set(agent.session.surface.nodes.slice(-100))
    if (input.command.kind === 'attachment.read') {
      if (!readMedia) throw new Error('Attachment reader unavailable')
      return readMediaChunk(mediaForSession(agent.session.events,visible),input.command.id,input.command.offset,readMedia)
    }
    type VisibleMessage = { seq: number; role: string; text: string; media?: MobileMediaRef[] }
      & Partial<NonNullable<ReturnType<typeof projectDelivery>>>
    const messages: VisibleMessage[] = []
    for (const row of agent.session.events) {
      if (!visible.has(row.seq)) continue
      const media = readMedia ? [...mediaForSession([row],visible).values()] : []
      if (row.type === 'tool/result') {
        const delivery = !row.data.error && projectDelivery(row.data.meta)
        if (delivery) messages.push({ seq: row.seq, role: 'delivery', ...delivery, ...(media.length?{ media }:{}) })
        else if (media.length) messages.push({ seq:row.seq,role:'assistant',text:'',media })
        continue
      }
      const human = row.type === 'user/message' && row.data.source.kind === 'user'
      const content = row.type === 'assistant/message' ? row.data.message.content : human ? row.data.content : undefined
      if (!content) continue
      const text = content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
      if (text || media.length) messages.push({ seq: row.seq, role: human ? 'user' : 'assistant', text, ...(media.length?{ media }:{}) })
    }
    const progress = projectProgress(agent.session.events, agent.status)
    return { status: agent.status, messages, ...(progress ? { progress } : {}) }
  }
}
