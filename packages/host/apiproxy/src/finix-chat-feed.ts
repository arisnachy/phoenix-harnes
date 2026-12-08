/** Bounded text-only view of a Host-owned Finix session, not a raw event feed. */
import type { MessageId } from '@phoenix-ai/dsh-llm'
import type { Session, TurnEndReason, UserMessage } from '@phoenix-ai/dsh-session'

import { finixDirectText } from './finix-chat-admission.ts'

const MAX_EVENTS = 4096
const MAX_ROWS = 40
const MAX_TEXT = 6000
const MAX_FEED_TEXT = 48000

type FeedStatus = 'queued' | 'running' | 'completed' | 'unanswered' | 'partial' | 'failed'

interface FeedRow {
  readonly id: MessageId
  readonly text: string
  readonly status: FeedStatus
  readonly answer?: string
}

interface ActiveTurn {
  readonly number: number
  readonly prompts: Map<MessageId, string>
  trusted: boolean
  answer: string
  interrupted: boolean
  clipped: boolean
}


/**
 * Project a capped tail from the exact owned session and its live pending
 * queue. Never expose uncorrelated events, tools, reasoning or error details.
 * @param session - The dedicated session, confirmed by the Host owner.
 * @param pending - The dedicated agent's current text queue, in arrival order.
 * @returns A serializable view with explicit truncation, not a raw transcript.
 */
export function projectFinixChatFeed(
  session: Session,
  pending: readonly UserMessage[],
): { readonly rows: readonly FeedRow[]; readonly truncated: boolean } {
  const ownedStart = session.header.seedLength ?? 0
  const start = Math.max(ownedStart, session.events.length - MAX_EVENTS)
  let truncated = start > ownedStart
  let active: ActiveTurn | undefined
  const rows: FeedRow[] = []
  const seen = new Set<MessageId>()

  const add = (row: FeedRow): void => {
    if (seen.has(row.id)) return
    seen.add(row.id)
    rows.push(row)
    if (rows.length > MAX_ROWS) {
      rows.shift()
      truncated = true
    }
  }

  const finish = (reason?: TurnEndReason): void => {
    if (active === undefined) return
    const { trusted, answer, prompts, interrupted, clipped } = active
    const visible = trusted && prompts.size === 1 && answer.trim() !== '' ? answer : undefined
    truncated ||= visible !== undefined && clipped
    const status: FeedStatus = reason === undefined
      ? 'running'
      : reason.kind === 'completed' && !interrupted
        ? visible === undefined ? 'unanswered' : 'completed'
        : visible === undefined ? 'failed' : 'partial'
    for (const [id, text] of prompts) {
      add({ id, text, status, ...(visible === undefined ? {} : { answer: visible }) })
    }
    active = undefined
  }

  for (let i = start; i < session.events.length; i++) {
    const event = session.events[i]
    if (event?.type === 'turn/start') {
      // A second start without an end is not a verified completed turn.
      finish()
      active = { number: event.data.turn, prompts: new Map(), trusted: true, answer: '', interrupted: false, clipped: false }
    } else if (active !== undefined && event?.type === 'user/message') {
      const text = finixDirectText(event.data)
      if (text === undefined) active.trusted = false
      else active.prompts.set(event.data.id, text)
    } else if (active !== undefined && event?.type === 'assistant/message' && event.data.turn === active.number) {
      if (active.prompts.size === 0 || event.data.message.source.provider !== 'phoenix-local') {
        active.trusted = false
      } else if (active.trusted) {
        active.interrupted ||= event.data.interrupted === true
        for (const block of event.data.message.content) {
          if (block.type !== 'text' || block.text === '') continue
          const separator = active.answer === '' ? '' : '\n'
          const room = MAX_TEXT - active.answer.length - separator.length
          if (room > 0) {
            // Keep the wire cap in UTF-16 units without leaving half an emoji
            // (or any supplementary character) at the display or voice boundary.
            const last = block.text.charCodeAt(room - 1)
            const next = block.text.charCodeAt(room)
            const splitsPair = last >= 0xD800 && last <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF
            const retained = block.text.slice(0, splitsPair ? room - 1 : room)
            if (retained !== '') active.answer += separator + retained
          }
          active.clipped ||= block.text.length > room
        }
      }
    } else if (event?.type === 'turn/end' && event.data.turn === active?.number) {
      finish(event.data.reason)
    }
  }
  finish()

  // Use the actual queue: raw insertion events also include canceled or
  // consumed messages and must not be presented as still awaiting a turn.
  truncated ||= pending.length > MAX_ROWS
  for (let i = Math.max(0, pending.length - MAX_ROWS); i < pending.length; i++) {
    const message = pending[i]
    if (message === undefined) continue
    const text = finixDirectText(message)
    if (text !== undefined) add({ id: message.id, text, status: 'queued' })
  }

  let size = rows.reduce((sum, row) => sum + row.text.length + (row.answer?.length ?? 0), 0)
  while (size > MAX_FEED_TEXT) {
    const dropped = rows.shift()
    if (dropped === undefined) break
    size -= dropped.text.length + (dropped.answer?.length ?? 0)
    truncated = true
  }
  return { rows, truncated }
}
