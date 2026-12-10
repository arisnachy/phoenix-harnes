/** Deterministic request history projection. @module */
import type { Message } from '@phoenix-ai/dsh-llm'
import type { SessionEventMap } from '@phoenix-ai/dsh-session'

/** Keep only the newest identical Phoenix-owned continuation instruction.
 * Unlike tool results or user messages, these notices are stateless control text.
 * The durable journal remains intact; request reconstruction uses this same projection.
 */
function removeDuplicatePhoenixNotices(messages: Message[]): Message[] {
  const seen = new Set<string>()
  const selected: Message[] = []
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message === undefined) continue
    const plugin = message.source.kind === 'plugin' ? message.source.plugin : undefined
    const block = message.content.length === 1 ? message.content[0] : undefined
    if ((plugin === 'model-selection' || plugin === 'agent-loop'
      || plugin === 'agent-loop-auto-continue') && block?.type === 'text') {
      const key = plugin + ':' + block.text
      if (seen.has(key)) continue
      seen.add(key)
    }
    selected.push(message)
  }
  return selected.reverse()
}

/**
 * Keep only a tiny, tool-free conversational tail for social/meta reactions.
 * This prevents a one-line steering comment from replaying megabytes of tool
 * calls/results accumulated by the task it interrupted. The logged policy
 * makes request reconstruction deterministic.
 * @param messages - Durable session history.
 * @param policy - Optional projection recorded on the current step.
 * @returns the exact model-visible history for that step.
 */
export function projectRequestHistory(
  messages: Message[],
  policy: SessionEventMap['step/start']['historyProjection'],
): Message[] {
  const deduplicated = removeDuplicatePhoenixNotices(messages)
  if (policy === undefined) return deduplicated
  const selected: Message[] = []
  let chars = 0
  for (let index = deduplicated.length - 1; index >= 0; index -= 1) {
    const message = deduplicated[index]
    if (message === undefined) continue
    const safe = message.source.kind === 'user'
      || (message.source.kind === 'model'
        && message.content.length > 0
        && message.content.every(block => block.type === 'text'))
    if (!safe || !message.content.every(block => block.type === 'text')) continue
    const size = message.content.reduce((sum, block) => sum + (block.type === 'text' ? block.text.length : 0), 0)
    if (selected.length > 0 && chars + size > policy.maxChars) continue
    selected.push(message)
    chars += size
    if (selected.length >= policy.maxMessages) break
  }
  return selected.reverse()
}

/** Preserve bounded local transcripts and complete text-only tool rounds.
 * Keep incomplete calls, failed results, rich content and internal notices on
 * the existing projection path. Retaining a result never re-executes a tool.
 * @param messages - Current transcript including newly admitted messages.
 * @param provider - Resolved or currently selected provider.
 * @param maxChars - Existing conversational character budget.
 * @returns Whether the transcript can retain its existing prefix.
 */
export function canPreserveLocalConversationHistory(
  messages: readonly Message[], provider: string | undefined, maxChars: number,
): boolean {
  if (provider !== 'phoenix-local') return false
  let chars = 0
  const pending = new Set<string>()
  const seen = new Set<string>()
  for (const message of messages) {
    if (message.source.kind === 'tool') {
      const block = message.content[0]
      if (message.content.length !== 1 || block?.type !== 'tool-result'
        || block.isError === true || block.toolCallId !== message.source.callId
        || !pending.delete(block.toolCallId)) return false
      for (const result of block.content) {
        if (result.type !== 'text') return false
        chars += result.text.length
      }
      chars += block.toolCallId.length
    } else {
      const source = message.source
      const runtimeSnapshot = source.kind === 'plugin' && source.form === 'snapshot'
        && (source.plugin === '@phoenix-ai/dsh-system-prompt'
          || ((source.plugin === 'time-context' || source.plugin === 'tmux-context')
            && source.sections.every(section => section.name === 'time-context' || section.name === 'tmux-context')))
      if (pending.size > 0 || (source.kind !== 'user' && source.kind !== 'model' && !runtimeSnapshot)) return false
      for (const block of message.content) {
        if (block.type === 'text') {
          chars += block.text.length
        } else if (block.type === 'tool-call' && message.source.kind === 'model') {
          if (seen.has(block.id)) return false
          seen.add(block.id)
          pending.add(block.id)
          chars += block.id.length + block.name.length + block.arguments.length
        } else {
          return false
        }
      }
    }
    if (chars > maxChars) return false
  }
  return pending.size === 0
}
