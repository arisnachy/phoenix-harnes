import { createHash, randomUUID } from 'node:crypto'
import type { Agent } from '@phoenix-ai/dsh-agent'
import type { SessionEvent, UserMessage } from '@phoenix-ai/dsh-session'
import { scopeChainOf, type ScopeKey } from '@phoenix-ai/dsh-scope'
import type { ToolDefinition, ToolExecutionResult, ToolRunContext } from './index.ts'
import { resolveCanvasHtmlSource, type CanvasNativeWriteProof } from './canvas-html-receipt.ts'
import { MAX_CANVAS_RAW_EVENTS } from './canvas-receipt-window.ts'
import { claimQualityReminder } from './native-quality-context.ts'

const MAX_BYTES = 2 * 1024 * 1024
const MAX_HANDLES = 16
const MAX_QUALITY_CUSTODIES = 256
const HANDLE = /^canvas:[a-f0-9-]{36}$/u
const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')
const record = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined
interface ScopeGeneration {
  readonly chain: readonly { readonly key: ScopeKey; readonly epoch: number }[]
  readonly globalEpoch: number
}
interface Pending extends ScopeGeneration {
  readonly agent: Agent
  readonly session: Agent['session']
  readonly sourceCallId: ToolRunContext['callId']
  readonly sourceToken: ToolRunContext['token']
  readonly sourceSignal: AbortSignal
  readonly bodySignal: AbortSignal
  readonly definition: ToolDefinition
  readonly turn: number
  readonly callSeq: number
  readonly artifactId: string
  readonly bytes: number
  readonly sha256: string
}
type QualityCustody =
  | { readonly phase: 'final'; readonly finalResult: WeakRef<ToolExecutionResult>; readonly finalMessage: UserMessage }
  | { readonly phase: 'awaiting-inbox'; readonly resultEvent: SessionEvent<'tool/result'> }
  | { readonly phase: 'queued'; readonly resultEvent: SessionEvent<'tool/result'>; readonly queuedMessage: UserMessage }
  | { readonly phase: 'committed'; readonly resultEvent: SessionEvent<'tool/result'>; readonly committedEvent: SessionEvent<'user/message'> }
interface Receipt extends Pending {
  readonly id: string
  state: 'unused' | 'reserved' | 'consumed'
  qualityRequired?: true
  quality?: QualityCustody
  qualityRef?: WeakRef<Receipt>
}

/** Private one-use transfer to the exact accepted Inbox insertion. */
export type QualityInboxWitness = (accepted: SessionEvent<'agent/inbox/spliced'>) => boolean

/** Private process-local capability admission. No authority independent of actual registry and turn checks. */
export class CanvasReceiptAuthority {
  private readonly pending = new WeakMap<ToolRunContext, Pending>()
  private receipts = new WeakMap<object, Map<string, Receipt>>()
  private readonly epochs = new WeakMap<object, number>()
  private globalEpoch = 0
  private readonly starts = new WeakMap<ToolRunContext, ScopeGeneration>()
  private readonly finalQuality = new WeakMap<UserMessage, WeakRef<Receipt>>()
  private readonly queuedQuality = new WeakMap<UserMessage, WeakRef<Receipt>>()
  // WeakMap keys may be retained by the immutable Inbox log. Weak values and
  // a bounded sweep of explicit references prevent orphan payload retention.
  private readonly activeQuality = new Set<WeakRef<Receipt>>()

  private purgeQuality(r: Receipt): void {
    const q = r.quality
    if (q?.phase === 'final') this.finalQuality.delete(q.finalMessage)
    else if (q?.phase === 'queued') this.queuedQuality.delete(q.queuedMessage)
    if (r.qualityRef !== undefined) this.activeQuality.delete(r.qualityRef)
    delete r.quality
    delete r.qualityRef
  }

