/**
 * Service Definition for the web access capability seam (`ctx.web`): registries and provider-selecting execution for search and
 * fetch. Duplicate ids are rejected. At execution time, a configured provider must exist and
 * be usable; without one, exactly one usable provider is required, so selection never depends
 * on registration order.
 * @module @phoenix-ai/dsh-web
 */

import { Context, Service } from '@phoenix-ai/cordis'
import z from '@phoenix-ai/schemastery'
import type {
  ManufacturerLookupRequest,
  ManufacturerLookupResult,
  ManufacturerLookupOutcome,
  ManufacturerResolution,
  WebFetchProvider,
  WebFetchRequest,
  WebFetchResult,
  WebSearchProvider,
  WebSearchRequest,
  WebSearchResult,
  WebSearchSource,
} from './types.ts'
import { WebError } from './types.ts'
import { awaitSearchWork, constrainSearchResult, hasSearchLeadQuality, missingSearchAnchors, preciseSearchAnchors,
  prioritizeSearchLeads, selectSearchLeads } from './search-quality.ts'

export { awaitSearchWork, constrainSearchResult, definitionSearchCode, definitionSearchContext, definitionContextMatches,
  filterSearchConstraints,
  gatherSearchQueries, hasExplicitSearchOperators,
  hasSearchLeadQuality, missingSearchAnchors, originalSearchRejection, preciseSearchAnchors,
  prioritizeSearchLeads, queryWithoutSearchOperators, requiresLiteralDefinitionQuery,
  searchConstraintNotice, searchConstraintsUnconfirmed,
  headlinesOnly, searchQueryVariants, selectSearchLeads, technicalReferenceIntent } from './search-quality.ts'

export { candidateUrl, organizationId, organizationResolution, websiteClaim } from './manufacturer.ts'

export {
  WebError,
} from './types.ts'
export type {
  ManufacturerLookupRequest,
  ManufacturerLookupResult,
  ManufacturerLookupOutcome,
  ManufacturerResolution,
  WebFetchBody,
  WebFetchProvider,
  WebFetchRequest,
  WebFetchResult,
  WebSearchProvider,
  WebSearchRequest,
  WebSearchResult,
  WebSearchSource,
} from './types.ts'

declare module '@phoenix-ai/cordis' {
  interface Context {
    web: WebRuntime
  }
}

/** Selection inputs for execution-time provider resolution. */
interface Selection<P> {
  /** The configured provider id for this capability, if any. */
  readonly configuredId?: string
  /** Providers registered for this capability kind. */
  readonly providers: ReadonlyMap<string, P>
}

/**
 * Config for the web seam. `searchProvider` / `fetchProvider` pin which provider
 * wins for each capability; both are optional (a single registered usable
 * provider auto-selects). Operational overrides such as environment variables
 * must feed these same fields rather than introduce a hidden priority chain.
 */
export interface WebRuntimeConfig {
  /** Explicit search provider id. Omitted = auto-select when exactly one usable. */
  readonly searchProvider?: string
  /** Ordered search fallbacks used only after recoverable primary failures. */
  readonly searchFallbackProviders?: string[]
  /** Explicit fetch provider id. Omitted = auto-select when exactly one usable. */
  readonly fetchProvider?: string
}

/**
 * The web access service. Registered as `ctx.web` (one instance per context).
 *
 * Selection semantics (resolved at execution time, never order-dependent):
 * - A configured id that is registered and `available()` → that provider.
 * - A configured id not registered → `WEB_PROVIDER_CONFIGURED_MISSING`.
 * - A configured id registered but unavailable →
 *   `WEB_PROVIDER_CONFIGURED_UNAVAILABLE`.
 * - No id configured, exactly one registered usable provider → that provider.
 * - No id configured, multiple usable providers → `WEB_PROVIDER_AMBIGUOUS`.
 * - No id configured, no usable provider → `WEB_PROVIDER_UNAVAILABLE`.
 */
export class WebRuntime extends Service {
  /**
   * Provider selection config. Operational env overrides feed the SAME fields:
   * `$DSH_WEB_SEARCH_PROVIDER` / `$DSH_WEB_FETCH_PROVIDER` are equivalent to
   * `searchProvider` / `fetchProvider` and are NOT a hidden priority chain.
   */
  static Config: z<WebRuntimeConfig> = z.object({
    searchProvider: z.string(),
    searchFallbackProviders: z.array(z.string()).default([]),
    fetchProvider: z.string(),
  })

