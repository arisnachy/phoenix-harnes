import { describe, expect, it } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import WebRuntime, {
  WebError,
  type WebFetchProvider,
  type WebFetchResult,
  type WebSearchProvider,
  type WebSearchRequest,
  type WebSearchResult,
} from '@phoenix-ai/dsh-web'

/** A scripted search provider for contract tests. */
function makeSearchProvider(
  id: string,
  available: boolean,
  search: (request: WebSearchRequest) => Promise<WebSearchResult>,
): WebSearchProvider {
  return { id, available: () => available, search: request => search(request) }
}

function makeFetchProvider(id: string, available: boolean, result: WebFetchResult): WebFetchProvider {
  return { id, available: () => available, fetch: () => Promise.resolve(result) }
}

const available = true
const unavailable = false

function searchResult(marker: string, overrides: Partial<WebSearchResult> = {}): WebSearchResult {
  return { content: marker, sources: [], truncated: false, ...overrides }
}

function fetchResult(marker: string): WebFetchResult {
  return { url: 'https://example.com', statusCode: 200, body: { kind: 'text', content: marker }, truncated: false }
}

/** Mount a WebRuntime on a fresh root context with the given config. */
async function mountWeb(config: ConstructorParameters<typeof WebRuntime>[1] = {}): Promise<{ ctx: Context; web: WebRuntime }> {
  const ctx = new Context()
  await ctx.plugin(WebRuntime, config)
  return { ctx, web: ctx.web }
}

