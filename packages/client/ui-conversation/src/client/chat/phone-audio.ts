import type { ConversationSnapshot } from '@phoenix-ai/dsh-client-runtime/client'

/** A mobile contribution silences automatic Desktop narration for this turn only. */
export function phoneAudio(snapshot: ConversationSnapshot, turn: number): boolean {
  return snapshot.chat.locations.getTurn(turn).some((key) => {
    const node = snapshot.chat.nodes.get(key)
    if (node?.kind !== 'user' && node?.kind !== 'steering') return false
    const data = node.data as { source?: unknown }
    const source = data.source
    return !!source && typeof source === 'object' && 'kind' in source && source.kind === 'user'
      && 'clientTransport' in source && source.clientTransport === 'phoenix-mobile'
  })
}
