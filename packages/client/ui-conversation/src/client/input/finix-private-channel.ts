/** Renderer-side wire contract for the dedicated workspace conversation. */
import type { ConnectionHandle } from '@phoenix-ai/dsh-api-remotes/client'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
const attemptId = /^[a-f0-9]{32}$/u
const statuses = ['queued', 'running', 'completed', 'unanswered', 'partial', 'failed'] as const
type Status = typeof statuses[number]

interface FeedRow {
  readonly id: string
  readonly text: string
  readonly status: Status
  readonly answer?: string
}
interface FinixFeed {
  readonly rows: readonly FeedRow[]
  readonly truncated: boolean
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function textWithin(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && value.length <= maximum && value.trim() !== ''
}
function isStatus(value: unknown): value is Status {
  return statuses.some(status => status === value)
}

function invalidFeed(): never {
  throw new Error('No se pudo verificar el historial de Finix.')
}

/** Validate the bounded plain-text feed at the wire boundary.
 * @param value - RPC result before validation.
 * @returns Only explicit direct message rows and their verified status.
 */
export function parsePrivateFinixFeed(value: unknown): FinixFeed {
  if (!record(value) || Object.keys(value).length !== 2 || typeof value.truncated !== 'boolean'
    || !Array.isArray(value.rows) || value.rows.length > 40) invalidFeed()
  const rows: FeedRow[] = []
  const ids = new Set<string>()
  let size = 0
  for (const item of value.rows as unknown[]) {
    if (!record(item)) invalidFeed()
    const { id, text, status, answer } = item
    const hasAnswer = Object.hasOwn(item, 'answer')
    if (Object.keys(item).length !== (hasAnswer ? 4 : 3)
      || !textWithin(id, 128) || ids.has(id) || !textWithin(text, 6000) || !isStatus(status)
      || (hasAnswer && !textWithin(answer, 6000))
      || ((status === 'completed' || status === 'partial') && !hasAnswer)
      || (hasAnswer && status !== 'running' && status !== 'completed' && status !== 'partial')) invalidFeed()
    ids.add(id)
    size += text.length + (typeof answer === 'string' ? answer.length : 0)
    if (size > 48000) invalidFeed()
    rows.push({ id, text, status, ...(typeof answer === 'string' ? { answer } : {}) })
  }
  return { rows, truncated: value.truncated }
}

const handoffStatuses = ['scheduled', 'running', 'completed', 'failed', 'paused', 'cancelled'] as const
type HandoffStatus = typeof handoffStatuses[number]
interface HandoffRow {
  readonly id: string
  readonly title: string
  readonly status: HandoffStatus
  readonly nextRunAt: string
  readonly resultAt?: string
}
interface HandoffResult {
  readonly text: string
  readonly truncated: boolean
}

function parseHandoffs(value: unknown): readonly HandoffRow[] | undefined {
  if (value === null) return undefined
  if (!record(value) || Object.keys(value).length !== 1 || !Array.isArray(value.rows) || value.rows.length > 12) {
    throw new Error('No se pudieron verificar los encargos de Finix.')
  }
  const ids = new Set<string>()
  return (value.rows as unknown[]).map((item) => {
    if (!record(item)) throw new Error('Encargo de Finix no válido.')
    const { id, title, nextRunAt, resultAt } = item
    const status = handoffStatuses.find(value => value === item['status'])
    if (Object.keys(item).length !== (resultAt === undefined ? 4 : 5) || !textWithin(id, 128) || ids.has(id) || !textWithin(title, 120)
      || status === undefined || !textWithin(nextRunAt, 40) || !Number.isFinite(Date.parse(nextRunAt))
      || (resultAt !== undefined && (!textWithin(resultAt, 40) || !Number.isFinite(Date.parse(resultAt))))) {
      throw new Error('Encargo de Finix no válido.')
    }
    ids.add(id)
    return { id, title, status, nextRunAt, ...(typeof resultAt === 'string' ? { resultAt } : {}) }
  })
}

/** The Host explicitly refused this draft before committing it. */
export class FinixPendingSendError extends Error {}

/** The Host no longer confirms this private workspace. */
export class FinixWorkspaceUnavailableError extends Error {}

interface FinixChannel {
  handoffResult?(
    this: void, workspaceId: string, taskId: string, finishedAt: string, signal: AbortSignal,
  ): Promise<HandoffResult | undefined>
  handoffs?(this: void, workspaceId: string, signal: AbortSignal): Promise<readonly HandoffRow[] | undefined>
  subscribeReset?(listener: () => void): () => void
  voiceAvailable?(workspaceId: string, signal: AbortSignal): Promise<boolean>
  play?(workspaceId: string, messageId: string, signal: AbortSignal): Promise<boolean>
  available(workspaceId: string, signal: AbortSignal): Promise<boolean>
  feed(workspaceId: string, signal: AbortSignal): Promise<FinixFeed>
  send(workspaceId: string, text: string, attempt: string, signal: AbortSignal): Promise<string>
}

/** Wire the dedicated conversation without consulting or changing Kira's recipient.
 * @param connection - Latest Host RPC carrier, which may reconnect.
 * @param subscribeReset - Host reconnect subscription, when mounted in the application.
 * @returns Workspace-scoped operations; send returns a receipt ID, not an answer.
 */
export function connectPrivateFinix(
  connection: () => Pick<ConnectionHandle, 'rpc'> | undefined,
  subscribeReset?: NonNullable<FinixChannel['subscribeReset']>,
): FinixChannel {
  const request = async (
    endpoint: 'availability' | 'feed' | 'send' | 'voice-availability' | 'speak' | 'handoffs' | 'handoff-result',
    workspaceId: string, signal: AbortSignal,
    message?: { readonly text: string; readonly attempt: string }
      | { readonly messageId: string }
      | { readonly taskId: string; readonly finishedAt: string },
  ): Promise<unknown> => {
    signal.throwIfAborted()
    if (!uuid.test(workspaceId)) throw new Error('Elige un espacio para Finix.')
    const rpc = connection()?.rpc
    if (rpc === undefined) throw new Error('El espacio local de Finix no está disponible.')
    const response = await rpc.call('/finix', endpoint, { workspaceId, ...message }, signal)
    signal.throwIfAborted()
    if (!response.ok) {
      if (endpoint === 'send' && response.error.code === 'agent-busy'
        && response.error.details.reason === 'finix-pending-turn') {
        throw new FinixPendingSendError('Finix tiene un mensaje pendiente.')
      }
      if (response.error.code === 'workspace-not-found') {
        throw new FinixWorkspaceUnavailableError('El espacio de Finix no está disponible.')
      }
      throw new Error('Finix no confirmó la operación.')
    }
    return response.value
  }

  return {
    ...(subscribeReset === undefined ? {} : { subscribeReset }),
    async handoffResult(workspaceId, taskId, finishedAt, signal) {
      if (!textWithin(taskId, 128) || !textWithin(finishedAt, 40) || !Number.isFinite(Date.parse(finishedAt))) return undefined
      const result = await request('handoff-result', workspaceId, signal, { taskId, finishedAt })
      if (result === null) return undefined
      if (!record(result) || Object.keys(result).length !== 2 || !textWithin(result.text, 2400) || typeof result.truncated !== 'boolean') {
        throw new Error('Resultado de Finix no válido.')
      }
      return { text: result.text, truncated: result.truncated }
    },
    async handoffs(workspaceId, signal) {
      return parseHandoffs(await request('handoffs', workspaceId, signal))
    },
    async voiceAvailable(workspaceId, signal) {
      try {
        const value = await request('voice-availability', workspaceId, signal)
        return record(value) && Object.keys(value).length === 1 && value.available === true
      } catch (error: unknown) {
        if (error instanceof FinixWorkspaceUnavailableError) throw error
        return false
      }
    },
    async play(workspaceId, messageId, signal) {
      if (!textWithin(messageId, 128)) return false
      const value = await request('speak', workspaceId, signal, { messageId })
      return record(value) && Object.keys(value).length === 1 && value.played === true
    },
    async available(workspaceId, signal) {
      try {
        const value = await request('availability', workspaceId, signal)
        return record(value) && Object.keys(value).length === 1 && value.available === true
      } catch {
        // Older, disabled or disconnected carriers cannot advertise the pane.
        return false
      }
    },
    async feed(workspaceId, signal) {
      return parsePrivateFinixFeed(await request('feed', workspaceId, signal))
    },
    async send(workspaceId, text, attempt, signal) {
      if (!textWithin(text, 6000) || !attemptId.test(attempt)) throw new Error('Mensaje para Finix no válido.')
      const value = await request('send', workspaceId, signal, { text: text.trim(), attempt })
      if (!record(value) || Object.keys(value).length !== 2 || value.accepted !== true || !textWithin(value.messageId, 128)) {
        throw new Error('Finix no confirmó el envío.')
      }
      return value.messageId
    },
  }
}
