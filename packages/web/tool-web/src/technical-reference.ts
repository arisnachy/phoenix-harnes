/** Bounded primary-publisher discovery, not manufacturer or document verification. */
import type { Context } from '@phoenix-ai/cordis'
import { parseNaturalTechnicalDocument, parseFrontTechnicalDocument, type FrontTechnicalDocument } from '@phoenix-ai/dsh-tools'
import { awaitSearchWork, filterSearchConstraints, gatherSearchQueries, hasExplicitSearchOperators,
  preciseSearchAnchors, selectSearchLeads, technicalReferenceIntent, candidateUrl, type WebSearchSource, type WebFetchResult,
  type ManufacturerLookupOutcome,
} from '@phoenix-ai/dsh-web'
import { isBlockedResearchBody, normalizeResearchText, readableResearchExcerpt } from './research-relevance.ts'

interface TechnicalIntent {
  readonly manufacturer: string
  readonly model: string
  readonly family?: string
  readonly topic: string
}

/** Exact candidate identity carried from one scoped discovery lead to the original-source reader. */
export interface TechnicalReadIdentity {
  readonly model: string
  readonly family?: string
  /** Only the bounded front-request topic, not arbitrary source/model text. */
  readonly frontTopic?: string
}

interface TechnicalLead {
  readonly source: WebSearchSource
  readonly discoveryOnly: boolean
  readonly identity?: TechnicalReadIdentity
  readonly detail?: string
}

/** The extra route reports search metadata, never a verified specification. */
export interface TechnicalReferenceDiscovery {
  readonly leads: readonly TechnicalLead[]
  readonly queries: readonly string[]
  readonly failedQueries: readonly string[]
  readonly note: string
}

/** A deliberately narrow direct request: named candidate manufacturer + exact part + document intent. */
function technicalIntent(question: string): TechnicalIntent | undefined {
  if (question.length > 200 || hasExplicitSearchOperators(question) || !technicalReferenceIntent(question)) return undefined
  const anchors = preciseSearchAnchors(question)
  if (anchors.length !== 1) return undefined
  const model = anchors[0]
  if (model === undefined || !/^[A-Z0-9][A-Z0-9_-]{5,79}$/iu.test(model) || !/[A-Z]/iu.test(model) || !/\d/u.test(model))
    return undefined
  const offset = question.indexOf(model)
  if (offset < 1) return undefined
  const suffix = normalizeResearchText(question.slice(offset + model.length))
  const documentTopic = new RegExp('^(?:official\\s+)?(?:datasheet|data sheet|ficha tecnica|especificaciones tecnicas|'
    + 'technical specifications?|manual)(?:\\s+oficial)?$', 'u')
  if (!documentTopic.test(suffix)) return undefined
  const manufacturer = question.slice(0, offset).trim().replace(/^(?:(?:find|search|lookup|busca|buscar|dame)\s+)?(?:manufacturer|fabricante|brand|marca)\s*:\s*/iu, '')
    .replace(/^(?:find|lookup|busca|buscar|dame)\s+/iu, '').replace(/^"([^"\r\n]{1,60})"$/u, '$1').trim()
  if (manufacturer.length < 2 || manufacturer.length > 60 || !/^[\p{L}\p{N}][\p{L}\p{N} .&-]*$/u.test(manufacturer)
    || manufacturer.split(/\s+/u).length > 5
    || /\b(?:and|or|y|o|with|con|not|no|sin|except|pero|but|then|luego|vuelos|flights|compare|compara)\b/iu.test(manufacturer)
    || /\b(?:manual|datasheet|ficha|tecnica|for|para|info|information|latest|model|modelo|sku|version|revision)\b/iu.test(manufacturer))
    return undefined
  const family = /^([A-Z0-9][A-Z0-9_-]{5,60})-([A-Z0-9]{2,6})$/iu.exec(model)?.[1]
  return { manufacturer, model, ...(family === undefined ? {} : { family }), topic: suffix }
}

