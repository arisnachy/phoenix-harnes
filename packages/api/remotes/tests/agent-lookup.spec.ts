import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import AgentRegistry from '@phoenix-ai/dsh-agent'
import type { Agent } from '@phoenix-ai/dsh-agent'
import SessionStore from '@phoenix-ai/dsh-session'
import type { Session, SessionEvent, SessionHeader, SessionId } from '@phoenix-ai/dsh-session'
import { createApiRemoteAgentResolver } from '@phoenix-ai/dsh-api-remotes'
import { TypertLookupFailure } from '@phoenix-ai/dsh-typert-protocol'
import TypertRegistry from '@phoenix-ai/dsh-typert-registry'

const sid = (value: string): SessionId => value as SessionId

function header(id: SessionId): SessionHeader {
  return { version: 0, id, createdAt: 1, cwd: '/proj' }
}

async function createContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  return ctx
}

function provideSession(
  ctx: Context,
  meta: SessionHeader,
  inspect: () => Promise<{ meta: SessionHeader; events: SessionEvent[] }>,
): void {
  ctx.provide('sessionPersistence', {
    list: () => Promise.resolve([meta]),
    inspect,
    locate: () => undefined,
  } as never)
}

function stubAgent(ctx: Context, session: Session): Agent {
  return { id: session.id, session, status: 'idle', ctx } as Agent
}

describe('API Remote Agent resolver lifecycle deletion barrier', () => {
  it('exposes ownership of cold resumed agents and refuses new admissions under deletion', async () => {
    const ctx = await createContext()
    const id = sid('delete-cold-resume')
    const meta = header(id)
    provideSession(ctx, meta, () => Promise.resolve({ meta, events: [] }))
    let deleting = false
    const handle = { agent: stubAgent(ctx, { id, header: meta } as Session), dispose: vi.fn(() => Promise.resolve()) }
    vi.spyOn(ctx.agents, 'resume').mockResolvedValue(handle)
    const owned: typeof handle[] = []
    const resolver = createApiRemoteAgentResolver(ctx, {
      onOwnedHandle: owner => { owned.push(owner as typeof handle) },
      isDeletingSession: candidate => deleting && candidate === id,
    })
    expect(await resolver(id)).toMatchObject({ agent: { id } })
    expect(owned).toEqual([handle])
    await resolver.waitForPending(id)
    deleting = true
    expect(await resolver(id)).toMatchObject({ error: { code: 'agent-busy' } })
    expect(ctx.agents.resume).toHaveBeenCalledTimes(1)
    await ctx.fiber.dispose()
  })
})

