/**
 * Presentation-only routing label for the visible user bubble.
 * The original text, including @mentions, remains unchanged in the model log.
 * Keep this roster aligned with KiraTeamsDock until a shared registry is available.
 */
const TEAM_NAMES = [
  'Kira', 'Vórtice', 'Aurora', 'Atlas', 'Nova', 'Lumen', 'Helix', 'Prisma',
  'Orión', 'Vega', 'Eclipse', 'Argo', 'Solaria', 'Nexo', 'Astra', 'Lyra',
  'Zenith', 'Cobalto', 'Quasar', 'Senda', 'Órbita', 'La Forja', 'Aegis',
] as const

function normalize(name: string): string {
  return name.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase().trim()
}

function recipientName(raw: string): string | undefined {
  const clean = raw.replace(/[,;:!?，。；：！？]+$/gu, '')
  return TEAM_NAMES.find(name => normalize(name) === normalize(clean))
}

/** Test if an inline token is a Kira Team teammate, rather than a file or folder. */
export function isTeamMention(token: string): boolean {
  if (!token.startsWith('@')) return false
  const raw = token.slice(1).replace(/^"|"$/gu, '')
  return recipientName(raw) !== undefined
}

/** Extract an opening teammate address only for display, preserving original authored text. */
export function parseDirectedTeamMessage(text: string): { recipient: string; body: string } | undefined {
  const match = /^\s*@(?:"([^"\n]+)"|([^\s]+))(?=\s|$)/u.exec(text)
  if (match === null) return undefined
  const recipient = recipientName(match[1] ?? match[2] ?? '')
  if (recipient === undefined) return undefined
  return { recipient, body: text.slice(match[0].length).trimStart() }
}

/** Private wire prefix used by team routing, not part of visible chat text. */
const FINIX_ROUTE_PREFIX = '[Finix Team]\n'
export function stripFinixTeamRoute(text: string): string {
  return text.startsWith(FINIX_ROUTE_PREFIX) ? text.slice(FINIX_ROUTE_PREFIX.length) : text
}
export function matchesSubmittedUserText(received: string, expected: string): boolean {
  const matches = (actual: string, wanted: string): boolean =>
    actual === wanted || actual.startsWith(wanted + '\n\n[PHOENIX: contexto de hoja activa adjuntado.')
  if (matches(received, expected)) return true
  if (!received.startsWith(FINIX_ROUTE_PREFIX)) return false
  const body = stripFinixTeamRoute(received)
  const leadBody = expected.replace(/^\s*@(?:finix-team|finix)(?=\s|$)\s*/iu, '')
  return matches(body, expected) || matches(body, leadBody)
}
