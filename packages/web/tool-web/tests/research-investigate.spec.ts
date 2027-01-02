import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@phoenix-ai/cordis'
import { assessResearchRelevance, conciseResearchQuery, readableResearchExcerpt,
  isBlockedResearchBody } from '../src/research-relevance.ts'
import { investigateResearch } from '../src/research-investigate.ts'
import { planResearch, executeResearch, type ResearchOutcome } from '../src/research.ts'

const signal = new AbortController().signal
const nasaText = 'NASA confirms Artemis II mission: the crew launch requires technical reviews and a scheduled launch window. '.repeat(5)
const nasaLead = { url: 'https://www.nasa.gov/artemis-ii', title: 'NASA Artemis II mission and launch schedule',
  snippet: 'Artemis II astronauts and mission status' }

interface FixtureSource {
  url: string
  title: string
  snippet?: string
}

interface FixtureResponse {
  url: string
  statusCode: number
  body: {
    kind: 'text' | 'html'
    content: string
  }
  truncated: boolean
}

function webFixture(sources: FixtureSource[], fetcher: (url: string) => Promise<FixtureResponse>) {
  const search = vi.fn(async () => ({ sources, truncated: false }))
  const fetch = vi.fn(async ({ url }: { url: string }) => fetcher(url))
  const ctx = { web: { search, fetch } } as unknown as Pick<Context,'web'>
  return { ctx, search, fetch }
}

describe('universal search relevance', () => {
  it('protects named mission designations against irrelevant films and other mission versions', () => {
    const question = '¿La misión Artemis II habrá sido lanzada antes de diciembre de 2026?'
    expect(assessResearchRelevance(question, nasaLead).relevant).toBe(true)
    expect(assessResearchRelevance(question,
      { url: 'https://en.wikipedia.org/wiki/It_(2017_film)', title: 'It (2017 film)' }).relevant).toBe(false)
    expect(assessResearchRelevance(question,
      { url: 'https://www.nasa.gov/artemis-iii', title: 'Artemis III news and flight' }).reason).toBe('wrong_entity')
  })

  it('distinguishes country and recognizes public-health synonyms without shifting topic', () => {
    const question = 'Atención primaria APS en República Dominicana'
    expect(assessResearchRelevance(question, { url: 'https://www.paho.org/es/aps',
      title: 'Atención primaria de salud en República Dominicana' }).relevant).toBe(true)
    expect(assessResearchRelevance('Dengue República Dominicana', {
      url: 'https://example.com/dengue-mexico', title: 'Dengue en México',
    }).reason).toBe('wrong_geography')
    expect(assessResearchRelevance('Dengue República Dominicana', {
      url: 'https://epidemiologia.gob.do/dengue', title: 'Boletín de dengue semanal',
    }).relevant).toBe(true)
  })

  it('keeps essential terms in concise cross-language search', () => {
    expect(conciseResearchQuery('¿Cuál será la incidencia de dengue en República Dominicana durante 2027?'))
      .toContain('dengue')
    expect(conciseResearchQuery('¿Cuál será la incidencia de dengue en República Dominicana durante 2027?'))
      .toContain('República Dominicana')
    expect(isBlockedResearchBody('<html><title>Just a moment...</title><div>Wait</div></html>')).toBe(true)
    expect(readableResearchExcerpt('<html><script>SECRET</script><p>Dengue&#237;</p></html>', 'html'))
      .toBe('Dengu eí'.replace(' ', ''))
  })
})