  private purgeQualityScope(scope: object | undefined): void {
    for (const ref of this.activeQuality) {
      const r = ref.deref()
      if (r === undefined) this.activeQuality.delete(ref)
      else if (scope === undefined || scope === r.agent || r.chain.some(saved => saved.key === scope)) this.purgeQuality(r)
    }
  }
  /** Invalidate all outstanding handles on human steering, idle or disposal.
   * @param scope - exact live runtime scope, undefined for a relevant global mutation.
   */
  clear(scope: object | undefined): void {
    this.purgeQualityScope(scope)
    if (scope === undefined) { this.globalEpoch++; this.receipts = new WeakMap(); return }
    this.receipts.delete(scope); this.epochs.set(scope, (this.epochs.get(scope) ?? 0) + 1)
  }
  /** Capture authorization generation before the source body begins.
   * @param exec - live scheduler-owned source execution.
   */
  begin(exec: ToolRunContext): void {
    if (!exec.agent) return
    const chain = scopeChainOf(exec.agent)
    if (chain.length > 64) return
    this.starts.set(exec, { chain: chain.map(key => ({ key, epoch: this.epochs.get(key) ?? 0 })), globalEpoch: this.globalEpoch })
  }
  private scopeCurrent(agent: Agent, generation: ScopeGeneration): boolean {
    if (generation.globalEpoch !== this.globalEpoch) return false
    const chain = scopeChainOf(agent)
    return chain.length === generation.chain.length && generation.chain.every((saved, index) =>
      saved.key === chain[index] && saved.epoch === (this.epochs.get(saved.key) ?? 0))
  }
  /** On optional receipt failure, invalidate partial mint and retain the original write result.
   * @param exec - actual source execution.
   */
  discard(exec: ToolRunContext): void {
    this.starts.delete(exec); this.pending.delete(exec)
    if (exec.agent) this.clear(exec.agent)
  }
  /** Capture the native successful write body without retaining its HTML.
   * @param exec - registry-owned execution.
   * @param definition - exact active native tool definition.
   * @param path - resolved backend write target.
   * @param html - exact successful write bytes.
   * @param turn - current human turn.
   * @param sourceSignal - original caller abort signal.
   */
  capture(exec: ToolRunContext, definition: ToolDefinition, path: string, html: string, turn: number, sourceSignal: AbortSignal): void {
    const agent = exec.agent, started = this.starts.get(exec)
    if (!agent || !started || !this.scopeCurrent(agent, started) || exec.signal.aborted
      || exec.parent !== undefined || exec.rootCallId !== exec.callId || exec.name !== 'write'
      || html.length > MAX_BYTES || !html.trim() || !/\.html?$/iu.test(path)) return
    const bytes = Buffer.byteLength(html, 'utf8')
    if (bytes > MAX_BYTES || bytes < 1 || Buffer.from(html, 'utf8').toString('utf8') !== html || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(html)) return
    const event = agent.session.events.findLast(item => item.type === 'tool/call' && item.data.callId === exec.callId)
    if (event?.type !== 'tool/call' || event.data.turn !== turn || event.data.name !== 'write') return
    this.pending.set(exec, { agent, session: agent.session, sourceCallId: exec.callId, sourceToken: exec.token, sourceSignal,
      bodySignal: exec.signal, ...started, definition, turn,
      callSeq: event.seq, artifactId: `file:${path}`, bytes, sha256: digest(html) })
  }
  /** Finalize only after actual registry outcome, not arbitrary public tools/result emissions.
   * @param exec - actual registry execution.
   * @param result - final normalized result.
   * @param live - current trusted scope and registration check.
   * @returns opaque current-turn handle or undefined.
   */
  complete(exec: ToolRunContext, result: ToolExecutionResult, live: (pending: Pending) => boolean): string | undefined {
    const pending = this.pending.get(exec)
    this.pending.delete(exec); this.starts.delete(exec)
    if (!pending || result.isError || !this.active(pending, live)) return undefined
    const artifact = record(record(result.meta)?.artifact)
    if (artifact?.id !== pending.artifactId || artifact.mime !== 'text/html' || typeof artifact.data !== 'string'
      || Buffer.byteLength(artifact.data, 'utf8') !== pending.bytes || digest(artifact.data) !== pending.sha256) return undefined
    let receipts = this.receipts.get(pending.agent)
    if (!receipts) { receipts = new Map(); this.receipts.set(pending.agent, receipts) }
    for (const [id, receipt] of receipts) {
      if (!this.scopeCurrent(pending.agent, receipt)) {
        this.purgeQuality(receipt)
        receipts.delete(id)
      }
    }
    if (receipts.size >= MAX_HANDLES) return undefined
    const id = `canvas:${randomUUID()}`
    receipts.set(id, { ...pending, id, state: 'unused' })
    return id
  }
  /**
   * Associate the fixed reminder only with the actual successful native write's
   * receipt and final materialized registry result. Unknown contexts get no mark.
   * @param exec - exact owning execution.
   * @param result - exact finalized result.
   * @param id - receipt minted for this execution.
   * @param live - actual current owner/registry check.
   */
  bindQuality(exec: ToolRunContext, result: ToolExecutionResult, id: string, live: (pending: Pending) => boolean): void {
    const r = exec.agent && this.receipts.get(exec.agent)?.get(id)
    if (!r || result.isError || r.sourceToken !== exec.token || r.sourceCallId !== exec.callId
      || !this.qualityLive(r, live) || !Object.isFrozen(result)) return
    const admitted = (result.additionalContexts ?? []).filter(message => claimQualityReminder(exec, message))
    const message = admitted.length === 1 ? admitted[0] : undefined
    if (message === undefined || !Object.isFrozen(message) || r.quality !== undefined) return
    // Once a verified fixed reminder exists, losing its custody must not grant a
    // receipt merely by dropping the message before the accepted log.
    r.qualityRequired = true
    for (const ref of this.activeQuality) {
      const existing = ref.deref()
      if (existing === undefined) this.activeQuality.delete(ref)
      else if (!this.qualityLive(existing, live)) this.purgeQuality(existing)
    }
    if (this.activeQuality.size >= MAX_QUALITY_CUSTODIES) return
    const ref = new WeakRef(r)
    r.qualityRef = ref
    r.quality = { phase: 'final', finalResult: new WeakRef(result), finalMessage: message }
    this.activeQuality.add(ref)
    this.finalQuality.set(message, ref)
  }

