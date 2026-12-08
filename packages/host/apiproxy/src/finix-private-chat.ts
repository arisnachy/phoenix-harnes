/** Business handler for a locally authorized Finix text conversation. */
import type { Agent } from '@phoenix-ai/dsh-agent'
import type { Context } from '@phoenix-ai/cordis'
import type { MessageId } from '@phoenix-ai/dsh-llm'
import { WorkspaceId } from '@phoenix-ai/dsh-workspace'
import { z } from 'zod'
import type { RpcResult } from './api/rpc.ts'
import { admitFinixText, finixDirectText, FinixPendingTurnError } from './finix-chat-admission.ts'
import { FINIX_HANDOFF_STATUS_LIMIT } from './finix-handoff-status.ts'
import { projectFinixChatFeed } from './finix-chat-feed.ts'
import { createFinixKokoro, type FinixKokoro } from './finix-kokoro.ts'
import { createFinixSessionOwner } from './finix-session-owner.ts'

const target = z.uuid()
const readSchema = z.strictObject({ workspaceId: target })
const resultSchema = z.strictObject({
  workspaceId: target, taskId: z.string().trim().min(1).max(128), finishedAt: z.iso.datetime({ offset: true }),
})
const speakSchema = z.strictObject({ workspaceId: target, messageId: z.string().trim().min(1).max(128) })
const sendSchema = z.strictObject({
  workspaceId: target, attempt: z.string().regex(/^[a-f0-9]{32}$/u),
  text: z.string().max(6000).trim().min(1),
})

type WorkspaceAccess = (id: WorkspaceId) => boolean
type HandleFinixChat = (endpoint: string, payload: unknown, signal: AbortSignal, allows: WorkspaceAccess) => Promise<RpcResult<unknown>>

function unavailable(workspaceId: WorkspaceId): RpcResult<never> {
  return { ok: false, error: { code: 'workspace-not-found', message: 'El espacio de Finix no está disponible.', details: { workspaceId } } }
}

/**
 * Join the private owner, admission receipt, and bounded local feed. The
 * transport must pass live workspace authority, not a flag from payload.
 * @param ctx - Host context owning the session lifecycle and persistence.
 * @param owner - Private owner; injectable for focused composition tests.
 * @param voice - Optional Kokoro-only voice adapter for confirmed replies.
 * @returns A handler, not a public route or a transport-level permission grant.
 */
