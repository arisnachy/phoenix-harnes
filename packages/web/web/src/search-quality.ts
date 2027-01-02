/** Bounded discovery-lead triage, never evidence verification. @module */
import type { WebSearchSource } from './types.ts'

const STOP = new Set(('the and for from with into this that what which where how why latest current manual guide '
  + 'de del la las el los una uno un en por para con sin que cual como donde buscar busca mejores mejor ficha tecnica '
  + 'datos informacion sobre noticia noticias find search please').split(' '))

function fold(text: string): string {
  return text.normalize('NFKC').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/gu, '-').replace(/\s+/gu, ' ')
}

function words(text: string): string[] {
  return fold(text).match(/[\p{L}\p{N}]{2,}/gu) ?? []
}

/**
 * A caller-selected search operator is a constraint, not a suggestion.
 * @param query - User/model query.
 * @returns True when unconstrained expansion must be suppressed.
 */
export function hasExplicitSearchOperators(query: string): boolean {
  return /\b(?:site|filetype|inurl|intitle):[^\s]+/iu.test(query)
}

function cleanQuery(query: string): string {
  return query.slice(0, 2048).replace(/\b(?:site|filetype|inurl|intitle):[^\s]+/giu, ' ')
}

/**
 * Recognize explicit definition/expansion requests for short codes. Ordinary
 * words, standalone measurements, and unrelated acronym mentions do not
 * become exact definition lookups.
 * @param query - Original search question.
 * @returns The requested abbreviation without guessing its expansion.
 */
export function definitionSearchCode(query: string): string | undefined {
  const bounded = cleanQuery(query)
  const before = new RegExp(
    '(?:\\b(?:significado|definici[o\\u00f3]n)\\s+(?:de[l]?\\s+)?|\\bqu[e\\u00e9]\\s+significa\\s+|'
    + '\\bwhat\\s+does\\s+|\\bmeaning\\s+of\\s+|\\bdefinition\\s+of\\s+|\\bdefine\\s+)'
    + '(?:(?:la|el|the)\\s+(?:sigla|abreviatura|acronym|abbreviation)\\s+)?'
    + '["\\u201c]?([a-z]{2,10})(?![\\p{L}\\p{N}_-])', 'iu',
  ).exec(bounded)
  const after = new RegExp(
    '(?:^|\\s)["\\u201c]?([a-z]{2,10})["\\u201d]?\\s+'
    + '(?:significado|sigla|abreviatura|meaning|definition|abbreviation|acronym|stands for)\\b', 'iu',
  ).exec(bounded)
  const candidate = before?.[1] ?? after?.[1]
  if (!candidate || STOP.has(candidate.toLowerCase())) return undefined
  return /^[A-Z]{2,10}$/u.test(candidate) || candidate.length <= 3 ? candidate : undefined
}

/** Only metadata with actual definition context can supply a short-code lead. */
function meaningMetadata(source: WebSearchSource, code: string, query: string): boolean {
  const rawMetadata = [source.title?.slice(0, 500), source.snippet?.slice(0, 1500)].join(' ')
  const metadata = fold(rawMetadata)
  if (!matchesLiteral(metadata, code)) return false
  const title = fold(source.title?.slice(0, 500) ?? '')
  if (/^(?:log ?in|sign ?in|sign ?up|iniciar sesion|registrarse|reset password)(?:\b|$)/u.test(title)) return false
  const normalized = fold(cleanQuery(query))
  const codeOffset = normalized.indexOf(code.toLowerCase())
  const context = codeOffset < 0 ? undefined
    : /\b(?:en|in|for)\s+([^?!:;]{2,120})/u.exec(normalized.slice(codeOffset + code.length))?.[1]
  const contextualTerms = context === undefined ? [] : words(context)
    .filter(word => !STOP.has(word) && !['context', 'contexto', 'sentence', 'oracion'].includes(word)).slice(0, 6)
  const metadataWords = new Set(words(metadata))
  if (contextualTerms.length > 0 && contextualTerms.filter(word => metadataWords.has(word)).length < Math.min(2, contextualTerms.length))
    return false
  if (/\b(?:significa(?:do)?|definicion|siglas?|abreviatura|acronimo|meaning|definition|abbreviation|acronym|stands? for)\b/u
    .test(metadata))
    return true
  // Explicit linguistic expansion, not an inferred expansion from the code.
  const relation = new RegExp('(?:^|[^\\p{L}\\p{N}])' + code.toLowerCase()
    + '\\s+(?:refers to|se refiere a|corresponde a|denotes|representa)\\s+\\p{L}', 'u')
  if (relation.test(metadata)) return true
  const properExpansion = new RegExp('(?:^|[^\\p{L}\\p{N}])' + code + '\\s+(?:es|is)\\s+\\p{Lu}[\\p{L}]+', 'u')
  if (properExpansion.test(rawMetadata)) return true
  // The code is bounded ASCII letters, not a regular-expression fragment.
  return new RegExp('(?:^|[^\\p{L}\\p{N}])' + code.toLowerCase() + '\\s*(?:[:=]|\\(\\s*[^)]|\\s+-\\s+)', 'u').test(metadata)
}