  private searchProviders = new Map<string, WebSearchProvider>()
  private fetchProviders = new Map<string, WebFetchProvider>()
  private readonly searchProviderId: string | undefined
  private readonly searchFallbackProviderIds: readonly string[]
  private readonly fetchProviderId: string | undefined

  constructor(ctx: Context, config: WebRuntimeConfig = {}) {
    super(ctx, 'web')
    this.searchProviderId = config.searchProvider ?? process.env.DSH_WEB_SEARCH_PROVIDER
    this.searchFallbackProviderIds = config.searchFallbackProviders ?? parseProviderIds(process.env.DSH_WEB_SEARCH_FALLBACK_PROVIDERS)
    this.fetchProviderId = config.fetchProvider ?? process.env.DSH_WEB_FETCH_PROVIDER
  }

  /**
   * Register a search provider. Throws {@link WebError} `WEB_DUPLICATE_PROVIDER`
   * if its id is already registered for search. Returns a disposer; disposed
   * with the calling fiber.
   * @param provider - the provider; its `id` is the registry key.
   * @returns the disposer that unregisters the provider.
   */
  registerSearchProvider(provider: WebSearchProvider): () => void {
    return this.registerProvider(this.searchProviders, provider)
  }

  /**
   * Register a fetch provider. Throws {@link WebError} `WEB_DUPLICATE_PROVIDER`
   * if its id is already registered for fetch. Returns a disposer; disposed
   * with the calling fiber.
   * @param provider - the provider; its `id` is the registry key.
   * @returns the disposer that unregisters the provider.
   */
  registerFetchProvider(provider: WebFetchProvider): () => void {
    return this.registerProvider(this.fetchProviders, provider)
  }

  private registerProvider<P extends { readonly id: string }>(store: Map<string, P>, provider: P): () => void {
    if (store.has(provider.id)) {
      throw new WebError(`a web provider with id "${provider.id}" is already registered`, 'WEB_DUPLICATE_PROVIDER')
    }
    const dispose = this.ctx.effect(function* () {
      store.set(provider.id, provider)
      yield () => store.delete(provider.id)
    }, 'web.registerProvider()')
    // ctx.effect's disposer returns Promise<void>; our disposer API is
    // synchronous fire-and-forget — discard the (always-resolved) promise.
    return () => void dispose()
  }