describe('end-to-end autonomous investigation contract', () => {
  it('reads the NASA article and excludes film results; evidence comes from a real fetch response', async () => {
    const { ctx, fetch } = webFixture([
      { url: 'https://movies.example/it', title: 'It (2017) film' },
      nasaLead,
    ], async url => ({ url, statusCode: 200, body: { kind: 'text', content: nasaText }, truncated: false }))
    const report = await investigateResearch(ctx,
      { question: '¿Se lanzará Artemis II antes de diciembre 2026?', depth: 'standard' },
      signal, planResearch, executeResearch)
    expect(report.batchesSearched).toBe(1)
    expect(report.offTopicDropped).toBeGreaterThan(0)
    expect(report.readRelevantCount).toBe(1)
    expect(report.sources[0]?.excerpt).toContain('Artemis II')
    expect(report.evidenceStatus).toBe('retrieved_unverified')
    expect(fetch).toHaveBeenCalledOnce()
    expect(report.sources.every(s => !s.url.includes('movies.example'))).toBe(true)
  })

  it('keeps an independent page that finished while a parallel page hits the budget', async () => {
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    const reason = new DOMException('Test investigation budget elapsed', 'TimeoutError')
    const slow = { url: 'https://other.example/artemis-ii', title: 'Artemis II mission schedule' }
    let expire: ReturnType<typeof setTimeout> | undefined
    const { ctx, fetch } = webFixture([nasaLead, slow], async (url) => {
      if (new URL(url).hostname === 'other.example') {
        return await new Promise<FixtureResponse>((_resolve, reject) => {
          deadline.signal.addEventListener('abort', () => { reject(reason) }, { once: true })
          expire = setTimeout(() => { deadline.abort(reason) }, 0)
        })
      }
      return { url, statusCode: 200, body: { kind: 'text', content: nasaText }, truncated: false }
    })
    try {
      const report = await investigateResearch(ctx, { question: 'Artemis II mission launch' }, signal, planResearch, executeResearch)
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(report).toMatchObject({
        budgetExhausted: true, readRelevantCount: 1, independentReadCount: 1, evidenceStatus: 'retrieved_unverified',
        sources: [
          { url: nasaLead.url, status: 'read_relevant' },
          { url: slow.url, status: 'not_checked' },
        ],
      })
      expect(report.sources[0]?.excerpt).toContain('Artemis II')
    } finally {
      clearTimeout(expire)
      timeout.mockRestore()
    }
  })

  it('does not count an HTTP-200 CAPTCHA as read evidence', async () => {
    const { ctx } = webFixture([nasaLead], async url => ({
      url, statusCode: 200, body: { kind: 'html',
        content: '<html><title>Just a moment...</title><h1>Checking your browser</h1></html>' },
      truncated: false,
    }))
    const report = await investigateResearch(ctx, { question: 'Artemis II launch schedule' },
      signal, planResearch, executeResearch)
    expect(report.readRelevantCount).toBe(0)
    expect(report.challengesCount).toBe(1)
    expect(report.evidenceStatus).toBe('search_results_only')
    expect(report.sources[0]?.excerpt).toBeUndefined()
  })

  it('rejects a matching URL when the retrieved body is about an unrelated subject', async () => {
    const { ctx } = webFixture([nasaLead], async url => ({
      url, statusCode: 200, body: { kind: 'text',
        content: 'This page describes Italian pasta, fine dining, pizza recipes and tomato sauces. '.repeat(5) },
      truncated: false,
    }))
    const report = await investigateResearch(ctx, { question: 'Artemis II launch schedule' },
      signal, planResearch, executeResearch)
    expect(report.readRelevantCount).toBe(0)
    expect(report.sources[0]?.status).toBe('read_off_topic')
  })

  it('does not fetch or fabricate results if every free search hit is off-topic', async () => {
    const { ctx, fetch } = webFixture([{ url: 'https://movies.example/it', title: 'It movie review' }],
      async url => ({ url, statusCode: 200, body: { kind: 'text', content: nasaText }, truncated: false }))
    const report = await investigateResearch(ctx, { question: 'Artemis II NASA mission 2026' },
      signal, planResearch, executeResearch)
    expect(report.sources).toEqual([])
    expect(report.evidenceStatus).toBe('no_evidence')
    expect(report.nextActions).toEqual(expect.arrayContaining([
      expect.stringMatching(/fuente primaria independiente.*documento oficial/u),
    ]))
    expect(fetch).not.toHaveBeenCalled()
  })

  it('retains explicit blocked access and independently searches additional batches in deep mode', async () => {
    const question = 'Dengue República Dominicana 2026'
    const { ctx, search } = webFixture([
      { url: 'https://epidemiologia.gob.do/dengue', title: 'Dengue boletín epidemiológico' },
    ], async (url) => { throw new Error('WEB_ROBOTS_DISALLOWED: forbidden ' + url) })
    const report = await investigateResearch(ctx, { question, depth: 'deep' },
      signal, planResearch, executeResearch)
    expect(report.batchesSearched).toBe(3)
    expect(search).toHaveBeenCalled()
    expect(report.sources[0]?.status).toBe('challenge')
    expect(report.readRelevantCount).toBe(0)
  })
})

