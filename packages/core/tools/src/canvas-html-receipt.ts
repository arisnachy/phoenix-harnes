/** Pure source admission candidate. No tool registration, filesystem read, HTML execution, or permission grant. */
import { types } from 'node:util'
import { resolveMailAttachments } from './mail-attachment.ts'
import { canvasEventBudget, MAX_CANVAS_RAW_EVENTS } from './canvas-receipt-window.ts'

const MAX_BYTES = 2 * 1024 * 1024
// Total-session raw cap remains intentional: duplicate artifact/call and
// visibility proof currently scans the complete originating log. A future
// indexed exact lookup must preserve those global uniqueness checks; do not
// just pass a truncated tail when this limit is reached.
const IDENTIFIER = /^[a-zA-Z0-9._:-]{1,160}$/u
const SHA = /^[a-f0-9]{64}$/u
const MIME = 'text/html'
type Purpose = 'website' | 'mini-app'

/** Immutable evidence captured by trusted Host code from the actual native write invocation/result.
 * Neither a metadata object nor a symbol supplied by a caller proves authority. No model API receives this type.
 */
export interface CanvasNativeWriteProof {
  readonly sessionId: string
  readonly agentId: string
  readonly turn: number
  readonly sourceCallId: string
  readonly artifactId: string
  readonly sourceCallSeq: number
  readonly resultSeq: number
  readonly sourceToken: symbol
  readonly resultSha256: string
  readonly bytes: number
  readonly nativeWrite: true
  readonly sourceAborted: false
}
/** Trusted live Canvas invocation state, already scoped to the actual calling agent/session.
 * The future Host adapter must independently establish exact native token ownership, current lease and visibility.
 */
export interface CanvasReceiptSnapshot {
  readonly sessionId: string
  readonly agentId: string
  readonly turn: number
  readonly firstLiveSeq: number
  readonly active: boolean
  readonly aborted: boolean
  readonly destinationCallId: string
  readonly destinationToken: symbol
  readonly destinationSeq: number
  readonly receiptId?: string
  readonly proof?: CanvasNativeWriteProof
  /** Exact private committed fixed-quality event, not source metadata or a serialized token. */
  readonly verifiedMutationEvent?: unknown
  readonly events: readonly unknown[]
  readonly visibleSeqs: readonly number[]
}
function fail(): never { throw Error('CANVAS_HTML_RECEIPT_UNVERIFIABLE') }
function record(raw: unknown): Record<string, unknown> | undefined {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined
}
function ownRecord(raw: unknown): Record<string, unknown> {
  const value = record(raw)
  if (!value || types.isProxy(value)) return fail()
  const proto: unknown = Object.getPrototypeOf(value)
  if (proto !== null && proto !== Object.prototype) return fail()
  const descriptors = Object.getOwnPropertyDescriptors(value)
  if (Reflect.ownKeys(descriptors).some(key => typeof key !== 'string' || !Object.hasOwn(descriptors[key] ?? {}, 'value'))) return fail()
  return value
}
function purpose(raw: unknown): Purpose | undefined {
  if (raw === undefined) return undefined
  if (raw === 'website' || raw === 'mini-app') return raw
  return fail()
}
function safeId(v: unknown): v is string { return typeof v === 'string' && IDENTIFIER.test(v) }
function exactTrue(value: unknown): boolean { return value === true }
function exactFalse(value: unknown): boolean { return value === false }
function seq(v: unknown): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 }
function fileIdentity(v: unknown): v is string {
  if (typeof v !== 'string' || !v.startsWith('file:') || v.length > 512 || /[\p{Cc}\p{Cf}]/u.test(v)) return false
  const opaquePath = v.slice(5)
  // Exact resolved local path is used only as an opaque receipt identifier, never opened or interpolated into markup.
  return /^(?:[a-z]:[\\/]|\/)/iu.test(opaquePath) && !opaquePath.split(/[\\/]/u).includes('..') && /\.html?$/iu.test(opaquePath)
}
function validUtf8(html: string): boolean {
  return !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(html) && Buffer.from(html, 'utf8').toString('utf8') === html
}
function candidate(snapshot: CanvasReceiptSnapshot, callId: string, artifactId: string, requestedPurpose: Purpose) {
  const p = snapshot.proof
  if (!exactTrue(snapshot.active) || !exactFalse(snapshot.aborted) || !safeId(snapshot.sessionId) || !safeId(snapshot.agentId)
    || !safeId(snapshot.destinationCallId) || snapshot.destinationCallId === callId || typeof snapshot.destinationToken !== 'symbol'
    || !seq(snapshot.turn) || !seq(snapshot.firstLiveSeq) || !seq(snapshot.destinationSeq) || snapshot.events.length > MAX_CANVAS_RAW_EVENTS
    || !p || !Object.isFrozen(p) || !exactTrue(p.nativeWrite) || !exactFalse(p.sourceAborted)
    || p.sessionId !== snapshot.sessionId || p.agentId !== snapshot.agentId
    || p.turn !== snapshot.turn || p.sourceCallId !== callId || p.artifactId !== artifactId || typeof p.sourceToken !== 'symbol'
    || p.sourceToken === snapshot.destinationToken || !seq(p.sourceCallSeq) || !seq(p.resultSeq) || p.resultSeq <= p.sourceCallSeq
    || p.resultSeq >= snapshot.destinationSeq || !SHA.test(p.resultSha256)
    || !seq(p.bytes) || p.bytes < 1 || p.bytes > MAX_BYTES) return fail()
  const events = snapshot.events.map(record)
  let last = -1
  for (const event of events) {
    if (!seq(event?.seq) || event.seq <= last) return fail()
    last = event.seq
  }
  const start = events.findLastIndex(event => event?.type === 'turn/start'), first = events[start], latest = events.at(-1)
  const current = events.slice(start)
  if (!first || !seq(first.seq) || first.seq < snapshot.firstLiveSeq || first.seq >= p.sourceCallSeq
    || !canvasEventBudget([{ events: current, turn: snapshot.turn }])
    || record(first.data)?.turn !== snapshot.turn || latest?.seq !== snapshot.destinationSeq || latest.type !== 'tool/call'
    || current.some(event => event?.type === 'turn/end' || (event?.type === 'user/message' && seq(event.seq) && event.seq > p.sourceCallSeq
      && event !== snapshot.verifiedMutationEvent))) return fail()
  const calls = events.filter(event => event?.type === 'tool/call' && record(event.data)?.callId === callId)
  const destinations = events.filter(event => event?.type === 'tool/call' && record(event.data)?.callId === snapshot.destinationCallId)
  const source = calls[0], target = destinations[0], sourceData = record(source?.data), targetData = record(target?.data)
  if (calls.length !== 1 || destinations.length !== 1 || source?.seq !== p.sourceCallSeq || sourceData?.name !== 'write'
    || sourceData.turn !== snapshot.turn || target?.seq !== snapshot.destinationSeq || targetData?.name !== 'phoenix_canvas'
    || targetData.turn !== snapshot.turn || !seq(sourceData.step) || !seq(targetData.step)
    || sourceData.step >= targetData.step) return fail()
  if (typeof targetData.arguments !== 'string' || Buffer.byteLength(targetData.arguments, 'utf8') > 4096) return fail()
  const targetArgs = record(JSON.parse(targetData.arguments) as unknown)
  // Match the registry's actual direct call, not an unrelated caller-provided receipt selection.
  if (!targetArgs || Object.hasOwn(targetArgs, 'html') || targetArgs.purpose !== requestedPurpose) return fail()
  if (snapshot.receiptId !== undefined) {
    if (targetArgs.receipt_id !== snapshot.receiptId || Object.hasOwn(targetArgs, 'source_call_id') || Object.hasOwn(targetArgs, 'artifact_id')) return fail()
  } else if (targetArgs.source_call_id !== callId || targetArgs.artifact_id !== artifactId) return fail()
  const results = events.filter(event => event?.type === 'tool/result' && record(record(record(event.data)?.message)?.source)?.callId === callId)
  const result = results[0], resultData = record(result?.data), artifact = record(record(resultData?.meta)?.artifact)
  if (results.length !== 1 || result?.seq !== p.resultSeq || resultData?.turn !== snapshot.turn || resultData.step !== sourceData.step
    || artifact?.id !== artifactId || artifact.mime !== MIME || typeof artifact.data !== 'string' || artifact.data.length > MAX_BYTES
    || !artifact.data.trim() || Buffer.byteLength(artifact.data, 'utf8') !== p.bytes || !validUtf8(artifact.data)) return fail()
  // Reuse existing native result, sourceEventSeqs, surface visibility, MIME/title and colliding artifact-id validation.
  let attachment
  try { [attachment] = resolveMailAttachments([artifactId], snapshot.events, snapshot.visibleSeqs) } catch { return fail() }
  if (!attachment || attachment.mime !== MIME || attachment.bytes !== p.bytes || attachment.sha256 !== p.resultSha256) return fail()
  return { proof: p, destinationToken: snapshot.destinationToken, destinationCallId: snapshot.destinationCallId,
    html: attachment.data, bytes: attachment.bytes, sha256: attachment.sha256 }
}

