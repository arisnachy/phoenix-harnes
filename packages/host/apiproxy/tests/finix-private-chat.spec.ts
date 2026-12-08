import { Context } from '@phoenix-ai/cordis'
import type { Agent } from '@phoenix-ai/dsh-agent'
import { createAssistantMessage, createUserMessage } from '@phoenix-ai/dsh-llm'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import type { Session, UserMessage } from '@phoenix-ai/dsh-session'
import { WorkspaceId } from '@phoenix-ai/dsh-workspace'
import { expect, it, vi } from 'vitest'
import { RpcId } from '../src/api/rpc.ts'
import { createFinixPrivateChat } from '../src/finix-private-chat.ts'

const workspaceId = WorkspaceId('13db67e1-bccf-4adb-9125-c87c8ba34832')
const attempt = '3'.repeat(32)

async function fixture(voice?: {
  available: () => Promise<boolean>
  play: (answer: string, signal: AbortSignal, allows: () => boolean) => Promise<boolean>
}) {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  const session = ctx.sessions.create(SessionId('synthetic-finix-composition'), { meta: { cwd: '/synthetic' } })
  const queued: UserMessage[] = []
  const followup = vi.fn((message: UserMessage) => {
    session.append('agent/inbox/spliced', { target: 'next-turn', start: queued.length, inserted: [message] })
    queued.push(message)
  })
  const agent = { session, inbox: { nextTurn: queued, nextStep: [] }, followup } as unknown as Agent
  const open = vi.fn(async (_id: typeof workspaceId) => agent)
  const flush = vi.fn(async (_session: Session) => {})
  ctx.on('session/flush', flush)
  const chat = createFinixPrivateChat(ctx, { open }, voice)
  return { ctx, session, agent, chat, open, followup, flush, queued, signal: new AbortController().signal }
}

it('composes receipt, queue and local answer for the authorized workspace', async () => {
  const f = await fixture()
  try {
    const allow = (id: typeof workspaceId) => id === workspaceId
    const draft = { workspaceId, text: 'Lee la nota sintética', attempt }
    const send = () => f.chat('send', draft, f.signal, allow)
    const one = await send()
    expect(one).toMatchObject({ ok: true, value: { accepted: true } })
    expect(await send()).toEqual(one)
    expect(f.followup).toHaveBeenCalledOnce()
    expect(f.flush).toHaveBeenCalledWith(f.session)
    expect(await f.chat('feed', { workspaceId }, f.signal, allow)).toMatchObject({
      ok: true, value: { rows: [{ text: draft.text, status: 'queued' }] },
    })
    const message = f.queued.shift()!
    f.session.append('turn/start', { turn: 1 })
    f.session.append('user/message', message, { surfaceOp: 'append' })
    f.session.append('assistant/message', {
      turn: 1, step: 1,
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Hola' }], source: { provider: 'phoenix-local', model: 'synthetic' } }),
    }, { surfaceOp: 'append' })
    f.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(await f.chat('feed', { workspaceId }, f.signal, allow)).toEqual({
      ok: true, value: { truncated: false, rows: [{ id: message.id, text: draft.text, status: 'completed', answer: 'Hola' }] },
    })
  } finally {
    await f.ctx.fiber.dispose()
  }
})

it.each([false, true])('retries recovery after a busy owner only for the same queued draft (replaced=%s)', async (replaced) => {
  const f = await fixture()
  try {
    const retained = createUserMessage({
      source: { kind: 'user', rpcId: RpcId('finix-direct:' + attempt) },
      content: [{ type: 'text', text: 'Borrador retenido sintético' }],
    })
    f.queued.push(retained)
    const wake = vi.fn((_id: typeof retained.id) => true).mockReturnValueOnce(false)
    Object.assign(f.agent, { wakeRetainedFollowup: wake })
    const allow = (id: typeof workspaceId) => id === workspaceId
    const feed = () => f.chat('feed', { workspaceId }, f.signal, allow)
    expect((await f.chat('availability', { workspaceId }, f.signal, allow)).ok).toBe(true)
    expect((await f.chat('feed', { workspaceId }, f.signal, () => false)).ok).toBe(false)
    expect(wake).not.toHaveBeenCalled()
    expect((await feed()).ok).toBe(true)
    expect(wake).toHaveBeenCalledExactlyOnceWith(retained.id)
    if (replaced) {
      f.queued[0] = createUserMessage({
        source: { kind: 'user', rpcId: RpcId('finix-direct:' + '4'.repeat(32)) },
        content: [{ type: 'text', text: 'Borrador diferente sintético' }],
      })
    }
    expect((await feed()).ok).toBe(true)
    expect((await feed()).ok).toBe(true)
    expect(wake.mock.calls).toEqual(replaced ? [[retained.id]] : [[retained.id], [retained.id]])
    expect(f.followup).not.toHaveBeenCalled()
  } finally {
    await f.ctx.fiber.dispose()
  }
})

