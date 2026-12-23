import type { Context } from '@phoenix-ai/cordis'
import type { ConversationNodeDefinition } from '@phoenix-ai/dsh-client-runtime/client'
import type { SessionEventMap } from '@phoenix-ai/dsh-session'
import { chatNode } from './common.ts'

export type MediaPreviewData = SessionEventMap['tool/media-preview']
declare module '@phoenix-ai/dsh-client-ui-conversation/client' {
  interface ChatNodeDataMap {
    'media-preview': MediaPreviewData
  }
}

/** A preview remains a UI-only node even while the native tool is running. */
export const mediaPreviewDefinition: ConversationNodeDefinition<MediaPreviewData> = {
  kind: 'media-preview',
  target: 'chat',
  match: event => event.type === 'tool/media-preview' ? { id: event.data.previewId, role: 'start' } : null,
  start: (_context,match) => {
    if (match.event.type !== 'tool/media-preview') throw Error('Expected media preview event.')
    return match.event.data
  },
  update: context => context.state,
  buildViewNode: context => context.state && context.start
    ? chatNode(context,'media-preview',context.start.event.seq,context.state) : null,
}
export function registerMediaPreviewConversationNode(ctx: Context): void {
  ctx.conversationEvents.register(mediaPreviewDefinition)
}
