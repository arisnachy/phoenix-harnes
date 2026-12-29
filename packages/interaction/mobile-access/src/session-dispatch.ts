import { projectAssistantCanvas, projectDelivery } from './delivery.ts'
import { projectProgress } from './progress.ts'
import { mediaForSession, readMediaChunk, type MobileMediaRef, type ReadMedia } from './media.ts'
import type { Agent } from '@phoenix-ai/dsh-agent'
import type { createUserMessage } from '@phoenix-ai/dsh-llm'
import type { Pairings } from './protocol.ts'

type Action = ReturnType<Pairings['authorize']>
type MessageFactory = typeof createUserMessage
export type PhotoAttachment = Extract<Parameters<MessageFactory>[0]['content'][number],{ type:'image' }>['attachment']
export type NoteAttachment = Extract<Parameters<MessageFactory>[0]['content'][number],{ type:'file' }>['attachment']
export function visibleAssistantText(agent:Agent,seq:number):string|undefined{
  if((agent.status!=='idle'&&agent.status!=='running')||!agent.session.surface.nodes.includes(seq))return undefined
  const row=agent.session.events.find(event=>event.seq===seq)
  if(row?.type!=='assistant/message')return undefined
  const text=row.data.message.content.flatMap(block=>block.type==='text'?[block.text]:[]).join('').trim()
  return text&&text.length<=32000?text:undefined
}
export function submitMobileMessage(agent:Agent,message:MessageFactory,text:string,note?:NoteAttachment, photo?:PhotoAttachment) {
  const request = message({ content:[
    ...(photo ? [{ type:'image' as const, attachment:photo }] : []), { type:'text',text },
  ],source:{ kind:'user',clientTransport:'phoenix-mobile',...(note?{ voiceNote:note }:{}) } })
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
    const visible = new Set(agent.session.surface.nodes)
    if (input.command.kind === 'attachment.read') {
      if (!readMedia) throw new Error('Attachment reader unavailable')
      return readMediaChunk(mediaForSession(agent.session.events,visible),input.command.id,input.command.offset,readMedia)
    }
    type VisibleMessage = { seq: number; role: string; origin?:string; text: string; media?: MobileMediaRef[] }
      & Partial<NonNullable<ReturnType<typeof projectDelivery>>>
    const messages: VisibleMessage[] = []
    const events=agent.session.events
    // Tool calls and non-public events must not evict the actual conversation.
    for (let i=events.length-1;i>=0&&messages.length<100;i--) {
      const row=events[i]
      if(!row)continue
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
      const transport=human&&'clientTransport' in row.data.source ? row.data.source.clientTransport : undefined
      const origin=transport==='phoenix-mobile'?'android':transport==='host-rpc'?'host':undefined
      const canvas = row.type === 'assistant/message' ? projectAssistantCanvas(text) : undefined
      if (canvas) {
        messages.push({ seq:row.seq,role:'delivery',...canvas,...(media.length?{ media }:{}) })
        continue
      }
      if (text || media.length) messages.push({
        seq: row.seq, role: human ? 'user' : 'assistant', ...(origin?{ origin }:{}), text, ...(media.length?{ media }:{}),
      })
    }
    const progress = projectProgress(agent.session.events, agent.status)
    return { status: agent.status, messages:messages.reverse(), ...(progress ? { progress } : {}) }
  }
}
