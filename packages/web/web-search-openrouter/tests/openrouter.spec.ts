import { Context } from '@phoenix-ai/cordis'
import { SettingsProvider, type SettingsNamespace } from '@phoenix-ai/dsh-settings'
import WebRuntime from '@phoenix-ai/dsh-web'
import * as openRouterPlugin from '@phoenix-ai/dsh-web-search-openrouter'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  mapOpenRouterResponse,
  OpenRouterSearchProvider,
  OPENROUTER_SEARCH_PROVIDER_ID,
} from '@phoenix-ai/dsh-web-search-openrouter'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('OpenRouterSearchProvider', () => {
  it('uses the current server-tool contract and maps standardized citations', async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (typeof init?.body !== 'string') throw new Error('expected a JSON request body')
      const body = JSON.parse(init.body) as {
        tools: unknown[]
        model: string
      }
      expect(body.model).toBe('openrouter/auto')
      expect(body.tools).toEqual([{
        type: 'openrouter:web_search',
        parameters: { engine: 'auto', max_results: 3, max_total_results: 3 },
      }])
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer secret')
      return new Response(JSON.stringify({
        choices: [{ message: {
          content: 'Grounded answer',
          annotations: [
            { type: 'url_citation', url_citation: { url: 'https://a.test/story', title: 'A', content: 'Excerpt' } },
            { type: 'url_citation', url_citation: { url: 'https://a.test/story', title: 'duplicate' } },
            { type: 'url_citation', url_citation: { url: 'not-a-url' } },
          ],
        } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const provider = new OpenRouterSearchProvider(() => ({
      apiKey: 'secret',
      baseURL: 'https://openrouter.ai/api/v1',
      model: 'openrouter/auto',
    }))

    expect(provider.id).toBe(OPENROUTER_SEARCH_PROVIDER_ID)
    await expect(provider.search({ query: 'phoenix', maxResults: 3 })).resolves.toEqual({
      content: 'Grounded answer',
      sources: [{ url: 'https://a.test/story', title: 'A', snippet: 'Excerpt' }],
      truncated: false,
    })
  })

  it('resolves the managed OpenRouter credential per request without returning it', async () => {
    const authorizationHeaders: string[] = []
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      authorizationHeaders.push(new Headers(init?.headers).get('authorization') ?? '')
      return new Response(JSON.stringify({ choices: [{ message: { annotations: [] } }] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    let key = 'first'
    const provider = new OpenRouterSearchProvider(() => ({
      resolveApiKey: async () => key,
      apiKeyEnv: 'OPENROUTER_API_KEY',
      baseURL: 'https://openrouter.ai/api/v1/',
      model: 'openrouter/auto',
    }))
    await provider.search({ query: 'one' })
    key = 'second'
    await provider.search({ query: 'two' })
    expect(authorizationHeaders).toEqual(['Bearer first', 'Bearer second'])
  })

  it('fails with an actionable missing-credential error', async () => {
    const provider = new OpenRouterSearchProvider(() => ({
      resolveApiKey: async () => undefined,
      apiKeyEnv: 'OPENROUTER_API_KEY',
      baseURL: 'https://openrouter.ai/api/v1',
      model: 'openrouter/auto',
    }))
    await expect(provider.search({ query: 'q' })).rejects.toSatisfy((error: unknown) => {
      return error instanceof Error
        && 'code' in error
        && error.code === 'WEB_PROVIDER_CREDENTIAL_MISSING'
        && error.message.includes('Settings > Models')
    })
  })
})

describe('mapOpenRouterResponse', () => {
  it('accepts an empty result without inventing citations', () => {
    expect(mapOpenRouterResponse({})).toEqual({ sources: [], truncated: false })
    expect(mapOpenRouterResponse({ choices: [{ message: { content: '' } }] })).toEqual({ sources: [], truncated: false })
  })
})

const fixtureOptions = {
  apiKey: 'synthetic-key',
  baseURL: 'https://search.fixture.test/v1',
  model: 'fixture-model',
}

function stubSearchWith(factory: () => Response | Promise<Response>) {
  const mock = vi.fn(factory)
  vi.stubGlobal('fetch', mock)
  return mock
}

describe('OpenRouter search runtime boundaries', () => {
  it('publishes availability only for a valid endpoint, model, and credential source', () => {
    expect(new OpenRouterSearchProvider(() => fixtureOptions).available()).toBe(true)
    expect(new OpenRouterSearchProvider(() => ({ ...fixtureOptions, apiKey: '' })).available()).toBe(false)
    expect(new OpenRouterSearchProvider(() => ({ ...fixtureOptions, baseURL: 'invalid' })).available()).toBe(false)
    expect(new OpenRouterSearchProvider(() => ({ ...fixtureOptions, model: '' })).available()).toBe(false)
    expect(new OpenRouterSearchProvider(() => ({
      ...fixtureOptions, apiKey: '', resolveApiKey: async () => 'managed',
    })).available()).toBe(true)
  })

  it.each([
    [{ error: 'upstream denied' }, 'upstream denied'],
    [{ error: { message: 'nested detail' } }, 'nested detail'],
    [{ message: 'top-level detail' }, 'top-level detail'],
    [{ error: '' }, 'HTTP 401'],
    [{}, 'HTTP 401'],
  ] as const)('normalizes a rejected request without inventing citations', async (body, message) => {
    stubSearchWith(() => new Response(JSON.stringify(body), { status: 401 }))
    await expect(new OpenRouterSearchProvider(() => fixtureOptions).search({ query: 'q' }))
      .rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR', message: expect.stringContaining(message) })
  })

  it.each([200, 503])('handles malformed JSON on HTTP %s', async (status) => {
    stubSearchWith(() => new Response('not JSON', { status }))
    await expect(new OpenRouterSearchProvider(() => fixtureOptions).search({ query: 'q' }))
      .rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR', message: expect.stringContaining(
        status === 200 ? 'unprocessable response' : 'HTTP 503',
      ) })
  })

  it('does not contact the provider on credential failure or cancellation', async () => {
    const fetchMock = stubSearchWith(() => new Response('{}'))
    const abort = new AbortController()
    const resource = new OpenRouterSearchProvider(() => ({
      ...fixtureOptions, apiKey: '',
      resolveApiKey: async () => { throw new Error('fixture credential unavailable') },
    }))
    await expect(resource.search({ query: 'q' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    abort.abort('caller canceled')
    await expect(resource.search({ query: 'q' }, abort.signal)).rejects.toMatchObject({ code: 'WEB_ABORTED' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('distinguishes a transport failure from an intentional abort', async () => {
    const mock = stubSearchWith(() => Promise.reject(new Error('fixture socket failure')))
    const provider = new OpenRouterSearchProvider(() => fixtureOptions)
    await expect(provider.search({ query: 'q' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    mock.mockRejectedValueOnce(new DOMException('fixture abort', 'AbortError'))
    await expect(provider.search({ query: 'q' })).rejects.toMatchObject({ code: 'WEB_ABORTED' })
    expect(mock).toHaveBeenCalledTimes(2)
  })

  it.each([200, 429])('classifies body-read cancellation on HTTP %s', async (status) => {
    stubSearchWith(() => new Response(new ReadableStream({
      start(controller) { controller.error(new DOMException('body canceled', 'AbortError')) },
    }), { status }))
    await expect(new OpenRouterSearchProvider(() => fixtureOptions).search({ query: 'q' }))
      .rejects.toMatchObject({ code: 'WEB_ABORTED' })
  })

  it('keeps only a valid citation when title and snippet are empty', () => {
    const annotation = (url: string) => ({
      type: 'url_citation' as const, url_citation: { url, title: '', content: '' },
    })
    expect(mapOpenRouterResponse({
      choices: [{ message: { annotations: [annotation(''), annotation('https://a.test/source')] } }],
    }).sources).toEqual([{ url: 'https://a.test/source' }])
  })
})

describe('OpenRouter plugin lifecycle', () => {
  it('registers the configured offline-tested seam and disposes its provider', async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: OPENROUTER_SEARCH_PROVIDER_ID })
    const fiber = ctx.plugin(openRouterPlugin, fixtureOptions)
    await fiber.await()
    try {
      await expect(ctx.web.search({ query: 'fixture query' })).resolves.toEqual({
        content: 'No results found.\n\nDiscovery metadata is unconfirmed; inspect relevant original documents.',
        sources: [], truncated: false,
      })
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
        'https://search.fixture.test/v1/chat/completions', expect.objectContaining({ redirect: 'error' }),
      )
    } finally {
      await fiber.dispose()
    }
    await expect(ctx.web.search({ query: 'fixture query' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_CONFIGURED_MISSING' })
  })
})

class MemorySearchSettings extends SettingsProvider {
  private values: Record<string, unknown> = {}

  get writable(): boolean { return true }

  protected load(): Promise<Record<string, unknown>> {
    return Promise.resolve(structuredClone(this.values))
  }

  protected persist(ns: SettingsNamespace, value: Record<string, unknown>): Promise<void> {
    this.values[ns] = structuredClone(value)
    return Promise.resolve()
  }
}

it('uses launch defaults, then switches to live settings and managed credential lookup', async () => {
  vi.stubEnv('OPENROUTER_API_KEY', 'synthetic-env-key')
  const requests: { endpoint: string; model: unknown; authorization: string | null }[] = []
  vi.stubGlobal('fetch', vi.fn(async (endpoint: string, init: RequestInit) => {
    if (typeof init.body !== 'string') throw new Error('Expected a JSON payload')
    requests.push({
      endpoint, model: (JSON.parse(init.body) as { model: unknown }).model,
      authorization: new Headers(init.headers).get('authorization'),
    })
    return new Response('{}')
  }))
  const ctx = new Context()
  await ctx.plugin(WebRuntime, { searchProvider: OPENROUTER_SEARCH_PROVIDER_ID })
  const settings = ctx.plugin(MemorySearchSettings)
  await settings.await()
  await ctx.plugin(openRouterPlugin, {}).await()
  try {
    await ctx.web.search({ query: 'fixture' })
    const resolve = vi.fn(async () => ({ value: 'synthetic-managed-key' }))
    ctx.provide('credentials', { resolve } as never)
    await ctx.settings.update(openRouterPlugin.WEB_SEARCH_OPENROUTER_SETTINGS_NAMESPACE, {
      baseURL: 'https://search.stored.test/v1', model: 'stored-model', apiKeyEnv: 'SEARCH_ROUTER_KEY',
    })
    await ctx.web.search({ query: 'fixture' })
    expect(resolve).toHaveBeenCalledExactlyOnceWith('SEARCH_ROUTER_KEY')
    expect(requests).toEqual([
      { endpoint: 'https://openrouter.ai/api/v1/chat/completions', model: 'openrouter/auto', authorization: 'Bearer synthetic-env-key' },
      { endpoint: 'https://search.stored.test/v1/chat/completions', model: 'stored-model', authorization: 'Bearer synthetic-managed-key' },
    ])
  } finally {
    await ctx.fiber.dispose()
  }
})

it('passes the caller signal and fails closed on missing or canceled credential lookup', async () => {
  const fetchMock = vi.fn(async (_endpoint: string, _init: RequestInit) => new Response('{}'))
  vi.stubGlobal('fetch', fetchMock)
  const signal = new AbortController().signal
  await new OpenRouterSearchProvider(() => fixtureOptions).search({ query: 'fixture' }, signal)
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({ signal }))
  await expect(new OpenRouterSearchProvider(() => ({ ...fixtureOptions, apiKey: '' })).search({ query: 'fixture' }))
    .rejects.toMatchObject({ code: 'WEB_PROVIDER_CREDENTIAL_MISSING', message: expect.stringContaining('OPENROUTER_API_KEY') })
  await expect(new OpenRouterSearchProvider(() => ({
    ...fixtureOptions, apiKey: '',
    resolveApiKey: async () => { throw new DOMException('fixture canceled', 'AbortError') },
  })).search({ query: 'fixture' })).rejects.toMatchObject({ code: 'WEB_ABORTED' })
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('applies default credentials, endpoint and model in a programmatic composition without settings', async () => {
  vi.stubEnv('OPENROUTER_API_KEY', 'synthetic-direct-env-key')
  const mock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response('{}'))
  vi.stubGlobal('fetch', mock)
  const ctx = new Context()
  await ctx.plugin(WebRuntime, { searchProvider: OPENROUTER_SEARCH_PROVIDER_ID })
  await ctx.plugin({ inject: [...openRouterPlugin.inject], apply: (host) => { openRouterPlugin.apply(host, {}) } }).await()
  try {
    await ctx.web.search({ query: 'fixture' })
    const [url, init] = mock.mock.calls[0] ?? []
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-direct-env-key')
    expect(init?.body).toContain('"model":"openrouter/auto"')
  } finally {
    await ctx.fiber.dispose()
  }
})
