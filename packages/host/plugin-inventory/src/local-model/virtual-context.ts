/** Minimum logical context target, independent of physical allocation. */
export const MIN_LOGICAL_CONTEXT = 65_536

/** Describe the intended logical capacity without advertising unallocated tokens.
 * @param admitted - Current physical request admission.
 * @param ceiling - Optional native or configured physical ceiling.
 * @returns Physical admission and logical target; not a claim that paging is active.
 */
export function describeLocalContextPolicy(admitted: number, ceiling?: number): {
  physicalContextWindow: number
  preferredPhysicalContext: number
  logicalContextTarget: number
  virtualizationRequired: boolean
} {
  if (!Number.isSafeInteger(admitted) || admitted <= 0) throw new RangeError('Invalid physical context')
  const upper = ceiling !== undefined && Number.isSafeInteger(ceiling) && ceiling > 0 ? ceiling : admitted
  const physicalContextWindow = Math.min(admitted, upper)
  const logicalContextTarget = Math.max(MIN_LOGICAL_CONTEXT, physicalContextWindow)
  return { physicalContextWindow, preferredPhysicalContext: Math.min(upper, logicalContextTarget),
    logicalContextTarget, virtualizationRequired: physicalContextWindow < logicalContextTarget }
}

/** A lossless range in original UTF-16 coordinates. */
export interface ContextPage {
  start: number
  end: number
  tokens: number
}

/** Plan contiguous original-text pages within an already reserved input budget.
 * The caller must provide the route tokenizer (including any page framing).
 * No summaries or excerpts replace original text. This plans pages only; it
 * does not execute inference or establish semantic quality.
 * @param text - Original extracted text.
 * @param budget - Available input tokens after fixed prompt and output reserves.
 * @param countTokens - Exact or conservative token counter for one framed page.
 * @returns Ordered ranges covering every original code unit exactly once.
 */
export function planContextPages(text: string, budget: number, countTokens: (page: string) => number): ContextPage[] {
  if (!Number.isSafeInteger(budget) || budget <= 0) throw new RangeError('Invalid page budget')
  const pages: ContextPage[] = []
  const measure = (start: number, end: number): number => {
    const tokens = countTokens(text.slice(start, end))
    if (!Number.isSafeInteger(tokens) || tokens < 0) throw new RangeError('Invalid token count')
    return tokens
  }
  // Keep surrogate pairs intact; offsets refer to the unmodified original.
  const boundary = (end: number): number => {
    if (end >= text.length) return text.length
    const previous = text.charCodeAt(end - 1)
    const next = text.charCodeAt(end)
    return previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff ? end - 1 : end
  }
  let start = 0
  while (start < text.length) {
    const first = text.codePointAt(start)
    let best = start + (first !== undefined && first > 0xffff ? 2 : 1)
    let tokens = measure(start, best)
    if (tokens > budget) throw new RangeError('Page framing leaves no room for one code point')
    let span = Math.max(2, best - start)
    let upper = text.length
    // Exponential growth avoids repeatedly tokenizing the entire remaining document.
    while (best < text.length) {
      const candidate = boundary(Math.min(text.length, start + span))
      if (candidate > best) {
        const cost = measure(start, candidate)
        if (cost > budget) { upper = candidate; break }
        best = candidate
        tokens = cost
      }
      if (start + span >= text.length) break
      span = Math.min(text.length - start, span * 2)
    }
    let low = best + 1
    let high = upper - 1
    while (low <= high && best < text.length) {
      const mid = low + Math.floor((high - low) / 2)
      const candidate = boundary(mid)
      if (candidate <= best) { low = mid + 1; continue }
      const cost = measure(start, candidate)
      if (cost <= budget) { best = candidate; tokens = cost; low = mid + 1 }
      else high = mid - 1
    }
    pages.push({ start, end: best, tokens })
    start = best
  }
  return pages
}

/** A completed page receipt. Offsets reference the unchanged original. */
export interface VirtualPageReceipt extends ContextPage {
  evidence: string
}

/** The caller owns model admission, actual inference and durable persistence. */
export interface VirtualContextExecution {
  pageBudget: number
  evidenceBudget: number
  countPageTokens: (text: string) => number
  countEvidenceTokens: (text: string) => number
  readPage: (page: ContextPage, text: string, signal?: AbortSignal) => Promise<string>
  reduceEvidence: (evidence: string, signal?: AbortSignal) => Promise<string>
  onPage?: (receipt: VirtualPageReceipt) => Promise<void>
  signal?: AbortSignal
}

/** Sequential exhaustive page processing with bounded, hierarchical evidence reduction.
 * Does not replace the original source or claim that a summary is lossless.
 * A failed, empty or oversized inference aborts instead of reporting full coverage.
 * @param text - Original extracted text.
 * @param execution - Route-owned token counters, inference and optional checkpoint writer.
 * @returns Receipts and bounded evidence for the final model call.
 */
export async function executeVirtualContext(
  text: string, execution: VirtualContextExecution,
): Promise<{ receipts: VirtualPageReceipt[]; evidence: string; coveredCodeUnits: number }> {
  const { signal, evidenceBudget, countEvidenceTokens } = execution
  if (!Number.isSafeInteger(evidenceBudget) || evidenceBudget <= 0) throw new RangeError('Invalid evidence budget')
  const measure = (value: string): number => {
    const count = countEvidenceTokens(value)
    if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('Invalid evidence token count')
    return count
  }
  const check = (value: string): string => {
    if (value.trim().length === 0 || measure(value) > evidenceBudget) throw new Error('Invalid virtual context evidence')
    return value
  }
  signal?.throwIfAborted()
  const pages = planContextPages(text, execution.pageBudget, execution.countPageTokens)
  const receipts: VirtualPageReceipt[] = []
  // Keep evidence bounded at every stage; the original page receipts are
  // separate from the aggregate and may be persisted by the caller.
  let evidence = ''
  for (const page of pages) {
    signal?.throwIfAborted()
    const result = check(await execution.readPage(page, text.slice(page.start, page.end), signal))
    signal?.throwIfAborted()
    const receipt = { ...page, evidence: result }
    await execution.onPage?.(receipt)
    signal?.throwIfAborted()
    receipts.push(receipt)
    const combined = evidence === '' ? result : evidence + '\n\n' + result
    if (measure(combined) <= evidenceBudget) {
      evidence = combined
      continue
    }
    // A reduction receives only a fitting segment, never the oversized pair.
    // Reserve space for both sides and verify actual output rather than
    // assuming a model obeys a request to be concise.
    const pieces = planContextPages(combined, evidenceBudget, measure)
    const reduced: string[] = []
    for (const piece of pieces) {
      signal?.throwIfAborted()
      reduced.push(check(await execution.reduceEvidence(combined.slice(piece.start, piece.end), signal)))
    }
    signal?.throwIfAborted()
    const next = reduced.join('\n\n')
    if (measure(next) > evidenceBudget) throw new Error('Virtual context reduction did not meet the evidence budget')
    evidence = next
  }
  return { receipts, evidence, coveredCodeUnits: receipts.at(-1)?.end ?? 0 }
}
