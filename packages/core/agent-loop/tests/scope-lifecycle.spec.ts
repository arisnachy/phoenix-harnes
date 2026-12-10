import { createUserMessage } from '@phoenix-ai/dsh-llm'
import { describe, expect, it } from 'vitest'
import { Context, symbols, type EffectMeta, type Fiber } from '@phoenix-ai/cordis'
import LlmRuntime from '@phoenix-ai/dsh-llm'
import SessionStore, { SessionId, type SessionEvent } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime, { defineContentToolFixture } from '@phoenix-ai/dsh-tools'
import AgentRegistry, { agentEvents, assembleContextFor } from '@phoenix-ai/dsh-agent'

import type { Agent } from '@phoenix-ai/dsh-agent'
import { scopeOf } from '@phoenix-ai/dsh-scope'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import type { ContentBlock } from '@phoenix-ai/dsh-llm'
import { MockAdapter, textResponse } from './mock-adapter.ts'
import { isLocalGreetingWithObservations, localPresentationWindow, renderAdaptiveLocalHarnessPrompt, renderLocalHarnessPrompt, renderResidentLocalPrompt } from '../src/agent.ts'

async function harnessWithLoop(adapter: MockAdapter = new MockAdapter([textResponse('ok')])): Promise<{ ctx: Context; loopFiber: Fiber }> {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt, { persona: 'You are the deployment.' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  const loopFiber = await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], adapter)
  return { ctx, loopFiber }
}

async function harness(adapter: MockAdapter = new MockAdapter([textResponse('ok')])): Promise<Context> {
  return (await harnessWithLoop(adapter)).ctx
}

function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}

const text = (t: string): ContentBlock[] => [{ type: 'text', text: t }]

/** Throw an arbitrary callback value to exercise the public unknown-error boundary. */
function throwUnknown(value: unknown): never {
  throw value
}

/** Invoke the exact lifecycle effect to exercise same-stack reentrant teardown. */
function disposeCurrentLifecycle(ownerCtx: Context): void {
  const lifecycle = [...ownerCtx.fiber._disposables]
    .find((dispose) => {
      const effect = (dispose as typeof dispose & { [symbols.effect]?: EffectMeta })[symbols.effect]
      return effect?.label.startsWith('agentLoop.lifecycle(') === true
    })
  if (lifecycle === undefined) throw new Error('agent lifecycle effect not found')
  void lifecycle()
}