  private qualityLive(r: Receipt, live: (pending: Pending) => boolean): boolean {
    return r.state === 'unused' && this.receipts.get(r.agent)?.get(r.id) === r && this.active(r, live)
  }

  /**
   * Begin exactly one custody transition after the real scheduler committed its
   * source result. A forged result or unrelated context cannot mint a witness.
   * @param exec - exact source execution.
   * @param result - exact finalized registry result.
   * @param event - actual immutable accepted tool/result event.
   * @param message - exact context contained in that result.
   * @param live - actual current owner/registry check.
   * @returns optional one-use transfer to the exact Inbox clone.
   */
  qualityInbox(exec: ToolRunContext, result: ToolExecutionResult, event: SessionEvent<'tool/result'>, message: UserMessage,
    live: (pending: Pending) => boolean): QualityInboxWitness | undefined {
    const r = this.finalQuality.get(message)?.deref()
    this.finalQuality.delete(message)
    if (!r) return
    const q = r.quality
    if (q?.phase !== 'final' || q.finalResult.deref() !== result || q.finalMessage !== message || result.isError
      || exec.agent !== r.agent || exec.token !== r.sourceToken || exec.callId !== r.sourceCallId
      || !this.qualityLive(r, live) || r.session.seq > MAX_CANVAS_RAW_EVENTS
      || r.session.events[event.seq] !== event || event.surfaceOp !== 'append' || event.data.turn !== r.turn
      || record(event.data.message.source)?.kind !== 'tool' || event.data.message.source.callId !== r.sourceCallId
      || event.data.message.content[0].isError !== false || event.sourceEventSeqs?.length !== 1
      || event.sourceEventSeqs[0] !== r.callSeq || event.seq <= r.callSeq) {
      this.purgeQuality(r)
      return
    }
    const call = r.session.events[r.callSeq]
    if (call?.type !== 'tool/call' || call.data.callId !== r.sourceCallId || call.data.name !== 'write'
      || call.data.turn !== r.turn || call.data.step !== event.data.step || r.qualityRef === undefined) {
      this.purgeQuality(r)
      return
    }
    // Release the separate final result (which can contain megabytes of HTML)
    // and final message as soon as the actual committed source has matched.
    r.quality = { phase: 'awaiting-inbox', resultEvent: event }
    return this.makeQualityWitness(r.qualityRef, digest(JSON.stringify(message)), new WeakRef(message), live)
  }

  private makeQualityWitness(ref: WeakRef<Receipt>, messageDigest: string, original: WeakRef<UserMessage>,
    live: (pending: Pending) => boolean): QualityInboxWitness {
    let used = false
    return (accepted) => {
      if (used) return false
      used = true
      const r = ref.deref()
      if (r === undefined) return false
      const q = r.quality
      const inserted = accepted.data.inserted[0]
      if (q?.phase !== 'awaiting-inbox' || !this.qualityLive(r, live) || r.session.seq > MAX_CANVAS_RAW_EVENTS
        || record(accepted)?.type !== 'agent/inbox/spliced' || accepted.data.target !== 'next-step'
        || accepted.data.removedCount !== undefined || accepted.data.inserted.length !== 1
        || accepted.seq <= q.resultEvent.seq || r.session.events[accepted.seq] !== accepted
        || inserted === undefined || !Object.isFrozen(inserted) || inserted === original.deref()
        || digest(JSON.stringify(inserted)) !== messageDigest) {
        this.purgeQuality(r)
        return false
      }
      r.quality = { phase: 'queued', resultEvent: q.resultEvent, queuedMessage: inserted }
      this.queuedQuality.set(inserted, ref)
      return true
    }
  }

