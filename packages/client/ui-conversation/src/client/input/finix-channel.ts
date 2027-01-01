import { presentFinixResidentObservation } from '@phoenix-ai/dsh-client-runtime/client'
import type { ConnectionHandle } from '@phoenix-ai/dsh-api-remotes/client'
import { readCompanionName } from '../skeleton/companion-name.ts'

/** Only a leading exact address is reserved; @file and later mentions remain unchanged.
 * @param text - User draft.
 * @param name - Configured companion name.
 * @returns Addressed message or undefined.
 */
export function finixInstruction(text: string, name = readCompanionName()): string | undefined {
  const match = /^\s*@(?:"([^"]+)"|([\p{L}\p{N}_-]+))(?=\s|$)\s*/u.exec(text)
  if (!match) return undefined
  const address = (match[1] ?? match[2] ?? '').normalize('NFC').toLowerCase()
  const alias = name.normalize('NFC').toLowerCase()
  if (!['finix', 'finix-local', 'fenix', 'fénix', 'phoenix'].includes(address) && ((address !== alias && address !== alias.replace(/\s+/gu, '-')) || alias === 'kira')) return undefined
  return text.slice(match[0].length).trim()
}

/** Browser-safe companion output. */
export interface FinixOutput {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly resident?: boolean
  readonly recurring?: boolean
  readonly revision?: string
  readonly initiative?: string
  readonly recentHistory: readonly { status: string; summary?: string; error?: string }[]
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
/** Parse the host task view without exposing unrelated tasks.
 * @param value - Host response.
 * @returns Validated companion output rows.
 */
export function parseFinixOutput(value: unknown): readonly FinixOutput[] {
  if (!Array.isArray(value)) throw new Error('Respuesta de Finix inválida')
  return value.filter(record).filter(row => row.executionPolicy === 'companion-local' || row.executionPolicy === 'companion-resident').flatMap((row) => {
    if (typeof row.id !== 'string' || typeof row.title !== 'string' || typeof row.status !== 'string' || !Array.isArray(row.recentHistory)) return []
    const resident = row.executionPolicy === 'companion-resident'
    const history = row.recentHistory.filter(record)
    const latest = history.at(-1)
    const observation = resident && latest?.status === 'completed' && typeof latest.summary === 'string' ? presentFinixResidentObservation(latest.summary) : undefined
    const initiative = observation?.initiative
    const recurring = !resident && record(row.recurrence) && row.recurrence.kind !== 'once'
    const revision = observation?.revision ?? (typeof latest?.finishedAt === 'string' ? latest.finishedAt : undefined)
    return [{
      id: row.id, title: row.title, status: row.status, ...(recurring ? { recurring: true } : {}),
      ...(revision === undefined ? {} : { revision }), ...(resident ? { resident: true } : {}),
      ...(initiative === undefined ? {} : { initiative }),
      recentHistory: (resident ? history.slice(-1) : history).flatMap((item) => {
        if (typeof item.status !== 'string') return []
        const summary = typeof item.summary === 'string' ? (resident ? presentFinixResidentObservation(item.summary)?.summary : item.summary) : undefined
        return [{ status: item.status, ...(summary === undefined ? {} : { summary }), ...(typeof item.error === 'string' ? { error: resident ? 'La observación residente no concluyó.' : item.error } : {}) }]
      }) }]
  }).reverse()
}
/** Fetch the companion feed.
 * @param connection - Host connection.
 * @param signal - Cancellation signal.
 * @returns Validated companion rows.
 */
export async function loadFinixOutput(connection: ConnectionHandle | undefined, signal: AbortSignal): Promise<readonly FinixOutput[]> {
  if (!connection?.rpc) throw new Error('Host de PHOENIX desconectado')
  const result = await connection.rpc.call('/phoenix-tasks', 'list', {}, signal)
  if (!result.ok) throw new Error(result.error.message)
  return parseFinixOutput(result.value)
}

/** Explicit, session-scoped recipient selection. Opening the output does not change the recipient. */
const finixSessions = new Set<string>()
/** Recipient change notification. */
export const FINIX_RECIPIENT_EVENT = 'phoenix:finix-recipient'
/** Read the selected recipient.
 * @param sessionId - Session identity.
 * @returns Whether Finix is selected.
 */
export function isFinixRecipient(sessionId: string): boolean { return finixSessions.has(sessionId) }
/** Select a recipient for one session.
 * @param sessionId - Session identity.
 * @param active - Whether Finix is selected.
 */
export function setFinixRecipient(sessionId: string, active: boolean): void {
  if (active === finixSessions.has(sessionId)) return
  if (active) finixSessions.add(sessionId)
  else finixSessions.delete(sessionId)
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(FINIX_RECIPIENT_EVENT))
}
/** Resolve explicit and continuing companion messages.
 * @param text - User draft.
 * @param sessionId - Session identity.
 * @returns Companion instruction or undefined.
 */
export function resolveFinixMessage(text: string, sessionId: string): string | undefined {
  const explicit = finixInstruction(text)
  if (explicit !== undefined) return explicit
  // An explicit different @address or slash command never inherits Finix.
  if (/^\s*[@/]/u.test(text)) return undefined
  return isFinixRecipient(sessionId) ? text.trim() : undefined
}

/** Submit through the same resident Host channel, without changing the main composer recipient.
 * @param connection - Current Host connection.
 * @param sessionId - Actual conversation identity.
 * @param instruction - Direct companion instruction.
 * @param signal - Cancellation signal for admission.
 */
export async function sendFinixMessage(
  connection: ConnectionHandle | undefined, sessionId: string, instruction: string, signal: AbortSignal,
): Promise<void> {
  const message = instruction.trim()
  if (message.length === 0) throw new Error('Escribe un mensaje para Finix.')
  if (message.length > 6000) throw new Error('El mensaje de Finix admite hasta 6000 caracteres.')
  signal.throwIfAborted()
  if (!connection?.rpc) throw new Error('Finix: Host desconectado.')
  const result = await connection.rpc.call('/phoenix-tasks', 'finix-chat', { sessionId, instruction: message }, signal)
  if (!result.ok) throw new Error(result.error.message)
}

/** Best-effort, throttled presence on the existing private Host connection.
 * No draft, session contents, audio, or delayed queue is retained.
 * @param resolve - Resolve the existing authenticated Host connection.
 * @param clock - Monotonic clock used for throttling activity pulses.
 * @returns A non-queuing reporter for typing and voice activity.
 */
export function createForegroundActivityReporter(
  resolve: () => ConnectionHandle | undefined,
  clock: () => number = () => performance.now(),
): (mode: 'typing' | 'voice') => void {
  let previous: ConnectionHandle | undefined
  const last: Record<'typing' | 'voice', number> = { typing: -Infinity, voice: -Infinity }
  return (mode) => {
    const connection = resolve()
    if (connection !== previous) {
      last.typing = -Infinity
      last.voice = -Infinity
      previous = connection
    }
    if (!connection?.rpc) return
    const now = clock()
    if (now - last[mode] < 1500) return
    last[mode] = now
    // Best effort only; a stale/failed connection must never block the composer.
    try {
      void connection.rpc.call('/phoenix-tasks', 'foreground-activity', { mode }, AbortSignal.timeout(2000)).catch(() => {})
    } catch { /* An older or disconnected Host may not support this pulse. */ }
  }
}