  /**
   * Run one search through the selected provider. Resolves the provider at call
   * time with the selection rules above; throws {@link WebError} when the
   * capability cannot run. The seam enforces `request.maxResults` on the result:
   * if the provider over-returns, `sources[]` is truncated and `truncated` set.
   * @param request - the query and optional result limit.
   * @param signal - optional cancellation signal forwarded to the provider.
   * @returns the provider's results, capped to `request.maxResults`.
   */
  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const providers = resolveSearchProviders(this.searchProviders, this.searchProviderId, this.searchFallbackProviderIds)
    const budgetMs = Math.min(120_000, request.collectionBudgetMs ?? 30_000)
    if (!Number.isFinite(budgetMs) || budgetMs <= 0)
      throw new WebError('invalid search collection budget', 'WEB_PROVIDER_TIMEOUT')
    const end = performance.now() + budgetMs
    const local = new AbortController()
    const workSignal = signal === undefined ? local.signal : AbortSignal.any([signal, local.signal])
    const timeoutError = new WebError('search collection budget exhausted', 'WEB_PROVIDER_TIMEOUT')
    const timer = setTimeout(() => { local.abort(timeoutError) }, budgetMs)
    const localBudgetAborted = (): boolean => local.signal.aborted
    try {
      let lastRecoverable: unknown
      let weakResult: WebSearchResult | undefined
      const exact = preciseSearchAnchors(request.query).length > 0
      let anchored: WebSearchSource[] = []
      let anchoredTruncated = false
      for (const provider of providers) {
        if (signal?.aborted === true) throw signal.reason ?? new WebError('web search was aborted', 'WEB_SEARCH_ABORTED')
        const remaining = Math.floor(end - performance.now())
        if (remaining <= 0 || localBudgetAborted()) { lastRecoverable = timeoutError; break }
        try {
          // Give cooperative providers a small margin to return their own partial
          // discovery before the enclosing service aborts an outstanding transport.
          const providerBudget = Math.max(1, remaining - Math.min(25, Math.ceil(remaining * 0.05)))
          const received = await awaitSearchWork(workSignal, () =>
            provider.search({ ...request, collectionBudgetMs: providerBudget }, workSignal))
          const result = constrainSearchResult(request.query, received)
          signal?.throwIfAborted()
          if (exact) {
            const matched = selectSearchLeads(request.query, result.sources)
            const priorCount = anchored.length
            const combined = [...anchored, ...prioritizeSearchLeads(request.query, matched, 64)]
            anchored = prioritizeSearchLeads(request.query, combined, 64)
            anchoredTruncated ||= result.truncated || combined.length > 64 || matched.length > 64
            const selected = prioritizeSearchLeads(request.query, anchored, request.maxResults ?? 64)
            if (hasSearchLeadQuality(request.query, selected)) {
              return constrainSearchResult(request.query, {
                sources: selected, truncated: anchoredTruncated || anchored.length > selected.length,
                ...(priorCount === 0 && selected.length === result.sources.length && result.content !== undefined
                  ? { content: result.content + '\n\nProvider answer is unverified; selected URLs are discovery leads, not established facts.' } : {}) })
            }
          } else if (hasSearchLeadQuality(request.query, result.sources)) {
            return capSources(result, request.maxResults)
          }
          if (weakResult === undefined || (weakResult.sources.length === 0 && result.sources.length > 0)) weakResult = result
        } catch (error) {
          signal?.throwIfAborted()
          if (localBudgetAborted()) { lastRecoverable = timeoutError; break }
          if (!isRecoverableSearchError(error)) throw error
          lastRecoverable = error
        }
      }
      signal?.throwIfAborted()
      if (anchored.length > 0) {
        const selected = prioritizeSearchLeads(request.query, anchored, request.maxResults ?? 64)
        const missing = missingSearchAnchors(request.query, selected)
        return constrainSearchResult(request.query, {
          sources: selected, truncated: anchoredTruncated || anchored.length > selected.length,
          content: (missing.length > 0 ? 'Partial discovery. Missing exact metadata for: ' + missing.join(', ') + '.'
            : 'Partial discovery. Search qualifiers remain unconfirmed.') + ' Sources are discovery leads only.',
        })
      }
      if (weakResult !== undefined && exact) return constrainSearchResult(request.query, {
        sources: [], truncated: false,
        content: 'No matching exact entity was found. Missing exact metadata for: '
          + preciseSearchAnchors(request.query).join(', ') + '. No evidence was established.',
      })
      if (weakResult !== undefined) {
        const notice = 'Discovery metadata is unconfirmed; inspect relevant original documents.'
        const body = weakResult.content || (weakResult.sources.length === 0 ? 'No results found.' : undefined)
        return capSources({ ...weakResult,
          content: body === notice ? notice : [body, notice].filter(Boolean).join('\n\n'),
        }, request.maxResults)
      }
      throw new WebError(
        `all configured web search providers failed recoverably: ${providers.map(provider => provider.id).join(', ')}`,
        'WEB_PROVIDER_FALLBACK_EXHAUSTED',
        { cause: lastRecoverable },
      )
    } finally { clearTimeout(timer) }
  }

  /**
   * Retrieve one URL through the selected provider. Resolves the provider at
   * call time with the selection rules above; throws {@link WebError} when the
   * capability cannot run. A non-2xx response is a result, not a throw.
   * @param request - the URL plus retrieval options.
   * @param signal - optional cancellation signal forwarded to the provider.
   * @returns the retrieval outcome; non-2xx responses resolve descriptively.
   */
  async fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    const provider = resolveProvider({
      providers: this.fetchProviders,
      ...this.fetchProviderId !== undefined ? { configuredId: this.fetchProviderId } : {},
    })
    return provider.fetch(request, signal)
  }

  /** Resolve the first explicitly configured search provider supporting this structured capability.
   * @param request - Bounded manufacturer query and collection deadline budget.
   * @param signal - Optional cancellation signal.
   * @returns Candidate manufacturer metadata, or undefined when unavailable.
   */
  async lookupManufacturer(request: ManufacturerLookupRequest, signal?: AbortSignal): Promise<ManufacturerLookupResult | undefined> {
    signal?.throwIfAborted()
    const providers = resolveSearchProviders(this.searchProviders, this.searchProviderId, this.searchFallbackProviderIds)
    const provider = providers.find(item => item.lookupManufacturer !== undefined)
    if (provider?.lookupManufacturer === undefined) return undefined
    return provider.lookupManufacturer(request, signal)
  }

  /** Resolve the same configured provider; legacy absence is never a validated negative.
   * @param request - Literal manufacturer name and bounded collection budget.
   * @param signal - Parent cancellation.
   * @returns Structured lookup outcome, not publisher authority.
   */
  async lookupManufacturerOutcome(request: ManufacturerLookupRequest, signal?: AbortSignal): Promise<ManufacturerLookupOutcome> {
    signal?.throwIfAborted()
    const providers = resolveSearchProviders(this.searchProviders, this.searchProviderId, this.searchFallbackProviderIds)
    const provider = providers.find(item => item.lookupManufacturer !== undefined || item.lookupManufacturerOutcome !== undefined)
    if (provider?.lookupManufacturerOutcome !== undefined) return provider.lookupManufacturerOutcome(request, signal)
    const result = await provider?.lookupManufacturer?.(request, signal)
    return result === undefined ? { kind: 'unavailable' } : { kind: 'match', result }
  }

  /**
   * Resolve at most one literal shorter name in the exact same configured
   * provider object. Scope change, provider replacement or unavailability ends
   * the transaction; no failover receives the shorter name.
   * @param request - Literal manufacturer and bounded collection budget.
   * @param allowShorter - Caller already established public document intent.
   * @param signal - Parent cancellation.
   * @returns Final literal name and typed lookup outcome.
   */
  async resolveManufacturer(request: ManufacturerLookupRequest, allowShorter: boolean,
    signal?: AbortSignal): Promise<ManufacturerResolution> {
    signal?.throwIfAborted()
    const name = request.manufacturer
    const unavailable = (): ManufacturerResolution => ({ queriedName: name, outcome: { kind: 'unavailable' } })
    if (!Number.isFinite(request.collectionBudgetMs) || request.collectionBudgetMs <= 0
      || name.length < 2 || name.length > 60 || !/^[\p{L}\p{N}][\p{L}\p{N} .&-]*$/u.test(name)
      || name.split(/\s+/u).length > 5) return unavailable()
    const select = () => resolveSearchProviders(this.searchProviders, this.searchProviderId, this.searchFallbackProviderIds)
      .find(item => item.lookupManufacturer !== undefined || item.lookupManufacturerOutcome !== undefined)
    const provider = select()
    if (provider === undefined) return unavailable()
    const budget = Math.min(3000, request.collectionBudgetMs)
    const end = performance.now() + budget
    const timer = AbortSignal.timeout(Math.ceil(budget))
    const local = signal === undefined ? timer : AbortSignal.any([signal, timer])
    const current = (): boolean => {
      try { return !local.aborted && select() === provider && this.searchProviders.get(provider.id) === provider }
      catch { return false }
    }
    const lookup = async (manufacturer: string): Promise<ManufacturerLookupOutcome> => {
      const remaining = Math.floor(end - performance.now())
      if (remaining <= 0 || !current()) return { kind: 'unavailable' }
      try {
        const outcome = await awaitSearchWork(local, async () => {
          const args = { manufacturer, collectionBudgetMs: remaining }
          if (provider.lookupManufacturerOutcome !== undefined) return provider.lookupManufacturerOutcome(args, local)
          const result = await provider.lookupManufacturer?.(args, local)
          return result === undefined ? { kind: 'unavailable' } as const : { kind: 'match', result } as const
        })
        signal?.throwIfAborted()
        return current() ? outcome : { kind: 'unavailable' }
      } catch { signal?.throwIfAborted(); return { kind: 'unavailable' } }
    }
    const first = await lookup(name)
    const parts = name.split(/\s+/u)
    const prefix = parts.slice(0, -1).join(' ')
    if (!allowShorter || first.kind !== 'no_exact' || parts.length < 2 || prefix.length < 2
      || (parts.at(-1)?.length ?? 0) < 2 || !current()) return { queriedName: name, outcome: first }
    const second = await lookup(prefix)
    return { queriedName: prefix, outcome: second }
  }
}