export function createFinixPrivateChat(
  ctx: Context, owner = createFinixSessionOwner(ctx), voice: FinixKokoro = createFinixKokoro(ctx),
): HandleFinixChat {
  const playing = new Set<WorkspaceId>()
  const retainedRecovery = new WeakMap<Agent, MessageId | null>()
  return async (endpoint, payload, signal, allows) => {
    try {
      if (endpoint !== 'send' && endpoint !== 'feed' && endpoint !== 'availability' && endpoint !== 'voice-availability' && endpoint !== 'speak' && endpoint !== 'handoffs' && endpoint !== 'handoff-result') {
        return { ok: false, error: { code: 'bad-request', message: 'Operación de Finix desconocida.', details: { issues: [] } } }
      }
      const call = endpoint === 'send'
        ? { endpoint, parsed: sendSchema.safeParse(payload) } as const
        : endpoint === 'speak'
          ? { endpoint, parsed: speakSchema.safeParse(payload) } as const
          : endpoint === 'handoff-result'
            ? { endpoint, parsed: resultSchema.safeParse(payload) } as const
            : { endpoint, parsed: readSchema.safeParse(payload) } as const
      if (!call.parsed.success) {
        // Never reflect unknown keys or validation inputs from a private chat.
        return { ok: false, error: { code: 'bad-request', message: 'Solicitud de Finix no válida.', details: { issues: [] } } }
      }
      const id = WorkspaceId(call.parsed.data.workspaceId)
      signal.throwIfAborted()
      if (!allows(id)) return unavailable(id)
      if (call.endpoint === 'handoffs' || call.endpoint === 'handoff-result') {
        const registry = ctx.get('workspaceRegistry')
        if (registry === undefined) return unavailable(id)
        const originsNow = (): Set<string> | undefined => {
          const workspace = registry.get(id)
          return workspace === undefined ? undefined : new Set(workspace.sessionIds.filter(sid => !registry.isFinixSessionReserved(sid)))
        }
        const origins = originsNow()
        if (origins === undefined) return unavailable(id)
        if (call.endpoint === 'handoff-result') {
          const read = ctx.get('finixHandoffResult')
          if (read === undefined || origins.size === 0) return { ok: true, value: null }
          const { taskId, finishedAt } = call.parsed.data
          const result = await read(origins, taskId, finishedAt, signal)
          signal.throwIfAborted()
          if (!allows(id) || ctx.get('workspaceRegistry') !== registry || ctx.get('finixHandoffResult') !== read) return unavailable(id)
          const remaining = originsNow()
          if (remaining === undefined) return unavailable(id)
          if (result === undefined || result.id !== taskId || result.finishedAt !== finishedAt
            || !origins.has(result.originSessionId) || !remaining.has(result.originSessionId)) return { ok: true, value: null }
          return { ok: true, value: { text: result.text.slice(0, 2400), truncated: result.truncated || result.text.length > 2400 } }
        }
        const ledger = ctx.get('finixHandoffStatus')
        if (ledger === undefined) return { ok: true, value: null }
        if (origins.size === 0) return { ok: true, value: { rows: [] } }
        const rows = await ledger(origins, signal)
        signal.throwIfAborted()
        if (!allows(id) || ctx.get('workspaceRegistry') !== registry || ctx.get('finixHandoffStatus') !== ledger) return unavailable(id)
        const remaining = originsNow()
        if (remaining === undefined) return unavailable(id)
        return { ok: true, value: { rows: rows
          .filter(row => origins.has(row.originSessionId) && remaining.has(row.originSessionId))
          .slice(0, FINIX_HANDOFF_STATUS_LIMIT)
          .map(({ id, title, status, nextRunAt, resultAt }) => ({ id, title, status, nextRunAt,
            ...(resultAt === undefined ? {} : { resultAt }) })) } }
      }
      if (call.endpoint === 'availability') return { ok: true, value: { available: true } }
      if (call.endpoint === 'voice-availability') {
        const available = await voice.available()
        signal.throwIfAborted()
        return allows(id) ? { ok: true, value: { available } } : unavailable(id)
      }
      const agent = await owner.open(id)
      signal.throwIfAborted()
      if (!allows(id)) return unavailable(id)
      // Recovery is limited to the exact draft found on the first authorized
      // open. If the driver is busy, an authorized follow-up read may retry
      // that same draft, never a newer or previously claimed turn.
      const retainedId = retainedRecovery.get(agent)
      if (call.endpoint !== 'speak' && retainedId !== null) {
        const queued = agent.inbox.nextTurn[0]
        if (queued === undefined || agent.inbox.nextTurn.length !== 1 || agent.inbox.nextStep.length !== 0
          || (retainedId !== undefined && retainedId !== queued.id) || finixDirectText(queued) === undefined) {
          retainedRecovery.set(agent, null)
        } else {
          const woke = agent.wakeRetainedFollowup?.(queued.id)
          retainedRecovery.set(agent, woke === false ? queued.id : null)
        }
      }
      if (call.endpoint === 'send') {
        const { text, attempt } = call.parsed.data
        const value = await admitFinixText(agent, text, attempt, session => ctx.sessions.flush(session))
        signal.throwIfAborted()
        if (!allows(id)) return unavailable(id)
        return { ok: true, value }
      }
      // Each pending list can be large. Keep the tail of each; retaining one
      // extra item still lets the feed signal truncation.
      const queue = [...agent.inbox.nextTurn.slice(-41), ...agent.inbox.nextStep.slice(-41)]
      const feed = projectFinixChatFeed(agent.session, queue)
      if (call.endpoint !== 'speak') return { ok: true, value: feed }
      const { messageId } = call.parsed.data
      const row = feed.rows.find(item => item.id === messageId && item.status === 'completed')
      if (row?.answer === undefined || playing.has(id)) return { ok: true, value: { played: false } }
      playing.add(id)
      try {
        const played = await voice.play(row.answer, signal, () => allows(id))
        signal.throwIfAborted()
        return allows(id) ? { ok: true, value: { played } } : unavailable(id)
      } finally {
        playing.delete(id)
      }
    } catch (error: unknown) {
      if (signal.aborted) {
        return { ok: false, error: { code: 'cancelled', message: 'Solicitud de Finix cancelada.', details: {} } }
      }
      if (error instanceof FinixPendingTurnError) return { ok: false, error: {
        code: 'agent-busy', message: 'Finix tiene un mensaje pendiente.', details: { reason: 'finix-pending-turn' },
      } }
      return { ok: false, error: { code: 'internal', message: 'No se pudo confirmar la operación de Finix.', details: {} } }
    }
  }
}
