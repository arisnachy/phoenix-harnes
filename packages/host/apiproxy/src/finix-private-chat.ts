/** Business handler for a locally authorized Finix text conversation. */
import type { Agent } from '@phoenix-ai/dsh-agent'
import type { Context } from '@phoenix-ai/cordis'
import { WorkspaceId } from '@phoenix-ai/dsh-workspace'
import { z } from 'zod'
import type { RpcResult } from './api/rpc.ts'
import { admitFinixText, finixDirectText, FinixPendingTurnError } from './finix-chat-admission.ts'
import { projectFinixChatFeed } from './finix-chat-feed.ts'
import { createFinixSessionOwner } from './finix-session-owner.ts'

const target = z.uuid()
const readSchema = z.strictObject({ workspaceId: target })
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
 * @returns A handler, not a public route or a transport-level permission grant.
 */
export function createFinixPrivateChat(ctx: Context, owner = createFinixSessionOwner(ctx)): HandleFinixChat {
  const checkedRecovery = new WeakSet<Agent>()
  return async (endpoint, payload, signal, allows) => {
    try {
      if (endpoint !== 'send' && endpoint !== 'feed' && endpoint !== 'availability') {
        return { ok: false, error: { code: 'bad-request', message: 'Operación de Finix desconocida.', details: { issues: [] } } }
      }
      const call = endpoint === 'send'
        ? { endpoint, parsed: sendSchema.safeParse(payload) } as const
        : { endpoint, parsed: readSchema.safeParse(payload) } as const
      if (!call.parsed.success) {
        // Never reflect unknown keys or validation inputs from a private chat.
        return { ok: false, error: { code: 'bad-request', message: 'Solicitud de Finix no válida.', details: { issues: [] } } }
      }
      const id = WorkspaceId(call.parsed.data.workspaceId)
      signal.throwIfAborted()
      if (!allows(id)) return unavailable(id)
      if (call.endpoint === 'availability') return { ok: true, value: { available: true } }
      const agent = await owner.open(id)
      signal.throwIfAborted()
      if (!allows(id)) return unavailable(id)
      // Only the first authorized open of a live owner may release previously
      // accepted, unclaimed text. Availability probes and ordinary session
      // routes never wake it, and a claimed interrupted turn is never replayed.
      if (!checkedRecovery.has(agent)) {
        checkedRecovery.add(agent)
        const queued = agent.inbox.nextTurn[0]
        if (queued !== undefined && finixDirectText(queued) !== undefined) agent.wakeRetainedFollowup?.(queued.id)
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
      return { ok: true, value: projectFinixChatFeed(agent.session, queue) }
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