it('keeps distinct drafts out of the same pending turn and still acknowledges a replay', async () => {
  const f = await fixture()
  try {
    const allows = (id: typeof workspaceId) => id === workspaceId
    const first = { workspaceId, text: 'Primera nota sintética', attempt }
    const next = { workspaceId, text: 'Segunda nota sintética', attempt: '4'.repeat(32) }
    const firstReceipt = await f.chat('send', first, f.signal, allows)
    const busy = await f.chat('send', next, f.signal, allows)
    expect(busy).toMatchObject({ ok: false, error: { code: 'agent-busy', details: { reason: 'finix-pending-turn' } } })
    expect(await f.chat('send', first, f.signal, allows)).toEqual(firstReceipt)
    expect(f.followup).toHaveBeenCalledOnce()
    expect(f.queued).toHaveLength(1)
    // The running turn has claimed its input; another distinct prompt can queue.
    f.queued.shift()
    expect(await f.chat('send', next, f.signal, allows)).toMatchObject({ ok: true, value: { accepted: true } })
    expect(f.followup).toHaveBeenCalledTimes(2)
    expect(f.queued).toHaveLength(1)
  } finally {
    await f.ctx.fiber.dispose()
  }
})

it('fails closed before opening, and never sends after workspace access is revoked', async () => {
  const f = await fixture()
  try {
    const draft = { workspaceId, text: 'Una nota', attempt }
    expect(await f.chat('send', { ...draft, sessionId: 'unrelated' }, f.signal, () => true)).toMatchObject({ ok: false, error: { code: 'bad-request' } })
    expect(await f.chat('feed', { workspaceId }, f.signal, () => false)).toMatchObject({ ok: false, error: { code: 'workspace-not-found' } })
    expect(f.open).not.toHaveBeenCalled()
    let allowed = true
    f.open.mockImplementationOnce(async () => {
      allowed = false
      return f.agent
    })
    expect(await f.chat('send', draft, f.signal, () => allowed)).toMatchObject({ ok: false, error: { code: 'workspace-not-found' } })
    expect(f.followup).not.toHaveBeenCalled()
  } finally {
    await f.ctx.fiber.dispose()
  }
})

it('does not return a receipt or disclose raw storage errors', async () => {
  const f = await fixture()
  try {
    f.flush.mockRejectedValueOnce(new Error('synthetic private path'))
    const draft = { workspaceId, text: 'Una nota', attempt }
    const failed = await f.chat('send', draft, f.signal, () => true)
    expect(failed).toMatchObject({ ok: false, error: { code: 'internal' } })
    expect(JSON.stringify(failed)).not.toContain('synthetic private path')
    expect(await f.chat('send', draft, f.signal, () => true)).toMatchObject({ ok: true, value: { accepted: true } })
    expect(f.followup).toHaveBeenCalledOnce()
  } finally {
    await f.ctx.fiber.dispose()
  }
})

it('checks availability without opening a session or queuing work', async () => {
  const f = await fixture()
  try {
    const payload = { workspaceId }
    expect(await f.chat('availability', payload, f.signal, () => false))
      .toMatchObject({ ok: false, error: { code: 'workspace-not-found' } })
    expect(await f.chat('availability', { ...payload, sessionId: 'not-allowed' }, f.signal, () => true))
      .toMatchObject({ ok: false, error: { code: 'bad-request' } })
    expect(await f.chat('availability', payload, f.signal, id => id === workspaceId))
      .toEqual({ ok: true, value: { available: true } })
    expect(f.open).not.toHaveBeenCalled()
    expect(f.followup).not.toHaveBeenCalled()
    expect(f.flush).not.toHaveBeenCalled()
  } finally {
    await f.ctx.fiber.dispose()
  }
})


it('plays only an authorized, completed private reply selected by its receipt ID', async () => {
  const available = vi.fn(async () => true)
  const play = vi.fn(async (_answer: string, _signal: AbortSignal, allowed: () => boolean) => allowed())
  const f = await fixture({ available, play })
  try {
    const allow = (id: typeof workspaceId) => id === workspaceId
    expect(await f.chat('voice-availability', { workspaceId }, f.signal, allow))
      .toEqual({ ok: true, value: { available: true } })
    expect(f.open).not.toHaveBeenCalled()
    const submit = await f.chat('send', { workspaceId, text: 'No leas mi solicitud', attempt }, f.signal, allow)
    expect(submit.ok).toBe(true)
    const [message] = f.queued.splice(0)
    if (message === undefined) throw new Error('Synthetic prompt was not admitted')
    const selected = { workspaceId, messageId: message.id }
    await expect(f.chat('speak', { ...selected, text: 'Texto ajeno' }, f.signal, allow))
      .resolves.toMatchObject({ ok: false, error: { code: 'bad-request' } })
    await expect(f.chat('speak', selected, f.signal, () => false))
      .resolves.toMatchObject({ ok: false, error: { code: 'workspace-not-found' } })
    f.session.append('turn/start', { turn: 1 })
    f.session.append('user/message', message, { surfaceOp: 'append' })
    f.session.append('assistant/message', {
      turn: 1, step: 1,
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Resultado privado confirmado.' }], source: { provider: 'phoenix-local', model: 'synthetic' } }),
    }, { surfaceOp: 'append' })
    expect(await f.chat('speak', selected, f.signal, allow)).toMatchObject({ ok: true, value: { played: false } })
    expect(play).not.toHaveBeenCalled()
    f.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(await f.chat('speak', selected, f.signal, allow)).toEqual({ ok: true, value: { played: true } })
    expect(play).toHaveBeenCalledExactlyOnceWith('Resultado privado confirmado.', f.signal, expect.any(Function))
  } finally {
    await f.ctx.fiber.dispose()
  }
})

