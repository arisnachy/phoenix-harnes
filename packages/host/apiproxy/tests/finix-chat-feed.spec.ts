import { createAssistantMessage, createUserMessage } from '@phoenix-ai/dsh-llm'
import { Session, SessionId } from '@phoenix-ai/dsh-session'
import { expect, it } from 'vitest'
import { RpcId } from '../src/api/rpc.ts'
import { projectFinixChatFeed } from '../src/finix-chat-feed.ts'

function prompt(text: string, direct = true) {
  return createUserMessage({
    source: { kind: 'user', rpcId: RpcId(direct ? 'finix-direct:' + 'a'.repeat(32) : 'ordinary-chat') },
    content: [{ type: 'text', text }],
  })
}

function response(session: Session, turn: number, text: string, provider = 'phoenix-local', interrupted = false) {
  session.append('assistant/message', {
    turn, step: 1, message: createAssistantMessage({
      content: [{ type: 'reasoning', text: 'Internal reasoning' }, { type: 'text', text }],
      source: { provider, model: 'synthetic' },
    }),
    ...(interrupted ? { interrupted: true } : {}),
  }, { surfaceOp: 'append' })
}

function enter(session: Session, turn: number, text: string, direct = true) {
  const user = prompt(text, direct)
  session.append('turn/start', { turn })
  session.append('user/message', user, { surfaceOp: 'append' })
  session.append('step/start', { turn, step: 1 })
  return user
}

it('projects only isolated direct inputs and their own local visible output', () => {
  const session = Session.create(SessionId('synthetic-finix-feed'))
  enter(session, 1, 'Not Finix', false)
  response(session, 1, 'unowned')
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const one = enter(session, 2, '¿Qué dice la nota?')
  response(session, 2, 'Dice hola.')
  session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  const cloud = enter(session, 3, 'Cloud attempt')
  response(session, 3, 'Cloud text must not appear', 'cloud')
  response(session, 3, 'Do not echo that through a local continuation')
  session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
  const queued = prompt('Después pregunta por el título')
  const view = projectFinixChatFeed(session, [one, queued, prompt('Not Finix 2', false)])
  expect(view).toEqual({ truncated: false, rows: [
    { id: one.id, text: '¿Qué dice la nota?', status: 'completed', answer: 'Dice hola.' },
    { id: cloud.id, text: 'Cloud attempt', status: 'unanswered' },
    { id: queued.id, text: 'Después pregunta por el título', status: 'queued' },
  ] })
})

it('redacts failures and distinguishes partial, unanswered, running and mixed turns', () => {
  const session = Session.create(SessionId('synthetic-finix-feed-status'))
  const failed = enter(session, 1, 'One')
  session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'UNKNOWN', message: 'internal secret' } } })
  const partial = enter(session, 2, 'Two')
  response(session, 2, 'Partial prefix', 'phoenix-local', true)
  session.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  const empty = enter(session, 3, 'Three')
  session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
  const mixed = enter(session, 4, 'Four')
  session.append('user/message', prompt('unowned prompt', false), { surfaceOp: 'append' })
  response(session, 4, 'unowned result')
  session.append('turn/end', { turn: 4, reason: { kind: 'completed' } })
  const running = enter(session, 5, 'Five')
  expect(projectFinixChatFeed(session, []).rows).toEqual([
    { id: failed.id, text: 'One', status: 'failed' },
    { id: partial.id, text: 'Two', status: 'partial', answer: 'Partial prefix' },
    { id: empty.id, text: 'Three', status: 'unanswered' },
    { id: mixed.id, text: 'Four', status: 'unanswered' },
    { id: running.id, text: 'Five', status: 'running' },
  ])
})

it('caps rows, aggregate text and in-progress output', () => {
  const session = Session.create(SessionId('synthetic-finix-feed-bounds'))
  const pending = Array.from({ length: 50 }, (_, i) => prompt(String(i)))
  expect(projectFinixChatFeed(session, pending)).toMatchObject({
    truncated: true, rows: pending.slice(-40).map(message => ({ id: message.id })),
  })
  const oversized = Array.from({ length: 10 }, () => prompt('x'.repeat(6000)))
  const view = projectFinixChatFeed(session, oversized)
  expect(view.truncated).toBe(true)
  expect(view.rows.reduce((sum, row) => sum + row.text.length, 0)).toBeLessThanOrEqual(48000)

  enter(session, 1, 'Large')
  response(session, 1, 'y'.repeat(7000))
  const live = projectFinixChatFeed(session, [])
  expect(live).toMatchObject({ truncated: true, rows: [{ status: 'running', answer: 'y'.repeat(6000) }] })
})

it('keeps whole characters when clipping a local response at the feed limit', () => {
  const session = Session.create(SessionId('synthetic-finix-feed-unicode'))
  const split = enter(session, 1, 'Recorte de prueba')
  const prefix = 'a'.repeat(5999)
  response(session, 1, prefix + '🙂')
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const fits = enter(session, 2, 'Carácter que sí cabe')
  const full = 'b'.repeat(5998) + '🙂'
  response(session, 2, full)
  session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  expect(projectFinixChatFeed(session, [])).toEqual({ truncated: true, rows: [
    { id: split.id, text: 'Recorte de prueba', status: 'completed', answer: prefix },
    { id: fits.id, text: 'Carácter que sí cabe', status: 'completed', answer: full },
  ] })
})