describe('WebRuntime registration', () => {
  it('registers a search provider and unregisters it via the returned disposer', async () => {
    const { web } = await mountWeb()

    const dispose = web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    await expect(web.search({ query: 'q' })).resolves.toMatchObject({ content: 'exa\n\nDiscovery metadata is unconfirmed; inspect relevant original documents.' })

    dispose()
    await expect(web.search({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_UNAVAILABLE' }))
  })

  it('throws WEB_DUPLICATE_PROVIDER on a duplicate search id', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    expect(() => web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa')))))
      .toThrow(expect.objectContaining({ code: 'WEB_DUPLICATE_PROVIDER' }))
  })

  it('keeps search and fetch id namespaces independent', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('shared', available, () => Promise.resolve(searchResult('shared'))))
    expect(() => web.registerFetchProvider(makeFetchProvider('shared', available, fetchResult('shared')))).not.toThrow()
  })

  it('disposes provider registrations when the contributing fiber is disposed (HMR safety)', async () => {
    const { ctx, web } = await mountWeb()
    const fiber = await ctx.plugin(Object.assign((inner: Context) => {
      inner.web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    }, { inject: ['web'] }))
    await expect(web.search({ query: 'q' })).resolves.toMatchObject({ content: 'exa\n\nDiscovery metadata is unconfirmed; inspect relevant original documents.' })
    await fiber.dispose()
    await expect(web.search({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_UNAVAILABLE' }))
  })
})

describe('WebRuntime execution resolution', () => {
  it('throws WEB_PROVIDER_UNAVAILABLE when nothing is registered', async () => {
    const { web } = await mountWeb()
    await expect(web.search({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_UNAVAILABLE' }))
  })

  it('throws WEB_PROVIDER_UNAVAILABLE when providers exist but none are usable', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', unavailable, () => Promise.resolve(searchResult('exa'))))
    await expect(web.search({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_UNAVAILABLE' }))
  })

  it('throws WEB_PROVIDER_CONFIGURED_MISSING for an unregistered configured id', async () => {
    const { web } = await mountWeb({ searchProvider: 'perplexity' })
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    await expect(web.search({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_CONFIGURED_MISSING' }))
  })

  it('throws WEB_PROVIDER_CONFIGURED_UNAVAILABLE for an unusable configured id', async () => {
    const { web } = await mountWeb({ searchProvider: 'exa' })
    web.registerSearchProvider(makeSearchProvider('exa', unavailable, () => Promise.resolve(searchResult('exa'))))
    await expect(web.search({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_CONFIGURED_UNAVAILABLE' }))
  })

  it('throws WEB_PROVIDER_AMBIGUOUS rather than picking by order', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    web.registerSearchProvider(makeSearchProvider('perplexity', available, () => Promise.resolve(searchResult('perplexity'))))
    await expect(web.search({ query: 'q' })).rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_AMBIGUOUS' }))
  })

  it('runs the configured provider even when another usable provider is registered', async () => {
    const { web } = await mountWeb({ searchProvider: 'perplexity' })
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    web.registerSearchProvider(makeSearchProvider('perplexity', available, () => Promise.resolve(searchResult('perplexity'))))
    await expect(web.search({ query: 'q' })).resolves.toMatchObject({ content: 'perplexity\n\nDiscovery metadata is unconfirmed; inspect relevant original documents.' })
  })

  it('falls back to the configured free provider after a recoverable primary failure', async () => {
    const { web } = await mountWeb({ searchProvider: 'deepseek', searchFallbackProviders: ['browser'] })
    web.registerSearchProvider(makeSearchProvider('deepseek', available, async () => {
      throw new Error('Error: This request requires more credits, or fewer max_tokens. You requested up to 65536 tokens, but can only afford 1185.')
    }))
    web.registerSearchProvider(makeSearchProvider('browser', available, () => Promise.resolve(searchResult('browser'))))
    const fallback = await web.search({ query: 'q' })
    expect(fallback.content).toContain('browser')
    expect(fallback.content).toContain('unconfirmed')
  })

  it('ignores unusable providers when auto-selecting', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    web.registerSearchProvider(makeSearchProvider('perplexity', unavailable, () => Promise.resolve(searchResult('perplexity'))))
    await expect(web.search({ query: 'q' })).resolves.toMatchObject({ content: 'exa\n\nDiscovery metadata is unconfirmed; inspect relevant original documents.' })
  })

  it('does not let registration order change auto-selection', async () => {
    const a = await mountWeb()
    a.web.registerSearchProvider(makeSearchProvider('exa', unavailable, () => Promise.resolve(searchResult('exa'))))
    a.web.registerSearchProvider(makeSearchProvider('perplexity', available, () => Promise.resolve(searchResult('perplexity'))))
    await expect(a.web.search({ query: 'q' })).resolves.toMatchObject({ content: 'perplexity\n\nDiscovery metadata is unconfirmed; inspect relevant original documents.' })

    const b = await mountWeb()
    b.web.registerSearchProvider(makeSearchProvider('perplexity', available, () => Promise.resolve(searchResult('perplexity'))))
    b.web.registerSearchProvider(makeSearchProvider('exa', unavailable, () => Promise.resolve(searchResult('exa'))))
    await expect(b.web.search({ query: 'q' })).resolves.toMatchObject({ content: 'perplexity\n\nDiscovery metadata is unconfirmed; inspect relevant original documents.' })
  })

  it('runs the selected provider and returns its result', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(
      searchResult('exa', { content: 'answer', sources: [{ url: 'https://a' }] }),
    )))
    const result = await web.search({ query: 'q' })
    expect(result.content).toBe('answer\n\nDiscovery metadata is unconfirmed; inspect relevant original documents.')
    expect(result.sources).toEqual([{ url: 'https://a' }])
  })

  it('propagates the abort signal to the provider', async () => {
    const { web } = await mountWeb()
    const seen: (AbortSignal | undefined)[] = []
    web.registerSearchProvider({
      id: 'exa',
      available: () => available,
      search: (_request, signal) => { seen.push(signal); return Promise.resolve(searchResult('exa')) },
    })
    const controller = new AbortController()
    await web.search({ query: 'q' }, controller.signal)
    expect(seen[0]).toBeInstanceOf(AbortSignal)
    expect(seen[0]).not.toBe(controller.signal)
    const reason = new Error('Fixture caller stop')
    controller.abort(reason)
    expect(seen[0]?.reason).toBe(reason)
  })
})

describe('WebRuntime maxResults enforcement', () => {
  it('truncates sources and sets truncated when a provider over-returns', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa', {
      sources: [{ url: 'https://1' }, { url: 'https://2' }, { url: 'https://3' }],
    }))))
    const result = await web.search({ query: 'q', maxResults: 2 })
    expect(result.sources).toHaveLength(2)
    expect(result.truncated).toBe(true)
  })

  it('leaves truncated false when within the bound', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa', {
      sources: [{ url: 'https://1' }],
    }))))
    const result = await web.search({ query: 'q', maxResults: 8 })
    expect(result.sources).toHaveLength(1)
    expect(result.truncated).toBe(false)
  })

  it('does not bound when maxResults is omitted', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa', {
      sources: [{ url: 'https://1' }, { url: 'https://2' }],
    }))))
    const result = await web.search({ query: 'q' })
    expect(result.sources).toHaveLength(2)
    expect(result.truncated).toBe(false)
  })
})

