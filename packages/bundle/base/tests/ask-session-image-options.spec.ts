import { Context } from '@phoenix-ai/cordis'
import { AgentRegistry, type Agent } from '@phoenix-ai/dsh-agent'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import { CallId, createMessage, createToolResultMessage, createUserMessage, type ContentBlock } from '@phoenix-ai/dsh-llm'
import UserQuestionService, { type AskUserQuestionItem } from '@phoenix-ai/dsh-user-questions'
import { describe, expect, it, vi } from 'vitest'

type Image = Extract<ContentBlock, { type: 'image' }>
const id = (n: number) => 'sha256:' + n.toString(16).padStart(64, '0')
function image(n: number, extra: Partial<Image['attachment']> = {}): Image {
  return { type: 'image', attachment: {
    attachmentId: id(n) as Image['attachment']['attachmentId'],
    mediaType: 'image/png', bytes: 1024, width: 64, height: 64, ...extra,
  } }
}
function choice(n: number): AskUserQuestionItem {
  return { id: 'choice', question: 'Choose one', options: [
    { label: 'First', visual: { kind: 'image', attachmentId: id(n), caption: 'A' } },
    { label: 'Other' },
  ] } as unknown as AskUserQuestionItem
}
async function fixture() {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(UserQuestionService)
  const agentSession = ctx.sessions.create(SessionId('own'))
  agentSession.append('turn/start', { turn: 1 })
  const agent = { id: agentSession.id, session: agentSession } as unknown as Agent
  ctx.agents.enter(agent, undefined)
  const ask = vi.fn(async () => ({ answers: [{ id: 'choice', selected: ['First'] }] }))
  ctx.userQuestions.registerProvider({ ask })
  const place = (content: ContentBlock[], source: 'user' | 'plugin' = 'user') => agentSession.append('user/message', createUserMessage({
    content, source: source === 'user' ? { kind: 'user' } : { kind: 'plugin', plugin: 'qa-internal' },
  }), { surfaceOp: 'append' })
  return { ctx, agent, agentSession, ask, place }
}

describe('Ask session-authorized raster image options', () => {
  it('accepts a visible same-session image and leaves the answer label unchanged', async () => {
    const f = await fixture()
    try {
      f.place([image(1)])
      const result = await f.ctx.userQuestions.ask({ questions: [choice(1)], agent: f.agent })
      expect(result).toEqual({ answers: [{ id: 'choice', selected: ['First'] }] })
      expect(f.ask).toHaveBeenCalledOnce()
    } finally { await f.ctx.fiber.dispose() }
  })

  it('rejects an image outside the exact live session or a plugin-only injection before delivering the question', async () => {
    const f = await fixture()
    try {
      const another = f.ctx.sessions.create(SessionId('foreign'))
      another.append('turn/start', { turn: 1 })
      another.append('user/message', createUserMessage({ content: [image(2)], source: { kind: 'user' } }), { surfaceOp: 'append' })
      f.place([image(3)], 'plugin')
      for (const n of [2, 3, 4]) {
        await expect(f.ctx.userQuestions.ask({ questions: [choice(n)], agent: f.agent })).rejects.toMatchObject({ code: 'BAD_VISUAL' })
      }
      expect(f.ask).not.toHaveBeenCalled()
    } finally { await f.ctx.fiber.dispose() }
  })

  it('rejects shadowed prior surface images and oversized or unsupported raster references', async () => {
    const f = await fixture()
    try {
      const old = f.place([image(5)])
      f.agentSession.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'replacement' }], source: { kind: 'user' },
      }), { surfaceOp: { op: 'replace', start: old.seq, end: old.seq }, sourceEventSeqs: [old.seq] })
      f.place([
        image(6, { bytes: 2 * 1024 * 1024 + 1 }),
        image(7, { width: 2049 }),
        image(8, { mediaType: 'image/gif' }),
      ])
      for (const n of [5, 6, 7, 8]) {
        await expect(f.ctx.userQuestions.ask({ questions: [choice(n)], agent: f.agent })).rejects.toMatchObject({ code: 'BAD_VISUAL' })
      }
      expect(f.ask).not.toHaveBeenCalled()
    } finally { await f.ctx.fiber.dispose() }
  })

  it('rejects a remote URL or arbitrary fields and previews without an attested live owner', async () => {
    const f = await fixture()
    try {
      f.place([image(1)])
      const invalid = (visual: unknown) => ({ ...choice(1), options: [{ label: 'Invalid', visual }] }) as AskUserQuestionItem
      for (const q of [
        invalid({ kind: 'image', attachmentId: 'https://example.invalid/a.png' }),
        invalid({ kind: 'image', attachmentId: id(1), url: 'https://example.invalid/a.png' }),
      ]) await expect(f.ctx.userQuestions.ask({ questions: [q], agent: f.agent })).rejects.toMatchObject({ code: 'BAD_VISUAL' })
      await expect(f.ctx.userQuestions.ask({ questions: [choice(1)] })).rejects.toMatchObject({ code: 'BAD_VISUAL' })
      expect(f.ask).not.toHaveBeenCalled()
    } finally { await f.ctx.fiber.dispose() }
  })

  it('admits only successful finalized tool results rather than raw assistant chunks or failed results', async () => {
    const f = await fixture()
    try {
      const s = f.agentSession
      s.append('step/start', { turn: 1, step: 1 })
      s.append('assistant/chunk', { turn: 1, step: 1, chunk: { type: 'block-end', index: 0, block: image(9) } })
      const calls = [CallId('good-image'), CallId('failed-image')]
      s.append('assistant/message', {
        turn: 1, step: 1, message: createMessage({
          role: 'assistant',
          source: { kind: 'model', provider: 'mock', model: 'mock' },
          content: calls.map(id => ({ type: 'tool-call', id, name: 'read_image', arguments: '{}' })),
        }),
      }, { surfaceOp: 'append' })
      for (const [i, callId] of calls.entries()) {
        s.append('tool/call', { turn: 1, step: 1, callId, name: 'read_image', arguments: '{}' })
        s.append('tool/result', {
          turn: 1, step: 1, message: createToolResultMessage({ callId, content: [image(10 + i)], isError: i === 1 }),
        }, { surfaceOp: 'append' })
      }
      for (const n of [9, 11]) await expect(f.ctx.userQuestions.ask({ questions: [choice(n)], agent: f.agent })).rejects.toMatchObject({ code: 'BAD_VISUAL' })
      expect(f.ask).not.toHaveBeenCalled()
      await expect(f.ctx.userQuestions.ask({ questions: [choice(10)], agent: f.agent })).resolves.toMatchObject({ answers: [{ selected: ['First'] }] })
    } finally { await f.ctx.fiber.dispose() }
  })
  it('bounds distinct preview references for a multi-question request', async () => {
    const f = await fixture()
    try {
      f.place(Array.from({ length: 7 }, (_, i) => image(i + 1)))
      const questions = Array.from({ length: 7 }, (_, i) => ({ ...choice(i + 1), id: 's' + i }))
      await expect(f.ctx.userQuestions.ask({ questions, agent: f.agent })).rejects.toMatchObject({ code: 'BAD_VISUAL' })
      expect(f.ask).not.toHaveBeenCalled()
      const repeated = Array.from({ length: 7 }, (_, i) => ({ ...choice(1), id: 'same' + i }))
      await expect(f.ctx.userQuestions.ask({ questions: repeated, agent: f.agent })).rejects.toMatchObject({ code: 'BAD_VISUAL' })
      expect(f.ask).not.toHaveBeenCalled()
    } finally { await f.ctx.fiber.dispose() }
  })
})