  /**
   * Bind the exact once-claimed Inbox identity to its accepted user/message.
   * Scope changes or replacements never obtain an exception.
   * @param agent - live scheduler owner.
   * @param message - exact claimed message, not a clone or duplicate.
   * @param event - exact accepted current user/message.
   * @param turn - current scheduler turn.
   * @param step - current scheduler step.
   * @param signal - active step signal.
   * @param live - actual current owner/registry check.
   */
  commitQuality(agent: Agent, message: UserMessage, event: SessionEvent<'user/message'>, turn: number, step: number, signal: AbortSignal,
    live: (pending: Pending) => boolean): void {
    const r = this.queuedQuality.get(message)?.deref()
    this.queuedQuality.delete(message)
    if (!r) return
    const q = r.quality
    if (q?.phase !== 'queued' || q.queuedMessage !== message
      || agent !== r.agent || agent.session !== r.session || turn !== r.turn || step !== q.resultEvent.data.step + 1
      || signal.aborted || !this.qualityLive(r, live) || r.session.seq > MAX_CANVAS_RAW_EVENTS
      || r.session.events[event.seq] !== event || r.session.seq - 1 !== event.seq || event.seq <= q.resultEvent.seq
      || event.surfaceOp !== 'append' || event.sourceEventSeqs !== undefined
      || !Object.isFrozen(event) || JSON.stringify(event.data) !== JSON.stringify(message)) {
      this.purgeQuality(r)
      return
    }
    r.quality = { phase: 'committed', resultEvent: q.resultEvent, committedEvent: event }
  }
  private active(pending: Pending, live: (pending: Pending) => boolean): boolean {
    return !pending.sourceSignal.aborted && !pending.bodySignal.aborted
      && this.scopeCurrent(pending.agent, pending) && live(pending)
  }
  /** Reserve and consume synchronously before returning the exact private payload to native Canvas.
   * @param exec - actual native Canvas body execution.
   * @param id - opaque receipt handle.
   * @param live - current trusted scope and registration check.
   * @returns exact HTML after validation and one-use consumption.
   */
  consume(exec: ToolRunContext, id: string, live: (pending: Pending) => boolean): string {
    const agent = exec.agent
    const deny = (): never => { throw Error('CANVAS_HTML_RECEIPT_UNVERIFIABLE') }
    if (!agent || !HANDLE.test(id) || exec.signal.aborted || exec.name !== 'phoenix_canvas'
      || exec.parent !== undefined || exec.rootCallId !== exec.callId) return deny()
    const r = this.receipts.get(agent)?.get(id)
    if (!r) return deny()
    if (r.state !== 'unused' || !this.active(r, live)) {
      this.purgeQuality(r)
      return deny()
    }
    r.state = 'reserved'
    try {
      if (r.qualityRequired === true && r.quality?.phase !== 'committed') return deny()
      const target = agent.session.events.findLast(item => item.type === 'tool/call' && item.data.callId === exec.callId)
      const result = agent.session.events.findLast(item => item.type === 'tool/result' && item.data.message.source.callId === r.sourceCallId)
      if (target?.type !== 'tool/call' || result?.type !== 'tool/result') return deny()
      const proof: CanvasNativeWriteProof = Object.freeze({ nativeWrite: true, sourceAborted: false, sourceToken: r.sourceToken,
        agentId: String(agent.id), sessionId: String(r.session.id), turn: r.turn, sourceCallId: String(r.sourceCallId),
        sourceCallSeq: r.callSeq, resultSeq: result.seq, artifactId: r.artifactId, resultSha256: r.sha256, bytes: r.bytes })
      const resolved = resolveCanvasHtmlSource({ source_call_id: proof.sourceCallId, artifact_id: proof.artifactId, purpose: 'mini-app' }, () => ({
        proof, receiptId: id, active: this.active(r, live), aborted: exec.signal.aborted,
        agentId: String(agent.id), sessionId: String(agent.session.id), turn: target.data.turn, firstLiveSeq: agent.session.firstLiveSeq,
        destinationCallId: String(exec.callId), destinationToken: exec.token, destinationSeq: target.seq,
        visibleSeqs: agent.session.surface.nodes, events: agent.session.events,
        ...(r.quality?.phase === 'committed' && r.quality.resultEvent === result
          ? { verifiedMutationEvent: r.quality.committedEvent } : {}),
      }))
      exec.signal.throwIfAborted()
      if (!this.active(r, live)) return deny()
      return resolved.html
    } finally { r.state = 'consumed'; this.purgeQuality(r) }
  }
}