/** Resolve exactly one inline HTML source or an explicitly selected, native, current write receipt.
 * @param raw - Only Canvas source fields (`html`, `source_call_id`, `artifact_id`, `purpose`); no raw path or callback.
 * @param readTrusted - Host-only current invocation and source proof reader; required for receipt mode.
 * @returns Private HTML payload for the existing sandbox, never a public receipt, proof of authorship, or execution permission.
 */
export function resolveCanvasHtmlSource(raw: unknown, readTrusted?: () => CanvasReceiptSnapshot) {
  const input = ownRecord(raw)
  if (Object.keys(input).some(key => !['html', 'source_call_id', 'artifact_id', 'purpose'].includes(key))) return fail()
  const requestedPurpose = Object.hasOwn(input, 'purpose') ? purpose(input.purpose) : undefined
  if (Object.hasOwn(input, 'html')) {
    if (Object.hasOwn(input, 'source_call_id') || Object.hasOwn(input, 'artifact_id') || typeof input.html !== 'string' || !input.html.trim()) return fail()
    // Existing inline Canvas contract stays unchanged; no receipt provenance is asserted.
    return Object.freeze({ kind: 'inline' as const, html: input.html, ...(requestedPurpose === undefined ? {} : { purpose: requestedPurpose }),
      authorityGranted: false as const, effectsExecuted: 0 as const })
  }
  if (!Object.hasOwn(input, 'source_call_id') || !Object.hasOwn(input, 'artifact_id') || !safeId(input.source_call_id)
    || !fileIdentity(input.artifact_id) || requestedPurpose === undefined || readTrusted === undefined) return fail()
  try {
    const first = candidate(readTrusted(), input.source_call_id, input.artifact_id, requestedPurpose)
    const again = candidate(readTrusted(), input.source_call_id, input.artifact_id, requestedPurpose)
    if (first.proof !== again.proof || first.destinationToken !== again.destinationToken
      || first.destinationCallId !== again.destinationCallId
      || first.sha256 !== again.sha256 || first.html !== again.html) return fail()
    return Object.freeze({ kind: 'receipt' as const, html: first.html, purpose: requestedPurpose, bytes: first.bytes, sha256: first.sha256,
      authorityGranted: false as const, effectsExecuted: 0 as const })
  } catch { return fail() }
}
