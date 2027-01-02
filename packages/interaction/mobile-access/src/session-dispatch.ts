import { projectAssistantCanvas, projectDelivery } from './delivery.ts'
import { projectAnswerProgress, projectProgress } from './progress.ts'
import { mediaForSession, readMediaChunk, webArtifactsForSession, readWebChunk, type MobileMediaRef, type ReadMedia } from './media.ts'
import type { Agent } from '@phoenix-ai/dsh-agent'
import { publicBlocks, type createUserMessage } from '@phoenix-ai/dsh-llm'
import type { Pairings } from './protocol.ts'

type Action = ReturnType<Pairings['authorize']>
type MessageFactory = typeof createUserMessage
export type PhotoAttachment = Extract<Parameters<MessageFactory>[0]['content'][number],{ type:'image' }>['attachment']
export type NoteAttachment = Extract<Parameters<MessageFactory>[0]['content'][number],{ type:'file' }>['attachment']
function speakableText(text:string):string|undefined{
  const value=text.replace(/```[\s\S]*?```/gu,' ').replace(/!?(?:\[([^\]\n]+)\]\([^)]*\))/gu,'$1')
    .replace(/https?:\/\/[^\s]+/giu,'').replace(/[*_`#]+/gu,'').replace(/\s+/gu,' ').trim()
  return value&&value.length<=32000?value:undefined
}
/** The same public answer has a conversational opening and optional written detail. */
export function spokenOpening(text:string):string{
  const written='Te dejé los detalles en el chat.'
  const first=text.trim().split(/\n\s*\n/u,1)[0]?.trim()
  if(!first||/^(?:[|>#]|[-*+]\s|\d+[.)]\s)|\x60{3}|<tool_call>/mu.test(first))return written
  const spoken=speakableText(first)
  if(!spoken||spoken.length>520)return written
  return spoken
}
function spokenDelivery(delivery:{ title:string;text:string;figures:readonly unknown[] }):string|undefined{
  return speakableText(delivery.text)||speakableText(delivery.title&&('Resultado disponible: '+delivery.title+'.'))
}
export function visibleAssistantText(agent:Agent,seq:number,conversation=false):string|undefined{
  if(!agent.session.surface.nodes.includes(seq))return undefined
  const row=agent.session.events.find(event=>event.seq===seq)
  if(row?.type==='tool/result'){
    const delivery=!row.data.error&&projectDelivery(row.data.meta)
    if(!delivery){const web=webArtifactsForSession(agent.session.events,new Set(agent.session.surface.nodes)).get(seq);return web?(conversation?'Te dejé el resultado en el chat.':speakableText(web.title)):undefined}
    return conversation?'Te dejé el resultado en el chat.':spokenDelivery(delivery)
  }
  if(row?.type!=='assistant/message')return undefined
  const text=publicBlocks(row.data.message).flatMap(block=>block.type==='text'?[block.text]:[]).join('').trim()
  const canvas=projectAssistantCanvas(text)
  if(canvas)return conversation?'Te dejé el resultado en el chat.':spokenDelivery(canvas)
  if(!text)return undefined
  return conversation?spokenOpening(text):speakableText(text)??'La respuesta está disponible para leer en el chat.'
}
export function submitMobileMessage(agent:Agent,message:MessageFactory,text:string,
  note?:NoteAttachment, photo?:PhotoAttachment,liveCall=false) {
  const request = message({ content:[
    ...(photo ? [{ type:'image' as const, attachment:photo }] : []), { type:'text',text },
  ],source:{ kind:'user',clientTransport:'phoenix-mobile',...(liveCall?{ liveCall:true as const }:{}),...(note?{ voiceNote:note }:{}) } })
  if(agent.status==='running')agent.steer(request)
  else agent.followup(request)
  return { status:'queued',id:request.id }
}

/** Resolve an already authenticated cold read via the Host's existing session resolver. */
export async function recoverMobileReadAgent(
  input: Action, resolve: (session: string) => Agent | undefined,
  resume: ((session: string) => Promise<void>) | undefined, allowed: () => boolean,
): Promise<Agent | undefined> {
  const agent = resolve(input.session)
  if (agent || input.command.kind !== 'session.read' || !resume) return agent
  if (!allowed()) throw new Error('Session access revoked')
  await resume(input.session)
  if (!allowed()) throw new Error('Session access revoked')
  return resolve(input.session)
}

/** Only committed visible replies and qualified deliveries; no content leaves this projection. */
function notificationCursors(agent: Agent, visible: ReadonlySet<number>, latestNativeNoticeSeq: number) {
  const completed = new Set<number>()
  const laterTool = new Set<number>()
  let latestReplySeq = 0, latestDeliverySeq = 0
  const events = agent.session.events
  const web=webArtifactsForSession(events,visible)
  for (let i = events.length - 1; i >= 0; i--) {
    const row = events[i]
    if (!row) continue
    if (row.type === 'turn/end' && row.data.reason.kind === 'completed') {
      completed.add(row.data.turn)
      continue
    }
    // Tool-only completed turns may contain a preamble, not a final reply.
    if (row.type === 'tool/call' || row.type === 'tool/result') laterTool.add(row.data.turn)
    if (!visible.has(row.seq)) continue
    if (latestReplySeq === 0 && row.type === 'assistant/message' && completed.has(row.data.turn) && !laterTool.has(row.data.turn)
      && row.data.interrupted !== true && row.data.verifiedNativeNotice === undefined
      && row.data.message.source.provider !== 'phoenix-host'
      && publicBlocks(row.data.message).some(block => block.type === 'text' && block.text.trim().length > 0
        || block.type === 'file' || block.type === 'image')) {
      latestReplySeq = row.seq
    }
    if (latestDeliverySeq === 0 && row.type === 'tool/result' && completed.has(row.data.turn)
      && !row.data.error && (projectDelivery(row.data.meta)||web.has(row.seq))) latestDeliverySeq = row.seq
    if (latestReplySeq > 0 && latestDeliverySeq > 0) break
  }
  return { status: agent.status, latestNativeNoticeSeq, latestReplySeq, latestDeliverySeq }
}

function shortPrivatePreview(text: string): string {
  const clean = text.replace(/```[\s\S]*?(?:```|$)/gu, ' ').replace(/~~~[\s\S]*?(?:~~~|$)/gu, ' ')
    .replace(/!?\[([^\]\n]+)\]\([^)]*\)/gu, '$1')
    .replace(/https?:\/\/[^\s]+/giu, '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/[*_`#]+/gu, '')
    .replace(/\s+/gu, ' ').trim()
  if (!clean) return 'Tienes una novedad en PHOENIX.'
  return clean.length <= 180 ? clean : clean.slice(0, 179).replace(/[\uD800-\uDBFF]$/u, '') + '…'
}

/** Exact latest notification only, for the already authorized private Android preview. */
function notificationPreview(agent: Agent, visible: ReadonlySet<number>, nativeSeq: number, seq: number) {
  const cursors = notificationCursors(agent, visible, nativeSeq)
  const kind = seq === cursors.latestNativeNoticeSeq ? 'notice' : seq === cursors.latestReplySeq ? 'reply'
    : seq === cursors.latestDeliverySeq ? 'delivery' : undefined
  if (!kind || seq <= 0 || !visible.has(seq)) throw new Error('Notification preview unavailable')
  const row = agent.session.events.find(event => event.seq === seq)
  if (kind === 'delivery' && row?.type === 'tool/result' && !row.data.error) {
    const delivery = projectDelivery(row.data.meta)
    if (delivery) return { kind, seq, preview: shortPrivatePreview(delivery.title) }
    const web=webArtifactsForSession(agent.session.events,visible).get(seq)
    if(web)return { kind,seq,preview:shortPrivatePreview(web.title) }
  }
  if (row?.type !== 'assistant/message') throw new Error('Notification preview unavailable')
  const text = publicBlocks(row.data.message).flatMap(block => block.type === 'text' ? [block.text] : []).join(' ')
  return { kind, seq, preview: shortPrivatePreview(text) }
}

/** Use only a workspace-scoped resolver. Never return raw history, tool arguments or reasoning. */
export function sessionDispatch(
  workspace: string, resolve: (session: string) => Agent | undefined,
  message: typeof createUserMessage, readMedia?: ReadMedia,
) {
  let webTransfer:ReturnType<typeof readWebChunk>['continuation']
  let transferSession:string|undefined
  let transferTimer:ReturnType<typeof setTimeout>|undefined
  const clearTransfer=()=>{if(transferTimer)clearTimeout(transferTimer);transferTimer=undefined;webTransfer=undefined}
  return async (input: Action,callAfter?:number) => {
    if (input.workspace !== workspace) throw new Error('Workspace mismatch')
    const agent = resolve(input.session)
    if (!agent || agent.id !== input.session) {clearTransfer();throw new Error('Session unavailable')}
    if(transferSession!==input.session){clearTransfer();transferSession=input.session}
    if (input.command.kind === 'session.stop') {
      if (agent.status === 'idle') return { status: 'idle' }
      agent.cancel({ kind: 'user' })
      return { status: 'stop-requested' }
    }
    if (input.command.kind === 'chat.send') {
      return submitMobileMessage(agent,message,input.command.text,undefined,undefined,callAfter!==undefined)
    }
    if (input.command.kind !== 'session.read' && input.command.kind !== 'attachment.read') throw new Error('Unsupported session action')
    const visible = new Set(agent.session.surface.nodes)
    if (input.command.kind === 'attachment.read') {
      if (!readMedia) throw new Error('Attachment reader unavailable')
      const { id,offset }=input.command
      const web=[...webArtifactsForSession(agent.session.events,visible).values()].find(entry=>entry.ref.attachmentId===id)
      if(web){
        const { reply,continuation }=readWebChunk(web,offset,webTransfer)
        clearTransfer();webTransfer=continuation
        if(continuation){transferTimer=setTimeout(clearTransfer,30000);transferTimer.unref()}
        return reply
      }
      clearTransfer()
      return readMediaChunk(mediaForSession(agent.session.events,visible),id,offset,readMedia)
    }
    const latestNativeNoticeSeq = agent.session.events.findLast((row) => {
      if (row.type !== 'assistant/message' || !visible.has(row.seq)) return false
      const notice = row.data.verifiedNativeNotice
      const source = row.data.message.source
      return (notice === 'finix-initiative' || notice === 'local-file-wake' || notice === 'native-reminder')
        && source.provider === 'phoenix-host' && source.model === notice
        && row.surfaceOp === 'append'
    })?.seq ?? 0
    if (input.command.noticesOnly) return { status:agent.status,latestNativeNoticeSeq }
    if (input.command.notificationsOnly) return notificationCursors(agent, visible, latestNativeNoticeSeq)
    if (input.command.notificationPreviewSeq !== undefined) {
      return notificationPreview(agent, visible, latestNativeNoticeSeq, input.command.notificationPreviewSeq)
    }
    type VisibleMessage = {
      publicProgress?:{ title:string;paragraph:string }
      spoken?:string
      seq:number
      role:string
      origin?:string
      text:string
      voiceEligible?:boolean
      media?:MobileMediaRef[]
    }
      & Partial<NonNullable<ReturnType<typeof projectDelivery>>>
    const messages: VisibleMessage[] = []
    const events=agent.session.events
    const before = input.command.copyBefore
    const exporting = before !== undefined
    const limit = exporting ? 25 : 100
    const webArtifacts=readMedia?webArtifactsForSession(events,visible):undefined
    if(webTransfer&&!Array.from(webArtifacts?.values()??[]).some(entry=>entry.ref===webTransfer?.ref))clearTransfer()
    const answerProgress=projectAnswerProgress(events,visible)
    // Tool calls and non-public events must not evict the actual conversation.
    for (let i=events.length-1;i>=0&&messages.length<limit;i--) {
      const row=events[i]
      if(!row || (before && row.seq >= before))continue
      if (!visible.has(row.seq)) continue
      const media = readMedia ? [...mediaForSession([row],visible).values()] : []
      if (row.type === 'tool/result') {
        const delivery = !row.data.error && projectDelivery(row.data.meta)
        const website=webArtifacts?.get(row.seq)
        if(website)messages.push({ seq:row.seq,role:'delivery',title:website.title,text:'',voiceEligible:true,media:[website.ref,...media.filter(ref=>ref.attachmentId!==website.ref.attachmentId)] })
        else if (delivery) messages.push({ seq: row.seq, role: 'delivery', ...delivery, voiceEligible:!!spokenDelivery(delivery), ...(media.length?{ media }:{}) })
        else if (media.length) messages.push({ seq:row.seq,role:'assistant',text:'',media })
        continue
      }
      const human = row.type === 'user/message' && row.data.source.kind === 'user'
      const content = row.type === 'assistant/message' ? publicBlocks(row.data.message) : human ? row.data.content : undefined
      if (!content) continue
      const text = content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
      const transport=human&&'clientTransport' in row.data.source ? row.data.source.clientTransport : undefined
      const origin=transport==='phoenix-mobile'?'android':transport==='host-rpc'?'host':undefined
      const publicProgress=answerProgress.get(row.seq)
      const canvas = !exporting && row.type === 'assistant/message' ? projectAssistantCanvas(text) : undefined
      if (canvas) {
        messages.push({ seq:row.seq,role:'delivery',...canvas,...(publicProgress?{ publicProgress }:{}),voiceEligible:!!spokenDelivery(canvas),...(media.length?{ media }:{}) })
        continue
      }
      if (text || media.length || publicProgress) messages.push({
        ...(callAfter!==undefined&&row.seq>callAfter&&!human&&text?{ spoken:spokenOpening(text) }:{}),
        ...(publicProgress?{ publicProgress }:{}),
        seq: row.seq, role: human ? 'user' : 'assistant', ...(origin?{ origin }:{}), text, ...(media.length?{ media }:{}),
      })
    }
    if (exporting) {
      const page: VisibleMessage[] = []
      let size = 0
      for (const message of messages) {
        const length = JSON.stringify(message).length
        if (page.length && size + length > 60000) break
        page.push(message)
        size += length
      }
      const more = page.length < messages.length || messages.length === limit
      return { copyPage: page.reverse(), copyBefore: more ? page[0]?.seq ?? 0 : 0 }
    }
    const progress = projectProgress(agent.session.events, agent.status)
    return { status: agent.status, messages:messages.reverse(), ...(progress ? { progress } : {}),
      ...(input.command.includeNotificationCursor ? notificationCursors(agent, visible, latestNativeNoticeSeq)
        : latestNativeNoticeSeq > 0 ? { latestNativeNoticeSeq } : {}) }
  }
}