describe('multilingual topic preservation', () => {
  it('accepts Mandarin subject overlaps rather than erasing non-Latin script', () => {
    const score = assessResearchRelevance('中国经济增速走势', {
      url: 'https://example.org/china-economy',
      title: '中国经济发展趋势与增长',
    })
    expect(score.relevant).toBe(true)
    expect(score.score).toBeGreaterThan(0)
  })
})

describe('multiple-entity precision in research', () => {
  it('does not confuse Charlotte-only results with an Inter Miami vs Charlotte comparison', () => {
    const q = 'Inter Miami vs Charlotte 2026'
    expect(assessResearchRelevance(q, {
      url: 'https://example.com/charlotte', title: 'Charlotte city guide',
    }).relevant).toBe(false)
    expect(assessResearchRelevance(q, {
      url: 'https://mlssoccer.com/clubs/inter-miami', title: 'Inter Miami match preview',
    }).relevant).toBe(true)
    expect(assessResearchRelevance(q, {
      url: 'https://example.com/matches', title: 'Inter Miami vs Charlotte match analysis',
    }).relevant).toBe(true)
  })
})

describe('adaptive evidence acquisition rather than fixed top-three fetches', () => {
  const quote1 = 'Artemis II NASA launch planning identifies the crew mission and scheduled review process. '.repeat(6)
  const quote2 = 'Artemis II mission launch dates are described alongside astronaut assignments and safety review. '.repeat(6)

  it('replaces blocked sources without revisiting the blocked host and retrieves two independent documents', async () => {
    const first = { url: 'https://www.nasa.gov/artemis-ii', title: 'NASA Artemis II official launch' }
    const blockedMirror = { url: 'https://www.nasa.gov/artemis-ii/update', title: 'NASA Artemis II official update' }
    const second = { url: 'https://www.esa.int/artemis-ii', title: 'ESA Artemis II international mission' }
    const third = { url: 'https://science.nature.com/artemis-ii', title: 'Artemis II launch planning report' }
    const calls: string[] = []
    const { ctx } = webFixture([first, blockedMirror, second, third], async (url) => {
      calls.push(url)
      if (url.includes('nasa.gov')) return { url, statusCode: 403,
        body: { kind: 'text', content: 'Forbidden' }, truncated: false }
      return { url, statusCode: 200, body: { kind: 'text',
        content: url.includes('esa.int') ? quote1 : quote2 }, truncated: false }
    })
    const report = await investigateResearch(ctx, {
      question: 'Artemis II launch status 2026',
    }, signal, planResearch, executeResearch)
    expect(report.readRelevantCount).toBe(2)
    expect(report.independentReadCount).toBe(2)
    expect(report.challengesCount).toBe(1)
    expect(calls.filter(url => url.includes('nasa.gov'))).toHaveLength(1)
    expect(report.sources.filter(row => row.status === 'read_relevant').every(row =>
      row.quote !== undefined && row.excerpt?.includes(row.quote) === true
        && row.contentSha256?.length === 64)).toBe(true)
  })

  it('counts distinct articles reached through redirects to the same publisher only once', async () => {
    const { ctx } = webFixture([
      { url: 'https://first.example/artemis-ii', title: 'Artemis II mission launch' },
      { url: 'https://second.example/artemis-ii', title: 'Artemis II launch report' },
    ], async (url) => {
      const first = new URL(url).hostname === 'first.example'
      return { url: first ? 'https://publisher.example/mission' : 'https://www.publisher.example/report',
        statusCode: 200, body: { kind: 'text', content: first ? quote1 : quote2 }, truncated: false }
    })
    const report = await investigateResearch(ctx, { question: 'Artemis II launch status 2026' },
      signal, planResearch, executeResearch)
    expect(report.readRelevantCount).toBe(2)
    expect(report.duplicateContentCount).toBe(0)
    expect(report.independentReadCount).toBe(1)
    expect(report.limitations.some(line => line.includes('Falta corroboración'))).toBe(true)
  })

  it('does not count word-for-word mirrored pages as two independent corroborating sources', async () => {
    const text = 'Artemis II mission launch reviews are planned and documented by a public source. '.repeat(6)
    const { ctx } = webFixture([
      { url: 'https://alpha.example/artemis-ii', title: 'Artemis II source one' },
      { url: 'https://beta.example/artemis-ii', title: 'Artemis II source two' },
    ], async url => ({ url, statusCode: 200, body: { kind: 'text', content: text }, truncated: false }))
    const report = await investigateResearch(ctx, { question: 'Artemis II launch plans' },
      signal, planResearch, executeResearch)
    expect(report.readRelevantCount).toBe(2)
    expect(report.independentReadCount).toBe(1)
    expect(report.duplicateContentCount).toBe(1)
    expect(report.limitations.some(line => line.includes('independientes'))).toBe(true)
  })

  it('widens institutional batches after blocked first-batch documents rather than ending at search results', async () => {
    const question = 'Dengue República Dominicana 2026'
    const search = vi.fn(async ({ query }: { query: string }) => ({
      truncated: false,
      sources: query.includes('crossref.org')
        ? [{ url: 'https://crossref.org/dengue-rd', title: 'Dengue en República Dominicana 2026' }]
        : [{ url: 'https://epidemiologia.gob.do/dengue-rd', title: 'Dengue República Dominicana 2026' }],
    }))
    const fetch = vi.fn(async ({ url }: { url: string }) => ({
      url, statusCode: url.includes('epidemiologia') ? 403 : 200,
      body: { kind: 'text' as const,
        content: 'Dengue en República Dominicana: reportes semanales de vigilancia epidemiológica. '.repeat(5) },
      truncated: false,
    }))
    const ctx = { web: { search, fetch } } as unknown as Pick<Context,'web'>
    const report = await investigateResearch(ctx, { question, depth: 'deep', domain: 'science' },
      signal, planResearch, executeResearch)
    expect(report.batchesSearched).toBeGreaterThan(1)
    expect(report.readRelevantCount).toBeGreaterThan(0)
  })
})

