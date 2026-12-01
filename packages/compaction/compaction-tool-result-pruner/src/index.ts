/**
 * Replay-safe, model-free tool-result pruning service.
 *
 * @module @phoenix-ai/dsh-compaction-tool-result-pruner
 */

import { Context, Service } from '@phoenix-ai/cordis'
import z from '@phoenix-ai/schemastery'
import { freezeMessage } from '@phoenix-ai/dsh-llm'
import type { ContentBlock } from '@phoenix-ai/dsh-llm'
import type { Session, SessionEvent, ToolResultMessage } from '@phoenix-ai/dsh-session'
// Type-only: the `compaction/*` SessionEventMap merges (the shadow-price event).
import type {} from '@phoenix-ai/dsh-compaction'
// Type-only: the `ctx.tokenMeter` Context merge for the declared injection.
import type {} from '@phoenix-ai/dsh-token-meter'
import { codePointLength, DEFAULTS, PRUNE_MARKER, resolveConfig } from './config.ts'
import type {
  PrunedEntry,
  PruneResult,
  ResolvedConfig,
  ToolResultPruneConfig,
} from './types.ts'

export { codePointLength, DEFAULTS, PRUNE_MARKER, resolveConfig } from './config.ts'
export type {
  PrunedEntry,
  PruneResult,
  ResolvedConfig,
  ToolResultPruneConfig,
} from './types.ts'

declare module '@phoenix-ai/cordis' {
  interface Context {
    toolResultPruner: ToolResultPruner
  }
}

interface SnapshotCandidate {
  readonly seq: number
  readonly event: SessionEvent<'tool/result'>
}

/** Select exact diagnostic lines from a terminal log's omitted middle.
 * No model calls, no changes to the original event, no interpretation of code.
 */
function diagnosticMiddle(text: string, head: number, tail: number, budget: number): string {
  const heading = '\n[Exact terminal diagnostics from omitted middle]\n'
  if (budget <= codePointLength(heading)) return ''
  const points = Array.from(text)
  const end = points.length - tail
  const lines = points.slice(head, end).join('').split(/\r?\n/u)
  // Retain boundary lines only when they are complete in the original output.
  if (head > 0 && points[head - 1] !== '\n') lines.shift()
  if (end < points.length && points[end] !== '\n' && !(points[end] === '\r' && points[end + 1] === '\n')) lines.pop()
  const precise: string[] = []
  const general: string[] = []
  const seen = new Set<string>()
  for (const line of lines) {
    if (seen.has(line) || codePointLength(line) > 512) continue
    if (/\b(?:0 errors?|0 failures?|0 failed)\b/iu.test(line) && !/\b(?:fatal|exception|panic|traceback)\b/iu.test(line)) continue
    if (/\b(?:error\s+[A-Z]+\d+|[A-Z][A-Za-z]*Error:|fatal|panic|out of memory)\b/iu.test(line)
      || /(?:\(\d+,\d+\)|:\d+:\d+).*?\b(?:error|failed|warning)\b/iu.test(line)
      || /^\s*(?:at\s+.+:\d+:\d+\)?|File ".+", line \d+)/u.test(line)) precise.push(line)
    else if (/\b(?:error|fatal|failed|exception|traceback|panic|out of memory|assertion)\b/iu.test(line)) general.push(line)
    else continue
    seen.add(line)
  }
  let output = heading
  let remaining = budget - codePointLength(heading)
  for (const line of [...precise, ...general]) {
    const cost = codePointLength(line) + 1
    if (cost > remaining) continue
    output += line + '\n'
    remaining -= cost
  }
  return output === heading ? '' : output
}

/** Deterministic head/middle/tail pruning for current tool-result surface nodes. */
export class ToolResultPruner extends Service {
  // The token meter prices each shadowed node for its logged shadow-price
  // event, so pruning genuinely requires the pricing capability.
  static inject = ['tokenMeter']

  static Config: z<ToolResultPruneConfig> = z.object({
    thresholdChars: z.number().step(1).min(1).default(DEFAULTS.thresholdChars),
    headChars: z.number().step(1).min(0).default(DEFAULTS.headChars),
    tailChars: z.number().step(1).min(0).default(DEFAULTS.tailChars),
  })

  /** Resolved and immutable character budgets. */
  readonly config: ResolvedConfig

  constructor(ctx: Context, config: ToolResultPruneConfig = {}) {
    super(ctx, 'toolResultPruner')
    this.config = resolveConfig(config)
  }

  /**
   * Measure text content in Unicode code points; non-text blocks cost zero.
   * @param blocks - tool-result content to measure.
   * @returns total Unicode code points across text blocks.
   */
  measureContent(blocks: readonly ContentBlock[]): number {
    let chars = 0
    for (const block of blocks) {
      if (block.type === 'text') chars += codePointLength(block.text)
    }
    return chars
  }

