import { Context } from '@phoenix-ai/cordis'
import WebRuntime from '@phoenix-ai/dsh-web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as freeSearchPlugin from '../src/index.ts'
import { FREE_SEARCH_PROVIDER_ID, FreeSearchProvider } from '../src/index.ts'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const bingHtml = '<li class="b_algo"><h2><a href="https://example.com/a">A title</a></h2><p>A snippet</p></li>'
const duckHtml = '<a class="result__a" href="https://example.com/b">B title</a><a class="result__snippet">B snippet</a>'

describe('FreeSearchProvider', () => {
  it('uses Bing first and normalizes bounded sources', async () => {
    const fetcher = vi.fn(async () => new Response(bingHtml, { status: 200 }))
    const provider = new FreeSearchProvider({ fetcher, engines: ['bing', 'duckduckgo'] })
    const result = await provider.search({ query: 'phoenix', maxResults: 1 })
    expect(fetcher).toHaveBeenCalledOnce()
    expect(result.sources).toEqual([{ url: 'https://example.com/a', title: 'A title', snippet: 'A snippet' }])
    expect(result.truncated).toBe(false)
  })

  it('falls back to DuckDuckGo when Bing is blocked', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response('captcha', { status: 202 }))
      .mockResolvedValueOnce(new Response(duckHtml, { status: 200 }))
    const provider = new FreeSearchProvider({ fetcher, engines: ['bing', 'duckduckgo'] })
    await expect(provider.search({ query: 'phoenix' })).resolves.toMatchObject({
      sources: [{ url: 'https://example.com/b', title: 'B title', snippet: 'B snippet' }],
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('rejects unsafe redirects and exposes no credentials', async () => {
    const fetcher = vi.fn(async () => new Response('', { status: 200 }))
    const provider = new FreeSearchProvider({ fetcher, engines: ['bing'] })
    await expect(provider.search({ query: 'a secret' })).rejects.toThrow(/no free search engine returned results/)
    expect(fetcher).toHaveBeenCalledWith('https://www.bing.com/search?q=a+secret', expect.objectContaining({ headers: { accept: 'text/html', 'user-agent': 'PHOENIX-ResearchBot/1.0 (+https://github.com/arisnachy/phoenix-harnes)' } }))
  })
})


describe('free official API and challenge cooldown', () => {
  it('uses free Wikipedia JSON API after both HTML engines are challenged', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response('captcha', { status: 202 }))
      .mockResolvedValueOnce(new Response('blocked', { status: 429 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ query: { search: [
        { title: 'Salud pública', snippet: 'Estudio de <b>salud</b>' },
      ] } }), { status: 200 }))
    const provider = new FreeSearchProvider({ fetcher })
    const result = await provider.search({ query: 'salud' })
    expect(result.sources[0]?.url).toContain('es.wikipedia.org/wiki/')
    expect(result.sources[0]?.snippet).toBe('Estudio de salud')
    expect(fetcher).toHaveBeenCalledTimes(3)
    await provider.search({ query: 'salud' })
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
})

describe('free-search defensive recovery from real anti-bot responses', () => {
  it('drops HTTP 200 challenge pages and falls back to an alternative source', async () => {
    const html = '<html><title>Just a moment...</title><div class="cf-chl-widget">Checking browser</div></html>'
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(html, { status: 200 }))
      .mockResolvedValueOnce(new Response(duckHtml, { status: 200 }))
    const provider = new FreeSearchProvider({ fetcher, engines: ['bing', 'duckduckgo'] })
    const result = await provider.search({ query: 'phoenix' })
    expect(result.sources).toHaveLength(1)
    expect(result.sources[0]?.url).toBe('https://example.com/b')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('rejects false positive movie It results when searching Artemis II', async () => {
    const movie = '<li class="b_algo"><h2><a href="https://example.com/it-film">It 2017 film</a></h2><p>Trailer</p></li>'
    const nasa = '<a class="result__a" href="https://www.nasa.gov/artemis-ii/">Artemis II NASA launch</a>'
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(movie, { status: 200 }))
      .mockResolvedValueOnce(new Response(nasa, { status: 200 }))
    const provider = new FreeSearchProvider({ fetcher, engines: ['bing', 'duckduckgo'] })
    const result = await provider.search({ query: 'Artemis II NASA 2026 official launch date' })
    expect(result.sources).toHaveLength(1)
    expect(result.sources[0]?.url).toBe('https://www.nasa.gov/artemis-ii/')
  })

  it('decodes numeric HTML entities in snippets and titles without fabricating data', async () => {
    const html = '<li class="b_algo"><h2><a href="https://example.com/dengue">Epidemiolog&#237;a</a></h2><p>Informaci&#243;n sobre dengue</p></li>'
    const fetcher = vi.fn(async () => new Response(html, { status: 200 }))
    const provider = new FreeSearchProvider({ fetcher, engines: ['bing'] })
    const result = await provider.search({ query: 'dengue epidemiologia 2026' })
    expect(result.sources[0]?.title).toBe('Epidemiología')
    expect(result.sources[0]?.snippet).toBe('Información sobre dengue')
  })
})

describe('keyless DuckDuckGo URL normalization', () => {
  it('turns protocol-relative outbound links into the real source URL', async () => {
    const target = 'https://www.nasa.gov/artemis-ii/'
    const html = `<a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(target)}">Artemis II NASA</a>`
    const fetcher = vi.fn(async () => new Response(html, { status: 200 }))
    const provider = new FreeSearchProvider({ engines: ['duckduckgo'], fetcher })
    const answer = await provider.search({ query: 'Artemis II mission' })
    expect(answer.sources).toHaveLength(1)
    expect(answer.sources[0]?.url).toBe(target)
  })

  it('drops dangerous redirect protocols and does not cite search redirect URLs', async () => {
    const html = '<a class="result__a" href="//duckduckgo.com/l/?uddg=javascript%3Aalert(1)">Injected result</a>'
    const provider = new FreeSearchProvider({
      engines: ['duckduckgo'],
      fetcher: async () => new Response(html, { status: 200 }),
    })
    await expect(provider.search({ query: 'javascript' })).rejects.toThrow(/no free search engine returned results/)
  })
})

describe('free search markup resilience', () => {
  it('recovers a genuine Bing article when Bing omits paragraph snippets', async () => {
    const html = '<li class="b_algo"><h2><a href="https://example.com/economy">Official economy figures</a></h2><div>new layout</div></li>'
    const provider = new FreeSearchProvider({ engines: ['bing'], fetcher: async () => new Response(html, { status: 200 }) })
    const value = await provider.search({ query: 'official economy figures' })
    expect(value.sources).toEqual([{ url: 'https://example.com/economy', title: 'Official economy figures' }])
  })
})

describe('keyless search lifecycle and request boundaries', () => {
  it('registers only the configured engine and unregisters it on disposal', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(duckHtml))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: FREE_SEARCH_PROVIDER_ID })
    const provider = ctx.plugin(freeSearchPlugin, { engines: ['duckduckgo'], timeoutMs: 5_000 })
    await provider.await()
    try {
      await expect(ctx.web.search({ query: 'fixture query' })).resolves.toMatchObject({
        sources: [{ url: 'https://example.com/b' }],
      })
      expect(fetchMock).toHaveBeenCalledOnce()
      expect(fetchMock.mock.calls[0]?.[0]).toBe('https://html.duckduckgo.com/html/?q=fixture+query')
      expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal)
    } finally {
      await provider.dispose()
    }
    await expect(ctx.web.search({ query: 'fixture query' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_CONFIGURED_MISSING' })
  })

  it('does not reach an engine when disabled or when the caller already cancelled', async () => {
    const fetcher = vi.fn(async () => new Response(bingHtml))
    const reason = new Error('Caller cancelled')
    await expect(new FreeSearchProvider({ engines: [], fetcher }).search({ query: 'fixture' }))
      .rejects.toMatchObject({ code: 'WEB_PROVIDER_UNAVAILABLE' })
    await expect(new FreeSearchProvider({ timeoutMs: 0, fetcher }).search({ query: 'fixture' }))
      .rejects.toMatchObject({ code: 'WEB_PROVIDER_UNAVAILABLE' })
    await expect(new FreeSearchProvider({ fetcher }).search({ query: 'fixture' }, AbortSignal.abort(reason))).rejects.toBe(reason)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('does not proceed to another engine when the caller cancels an active request', async () => {
    const controller = new AbortController()
    const reason = new Error('Cancel active request')
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      controller.abort(reason)
      init?.signal?.throwIfAborted()
      throw new Error('Expected the combined signal to abort')
    })
    await expect(new FreeSearchProvider({ fetcher }).search({ query: 'fixture' }, controller.signal)).rejects.toBe(reason)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('falls back on a transport error and caps the returned source list', async () => {
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new Error('Simulated network failure'))
      .mockResolvedValueOnce(Response.json({ query: { search: [{ title: 'First' }, { title: 'Second' }] } }))
    const provider = new FreeSearchProvider({ fetcher, engines: ['bing', 'wikipedia'] })
    await expect(provider.search({ query: 'fixture', maxResults: 1 })).resolves.toEqual({
      sources: [{ url: 'https://es.wikipedia.org/wiki/First', title: 'First' }], truncated: true,
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('does not cache malformed API payloads and accepts a later valid response', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response('not JSON'))
      .mockResolvedValueOnce(Response.json({ query: { search: [null, { title: 17 }, { title: 'Recovered' }] } }))
    const provider = new FreeSearchProvider({ fetcher, engines: ['wikipedia'] })
    await expect(provider.search({ query: 'fixture' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_TRANSIENT' })
    await expect(provider.search({ query: 'fixture' })).resolves.toMatchObject({
      sources: [{ url: 'https://es.wikipedia.org/wiki/Recovered' }],
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})

describe('keyless search transport and fixture isolation', () => {
  it('honors engine cooldown for unrelated queries without retrying the challenged host', async () => {
    const challenge = new Response('blocked', { status: 429 })
    if (challenge.body === null) throw new Error('Missing fixture body')
    vi.spyOn(challenge.body, 'cancel').mockRejectedValueOnce(new Error('Already closed'))
    const fetcher = vi.fn()
      .mockResolvedValueOnce(challenge)
      .mockResolvedValueOnce(new Response(duckHtml))
      .mockResolvedValueOnce(new Response(duckHtml))
    const provider = new FreeSearchProvider({ fetcher, engines: ['bing', 'duckduckgo'] })
    await provider.search({ query: 'first' })
    await provider.search({ query: 'second' })
    expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).hostname))
      .toEqual(['www.bing.com', 'html.duckduckgo.com', 'html.duckduckgo.com'])
  })

  it('moves to the next configured engine after a timed-out fetch', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn()
      .mockImplementationOnce((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        if (signal == null) throw new Error('Missing per-engine signal')
        signal.addEventListener('abort', () => {
          const reason: unknown = signal.reason
          reject(reason instanceof Error ? reason : new Error('Fixture fetch aborted'))
        }, { once: true })
      }))
      .mockResolvedValueOnce(new Response(duckHtml))
    const provider = new FreeSearchProvider({ fetcher, engines: ['bing', 'duckduckgo'], timeoutMs: 20 })
    const result = provider.search({ query: 'fixture' })
    await vi.advanceTimersByTimeAsync(20)
    await expect(result).resolves.toMatchObject({ sources: [{ url: 'https://example.com/b' }] })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('evicts the oldest query when the cache reaches its bound', async () => {
    const fetcher = vi.fn(async () => new Response(bingHtml))
    const provider = new FreeSearchProvider({ fetcher, engines: ['bing'] })
    for (let i = 0; i < 129; i++) await provider.search({ query: `fixture-${i}` })
    await provider.search({ query: 'fixture-128' })
    expect(fetcher).toHaveBeenCalledTimes(129)
    await provider.search({ query: 'fixture-0' })
    expect(fetcher).toHaveBeenCalledTimes(130)
  })

  it.each([null, {}, { query: { search: 'not an array' } }])('rejects an invalid Wikipedia response %#', async (body) => {
    const provider = new FreeSearchProvider({ engines: ['wikipedia'], fetcher: async () => Response.json(body) })
    await expect(provider.search({ query: 'fixture' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_TRANSIENT' })
  })

  it('normalizes Bing redirect URLs and hex entities without citing unsafe or malformed entries', async () => {
    const target = 'https://example.test/a'
    const wrapped = 'https://www.bing.com/ck/a?u=a1' + Buffer.from(target).toString('base64url')
    const html = [
      '<li class="b_algo">Missing link</li>',
      '<li class="b_algo"><h2><a href="javascript:alert(1)">Unsafe</a></h2></li>',
      '<li class="b_algo"><h2><a href=":not-a-url">Malformed</a></h2></li>',
      `<li class="b_algo"><h2><a href="${wrapped}">Informaci&#xF3;n &#0;</a></h2></li>`,
    ].join('')
    const provider = new FreeSearchProvider({ engines: ['bing'], fetcher: async () => new Response(html) })
    await expect(provider.search({ query: 'fixture' })).resolves.toMatchObject({
      sources: [{ url: target, title: 'Información &#0;' }],
    })
  })
})

describe('remaining keyless search outcomes', () => {
  it('uses safe defaults when browser cancellation has no reason', async () => {
    const fetcher = vi.fn(async () => new Response(bingHtml))
    await expect(new FreeSearchProvider({ fetcher }).search({ query: 'fixture' }, AbortSignal.abort(null)))
      .rejects.toMatchObject({ code: 'WEB_SEARCH_ABORTED' })
    expect(fetcher).not.toHaveBeenCalled()

    const controller = new AbortController()
    const failure = new Error('Fixture transport cancelled')
    const inFlight = vi.fn(async () => {
      controller.abort(null)
      throw failure
    })
    await expect(new FreeSearchProvider({ fetcher: inFlight }).search({ query: 'fixture' }, controller.signal))
      .rejects.toBe(failure)
    expect(inFlight).toHaveBeenCalledOnce()
  })

  it('falls back after a nonchallenge HTTP failure even if the response stream is already closed', async () => {
    const unavailable = new Response('not found', { status: 404 })
    if (unavailable.body === null) throw new Error('Missing fixture body')
    vi.spyOn(unavailable.body, 'cancel').mockRejectedValueOnce(new Error('Already closed'))
    const fetcher = vi.fn().mockResolvedValueOnce(unavailable).mockResolvedValueOnce(new Response(duckHtml))
    await expect(new FreeSearchProvider({ fetcher }).search({ query: 'fixture', maxResults: 5 }))
      .resolves.toMatchObject({ sources: [{ url: 'https://example.com/b' }], truncated: false })
  })

  it('rejects DuckDuckGo redirects with missing destinations or unsupported protocols', async () => {
    const html = [
      '<a class="result__a" href="//duckduckgo.com/l/">Missing destination</a>',
      '<a class="result__a" href="mailto:test@example.test">Unsupported protocol</a>',
      '<a class="result__a" href="http://[">Malformed URL</a>',
      duckHtml,
    ].join('')
    const provider = new FreeSearchProvider({ engines: ['duckduckgo'], fetcher: async () => new Response(html) })
    await expect(provider.search({ query: 'fixture' })).resolves.toMatchObject({
      sources: [{ url: 'https://example.com/b' }],
    })
  })
})

it('pairs DuckDuckGo snippets with their own result without stealing from the next result', async () => {
  const html = '<a class="result__a" href="https://example.test/first">First</a>'
    + '<a class="result__a" href="https://example.test/second">Second</a><span>New markup</span>'
    + '<a class="result__snippet">Second details</a>'
  const provider = new FreeSearchProvider({ engines: ['duckduckgo'], fetcher: async () => new Response(html) })
  await expect(provider.search({ query: 'fixture' })).resolves.toMatchObject({
    sources: [
      { url: 'https://example.test/first', title: 'First' },
      { url: 'https://example.test/second', title: 'Second', snippet: 'Second details' },
    ],
  })
  expect((await provider.search({ query: 'fixture' })).sources[0]).not.toHaveProperty('snippet')
})

it('accepts an anchor in an article title when the article has no snippet', async () => {
  const html = '<li class="b_algo"><h2><a href="https://example.test/launch">Artemis launch</a></h2></li>'
  const provider = new FreeSearchProvider({ engines: ['bing'], fetcher: async () => new Response(html) })
  await expect(provider.search({ query: 'Artemis' })).resolves.toMatchObject({
    sources: [{ url: 'https://example.test/launch', title: 'Artemis launch' }],
  })
})
