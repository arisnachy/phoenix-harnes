import { publicBlocks, publicProse, type StreamChunk } from '@phoenix-ai/dsh-llm'
import type { SessionEvent } from '@phoenix-ai/dsh-session'

/** Strip private adapter replay and reasoning from RPC copies, never from engine history. */
export function publicEvent(event: SessionEvent, suppressText = false): SessionEvent {
  if (event.type === 'assistant/message') {
    const { message } = event.data
    const { kind, provider, model } = message.source
    return { ...event, data: { ...event.data, message: {
      ...message, content: publicBlocks(message), source: { kind, provider, model },
    } } }
  }
  if (event.type !== 'assistant/chunk') return event
  const { chunk } = event.data
  let safe: StreamChunk
  if (chunk.type === 'finish' && chunk.replayState !== undefined) safe = { type: 'finish', reason: chunk.reason }
  else if (chunk.type === 'reasoning-delta' && chunk.text) safe = { type: 'reasoning-delta', index: chunk.index, text: '', redactedActivity: true }
  else if (chunk.type === 'block-end' && chunk.block.type === 'reasoning') safe = { ...chunk, block: { type: 'reasoning', text: '' } }
  else if (suppressText && chunk.type === 'text-delta') safe = { ...chunk, text: '' }
  else if (suppressText && chunk.type === 'block-end' && chunk.block.type === 'text') safe = { ...chunk, block: { type: 'text', text: '' } }
  else return event
  return { ...event, data: { ...event.data, chunk: safe } }
}

/**
 * Earlier sessions can have a private preamble split across ordinary text
 * deltas. Decide on the whole block before projecting any fragment. Suppress
 * the raw source chunks only; the canonical message retains its public suffix.
 */
export function publicHistory(events: readonly SessionEvent[]): SessionEvent[] {
  const steps = new Map<string, { provider?: string; tool: boolean; blocks: Map<number, string[]> }>()
  const hidden = new Set<string>()
  for (const event of events) {
    if (event.type !== 'assistant/chunk' && event.type !== 'assistant/message') continue
    const id = event.data.turn + ':' + event.data.step
    const step = steps.get(id) ?? { tool: false, blocks: new Map<number, string[]>() }
    steps.set(id, step)
    if (event.type === 'assistant/message') {
      const message = event.data.message
      step.provider = message.source.provider
      step.tool ||= message.content.some(block => block.type === 'tool-call')
      message.content.forEach((block, index) => {
        if (block.type === 'text' && publicProse(block.text, step.provider, step.tool) !== block.text) {
          hidden.add(id + ':' + index)
        }
      })
      continue
    }
    const { chunk } = event.data
    if (chunk.type === 'tool-call-delta' || chunk.type === 'block-start' && chunk.blockType === 'tool-call'
      || chunk.type === 'block-end' && chunk.block.type === 'tool-call') step.tool = true
    if (chunk.type !== 'text-delta' && chunk.type !== 'block-end') continue
    const parts = step.blocks.get(chunk.index) ?? ['']
    if (chunk.type === 'text-delta') parts[0] += chunk.text
    else if (chunk.block.type === 'text') parts.push(chunk.block.text)
    step.blocks.set(chunk.index, parts)
  }
  for (const [id, step] of steps) {
    for (const [index, parts] of step.blocks) {
      if (parts.some(text => publicProse(text, step.provider ?? 'phoenix-local', step.tool) !== text)) {
        hidden.add(id + ':' + index)
      }
    }
  }
  return events.map((event) => {
    if (event.type !== 'assistant/chunk') return publicEvent(event)
    const { turn, step, chunk } = event.data
    return publicEvent(event, 'index' in chunk && hidden.has(turn + ':' + step + ':' + chunk.index))
  })
}