  /**
   * Replace an over-budget text middle while retaining rich-block order.
   * Text slicing is by Unicode code point, not UTF-16 code unit, so a retained
   * boundary cannot split a surrogate pair. Grapheme clusters may still split.
   * @param blocks - original tool-result content.
   * @returns pruned content, or `null` when the text is within budget.
   */
  pruneContent(blocks: readonly ContentBlock[]): ContentBlock[] | null {
    return this.pruneContentInternal(blocks, false)
  }

  private pruneContentInternal(blocks: readonly ContentBlock[], retainDiagnostics: boolean): ContentBlock[] | null {
    const totalChars = this.measureContent(blocks)
    if (totalChars <= this.config.thresholdChars) return null

    const removedStart = this.config.headChars
    const removedEnd = totalChars - this.config.tailChars
    const diagnosticBudget = this.config.thresholdChars - this.config.headChars - this.config.tailChars - codePointLength(PRUNE_MARKER)
    const diagnostics = retainDiagnostics && blocks.length === 1 && blocks[0]?.type === 'text'
      ? diagnosticMiddle(blocks[0].text, removedStart, this.config.tailChars, diagnosticBudget) : ''
    const pruned: ContentBlock[] = []
    let consumed = 0
    let markerInserted = false

    for (const block of blocks) {
      if (block.type !== 'text') {
        pruned.push(block)
        continue
      }

      const points = Array.from(block.text)
      const blockStart = consumed
      const blockEnd = blockStart + points.length
      const headEnd = Math.min(points.length, Math.max(0, removedStart - blockStart))
      const tailStart = Math.min(points.length, Math.max(0, removedEnd - blockStart))
      const intersectsRemoved = blockStart < removedEnd && blockEnd > removedStart
      const marker = intersectsRemoved && !markerInserted ? PRUNE_MARKER + diagnostics : ''
      if (marker.length > 0) markerInserted = true
      const text = points.slice(0, headEnd).join('')
        + marker
        + points.slice(tailStart).join('')
      if (text.length > 0) pruned.push({ ...block, text })
      consumed = blockEnd
    }

    /* v8 ignore next -- totalChars > threshold and valid budgets guarantee a removed text span. */
    if (!markerInserted) throw new Error('tool-result prune: failed to locate the removed text span')
    const charsAfter = this.measureContent(pruned)
    /* v8 ignore next -- config validation fixes the emitted head + marker + tail budget. */
    if (charsAfter > this.config.thresholdChars || charsAfter >= totalChars) {
      throw new Error('tool-result prune: replacement must be smaller and within threshold')
    }
    return pruned
  }

  /**
   * Prune every over-budget tool result from one stable current-surface snapshot.
   * Each replacement preserves the complete event data except for `content`,
   * cites the shadowed node so replay can recover the replacement input, and is
   * immediately preceded by a `compaction/prune` shadow-price event pricing the
   * shadowed node through the injected token meter, so pure consumers can
   * subtract it without per-node state.
   * @param session - session whose current surface is rewritten.
   * @returns landed replacements and aggregate Unicode-code-point savings.
   * @throws when the session rejects a replacement; replacements committed
   * earlier in the pass remain durable.
   */
  pruneSession(session: Session): PruneResult {
    const candidates: SnapshotCandidate[] = []
    for (const seq of [...session.surface.nodes]) {
      const event = session.events[seq]
      /* v8 ignore next -- surface seqs are validated contiguous log references. */
      if (event?.type === 'tool/result') candidates.push({ seq, event })
    }

    const terminalCalls = new Set<string>()
    for (const event of session.events) {
      if (event.type === 'tool/call' && /^(?:bash|pwsh|powershell|shell|terminal)$/iu.test(event.data.name)) terminalCalls.add(event.data.callId)
    }
    const pruned: PrunedEntry[] = []
    let charsRemoved = 0
    for (const { seq, event } of candidates) {
      const result = event.data.message.content[0]
      const content = this.pruneContentInternal(result.content, terminalCalls.has(event.data.message.source.callId))
      if (content === null) continue
      const charsBefore = this.measureContent(result.content)
      const charsAfter = this.measureContent(content)
      const message = freezeMessage<ToolResultMessage>({
        ...event.data.message,
        content: [{
          ...result,
          content,
        }] as [typeof result],
      })
      // Shadow-price protocol: the metering event and its replacement are
      // appended synchronously adjacent, so pure consumers subtract the
      // shadowed node's heuristic price without retaining per-node state.
      session.append('compaction/prune', {
        shadowedRange: { start: seq, end: seq },
        shadowedSeqs: [seq],
        shadowedTokenCount: this.ctx.tokenMeter.estimateMessage(event.data.message),
      })
      const replacement = session.append('tool/result', {
        ...event.data,
        message,
      }, {
        surfaceOp: { op: 'replace', start: seq, end: seq },
        sourceEventSeqs: [seq],
      })
      pruned.push({
        originalSeq: seq,
        replacementSeq: replacement.seq,
        callId: event.data.message.source.callId,
        charsBefore,
        charsAfter,
      })
      charsRemoved += charsBefore - charsAfter
    }
    return { pruned, charsRemoved }
  }
}

export default ToolResultPruner
