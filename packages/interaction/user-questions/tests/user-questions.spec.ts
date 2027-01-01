import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import AgentRegistry, { type Agent } from '@phoenix-ai/dsh-agent'
import UserQuestionService, {
  automaticAnswerForQuestion,
  automaticAnswerForQuestions,
  createQuestionDeadline,
  UserQuestionError,
  type AskUserQuestionRequest,
  type UserQuestionProvider,
} from '@phoenix-ai/dsh-user-questions'

function provider(answer = 'approved'): UserQuestionProvider & { seen: AskUserQuestionRequest[] } {
  const seen: AskUserQuestionRequest[] = []
  return {
    seen,
    async ask(request) {
      seen.push(request)
      return { answers: [{ id: request.questions[0]?.id ?? 'missing', selected: [answer] }] }
    },
  }
}

function stubAgent(id: string, delegationDepth = 0): Agent {
  const agentId = id as Agent['id']
  return {
    id: agentId,
    session: { id: agentId, header: { delegationDepth } },
  } as unknown as Agent
}

describe('UserQuestionService', () => {
  it('creates a one-minute deadline and chooses a safe fallback for an unanswered confirmation', () => {
    expect(createQuestionDeadline({ now: 1_000, timeoutMs: 60_000 })).toEqual({
      requestedAt: 1_000,
      expiresAt: 61_000,
    })
    expect(automaticAnswerForQuestion({
      id: 'power', question: 'Turn off the TV?',
      options: [{ label: 'Confirm turn off' }, { label: 'Cancel' }],
    })).toEqual({ id: 'power', selected: ['Cancel'] })
    expect(automaticAnswerForQuestions([
      { id: 'mode', question: 'Choose a mode', options: [{ label: 'Fast', recommended: true }, { label: 'Safe' }] },
    ])).toEqual({ answers: [{ id: 'mode', selected: ['Fast'] }] })
  })

  it('never fabricates answers to a sensitive question when ASK expires', () => {
    expect(automaticAnswerForQuestion({
      id: 'anemia', question: '¿Presenta disnea?', sensitive: true,
      options: [{ label: 'Sí', recommended: true }, { label: 'No' }],
    })).toEqual({ id: 'anemia', selected: [] })
    expect(automaticAnswerForQuestions([
      { id: 'consent', question: '¿Autoriza guardar su expediente?', sensitive: true,
        options: [{ label: 'Sí, autorizo', recommended: true }, { label: 'No' }] },
    ])).toEqual({ answers: [{ id: 'consent', selected: [] }] })
  })

  it('does not select an option for a human-only decision or a plan approval', () => {
    const options = [{ label: 'Approve', recommended: true }, { label: 'Decline' }]
    expect(automaticAnswerForQuestion({ id: 'choice', question: 'Choose', requireHuman: true, options }))
      .toEqual({ id: 'choice', selected: [] })
    expect(automaticAnswerForQuestion({ id: 'plan', question: 'Approve?', intent: { kind: 'plan-review', approve: 'Approve' }, options }))
      .toEqual({ id: 'plan', selected: [] })
  })

  it('publishes no automatic deadline when a question requires the owner or reviews a plan', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = provider('B')
    ctx.userQuestions.registerProvider(p)
    for (const decision of [
      { id: 'design', question: 'Choose', requireHuman: true, options: [{ label: 'A' }, { label: 'B' }] },
      { id: 'plan', question: 'Review', detail: 'Proposed plan', intent: { kind: 'plan-review' as const, approve: 'B' }, options: [{ label: 'A' }, { label: 'B' }] },
    ]) await ctx.userQuestions.ask({ questions: [decision] })
    expect(p.seen).toHaveLength(2)
    for (const request of p.seen) expect(request.deadline).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('rejects a provider that tries to resolve a human-only decision automatically', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    ctx.userQuestions.registerProvider({ async ask() {
      return { answers: [{ id: 'style', selected: ['A'] }], automatic: true }
    } })
    await expect(ctx.userQuestions.ask({ questions: [{ id: 'style', question: 'Choose', requireHuman: true }] }))
      .rejects.toMatchObject({ code: 'ASK_HUMAN_REQUIRED' })
    await ctx.fiber.dispose()
  })

  it('delegates ask requests to the registered provider', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = provider('yes')
    ctx.userQuestions.registerProvider(p)

    const result = await ctx.userQuestions.ask({ questions: [{ id: 'confirm', question: 'Proceed?' }] })

    expect(result).toEqual({ answers: [{ id: 'confirm', selected: ['yes'] }] })
    expect(p.seen).toHaveLength(1)
    expect(p.seen[0]?.questions).toEqual([{ id: 'confirm', question: 'Proceed?' }])
    const deadline = p.seen[0]?.deadline
    if (deadline === undefined) throw new Error('question deadline was not passed to the provider')
    expect(Number.isFinite(deadline.requestedAt)).toBe(true)
    expect(deadline.expiresAt - deadline.requestedAt).toBe(60_000)
  })

  it('rejects ask requests when no provider is registered', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)

    await expect(ctx.userQuestions.ask({ questions: [{ id: 'confirm', question: 'Proceed?' }] }))
      .rejects.toMatchObject({ name: 'UserQuestionError', code: 'NO_PROVIDER' })
  })

  it('registers providers with HMR-safe disposal', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = provider()
    const dispose = ctx.userQuestions.registerProvider(p)

    dispose()
    dispose()

    await expect(ctx.userQuestions.ask({ questions: [{ id: 'confirm', question: 'Proceed?' }] }))
      .rejects.toMatchObject({ code: 'NO_PROVIDER' })
  })

  it('rejects duplicate providers instead of replacing the active UI', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    ctx.userQuestions.registerProvider(provider('first'))

    expect(() => ctx.userQuestions.registerProvider(provider('second')))
      .toThrow(UserQuestionError)
  })

  it('fails before reaching the provider when the signal is already aborted', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = { ask: vi.fn(async () => ({ answers: [{ id: 'confirm', selected: ['too late'] }] })) }
    ctx.userQuestions.registerProvider(p)
    const controller = new AbortController()
    controller.abort()

    await expect(ctx.userQuestions.ask({ questions: [{ id: 'confirm', question: 'Proceed?' }], signal: controller.signal }))
      .rejects.toMatchObject({ code: 'ASK_ABORTED' })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('rejects invalid native visuals at the service boundary before calling the provider', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = provider('approved')
    ctx.userQuestions.registerProvider(p)
    await expect(ctx.userQuestions.ask({ questions: [{
      id: 'theme', question: 'Select a style', options: [{
        label: 'Design', visual: { kind: 'palette', colors: ['url(https://example.invalid)', '#FFFFFF'] },
      }],
    }] })).rejects.toMatchObject({ code: 'BAD_VISUAL' })
    expect(p.seen).toHaveLength(0)
  })

  it('rejects empty question batches before reaching the provider', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    ctx.userQuestions.registerProvider(p)

    await expect(ctx.userQuestions.ask({ questions: [] }))
      .rejects.toMatchObject({ name: 'UserQuestionError', code: 'EMPTY_QUESTIONS' })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('rejects a live runtime-owned agent before reaching the provider', async () => {
    const ctx = new Context()
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(UserQuestionService)
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    ctx.userQuestions.registerProvider(p)
    const root = stubAgent('root', 0)
    const child = stubAgent('child', 0)
    ctx.agents.enter(root, undefined)
    ctx.agents.enter(child, root)

    await expect(ctx.userQuestions.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
      agent: child,
    })).rejects.toMatchObject({
      name: 'UserQuestionError',
      code: 'DELEGATED_CALLER',
      message: "human interaction is unavailable while the calling agent is owned by another live agent; include the unresolved question or decision in the child agent's final result",
    })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('reaches the provider for a lineage-bearing session resumed as a runtime root', async () => {
    const ctx = new Context()
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(UserQuestionService)
    const p = provider('yes')
    ctx.userQuestions.registerProvider(p)
    const agent = stubAgent('resumed-root', 1)
    ctx.agents.enter(agent, undefined)

    const result = await ctx.userQuestions.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
      agent,
    })

    expect(result).toEqual({ answers: [{ id: 'confirm', selected: ['yes'] }] })
  })

  it('rejects a supplied agent when no live registry can attest it', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    ctx.userQuestions.registerProvider(p)

    await expect(ctx.userQuestions.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
      agent: stubAgent('unattested'),
    })).rejects.toMatchObject({ name: 'UserQuestionError', code: 'CALLER_NOT_LIVE' })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('rejects a stale agent object that reuses a live id', async () => {
    const ctx = new Context()
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(UserQuestionService)
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    ctx.userQuestions.registerProvider(p)
    const live = stubAgent('same-id')
    ctx.agents.enter(live, undefined)

    await expect(ctx.userQuestions.ask({
      questions: [{ id: 'confirm', question: 'Proceed?' }],
      agent: stubAgent('same-id'),
    })).rejects.toMatchObject({ name: 'UserQuestionError', code: 'CALLER_NOT_LIVE' })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('rejects an intent whose approve label names none of its own options', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    ctx.userQuestions.registerProvider(p)
    const question = { id: 'plan-review', question: 'Approve?', detail: '# Plan' }

    // A wrong label among offered options, and no options offered at all.
    for (const options of [[{ label: 'Approve' }], undefined]) {
      await expect(ctx.userQuestions.ask({
        questions: [{
          ...question,
          ...(options === undefined ? {} : { options }),
          intent: { kind: 'plan-review', approve: 'Ship it' },
        }],
      })).rejects.toMatchObject({ name: 'UserQuestionError', code: 'BAD_INTENT' })
    }
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('rejects a plan-review intent on a question carrying no plan to review', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = { ask: vi.fn(async () => ({ answers: [] })) }
    ctx.userQuestions.registerProvider(p)

    // Detail IS the plan for this intent, so a UI honouring it would ask the
    // user to approve something they cannot see.
    await expect(ctx.userQuestions.ask({
      questions: [{
        id: 'plan-review', question: 'Approve?',
        options: [{ label: 'Approve' }, { label: 'Keep planning' }],
        intent: { kind: 'plan-review', approve: 'Approve' },
      }],
    })).rejects.toMatchObject({ name: 'UserQuestionError', code: 'BAD_INTENT' })
    expect(p.ask).not.toHaveBeenCalled()
  })

  it('passes an intent through once its approve label names an offered option', async () => {
    const ctx = new Context()
    await ctx.plugin(UserQuestionService)
    const p = provider('Approve')
    ctx.userQuestions.registerProvider(p)
    const intent = { kind: 'plan-review', approve: 'Approve' } as const

    const result = await ctx.userQuestions.ask({
      questions: [
        { id: 'plain', question: 'Proceed?' },
        {
          id: 'plan-review', question: 'Approve?', detail: '# Plan',
          options: [{ label: 'Approve' }, { label: 'Keep planning' }], intent,
        },
      ],
    })

    expect(result.answers).toEqual([{ id: 'plain', selected: ['Approve'] }])
    expect(p.seen[0]?.questions[1]?.intent).toEqual(intent)
  })
})
