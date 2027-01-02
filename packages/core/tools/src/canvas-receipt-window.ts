/** Bounded Canvas history helpers; representation only, never receipt authority. */

/** Hard upper limit on raw logical events inspected by this native receipt path. */
export const MAX_CANVAS_RAW_EVENTS = 8192
const MAX_SEMANTIC_EVENTS = 256

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
function natural(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
// Same exact own-key whitelist as Session's stored delta codec (chunk-rows.ts).
// Optional public-summary/redactedActivity and any future variants count as
// semantic, not exempt; no generic assistant/chunk wildcard.
function exactKeys(value: object, keys: readonly string[]): boolean {
  return Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}
function sameTurnDelta(value: unknown, turn: number | undefined): boolean {
  const event = record(value)
  if (turn === undefined || event?.type !== 'assistant/chunk' || !exactKeys(event, ['type', 'seq', 'time', 'data'])
    || !natural(event.seq) || typeof event.time !== 'number' || !Number.isSafeInteger(event.time)) return false
  const data = record(event.data), chunk = record(data?.chunk)
  if (!data || !exactKeys(data, ['turn', 'step', 'chunk']) || data.turn !== turn
    || !natural(data.step) || data.step < 1 || !natural(chunk?.index)) return false
  if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta')
    return exactKeys(chunk, ['type', 'index', 'text']) && typeof chunk.text === 'string'
  if (chunk.type !== 'tool-call-delta' || typeof chunk.id !== 'string' || chunk.id.length === 0 || typeof chunk.argumentsDelta !== 'string')
    return false
  return exactKeys(chunk, ['type', 'index', 'id', 'argumentsDelta'])
    || (exactKeys(chunk, ['type', 'index', 'id', 'name', 'argumentsDelta']) && typeof chunk.name === 'string')
}

/** One exact temporal segment; between-turn events have no delta exemption. */
export interface CanvasEventSegment {
  readonly events: readonly unknown[]
  readonly turn?: number
}

/** Bound semantic work without counting per-token deltas as distinct actions.
 * All raw events still participate in the caller's ordered, turn, visibility and causal checks.
 * Only recognized exact same-segment deltas are exempt; everything else counts.
 * @param segments - Exact bounded contiguous native event spans, already split at real turn boundaries.
 * @returns Whether both aggregate raw and semantic event bounds hold.
 */
export function canvasEventBudget(segments: readonly CanvasEventSegment[]): boolean {
  if (segments.length < 1 || segments.length > 3) return false
  let raw = 0, count = 0
  for (const segment of segments) {
    raw += segment.events.length
    if (raw > MAX_CANVAS_RAW_EVENTS || (segment.turn !== undefined && !natural(segment.turn))) return false
    for (const event of segment.events) if (!sameTurnDelta(event, segment.turn) && ++count > MAX_SEMANTIC_EVENTS) return false
  }
  return true
}
/** Exact native message for a freshly minted current-turn handle.
 * @param receipt - Opaque handle minted by the private registry.
 * @returns Instruction with all required Canvas arguments; no HTML repetition.
 */
export function canvasReceiptGuidance(receipt: string): string {
  return `Canvas receipt: ${receipt}. Call phoenix_canvas with title (short descriptive title), receipt_id and purpose=mini-app`
    + ' to display this exact HTML in the current turn. Do not regenerate it.'
}

/** Recognize only the current exact instruction or the previous exact persisted one.
 * @param text - Text of the nested native write result marker.
 * @param receipt - Exact receipt selected by the successful Canvas call.
 * @returns Exact textual match, not a grant or a substitute for causal checks.
 */
export function isCanvasReceiptGuidance(text: unknown, receipt: string): boolean {
  return text === canvasReceiptGuidance(receipt)
    || text === `Canvas receipt: ${receipt}. Use receipt_id with purpose=mini-app`
      + ' to display this exact HTML in the current turn. Do not regenerate it.'
}
