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
  readonly requestText?: string
  readonly status: string
  readonly resident?: boolean
  readonly recurring?: boolean
  readonly nextRunAt?: string
  readonly revision?: string
  readonly legacyRevision?: string
  readonly initiative?: string
  readonly recentHistory: readonly { status: string; summary?: string; error?: string }[]
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function isObservationCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
/** Translate verified resident snapshots, not arbitrary model text. */
function residentSummary(summary: string): string | undefined {
  try {
    const value: unknown = JSON.parse(summary)
    if (!record(value) || value.identity !== 'finix') return undefined
    const { tools, capabilities, degraded, failed, repeated, due, running, memory, next } = value
    if (!isObservationCount(tools) || !isObservationCount(capabilities) || !isObservationCount(degraded)
      || !isObservationCount(failed) || !isObservationCount(repeated) || !isObservationCount(due)
      || !isObservationCount(running)) return undefined
    if (memory !== 'normal' && memory !== 'pressure' && memory !== 'unknown') return undefined
    const actions = { diagnose: 'Investigar tareas fallidas', resources: 'Revisar recursos del equipo', 'review-due': 'Revisar el planificador', verify: 'Verificar capacidades degradadas', observe: 'Continuar observando' }
    if (typeof next !== 'string' || !Object.hasOwn(actions, next)) return undefined
    return `Observación del sistema: ${tools} herramientas registradas, ${capabilities} capacidades declaradas, ${degraded} degradadas. Tareas fallidas recientes: ${failed} (${repeated} repetidas); vencidas: ${due}; en ejecución: ${running}. Memoria: ${memory === 'normal' ? 'normal' : memory === 'pressure' ? 'bajo presión' : 'desconocida'}. Próxima iniciativa propuesta: ${actions[next as keyof typeof actions]}.`
  } catch { return undefined }
}
/** An unsolicited speech bubble requires a validated material resident observation. */
function residentInitiative(summary: string): string | undefined {
  if (residentSummary(summary) === undefined) return undefined
  const snapshot = JSON.parse(summary) as { next: string; failed: number; repeated: number; due: number; degraded: number; memory: unknown }
  switch (snapshot.next) {
    case 'diagnose': return snapshot.failed > 0 ? `Detecté ${snapshot.failed} tareas con fallos recientes. Revisemos su causa.` : undefined
    case 'resources': return snapshot.memory === 'pressure'
      ? 'Detecté presión de memoria. Propongo revisar los recursos del equipo.' : undefined
    case 'review-due': return snapshot.due > 0 ? `Hay ${snapshot.due} tareas vencidas. Propongo revisar el planificador.` : undefined
    case 'verify': return snapshot.degraded > 0 ? `Detecté ${snapshot.degraded} capacidades degradadas. Propongo verificarlas.` : undefined
    default: return undefined
  }
}
/** Parse the host task view without exposing unrelated tasks.
 * @param value - Host response.
 * @returns Validated companion output rows.
 * @throws If a companion row or run history is incomplete.
 */