describe('WebRuntime fetch capability', () => {
  it('resolves and runs the fetch provider independently of search', async () => {
    const { web } = await mountWeb()
    web.registerFetchProvider(makeFetchProvider('http', available, fetchResult('http')))
    const result = await web.fetch({ url: 'https://example.com' })
    expect(result.body.content).toBe('http')
    expect(result.statusCode).toBe(200)
  })

  it('throws WEB_PROVIDER_UNAVAILABLE for fetch when no fetch provider is registered', async () => {
    const { web } = await mountWeb()
    web.registerSearchProvider(makeSearchProvider('exa', available, () => Promise.resolve(searchResult('exa'))))
    await expect(web.fetch({ url: 'https://example.com' })).rejects.toThrow(
      expect.objectContaining({ code: 'WEB_PROVIDER_UNAVAILABLE' }),
    )
  })
})

describe('WebError', () => {
  it('is a HarnessError carrying its code', () => {
    const error = new WebError('boom', 'WEB_INVALID_URL')
    expect(error.code).toBe('WEB_INVALID_URL')
    expect(error.name).toBe('WebError')
  })
})

it('tries only explicitly configured fallback providers after low-quality primary discovery', async () => {
  const { web } = await mountWeb({ searchProvider: 'primary', searchFallbackProviders: ['alternate'] })
  const seen: string[] = []
  const add = (id: string, title: string) => web.registerSearchProvider(makeSearchProvider(id, available, async () => {
    seen.push(id)
    return { sources: [{ title, url: 'https://' + id + '.test/doc.pdf' }], truncated: false }
  }))
  add('primary', 'ABC-123-Y datasheet')
  add('alternate', 'ABC-123-X datasheet')
  add('not-configured', 'ABC-123-X datasheet')
  await expect(web.search({ query: 'ABC-123-X datasheet' })).resolves.toEqual({
    sources: [{ title: 'ABC-123-X datasheet', url: 'https://alternate.test/doc.pdf' }], truncated: false,
  })
  expect(seen).toEqual(['primary', 'alternate'])
})
it('retains precise lead from primary when configured alternate supplies another entity', async () => {
  const { web } = await mountWeb({ searchProvider: 'primary', searchFallbackProviders: ['alternate'] })
  web.registerSearchProvider(makeSearchProvider('primary', available, async () => ({
    sources: [{ url: 'https://one.test/doc', title: 'ABC-123-X manual' }], truncated: false,
  })))
  web.registerSearchProvider(makeSearchProvider('alternate', available, async () => ({
    sources: [{ url: 'https://two.test/doc', title: 'DEF-456-Z manual' }], truncated: false,
  })))
  const result = await web.search({ query: 'ABC-123-X and DEF-456-Z', maxResults: 2 })
  expect(result.sources.map(source => source.url)).toEqual(['https://one.test/doc', 'https://two.test/doc'])
  const capped = await web.search({ query: 'ABC-123-X and DEF-456-Z', maxResults: 1 })
  expect(capped.sources).toHaveLength(1)
  expect(capped.content).toContain('Missing exact metadata for: DEF-456-Z')
  expect(capped.truncated).toBe(true)
})

