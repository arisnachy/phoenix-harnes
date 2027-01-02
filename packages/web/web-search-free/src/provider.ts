/** Free-first source discovery. Engines may block automated search; never evade challenges. */
import { headlinesOnly, WebError, awaitSearchWork, constrainSearchResult, definitionSearchCode, definitionSearchContext,
  definitionContextMatches, filterSearchConstraints,
  hasSearchLeadQuality, missingSearchAnchors, preciseSearchAnchors,
  prioritizeSearchLeads, searchQueryVariants, selectSearchLeads, organizationResolution, websiteClaim,
  type ManufacturerLookupRequest, type ManufacturerLookupResult, type ManufacturerLookupOutcome,
  type WebSearchProvider, type WebSearchRequest,
  type WebSearchResult, type WebSearchSource } from '@phoenix-ai/dsh-web'

/** Public HTML or official JSON discovery engine supported by the keyless provider. */
export type FreeSearchEngine = 'bing' | 'duckduckgo' | 'wikipedia' | 'wikidata' | 'news'
/** Injectable fetch boundary used by tests and host integrations. */
export type FreeSearchFetcher = (input: string, init?: RequestInit) => Promise<Response>

/** Configuration for the free search provider. */
export interface FreeSearchProviderOptions {
  readonly engines?: readonly FreeSearchEngine[]
  readonly timeoutMs?: number
  readonly fetcher?: FreeSearchFetcher
}

type SearchHit = WebSearchSource & { readonly title: string }

const DEFAULT_ENGINES: readonly FreeSearchEngine[] = ['bing', 'duckduckgo', 'wikipedia', 'wikidata', 'news']
const PHOENIX_USER_AGENT = 'PHOENIX-ResearchBot/1.0 (+https://github.com/arisnachy/phoenix-harnes)'
const DEFAULT_TIMEOUT_MS = 8_000
const MAX_ENGINE_BYTES = 2 * 1024 * 1024
const MAX_ENGINE_CHUNKS = 8192
type EngineResponse = { status: number; text: string }

/** Stable provider id used by `ctx.web`. */
export const FREE_SEARCH_PROVIDER_ID = 'free-html'

/** Searches public HTML and official JSON endpoints without credentials. */
export class FreeSearchProvider implements WebSearchProvider {
  readonly id = FREE_SEARCH_PROVIDER_ID
  private readonly engines: readonly FreeSearchEngine[]
  private readonly timeoutMs: number
  private readonly fetcher: FreeSearchFetcher
  private readonly engineCooldown = new Map<FreeSearchEngine, number>()
  private manufacturerActive = false
  private wikidataActive = false
  private readonly manufacturerCache = new Map<string, { expires: number; result: ManufacturerLookupResult }>()
  private readonly queryCache = new Map<string, { expires: number; result: WebSearchResult }>()