interface ResolvableProvider {
  readonly id: string
  available(): boolean
}

/** Resolve the selected provider or throw the matching {@link WebError}. */
function resolveProvider<P extends ResolvableProvider>(selection: Selection<P>): P {
  const { configuredId, providers } = selection
  if (configuredId !== undefined) {
    const provider = providers.get(configuredId)
    if (!provider) {
      throw new WebError(`configured web provider "${configuredId}" is not registered`, 'WEB_PROVIDER_CONFIGURED_MISSING')
    }
    if (!provider.available()) {
      throw new WebError(`configured web provider "${configuredId}" is registered but unavailable`, 'WEB_PROVIDER_CONFIGURED_UNAVAILABLE')
    }
    return provider
  }
  const usable = [...providers.values()].filter(provider => provider.available())
  const [single] = usable
  if (single === undefined) {
    throw new WebError('no usable web provider is registered', 'WEB_PROVIDER_UNAVAILABLE')
  }
  if (usable.length > 1) {
    const ids = usable.map(provider => provider.id).join(', ')
    throw new WebError(`multiple usable web providers are registered (${ids}); configure one explicitly`, 'WEB_PROVIDER_AMBIGUOUS')
  }
  return single
}

/** Provider failures that are safe to retry through a configured fallback. */
const RECOVERABLE_SEARCH_CODES = new Set([
  'WEB_PROVIDER_QUOTA',
  'WEB_PROVIDER_RATE_LIMIT',
  'WEB_PROVIDER_AUTH',
  'WEB_PROVIDER_TIMEOUT',
  'WEB_PROVIDER_UNAVAILABLE',
  'WEB_PROVIDER_CONFIGURED_UNAVAILABLE',
  'WEB_PROVIDER_TRANSIENT',
])

