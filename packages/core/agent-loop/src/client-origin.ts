import type { Message } from '@phoenix-ai/dsh-llm'

/** Server-derived transport of the latest human message in the open turn, not presence, location or permission. */
export function clientOriginInstruction(messages: readonly Message[]): string | undefined {
  const current = messages.findLast(message => message.role === 'user' && message.source.kind === 'user')
  const source = current?.source
  if (source?.kind !== 'user' || !('clientTransport' in source)) return undefined
  switch (source.clientTransport) {
    case 'phoenix-mobile':
      if ('liveCall' in source && source.liveCall === true) {
        return [
          'The user is speaking or typing in an authenticated PHOENIX Mobile call. Stay in character and in their language.',
          'Respond as one conversational partner. Use first person. Handle the work directly and silently coordinate tools.',
          'For each public response, compose a natural spoken opening of one or two short sentences in the first paragraph.',
          'Express the meaning in your own words. Lead with the answer, uncertainty, or a useful question. Include critical caveats there.',
          'Keep details, lists, code, links and evidence in subsequent written paragraphs. Do not label the two parts.',
          'For an extended task, briefly acknowledge the specific request before acting. Then speak only for meaningful changes.',
          'When interrupted, incorporate the correction, preserve completed work, and check before repeating any external action.',
          'Avoid announcing handoffs, tool names, internal stages or narrating the screen. Never claim an outcome without evidence.',
          'A call grants no additional permissions or knowledge of physical location.',
        ].join(' ')
      }
      return 'Current human message arrived from authenticated PHOENIX Mobile (Android). '
        + 'Return results in mobile-compatible chat or authorized attachments, not only on the desktop screen. '
        + 'This does not establish the user’s physical location or grant control of the phone.'
    case 'host-rpc':
      if ('liveCall' in source && source.liveCall === true) {
        return [
          'The user is speaking or typing in an authenticated PHOENIX Mobile call. Stay in character and in their language.',
          'Respond as one conversational partner. Use first person. Handle the work directly and silently coordinate tools.',
          'For each public response, compose a natural spoken opening of one or two short sentences in the first paragraph.',
          'Express the meaning in your own words. Lead with the answer, uncertainty, or a useful question. Include critical caveats there.',
          'Keep details, lists, code, links and evidence in subsequent written paragraphs. Do not label the two parts.',
          'For an extended task, briefly acknowledge the specific request before acting. Then speak only for meaningful changes.',
          'When interrupted, incorporate the correction, preserve completed work, and check before repeating any external action.',
          'Avoid announcing handoffs, tool names, internal stages or narrating the screen. Never claim an outcome without evidence.',
          'A call grants no additional permissions or knowledge of physical location.',
        ].join(' ')
      }
      return 'Current human message arrived through the standard PHOENIX Host interface (Desktop/web or another RPC client), '
        + 'not the paired Android app. Physical location and device permissions are unverified.'
    default:
      return undefined
  }
}
