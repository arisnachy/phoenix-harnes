/** Bounded primary-publisher discovery, not manufacturer or document verification. */
import type { Context } from '@phoenix-ai/cordis'
import { awaitSearchWork, filterSearchConstraints, gatherSearchQueries, hasExplicitSearchOperators,
  preciseSearchAnchors, selectSearchLeads, technicalReferenceIntent, candidateUrl, type WebSearchSource, type WebFetchResult,
} from '@phoenix-ai/dsh-web'
import { isBlockedResearchBody, normalizeResearchText, readableResearchExcerpt } from './research-relevance.ts'

interface TechnicalIntent {
  readonly manufacturer: string
  readonly model: string
  readonly family?: string
  readonly topic: string
}

interface TechnicalLead {
  readonly source: WebSearchSource
  readonly discoveryOnly: boolean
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

function pdfCandidate(source: WebSearchSource): boolean {
  try { return /\.pdf$/iu.test(decodeURIComponent(new URL(source.url).pathname)) }
  catch { return true }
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
  const intent = technicalIntent(question)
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
  let identity
  try {
    const local = AbortSignal.any([signal, AbortSignal.timeout(lookupMs)])
    identity = lookupMs > 0 ? await awaitSearchWork(local,
      () => ctx.web.lookupManufacturer({ manufacturer: intent.manufacturer, collectionBudgetMs: lookupMs }, local)) : undefined
  } catch { signal.throwIfAborted() }
  signal.throwIfAborted()
  const candidate = identity !== undefined && /^Q[1-9]\d{0,15}$/u.test(identity.entityId)
    && identity.source === 'https://www.wikidata.org/wiki/' + identity.entityId ? candidateUrl(identity.website) : undefined
  if (candidate === undefined) return result('Manufacturer organization or website is ambiguous or unavailable; no domain inferred.')
  const home = await fetch(candidate.href)
  signal.throwIfAborted()
  if (home === undefined || !publisherCorroborates(home, candidate, intent.manufacturer))
    return result('Manufacturer website identity could not be corroborated in public page content; no scoped search attempted.')

  // A public catalog may live on a sibling brand host. Scope only after a
  // corroborated literal link and one separately corroborated HTTPS landing.
  let host = candidate.hostname
  const published = publishedCatalog(home, candidate, intent.manufacturer)
  const catalogBudget = Math.min(1200, remaining() - 1500)
  if (published !== undefined && catalogBudget > 0) {
    const landing = await fetch(published.href, catalogBudget)
    signal.throwIfAborted()
    if (landing !== undefined && publisherCorroborates(landing, published, intent.manufacturer, true)) host = published.hostname
  }
  const exactQuery = '"' + intent.model + '" ' + intent.topic + ' site:' + host
  const familyQuery = intent.family === undefined ? undefined : '"' + intent.family + '" ' + intent.topic + ' site:' + host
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
        const exact = selectSearchLeads(question, [source]).length > 0
        if (!exact && sourcedQuery !== familyQuery) continue
        const existing = leads.get(source.url)
        if (existing !== undefined && !existing.discoveryOnly) continue
        const pdf = pdfCandidate(source)
        leads.set(source.url, { source, discoveryOnly: !exact || pdf,
          ...(exact && !pdf ? {} : { detail: exact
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