// Conservative structural tokenizer: quoted attributes never become markup.
const inertTags = new Set(['script', 'style', 'template', 'noscript', 'textarea', 'xmp', 'iframe', 'noembed',
  'noframes', 'select', 'svg', 'math', 'object', 'dialog'])
const rawTags = new Set(['script', 'style', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'title'])
const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])

/** Bounded structural public markup, not a CSS/JavaScript rendering engine. Fail closed on malformed nesting.
 * @param content - Governed fetched HTML snapshot.
 * @param requireStaticVisibility - Reject markup that needs visual rendering to establish visibility.
 * @returns Admissible structural text, or undefined when not established.
 */
export function publicMarkup(content: string, requireStaticVisibility = false): string | undefined {
  if (content.length > 100_000) return undefined
  const stack: { name: string; hidden: boolean }[] = []
  const out: string[] = []
  let offset = 0
  let tokens = 0
  const hidden = (): boolean => stack.at(-1)?.hidden === true
  while (offset < content.length) {
    if (++tokens > 20_000 || stack.length > 128) return undefined
    const tail = content.slice(offset)
    if (!tail.startsWith('<')) {
      const next = tail.indexOf('<')
      const text = next < 0 ? tail : tail.slice(0, next)
      if (!hidden()) out.push(text)
      offset += text.length
      continue
    }
    const comment = /^<!--[\s\S]*?-->/u.exec(tail)?.[0]
    if (comment !== undefined) { offset += comment.length; continue }
    const doctype = /^<!doctype\s+html\s*>/iu.exec(tail)?.[0]
    if (doctype !== undefined) { offset += doctype.length; continue }
    const close = /^<\/([a-z][a-z0-9:-]*)\s*>/iu.exec(tail)
    if (close !== null && close[1] !== undefined) {
      const name = close[1].toLowerCase()
      const node = stack.pop()
      if (node?.name !== name) return undefined
      if (!node.hidden) out.push('</' + name + '>')
      offset += close[0].length
      continue
    }
    const open = /^<([a-z][a-z0-9:-]*)(\s(?:[^<>'"]|"[^"]*"|'[^']*')*)?(\/?)>/iu.exec(tail.slice(0, 8192))
    if (open === null || open[1] === undefined || open[0].length > 8192) return undefined
    const name = open[1].toLowerCase()
    const attributes = open[2] ?? ''
    // No CSS engine is present. Potential stylesheet directives prevent linking
    // a new origin or treating a document as readable technical evidence.
    if (requireStaticVisibility && (name === 'style' || name === 'link')) return undefined
    if (name === 'plaintext' || (name === 'title' && stack.at(-1)?.name !== 'head')
      || (name === 'body' && stack.length > 0 && (stack.length !== 1 || stack[0]?.name !== 'html'))) return undefined
    const attr = /\s+([a-z_:][a-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/giyu
    let attrOffset = 0
    let masked = hidden() || inertTags.has(name)
    const seen = new Set<string>()
    while (attributes.slice(attrOffset).trim() !== '') {
      attr.lastIndex = attrOffset
      const entry = attr.exec(attributes)
      if (entry === null || entry[1] === undefined) return undefined
      attrOffset = attr.lastIndex
      const key = entry[1].toLowerCase()
      const val = entry[2] ?? entry[3] ?? entry[4]
      if (requireStaticVisibility && key === 'style') return undefined
      if (seen.has(key)) return undefined
      seen.add(key)
      if (key === 'hidden' || key === 'inert' || (key === 'aria-hidden' && val?.trim().toLowerCase() === 'true')
        || (key === 'aria-hidden' && val?.includes('&') === true)
        || (key === 'class' && val !== undefined && /(?:^|\s)(?:hidden|invisible|d-none|sr-only)(?:\s|$)/iu.test(val))
        || (key === 'style' && val !== undefined && /(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0(?:[;!\s]|$)|[&\\]|\/\*)/iu.test(val))) masked = true
    }
    if (name === 'details' && !seen.has('open')) masked = true
    offset += open[0].length
    if (rawTags.has(name)) {
      const closing = new RegExp('</' + name + '\\s*>', 'iu').exec(content.slice(offset))
      if (closing === null) return undefined
      if (name === 'title' && !masked) {
        const title = content.slice(offset, offset + closing.index)
        if (title.includes('<')) return undefined
        out.push('<title>' + title + '</title>')
      }
      offset += closing.index + closing[0].length
      continue
    }
    if (!masked) {
      const href = name === 'a' ? literalAnchorHref(attributes) : undefined
      const safeHref = href !== undefined && !/["<>&]/u.test(href) ? ' href="' + href + '"' : ''
      out.push('<' + name + safeHref + '>')
    }
    if (!voidTags.has(name)) {
      // HTML does not self-close ordinary non-void elements. Reject ambiguity.
      if (open[3] === '/') return undefined
      stack.push({ name, hidden: masked })
    }
  }
  if (stack.length !== 0) return undefined
  const markup = out.join('')
  // Only one structural body and title; reject ambiguous document roots.
  if ([...markup.matchAll(/<body>/giu)].length !== 1 || [...markup.matchAll(/<title>/giu)].length > 1) return undefined
  return markup
}

/** Parse a bounded ordinary attribute list; data-href or an event string is not href. */
function literalAnchorHref(attributes: string): string | undefined {
  const pattern = /\s+([a-z_:][a-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/giyu
  const seen = new Set<string>()
  let offset = 0
  let href: string | undefined
  while (offset < attributes.length && attributes.slice(offset).trim() !== '') {
    pattern.lastIndex = offset
    const match = pattern.exec(attributes)
    if (match === null || match[1] === undefined) return undefined
    offset = pattern.lastIndex
    const name = match[1].toLowerCase()
    const value = match[2] ?? match[3] ?? match[4]
    if (seen.has(name) || name === 'hidden' || (name === 'aria-hidden' && value?.toLowerCase() === 'true')) return undefined
    seen.add(name)
    if (name === 'style' && value !== undefined && /(?:display\s*:\s*none|visibility\s*:\s*hidden)/iu.test(value)) return undefined
    if (name === 'href') href = match[2] ?? match[3]
  }
  return href
}

function publisherCorroborates(response: WebFetchResult, candidate: URL, manufacturer: string, catalog = false): boolean {
  if (response.statusCode !== 200 || response.body.kind !== 'html' || response.truncated
    || isBlockedResearchBody(response.body.content)) return false
  let final: URL
  try { final = new URL(response.url) } catch { return false }
  if (final.origin !== candidate.origin) return false
  const html = publicMarkup(response.body.content)
  if (html === undefined) return false
  const title = normalizeResearchText(/<title\b[^>]*>([\s\S]{1,300}?)<\/title>/iu.exec(html)?.[1] ?? '')
  const body = /<body\b[^>]*>([\s\S]*?)<\/body>/iu.exec(html)?.[1] ?? ''
  const visible = normalizeResearchText(readableResearchExcerpt(body, 'html', 20_000))
  const name = normalizeResearchText(manufacturer)
  const titleMatches = catalog ? (' ' + title + ' ').includes(' ' + name + ' ')
    : title === name || title.startsWith(name + ' ')
  return titleMatches && (' ' + visible + ' ').includes(' ' + name + ' ')
    && (!catalog || /\b(?:products?|catalog|technical|support|datasheets?|documentation|productos|catalogo|recursos|tecnicas?)\b/u
      .test(title + ' ' + visible))
}

/**
 * Without a public-suffix dependency, use a narrow brand-domain boundary only:
 * <literal brand>.com/.net/.org, or www thereof. Never infer sibling scope
 * from an arbitrary multi-label or shared-hosting name. A link must be present
 * in the corroborated publisher page and the target itself is read separately.
 */
function publishedCatalog(response: WebFetchResult, publisher: URL, manufacturer: string): URL | undefined {
  const brand = normalizeResearchText(manufacturer).replace(/[^a-z0-9]/gu, '')
  const domain = publisher.hostname.replace(/^www\./u, '')
  if (brand.length < 3 || !['.com', '.net', '.org'].some(tld => domain === brand + tld)) return undefined
  const html = publicMarkup(response.body.content, true)
  if (html === undefined) return undefined
  const body = /<body\b[^>]*>([\s\S]*?)<\/body>/iu.exec(html)?.[1]
  if (body === undefined) return undefined
  const links = new Map<string, URL>()
  const anchors = /<a\b([^<>]{1,1000})>([\s\S]{1,250}?)<\/a\s*>/giu
  let count = 0
  for (const match of body.matchAll(anchors)) {
    if (++count > 128) return undefined
    const href = literalAnchorHref(match[1] ?? '')
    if (href === undefined) continue
    const label = normalizeResearchText(readableResearchExcerpt(match[2] ?? '', 'html', 160))
    const technicalLabel = /\b(?:technical resources?|product catalog(?:ue)?|datasheets?|data sheets?|products?|support|documentation)\b/u
      .test(label) || /\b(?:recursos tecnicos|catalogo|productos|soporte)\b/u.test(label)
    if (!technicalLabel) continue
    const target = candidateUrl(href)
    if (target === undefined || target.origin === publisher.origin || !target.hostname.endsWith('.' + domain)) continue
    if (!links.has(target.origin)) links.set(target.origin, target)
    if (links.size > 1) return undefined
  }
  return links.size === 1 ? [...links.values()][0] : undefined
}

function scopedHost(source: WebSearchSource, host: string): boolean {
  try {
    const url = new URL(source.url)
    return url.protocol === 'https:' && url.hostname === host && !url.username && !url.password && !url.port
  } catch { return false }
}

/**
 * Literal term in the bounded human-facing title/snippet, never the URL slug.
 * @param source - One actual discovery result.
 * @param term - Full model or preserved product-family label.
 * @returns Whether a full term occurs with separate identifier boundaries.
 */
function literalTechnicalMetadata(source: WebSearchSource, term: string): boolean {
  return [source.title === undefined ? undefined : boundedTechnicalSlice(source.title, 0, 500),
    source.snippet === undefined ? undefined : boundedTechnicalSlice(source.snippet, 0, 1500)]
    .some(value => value !== undefined && literalTechnicalTerm(value, term))
}

/**
 * Preserve real whitespace boundaries when slicing technical evidence. A cut
 * through a token loses that entire partial token, not just the unseen suffix.
 * Access to the adjacent original UTF-16 units is constant; scanning is bounded
 * to the requested slice, never the full metadata/attachment beyond the cap.
 * @param text - Full already-received source string.
 * @param start - Bounded start offset.
 * @param maxChars - Maximum raw excerpt size.
 * @returns A bounded literal slice without partial tokens at artificial edges.
 */
export function boundedTechnicalSlice(text: string, start: number, maxChars: number): string {
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(maxChars)
    || maxChars <= 0 || maxChars > 48_000 || start >= text.length) return ''
  const end = Math.min(text.length, start + maxChars)
  const segment = text.slice(start, end)
  let left = 0
  let right = segment.length
  const space = (character: string): boolean => /\s/u.test(character)
  if (start > 0 && !space(text.charAt(start - 1)) && !space(text.charAt(start))) {
    left = segment.search(/\s/u)
    if (left < 0) return ''
  }
  if (end < text.length && !space(text.charAt(end - 1)) && !space(text.charAt(end))) {
    while (right > left && !space(segment.charAt(right - 1))) right--
  }
  return segment.slice(left, right)
}

function literalTechnicalTerm(text: string, term: string): boolean {
  const normalize = (value: string): string => value.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase()
  const needle = normalize(term)
  if (needle.length < 2 || needle.length > 80) return false
  const escaped = needle.replace(/[.*+?$^{}()|[\]\\]/gu, '\\$&')
  // Dot/slash adjoining an identifier component extends the identifier; a
  // sentence-ending dot followed by whitespace does not. Check both sides.
  const before = '(?<![\\p{L}\\p{N}_-])(?<![\\p{L}\\p{N}][./])'
  const after = '(?![\\p{L}\\p{N}_-]|[./][\\p{L}\\p{N}])'
  const pattern = new RegExp(before + escaped + after, 'u')
  return pattern.test(normalize(text))
}

// Each requested specification facet must be present in the actual complete
// visible source and its chosen excerpt. Generic "technical specifications",
// packaging and warranty prose never establish an unrelated requested topic.
const frontTopicFacets: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/\b(?:memory|memoria|ram)\b/u, /\b(?:memory|memoria|ram)\b/u],
  [/\bddr2\b/u, /\bddr2\b/u], [/\bddr3\b/u, /\bddr3\b/u],
  [/\bddr4\b/u, /\bddr4\b/u], [/\bddr5\b/u, /\bddr5\b/u],
  [/\becc\b/u, /\b(?:ecc|error correct(?:ing|ion) code|codigo de correccion de errores)\b/u],
  [/\b(?:capacity|capacidad|max(?:imum)? memory|memory(?: ddr[2345])? max(?:imum)?|memoria(?: ddr[2345])? maxima)\b/u,
    /\b(?:capacity|capacidad|max(?:imum)? memory|memory size|memoria maxima|tamano de memoria)\b/u],
  [/\b(?:speed(?:s)?|velocidad(?:es)?|frequency|frecuencia)\b/u,
    /\b(?:speed(?:s)?|velocidad(?:es)?|frequency|frecuencia|mhz|ghz|mt s)\b/u],
  [/\b(?:channels|canales)\b/u, /\b(?:channels?|canales?|canal)\b/u],
  [/\b(?:power|potencia|consumption|consumo)\b/u, /\b(?:power|potencia|consumption|consumo|tdp)\b/u],
  [/\b(?:voltage|voltaje)\b/u, /\b(?:voltage|voltaje|tension electrica)\b/u],
  [/\b(?:temperature|temperatura)\b/u, /\b(?:temperature|temperatura)\b/u],
  [/\b(?:dimensions|dimensiones)\b/u, /\b(?:dimensions?|dimensiones?|width|height|depth|ancho|alto|profundidad)\b/u],
  [/\b(?:interfaces?|interfaz)\b/u, /\b(?:interfaces?|interfaz)\b/u],
]
function hasFrontTechnicalTopic(topic: string, content: string): boolean {
  const requested = normalizeResearchText(topic)
  const visible = normalizeResearchText(content)
  const required = frontTopicFacets.filter(([intent]) => intent.test(requested))
  return required.length > 0 && required.every(([, evidence]) => evidence.test(visible))
}

/** Require the actual readable source excerpt to carry both exact identity terms and any bounded front topic.
 * @param content - Already governed visible text, never URL/title metadata.
 * @param identity - Exact model and optional narrowed family from discovery.
 * @returns Whether both required literal terms occur with full boundaries.
 */
export function hasTechnicalReadIdentity(content: string, identity: TechnicalReadIdentity): boolean {
  return literalTechnicalTerm(content, identity.model)
    && (identity.family === undefined || literalTechnicalTerm(content, identity.family))
    && (identity.frontTopic === undefined || hasFrontTechnicalTopic(identity.frontTopic, content))
}

function pdfCandidate(source: WebSearchSource): boolean {
  try { return /\.pdf$/iu.test(decodeURIComponent(new URL(source.url).pathname)) }
  catch { return true }
}

/** Exact front identity query with the user's literal topic and optional exact publisher scope.
 * @param front - Bounded parsed front specification request.
 * @param documentaryTerms - Host-selected fixed document-discovery phrase.
 * @returns No guessed URL or publisher; explicit site is literal from the request.
 */
export function frontTechnicalQuery(front: FrontTechnicalDocument, documentaryTerms: 'technical specifications' | 'official datasheet'): string {
  // One topical query and one concise document query retain the same identity.
  // Do not require every incidental specification word as a search anchor.
  const topic = documentaryTerms === 'technical specifications' ? front.topic + ' ' : ''
  return '"' + front.namedSubject + '" "' + front.model + '" ' + topic + documentaryTerms
    + (front.publisherHost === undefined ? '' : ' site:' + front.publisherHost)
}

/** Literal exact model and named product in discovery metadata; host constraint is not proof of authorship.
 * @param front - Parsed current request.
 * @param source - Governed discovery result.
 * @returns Admitted lead only, not verified evidence.
 */
export function frontTechnicalLead(front: FrontTechnicalDocument, source: WebSearchSource): boolean {
  return candidateUrl(source.url) !== undefined
    && (front.publisherHost === undefined || scopedHost(source, front.publisherHost))
    && literalTechnicalMetadata(source, front.model) && literalTechnicalMetadata(source, front.namedSubject)
}

/**
 * Run only as a fallback under the existing investigation fetch/search authority.
 * @param ctx - Governed HTTP and search seam; no raw network or browser privileges.
 * @param question - Original request with explicit candidate manufacturer and exact part.
 * @param signal - Investigation deadline and parent cancellation.
 * @returns Bounded leads and uncertainty, or undefined when the narrow intent is absent.
 */
export async function discoverTechnicalReference(ctx: Pick<Context, 'web'>, question: string,
  signal: AbortSignal): Promise<TechnicalReferenceDiscovery | undefined> {
  const front = parseFrontTechnicalDocument(question)
  // The user supplied an exact host. Never discover a different publisher or
  // relax that scope after a failed literal search.
  if (front?.publisherHost !== undefined) return undefined
  const legacy = front === undefined ? technicalIntent(question) : undefined
  const natural = parseNaturalTechnicalDocument(question)
  const intent: TechnicalIntent | undefined = legacy ?? (natural === undefined ? undefined : {
    manufacturer: natural.namedSubject, model: natural.model, topic: 'technical specifications',
  })
  if (intent === undefined) return undefined
  signal.throwIfAborted()
  const end = performance.now() + 6_000
  const result = (note: string, leads: TechnicalLead[] = [], queries: string[] = [],
    failedQueries: string[] = []): TechnicalReferenceDiscovery =>
    ({ note, leads, queries, failedQueries })
  const remaining = (): number => Math.floor(end - performance.now())
  const fetch = async (url: string, maxMs = 1500): Promise<WebFetchResult | undefined> => {
    const time = Math.min(maxMs, remaining())
    if (time <= 0) return undefined
    const local = AbortSignal.any([signal, AbortSignal.timeout(time)])
    try { return await awaitSearchWork(local, () => ctx.web.fetch({ url }, local)) }
    catch { signal.throwIfAborted(); return undefined }
  }
  // Official structured provider; never retry a crawler robots denial.
  const lookupMs = Math.min(3000, remaining())
  let manufacturer = intent.manufacturer
  let productFamily: string | undefined
  let outcome: ManufacturerLookupOutcome = { kind: 'unavailable' }
  try {
    if (lookupMs > 0) {
      const local = AbortSignal.any([signal, AbortSignal.timeout(lookupMs)])
      const request = { manufacturer, collectionBudgetMs: lookupMs }
      const allowShorter = natural !== undefined && natural.namedSubject === manufacturer
      if (typeof ctx.web.resolveManufacturer === 'function') {
        const resolution = await awaitSearchWork(local, () => ctx.web.resolveManufacturer(request, allowShorter, local))
        if (resolution.queriedName === manufacturer) outcome = resolution.outcome
        else {
          const parts = manufacturer.split(/\s+/u)
          const prefix = parts.slice(0, -1).join(' ')
          if (allowShorter && resolution.queriedName === prefix && parts.length >= 2) {
            manufacturer = prefix
            productFamily = parts.at(-1)
            outcome = resolution.outcome
          }
        }
      } else {
        // Legacy/injected service: one exact lookup only. No negative can
        // authorize a shorter name without runtime provider pinning.
        const result = await awaitSearchWork(local, () => ctx.web.lookupManufacturer(request, local))
        if (result !== undefined) outcome = { kind: 'match', result }
      }
    }
  } catch { signal.throwIfAborted() }
  signal.throwIfAborted()
  const identity = outcome.kind === 'match' ? outcome.result : undefined
  const candidate = identity !== undefined && /^Q[1-9]\d{0,15}$/u.test(identity.entityId)
    && identity.source === 'https://www.wikidata.org/wiki/' + identity.entityId ? candidateUrl(identity.website) : undefined
  if (candidate === undefined) return result('Manufacturer organization or website is ambiguous or unavailable; no domain inferred.')
  const home = await fetch(candidate.href)
  signal.throwIfAborted()
  if (home === undefined || !publisherCorroborates(home, candidate, manufacturer))
    return result('Manufacturer website identity could not be corroborated in public page content; no scoped search attempted.')

  // A public catalog may live on a sibling brand host. Scope only after a
  // corroborated literal link and one separately corroborated HTTPS landing.
  let host = candidate.hostname
  const published = publishedCatalog(home, candidate, manufacturer)
  const catalogBudget = Math.min(1200, remaining() - 1500)
  if (published !== undefined && catalogBudget > 0) {
    const landing = await fetch(published.href, catalogBudget)
    signal.throwIfAborted()
    if (landing !== undefined && publisherCorroborates(landing, published, manufacturer, true)) host = published.hostname
  }
  const familyQualifier = productFamily === undefined ? '' : '"' + productFamily + '" '
  const exactQuery = '"' + intent.model + '" ' + familyQualifier + intent.topic + ' site:' + host
  const familyQuery = intent.family === undefined ? undefined : '"' + intent.family + '" ' + familyQualifier + intent.topic + ' site:' + host
  const queries = [exactQuery, ...(familyQuery === undefined ? [] : [familyQuery])]
  const budget = Math.min(2000, remaining())
  if (budget <= 0) return result('Manufacturer website identity corroborated by matching public content; no time left for scoped discovery.')
  try {
    const batch = await gatherSearchQueries(queries, (query, scoped) => ctx.web.search({ query, maxResults: 2,
      collectionBudgetMs: budget, allowQueryExpansion: false }, scoped), signal, budget)
    const leads = new Map<string, TechnicalLead>()
    for (const entry of batch.successes) {
      const sourcedQuery = queries[entry.index]
      if (sourcedQuery === undefined) continue
      const sources = filterSearchConstraints(sourcedQuery, entry.value.sources.slice(0, 2))
        .filter(source => scopedHost(source, host))
      for (const source of selectSearchLeads(sourcedQuery, sources)) {
        const familyMatches = productFamily === undefined || literalTechnicalMetadata(source, productFamily)
        const exact = literalTechnicalMetadata(source, intent.model) && familyMatches
        // Sibling/family metadata may remain discovery-only, never exact.
        if (!exact && sourcedQuery !== familyQuery
          && !(productFamily !== undefined && familyMatches)) continue
        const existing = leads.get(source.url)
        if (existing !== undefined && !existing.discoveryOnly) continue
        const pdf = pdfCandidate(source)
        leads.set(source.url, { source, discoveryOnly: !exact || pdf,
          ...(exact && !pdf ? { identity: { model: intent.model,
            ...(productFamily === undefined ? {} : { family: productFamily }) } } : { detail: exact
            ? 'Exact model metadata lead only; PDF document not read through this route.'
            : 'Family-level lead only; requested full variant and suffix not verified; do not cite its specifications.' }) })
      }
    }
    return result('Wikidata-listed website and structural public publisher identity agree; not rendered or independent proof of officiality. '
      + 'Entity metadata: ' + (identity?.source ?? 'unavailable') + '. '
      + 'Scoped discovery metadata does not establish the exact variant or specifications before reading original evidence.',
    [...leads.values()], queries, batch.failedIndices.flatMap(index => queries[index] === undefined ? [] : [queries[index]]))
  } catch {
    signal.throwIfAborted()
    return result('Manufacturer website identity corroborated but scoped technical searches are unavailable; no variant evidence.', [], queries, queries)
  }
}