it('does not return a partial result after user cancellation during the alternate route', async () => {
  const { web } = await mountWeb({ searchProvider: 'primary', searchFallbackProviders: ['alternate'] })
  const controller = new AbortController()
  const stop = new Error('Fixture user cancellation')
  web.registerSearchProvider(makeSearchProvider('primary', available, async () => ({
    sources: [{ url: 'https://one.test/doc', title: 'ABC-123-X manual' }], truncated: false,
  })))
  web.registerSearchProvider(makeSearchProvider('alternate', available, async () => {
    controller.abort(stop)
    return { sources: [{ url: 'https://two.test/doc', title: 'DEF-456-Z manual' }], truncated: false }
  }))
  await expect(web.search({ query: 'ABC-123-X and DEF-456-Z' }, controller.signal)).rejects.toBe(stop)
})
it('does not return a wrong precise sibling or its provider answer after all routes', async () => {
  const { web } = await mountWeb({ searchProvider: 'primary', searchFallbackProviders: ['alternate'] })
  for (const id of ['primary', 'alternate']) web.registerSearchProvider(makeSearchProvider(id, available, async () => ({
    content: 'WRONG SIBLING CLAIM',
    sources: [{ title: 'ABC-123-Y manual', url: 'https://' + id + '.test/wrong' }], truncated: false,
  })))
  const result = await web.search({ query: 'ABC-123-X manual' })
  expect(result.sources).toEqual([])
  expect(result.content).toContain('Missing exact metadata for: ABC-123-X')
  expect(result.content).not.toContain('WRONG SIBLING CLAIM')
})

it('retains completed precise leads on the service deadline and never starts a third route after expiry', async () => {
  const { web } = await mountWeb({ searchProvider: 'primary', searchFallbackProviders: ['alternate', 'third'] })
  const seen: string[] = []
  web.registerSearchProvider(makeSearchProvider('primary', available, async () => {
    seen.push('primary')
    return { sources: [{ title: 'ABC-123-X guide', url: 'https://one.test/doc' }], truncated: false }
  }))
  web.registerSearchProvider(makeSearchProvider('alternate', available, async () => {
    seen.push('alternate')
    return new Promise(() => {})
  }))
  web.registerSearchProvider(makeSearchProvider('third', available, async () => {
    seen.push('third')
    return { sources: [], truncated: false }
  }))
  const result = await web.search({ query: 'ABC-123-X and DEF-456-Z', collectionBudgetMs: 100 })
  expect(seen).toEqual(['primary', 'alternate'])
  expect(result.sources).toHaveLength(1)
  expect(result.content).toContain('Missing exact metadata for: DEF-456-Z')
})
it('sole generic provider preserves weak discovery without calling it a verified answer', async () => {
  const { web } = await mountWeb({ searchProvider: 'primary' })
  web.registerSearchProvider(makeSearchProvider('primary', available, async () => ({
    sources: [{ url: 'https://news.test/story', title: 'Political news' }],
    content: 'Potential but unsupported provider answer', truncated: false,
  })))
  const result = await web.search({ query: 'orchid cultivation' })
  expect(result.sources).toEqual([{ url: 'https://news.test/story', title: 'Political news' }])
  expect(result.content).toContain('Potential but unsupported provider answer')
  expect(result.content).toContain('unconfirmed')
})

it('retains an exact provider answer only as unverified discovery commentary', async () => {
  const { web } = await mountWeb({ searchProvider: 'primary' })
  web.registerSearchProvider(makeSearchProvider('primary', available, async () => ({
    sources: [{ url: 'https://one.test/manual', title: 'ABC-123-X manual' }],
    content: 'Provider says unsupported performance claim', truncated: false,
  })))
  const result = await web.search({ query: 'ABC-123-X manual' })
  expect(result.sources).toEqual([{ url: 'https://one.test/manual', title: 'ABC-123-X manual' }])
  expect(result.content).toContain('Provider says unsupported performance claim')
  expect(result.content).toContain('unverified')
})

it('enforces local domain/suffix constraints on exact and weak results before returning provider content', async () => {
  const { web } = await mountWeb({ searchProvider: 'primary' })
  web.registerSearchProvider(makeSearchProvider('primary', available, async () => ({
    content: 'Untrusted claim from a mixed source set',
    sources: [
      { url: 'https://unrelated.example/orion-ii.pdf', title: 'Orion II datasheet' },
      { url: 'https://vendor.example.bad/orion-ii.pdf', title: 'Orion II datasheet' },
      { url: 'https://vendor.example/orion-ii.html', title: 'Orion II datasheet' },
      { url: 'https://docs.vendor.example/orion-ii.pdf', title: 'Orion II datasheet' },
    ], truncated: false,
  })))
  const exact = await web.search({ query: 'Orion-II datasheet site:vendor.example filetype:pdf' })
  expect(exact.sources.map(source => source.url)).toEqual(['https://docs.vendor.example/orion-ii.pdf'])
  expect(exact.content).toContain('actual MIME is unverified')
  expect(exact.content).not.toContain('Untrusted claim')
  const weak = await web.search({ query: 'annual report site:elsewhere.example filetype:pdf' })
  expect(weak.sources).toEqual([])
  expect(weak.content).not.toContain('Untrusted claim')
  expect(weak.content).toContain('unconfirmed')
})