/** Resolve the configured primary followed by usable, explicitly ordered fallbacks. */
function resolveSearchProviders(
  providers: ReadonlyMap<string, WebSearchProvider>,
  configuredId: string | undefined,
  fallbackIds: readonly string[],
): WebSearchProvider[] {
  if (configuredId === undefined) return [resolveProvider({ providers })]
  const primary = providers.get(configuredId)
  if (primary === undefined) {
    throw new WebError(`configured web provider "${configuredId}" is not registered`, 'WEB_PROVIDER_CONFIGURED_MISSING')
  }
  const resolved = primary.available() ? [primary] : []
  for (const id of fallbackIds) {
    if (id === configuredId) continue
    const provider = providers.get(id)
    if (provider?.available() === true) resolved.push(provider)
  }
  if (resolved.length === 0) {
    throw new WebError(`configured web provider "${configuredId}" is registered but unavailable`, 'WEB_PROVIDER_CONFIGURED_UNAVAILABLE')
  }
  return resolved
}

/** Return whether a provider failure can safely trigger the next search route. */
function isRecoverableSearchError(error: unknown): boolean {
  if (error instanceof WebError && RECOVERABLE_SEARCH_CODES.has(error.code)) return true
  if (error instanceof Error) {
    return /(?:credit|quota|rate.?limit|too many requests|timeout|temporar(?:y|ily)|unavailable|401|403|429)/i.test(error.message)
  }
  return false
}

function parseProviderIds(value: string | undefined): readonly string[] {
  return value === undefined ? [] : value.split(',').map(id => id.trim()).filter(Boolean)
}

/** Enforce `maxResults` on a search result: truncate `sources[]` and flag it. */
function capSources(result: WebSearchResult, maxResults: number | undefined): WebSearchResult {
  if (maxResults === undefined || result.sources.length <= maxResults) return result
  return { ...result, sources: result.sources.slice(0, maxResults), truncated: true }
}

export default WebRuntime
