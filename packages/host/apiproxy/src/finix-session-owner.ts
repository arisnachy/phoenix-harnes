/** Private Host lifecycle for a workspace's dedicated, local-only chat. */
import type { Context } from '@phoenix-ai/cordis'
import type { Agent, AgentHandle, AgentOptions, AgentSetup } from '@phoenix-ai/dsh-agent'
import type { SessionHeader, SessionId } from '@phoenix-ai/dsh-session'
import type { WorkspaceId } from '@phoenix-ai/dsh-workspace'

const local = Object.freeze({
  provider: 'phoenix-local', model: 'phoenix-local', requiredProvider: 'phoenix-local', preserveFollowupOnDispose: true,
} satisfies AgentOptions)

const installPrivateComposition: AgentSetup = (agentCtx) => {
  // V1 has no dedicated consent or tool UI. Hide inherited tools and deny
  // executions even if a later scoped contribution exposes a tool schema.
  agentCtx.tools.restrict({ allow: [] })
  agentCtx.tools.guard(() => 'Tools are not enabled in the independent Finix chat')
  agentCtx.systemPrompt.section({ name: 'deployment:persona', order: 0,
    text: 'You are Finix, the independent local PHOENIX companion. Respond in the user’s language. Keep this conversation separate from Kira. No tools, external writes, or remote models are enabled in this chat. Say when something could not be checked; never claim unverified actions.' })
}

function verifyHeader(header: SessionHeader, id: SessionId, cwd: string): void {
  if (header.id !== id || header.cwd !== cwd || header.origin !== undefined
    || header.parentSession !== undefined || header.agentPreset !== undefined || (header.seedLength ?? 0) > 0) {
    throw new Error('Finix workspace identity mismatch')
  }
}

/**
 * Create a private owner; never hand this callable directly to an unvalidated RPC.
 * @param ctx - The Host fiber owning the workspace registry and agent lifecycle.
 * @returns The owner API for already-authorized workspace identities.
 */
export function createFinixSessionOwner(ctx: Context): {
  open(workspaceId: WorkspaceId): Promise<Agent>
} {
  const pending = new Map<WorkspaceId, Promise<Agent>>()
  const handles = new Map<SessionId, AgentHandle>()
  const lifecycle = new AbortController()

  ctx.effect(() => async () => {
    lifecycle.abort(new Error('Finix session owner disposed'))
    await Promise.allSettled(pending.values())
    const owned = [...handles.values()]
    handles.clear()
    await Promise.all(owned.map(handle => handle.dispose()))
  }, 'finix:session-owner')

  const provision = async (workspaceId: WorkspaceId): Promise<Agent> => {
    const { signal } = lifecycle
    signal.throwIfAborted()
    const persistence = ctx.get('sessionPersistence')
    if (persistence === undefined) throw new Error('Finix session persistence is unavailable')
    const workspace = ctx.workspaceRegistry.get(workspaceId)
    if (workspace === undefined) throw new Error('Finix workspace not found')
    const cwd = workspace.path
    const id = await ctx.workspaceRegistry.reserveFinixSession(workspaceId)
    signal.throwIfAborted()
    if (ctx.workspaceRegistry.get(workspaceId)?.path !== cwd) throw new Error('Finix workspace is no longer available')
    const own = handles.get(id)
    const live = ctx.agents.get(id)
    if (own !== undefined) {
      if (live !== own.agent) throw new Error('Finix session owner changed unexpectedly')
      verifyHeader(own.agent.session.header, id, cwd)
      return own.agent
    }
    if (live !== undefined || ctx.sessions.get(id) !== undefined) {
      throw new Error('Finix identity is already held by another owner')
    }
    const stored = (await persistence.list(signal)).find(header => header.id === id)
    signal.throwIfAborted()
    if (stored !== undefined) verifyHeader(stored, id, cwd)
    const setup: AgentSetup = (agentCtx) => {
      const agent = agentCtx.agent
      if (agent === undefined) throw new Error('Finix setup has no scoped owner')
      verifyHeader(agent.session.header, id, cwd)
      return installPrivateComposition(agentCtx)
    }
    const handle = stored === undefined
      ? await ctx.agents.create({ sessionId: id, meta: { cwd }, agentOptions: { ...local }, setup, signal })
      : await ctx.agents.resume({ resumeSessionId: id, agentOptions: { ...local }, setup, signal })
    try {
      signal.throwIfAborted()
      if (ctx.workspaceRegistry.get(workspaceId)?.path !== cwd) throw new Error('Finix workspace is no longer available')
      const { agent } = handle
      verifyHeader(agent.session.header, id, cwd)
      if (agent.id !== id || agent.session.id !== id || ctx.agents.get(id) !== agent
        || agent.options.provider !== local.provider || agent.options.requiredProvider !== local.requiredProvider
        || agent.options.preserveFollowupOnDispose !== true || agent.wakeRetainedFollowup === undefined) {
        throw new Error('Finix session owner failed to confirm the local route')
      }
      handles.set(id, handle)
      return agent
    } catch (error: unknown) {
      await handle.dispose()
      throw error
    }
  }

  return {
    open(workspaceId: WorkspaceId): Promise<Agent> {
      const existing = pending.get(workspaceId)
      if (existing !== undefined) return existing
      const opening = provision(workspaceId).finally(() => { pending.delete(workspaceId) })
      pending.set(workspaceId, opening)
      return opening
    },
  }
}