export function parseFinixOutput(value: unknown): readonly FinixOutput[] {
  if (!Array.isArray(value)) throw new Error('Respuesta de Finix inválida')
  const taskIds = new Set<string>()
  return value.filter(record).filter(row => row.executionPolicy === 'companion-local' || row.executionPolicy === 'companion-resident').map((row) => {
    if (typeof row.id !== 'string' || typeof row.title !== 'string' || typeof row.status !== 'string' || !Array.isArray(row.recentHistory)) {
      throw new Error('Respuesta de Finix inválida')
    }
    // The feed, clear receipts, and previews all identify a task by this ID.
    if (taskIds.has(row.id)) throw new Error('Respuesta de Finix inválida')
    taskIds.add(row.id)
    const resident = row.executionPolicy === 'companion-resident'
    // A partial read must not replace the last known feed or promote an older run.
    const history = row.recentHistory.map((item: unknown) => {
      if (!record(item) || typeof item.status !== 'string') throw new Error('Respuesta de Finix inválida')
      return { status: item.status, summary: item.summary, error: item.error, finishedAt: item.finishedAt,
        scheduledFor: item.scheduledFor, phase: item.phase }
    })
    const recurring = !resident && record(row.recurrence) && row.recurrence.kind !== 'once'
    // An internal preparation does not replace what the mission delivered.
    // Keep preparation failures visible without exposing preparation text.
    const outputHistory = recurring ? history.filter(item => item.phase !== 'prepare' || item.status === 'failed') : history
    const latest = outputHistory.at(-1)
    const initiative = resident && row.residentObservationCurrent === true
      && latest?.status === 'completed' && typeof latest.summary === 'string'
      ? residentInitiative(latest.summary) : undefined
    const scheduledAt = Object.hasOwn(row, 'nextRunAt') ? row.nextRunAt : row.next_run_at
    const timestamp = typeof scheduledAt === 'string' && scheduledAt.length === 24 ? Date.parse(scheduledAt) : NaN
    const nextRunAt = recurring && row.status === 'scheduled' && Number.isFinite(timestamp)
      && new Date(timestamp).toISOString() === scheduledAt ? scheduledAt : undefined
    const requestText = !resident && !recurring && typeof row.requestText === 'string'
      && row.requestText.length <= 6000 && row.requestText.trim().length > 0 ? row.requestText : undefined
    const finishedAt = typeof latest?.finishedAt === 'string' ? latest.finishedAt : undefined
    // Recurring catch-up receipts can finish in the same clock tick.
    const occurrence = recurring && finishedAt !== undefined && typeof latest?.scheduledFor === 'string'
      && (latest.phase === 'deliver' || latest.phase === 'prepare')
      ? JSON.stringify([latest.scheduledFor, latest.phase, finishedAt]) : undefined
    // Keep old clears when the timestamp unambiguously identifies the receipt.
    const legacyRevision = occurrence !== undefined && !history.some(item => item !== latest && item.finishedAt === finishedAt)
      ? finishedAt : undefined
    const revision = occurrence ?? finishedAt
    return {
      id: row.id,
      title: row.title,
      ...(requestText === undefined ? {} : { requestText }),
      status: row.status,
      ...(recurring ? { recurring: true } : {}),
      ...(nextRunAt === undefined ? {} : { nextRunAt }),
      ...(revision === undefined ? {} : { revision }),
      ...(legacyRevision === undefined ? {} : { legacyRevision }),
      ...(resident ? { resident: true } : {}),
      ...(initiative === undefined ? {} : { initiative }),
      recentHistory: (resident ? outputHistory.slice(-1) : outputHistory).map((item) => {
        const summary = typeof item.summary === 'string' && (!recurring || item.phase !== 'prepare')
          ? (resident ? residentSummary(item.summary) : item.summary) : undefined
        return {
          status: item.status,
          ...(summary === undefined ? {} : { summary }),
          ...(typeof item.error === 'string' ? { error: item.error } : {}),
        }
      }),
    }
  }).reverse()
}
/** The Host no longer permits the requested conversation in this feed. */
export class FinixFeedUnavailableError extends Error {}

/** Fetch the companion feed.
 * @param connection - Host connection.
 * @param signal - Cancellation signal.
 * @param sessionId - Active conversation; unbound on the home screen.
 * @returns Validated companion rows.
 */
export async function loadFinixOutput(
  connection: ConnectionHandle | undefined, signal: AbortSignal, sessionId?: string,
): Promise<readonly FinixOutput[]> {
  if (!connection?.rpc) throw new Error('Host de PHOENIX desconectado')
  const result = await connection.rpc.call('/phoenix-tasks', 'finix-output', sessionId === undefined ? {} : { sessionId }, signal)
  if (!result.ok) {
    const { code, message } = result.error
    // A rolling update can still pair the new client with the older Host.
    if (code === 'session-not-found' || (code === 'internal' && message === 'Finix conversation not found')) {
      throw new FinixFeedUnavailableError(message)
    }
    throw new Error(result.error.message)
  }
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

const finixAdmissionStatuses = new Set(['scheduled', 'running', 'completed', 'failed', 'paused', 'cancelled'])

/** Submit through the same resident Host channel, without changing the main composer recipient.
 * @param connection - Current Host connection.
 * @param sessionId - Actual conversation identity.
 * @param instruction - Direct companion instruction.
 * @param signal - Cancellation signal for admission.
 * @param attemptId - Stable identity for retries of a single direct submission.
 * @returns Cancelled when the Host returns a previously cancelled task; otherwise no value.
 * @throws When the Host does not confirm the admission with a valid task receipt.
 */
export async function sendFinixMessage(
  connection: ConnectionHandle | undefined, sessionId: string, instruction: string, signal: AbortSignal, attemptId?: string,
): Promise<void | 'cancelled'> {
  const message = instruction.trim()
  if (message.length === 0) throw new Error('Escribe un mensaje para Finix.')
  if (message.length > 6000) throw new Error('El mensaje de Finix admite hasta 6000 caracteres.')
  signal.throwIfAborted()
  if (!connection?.rpc) throw new Error('Finix: Host desconectado.')
  const result = await connection.rpc.call('/phoenix-tasks', 'finix-chat', {
    sessionId, instruction: message, ...(attemptId === undefined ? {} : { attemptId }),
  }, signal)
  if (!result.ok) throw new Error(result.error.message)
  const receipt: unknown = result.value
  if (!record(receipt) || receipt.executionPolicy !== 'companion-local'
    || typeof receipt.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/u.test(receipt.id)
    || typeof receipt.status !== 'string' || !finixAdmissionStatuses.has(receipt.status)) {
    throw new Error('El Host no confirmó la solicitud. Tu borrador se conserva; puedes reintentar.')
  }
  if (receipt.status === 'cancelled') return 'cancelled'
}