describe('independence and excerpt accuracy', () => {
  it('does not treat two institutional subdomains as independent owners', async () => {
    const fetcher = vi.fn(async ({ url }: { url: string }) => ({
      url, statusCode: 200, body: { kind: 'text' as const,
        content: url.includes('/report')
          ? 'Artemis II mission technical launch schedule and crew assignment report. '.repeat(7)
          : 'Artemis II astronauts are preparing for their launch date. '.repeat(8) },
      truncated: false,
    }))
    const ctx = { web: {
      search: async () => ({ truncated: false, sources: [
        { url: 'https://www.nasa.gov/artemis-ii/report', title: 'Artemis II NASA mission report' },
        { url: 'https://science.nasa.gov/artemis-ii', title: 'Artemis II NASA science update' },
      ] }),
      fetch: fetcher,
    } } as unknown as Pick<Context,'web'>
    const result = await investigateResearch(ctx, { question: 'Artemis II launch schedule 2026' },
      signal, planResearch, executeResearch)
    expect(result.readRelevantCount).toBe(2)
    expect(result.independentReadCount).toBe(1)
    expect(result.duplicateContentCount).toBe(0)
    expect(result.limitations.some(line => line.includes('independientes'))).toBe(true)
  })

  it('selects a quote from the most relevant body window, not an irrelevant navigation prefix', async () => {
    const body = 'Artemis II navigation menu. ' + 'Menu pages and site information. '.repeat(75)
      + 'Artemis II mission launch schedule 2026 includes astronaut details and flight timeline. '.repeat(5)
    const { ctx } = webFixture([
      { url: 'https://www.nasa.gov/artemis-ii', title: 'NASA Artemis II schedule' },
    ], async url => ({ url, statusCode: 200, body: { kind: 'text', content: body }, truncated: false }))
    const result = await investigateResearch(ctx, { question: 'Artemis II mission launch schedule 2026' },
      signal, planResearch, executeResearch)
    const quote = result.sources[0]?.quote ?? ''
    expect(result.readRelevantCount).toBe(1)
    expect(quote).toContain('launch schedule')
    expect(body).toContain(quote)
  })
})