describe('API Remote Agent resolver races', () => {
  it('uses the inspected durable identity to choose a cold session route', async () => {
    const ctx = await createContext()
    try {
      const id = sid('finix-test-session')
      const ordinaryId = sid('ordinary-test-session')
      const entries = [header(id), header(ordinaryId)]
      ctx.provide('sessionPersistence', {
        list: async () => entries,
        inspect: async (sessionId: SessionId) => ({ meta: header(sessionId), events: [] }),
        locate: () => undefined,
      } as never)
      const resume = vi.spyOn(ctx.agents, 'resume').mockImplementation(async request => {
        const sessionId = request.resumeSessionId
        return {
          agent: stubAgent(ctx, { id: sessionId, header: header(sessionId) } as Session),
          dispose: async () => undefined,
        }
      })
      // Only the Host-approved fixture identity gets a constrained route.
      const ownerApproved = new Set([id])
      const local = { provider: 'phoenix-local', model: 'phoenix-local', requiredProvider: 'phoenix-local' }
      const normal = { provider: 'mock', model: 'default' }
      const resolver = createApiRemoteAgentResolver(ctx, {
        agentOptions: session => ownerApproved.has(session.meta.id) ? local : normal,
      })
      expect(await resolver(id)).toMatchObject({ agent: { id } })
      expect(await resolver(ordinaryId)).toMatchObject({ agent: { id: ordinaryId } })
      expect(resume).toHaveBeenNthCalledWith(1, { resumeSessionId: id, agentOptions: local })
      expect(resume).toHaveBeenNthCalledWith(2, { resumeSessionId: ordinaryId, agentOptions: normal })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('maps an inspected session without a cwd to session-not-found', async () => {
    const ctx = await createContext()
    const sessionId = sid('missing-after-inspect')
    const meta = header(sessionId)
    provideSession(ctx, meta, () => Promise.resolve({
      meta: { ...meta, cwd: undefined } as unknown as SessionHeader,
      events: [],
    }))

    const result = await createApiRemoteAgentResolver(ctx, {})(sessionId)

    expect(result).toMatchObject({ error: { code: 'session-not-found', details: { sessionId } } })
    await ctx.fiber.dispose()
  })

  it('resumes through a concurrently attached ordinary Session without optional defaults', async () => {
    const ctx = await createContext()
    const sessionId = sid('ordinary-attach-race')
    const meta = header(sessionId)
    let published: Session | undefined
    provideSession(ctx, meta, () => {
      published = ctx.sessions.create(sessionId, { meta: { cwd: '/proj' } })
      return Promise.resolve({ meta, events: [] })
    })
    const resume = vi.spyOn(ctx.agents, 'resume').mockImplementation(async () => {
      if (published === undefined) throw new Error('Session was not published')
      return { agent: stubAgent(ctx, published), dispose: () => Promise.resolve() }
    })

    const result = await createApiRemoteAgentResolver(ctx, {})(sessionId)

    expect(result).toMatchObject({ agent: { id: sessionId } })
    expect(resume).toHaveBeenCalledWith({ resumeSessionId: sessionId })
    await ctx.fiber.dispose()
  })

  it('rejects a subagent Session published after durable inspection', async () => {
    const ctx = await createContext()
    const sessionId = sid('owned-attach-race')
    const meta = header(sessionId)
    provideSession(ctx, meta, () => {
      ctx.sessions.create(sessionId, { meta: { cwd: '/proj', origin: 'subagent' } })
      return Promise.resolve({ meta, events: [] })
    })
    const resume = vi.spyOn(ctx.agents, 'resume')

    const result = await createApiRemoteAgentResolver(ctx, {})(sessionId)

    expect(result).toMatchObject({ error: { code: 'agent-busy' } })
    expect(resume).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('reclassifies failed resumes after a live or attached subagent wins publication', async () => {
    for (const winner of ['agent', 'session'] as const) {
      const ctx = await createContext()
      const sessionId = sid(`owned-${winner}-resume-race`)
      const meta = header(sessionId)
      provideSession(ctx, meta, () => Promise.resolve({ meta, events: [] }))
      vi.spyOn(ctx.agents, 'resume').mockImplementationOnce(async () => {
        const session = ctx.sessions.create(sessionId, { meta: { cwd: '/proj', origin: 'subagent' } })
        if (winner === 'agent') ctx.agents.register(stubAgent(ctx, session))
        throw new Error('session id already published')
      })

      const result = await createApiRemoteAgentResolver(ctx, {})(sessionId)

      expect(result).toMatchObject({ error: { code: 'agent-busy' } })
      await ctx.fiber.dispose()
    }
  })

  it('uses the shared cold-resume policy for the Agent Host Context', async () => {
    const ctx = await createContext()
    const sessionId = sid('context-cold-resume')
    const meta = header(sessionId)
    let published: Session | undefined
    provideSession(ctx, meta, () => {
      published = ctx.sessions.create(sessionId, { meta: { cwd: '/proj' } })
      return Promise.resolve({ meta, events: [] })
    })
    const agentCtx = ctx.extend()
    vi.spyOn(ctx.agents, 'resume').mockImplementation(async () => {
      if (published === undefined) throw new Error('Session was not published')
      return { agent: stubAgent(agentCtx, published), dispose: () => Promise.resolve() }
    })
    const defaultProvider = ctx.typert.contexts.getHost('agent')
    createApiRemoteAgentResolver(ctx, {})
    await vi.waitFor(() => { expect(ctx.typert.contexts.getHost('agent')).not.toBe(defaultProvider) })
    const provider = ctx.typert.contexts.getHost('agent')
    if (provider === undefined) throw new Error('Agent Host Context provider was not mounted')

    await expect(provider.resolve(sessionId)).resolves.toBe(agentCtx)
    await ctx.fiber.dispose()
  })

  it('applies the subagent ownership fence to the Agent Host Context', async () => {
    const ctx = await createContext()
    const sessionId = sid('context-owned-subagent')
    const session = ctx.sessions.create(sessionId, { meta: { cwd: '/proj', origin: 'subagent' } })
    ctx.agents.register(stubAgent(ctx.extend(), session))
    const defaultProvider = ctx.typert.contexts.getHost('agent')
    createApiRemoteAgentResolver(ctx, {})
    await vi.waitFor(() => { expect(ctx.typert.contexts.getHost('agent')).not.toBe(defaultProvider) })
    const provider = ctx.typert.contexts.getHost('agent')
    if (provider === undefined) throw new Error('Agent Host Context provider was not mounted')

    const resolution = provider.resolve(sessionId)
    await expect(resolution).rejects.toBeInstanceOf(TypertLookupFailure)
    await expect(resolution).rejects.toMatchObject({ failure: { code: 'agent-busy' } })
    await ctx.fiber.dispose()
  })
})

it('does not inspect or reuse a Host-reserved identity through the ordinary resolver', async () => {
  const ctx = await createContext()
  try {
    const id = sid('host-private-finix')
    const meta = header(id)
    const inspect = vi.fn(async () => ({ meta, events: [] }))
    provideSession(ctx, meta, inspect)
    const resume = vi.spyOn(ctx.agents, 'resume')
    const resolver = createApiRemoteAgentResolver(ctx, { isDedicatedSession: candidate => candidate === id })
    expect(await resolver(id)).toMatchObject({ error: { code: 'session-not-found' } })
    const session = ctx.sessions.create(id, { meta: { cwd: '/proj' } })
    ctx.agents.register(stubAgent(ctx, session))
    expect(await resolver(id)).toMatchObject({ error: { code: 'session-not-found' } })
    expect(inspect).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
  } finally {
    await ctx.fiber.dispose()
  }
})

it('rechecks Host reservations before resuming after asynchronous setup', async () => {
  const ctx = await createContext()
  try {
    const id = sid('newly-reserved-finix')
    const meta = header(id)
    provideSession(ctx, meta, async () => ({ meta, events: [] }))
    const entered = Promise.withResolvers<void>()
    const unblock = Promise.withResolvers<void>()
    let reserved = false
    const resume = vi.spyOn(ctx.agents, 'resume').mockResolvedValue({
      agent: stubAgent(ctx, { id, header: meta } as Session),
      dispose: async () => undefined,
    })
    const resolver = createApiRemoteAgentResolver(ctx, {
      isDedicatedSession: candidate => reserved && candidate === id,
      setup: async () => { entered.resolve(); await unblock.promise; return () => {} },
    })
    const pending = resolver(id)
    await entered.promise
    reserved = true
    unblock.resolve()
    expect(await pending).toMatchObject({ error: { code: 'session-not-found' } })
    expect(resume).not.toHaveBeenCalled()
  } finally {
    await ctx.fiber.dispose()
  }
})