it('does not imply that a returned result fulfilled an unsupported date qualifier', async () => {
  const { web } = await mountWeb({ searchProvider: 'primary' })
  web.registerSearchProvider(makeSearchProvider('primary', available, async () => ({
    sources: [{ url: 'https://vendor.example/orion-ii.pdf', title: 'Orion II datasheet' }], truncated: false,
  })))
  const result = await web.search({ query: 'Orion-II datasheet after:2026-01-01' })
  expect(result.sources).toHaveLength(1)
  expect(result.content).toContain('Unsupported search qualifiers are unconfirmed: after.')
  expect(result.content).toContain('Partial discovery')
})

it.each(['same', 'unavailable', 'replacement'] as const)('pins one manufacturer transaction across provider state: %s', async (mode) => {
  const { web } = await mountWeb({ searchProvider: 'primary', searchFallbackProviders: ['alternate'] })
  const calls: string[] = []
  let primaryAvailable = true
  const fallback: WebSearchProvider = {
    ...makeSearchProvider('alternate', true, async () => ({ sources: [], truncated: false })),
    lookupManufacturerOutcome: async (request) => {
      calls.push('B:' + request.manufacturer)
      return { kind: 'no_exact' }
    },
  }
  web.registerSearchProvider(fallback)
  const primary: WebSearchProvider = {
    ...makeSearchProvider('primary', true, async () => ({ sources: [], truncated: false })),
    available: () => primaryAvailable,
    lookupManufacturerOutcome: async (request) => {
      calls.push('A:' + request.manufacturer)
      if (calls.length === 1) {
        if (mode === 'unavailable') primaryAvailable = false
        if (mode === 'replacement') {
          dispose()
          // The registry disposer is synchronous fire-and-forget; allow its
          // own microtask to settle before replacing the same configured id.
          await Promise.resolve()
          web.registerSearchProvider({ ...fallback, id: 'primary' })
        }
        return { kind: 'no_exact' }
      }
      return { kind: 'match', result: { entityId: 'Q1', website: 'https://acme.example/', source: 'https://www.wikidata.org/wiki/Q1' } }
    },
  }
  const dispose = web.registerSearchProvider(primary)
  const resolution = await web.resolveManufacturer({ manufacturer: 'Acme Devices', collectionBudgetMs: 1000 }, true)
  expect(calls).toEqual(mode === 'same' ? ['A:Acme Devices', 'A:Acme'] : ['A:Acme Devices'])
  expect(resolution.outcome.kind).toBe(mode === 'same' ? 'match' : 'unavailable')
  expect(resolution.queriedName).toBe(mode === 'same' ? 'Acme' : 'Acme Devices')
})

it('does not attempt a shorter manufacturer or a fallback after collection timeout', async () => {
  const { web } = await mountWeb({ searchProvider: 'primary', searchFallbackProviders: ['alternate'] })
  const calls: string[] = []
  let providedSignal: AbortSignal | undefined
  web.registerSearchProvider({
    ...makeSearchProvider('primary', true, async () => ({ sources: [], truncated: false })),
    lookupManufacturerOutcome: async (request, signal) => {
      calls.push('A:' + request.manufacturer)
      providedSignal = signal
      return new Promise(() => {})
    },
  })
  web.registerSearchProvider({
    ...makeSearchProvider('alternate', true, async () => ({ sources: [], truncated: false })),
    lookupManufacturerOutcome: async (request) => {
      calls.push('B:' + request.manufacturer)
      return { kind: 'no_exact' }
    },
  })
  const result = await web.resolveManufacturer({ manufacturer: 'Acme Devices', collectionBudgetMs: 50 }, true)
  expect(result).toEqual({ queriedName: 'Acme Devices', outcome: { kind: 'unavailable' } })
  expect(calls).toEqual(['A:Acme Devices'])
  expect(providedSignal?.aborted).toBe(true)
})