describe('investigation evidence boundaries', () => {
  const question = 'Artemis II mission launch'
  const request = { question, depth: 'expert' } as const

  function searchOutcome(sources: ResearchOutcome['sources'], failedQueries: string[] = []): ResearchOutcome {
    return {
      domain: 'general', queries: ['fixture'], candidates: [], sources, failedQueries,
      batch: 0, totalBatches: 2, offTopicDropped: 0, truncated: false, status: 'partial', note: 'fixture',
    }
  }

  it('keeps successful partial results, visibly classifies retrieval failures and never reads an invalid lead', async () => {
    const good = 'https://report.example/artemis-ii'
    const missing = 'https://missing.example/artemis-ii'
    const short = 'https://short.example/artemis-ii'
    const offline = 'https://offline.example/artemis-ii'
    const { ctx, fetch } = webFixture([], async (url) => {
      if (url === offline) throw new Error('Transport unavailable')
      if (url === short) return { url, statusCode: 200, body: { kind: 'text', content: 'Artemis II' }, truncated: false }
      if (url === missing) return { url, statusCode: 404, body: { kind: 'text', content: 'Not found' }, truncated: false }
      return { url, statusCode: 200, body: { kind: 'text', content: nasaText }, truncated: true }
    })
    const outcome = searchOutcome([
      { url: 'invalid URL', title: 'Artemis II' },
      { url: good + '#first', publishedAt: '2026-04-01' },
      { url: good + '#duplicate' },
      { url: missing }, { url: short }, { url: offline },
    ], ['fixture query not available'])
    const search = vi.fn(async () => outcome)
    const report = await investigateResearch(ctx, request, signal, planResearch, search)

    expect(report).toMatchObject({ depth: 'expert', readRelevantCount: 1, failedQueries: ['fixture query not available'] })
    expect(report.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: good, title: 'report.example', publishedAt: '2026-04-01',
        status: 'read_relevant' }),
      expect.objectContaining({ url: missing, status: 'unavailable', httpStatus: 404 }),
      expect.objectContaining({ url: short, status: 'unavailable' }),
      expect.objectContaining({ url: offline, status: 'unavailable', detail: 'Transport unavailable' }),
    ]))
    expect(report.sources.find(source => source.url === good)?.detail).toContain('truncated')
    expect(report.sources.find(source => source.url === short)?.detail).toContain('too short')
    expect(fetch.mock.calls.map(([source]) => source.url).sort()).toEqual([good, missing, short, offline].sort())
  })

  it('keeps other evidence when a provider rejects with an unprintable value', async () => {
    const good = 'https://report.example/artemis-ii'
    const broken = 'https://broken.example/artemis-ii'
    const { ctx } = webFixture([], async (url) => {
      if (url === broken) throw Object.create(null) as unknown
      return { url, statusCode: 200, body: { kind: 'text', content: nasaText }, truncated: false }
    })
    const outcome = searchOutcome([ { url: good }, { url: broken } ])
    const report = await investigateResearch(ctx, request, signal, planResearch, async () => outcome)
    expect(report.readRelevantCount).toBe(1)
    expect(report.sources).toContainEqual(expect.objectContaining({ url: broken, status: 'unavailable',
      detail: 'Source could not be read.' }))
  })

  it('prefers a new owner after reading a relevant page from a repeated owner', async () => {
    const first = 'https://report.example/artemis-ii/first'
    const mirror = 'https://www.report.example/artemis-ii/second'
    const blocked = 'https://blocked.example/artemis-ii'
    const later = 'https://independent.example/artemis-ii'
    const { ctx, fetch } = webFixture([], async (url) => {
      if (url === blocked) throw 'WEB_PROVIDER_RATE_LIMIT: wait'
      return {
        url, statusCode: 200,
        body: { kind: 'text', content: nasaText + (url === later ? 'Independent analysis.' : '') },
        truncated: false,
      }
    })
    const exact = 'Artemis II mission launch'
    const outcome = searchOutcome([
      { url: first, title: exact },
      { url: blocked, title: exact },
      { url: mirror, title: exact },
      { url: later },
    ])
    const report = await investigateResearch(ctx, { question }, signal, planResearch, async () => outcome)
    expect(report.independentReadCount).toBe(2)
    expect(report.sources).toContainEqual(expect.objectContaining({ url: blocked, status: 'challenge' }))
    expect(fetch.mock.calls.map(([source]) => source.url)).toEqual([first, blocked, later])
  })

  it('recognizes syndication of a second article from an already counted owner', async () => {
    const original = 'https://report.example/artemis-ii/first'
    const followup = 'https://report.example/artemis-ii/followup'
    const syndication = 'https://mirror.example/artemis-ii/followup'
    const followupText = nasaText + 'A later Artemis II mission report discusses the launch readiness review.'
    const { ctx, fetch } = webFixture([], async url => ({
      url,
      statusCode: 200,
      body: { kind: 'text', content: url === original ? nasaText : followupText },
      truncated: false,
    }))
    const outcome = searchOutcome([ { url: original }, { url: followup }, { url: syndication } ])
    const report = await investigateResearch(ctx, request, signal, planResearch, async () => outcome)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(report).toMatchObject({ readRelevantCount: 3, independentReadCount: 1, duplicateContentCount: 1 })
    expect(report.limitations).toContainEqual(expect.stringContaining('Falta corroboración'))
  })

  it('does not convert an unexpected search failure or deliberate cancellation into research evidence', async () => {
    const { ctx, fetch } = webFixture([], async () => { throw new Error('Unexpected fetch') })
    const issue = new Error('Search unavailable')
    const cancel = new AbortController()
    await expect(investigateResearch(ctx, request, cancel.signal, planResearch,
      async () => { throw issue })).rejects.toBe(issue)
    await expect(investigateResearch(ctx, request, cancel.signal, planResearch,
      async () => { cancel.abort(issue); throw new Error('transport closed') })).rejects.toBe(issue)
    const search = vi.fn(async () => searchOutcome([]))
    await expect(investigateResearch(ctx, request, cancel.signal, planResearch, search)).rejects.toBe(issue)
    expect(search).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('stops a cancelled read without returning partial evidence or fetching another lead', async () => {
    const caller = new AbortController()
    const cancelled = new Error('Caller cancelled the investigation')
    const { ctx, fetch } = webFixture([nasaLead], async () => {
      caller.abort(cancelled)
      throw new Error('The transport stopped')
    })
    await expect(investigateResearch(ctx, request, caller.signal, planResearch, executeResearch)).rejects.toBe(cancelled)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('rejects the whole report when the caller cancels after one parallel read completed', async () => {
    const caller = new AbortController()
    const cancelled = new Error('Caller cancelled after the first response')
    const slow = { url: 'https://other.example/artemis-ii', title: 'Artemis II mission schedule' }
    let stop: ReturnType<typeof setTimeout> | undefined
    const search = vi.fn(async () => searchOutcome([nasaLead, slow]))
    const { ctx, fetch } = webFixture([], async (url) => {
      if (url === slow.url) return new Promise<FixtureResponse>(() => {
        stop = setTimeout(() => { caller.abort(cancelled) }, 0)
      })
      return { url, statusCode: 200, body: { kind: 'text', content: nasaText }, truncated: false }
    })
    try {
      await expect(investigateResearch(ctx, request, caller.signal, planResearch, search)).rejects.toBe(cancelled)
      expect(search).toHaveBeenCalledOnce()
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally {
      clearTimeout(stop)
    }
  })

  it('does not promote a response that only arrived after the read deadline', async () => {
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    const { ctx } = webFixture([nasaLead], async (url) => {
      deadline.abort(new DOMException('Late response', 'TimeoutError'))
      return { url, statusCode: 200, body: { kind: 'text', content: nasaText }, truncated: false }
    })
    try {
      const result = await investigateResearch(ctx, request, signal, planResearch, executeResearch)
      expect(result).toMatchObject({ budgetExhausted: true, readRelevantCount: 0,
        sources: [{ url: nasaLead.url, status: 'not_checked' }] })
    } finally {
      timeout.mockRestore()
    }
  })

  it.each(['search', 'read'] as const)('keeps its deadline when the %s provider ignores cancellation', async (lane) => {
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    const slow = { url: 'https://other.example/artemis-ii', title: 'Artemis II mission schedule' }
    const { ctx } = webFixture([nasaLead, slow], async (url) => {
      if (url === slow.url) return new Promise<FixtureResponse>(() => {
        setTimeout(() => { deadline.abort(new DOMException('Read deadline', 'TimeoutError')) }, 0)
      })
      return { url, statusCode: 200, body: { kind: 'text', content: nasaText }, truncated: false }
    })
    const search = lane === 'read' ? executeResearch : (): Promise<ResearchOutcome> => new Promise(() => {
      setTimeout(() => { deadline.abort(new DOMException('Search deadline', 'TimeoutError')) }, 0)
    })
    let watchdog: ReturnType<typeof setTimeout> | undefined
    try {
      const result = await Promise.race([
        investigateResearch(ctx, request, signal, planResearch, search),
        new Promise<never>((_resolve, reject) => {
          watchdog = setTimeout(() => { reject(new Error('Investigation stayed pending after the deadline')) }, 150)
        }),
      ])
      expect(result.budgetExhausted).toBe(true)
      if (lane === 'read') {
        expect(result.sources).toMatchObject([
          { url: nasaLead.url, status: 'read_relevant' },
          { url: slow.url, status: 'not_checked' },
        ])
      } else {
        expect(result).toMatchObject({ batchesSearched: 0, sources: [], evidenceStatus: 'no_evidence' })
      }
    } finally {
      clearTimeout(watchdog)
      timeout.mockRestore()
    }
  })

  it('does not contact the search provider when its budget already expired', async () => {
    const expired = AbortSignal.abort(new DOMException('Expired before search', 'TimeoutError'))
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(expired)
    const { ctx, fetch } = webFixture([], async () => { throw new Error('Unexpected fetch') })
    const search = vi.fn(async () => searchOutcome([]))
    try {
      const result = await investigateResearch(ctx, request, signal, planResearch, search)
      expect(result).toMatchObject({ budgetExhausted: true, batchesSearched: 0, sources: [] })
      expect(search).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      timeout.mockRestore()
    }
  })

  it('reports a search budget deadline without claiming a source was checked', async () => {
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    const { ctx, fetch } = webFixture([], async () => { throw new Error('Unexpected fetch') })
    try {
      const result = await investigateResearch(ctx, request, signal, planResearch, async () => {
        deadline.abort(new DOMException('Test deadline', 'TimeoutError'))
        throw deadline.signal.reason
      })
      expect(result).toMatchObject({ budgetExhausted: true, sources: [], evidenceStatus: 'no_evidence' })
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      timeout.mockRestore()
    }
  })
})

it('reads both distinct compared identities, including a late literal match, excluding wrong sibling', async () => {
  const question = 'compare Orion II and Atlas III mission specifications'
  const orion = { title: 'Orion II mission specifications', url: 'https://orion.test/doc' }
  const atlas = { title: 'Atlas III mission specifications', url: 'https://atlas.test/doc' }
  const wrong = { title: 'Atlas IV mission specifications', url: 'https://wrong.test/doc' }
  const { ctx, fetch } = webFixture([orion, atlas, wrong], async url => ({
    url, statusCode: 200, truncated: false, body: { kind: 'text',
      content: url.includes('atlas.test')
        ? 'Mission general descriptions without an identified subject. '.repeat(450) + 'Atlas III mission specifications: documented test configuration 42.'
        : 'Orion II mission specifications and physical configurations were documented. '.repeat(10) },
  }))
  const report = await investigateResearch(ctx, { question }, signal, planResearch, executeResearch)
  expect(report.readRelevantCount).toBe(2)
  expect(report.evidenceStatus).toBe('retrieved_unverified')
  expect(report.sources.find(source => source.url === atlas.url)?.excerpt).toContain('Atlas III mission specifications')
  expect(fetch.mock.calls.every(([request]) => !request.url.includes('wrong.test'))).toBe(true)
})
it('does not treat a precise identity in unrelated body text as relevant technical evidence', async () => {
  const source = { title: 'ABC-123-X datasheet', url: 'https://one.test/spec' }
  const { ctx } = webFixture([source], async url => ({
    url, statusCode: 200, truncated: false, body: { kind: 'text',
      content: 'ABC-123-X appears in a fictional novel about dragons and imaginary kingdoms. '.repeat(6) },
  }))
  const report = await investigateResearch(ctx, { question: 'ABC-123-X datasheet' }, signal, planResearch, executeResearch)
  expect(report.readRelevantCount).toBe(0)
  expect(report.evidenceStatus).toBe('search_results_only')
  expect(report.sources[0]?.status).toBe('read_off_topic')
})
