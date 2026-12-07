/** Minimum logical context target, independent of physical allocation. */
export const MIN_LOGICAL_CONTEXT = 65_536

/** Describe the intended logical capacity without advertising unallocated tokens.
 * @param admitted - Current physical request admission.
 * @param ceiling - Optional native or configured physical ceiling.
 * @returns Physical admission and logical target; not a claim that paging is active.
 */
export function describeLocalContextPolicy(admitted: number, ceiling?: number): {
  physicalContextWindow: number; preferredPhysicalContext: number; logicalContextTarget: number; virtualizationRequired: boolean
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