it('shows Kira handoff status only for exact live workspace membership, without opening the chat agent', async () => {
  const f = await fixture()
  try {
    const origin = SessionId('kira-origin')
    const removed = SessionId('kira-removed')
    const foreign = SessionId('kira-foreign')
    let owned = [origin, removed]
    const list = vi.fn(async (_ids: ReadonlySet<string>) => {
      owned = [origin]
      return [origin, removed, foreign].map(id => ({
        originSessionId: id, id: 'receipt-' + id, status: 'scheduled' as const, title: 'Encargo sintético',
        nextRunAt: '2026-12-07T20:30:00.000Z', instruction: 'Never expose this', history: [{ summary: 'private' }],
      }))
    })
    f.ctx.provide('workspaceRegistry', {
      get: (id: string) => id === workspaceId ? { sessionIds: owned } : undefined,
      isFinixSessionReserved: () => false,
    })
    f.ctx.provide('finixHandoffStatus', list)
    const authorized = (id: typeof workspaceId): boolean => id === workspaceId
    expect(await f.chat('handoffs', { workspaceId, sessionId: origin }, f.signal, authorized)).toMatchObject({ ok: false })
    expect(await f.chat('handoffs', { workspaceId }, f.signal, () => false)).toMatchObject({ ok: false })
    expect(list).not.toHaveBeenCalled()
    expect(await f.chat('handoffs', { workspaceId }, f.signal, authorized)).toEqual({
      ok: true, value: { rows: [{ id: 'receipt-' + origin, title: 'Encargo sintético',
        status: 'scheduled', nextRunAt: '2026-12-07T20:30:00.000Z' }] },
    })
    expect(list.mock.calls[0]?.[0]).toEqual(new Set([origin, removed]))
    expect(f.open).not.toHaveBeenCalled()
    expect(f.followup).not.toHaveBeenCalled()
  } finally {
    await f.ctx.fiber.dispose()
  }
})

it('discards a handoff read if workspace access is revoked while it is in flight', async () => {
  const f = await fixture()
  try {
    const origin = SessionId('synthetic-origin')
    let authorized = true
    f.ctx.provide('workspaceRegistry', {
      get: () => ({ sessionIds: [origin] }),
      isFinixSessionReserved: () => false,
    })
    f.ctx.provide('finixHandoffStatus', async () => {
      authorized = false
      return [{ originSessionId: origin, id: 'synthetic', title: 'Private', status: 'running', nextRunAt: '2026-12-07T20:30:00.000Z' }]
    })
    expect(await f.chat('handoffs', { workspaceId }, f.signal, () => authorized)).toMatchObject({
      ok: false, error: { code: 'workspace-not-found' },
    })
    expect(f.open).not.toHaveBeenCalled()
  } finally {
    await f.ctx.fiber.dispose()
  }
})

it('reads a requested handoff delivery without returning private ledger fields or waking the agent', async () => {
  const f = await fixture()
  try {
    const owner = SessionId('synthetic-origin')
    const finishedAt = '2026-12-07T20:40:00.000Z'
    const read = vi.fn(async (_origins: ReadonlySet<string>, _id: string, _finishedAt: string) => ({
      originSessionId: owner, id: 'synthetic-receipt', finishedAt, text: 'Resultado local sintético', truncated: false,
      instruction: 'Do not project this',
    })).mockResolvedValueOnce({
      originSessionId: SessionId('foreign-origin'), id: 'synthetic-receipt', finishedAt, text: 'Foreign', truncated: false,
      instruction: 'Do not project this',
    })
    f.ctx.provide('workspaceRegistry', { get: () => ({ sessionIds: [owner] }), isFinixSessionReserved: () => false })
    f.ctx.provide('finixHandoffResult', read)
    const request = { workspaceId, taskId: 'synthetic-receipt', finishedAt }
    expect(await f.chat('handoff-result', { ...request, originSessionId: owner }, f.signal, () => true)).toMatchObject({ ok: false })
    expect(await f.chat('handoff-result', request, f.signal, () => false)).toMatchObject({ ok: false })
    expect(read).not.toHaveBeenCalled()
    expect(await f.chat('handoff-result', request, f.signal, () => true)).toEqual({ ok: true, value: null })
    expect(await f.chat('handoff-result', request, f.signal, () => true)).toEqual({
      ok: true, value: { text: 'Resultado local sintético', truncated: false },
    })
    expect(read.mock.calls[1]).toEqual([new Set([owner]), request.taskId, finishedAt, f.signal])
    expect(f.open).not.toHaveBeenCalled()
  } finally {
    await f.ctx.fiber.dispose()
  }
})