/**
 * Extract up to six explicit phrases, model identifiers and versions.
 * Bare dates and standalone numbers are not identifiers.
 * @param query - Search query.
 * @returns Exact anchor strings in encounter order (quoted phrases first).
 */
export function preciseSearchAnchors(query: string): string[] {
  const bounded = cleanQuery(query)
  const definitionCode = definitionSearchCode(query)
  if (definitionCode !== undefined) return [definitionCode]
  const quoted = [...bounded.matchAll(/["\u201c]([^"\u201d\r\n]{3,100})["\u201d]/gu)]
    .map(match => (match[1] as string).trim()).filter(phrase => words(phrase).length > 0)
  const remaining = bounded.replace(/["\u201c][^"\u201d\r\n]{3,100}["\u201d]/gu, ' ')
  const identifiers = (remaining.match(/[\p{L}\p{N}][\p{L}\p{N}._/-]{2,79}/gu) ?? [])
    .map(token => token.replace(/[./_-]+$/gu, ''))
    .filter(token => /\p{L}/u.test(token) && /\p{N}/u.test(token))
    .filter(token => /[./_-]/u.test(token) || /[A-Z]{2,}\d/u.test(token)
      || /^(?:v|rev)\d/iu.test(token) || token.length >= 6)
  const numberedPattern = new RegExp(
    '(?<![\\p{L}\\p{N}])(\\p{L}[\\p{L}-]{2,11})\\s+'
    + '(II|III|IV|VI|VII|VIII|IX|X|\\d{1,6}(?:[.:]\\d{1,6}){0,3})(?![\\p{L}\\p{N}_/-]|[.:]\\d)', 'giu',
  )
  const numbered = [...remaining.matchAll(numberedPattern)]
    .filter((match) => {
      const prefix = fold(match[1] as string)
      const number = match[2] as string
      const quantity = /^(?:precio|price|cost|costo|total|cantidad|amount|count|counts|year|years|anos?|fecha|date|edad|age)$/u
      const descriptor = /^(?:peso|weight|size|tamano|speed|velocidad|frecuencia|frequency)$/u
      const comparison = /^(?:compare|comparar|numbers?|numeros?|sample|muestra)$/u
      if (STOP.has(prefix) || quantity.test(prefix) || descriptor.test(prefix) || comparison.test(prefix)) return false
      // Lowercase short names with structured versions or multi-digit labels
      // can be genuine identifiers; plain one-digit labels need stronger case.
      if (/^\d$/u.test(number) && (match[1] as string) === prefix) return false
      if (/^(?:19|20)\d{2}$/u.test(number) || number === '0' || number === '1') return false
      // A naked measurement following a label is not a product/standard ID.
      const after = remaining.slice((match.index ?? 0) + match[0].length)
      return !/^\s*(?:[kMGT]?Hz|[kMGT]?B|[kMGT]?bps|[kMGT]?W|[kMGT]?V|kg|mg|mm|cm|km|mAh|ms|rpm|fps|°[CF]|%)(?![\p{L}\p{N}])/iu.test(after)
    })
    .map(match => match[0])
  return [...new Set([...quoted, ...identifiers, ...numbered])].slice(0, 6)
}

/**
 * Identify precise technical-document lookups, without inferring a manufacturer
 * or converting general scientific questions into product searches.
 * @param query - Original question.
 * @returns Whether a typed identifier accompanies an explicit technical-document intent.
 */
export function technicalReferenceIntent(query: string): boolean {
  const text = fold(query)
  return preciseSearchAnchors(query).length > 0 && definitionSearchCode(query) === undefined
    && (/\b(?:datasheet|data sheet|ficha tecnica|especificaciones?|specifications?)\b/u.test(text)
      || /\b(?:manual|compatibilidad|compatibility|technical documentation)\b/u.test(text))
}

/**
 * At most two non-redundant fallback queries preserving the requested entity
 * and explicit context. Use only after weak direct discovery or when the
 * research caller deliberately requests broader coverage.
 * @param query - Original search question.
 * @returns Small deterministic reformulations, not sources or claims.
 */
export function searchQueryVariants(query: string): string[] {
  if (hasExplicitSearchOperators(query)) return []
  const code = definitionSearchCode(query)
  const bounded = cleanQuery(query)
  const variants: string[] = []
  if (code !== undefined) {
    const offset = bounded.toLowerCase().indexOf(code.toLowerCase())
    const context = /\b(?:en|in|for)\s+([^?!:;]{2,100})/iu.exec(bounded.slice(offset + code.length))?.[0] ?? ''
    variants.push('"' + code + '" significado abreviatura ' + context,
      '"' + code + '" abbreviation meaning definition ' + context)
  } else if (technicalReferenceIntent(query)) {
    // Keep the original subject and revision in each query; never synthesize
    // a vendor hostname or assume a product matches a technical standard.
    const anchors = preciseSearchAnchors(query).slice(0, 4).map(anchor => '"' + anchor + '"').join(' ')
    variants.push(anchors + ' manufacturer official datasheet', anchors + ' technical specification filetype:pdf')
  }
  const distinct = variants.map(value => value.trim())
    .filter(value => fold(value) !== fold(bounded.trim()) && fold(value) !== fold(query.trim()))
  return [...new Set(distinct)].slice(0, 2)
}


function leadText(source: WebSearchSource): string | undefined {
  try {
    const url = new URL(source.url)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
    let path = url.pathname
    try { path = decodeURIComponent(path) } catch { /* Preserve literal invalid escapes. */ }
    return fold([source.title?.slice(0, 500), source.snippet?.slice(0, 1500), path.slice(0, 1000)].join(' '))
  } catch {
    return undefined
  }
}

function matchesLiteral(text: string, anchor: string): boolean {
  const needle = fold(anchor)
  const structured = !/\s/u.test(needle)
  const numericEnd = /\d$/u.test(needle)
  let offset = text.indexOf(needle)
  // ABC-1 is not ABC-1-X, and version 2.1 is neither 2.10 nor 2.1.1.
  while (offset !== -1) {
    const prior = text.slice(Math.max(0, offset - 1), offset)
    const after = text.slice(offset + needle.length, offset + needle.length + 2)
    const beforeBad = structured ? /[\p{L}\p{N}._-]/u.test(prior) : /[\p{L}\p{N}]/u.test(prior)
    const afterBad = structured || numericEnd ? /^(?:[\p{L}\p{N}_-]|[.:]\d)/u.test(after) : /^[\p{L}\p{N}]/u.test(after)
    const identifierPathSuffix = needle.includes('/') && after.startsWith('/')
    if (!beforeBad && !afterBad && !identifierPathSuffix) return true
    offset = text.indexOf(needle, offset + needle.length)
  }
  return false
}

const ORDINAL = new Map([['ii', '2'], ['iii', '3'], ['iv', '4'], ['vi', '6'], ['vii', '7'], ['viii', '8'], ['ix', '9'], ['x', '10']])

function matchesAnchor(text: string, anchor: string): boolean {
  if (matchesLiteral(text, anchor)) return true
  const named = /^([\p{L}-]{3,})\s+(\S+)$/u.exec(fold(anchor))
  if (!named) return false
  const numeral = named[2] as string
  const alias = ORDINAL.get(numeral) ?? [...ORDINAL].find(([, digit]) => digit === numeral)?.[0]
  const prefix = named[1] as string
  // Named-number URL slugs are discovery metadata, not body verification.
  // The exact terminal boundary still rejects Orion-III for Orion-II.
  return matchesLiteral(text, prefix + '-' + numeral)
    || (alias !== undefined && (matchesLiteral(text, prefix + ' ' + alias)
      || matchesLiteral(text, prefix + '-' + alias)))
}

/**
 * Return matching discovery leads, preserving original source provenance.
 * Multiple distinct entities are OR-ed: independent documents may establish
 * different sides of a comparison. Claims must be bound individually later.
 * @param query - Original search query.
 * @param sources - Untrusted provider results.
 * @returns Matching source objects in original order.
 */
export function selectSearchLeads<T extends WebSearchSource>(query: string, sources: readonly T[]): T[] {
  const anchors = preciseSearchAnchors(query)
  const definitionCode = definitionSearchCode(query)
  const versions = anchors.filter(anchor => /^(?:v|rev)\d/iu.test(anchor))
  const entities = anchors.filter(anchor => !versions.includes(anchor))
  const focus = [...new Set(words(cleanQuery(query)).filter(word => !STOP.has(word) && !/^\d{4}$/u.test(word)))].slice(0, 12)
  return sources.filter((source) => {
    const text = leadText(source)
    if (text === undefined || /captcha|verify you are human|access denied|unusual traffic/iu.test(text)) return false
    if (definitionCode !== undefined) return meaningMetadata(source, definitionCode, query)
    if (anchors.length > 0) return (entities.length === 0 || entities.some(anchor => matchesAnchor(text, anchor)))
      && (versions.length === 0 || versions.some(anchor => matchesAnchor(text, anchor)))
    if (focus.length === 0) return false
    const found = new Set(words(text))
    return focus.filter(term => found.has(term) || (/\p{Script=Han}/u.test(term) && text.includes(term))).length
      >= (focus.length >= 3 ? 2 : 1)
  })
}

/**
 * Return identifiers not covered by any viable lead. For one requested
 * version, each eligible entity lead must carry that version as well.
 * Discovery coverage never verifies relationships or source claims.
 * @param query - Original query.
 * @param sources - Actual candidate metadata.
 * @returns Missing requested anchors in their original order.
 */
export function missingSearchAnchors(query: string, sources: readonly WebSearchSource[]): string[] {
  const anchors = preciseSearchAnchors(query)
  const texts = selectSearchLeads(query, sources).flatMap((source) => {
    const text = leadText(source)
    return text === undefined ? [] : [text]
  })
  return anchors.filter(anchor => !texts.some(text => matchesAnchor(text, anchor)))
}

/**
 * Favor leads that cover still-uncovered identifiers before duplicate hits.
 * Preserve complete original metadata, never combine conflicting descriptions
 * for the same URL. Greedy selection is bounded by the source and anchor caps.
 * @param query - Original search query.
 * @param sources - Actual results from configured routes.
 * @param limit - Maximum returned leads.
 * @returns Distinct leads ordered to maximize discovery coverage.
 */
export function prioritizeSearchLeads<T extends WebSearchSource>(query: string, sources: readonly T[], limit: number): T[] {
  const candidates = selectSearchLeads(query, sources).slice(0, 256)
  const remaining = new Set(preciseSearchAnchors(query))
  const selected: T[] = []
  const seen = new Set<string>()
  while (selected.length < limit && candidates.length > 0) {
    let best = -1
    let bestScore = -1
    for (const [index, source] of candidates.entries()) {
      if (seen.has(source.url)) continue
      const text = leadText(source)
      const score = text === undefined ? 0 : [...remaining].filter(anchor => matchesAnchor(text, anchor)).length
      if (score > bestScore) { best = index; bestScore = score }
    }
    if (best < 0) break
    const next = candidates.splice(best, 1)[0]
    if (next === undefined) break
    selected.push(next)
    seen.add(next.url)
    const text = leadText(next)
    if (text !== undefined) for (const anchor of remaining) if (matchesAnchor(text, anchor)) remaining.delete(anchor)
  }
  return selected
}

/**
 * Determine whether a route has usable discovery coverage for the whole
 * query. Separate documents may cover separate entities; this is not
 * evidence that any relationship between them is true.
 * @param query - Original search query.
 * @param sources - Provider sources.
 * @returns True when all precise anchors are covered or ordinary topic matches.
 */
export function hasSearchLeadQuality(query: string, sources: readonly WebSearchSource[]): boolean {
  return selectSearchLeads(query, sources).length > 0 && missingSearchAnchors(query, sources).length === 0
}

/**
 * Await one search transport while observing late failures after cancellation.
 * @param signal - Governing caller or local deadline.
 * @param work - Cooperative transport callback, invoked only while live.
 * @returns Its fulfilled value or cancellation reason.
 */
export function awaitSearchWork<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort)
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) { abort(); return }
    void Promise.resolve().then(() => {
      signal.throwIfAborted()
      return work()
    }).then((value) => {
      signal.removeEventListener('abort', abort)
      resolve(value)
    }, (error: unknown) => {
      signal.removeEventListener('abort', abort)
      reject(error)
    })
  })
}


