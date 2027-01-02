import { createHash, randomUUID } from 'node:crypto'
import type { Agent } from '@phoenix-ai/dsh-agent'
import { scopeChainOf, type ScopeKey } from '@phoenix-ai/dsh-scope'
import type { ToolDefinition, ToolExecutionResult, ToolRunContext } from './index.ts'
import { resolveCanvasHtmlSource, type CanvasNativeWriteProof } from './canvas-html-receipt.ts'

const MAX_BYTES = 2 * 1024 * 1024
const MAX_HANDLES = 16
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
interface Receipt extends Pending { readonly id: string; state: 'unused' | 'reserved' | 'consumed' }

/** Private process-local capability admission. No authority independent of actual registry and turn checks. */
export class CanvasReceiptAuthority {
  private readonly pending = new WeakMap<ToolRunContext, Pending>()
  private receipts = new WeakMap<object, Map<string, Receipt>>()
  private readonly epochs = new WeakMap<object, number>()
  private globalEpoch = 0
  private readonly starts = new WeakMap<ToolRunContext, ScopeGeneration>()
  /** Invalidate all outstanding handles on human steering, idle or disposal.
   * @param scope - exact live runtime scope, undefined for a relevant global mutation.
   */
  clear(scope: object | undefined): void {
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
    for (const [id, receipt] of receipts) if (!this.scopeCurrent(pending.agent, receipt)) receipts.delete(id)
    if (receipts.size >= MAX_HANDLES) return undefined
    const id = `canvas:${randomUUID()}`
    receipts.set(id, { ...pending, id, state: 'unused' })
    return id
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
    if (!r || r.state !== 'unused' || !this.active(r, live)) return deny()
    r.state = 'reserved'
    try {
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
      }))
      exec.signal.throwIfAborted()
      if (!this.active(r, live)) return deny()
      return resolved.html
    } finally { r.state = 'consumed' }
  }
}
