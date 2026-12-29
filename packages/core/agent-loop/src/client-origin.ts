import type { Message } from '@phoenix-ai/dsh-llm'

/** Server-derived transport of the latest human message in the open turn, not presence, location or permission. */
export function clientOriginInstruction(messages: readonly Message[]): string | undefined {
  const current = messages.findLast(message => message.role === 'user' && message.source.kind === 'user')
  const source = current?.source
  if (source?.kind !== 'user' || !('clientTransport' in source)) return undefined
  switch (source.clientTransport) {
    case 'phoenix-mobile':
      return 'Current human message arrived from authenticated PHOENIX Mobile (Android). '
        + 'Return results in mobile-compatible chat or authorized attachments, not only on the desktop screen. '
        + 'This does not establish the user’s physical location or grant control of the phone.'
    case 'host-rpc':
      return 'Current human message arrived through the standard PHOENIX Host interface (Desktop/web or another RPC client), '
        + 'not the paired Android app. Physical location and device permissions are unverified.'
    default:
      return undefined
  }
}
