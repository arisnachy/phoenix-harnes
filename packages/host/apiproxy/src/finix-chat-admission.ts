/** Append-only, local chat admission for a Host-confirmed Finix agent. */
import type { Agent } from '@phoenix-ai/dsh-agent'
import { createUserMessage, type MessageId } from '@phoenix-ai/dsh-llm'
import type { Session, UserMessage } from '@phoenix-ai/dsh-session'
import { RpcId } from './api/rpc.ts'

/** A distinct draft was not admitted because the next turn already has input. */
export class FinixPendingTurnError extends Error {}

/** Read only an exact direct Finix message, excluding injected context.
 * @param message - Candidate durable inbox or transcript item.
 * @returns Its eligible text, or undefined for unrelated content.
 */
export function finixDirectText(message: UserMessage): string | undefined {
  const source = message.source
  if (source.kind !== 'user' || !('rpcId' in source) || typeof source.rpcId !== 'string'
    || !/^finix-direct:[0-9a-f]{32}$/u.test(source.rpcId)) return
  const block = message.content[0]
  if (message.content.length !== 1 || block?.type !== 'text'
    || block.text.length > 6000 || block.text.trim().length === 0) return
  return block.text
}

function recordedAttempt(session: Session, rpcId: RpcId): UserMessage | undefined {
  const matches = (message: UserMessage): boolean => message.source.kind === 'user' && 'rpcId' in message.source && message.source.rpcId === rpcId
  for (let i = session.events.length - 1; i >= 0; i--) {
    const event = session.events[i]
    if (event?.type === 'user/message' && matches(event.data)) return event.data
    if (event?.type === 'agent/inbox/spliced') {
      const inserted = event.data.inserted.find(matches)
      if (inserted !== undefined) return inserted
    }
  }
  return undefined
}

/**
 * Queue exactly one text message per attempt, scoped to the session's own log.
 * An acknowledgement confirms persistence, not inference or completion. An
 * uncertain acknowledgement can be retried with the original attempt and text.
 * @param agent - The dedicated Agent already confirmed by the Host owner.
 * @param draft - Text received from the human UI.
 * @param attempt - Stable 128-bit hexadecimal attempt from that UI.
 * @param flush - The Host persistence checkpoint for this exact live session.
 * @returns A receipt for the committed inbox/log message.
 */
export async function admitFinixText(
  agent: Agent,
  draft: string,
  attempt: string,
  flush: (session: Session) => Promise<boolean>,
): Promise<{ accepted: true; messageId: MessageId }> {
  const text = draft.trim()
  if (text.length === 0 || text.length > 6000) throw new Error('Invalid Finix message length')
  if (!/^[a-f0-9]{32}$/u.test(attempt)) throw new Error('Invalid Finix send attempt')
  const rpcId = RpcId('finix-direct:' + attempt)
  const prior = recordedAttempt(agent.session, rpcId)
  let messageId: MessageId
  if (prior !== undefined) {
    const block = prior.content[0]
    if (prior.content.length !== 1 || block?.type !== 'text' || block.text !== text) {
      throw new Error('This Finix send attempt was already used for different text')
    }
    messageId = prior.id
  } else {
    // The shared loop claims an entire inbox lane per step. Do not batch
    // distinct private drafts into one answer the feed cannot attribute.
    // A retry for a recorded attempt above still returns its original receipt.
    if (agent.inbox.nextTurn.length !== 0 || agent.inbox.nextStep.length !== 0) {
      throw new FinixPendingTurnError('Finix already has a pending turn')
    }
    const message = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user', rpcId } })
    // No await between observing the log and appending to this Agent's inbox.
    agent.followup(message)
    if (recordedAttempt(agent.session, rpcId)?.id !== message.id) {
      throw new Error('Finix did not queue this text as a chat message')
    }
    messageId = message.id
  }
  if (!await flush(agent.session)) throw new Error('Finix message durability could not be confirmed')
  return { accepted: true, messageId }
}