interface QueryBatch<T> {
  successes: { index: number; value: T }[]
  failedIndices: number[]
}

/**
 * Isolate independent query failures while parent cancellation wins.
 * @param queries - Bounded, validated list from caller.
 * @param search - Governed search callback using the same parent signal.
 * @param signal - Parent cancellation; never convert to partial success.
 * @param maxWaitMs - Optional local collection budget; preserves already completed queries.
 * @returns Ordered successes and failed query indices.
 */
export async function gatherSearchQueries<T>(
  queries: readonly string[], search: (query: string, signal: AbortSignal) => Promise<T>, signal: AbortSignal, maxWaitMs?: number,
): Promise<QueryBatch<T>> {
  signal.throwIfAborted()
  const deadline = new AbortController()
  const workSignal = AbortSignal.any([signal, deadline.signal])
  const timeoutError = new Error('Search query batch reached its collection budget.')
  const results = await new Promise<PromiseSettledResult<T>[]>((resolve, reject) => {
    const outcomes = new Map<number, PromiseSettledResult<T>>()
    let timer: ReturnType<typeof setTimeout> | undefined
    let finished = false
    const close = () => {
      finished = true
      if (timer !== undefined) clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
    const abort = () => { close(); reject(signal.reason) }
    const finish = () => {
      if (finished) return
      close()
      resolve(queries.map((_query, index) =>
        outcomes.get(index) ?? { status: 'rejected', reason: timeoutError }))
    }
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) { abort(); return }
    if (maxWaitMs !== undefined) timer = setTimeout(() => {
      deadline.abort(timeoutError)
      finish()
    }, maxWaitMs)
    if (queries.length === 0) { finish(); return }
    const store = (index: number, result: PromiseSettledResult<T>) => {
      if (finished) return
      outcomes.set(index, result)
      if (outcomes.size === queries.length) finish()
    }
    queries.forEach((query, index) => {
      void Promise.resolve().then(() => {
        workSignal.throwIfAborted()
        return search(query, workSignal)
      }).then((value) => { store(index, { status: 'fulfilled', value }) },
        (reason: unknown) => { store(index, { status: 'rejected', reason }) })
    })
  })
  signal.throwIfAborted()
  const successes: QueryBatch<T>['successes'] = []
  const failedIndices: number[] = []
  let firstFailure: unknown
  for (const [index, result] of results.entries()) {
    if (result.status === 'fulfilled') successes.push({ index, value: result.value })
    else {
      if (failedIndices.length === 0) firstFailure = result.reason
      failedIndices.push(index)
    }
  }
  if (successes.length === 0) throw firstFailure
  return { successes, failedIndices }
}
