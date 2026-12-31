import { expect, it } from 'vitest'
import { CallId, createAssistantMessage, type StreamChunk } from '@phoenix-ai/dsh-llm'
import type { SessionEvent } from '@phoenix-ai/dsh-session'
import { publicEvent, publicHistory } from '../src/public-assistant.ts'

it('cleans historical source deltas, adapter replay and reasoning without mutating the session or losing public progress', () => {
  const note = 'I must call the file_search tool first.'
  const summary = { title: 'Archivos', paragraph: 'Voy a comprobar el recuento.' }
  const events: SessionEvent[] = []
  const add = (step: number, chunk: StreamChunk) => events.push({
    type: 'assistant/chunk', seq: events.length, time: 0, data: { turn: 42, step, chunk },
  })
  const source = { provider: 'phoenix-local', model: 'sample', replayState: { secret: 'provider-only' } }
  const tool = { type: 'tool-call' as const, name: 'file_search', id: CallId('test'), arguments: '{}' }
  add(1, { type: 'text-delta', index: 0, text: 'I must call' })
  add(1, { type: 'text-delta', index: 0, text: ' the file_search tool first.' })
  add(1, { type: 'block-end', index: 0, block: { type: 'text', text: note } })
  add(1, { type: 'reasoning-delta', index: 2, text: '', publicSummary: summary })
  add(1, { type: 'finish', reason: { kind: 'tool-calls' }, replayState: { response: 'provider-only' } })
  events.push({ seq: events.length, time: 0, type: 'assistant/message', surfaceOp: 'append', sourceEventSeqs: [0, 1, 2, 3, 4],
    data: { turn: 42, step: 1, message: createAssistantMessage({ source, content: [{ type: 'text', text: note }, tool] }) } })
  add(2, { type: 'reasoning-delta', index: 0, text: 'internal' })
  add(2, { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'internal' } })
  add(2, { type: 'text-delta', index: 1, text: 'Hay tres.' })
  events.push({ seq: events.length, time: 0, type: 'assistant/message', surfaceOp: 'append',
    data: { turn: 42, step: 2, message: createAssistantMessage({ source, content: [
      { type: 'reasoning', text: 'internal' }, { type: 'text', text: 'Hay tres.' },
    ] }) } })
  const before = JSON.stringify(events)
  const history = publicHistory(events)
  expect(history.map(e => e.seq)).toEqual(events.map(e => e.seq))
  expect(JSON.stringify(history)).not.toMatch(/I must|tool first|provider-only|internal/u)
  expect(history[3]).toEqual(events[3])
  expect(history[5]).toMatchObject({ data: { message: { content: [{ type: 'text', text: '' }, tool] } } })
  expect(history[6]).toMatchObject({ data: { chunk: { text: '', redactedActivity: true } } })
  expect(history[8]).toEqual(events[8])
  expect(JSON.stringify(events.map(e => publicEvent(e)).slice(3))).not.toMatch(/I must|provider-only|internal/u)
  expect(JSON.stringify(events)).toBe(before)
})
