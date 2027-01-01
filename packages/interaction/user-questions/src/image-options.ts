import type { Agent } from '@phoenix-ai/dsh-agent'
import {
  isQuestionImageReference, MAX_QUESTION_IMAGE_BYTES, MAX_QUESTION_IMAGE_OPTIONS,
  type AskUserQuestionItem,
} from './types.ts'

/** Defensive runtime check without widening the typed session arrays to any[]. */
function hasRuntimeSurface(events: unknown, surface: unknown): boolean {
  return Array.isArray(events) && surface !== null && typeof surface === 'object'
    && Array.isArray((surface as { nodes?: unknown }).nodes)
}

/** Collect only still-visible, finalized user or successful tool image blocks. */
function collectImageRefs(content: unknown, requested: Set<string>, found: Map<string, number>, depth = 0): boolean {
  if (!Array.isArray(content) || depth > 4) return true
  for (const item of content as unknown[]) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const block = item as { type?: unknown; attachment?: unknown; content?: unknown; isError?: unknown }
    if (block.type === 'tool-result' && block.isError !== true) {
      if (!collectImageRefs(block.content, requested, found, depth + 1)) return false
    } else if (block.type === 'image' && block.attachment && typeof block.attachment === 'object') {
      const ref = block.attachment as { attachmentId?: unknown }
      if (typeof ref.attachmentId !== 'string' || !requested.has(ref.attachmentId)) continue
      if (!isQuestionImageReference(ref)) return false
      const earlier = found.get(ref.attachmentId)
      if (earlier !== undefined && earlier !== ref.bytes) return false
      found.set(ref.attachmentId, ref.bytes)
    }
  }
  return true
}

/**
 * Authorize image options against the calling root's live model-visible
 * session surface, not an arbitrary path or caller-supplied reference.
 * The existing readAttachment RPC performs the independent byte-access check.
 * @param questions - Shape-validated questions.
 * @param agent - Previously attested exact live root, or absent.
 * @returns True if all previews are admitted and bounded.
 */
export function authorizeQuestionImageOptions(questions: readonly AskUserQuestionItem[], agent: Agent | undefined): boolean {
  const requested = new Set<string>()
  let count = 0
  for (const q of questions) {
    for (const option of q.options ?? []) {
      if (option.visual?.kind !== 'image') continue
      requested.add(option.visual.attachmentId)
      if (++count > MAX_QUESTION_IMAGE_OPTIONS) return false
    }
  }
  if (!requested.size) return true
  if (agent === undefined) return false
  const { events, surface } = agent.session
  if (!hasRuntimeSurface(events, surface)) return false
  const found = new Map<string, number>()
  for (let i = surface.nodes.length - 1; i >= 0 && found.size !== requested.size; i--) {
    const seq = surface.nodes[i]
    if (seq === undefined) continue
    const event = events[seq]
    if (event?.type === 'user/message' && event.data.source.kind === 'user') {
      if (!collectImageRefs(event.data.content, requested, found)) return false
    } else if (event?.type === 'tool/result' && event.data.error === undefined && event.data.message.content[0].isError !== true) {
      if (!collectImageRefs(event.data.message.content, requested, found)) return false
    }
  }
  return found.size === requested.size
    && [...found.values()].reduce((total, bytes) => total + bytes, 0) <= MAX_QUESTION_IMAGE_OPTIONS * MAX_QUESTION_IMAGE_BYTES
}
