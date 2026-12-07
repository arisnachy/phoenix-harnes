import { Context } from '@phoenix-ai/cordis'
import type { Agent } from '@phoenix-ai/dsh-agent'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import type { Session, SessionEvent, UserMessage } from '@phoenix-ai/dsh-session'
import { expect, it, vi } from 'vitest'
import { admitFinixText } from '../src/finix-chat-admission.ts'

const attempt = 'a'.repeat(32)
const instruction = 'Resume esa nota sintética'

async function fixture(seed: readonly SessionEvent[] = []) {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  const id = SessionId('synthetic-finix-private-chat')
  const session = ctx.sessions.create(id, { seed, meta: { cwd: '/synthetic-finix' } })
  const commit = vi.fn(async (_session: Session) => true)
  const followup = vi.fn((message: UserMessage) => {
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] })
  })
  const agent = { id, session, followup, inbox: { nextTurn: [], nextStep: [] } } as unknown as Agent
  return { ctx, agent, session, commit, followup, close: () => ctx.fiber.dispose() }
}

it('records one direct text admission and recovers its receipt without sending again after reopening', async () => {
  const original = await fixture()
  try {
    const send = () => admitFinixText(original.agent, instruction, attempt, original.commit)
    const [one, retry] = await Promise.all([send(), send()])
    expect(one).toEqual(retry)
    expect(one).toMatchObject({ accepted: true })
    expect(original.followup).toHaveBeenCalledOnce()
    expect(original.commit).toHaveBeenCalledWith(original.session)
    const restarted = await fixture([...original.session.events])
    try {
      expect(await admitFinixText(restarted.agent, instruction, attempt, restarted.commit)).toEqual(one)
      expect(restarted.followup).not.toHaveBeenCalled()
      await expect(admitFinixText(restarted.agent, 'Otra nota', attempt, restarted.commit)).rejects.toThrow(/already used/u)
    } finally {
      await restarted.close()
    }
  } finally {
    await original.close()
  }
})

it('does not confirm content without a durability checkpoint and retains the exact attempt on retry', async () => {
  const f = await fixture()
  try {
    f.commit.mockResolvedValueOnce(false)
    await expect(admitFinixText(f.agent, instruction, attempt, f.commit)).rejects.toThrow(/durability/u)
    expect(await admitFinixText(f.agent, instruction, attempt, f.commit)).toMatchObject({ accepted: true })
    expect(f.followup).toHaveBeenCalledOnce()
    await expect(admitFinixText(f.agent, instruction, '../other-session', f.commit)).rejects.toThrow(/attempt/u)
    expect(f.followup).toHaveBeenCalledOnce()
  } finally {
    await f.close()
  }
})
