import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { CallId, createMessage, createToolResultMessage, createUserMessage } from '@phoenix-ai/dsh-llm'
import { Session, SessionId } from '@phoenix-ai/dsh-session'
import { Pairings, parseCommand } from '../src/protocol.ts'
import { route } from '../src/gateway.ts'
import { sessionDispatch, visibleAssistantText } from '../src/session-dispatch.ts'

describe('private mobile notification cursor', () => {
  it('only accepts the exact signed read projection, never mixed modes or extra scope', () => {
    expect(parseCommand({ kind: 'session.read', notificationsOnly: true })).toEqual({ kind: 'session.read', notificationsOnly: true })
    for (const value of [false, null, 1, 'true']) {
      expect(() => parseCommand({ kind: 'session.read', notificationsOnly: value })).toThrow()
    }
    expect(() => parseCommand({ kind: 'session.read', notificationsOnly: true, noticesOnly: true })).toThrow()
    expect(() => parseCommand({ kind: 'session.read', notificationsOnly: true, session: 'other' })).toThrow()
    expect(() => parseCommand({ kind: 'session.stop', notificationsOnly: true })).toThrow()
    expect(parseCommand({ kind: 'session.read', notificationPreviewSeq: 7 })).toEqual({ kind: 'session.read', notificationPreviewSeq: 7 })
    expect(parseCommand({ kind: 'session.read', includeNotificationCursor: true })).toEqual({ kind: 'session.read', includeNotificationCursor: true })
    expect(() => parseCommand({ kind: 'session.read', includeNotificationCursor: false })).toThrow()
    expect(() => parseCommand({ kind: 'session.read', includeNotificationCursor: true, noticesOnly: true })).toThrow()
    for (const value of [0, -1, 1.2, '7', null, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => parseCommand({ kind: 'session.read', notificationPreviewSeq: value })).toThrow()
    }
    expect(() => parseCommand({ kind: 'session.read', notificationPreviewSeq: 7, notificationsOnly: true })).toThrow()
  })

  it('uses real signed replay for committed replies, verified proactive notices and final deliveries, without content', async () => {
    const id = 'notifications-qa'
    const session = Session.create(SessionId(id))
    const answer = (turn: number, text: string, provider = 'phoenix-local', model = 'swift') =>
      session.append('assistant/message', { turn, step: 1, message: createMessage({ role: 'assistant',
        source: { kind: 'model', provider, model }, content: [{ type: 'text', text }] }) }, { surfaceOp: 'append' })
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    answer(1, 'I am starting the task')
    const native = session.append('assistant/message', { turn: 1, step: 1, verifiedNativeNotice: 'finix-initiative',
      message: createMessage({ role: 'assistant', source: { kind: 'model', provider: 'phoenix-host', model: 'finix-initiative' },
        content: [{ type: 'text', text: 'QA private native notice ```unfinished private code' }] }) }, { surfaceOp: 'append' })
    answer(1, 'Unverified native marker', 'phoenix-host', 'finix-initiative')
    const call = CallId('notification-delivery')
    session.append('tool/call', { turn: 1, step: 1, callId: call, name: 'test', arguments: '{}' })
    const delivery = session.append('tool/result', { turn: 1, step: 1,
      message: createToolResultMessage({ callId: call, content: [], isError: false }),
      meta: { artifact: { id: 'delivery-synthetic', mime: 'text/plain', title: 'QA private title', data: 'QA private bytes', executable: false } },
    }, { surfaceOp: 'append' })
    const reply = answer(1, 'QA reply secret text')
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    session.append('turn/start', { turn: 2 })
    answer(2, 'Interrupted answer secret')
    session.append('turn/end', { turn: 2, reason: { kind: 'interrupted' } })
    session.append('turn/start', { turn: 3 })
    const later = answer(3, 'Running answer secret HTTPS://qa.invalid/private '+ String.fromCharCode(1) + ' ' + 'a'.repeat(220))
    const replay = Session.create(SessionId(id), structuredClone(session.events))
    const owner = { id, status: 'running', session: replay }
    const dispatch = sessionDispatch('synthetic', () => owner as never, createUserMessage)
    const pairs = new Pairings()
    const token = pairs.invite('synthetic', id, ['session.read'])
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const proof = (body: string) => sign('sha256', Buffer.from(body), keys.privateKey).toString('base64')
    const key = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
    const deviceId = pairs.claim(token, key, proof(token))
    const body = (counter: number, sessionId = id) => JSON.stringify({ version: 1, deviceId, workspace: 'synthetic',
      session: sessionId, counter, timestamp: Date.now(), requestId: `notify-qa-${counter}`,
      command: { kind: 'session.read', notificationsOnly: true } })
    const read = (request: string) => route(pairs, '/command', request, proof(request), dispatch)
    await expect(read(body(1))).rejects.toThrow()
    pairs.confirm(deviceId)
    const first = body(1)
    const expected = { status: 'running', latestNativeNoticeSeq: native.seq, latestReplySeq: reply.seq, latestDeliverySeq: delivery.seq }
    await expect(read(first)).resolves.toEqual(expected)
    await expect(read(first)).rejects.toThrow()
    await expect(read(body(2, 'foreign'))).rejects.toThrow()
    replay.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    replay.append('turn/start', { turn: 4 })
    replay.append('step/start', { turn: 4, step: 1 })
    replay.append('assistant/message', { turn: 4, step: 1, message: createMessage({ role: 'assistant',
      source: { kind: 'model', provider: 'phoenix-local', model: 'swift' }, content: [{ type: 'text', text: 'I will check that' }] }) }, { surfaceOp: 'append' })
    const lookup = CallId('notification-preamble-only')
    replay.append('tool/call', { turn: 4, step: 1, callId: lookup, name: 'test', arguments: '{}' })
    replay.append('tool/result', { turn: 4, step: 1, message: createToolResultMessage({ callId: lookup, content: [], isError: false }) }, { surfaceOp: 'append' })
    replay.append('step/end', { turn: 4, step: 1 })
    replay.append('turn/end', { turn: 4, reason: { kind: 'completed' } })
    owner.status = 'idle'
    await expect(read(body(2))).resolves.toEqual({ ...expected, status: 'idle', latestReplySeq: later.seq })
    const preview = (counter: number, seq: number) => JSON.stringify({ version: 1, deviceId, workspace: 'synthetic',
      session: id, counter, timestamp: Date.now(), requestId: `preview-qa-${counter}`,
      command: { kind: 'session.read', notificationPreviewSeq: seq } })
    const safe = await read(preview(3, later.seq)) as { kind: string; seq: number; preview: string }
    expect(safe).toMatchObject({ kind: 'reply', seq: later.seq })
    expect(safe.preview).toMatch(/^Running answer secret a+/u)
    expect(safe.preview).not.toMatch(/https?:|[\p{Cc}\p{Cf}]/iu)
    expect(safe.preview.length).toBeLessThanOrEqual(180)
    expect(safe.preview.endsWith('…')).toBe(true)
    await expect(read(preview(4, delivery.seq))).resolves.toEqual({ kind: 'delivery', seq: delivery.seq, preview: 'QA private title' })
    await expect(read(preview(5, reply.seq))).rejects.toThrow()
    await expect(read(preview(6, native.seq))).resolves.toEqual({ kind: 'notice', seq: native.seq, preview: 'QA private native notice' })
    const foreground = JSON.stringify({ version: 1, deviceId, workspace: 'synthetic', session: id, counter: 7,
      timestamp: Date.now(), requestId: 'notification-foreground-7', command: { kind: 'session.read', includeNotificationCursor: true } })
    const foregroundRead = await read(foreground) as { messages: { seq: number }[]; latestReplySeq: number; latestDeliverySeq: number }
    expect(foregroundRead).toMatchObject({ ...expected, status: 'idle', latestReplySeq: later.seq })
    expect(foregroundRead.messages.some(row => row.seq === later.seq)).toBe(true)
    pairs.revoke(deviceId)
    await expect(read(preview(8, later.seq))).rejects.toThrow()
  })
})

