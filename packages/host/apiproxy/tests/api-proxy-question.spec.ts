import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import AgentRegistry, { type Agent } from '@phoenix-ai/dsh-agent'
import SessionStore from '@phoenix-ai/dsh-session'
import UserQuestionService from '@phoenix-ai/dsh-user-questions'
import type { ApiProxy, MuxFrame, RpcRequest } from '@phoenix-ai/dsh-host-apiproxy/api'
import { RpcId } from '@phoenix-ai/dsh-host-apiproxy/api/rpc'
import { createApiProxy } from '../src/api-proxy.ts'

async function harness(): Promise<{ ctx: Context; api: ApiProxy }> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(UserQuestionService)
  return {
    ctx,
    api: createApiProxy(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' }),
  }
}

function agent(ctx: Context): Agent {
  const session = ctx.sessions.create()
  const value = { id: session.id, session, status: 'idle', ctx, inbox: { hasPending: false } } as Agent
  ctx.agents.register(value)
  return value
}

function openMux(api: ApiProxy, abort: AbortController): {
  envelopes: RpcRequest<MuxFrame>[]
  waitForQuestion(): Promise<RpcRequest<Extract<MuxFrame, { type: 'question/requested' }>>>
} {
  const envelopes: RpcRequest<MuxFrame>[] = []
  let resolveQuestion!: (value: RpcRequest<Extract<MuxFrame, { type: 'question/requested' }>>) => void
  const question = new Promise<RpcRequest<Extract<MuxFrame, { type: 'question/requested' }>>>((resolve) => {
    resolveQuestion = resolve
  })
  void (async () => {
    for await (const envelope of api.events.mux({ rpcId: RpcId('question-mux'), payload: {} }, abort.signal)) {
      envelopes.push(envelope)
      if (envelope.payload.type === 'question/requested') {
        resolveQuestion(envelope as RpcRequest<Extract<MuxFrame, { type: 'question/requested' }>>)
      }
    }
  })()
  return { envelopes, waitForQuestion: () => question }
}

function answer(
  envelope: RpcRequest<Extract<MuxFrame, { type: 'question/requested' }>>,
  selected: string[],
  custom?: string,
): Parameters<ApiProxy['respond']>[0] {
  return {
    type: 'client-response',
    rpcId: envelope.rpcId,
    result: {
      ok: true,
      value: {
        sessionId: envelope.payload.sessionId,
        answer: {
          answers: [{
            id: envelope.payload.questions[0]?.id,
            selected,
            ...custom === undefined ? {} : { custom },
          }],
        },
      },
    },
  }
}

describe('question response validation', () => {
  it('publishes the deadline and resolves an unanswered confirmation with the safe option', async () => {
    vi.useFakeTimers()
    try {
      const { ctx, api } = await harness()
      const abort = new AbortController()
      const mux = openMux(api, abort)
      const asked = ctx.userQuestions.ask({
        agent: agent(ctx),
        questions: [{
          id: 'power', question: 'Turn off the TV?',
          options: [{ label: 'Confirm turn off' }, { label: 'Cancel' }],
        }],
      })
      const envelope = await mux.waitForQuestion()

      const deadline = envelope.payload.deadline
      expect(deadline).toBeDefined()
      if (deadline === undefined) throw new Error('question deadline was not published')
      expect(deadline.expiresAt).toBe(deadline.requestedAt + 60_000)
      await vi.advanceTimersByTimeAsync(60_000)
      await expect(asked).resolves.toEqual({ answers: [{ id: 'power', selected: ['Cancel'] }], automatic: true })
      expect(mux.envelopes.some(item => item.payload.type === 'question/resolved')).toBe(true)
      abort.abort()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps human-only decisions pending past one minute and refuses an automatic submitted answer', async () => {
    vi.useFakeTimers()
    const abort = new AbortController()
    const reconnect = new AbortController()
    try {
      const { ctx, api } = await harness()
      const mux = openMux(api, abort)
      const asked = ctx.userQuestions.ask({ agent: agent(ctx), questions: [{
        id: 'style', question: 'Choose your style', requireHuman: true,
        options: [{ label: 'A', recommended: true }, { label: 'B' }],
      }] })
      const envelope = await mux.waitForQuestion()
      expect(envelope.payload.deadline).toBeUndefined()
      await vi.advanceTimersByTimeAsync(120_000)
      expect(mux.envelopes.some(item => item.payload.type === 'question/resolved')).toBe(false)
      abort.abort()
      const resumed = await openMux(api, reconnect).waitForQuestion()
      expect(resumed.rpcId).toBe(envelope.rpcId)
      expect(resumed.payload.deadline).toBeUndefined()
      expect(await api.respond({ type: 'client-response', rpcId: envelope.rpcId, result: { ok: true, value: {
        sessionId: envelope.payload.sessionId, answer: { automatic: true, answers: [{ id: 'style', selected: ['A'] }] },
      } } })).toEqual({ accepted: false, reason: 'bad-response' })
      expect(await api.respond(answer(resumed, ['B']))).toEqual({ accepted: true })
      await expect(asked).resolves.toEqual({ answers: [{ id: 'style', selected: ['B'] }] })
    } finally { abort.abort(); reconnect.abort(); vi.useRealTimers() }
  })

  it('accepts selected options with custom text for multi-select questions', async () => {
    const { ctx, api } = await harness()
    const abort = new AbortController()
    const mux = openMux(api, abort)
    const asked = ctx.userQuestions.ask({
      agent: agent(ctx),
      questions: [{
        id: 'targets',
        question: 'Choose targets and add another',
        multiSelect: true,
        options: [{ label: 'Code' }, { label: 'Docs' }],
      }],
    })
    const envelope = await mux.waitForQuestion()

    expect(await api.respond(answer(envelope, ['Code', 'Docs'], 'Release notes')))
      .toEqual({ accepted: true })
    await expect(asked).resolves.toEqual({
      answers: [{ id: 'targets', selected: ['Code', 'Docs'], custom: 'Release notes' }],
    })
    expect(mux.envelopes.some(item => item.payload.type === 'question/resolved')).toBe(true)
    abort.abort()
  })

  it('keeps selected options and custom text mutually exclusive for single-select questions', async () => {
    const { ctx, api } = await harness()
    const abort = new AbortController()
    const mux = openMux(api, abort)
    const asked = ctx.userQuestions.ask({
      agent: agent(ctx),
      questions: [{
        id: 'target',
        question: 'Choose one target',
        options: [{ label: 'Code' }, { label: 'Docs' }],
      }],
    })
    const envelope = await mux.waitForQuestion()

    expect(await api.respond(answer(envelope, ['Code'], 'Release notes')))
      .toEqual({ accepted: false, reason: 'bad-response' })
    expect(await api.respond(answer(envelope, [], 'Release notes')))
      .toEqual({ accepted: true })
    await expect(asked).resolves.toEqual({
      answers: [{ id: 'target', selected: [], custom: 'Release notes' }],
    })
    abort.abort()
  })
})