  constructor(options: FreeSearchProviderOptions = {}) {
    this.engines = [...new Set(options.engines ?? DEFAULT_ENGINES)].slice(0, DEFAULT_ENGINES.length)
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init))
  }

  available(): boolean {
    return this.engines.length > 0 && Number.isFinite(this.timeoutMs) && this.timeoutMs > 0
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    if (!this.available()) throw new WebError('no free search engine is configured', 'WEB_PROVIDER_UNAVAILABLE')
    if (signal?.aborted === true) throw signal.reason ?? new WebError('web search was aborted', 'WEB_SEARCH_ABORTED')
    const cacheKey = JSON.stringify([request.query, request.maxResults, request.allowQueryExpansion !== false])
    const cached = this.queryCache.get(cacheKey)
    if (cached !== undefined && cached.expires > Date.now()) return cached.result

    if (headlinesOnly(request.query) && this.engines.includes('news')) {
      const english = /news|headlines/iu.test(request.query)
      const feeds = english ? ['https://feeds.bbci.co.uk/news/rss.xml'] : [
        'https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/portada', 'https://feeds.bbci.co.uk/mundo/rss.xml',
      ]
      const groups = await Promise.all(feeds.map(async (feed) => {
        try {
          const timeout = Math.min(this.timeoutMs, request.collectionBudgetMs ?? 3200, 3200)
          const response = await this.fetchEndpoint('news', feed, timeout, signal)
          return response.status === 200 ? publisherArticles(response.text, feed) : []
        } catch { return [] }
      }))
      signal?.throwIfAborted()
      const articles = groups.flatMap(group => group.slice(0, 5).map((source, rank) => ({ source, rank })))
        .sort((a, b) => a.rank - b.rank).map(item => item.source)
      const selected = selectSearchLeads(request.query, articles)
      return constrainSearchResult(request.query, { sources: capSources(selected, request.maxResults),
        truncated: selected.length > (request.maxResults ?? selected.length) })
    }
    let weakSources: SearchHit[] = []
    let anchored: SearchHit[] = []
    let anchoredTruncated = false
    let sawParsedLeads = false
    const exact = preciseSearchAnchors(request.query).length > 0
    const expand = !exact && request.allowQueryExpansion !== false && !/[:"]|(?:^|\s)-\S/u.test(request.query)
    const plan = discoveryPlan(request.query, expand)
    const genericEngines = this.engines.filter(engine => engine !== 'wikidata' && (engine !== 'news' || plan.news))
    if (plan.news) genericEngines.sort((a, b) => Number(b === 'news') - Number(a === 'news'))
    const contextCode = this.engines.includes('wikidata') && definitionSearchContext(request.query).length > 0
      ? definitionSearchCode(request.query) : undefined
    const defaultBudget = genericEngines.length * this.timeoutMs
      + (contextCode === undefined ? 0 : Math.min(1500, this.timeoutMs))
    const budgetMs = Math.min(120_000, request.collectionBudgetMs ?? Math.max(1, defaultBudget))
    if (!Number.isFinite(budgetMs) || budgetMs <= 0)
      throw new WebError('invalid search collection budget', 'WEB_PROVIDER_TIMEOUT')
    const end = performance.now() + budgetMs
    // Send only the literal abbreviation, never the surrounding user context.
    // The official public API returns aliases and descriptions; no credential or payment is used.
    if (contextCode !== undefined && !this.manufacturerActive && (this.engineCooldown.get('wikidata') ?? 0) <= Date.now()) {
      const remaining = Math.floor(end - performance.now())
      if (remaining > 0) {
        const language = /\b(?:what|meaning|definition|define|stands for)\b/iu.test(request.query) ? 'en' : 'es'
        const response = await this.fetchEngine('wikidata', contextCode,
          Math.min(1500, this.timeoutMs, remaining), signal, language)
        signal?.throwIfAborted()
        if (response.status >= 200 && response.status < 300 && response.status !== 202) {
          try {
            const raw: unknown = JSON.parse(response.text)
            const candidates = parseWikidata(raw, contextCode, request.query, language)
            const selected = capSources(candidates, request.maxResults)
            if (selected.length > 0 && hasSearchLeadQuality(request.query, selected)) {
              const ambiguous = candidates.length > 1
              const result = { sources: selected, truncated: selected.length < candidates.length,
                content: ambiguous
                  ? 'Ambiguous exact aliases in the requested context. Do not select an expansion without clarification.'
                  : 'Context-matched Wikidata alias metadata is a discovery lead, not a verified factual answer. '
                    + 'The bounded lookup is not exhaustive.' }
              this.rememberResult(cacheKey, result)
              return result
            }
          } catch { /* Malformed public metadata cannot establish coverage. Continue ordinary search. */ }
        }
      }
    }
    const queries = [request.query, ...(request.allowQueryExpansion === false ? [] : searchQueryVariants(request.query))]
    const routes = queries.flatMap(query => genericEngines.map(engine => ({ query, engine })))
    for (const { query, engine } of routes) {
      signal?.throwIfAborted()
      if ((this.engineCooldown.get(engine) ?? 0) > Date.now()) continue
      const remaining = Math.floor(end - performance.now())
      if (remaining <= 0) break
      const lookup = engine === 'wikipedia' && query === request.query ? plan.topic : query
      const budget = Math.min(this.timeoutMs, remaining)
      const response = engine === 'news'
        ? await this.fetchEndpoint(engine, plan.feed, budget, signal)
        : await this.fetchEngine(engine, lookup, budget, signal, plan.language)
      if ([202, 403, 429, 503].includes(response.status)) {
        this.engineCooldown.set(engine, Date.now() + 120_000)
        continue
      }
      if (response.status < 200 || response.status >= 300) {
        continue
      }
      let sources: SearchHit[]
      try {
        if (engine === 'wikipedia') sources = parseWikipedia(JSON.parse(response.text), plan.language)
        else if (engine === 'news') sources = parseFeed(response.text, plan)
        else {
          const html = response.text
          // Many challenges return HTTP 200 with a CAPTCHA page. Never treat
          // those pages as search results or immediately retry the same host.
          if (isChallengePage(html)) {
            this.engineCooldown.set(engine, Date.now() + 120_000)
            continue
          }
          sources = engine === 'bing' ? parseBing(html) : parseDuckDuckGo(html)
        }
      } catch {
        // API changes or malformed upstream payloads are recoverable via the next free source.
        continue
      }
      signal?.throwIfAborted()
      sawParsedLeads ||= sources.length > 0
      sources = filterSearchConstraints(request.query, sources)
      if (!exact) sources = rankDiscovery(sources, plan)
      if (engine === 'news') sources = sources.slice(0, 10)
      if (engine === 'wikipedia' && expand && plan.year) {
        const canonical = sources.filter(source => titleKey(source.title) === titleKey(lookup))
        if (canonical.length) sources = canonical
      }
      const matched = selectSearchLeads(request.query, sources)
      if (!exact && plan.single && weakSources.length === 0 && sources.length > 0) weakSources = sources
      sources = matched
      if (exact) {
        const combined = [...anchored, ...prioritizeSearchLeads(request.query, matched, 64)]
        anchored = prioritizeSearchLeads(request.query, combined, 64)
        anchoredTruncated ||= combined.length > 64 || matched.length > 64
        sources = prioritizeSearchLeads(request.query, anchored, request.maxResults ?? 64)
        if (!hasSearchLeadQuality(request.query, sources)) continue
      }
      if (sources.length > 0 && hasSearchLeadQuality(request.query, sources)) {
        const result = constrainSearchResult(request.query, {
          sources: capSources(sources, request.maxResults),
          truncated: exact ? anchoredTruncated || anchored.length > sources.length
            : request.maxResults !== undefined && sources.length > request.maxResults,
        })
        this.rememberResult(cacheKey, result)
        return result
      }
    }
    signal?.throwIfAborted()
    if (exact && anchored.length > 0) {
      const selected = prioritizeSearchLeads(request.query, anchored, request.maxResults ?? 64)
      const missing = missingSearchAnchors(request.query, selected)
      return constrainSearchResult(request.query, {
        sources: selected, truncated: anchoredTruncated || anchored.length > selected.length,
        content: (missing.length > 0 ? 'Partial discovery. Missing exact metadata for: ' + missing.join(', ') + '.'
          : 'Partial discovery. Search qualifiers remain unconfirmed.') + ' Sources are discovery leads only.',
      })
    }
    if (exact && sawParsedLeads) return constrainSearchResult(request.query, {
      sources: [], truncated: false,
      content: 'No matching exact entity was found. Missing exact metadata for: '
        + preciseSearchAnchors(request.query).join(', ') + '. No evidence was established.',
    })
    if (!exact && plan.single && weakSources.length > 0) {
      return constrainSearchResult(request.query, { sources: capSources(weakSources, request.maxResults),
        content: 'Discovery metadata is unconfirmed; inspect relevant original documents.',
        truncated: request.maxResults !== undefined && weakSources.length > request.maxResults })
    }
    if (sawParsedLeads) return constrainSearchResult(request.query, {
      sources: [], truncated: false, content: 'No matching discovery lead within the requested constraints.',
    })
    throw new WebError('no free search engine returned results', 'WEB_PROVIDER_TRANSIENT')
  }

  /** Official public API only; no user URL, qid, credentials or full task text.
   * @param request - Bounded manufacturer name and collection budget.
   * @param signal - Optional cancellation signal.
   * @returns Unique public candidate metadata, or undefined if not established.
   */
  async lookupManufacturer(request: ManufacturerLookupRequest, signal?: AbortSignal): Promise<ManufacturerLookupResult | undefined> {
    const outcome = await this.lookupManufacturerOutcome(request, signal)
    return outcome.kind === 'match' ? outcome.result : undefined
  }

  /** Typed result from the same pinned anonymous API, same cooldown and time budget. */
  async lookupManufacturerOutcome(request: ManufacturerLookupRequest, signal?: AbortSignal): Promise<ManufacturerLookupOutcome> {
    signal?.throwIfAborted()
    const name = request.manufacturer
    if (this.manufacturerActive || this.wikidataActive || !this.available() || !this.engines.includes('wikidata')
      || typeof name !== 'string' || name.length < 2 || name.length > 60
      || !/^[\p{L}\p{N}][\p{L}\p{N} .&-]*$/u.test(name) || name.split(/\s+/u).length > 5
      || !Number.isFinite(request.collectionBudgetMs) || request.collectionBudgetMs <= 0) return { kind: 'unavailable' }
    if ((this.engineCooldown.get('wikidata') ?? 0) > Date.now()) return { kind: 'cooldown' }
    const key = name.normalize('NFKC').trim().toLowerCase()
    const cached = this.manufacturerCache.get(key)
    if (cached !== undefined && cached.expires > Date.now()) return { kind: 'match', result: cached.result }
    this.manufacturerActive = true
    const end = performance.now() + Math.min(3000, request.collectionBudgetMs)
    const api = async (params: Record<string, string>): Promise<unknown> => {
      const remaining = Math.floor(end - performance.now())
      if (remaining <= 0) return undefined
      const url = 'https://www.wikidata.org/w/api.php?' + new URLSearchParams({ ...params, format: 'json', maxlag: '5' }).toString()
      const response = await this.fetchEndpoint('wikidata', url, Math.min(1500, this.timeoutMs, remaining), signal)
      signal?.throwIfAborted()
      if (response.status !== 200 || response.text.length > 100_000) return undefined
      try { return JSON.parse(response.text) as unknown } catch { return undefined }
    }
    try {
      const response = await api({ action: 'wbsearchentities', search: name, language: 'en', uselang: 'en', limit: '8' })
      if (response === undefined) return { kind: (this.engineCooldown.get('wikidata') ?? 0) > Date.now() ? 'cooldown' : 'unavailable' }
      const organization = organizationResolution(response, name)
      if (organization.kind !== 'match') return organization
      const entityId = organization.entityId
      const website = websiteClaim(await api({ action: 'wbgetclaims', entity: entityId, property: 'P856' }), entityId)
      signal?.throwIfAborted()
      if (website === undefined)
        return { kind: (this.engineCooldown.get('wikidata') ?? 0) > Date.now() ? 'cooldown' : 'unavailable' }
      const result = { entityId, website: website.href, source: 'https://www.wikidata.org/wiki/' + entityId }
      this.manufacturerCache.set(key, { expires: Date.now() + 30_000, result })
      if (this.manufacturerCache.size > 64) {
        const oldest = this.manufacturerCache.keys().next()
        if (!oldest.done) this.manufacturerCache.delete(oldest.value)
      }
      return { kind: 'match', result }
    } finally { this.manufacturerActive = false }
  }

  private wikidataBackoff(value: string | null | undefined): void {
    const now = Date.now()
    const seconds = Number(value)
    const requested = value == null ? 0 : Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now
    this.engineCooldown.set('wikidata', now + Math.max(120_000, Number.isFinite(requested) ? requested : 0))
  }

  private rememberResult(cacheKey: string, result: WebSearchResult): void {
    this.queryCache.set(cacheKey, { expires: Date.now() + 30_000, result })
    if (this.queryCache.size > 128) {
      for (const oldest of this.queryCache.keys()) {
        this.queryCache.delete(oldest)
        break
      }
    }
  }

  private async fetchEngine(engine: FreeSearchEngine, query: string, budgetMs: number,
    signal?: AbortSignal, language = 'es'): Promise<EngineResponse> {
    const endpoint = engine === 'bing'
      ? 'https://www.bing.com/search'
      : engine === 'duckduckgo'
        ? 'https://html.duckduckgo.com/html/'
        : engine === 'wikidata' ? 'https://www.wikidata.org/w/api.php' : 'https://' + language + '.wikipedia.org/w/api.php'
    const url = engine === 'wikidata'
      ? `${endpoint}?action=wbsearchentities&search=${encodeURIComponent(query)}`
        + `&language=${language}&uselang=${language}&format=json&limit=8&maxlag=5`
      : engine === 'wikipedia'
        ? `${endpoint}?action=query&list=search&format=json&srsearch=${encodeURIComponent(query)}&srlimit=10`
        : `${endpoint}?q=${encodeURIComponent(query).replace(/%20/g, '+')}`
    return this.fetchEndpoint(engine, url, budgetMs, signal)
  }

  private async fetchEndpoint(engine: FreeSearchEngine, url: string, budgetMs: number, signal?: AbortSignal): Promise<EngineResponse> {
    if (engine === 'wikidata') {
      if (this.wikidataActive || (this.engineCooldown.get('wikidata') ?? 0) > Date.now()) return { status: 599, text: '' }
      this.wikidataActive = true
    }
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort(new Error('free search timeout')) }, budgetMs)
    const combined = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal])
    let retryAfter: string | null | undefined
    try {
      const response = await awaitSearchWork(combined, async () => {
        const result = await this.fetcher(url, { signal: combined,
          headers: { accept: engine === 'news' ? 'application/rss+xml' : engine === 'wikipedia' || engine === 'wikidata' ? 'application/json' : 'text/html',
            'user-agent': PHOENIX_USER_AGENT },
          ...(engine === 'wikidata' || engine === 'news' ? { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' } : {}) })
        if (combined.aborted) {
          void result.body?.cancel().catch(() => {})
          combined.throwIfAborted()
        }
        return result
      })
      retryAfter = response.headers.get('retry-after')
      if (!response.ok || response.status === 202) {
        void response.body?.cancel().catch(() => {})
        if (engine === 'wikidata' && [202, 403, 429, 503].includes(response.status)) this.wikidataBackoff(retryAfter)
        return { status: response.status, text: '' }
      }
      const text = await boundedEngineText(response, combined)
      // Install denial before releasing the physical API lock; callers must never
      // observe a denied payload as success or start a request in its microtask gap.
      if (engine === 'wikidata') {
        try {
          const raw: unknown = JSON.parse(text)
          if (isChallengePage(text) || typeof raw !== 'object' || raw === null || Array.isArray(raw) || 'error' in raw
            || !('success' in raw) || raw.success !== 1) throw new Error('invalid Wikidata response')
          const action = new URL(url).searchParams.get('action')
          if (action === 'wbsearchentities' && (!('search' in raw) || !Array.isArray(raw.search))
            || action === 'wbgetclaims' && (!('claims' in raw) || typeof raw.claims !== 'object' || raw.claims === null))
            throw new Error('invalid Wikidata result shape')
        } catch {
          this.wikidataBackoff(retryAfter)
          return { status: 599, text: '' }
        }
      }
      return { status: response.status, text }
    } catch (error) {
      if (signal?.aborted === true) throw signal.reason
        ?? new WebError('web search was aborted', 'WEB_SEARCH_ABORTED', { cause: error })
      if (engine === 'wikidata') this.wikidataBackoff(retryAfter)
      return { status: 599, text: '' }
    } finally {
      clearTimeout(timer)
      if (engine === 'wikidata') this.wikidataActive = false
    }
  }
}

/** Decode a bounded upstream result without leaving a stalled body unobserved. */
async function boundedEngineText(response: Response, signal: AbortSignal): Promise<string> {
  const length = response.headers.get('content-length')
  if (length !== null && Number(length) > MAX_ENGINE_BYTES) {
    void response.body?.cancel().catch(() => {})
    throw new Error('free search response exceeds byte limit')
  }
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let total = 0
  let chunks = 0
  let text = ''
  let complete = false
  try {
    for (;;) {
      const result = await awaitSearchWork(signal, () => reader.read())
      if (result.done) { complete = true; return text + decoder.decode() }
      total += result.value.byteLength
      chunks++
      if (total > MAX_ENGINE_BYTES || chunks > MAX_ENGINE_CHUNKS) throw new Error('free search response exceeds limit')
      text += decoder.decode(result.value, { stream: true })
    }
  } finally {
    if (!complete) void reader.cancel().catch(() => {})
    else reader.releaseLock()
  }
}

function isChallengePage(html: string): boolean {
  const excerpt = html.slice(0, 16_000)
  const marker = /cf-chl-|g-recaptcha|hcaptcha|data-sitekey=|verify (?:you are|that you) (?:a )?human|automated traffic|unusual traffic/iu
  return /<title[^>]*>\s*(?:just a moment|access denied|captcha|verify you are human)/iu.test(excerpt) || marker.test(excerpt)
}

function validWikidataLanguage(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z]{2,8}(?:-[a-z0-9]{1,8}){0,3}$/iu.test(value)
}

/** Report display language only when the API's display value equals the returned text. */
function reportedWikidataLanguage(display: unknown, key: 'label' | 'description', text: string): string {
  if (typeof display !== 'object' || display === null) return 'unreported'
  const term = (display as Record<string, unknown>)[key]
  if (typeof term !== 'object' || term === null) return 'unreported'
  const row = term as Record<string, unknown>
  return row.value === text && validWikidataLanguage(row.language) ? row.language.toLowerCase() : 'unreported'
}

/** Strict public entity metadata; generate citations from validated Q IDs only. */
function parseWikidata(raw: unknown, code: string, query: string, language: string): SearchHit[] {
  if (typeof raw !== 'object' || raw === null || !('search' in raw) || !Array.isArray(raw.search)) return []
  const matches: (SearchHit & { readonly snippet: string })[] = []
  const seen = new Set<string>()
  const exact = (value: unknown): boolean => typeof value === 'string' && value.toLowerCase() === code.toLowerCase()
  const safeText = (value: unknown, limit: number): value is string => typeof value === 'string'
    && value.length > 0 && value.length <= limit && !/[\u0000-\u001f\u007f<>]/u.test(value)
  const rows: unknown[] = raw.search
  for (const value of rows.slice(0, 8)) {
    if (typeof value !== 'object' || value === null) continue
    const row = value as Record<string, unknown>
    if (typeof row.id !== 'string' || !/^Q[1-9]\d{0,15}$/u.test(row.id) || seen.has(row.id)
      || !safeText(row.label, 240) || !safeText(row.description, 500)
      || typeof row.match !== 'object' || row.match === null) continue
    const match = row.match as Record<string, unknown>
    // API display language and the matched alias language may legitimately differ.
    // Admit only the exact corroborated alias or label plus actual context; never
    // treat a language fallback, prefix match, or requested locale as evidence.
    if (!validWikidataLanguage(match.language) || !exact(match.text)) continue
    const matchType = match.type === 'alias' || match.type === 'label' ? match.type : undefined
    const literal = matchType === 'alias' && Array.isArray(row.aliases) && row.aliases.slice(0, 16).some(exact)
      || matchType === 'label' && exact(row.label)
    if (!literal || !definitionContextMatches(query, row.description)) continue
    const provenance = ' [Wikidata ' + matchType + ' language: ' + match.language.toLowerCase()
      + '; requested display: ' + language + '; label language: ' + reportedWikidataLanguage(row.display, 'label', row.label)
      + '; description language: ' + reportedWikidataLanguage(row.display, 'description', row.description) + '.]'
    seen.add(row.id)
    matches.push({ title: row.label, url: 'https://www.wikidata.org/wiki/' + row.id,
      snippet: code + ': ' + row.label + ' — ' + row.description + provenance })
  }
  return matches.map(source => ({ ...source, snippet: source.snippet + (matches.length > 1
    ? ' [Ambiguous context-matched alias; other candidate(s) exist.]' : ' [Context-matched discovery lead; unverified.]') }))
}

function parseWikipedia(raw: unknown, language: string): SearchHit[] {
  if (typeof raw !== 'object' || raw === null || !('query' in raw)) return []
  const query = (raw as { query?: { search?: unknown } }).query
  if (!Array.isArray(query?.search)) return []
  return query.search.flatMap((item: unknown): SearchHit[] => {
    if (typeof item !== 'object' || item === null || !('title' in item) || typeof item.title !== 'string') return []
    const entry = item as { title: string; snippet?: string }
    return [{
      url: `https://${language}.wikipedia.org/wiki/${encodeURIComponent(entry.title.replace(/ /gu, '_'))}`,
      title: entry.title,
      ...(entry.snippet === undefined ? {} : { snippet: stripHtml(entry.snippet) }),
    }]
  })
}

function parseBing(html: string): SearchHit[] {
  const sources: SearchHit[] = []
  // Bing frequently changes snippet markup; an otherwise valid h2 link must
  // not disappear just because <p> is missing.
  const items = /<li\b[^>]*class=["'][^"']*\bb_algo\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/giu
  for (const match of html.matchAll(items)) {
    const chunk = String(match[1])
    const link = /<h2[^>]*>[\s\S]*?<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/iu.exec(chunk)
    if (!link) continue
    const url = normalizeBingUrl(decodeHtml(String(link[1])))
    if (!isHttpUrl(url)) continue
    const snippet = /<p\b[^>]*>([\s\S]*?)<\/p>/iu.exec(chunk)?.[1]
    sources.push({
      url, title: stripHtml(String(link[2])),
      ...(snippet === undefined ? {} : { snippet: stripHtml(snippet) }),
    })
  }
  return sources
}
function parseDuckDuckGo(html: string): SearchHit[] {
  const results = /<a[^>]*class=["'][^"']*result__a[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
  const snippetPattern = /<a[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/a>/i
  const sources: SearchHit[] = []
  let current = results.exec(html)
  while (current !== null) {
    const afterLink = results.lastIndex
    const next = results.exec(html)
    // Limit each snippet lookup to its own result, even if the next result also has a snippet.
    const snippet = snippetPattern.exec(html.slice(afterLink, next?.index))?.[1]
    const url = normalizeDuckDuckGoUrl(decodeHtml(String(current[1])))
    if (isHttpUrl(url)) {
      sources.push({
        url, title: stripHtml(String(current[2])),
        ...(snippet === undefined ? {} : { snippet: stripHtml(snippet) }),
      })
    }
    current = next
  }
  return sources
}

/**
 * Decode DuckDuckGo outbound links, which often use protocol-relative URLs
 * and a URL-encoded uddg target. Never return the search-engine redirect as a citation.
 */
function normalizeDuckDuckGoUrl(raw: string): string {
  try {
    const url = new URL(raw, 'https://duckduckgo.com')
    if (url.hostname === 'duckduckgo.com' || url.hostname.endsWith('.duckduckgo.com')) {
      const destination = url.searchParams.get('uddg')
      return destination && isHttpUrl(destination) ? destination : ''
    }
    return isHttpUrl(url.toString()) ? url.toString() : ''
  } catch { return '' }
}

function normalizeBingUrl(url: string): string {
  try {
    const encoded = new URL(url).searchParams.get('u')
    if (encoded?.startsWith('a1')) {
      const base64 = encoded.slice(2).replace(/-/g, '+').replace(/_/g, '/')
      return Buffer.from(base64, 'base64').toString('utf8')
    }
  } catch {
    // Keep the original URL when Bing changes its redirect shape.
  }
  return url
}

function capSources(sources: SearchHit[], maxResults: number | undefined): SearchHit[] {
  return maxResults === undefined ? sources : sources.slice(0, maxResults)
}

function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

function stripHtml(value: string): string {
  return decodeHtml(value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
}

function decodeHtml(value: string): string {
  return value.replace(/&#(x[0-9a-f]+|\d+);/giu, (match, digits: string) => {
    const number = digits.toLowerCase().startsWith('x') ? Number.parseInt(digits.slice(1), 16) : Number.parseInt(digits, 10)
    return number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : match
  }).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}

function tokens(text: string): string[] {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
}

function titleKey(title: string): string {
  return tokens(title).filter(word => word !== 'de' && word !== 'of').sort().join(' ')
}

function discoveryPlan(query: string, expand: boolean) {
  const words = tokens(query)
  const language = /\b(?:who|what|when|which|winner|news|population|world|the|of)\b/iu.test(query) ? 'en' : 'es'
  const calendar = (language === 'en' ? 'january february march april may june july august september october november december'
    : 'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre').split(' ')
  const news = expand && words.some(w => ['noticias', 'noticia', 'news', 'headlines'].includes(w))
  const year = expand ? words.find(w => /^(?:19|20)\d{2}$/u.test(w)) : undefined
  const month = calendar.findIndex(m => words.includes(m))
  const simplify = expand && /^(?:¿?qui[eé]n(?:es)? |who )| (?:winner|winners)$/iu.test(query)
  const topic = simplify ? query.replace(/\b(?:quienes|quiénes|quién|quien|ganaron|winner|winners|won|who|what|the|la|el|los|las)\b/giu, ' ')
    .replace(/[¿?]/gu, '').replace(/\s+/gu, ' ').trim() || query : query
  const terms = tokens(topic).filter(w => w.length > 2 && !['ultimas', 'latest', 'noticias', 'noticia', 'news', 'headlines',
    'oficial', 'official', 'del', 'sobre', 'para', 'con', 'and', 'from', 'for', year, calendar[month]].includes(w))
  const start = news && year ? Date.UTC(Number(year), Math.max(0, month), 1) : undefined
  const end = start === undefined ? undefined : Date.UTC(Number(year), month < 0 ? 12 : month + 1, 1)
  const iso = (time: number) => new Date(time).toISOString().slice(0, 10)
  const range = start !== undefined && end !== undefined ? ' after:' + iso(start - 86400000) + ' before:' + iso(end) : ''
  const locale = language === 'en' ? 'hl=en&gl=US&ceid=US:en' : 'hl=es-419&gl=MX&ceid=MX:es-419'
  const feed = news ? 'https://news.google.com/rss/search?q=' + encodeURIComponent((terms.join(' ') || query) + range)
    + '&' + locale : ''
  const location = expand
    ? /\b(?:capital|población|population) (?:de|of) ([\p{L}]+)(?=\s+(?:y|and)\b|[?.!,]?$)/iu.exec(query)?.[1]
    : undefined
  const place = location && !/^(?:la|los|las|el|the|un|una)$/iu.test(location) ? tokens(location)[0] : undefined
  // A country, company or product name cannot stand in for the requested attribute.
  const attributes = [
    ['poblacion', 'habitantes', 'demografia', 'censo', 'population', 'inhabitants', 'demographics', 'census'],
    ['capital', 'capitales', 'capitals'],
    ['precio', 'precios', 'coste', 'costo', 'tarifas', 'price', 'prices', 'pricing', 'cost'],
    ['temperatura', 'temperaturas', 'pronostico', 'weather', 'temperature', 'forecast'],
    ['inflacion', 'inflation', 'ipc', 'cpi'],
    ['desempleo', 'unemployment'],
  ].filter(group => terms.some(term => group.includes(term)))
  return { feed, terms, attributes, place, year, start, end, calendar, language, topic, news, single: words.length === 1 }
}

function parseFeed(xml: string, plan: ReturnType<typeof discoveryPlan>): SearchHit[] {
  const items: SearchHit[] = []
  for (const entry of xml.split('<item>').slice(1, 101)) {
    const url = decodeHtml(/<link>([^<]+)<\/link>/u.exec(entry)?.[1] ?? '')
    const title = stripHtml(/<title>([^<]+)<\/title>/u.exec(entry)?.[1] ?? '')
    const date = new Date(/<pubDate>([^<]+)<\/pubDate>/u.exec(entry)?.[1] ?? '')
    if (!title || !/^https:\/\/news\.google\.com\/rss\/articles\//u.test(url) || !Number.isFinite(date.getTime())) continue
    if (plan.start !== undefined && plan.end !== undefined && (date.getTime() < plan.start || date.getTime() >= plan.end)) continue
    items.push({ title, url, snippet: date.toISOString().slice(0, 10) + ' · ' + (plan.calendar[date.getUTCMonth()] ?? '') })
  }
  return items
}

function rankDiscovery(hits: SearchHit[], plan: ReturnType<typeof discoveryPlan>): SearchHit[] {
  const seen = new Set<string>()
  return hits.flatMap((hit) => {
    if (!URL.canParse(hit.url)) return []
    const url = new URL(hit.url)
    if (url.username || url.password || /\/(?:oauth2?|signin|login)(?:\/|$)/iu.test(url.pathname)) return []
    url.hash = ''
    if (seen.has(url.href)) return []
    seen.add(url.href)
    const heading = new Set(tokens(hit.title))
    const text = new Set([...heading, ...tokens(hit.snippet ?? '')])
    const matched = plan.terms.filter(term => text.has(term))
    if (plan.attributes.length && !plan.attributes.some(group => group.some(word => text.has(word)))) return []
    if (plan.place && url.hostname.endsWith('.wikipedia.org') && heading.has(plan.place) && heading.size > 1
      && !matched.some(term => term !== plan.place && heading.has(term)) && !heading.has('demografia')) return []
    if (plan.place && !text.has(plan.place)) return []
    if (plan.year && !heading.has(plan.year) && [...heading].some(w => /^(?:19|20)\d{2}$/u.test(w))) return []
    if (plan.year && !text.has(plan.year) && plan.news) return []
    if (plan.news && plan.terms.length && !matched.length) return []
    if (!url.pathname.slice(1) && !url.search && plan.terms.length > 1 && matched.length < 2) return []
    const score = (plan.place && heading.has(plan.place) ? heading.size === 1 ? 12 : 6 : 0)
      + matched.length + matched.filter(term => heading.has(term)).length * 2
      + (plan.year && heading.has(plan.year) ? 6 : plan.year && text.has(plan.year) ? 2 : 0)
    return [{ hit, score }]
  }).sort((a, b) => b.score - a.score).map(item => item.hit)
}

function publisherArticles(xml: string, feed: string): SearchHit[] {
  const articles: SearchHit[] = []
  const seen = new Set<string>()
  for (const item of xml.split('<item>').slice(1, 101)) {
    const field = (name: string) => decodeHtml((item.split('<' + name + '>')[1]?.split('</' + name + '>')[0] ?? '')
      .trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/u, '$1'))
    const link = field('link')
    const title = stripHtml(field('title'))
    const date = new Date(field('pubDate'))
    if (!URL.canParse(link) || !title || !Number.isFinite(date.getTime()) || date > new Date()
      || date.toDateString() !== new Date().toDateString()) continue
    const url = new URL(link)
    const allowed = feed.includes('elpais.com') ? ['elpais.com'] : ['www.bbc.com', 'www.bbc.co.uk']
    if (url.protocol !== 'https:' || !allowed.includes(url.host) || url.username || url.password
      || url.pathname.split('/').filter(Boolean).length < 2) continue
    url.searchParams.delete('at_medium')
    url.searchParams.delete('at_campaign')
    url.hash = ''
    if (seen.has(url.href)) continue
    seen.add(url.href)
    articles.push({ title, url: url.href, snippet: stripHtml(field('description')).slice(0, 420), publishedAt: date.toISOString() })
  }
  return articles.sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))
}