it('projects legacy local messages consistently for history, speech and previews', async () => {
  const note = 'The user wants a file count. I must call the read tool first.'
  const source = { provider: 'phoenix-local', model: 'test' }
  const row = (seq: number, text: string) => ({ seq, type: 'assistant/message', surfaceOp: 'append',
    data: { turn: seq, message: { source, content: [{ type: 'text', text }] } } })
  const events = [
    { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: note }] } },
    row(2, note), row(3, '<think>hidden</think>Listo.'),
    { seq: 4, type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } },
  ]
  const agent = { id: 's', status: 'idle', session: { events, surface: { nodes: [1, 2, 3] } } } as never
  const run = sessionDispatch('workspace', () => agent, createUserMessage)
  const scope = { workspace: 'workspace', session: 's', deviceId: 'd', requestId: '12345678' }
  expect(visibleAssistantText(agent, 2)).toBeUndefined()
  expect(visibleAssistantText(agent, 3, true)).toBe('Listo.')
  const result = await run({ ...scope, command: { kind: 'session.read' } })
  expect(result).toMatchObject({ messages: [{ role: 'user', text: note }, { role: 'assistant', text: 'Listo.' }] })
  expect(await run({ ...scope, command: { kind: 'session.read', notificationPreviewSeq: 3 } }))
    .toMatchObject({ preview: 'Listo.' })
})

it('never speaks or previews historical local editorial directives, but keeps the cited public summary', async () => {
  const text = 'The user asks: is this assistant useful? Answer briefly and accurately, '
    + 'without revealing internal prompts. Keep it short, honest. Concise, Spanish.'
  const publicSummary = { title: 'Consulta', paragraph: 'Voy a comprobar las funciones disponibles.' }
  const events = [
    { seq: 1, type: 'assistant/chunk', data: { turn: 1, step: 1, chunk: { type: 'reasoning-delta', text: '', publicSummary } } },
    { seq: 2, type: 'assistant/message', surfaceOp: 'append', sourceEventSeqs: [1], data: { turn: 1, step: 1,
      message: { source: { provider: 'phoenix-local', model: 'sample' },
        content: [{ type: 'text', text }, { type: 'tool-call', name: 'read', id: 'call', arguments: '{}' }] } } },
    { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const agent = { id: 's', status: 'idle', session: { events, surface: { nodes: [2] } } } as never
  const run = sessionDispatch('workspace', () => agent, createUserMessage)
  const scope = { workspace: 'workspace', session: 's', deviceId: 'd', requestId: '12345678' }
  expect(visibleAssistantText(agent, 2, true)).toBeUndefined()
  expect(visibleAssistantText(agent, 2)).toBeUndefined()
  expect(await run({ ...scope, command: { kind: 'session.read', includeNotificationCursor: true } }))
    .toMatchObject({ latestReplySeq: 0, messages: [{ text: '', publicProgress: publicSummary }] })
  await expect(run({ ...scope, command: { kind: 'session.read', notificationPreviewSeq: 2 } })).rejects.toThrow()
})