describe('agent scope lifecycle', () => {
  it('rejects an already-aborted creation signal before publishing either object', async () => {
    const ctx = await harness()
    const reason = new Error('cancelled before creation')
    const controller = new AbortController()
    controller.abort(reason)

    await expect(ctx.agents.create({
      sessionId: SessionId('pre-aborted-s'),
      signal: controller.signal,
    })).rejects.toBe(reason)

    expect(ctx.agents.get(SessionId('pre-aborted-s'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('pre-aborted-s'))).toBeUndefined()

    const valueController = new AbortController()
    valueController.abort('plain cancellation reason')
    await expect(ctx.agents.create({
      sessionId: SessionId('pre-aborted-value-s'),
      signal: valueController.signal,
    })).rejects.toMatchObject({
      message: 'agent "pre-aborted-value-s" creation aborted',
      cause: 'plain cancellation reason',
    })

    expect(ctx.agents.get(SessionId('pre-aborted-value-s'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('pre-aborted-value-s'))).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('joins cleanup when an abort lands reentrantly during scope preparation', async () => {
    const ctx = await harness()
    const reason = new Error('cancelled while preparing')
    const controller = new AbortController()
    let aborted = false
    ctx.on('internal/plugin', (fiber) => {
      if (aborted || fiber.name !== 'scope') return
      aborted = true
      controller.abort(reason)
    })

    await expect(ctx.agents.create({
      sessionId: SessionId('prepare-abort-s'),
      signal: controller.signal,
    })).rejects.toBe(reason)

    expect(ctx.agents.get(SessionId('prepare-abort-s'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('prepare-abort-s'))).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('normalizes non-Error create failures for rollback while rethrowing the original value', async () => {
    const ctx = await harness()
    let thrown: unknown
    ctx.on('session/created', () => {
      if (thrown === undefined) return
      const value = thrown
      thrown = undefined
      throwUnknown(value)
    })

    const createFailure = { source: 'create' }
    thrown = createFailure
    let createCaught: unknown
    try {
      ctx.agentLoop.create(SessionId('unknown-create'))
    } catch (error: unknown) {
      createCaught = error
    }
    expect(createCaught).toBe(createFailure)

    const ownedFailure = { source: 'createAgent' }
    thrown = ownedFailure
    await expect(ctx.agents.create({
      sessionId: SessionId('unknown-owned-create-s'),
    })).rejects.toBe(ownedFailure)

    expect(ctx.agents.get(SessionId('unknown-create'))).toBeUndefined()
    expect(ctx.agents.get(SessionId('unknown-owned-create-s'))).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('wires agent.ctx: tagged with the agent, DX field set, ctx.agent safe elsewhere', async () => {
    const ctx = await harness()
    const agent = ctx.agentLoop.create(SessionId('a1'), { provider: 'mock', model: 'mock' })
    expect(scopeOf(agent.ctx)).toBe(agent)
    expect(agent.ctx.agent).toBe(agent)
    // The root accessor default: a plain context answers undefined, not a throw.
    expect(ctx.agent).toBeUndefined()
    await agent.whenIdle()
  })

  it('records agents created through an agent context as non-root runtime children', async () => {
    const ctx = await harness()
    const root = await ctx.agents.create({
      sessionId: SessionId('runtime-root'),
      agentOptions: { model: 'mock' },
    })
    const child = await root.agent.ctx.agents.create({
      sessionId: SessionId('runtime-child'),
      agentOptions: { model: 'mock' },
    })

    expect(ctx.agents.list()).toEqual([root.agent, child.agent])
    expect(ctx.agents.roots()).toEqual([root.agent])

    await child.dispose()
    await root.dispose()
  })

  it('scoped registrations live in the agent world and die with the agent', async () => {
    const ctx = await harness()
    const handle = await ctx.agents.create({ sessionId: SessionId('s1'), agentOptions: { provider: 'mock', model: 'mock' } })
    const { agent } = handle
    agent.ctx.systemPrompt.section({ name: 'deployment:persona', order: 0, text: 'You run tests.' })
    agent.ctx.tools.register(defineContentToolFixture({
      name: 'mine', description: 'scoped', parameters: {},
      execute: () => Promise.resolve(text('ran')),
    }))

    const scopedAssembly = await ctx.systemPrompt.assemble(assembleContextFor(agent))
    expect(scopedAssembly.sections.find(s => s.name === 'deployment:persona')?.text).toBe('You run tests.')
    expect(scopedAssembly.tools.map(t => t.name)).toContain('mine')
    // Other assemblies are untouched.
    const globalAssembly = await ctx.systemPrompt.assemble()
    expect(globalAssembly.sections.find(s => s.name === 'deployment:persona')?.text).toBe('You are the deployment.')
    expect(globalAssembly.tools.map(t => t.name)).not.toContain('mine')

    await handle.dispose()
    // The scoped world unwound with the agent: nothing leaked into the registries.
    expect(ctx.tools.get('mine', agent)).toBeUndefined()
    const after = await ctx.systemPrompt.assemble(assembleContextFor(agent))
    expect(after.sections.find(s => s.name === 'deployment:persona')?.text).toBe('You are the deployment.')
  })

  it('agent.ctx listeners hear only their own agent (scoped dispatch end to end)', async () => {
    const ctx = await harness(new MockAdapter([textResponse('one'), textResponse('two')]))
    const a = ctx.agentLoop.create(SessionId('a'), { provider: 'mock', model: 'mock' })
    const b = ctx.agentLoop.create(SessionId('b'), { provider: 'mock', model: 'mock' })

    const heard: string[] = []
    a.ctx.on('agent/status', ({ agent: subject, status }) => void heard.push(`a-sees:${subject.id}:${status}`))
    a.ctx.on('session/event', (_s, event) => {
      if (event.type === 'user/message') heard.push('a-sees:user-message')
    })

    b.followup(createUserMessage({ content: text('for b'), source: { kind: 'user' } }))
    await waitForIdle(ctx, b)
    expect(heard).toEqual([]) // nothing of b's leaked into a's scope

    a.followup(createUserMessage({ content: text('for a'), source: { kind: 'user' } }))
    await waitForIdle(ctx, a)
    expect(heard).toContain('a-sees:a:running')
    expect(heard).toContain('a-sees:user-message')
  })

  it('runs setup in the guaranteed slot: scoped world complete before session-start and the first assembly', async () => {
    const ctx = await harness()
    const order: string[] = []
    ctx.on('agent/session-start', ({ agent }) => {
      order.push('session-start')
      // The scoped section is already registered by the time session-start fires.
      void ctx.systemPrompt.assemble(assembleContextFor(agent)).then((assembly) => {
        order.push(`persona:${assembly.sections.find(s => s.name === 'deployment:persona')?.text}`)
      })
    })

    const handle = await ctx.agents.create({
      sessionId: SessionId('child-s'),
      agentOptions: { provider: 'mock', model: 'mock' },
      setup: async (agentCtx) => {
        order.push('setup')
        await Promise.resolve()
        agentCtx.systemPrompt.section({ name: 'deployment:persona', order: 0, text: 'You are the child.' })
      },
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(order).toEqual(['setup', 'session-start', 'persona:You are the child.'])
    await handle.dispose()
  })

  it('keeps both objects unpublished until async setup completes, then announces in order', async () => {
    const ctx = await harness()
    const gate = Promise.withResolvers<undefined>()
    const setupStarted = Promise.withResolvers<undefined>()
    const order: string[] = []
    ctx.on('session/created', (session) => {
      expect(ctx.sessions.get(session.id)).toBe(session)
      expect(ctx.agents.get(session.id)?.session).toBe(session)
      order.push('session/created')
    })
    ctx.on('agent/created', () => void order.push('agent/created'))
    ctx.on('agent/session-start', () => void order.push('agent/session-start'))
    const acceptedOptions = { provider: 'mock', model: 'mock' }

    const creating = ctx.agents.create({
      sessionId: SessionId('atomic'),
      agentOptions: acceptedOptions,
      setup: async (agentCtx) => {
        expect(agentCtx.agent?.id).toBe(SessionId('atomic'))
        agentCtx.on('session/created', () => void order.push('setup-listener:session/created'))
        agentCtx.on('agent/created', () => void order.push('setup-listener:agent/created'))
        order.push('setup:start')
        setupStarted.resolve(undefined)
        await gate.promise
        order.push('setup:end')
        return {
          commit: () => {
            expect(ctx.agents.get(SessionId('atomic'))).toBeUndefined()
            expect(ctx.sessions.get(SessionId('atomic'))).toBeUndefined()
            order.push('setup:commit')
          },
        }
      },
    })
    await setupStarted.promise
    expect(ctx.agents.get(SessionId('atomic'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('atomic'))).toBeUndefined()
    expect(order).toEqual(['setup:start'])
    gate.resolve(undefined)
    const handle = await creating
    expect(handle.agent.options).toBe(acceptedOptions)
    expect(order).toEqual([
      'setup:start',
      'setup:end',
      'setup:commit',
      'session/created',
      'setup-listener:session/created',
      'agent/created',
      'setup-listener:agent/created',
      'agent/session-start',
    ])
    await handle.dispose()
  })

  it('lets the final enter arbitrate unsupported concurrent same-id creation and rolls the loser back', async () => {
    const ctx = await harness()
    const gate = Promise.withResolvers<undefined>()
    const bothStarted = Promise.withResolvers<undefined>()
    let started = 0
    const setup = async (): Promise<void> => {
      started += 1
      if (started === 2) bothStarted.resolve(undefined)
      await gate.promise
    }
    const sessionId = SessionId('concurrent-final-enter')
    const first = ctx.agents.create({
      sessionId,
      agentOptions: { provider: 'mock', model: 'mock' },
      setup,
    })
    const second = ctx.agents.create({
      sessionId,
      agentOptions: { provider: 'mock', model: 'mock' },
      setup,
    })
    await bothStarted.promise
    expect(ctx.agents.list()).toEqual([])
    expect(ctx.sessions.list()).toEqual([])

    gate.resolve(undefined)
    const outcomes = await Promise.allSettled([first, second])
    const fulfilled = outcomes.filter((outcome): outcome is PromiseFulfilledResult<Awaited<typeof first>> => outcome.status === 'fulfilled')
    const rejected = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(String(rejected[0]!.reason)).toMatch(/already exists/)
    expect(ctx.agents.list()).toEqual([fulfilled[0]!.value.agent])
    expect(ctx.sessions.list()).toEqual([fulfilled[0]!.value.agent.session])

    await fulfilled[0]!.value.dispose()
    expect(ctx.agents.list()).toEqual([])
    expect(ctx.sessions.list()).toEqual([])
  })

  it('uses signal only for creation: aborts pending setup but not a returned live handle', async () => {
    const ctx = await harness()
    const pendingController = new AbortController()
    const setupStarted = Promise.withResolvers<undefined>()
    const pending = ctx.agents.create({
      sessionId: SessionId('signal-pending-s'),
      agentOptions: { provider: 'mock', model: 'mock' },
      signal: pendingController.signal,
      setup: async () => {
        setupStarted.resolve(undefined)
        await new Promise<never>(() => {})
      },
    })
    await setupStarted.promise
    pendingController.abort(new Error('cancel pending creation'))
    await expect(pending).rejects.toThrow('cancel pending creation')
    expect(ctx.agents.get(SessionId('signal-pending-s'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('signal-pending-s'))).toBeUndefined()

    const liveController = new AbortController()
    const live = await ctx.agents.create({
      sessionId: SessionId('signal-live-s'),
      agentOptions: { provider: 'mock', model: 'mock' },
      signal: liveController.signal,
    })
    liveController.abort(new Error('too late'))
    await Promise.resolve()
    expect(ctx.agents.get(live.agent.id)).toBe(live.agent)
    expect(live.agent.status).toBe('idle')
    await live.dispose()
  })

  it('owner unload aborts a pending setup and publishes nothing', async () => {
    const ctx = await harness()
    const gate = Promise.withResolvers<undefined>()
    const setupStarted = Promise.withResolvers<undefined>()
    const published: string[] = []
    ctx.on('session/created', () => void published.push('session/created'))
    ctx.on('agent/created', () => void published.push('agent/created'))

    let creating!: ReturnType<typeof ctx.agents.create>
    const owner = await ctx.plugin(Object.assign((inner: Context) => {
      creating = inner.agents.create({
        sessionId: SessionId('owner-race-s'),
        agentOptions: { provider: 'mock', model: 'mock' },
        setup: async () => {
          setupStarted.resolve(undefined)
          await gate.promise
        },
      })
    }, { inject: ['agents'] }))
    await setupStarted.promise

    await owner.dispose()
    await expect(creating).rejects.toThrow(/owner disposed during setup/)
    expect(published).toEqual([])
    expect(ctx.agents.get(SessionId('owner-race-s'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('owner-race-s'))).toBeUndefined()
    // Let the losing callback settle; Promise.race already observes it.
    gate.resolve(undefined)
    await Promise.resolve()

    // The other ordering in the same race: setup resolves first (its reaction
    // is queued), then owner disposal flips active before that continuation can
    // publish. The post-race active check must still reject.
    const gate2 = Promise.withResolvers<undefined>()
    const setupStarted2 = Promise.withResolvers<undefined>()
    let creating2!: ReturnType<typeof ctx.agents.create>
    const owner2 = await ctx.plugin(Object.assign((inner: Context) => {
      creating2 = inner.agents.create({
        sessionId: SessionId('owner-race-s-2'),
        agentOptions: { provider: 'mock', model: 'mock' },
        setup: async () => {
          setupStarted2.resolve(undefined)
          await gate2.promise
        },
      })
    }, { inject: ['agents'] }))
    await setupStarted2.promise
    gate2.resolve(undefined)
    const unload2 = owner2.dispose()
    await expect(creating2).rejects.toThrow(/owner disposed during setup/)
    await unload2
    expect(ctx.agents.get(SessionId('owner-race-s-2'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('owner-race-s-2'))).toBeUndefined()
  })

  it('an AgentLoop unload aborts pending setup, awaits cleanup, and releases both ids', async () => {
    const { ctx, loopFiber } = await harnessWithLoop()
    const gate = Promise.withResolvers<undefined>()
    const setupStarted = Promise.withResolvers<undefined>()
    const published: string[] = []
    ctx.on('session/created', () => void published.push('session/created'))
    ctx.on('agent/created', () => void published.push('agent/created'))

    const creating = ctx.agents.create({
      sessionId: SessionId('factory-setup-race-s'),
      agentOptions: { provider: 'mock', model: 'mock' },
      setup: async () => {
        setupStarted.resolve(undefined)
        await gate.promise
      },
    })
    await setupStarted.promise

    await loopFiber.dispose()
    await expect(creating).rejects.toThrow(/agent loop is not active/)
    expect(published).toEqual([])
    expect(ctx.agents.get(SessionId('factory-setup-race-s'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('factory-setup-race-s'))).toBeUndefined()

    gate.resolve(undefined)
    await ctx.fiber.dispose()
  })

  it('factory unload during scope minting skips setup and awaits provisional cleanup', async () => {
    const { ctx, loopFiber } = await harnessWithLoop()
    let unloaded = false
    let setupCalls = 0
    ctx.on('internal/plugin', (fiber) => {
      if (unloaded || fiber.name !== 'scope') return
      unloaded = true
      void loopFiber.dispose()
    })

    const creating = ctx.agents.create({
      sessionId: SessionId('factory-scope-race-s'),
      agentOptions: { provider: 'mock', model: 'mock' },
      setup: () => { setupCalls += 1 },
    })
    await expect(creating).rejects.toThrow(/agent loop is not active/)
    await loopFiber.dispose()
    expect(setupCalls).toBe(1)
    expect(ctx.agents.get(SessionId('factory-scope-race-s'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('factory-scope-race-s'))).toBeUndefined()

    await ctx.fiber.dispose()
  })

  it('caller unload during scope minting owns and drains the half-built child', async () => {
    const ctx = await harness()
    const gate = Promise.withResolvers<undefined>()
    const cleanupStarted = Promise.withResolvers<undefined>()
    let ownerFiber!: Fiber
    let ownerDisposal!: Promise<void>
    let scopeFiber: Fiber | undefined
    let creating!: ReturnType<typeof ctx.agents.create>
    ctx.on('internal/plugin', (fiber) => {
      if (fiber.name !== 'scope' || scopeFiber !== undefined) return
      scopeFiber = fiber
      fiber.ctx.effect(() => async () => {
        cleanupStarted.resolve(undefined)
        await gate.promise
      })
      ownerDisposal = ownerFiber.dispose()
    })

    const owner = ctx.plugin(Object.assign((inner: Context) => {
      ownerFiber = inner.fiber
      creating = inner.agents.create({
        sessionId: SessionId('caller-scope-race-s'),
        agentOptions: { provider: 'mock', model: 'mock' },
      })
    }, { inject: ['agents'] }))

    await cleanupStarted.promise
    let ownerSettled = false
    void ownerDisposal.then(() => { ownerSettled = true })
    await Promise.resolve()
    expect(ownerSettled).toBe(false)
    gate.resolve(undefined)
    await expect(creating).rejects.toThrow(/owner disposed during setup/)
    await ownerDisposal
    await owner
    expect(scopeFiber?.uid).toBeNull()
    expect(ctx.agents.get(SessionId('caller-scope-race-s'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('caller-scope-race-s'))).toBeUndefined()
    await owner.dispose()
    await ctx.fiber.dispose()
  })

  it('synchronous create rechecks provider liveness before its first publication edge', async () => {
    const { ctx, loopFiber } = await harnessWithLoop()
    const sessionsBefore = ctx.sessions.list().length
    let unloaded = false
    let unloading!: Promise<void>
    ctx.on('internal/plugin', (fiber) => {
      if (unloaded || fiber.name !== 'scope') return
      unloaded = true
      unloading = loopFiber.dispose()
    })

    ctx.agentLoop.create(SessionId('config-scope-race'), { provider: 'mock', model: 'mock' })
    await unloading
    expect(ctx.agents.get(SessionId('config-scope-race')) === undefined).toBe(true)
    expect(ctx.sessions.list().length).toBe(sessionsBefore)
    await ctx.fiber.dispose()
  })

  it('synchronous create leaves no lifecycle state when session preparation fails', async () => {
    const ctx = await harness()
    const id = SessionId('config-prepare-failure')

    expect(() => ctx.agentLoop.create(id, { provider: 'mock', model: 'mock' }, { cwd: 'relative' }))
      .toThrow(/absolute path/)
    const replacement = ctx.agentLoop.create(id, { provider: 'mock', model: 'mock' }, { cwd: '/recovered' })
    expect(ctx.agents.get(id)).toBe(replacement)
    await replacement.whenIdle()
    await ctx.fiber.dispose()
  })

  it('factory unload awaits provisional cleanup when scope preparation throws', async () => {
    const { ctx, loopFiber } = await harnessWithLoop()
    let triggered = false
    ctx.on('internal/plugin', (fiber) => {
      if (triggered || fiber.name !== 'scope') return
      triggered = true
      void loopFiber.dispose()
      throw new Error('scope preparation failed')
    })

    await expect(ctx.agents.create({
      sessionId: SessionId('factory-scope-throw-s'),
      agentOptions: { provider: 'mock', model: 'mock' },
    })).rejects.toThrow('scope preparation failed')
    await loopFiber.dispose()
    expect(ctx.agents.get(SessionId('factory-scope-throw-s'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('factory-scope-throw-s'))).toBeUndefined()

    await ctx.fiber.dispose()
  })

  it('AgentLoop unload is a structural co-owner of every live programmatic agent', async () => {
    const { ctx, loopFiber } = await harnessWithLoop()
    const loop = ctx.agentLoop
    const sessionId = SessionId('factory-live')
    const handle = await ctx.agents.create({
      sessionId: SessionId('factory-live-s'),
      agentOptions: { provider: 'mock', model: 'mock' },
    })

    await loopFiber.dispose()
    expect(handle.agent.status).toBe('idle')
    expect(ctx.agents.get(sessionId)).toBeUndefined()
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
    expect(ctx.fiber.getEffects().filter(effect => effect.label === `agentLoop.lifecycle(${sessionId})`)).toEqual([])
    // The consumer handle shares the provider's completed quiescence boundary.
    await handle.dispose()

    await expect(loop.createAgent(ctx, {
      sessionId: SessionId('factory-inactive-s'),
    })).rejects.toThrow(/agent loop is not active|inactive context/)
    await ctx.fiber.dispose()
  })

  it('keeps AgentLoop dependencies available when the caller injects only agents', async () => {
    const ctx = await harness()
    let creating!: ReturnType<typeof ctx.agents.create>
    const owner = await ctx.plugin(Object.assign((inner: Context) => {
      creating = inner.agents.create({
        sessionId: SessionId('dependency-origin-s'),
        agentOptions: { provider: 'mock', model: 'mock' },
        setup: (agentCtx) => {
          agentCtx.tools.register(defineContentToolFixture({
            name: 'dependency-origin-tool',
            description: 'proves AgentLoop dependency origin',
            parameters: {},
            execute: () => Promise.resolve(text('ok')),
          }))
          agentCtx.systemPrompt.section({
            name: 'dependency-origin-section',
            order: 1,
            text: 'factory dependency API',
          })
        },
      })
    }, { inject: ['agents'] }))

    const handle = await creating
    const assembly = await ctx.systemPrompt.assemble(assembleContextFor(handle.agent))
    expect(assembly.tools.map(tool => tool.name)).toContain('dependency-origin-tool')
    expect(assembly.sections.map(section => section.name)).toContain('dependency-origin-section')
    await handle.dispose()
    await owner.dispose()
    await ctx.fiber.dispose()
  })

  it('keeps both entries and the scope live through a reentrant session/created teardown', async () => {
    const ctx = await harness()
    let ownerCtx!: Context
    let creating!: ReturnType<typeof ctx.agents.create>
    const lifecycle: string[] = []
    ctx.on('session/created', (session) => {
      if (session.id !== SessionId('session-created-barrier-s')) return
      lifecycle.push('session-created:dispose')
      disposeCurrentLifecycle(ownerCtx)
    })
    ctx.on('session/created', (session) => {
      if (session.id !== SessionId('session-created-barrier-s')) return
      const agent = ctx.agents.get(SessionId('session-created-barrier-s'))!
      expect(ctx.sessions.get(session.id)).toBe(session)
      expect(agent.session).toBe(session)
      agent.ctx.effect(() => () => { lifecycle.push('scope-disposed') })
      lifecycle.push('session-created:observer')
    })
    ctx.on('agent/created', () => void lifecycle.push('agent-created'))
    ctx.on('agent/disposed', () => void lifecycle.push('agent-disposed'))
    ctx.on('session/disposed', (session) => {
      if (session.id === SessionId('session-created-barrier-s')) lifecycle.push('session-disposed')
    })

    const owner = await ctx.plugin(Object.assign((inner: Context) => {
      ownerCtx = inner
      creating = inner.agents.create({
        sessionId: SessionId('session-created-barrier-s'),
        agentOptions: { provider: 'mock', model: 'mock' },
      })
    }, { inject: ['agents'] }))

    await expect(creating).rejects.toThrow(/owner disposed during setup/)
    await owner.dispose()
    expect(lifecycle).toEqual([
      'session-created:dispose',
      'session-created:observer',
      'scope-disposed',
      'session-disposed',
    ])
    expect(ctx.agents.get(SessionId('session-created-barrier-s'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('session-created-barrier-s'))).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('keeps both entries and the scope live through a reentrant agent/created teardown', async () => {
    const ctx = await harness()
    let ownerCtx!: Context
    let creating!: ReturnType<typeof ctx.agents.create>
    const lifecycle: string[] = []
    ctx.on('session/created', (session) => {
      if (session.id === SessionId('agent-created-barrier-s')) lifecycle.push('session-created')
    })
    ctx.on('agent/created', ({ agent }) => {
      if (agent.id !== SessionId('agent-created-barrier-s')) return
      lifecycle.push('agent-created:dispose')
      disposeCurrentLifecycle(ownerCtx)
    })
    ctx.on('agent/created', ({ agent }) => {
      if (agent.id !== SessionId('agent-created-barrier-s')) return
      expect(ctx.agents.get(agent.id)).toBe(agent)
      expect(ctx.sessions.get(agent.session.id)).toBe(agent.session)
      agent.ctx.effect(() => () => { lifecycle.push('scope-disposed') })
      lifecycle.push('agent-created:observer')
    })
    ctx.on('agent/disposed', ({ agent }) => {
      if (agent.id === SessionId('agent-created-barrier-s')) lifecycle.push('agent-disposed')
    })
    ctx.on('session/disposed', (session) => {
      if (session.id === SessionId('agent-created-barrier-s')) lifecycle.push('session-disposed')
    })

    const owner = await ctx.plugin(Object.assign((inner: Context) => {
      ownerCtx = inner
      creating = inner.agents.create({
        sessionId: SessionId('agent-created-barrier-s'),
        agentOptions: { provider: 'mock', model: 'mock' },
      })
    }, { inject: ['agents'] }))

    await expect(creating).rejects.toThrow(/owner disposed during setup/)
    await owner.dispose()
    expect(lifecycle).toEqual([
      'session-created',
      'agent-created:dispose',
      'agent-created:observer',
      'scope-disposed',
      'agent-disposed',
      'session-disposed',
    ])
    expect(ctx.agents.get(SessionId('agent-created-barrier-s'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('agent-created-barrier-s'))).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('rechecks caller liveness after creation listeners before unlocking the driver', async () => {
    const ctx = await harness()
    const starts: string[] = []
    let ownerCtx!: Context
    let creating!: ReturnType<typeof ctx.agents.create>
    ctx.on('agent/session-start', ({ agent }) => void starts.push(agent.id))
    ctx.on('agent/created', ({ agent }) => {
      if (agent.id === SessionId('listener-dispose-s')) disposeCurrentLifecycle(ownerCtx)
    })

    const owner = await ctx.plugin(Object.assign((inner: Context) => {
      ownerCtx = inner
      creating = inner.agents.create({
        sessionId: SessionId('listener-dispose-s'),
        agentOptions: { provider: 'mock', model: 'mock' },
      })
    }, { inject: ['agents'] }))

    await expect(creating).rejects.toThrow(/owner disposed during setup/)
    await owner.dispose()
    expect(starts).toEqual([])
    expect(ctx.agents.get(SessionId('listener-dispose-s')) === undefined).toBe(true)
    expect(ctx.sessions.get(SessionId('listener-dispose-s')) === undefined).toBe(true)
    await ctx.fiber.dispose()
  })

  it('rechecks caller liveness after session-start before starting the driver', async () => {
    const ctx = await harness()
    let ownerCtx!: Context
    let creating!: ReturnType<typeof ctx.agents.create>
    let announced!: Agent
    const statuses: string[] = []
    let scopeDisposed = false
    let observerSawLive = false
    ctx.on('agent/status', ({ agent, status }) => {
      if (agent.id === SessionId('session-start-dispose-s')) statuses.push(status)
    })
    ctx.on('agent/session-start', ({ agent }) => {
      if (agent.id !== SessionId('session-start-dispose-s')) return
      announced = agent
      disposeCurrentLifecycle(ownerCtx)
    })
    ctx.on('agent/session-start', ({ agent }) => {
      if (agent.id !== SessionId('session-start-dispose-s')) return
      expect(ctx.agents.get(agent.id)).toBe(agent)
      expect(ctx.sessions.get(agent.session.id)).toBe(agent.session)
      agent.ctx.effect(() => () => { scopeDisposed = true })
      observerSawLive = true
    })

    const owner = await ctx.plugin(Object.assign((inner: Context) => {
      ownerCtx = inner
      creating = inner.agents.create({
        sessionId: SessionId('session-start-dispose-s'),
        agentOptions: { provider: 'mock', model: 'mock' },
      })
    }, { inject: ['agents'] }))

    await expect(creating).rejects.toThrow(/owner disposed during setup/)
    await owner.dispose()
    expect(announced.status).toBe('idle')
    expect(statuses).toEqual([])
    expect(observerSawLive).toBe(true)
    expect(scopeDisposed).toBe(true)
    expect(announced.session.events).toEqual([])
    expect(ctx.agents.get(SessionId('session-start-dispose-s'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('session-start-dispose-s'))).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('a rejecting setup publishes nothing and unwinds the unpublished scope', async () => {
    const ctx = await harness()
    const published: string[] = []
    ctx.on('session/created', () => void published.push('session/created'))
    ctx.on('agent/created', () => void published.push('agent/created'))
    ctx.on('agent/session-start', () => void published.push('agent/session-start'))
    await expect(ctx.agents.create({
      sessionId: SessionId('bad-s'),
      agentOptions: { provider: 'mock', model: 'mock' },
      setup: async () => {
        await Promise.resolve()
        throw new Error('boom setup')
      },
    })).rejects.toThrow('boom setup')

    // Nothing leaked: no agent, no session, and the ids are reusable.
    expect(published).toEqual([])
    expect(ctx.agents.get(SessionId('bad-s'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('bad-s'))).toBeUndefined()
    const retry = await ctx.agents.create({ sessionId: SessionId('bad-s'), agentOptions: { provider: 'mock', model: 'mock' } })
    await retry.dispose()
  })

  it('rejects an exotic durable seed before publishing either object', async () => {
    const ctx = await harness()
    const published: string[] = []
    ctx.on('session/created', () => { published.push('session') })
    ctx.on('agent/created', () => { published.push('agent') })
    class ExoticData { readonly value = 'not durable JSON' }
    const seed = [{
      seq: 0,
      type: 'test/exotic-seed',
      data: new ExoticData(),
    }] as unknown as SessionEvent[]

    await expect(ctx.agents.create({
      sessionId: SessionId('exotic-seed-session'),
      agentOptions: { provider: 'mock', model: 'mock' },
      seed,
    })).rejects.toThrow(/seed event at index 0 is not losslessly JSON-serializable/)

    expect(published).toEqual([])
    expect(ctx.agents.get(SessionId('exotic-seed-session'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('exotic-seed-session'))).toBeUndefined()
    const retry = await ctx.agents.create({
      sessionId: SessionId('exotic-seed-session'),
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    await retry.dispose()
  })

  it('a throwing session/created listener disposes the scope (pre-nesting rollback window)', async () => {
    const ctx = await harness()
    let boom = true
    const disposed: string[] = []
    ctx.on('agent/disposed', ({ agent }) => void disposed.push(agent.id))
    ctx.on('session/created', () => {
      if (boom) { boom = false; throw new Error('boom created') }
    })
    await expect(ctx.agents.create({
      sessionId: SessionId('bad-s'), agentOptions: { provider: 'mock', model: 'mock' },
    })).rejects.toThrow('boom created')
    expect(ctx.agents.get(SessionId('bad-s'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('bad-s'))).toBeUndefined()
    expect(disposed).toEqual([]) // inserted but never announced: no impossible disposed edge
    // The rollback also disposed the scope fiber: re-creating works cleanly.
    const retry = await ctx.agents.create({ sessionId: SessionId('bad-s'), agentOptions: { provider: 'mock', model: 'mock' } })
    expect(scopeOf(retry.agent.ctx)).toBe(retry.agent)
    await retry.dispose()
  })

  it('pairs session and agent announcements when agent creation aborts publication', async () => {
    const ctx = await harness()
    const lifecycle: string[] = []
    ctx.on('session/created', (session) => { lifecycle.push(`session-created:${session.id}`) })
    ctx.on('session/disposed', (session) => { lifecycle.push(`session-disposed:${session.id}`) })
    ctx.on('agent/created', ({ agent }) => {
      lifecycle.push(`agent-created:${agent.id}`)
      throw new Error('agent observer failed')
    })
    ctx.on('agent/disposed', ({ agent }) => { lifecycle.push(`agent-disposed:${agent.id}`) })

    await expect(ctx.agents.create({
      sessionId: SessionId('partial-session'),
      agentOptions: { provider: 'mock', model: 'mock' },
    })).rejects.toThrow('agent observer failed')

    expect(lifecycle).toEqual([
      'session-created:partial-session',
      'agent-created:partial-session',
      'agent-disposed:partial-session',
      'session-disposed:partial-session',
    ])
    expect(ctx.agents.get(SessionId('partial-session'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('partial-session'))).toBeUndefined()
  })

  it('the synchronous config helper rolls back when publication throws', async () => {
    const ctx = await harness()
    const sessionsBefore = ctx.sessions.list().length
    let boom = true
    ctx.on('session/created', () => {
      if (boom) {
        boom = false
        throw new Error('config publish failed')
      }
    })

    expect(() => ctx.agentLoop.create(SessionId('config-bad'), { provider: 'mock', model: 'mock' }))
      .toThrow('config publish failed')
    await expect.poll(() => ctx.agents.get(SessionId('config-bad')) === undefined).toBe(true)
    await expect.poll(() => ctx.sessions.list().length).toBe(sessionsBefore)
  })

  it('registrations through a disposed agent ctx throw INACTIVE_EFFECT', async () => {
    const ctx = await harness()
    const handle = await ctx.agents.create({ sessionId: SessionId('s1'), agentOptions: { provider: 'mock', model: 'mock' } })
    await handle.dispose()
    expect(() => handle.agent.ctx.on('agent/status', () => {})).toThrow(/inactive context/)
  })

  it('agentEvents fuses carrier and subject for custom drivers', async () => {
    const ctx = await harness()
    const agent = ctx.agentLoop.create(SessionId('a1'), { provider: 'mock', model: 'mock' })
    const other = ctx.agentLoop.create(SessionId('a2'), { provider: 'mock', model: 'mock' })
    const heard: string[] = []
    agent.ctx.on('agent/error', ({ agent: subject, turn }) => void heard.push(`${subject.id}:${turn}`))

    agentEvents(ctx, other).emit('agent/error', { turn: 1, step: 0, error: new Error('not for a1') })
    agentEvents(ctx, agent).emit('agent/error', { turn: 2, step: 0, error: new Error('for a1') })
    expect(heard).toEqual(['a1:2'])
  })

  it('owner unload honors the documented teardown order: unregistration AFTER the drain, before detach', async () => {
    const ctx = await harness()
    let handle!: Awaited<ReturnType<typeof ctx.agents.create>>
    const owner = await ctx.plugin(Object.assign(async (inner: Context) => {
      handle = await inner.agents.create({ sessionId: SessionId('o1-s'), agentOptions: { provider: 'mock', model: 'mock' } })
    }, { inject: ['agents'] }))
    const { agent } = handle

    const order: string[] = []
    ctx.on('session/event', (_s, event) => {
      if (event.type === 'turn/end') order.push('turn-end')
    })
    ctx.on('agent/disposed', () => {
      order.push(`disposed(listed=${ctx.agents.get(SessionId('o1-s')) !== undefined})`)
      order.push(`session-still-stored=${ctx.sessions.get(SessionId('o1-s')) !== undefined}`)
    })

    // Open a turn so disposal must drain real work before registry removal.
    // Waiting for turn/start avoids pre-step disposal dropping the queued prompt
    // before a turn opens.
    const turnOpen = new Promise<void>((resolve) => {
      const off = ctx.on('session/event', (_s, event) => {
        if (event.type === 'turn/start') { off(); resolve() }
      })
    })
    agent.followup(createUserMessage({ content: text('work'), source: { kind: 'user' } }))
    await turnOpen
    await owner.dispose()
    expect(order).toEqual([
      'turn-end',
      'disposed(listed=false)',
      'session-still-stored=true',
    ])
    expect(ctx.sessions.get(SessionId('o1-s'))).toBeUndefined()
  })

  it('handle.dispose() during owner unload still awaits true quiescence (shared boundary)', async () => {
    const ctx = await harness()
    let handle!: Awaited<ReturnType<typeof ctx.agents.create>>
    const owner = await ctx.plugin(Object.assign(async (inner: Context) => {
      handle = await inner.agents.create({ sessionId: SessionId('h1-s'), agentOptions: { provider: 'mock', model: 'mock' } })
    }, { inject: ['agents'] }))

    const teardownDone: string[] = []
    ctx.on('agent/disposed', () => void teardownDone.push('unregistered'))

    // Owner unload begins FIRST (invokes the raw cordis wrapper)…
    const unload = owner.dispose()
    // …and a concurrent handle.dispose() must not resolve before the chain
    // actually finished (the raw wrapper returns undefined on a repeat call).
    await handle.dispose()
    expect(teardownDone).toContain('unregistered')
    expect(ctx.agents.get(SessionId('h1-s'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('h1-s'))).toBeUndefined()
    await unload
  })

  it('successful handle disposal retires its caller ownership effect', async () => {
    const ctx = await harness()
    const sessionId = SessionId('retired-owner-effect')
    const handle = await ctx.agents.create({
      sessionId,
      agentOptions: { provider: 'mock', model: 'mock' },
    })

    expect(ctx.fiber.getEffects().map(effect => effect.label)).toContain(`agentLoop.lifecycle(${sessionId})`)
    await handle.dispose()
    expect(ctx.fiber.getEffects().filter(effect => effect.label === `agentLoop.lifecycle(${sessionId})`)).toEqual([])
    await ctx.fiber.dispose()
  })

  it('owner unload after handle-first teardown follows the same in-flight boundary', async () => {
    const ctx = await harness()
    const gate = Promise.withResolvers<undefined>()
    const cleanupStarted = Promise.withResolvers<undefined>()
    let handle!: Awaited<ReturnType<typeof ctx.agents.create>>
    const owner = await ctx.plugin(Object.assign(async (inner: Context) => {
      handle = await inner.agents.create({
        sessionId: SessionId('manual-first-s'),
        agentOptions: { provider: 'mock', model: 'mock' },
        setup(agentCtx) {
          agentCtx.effect(() => async () => {
            cleanupStarted.resolve(undefined)
            await gate.promise
          })
        },
      })
    }, { inject: ['agents'] }))

    const disposing = handle.dispose()
    await cleanupStarted.promise
    let ownerSettled = false
    const unloading = owner.dispose().then(() => { ownerSettled = true })
    await Promise.resolve()
    expect(ownerSettled).toBe(false)
    gate.resolve(undefined)
    await Promise.all([disposing, unloading])
    expect(ctx.agents.get(SessionId('manual-first-s'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('manual-first-s'))).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('reopens ids after the prior private scope finishes quiescing', async () => {
    const ctx = await harness()
    const gate = Promise.withResolvers<undefined>()
    const cleanupStarted = Promise.withResolvers<undefined>()
    const sessionId = SessionId('quiescent-reuse')
    const first = await ctx.agents.create({
      sessionId,
      agentOptions: { provider: 'mock', model: 'mock' },
      setup(agentCtx) {
        agentCtx.effect(() => async () => {
          cleanupStarted.resolve(undefined)
          await gate.promise
        })
      },
    })

    const disposing = first.dispose()
    await cleanupStarted.promise
    expect(ctx.agents.get(sessionId)).toBe(first.agent)
    expect(ctx.sessions.get(sessionId)).toBe(first.agent.session)
    gate.resolve(undefined)
    await disposing
    expect(ctx.agents.get(sessionId)).toBeUndefined()
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
    const replacement = await ctx.agents.create({ sessionId, agentOptions: { provider: 'mock', model: 'mock' } })
    expect(ctx.agents.get(sessionId)).toBe(replacement.agent)
    expect(ctx.sessions.get(sessionId)).toBe(replacement.agent.session)
    await replacement.dispose()
    await ctx.fiber.dispose()
  })

  it('drains a run re-entered by cancel\'s own idle transition before removing the scope', async () => {
    // Automation shaped like goal-round-driver: the running→idle transition that
    // disposal's cancel produces immediately queues a follow-up prompt. The
    // teardown must drain that replacement run to true quiescence instead of
    // awaiting only the first captured done and unwinding under a live run.
    const adapter = new MockAdapter([textResponse('one'), textResponse('never awaited')])
    const ctx = await harness(adapter)
    const handle = await ctx.agents.create({
      sessionId: SessionId('drain-reentered-run'),
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    const agent = handle.agent
    let reentered = false
    ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject !== agent || status !== 'idle' || reentered) return
      reentered = true
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'reentrant' }], source: { kind: 'user' } }))
    })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    expect(reentered).toBe(true)

    // Idle again: the reentrant batch was already claimed and settled (its
    // prompt was blocked by nothing, so it ran) — arm a SECOND reentry that
    // fires from the disposal cancel's idle transition itself.
    reentered = false
    await handle.dispose()

    // The reentrant run either never started or was drained: the registries
    // are empty and nothing still drives the detached session.
    expect(ctx.agents.get(agent.id)).toBeUndefined()
    expect(ctx.sessions.get(agent.id)).toBeUndefined()
    const eventsAfter = agent.session.events.length
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(agent.session.events.length).toBe(eventsAfter)
    await ctx.fiber.dispose()
  })

})


describe('local capability prompt hydration', () => {
  it('uses inventory schemas for a capability question and restores full tool presentation for the next task', async () => {
    const adapter = new MockAdapter([textResponse('Sí.'), textResponse('Entendido.')])
    const { ctx, loopFiber } = await harnessWithLoop()
    ctx.llm.registerAdapter(['phoenix-local'], adapter)
    for (const name of ['image_generation', 'system_runtime_inspect']) {
      ctx.tools.register(defineContentToolFixture({ name, description: name, parameters: {}, execute: async () => text('ok') }))
    }
    const agent = ctx.agentLoop.create(SessionId('local-capability-inventory'), { provider: 'phoenix-local', model: 'phoenix-local' })
    for (const prompt of ['puedes usar herremientas', 'crea una imagen de un ave']) {
      agent.followup(createUserMessage({ content: text(prompt), source: { kind: 'user' } }))
      await waitForIdle(ctx, agent)
    }
    expect(adapter.requests[0]?.tools?.map(tool => tool.name)).toEqual(['system_runtime_inspect', 'tool_search'])
    expect(adapter.requests[1]?.tools?.map(tool => tool.name)).toContain('image_generation')
    await loopFiber.dispose()
  })

  it('retains scoped discovery on greetings and exposes memory on the next local request', async () => {
    const adapter = new MockAdapter([
      textResponse('Hola, Aris.'), textResponse('Voy a consultar la memoria.'), textResponse('Retomo el trabajo anterior.'),
    ])
    const { ctx, loopFiber } = await harnessWithLoop()
    ctx.llm.registerAdapter(['phoenix-local'], adapter)
    for (const name of ['memory_search', 'session_search', 'system_runtime_inspect']) {
      ctx.tools.register(defineContentToolFixture({
        name, description: name, parameters: {}, execute: async () => text('ok'),
      }))
    }
    const agent = ctx.agentLoop.create(SessionId('local-memory-discovery'), { provider: 'phoenix-local', model: 'phoenix-local' })
    for (const prompt of ['hola', 'Busca en mi memoria las decisiones anteriores', 'Hola, continúa con lo de ayer']) {
      agent.followup(createUserMessage({ content: text(prompt), source: { kind: 'user' } }))
      await waitForIdle(ctx, agent)
    }
    expect(adapter.requests).toHaveLength(3)
    for (const request of adapter.requests) {
      expect(request.tools?.map(tool => tool.name)).toContain('tool_search')
      expect(request.system).toContain('memory_search')
      expect(request.system).not.toContain('You have no tool, file, browser')
    }
    expect(adapter.requests[1]?.tools?.map(tool => tool.name)).toContain('memory_search')
    expect(adapter.requests[2]?.tools?.map(tool => tool.name)).toEqual(
      expect.arrayContaining(['session_search', 'memory_search']),
    )
    await loopFiber.dispose()
  })

  it('includes unchanged local runtime context on the greeting and its ordinary followup', async () => {
    const adapter = new MockAdapter([textResponse('Hola.'), textResponse('Bien, gracias.')])
    const { ctx, loopFiber } = await harnessWithLoop()
    ctx.llm.registerAdapter(['phoenix-local'], adapter)
    ctx.systemPrompt.context({ name: 'test:stable-profile', order: 10, text: 'Stable authorized profile.' })
    const agent = ctx.agentLoop.create(SessionId('local-resident-profile'), { provider: 'phoenix-local', model: 'phoenix-local' })
    for (const prompt of ['hola', 'como ha estado tu dia']) {
      agent.followup(createUserMessage({ content: text(prompt), source: { kind: 'user' } }))
      await waitForIdle(ctx, agent)
    }
    expect(adapter.requests).toHaveLength(2)
    const first = adapter.requests[0]
    const second = adapter.requests[1]
    expect(first?.system).toBe(second?.system)
    expect(JSON.stringify(first?.messages)).toContain('Stable authorized profile.')
    expect(JSON.stringify(second?.messages)).toContain('Stable authorized profile.')
    expect(second?.messages.slice(0, first?.messages.length)).toEqual(first?.messages)
    await loopFiber.dispose()
  })

  it('allows only passive attributed observations with an exact local greeting', () => {
    const greeting = createUserMessage({ content: text('hola'), source: { kind: 'user' } })
    const observation = createUserMessage({ content: text('Current time'), source: {
      kind: 'plugin', plugin: 'time-context', form: 'snapshot',
      sections: [{ name: 'time-context', text: 'Current time' }],
    } })
    const policy = createUserMessage({ content: text('Workspace policy'), source: {
      kind: 'plugin', plugin: '@phoenix-ai/dsh-system-prompt', form: 'snapshot',
      sections: [{ name: 'sandbox:policy', text: 'Workspace policy' }],
    } })
    const control = createUserMessage({ content: text('Resume work'), source: { kind: 'plugin', plugin: 'agent-loop' } })
    const task = createUserMessage({ content: text('hola, abre el navegador'), source: { kind: 'user' } })
    expect(isLocalGreetingWithObservations([observation, greeting])).toBe(true)
    expect(isLocalGreetingWithObservations([observation])).toBe(false)
    expect(isLocalGreetingWithObservations([greeting, policy])).toBe(false)
    expect(isLocalGreetingWithObservations([greeting, control])).toBe(false)
    expect(isLocalGreetingWithObservations([task, observation])).toBe(false)
  })

  it('dispatches a local greeting through a prepared adapter without changing its resolved config', async () => {
    const adapter = new MockAdapter([textResponse('¡Hola!')])
    const { ctx, loopFiber } = await harnessWithLoop()
    ctx.llm.registerAdapter(['phoenix-local'], adapter)
    ctx.systemPrompt.section({ name: 'tool:voice', order: 100, text: 'unrelated voice workflow '.repeat(2000) })
    const agent = ctx.agentLoop.create(SessionId('fast-local-prepared-adapter'), {
      provider: 'phoenix-local', model: 'phoenix-local', maxTokens: 2048,
    })
    agent.followup(createUserMessage({ content: text('hola'), source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    expect(adapter.requests).toHaveLength(1)
    expect(adapter.requests[0]?.maxTokens).toBe(2048)
    expect(adapter.requests[0]?.system).not.toContain('unrelated voice workflow')
    expect(agent.session.events.findLast(event => event.type === 'turn/end')?.data.reason).toMatchObject({ kind: 'completed' })
    await loopFiber.dispose()
  })

  it('fits a short capability question without loading all product playbooks', () => {
    const bulk = 'full product workflow instructions '.repeat(500)
    const assembly = {
      sections: [
        { name: 'custom:approval', text: 'Always require approval for external writes.' },
        { name: 'tool:jobs', text: 'Background-job instructions for execution.' },
        { name: 'phoenix:live-ui-control', text: 'Keep the live UI revision and verify readback.' },
        { name: 'user-profile:assistant-identity', text: '<phoenix_human_presence>\nAssistant name: Kira\nAssistant gender presentation: feminine\nUser address: none.\nTreat this persisted identity as authoritative.\nIn Spanish self-reference use lista, activa, preparada and contenta.\nRespond naturally without a generic task menu.\n</phoenix_human_presence>' },
        ...['tool:voice', 'tool:research_search', 'tool:health', 'tool:cordis', 'phoenix:3d-intent-router',
          'phoenix:live-artifact-edits', 'hardness:binance-trading-protocol'].map(name => ({ name, text: bulk + name })),
      ],
      contexts: [], variables: {},
      tools: [{ name: 'tool_search', description: 'Discover authorized tools', parameters: {} }],
    }
    const projected = renderLocalHarnessPrompt(assembly, 'puedes usar herremientas')
    expect(projected.length).toBeLessThan(3500)
    expect(projected).toContain('Assistant name: Kira')
    expect(projected).toContain('User address: none.')
    expect(projected).toContain('Always require approval for external writes.')
    expect(projected).toContain('Keep patient records confidential')
    expect(projected).toContain('tool_search')
    expect(projected).toContain('The user is asking about tool availability.')
    expect(projected).not.toContain('Background-job instructions for execution.')
    expect(renderLocalHarnessPrompt(assembly, 'puedes usar herramientas para ejecutar mi tarea')).toContain('Background-job instructions for execution.')
    expect(renderLocalHarnessPrompt(assembly, 'compacta la barra lateral')).toContain('Keep the live UI revision')
    expect(renderLocalHarnessPrompt({ ...assembly, tools: [...assembly.tools,
      { name: 'phoenix_ui_control', description: 'Change live UI', parameters: {} }] }, 'acorta eso'))
      .toContain('Keep the live UI revision')
    const greeting = renderLocalHarnessPrompt({ ...assembly, tools: [] }, 'hola', true)
    expect(greeting.length).toBeLessThan(3500)
    expect(greeting).toContain('Assistant name: Kira')
    expect(greeting).toContain('Always require approval for external writes.')
    expect(greeting).not.toContain('Background-job instructions for execution.')
    expect(renderLocalHarnessPrompt(assembly, 'Actualiza la hoja de cálculo')).toContain(bulk + 'phoenix:live-artifact-edits')
    expect(renderLocalHarnessPrompt({ ...assembly, tools: [...assembly.tools,
      { name: 'research_investigate', description: 'Research a topic', parameters: {} }] }, 'continúa'))
      .toContain(bulk + 'tool:research_search')
  })

  it('keeps the entire configured identity before optional guidance in compact and resident paths', () => {
    for (const gender of ['feminine', 'masculine', 'neutral']) {
      const identity = '<phoenix_human_presence>\nAssistant name: Configured name\nAssistant gender presentation: ' + gender
        + '\nTreat this persisted identity as authoritative.\nUse configured grammatical self-reference.\n'
        + 'Keep the authorized name and addressing preference. Preserve natural social dialogue, continuity, humor, privacy and initiative.\n'
        + 'The final configured personality rule must survive projection.\n</phoenix_human_presence>'
      const assembly = {
        sections: [
          { name: 'harness:identity', text: 'Generic host identity' },
          { name: 'user-profile:assistant-identity', text: identity },
          { name: 'tools:sdk', text: 'large optional SDK '.repeat(500) },
        ],
        contexts: [], variables: {},
        tools: [{ name: 'tool_search', description: 'Discover authorized tools', parameters: {} }],
      }
      for (const prompt of [
        renderLocalHarnessPrompt(assembly, 'hola', true),
        renderLocalHarnessPrompt(assembly, 'hoy estoy super bien'),
        renderResidentLocalPrompt(assembly),
      ]) {
        expect(prompt).toContain(identity)
        expect(prompt.indexOf(identity)).toBeLessThan(prompt.indexOf('Generic host identity'))
      }
    }
  })

  it('keeps the common local instruction prefix stable while refreshing task guidance and permissions', () => {
    const assembly = (task: string, approval: string) => ({
      sections: [
        { name: 'harness:identity', text: 'Stable identity' },
        { name: 'agent-loop:first-pass-quality', text: task },
        { name: 'custom:approval', text: approval },
        { name: 'tool:read', text: 'Current read guidance' },
        { name: 'custom:persona', text: 'Stable authored persona' },
      ],
      contexts: [], variables: {}, tools: [],
    })
    const a = assembly('Task A', 'Require approval')
    const b = assembly('Task B', 'Require approval')
    const original = structuredClone(a)
    const prefix = 'Stable identity\n\nRequire approval\n\nStable authored persona\n\n'
    expect(renderResidentLocalPrompt(a)).toBe(prefix + 'Task A\n\nCurrent read guidance')
    expect(renderResidentLocalPrompt(b)).toBe(prefix + 'Task B\n\nCurrent read guidance')
    expect(renderResidentLocalPrompt(assembly('Task B', 'Deny external writes')))
      .toContain('Deny external writes')
    expect(renderResidentLocalPrompt(assembly('Task B', 'Deny external writes')))
      .not.toContain('Require approval')
    expect(a).toEqual(original)
  })

  it('preserves universal evidence checks even in compact and fast local prompts', () => {
    const protocol = '<phoenix_reality_operating_protocol>\nFull evidence policy.'
    const assembly = {
      sections: [{ name: 'hardness:reality-operating-protocol', text: protocol }],
      contexts: [], variables: {},
      tools: [{ name: 'tool_search', description: 'Discover authorized tools', parameters: {} }],
    }
    for (const request of ['dime que dia es hoy', 'cuanta RAM tengo', 'se guardo el archivo', 'cuanto cuesta', 'hola']) {
      const compact = renderLocalHarnessPrompt(assembly, request)
      const fast = renderLocalHarnessPrompt({ ...assembly, tools: [] }, request, true)
      for (const prompt of [compact, fast]) {
        expect(prompt).toContain('compare material claims with the latest applicable trusted evidence')
        expect(prompt).toContain('Never contradict a known fact')
        expect(prompt).toContain('actual tool receipts')
      }
    }
    expect(renderLocalHarnessPrompt({ ...assembly, tools: [
      ...assembly.tools, { name: 'phoenix_reality_now', description: 'Read evidence', parameters: {} },
    ] })).toContain(protocol)
  })

  it('keeps native discovery and protected custom instructions while deferring unrelated full domain guidance', () => {
    const bulk = 'known domain details '.repeat(7600)
    const connector = '<phoenix_connector_protocol>' + bulk
    const mail = 'Phoenix includes a dedicated local-assistant mailbox for Kira' + bulk
    const sdk = 'large duplicate SDK ' + bulk
    const assembly = {
      sections: [
        { name: 'custom:policy', text: 'External writes require approval; preserve this custom policy.' },
        { name: 'hardness:connector-operating-protocol', text: connector },
        { name: 'hardness:assistant-mail-protocol', text: mail },
        { name: 'tools:sdk', text: sdk },
      ],
      contexts: [], variables: {},
      tools: [{ name: 'tool_search', description: 'Discover authorized tools', parameters: {} }],
    }
    const projected = renderLocalHarnessPrompt(assembly)
    expect(projected.length).toBeLessThan(7000)
    expect(projected).toContain('External writes require approval; preserve this custom policy.')
    expect(projected).toContain('system_runtime_inspect')
    expect(projected).toContain('tool_search')
    expect(projected).not.toContain(bulk)
    expect(assembly.sections[1]?.text).toBe(connector)
    const withMail = renderLocalHarnessPrompt({ ...assembly, tools: [...assembly.tools,
      { name: 'phoenix_mail_identity', description: 'Inspect mailbox', parameters: {} }] })
    expect(withMail).toContain(mail)
    expect(withMail).not.toContain(connector)
    const navigation = renderLocalHarnessPrompt({
      ...assembly,
      sections: [...assembly.sections, { name: 'tools:local-public-navigation', text: 'Open https://listindiario.com/.' }],
      tools: [{ name: 'mcp__phoenix_browser__navigate', description: 'Open URL', parameters: {} }],
    }, 'entra a Listín Diario')
    expect(navigation).toContain('Open https://listindiario.com/.')
    expect(navigation).toContain('External writes require approval; preserve this custom policy.')
    expect(navigation).not.toContain(bulk)
    expect(navigation).not.toContain('system_runtime_inspect')
    const goal = { name: 'tool:goal', text: 'Detailed goal procedure. '.repeat(1_000) }
    const team = { name: 'team:conversation', text: 'Detailed team procedure. '.repeat(1_000) }
    const smallAssembly = { ...assembly, sections: [...assembly.sections, goal, team] }
    const small = renderAdaptiveLocalHarnessPrompt(smallAssembly, [], 12_288, 3_072, 'Busca un dato público.', false)
    expect(small.length).toBeLessThan(7_000)
    expect(small).toContain('External writes require approval; preserve this custom policy.')
    expect(small).toContain('not the human user or the project creator')
    expect(small).toContain('not new human turns')
    expect(renderLocalHarnessPrompt(assembly, 'que puedes hacer')).toContain('The user is asking about tool availability.')
    expect(small).toContain('tool_search')
    expect(small).not.toContain('Detailed goal procedure.')
    expect(small).not.toContain('Detailed team procedure.')
    const goalActive = renderLocalHarnessPrompt({ ...smallAssembly, tools: [...smallAssembly.tools,
      { name: 'create_goal', description: 'Set a goal', parameters: {} }] })
    expect(goalActive).toContain(goal.text)
    expect(goalActive).not.toContain(team.text)
    const codeOnly = renderLocalHarnessPrompt({ ...assembly, tools: [{ name: 'run_code', description: 'Code', parameters: {} }] })
    expect(codeOnly).toContain(sdk)
    const warmContext = { contextWindow: 208_896, residentContextWindow: 12_288 }
    expect(localPresentationWindow(warmContext, true)).toBe(12_288)
    expect(localPresentationWindow(warmContext, false)).toBe(208_896)
    expect(localPresentationWindow({ contextWindow: 65_536 }, true)).toBe(65_536)
    expect(localPresentationWindow({ contextWindow: 4096, residentContextWindow: 8192 }, true)).toBe(4096)
    expect(localPresentationWindow({ contextWindow: 65_536, residentContextWindow: 0 }, true)).toBe(65_536)
    expect(localPresentationWindow(undefined, true)).toBeUndefined()
    const warmPrompt = renderAdaptiveLocalHarnessPrompt(smallAssembly, [],
      localPresentationWindow(warmContext, true), 2048, 'Busca un dato público.', false)
    expect(warmPrompt).toContain('External writes require approval; preserve this custom policy.')
    expect(warmPrompt).toContain('tool_search')
    expect(warmPrompt).not.toContain(goal.text)
    expect(warmPrompt).not.toContain(team.text)
    const wideAssembly = { ...assembly, sections: [{ name: 'custom:policy', text: 'Preserve approval.' }, { name: 'tools:sdk', text: 'full SDK '.repeat(500) }] }
    const wide = renderAdaptiveLocalHarnessPrompt(wideAssembly, [], 204_800, 2048, 'realiza una investigación', false)
    expect(wide).toContain('Preserve approval.')
    expect(wide).toContain('not the human user or the project creator')
    expect(wide).toContain('full SDK '.repeat(500))
    expect(renderAdaptiveLocalHarnessPrompt(wideAssembly, [], 8_192, 2048, 'realiza una investigación', false)).not.toContain('full SDK '.repeat(500))
    expect(renderAdaptiveLocalHarnessPrompt(wideAssembly, [], 131_072, 2048, 'hola', true)).toContain('full SDK '.repeat(500))
    const social = renderAdaptiveLocalHarnessPrompt(smallAssembly, [], 208_896, 2048, 'hola', true)
    const task = renderAdaptiveLocalHarnessPrompt(smallAssembly, [], 208_896, 2048, 'Realiza una investigación.', false)
    expect(social).toBe(task)
    expect(task).toContain(goal.text)
    expect(task).toContain(team.text)
    expect(task).toContain(sdk)
    expect(renderAdaptiveLocalHarnessPrompt(smallAssembly, [], 208_896, 2048, 'hola', true, true)).toBe(task)
    const limitedGreeting = renderAdaptiveLocalHarnessPrompt(smallAssembly, [], 12_288, 3072, 'hola', true, true)
    const limitedFollowup = renderAdaptiveLocalHarnessPrompt(smallAssembly, [], 12_288, 3072, 'como ha estado tu dia', false, true)
    expect(limitedGreeting).toBe(limitedFollowup)
    expect(limitedGreeting).not.toContain(goal.text)
    expect(limitedGreeting).toContain('External writes require approval; preserve this custom policy.')
    const novelTurn = renderAdaptiveLocalHarnessPrompt(wideAssembly, [], 131_072, 2048, 'como ha estado tu dia', false, true)
    expect(novelTurn).toBe(wide)
    const taskStart = renderAdaptiveLocalHarnessPrompt(wideAssembly, [], 131_072, 2048, 'realiza una investigación', false, true)
    expect(taskStart).toBe(wide)
  })
})
