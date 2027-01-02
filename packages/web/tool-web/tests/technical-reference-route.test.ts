import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Context } from '@phoenix-ai/cordis'
import { organizationId, websiteClaim, type ManufacturerLookupRequest, type WebFetchResult, type WebSearchRequest, type WebSearchResult } from '@phoenix-ai/dsh-web'
import { investigateResearch } from '../src/research-investigate.ts'
import { boundedTechnicalSlice, discoverTechnicalReference, hasTechnicalReadIdentity } from '../src/technical-reference.ts'
import { executeResearch, planResearch } from '../src/research.ts'

const question = 'Acme Devices ZX900012-XN datasheet'
const official = 'https://acme.example/'
const exact = 'https://acme.example/docs/variant-xn.html'
const family = 'https://acme.example/docs/family.pdf'
const organization = { id: 'Q12345', label: 'Acme Devices', description: 'electronics manufacturer',
  match: { type: 'label', language: 'en', text: 'Acme Devices' } }
const claim = (url: string, rank = 'preferred') => ({ id: 'Q12345$abc', rank, mainsnak: {
  snaktype: 'value', property: 'P856', datatype: 'url', datavalue: { type: 'string', value: url },
} })
const result = (url: string, content: string, kind: 'text' | 'html' = 'text'): WebFetchResult => ({
  url, statusCode: 200, body: { kind, content }, truncated: false,
})

function structuredFixture(fetch: (request: { url: string }) => Promise<WebFetchResult>) {
  return async (request: ManufacturerLookupRequest) => {
    const response = await fetch({ url: 'https://www.wikidata.org/w/api.php?action=wbsearchentities' })
    if (response.statusCode !== 200) return undefined
    const entityId = organizationId(JSON.parse(response.body.content), request.manufacturer)
    if (entityId === undefined) return undefined
    const claims = await fetch({ url: 'https://www.wikidata.org/w/api.php?action=wbgetclaims' })
    if (claims.statusCode !== 200) return undefined
    const website = websiteClaim(JSON.parse(claims.body.content), entityId)
    return website === undefined ? undefined : { entityId, website: website.href, source: 'https://www.wikidata.org/wiki/' + entityId }
  }
}

interface Case {
  organizations?: unknown[]
  claims?: unknown[]
  home?: string
  doc?: string
  docKind?: 'html' | 'text'
  docUrl?: string
  exactLead?: boolean
  familyLead?: boolean
  exactUrl?: string
  initialExact?: boolean
  homeUrl?: string
  apiUnavailable?: boolean
}
function fixture(options: Case = {}) {
  const requests: { search: string[]; fetch: string[] } = { search: [], fetch: [] }
  const web = {
    async search(req: WebSearchRequest): Promise<WebSearchResult> {
      requests.search.push(req.query)
      if (options.initialExact === true && req.query === question)
        return { sources: [{ url: exact, title: 'Acme Devices ZX900012-XN datasheet' }], truncated: false }
      if (req.query.includes('site:acme.example') && req.query.includes('ZX900012-XN') && options.exactLead !== false)
        return { sources: [{ url: options.exactUrl ?? exact, title: 'Acme Devices ZX900012-XN datasheet' }], truncated: false }
      if (req.query.includes('site:acme.example') && req.query.includes('ZX900012') && !req.query.includes('ZX900012-XN')
        && options.familyLead !== false)
        return { sources: [{ url: family, title: 'Acme Devices ZX900012 technical datasheet' }], truncated: false }
      return { sources: [], truncated: false }
    },
    async fetch({ url }: { url: string }): Promise<WebFetchResult> {
      requests.fetch.push(url)
      const parsed = new URL(url)
      if (parsed.hostname === 'www.wikidata.org') {
        if (options.apiUnavailable === true) return { ...result(url, 'Access not permitted'), statusCode: 403 }
        if (parsed.searchParams.get('action') === 'wbsearchentities') return result(url, JSON.stringify({
          search: options.organizations ?? [organization], success: 1,
        }))
        if (parsed.searchParams.get('action') === 'wbgetclaims') return result(url, JSON.stringify({
          claims: { P856: options.claims ?? [claim(official)] }, success: 1,
        }))
      }
      if (url === official) return result(options.homeUrl ?? url, options.home ?? '<html><head><title>Acme Devices - Electronics</title></head>'
        + '<body><p>Acme Devices is an electronics manufacturer. Product documentation and specifications.</p></body></html>', 'html')
      if (url === exact) return result(options.docUrl ?? url, options.doc ?? 'Acme Devices ZX900012-XN datasheet. Technical specification: '
        + 'voltage and operating requirements are listed for this exact variant. '.repeat(4), options.docKind)
      throw new Error('Unexpected fetch: ' + url)
    },
  }
  return { ctx: { web: { ...web, lookupManufacturer: structuredFixture(request => web.fetch(request)) } } as unknown as Pick<Context, 'web'>, requests }
}

void test('Research fallback resolves exact manufacturer, corroborates domain and reads exact HTML source, not family PDF', async () => {
  const { ctx, requests } = fixture()
  const report = await investigateResearch(ctx, { question }, new AbortController().signal, planResearch, executeResearch)
  assert.equal(report.readRelevantCount, 1)
  assert.equal(report.evidenceStatus, 'retrieved_unverified')
  const read = report.sources.find(source => source.url === exact)
  assert.equal(read?.status, 'read_relevant')
  assert.match(read?.excerpt ?? '', /ZX900012-XN/)
  assert.equal(report.sources.find(source => source.url === family)?.status, 'not_checked')
  assert.match(report.sources.find(source => source.url === family)?.detail ?? '', /family|variant/i)
  assert.equal(requests.fetch.includes(family), false)
  assert.equal(requests.fetch.filter(url => url.includes('www.wikidata.org')).length, 2)
  assert.equal(requests.search.filter(query => query.includes('site:acme.example')).length, 2)
})

void test('Family candidate never establishes requested variant or read evidence if exact lead is unavailable', async () => {
  const { ctx, requests } = fixture({ exactLead: false })
  const report = await investigateResearch(ctx, { question }, new AbortController().signal, planResearch, executeResearch)
  assert.equal(report.readRelevantCount, 0)
  assert.notEqual(report.evidenceStatus, 'retrieved_unverified')
  assert.equal(report.sources.find(source => source.url === family)?.status, 'not_checked')
  assert.equal(requests.fetch.includes(family), false)
  assert.match(report.limitations.join(' '), /variant|family|unverified/i)
})

void test('Wrong underlying variant remains off topic, despite exact title and scoped host', async () => {
  const { ctx } = fixture({ doc: 'Acme Devices ZX900012-XM datasheet. Technical specifications. '.repeat(6) })
  const report = await investigateResearch(ctx, { question }, new AbortController().signal, planResearch, executeResearch)
  assert.equal(report.readRelevantCount, 0)
  assert.equal(report.sources.find(source => source.url === exact)?.status, 'read_off_topic')
})

void test('Ambiguous organization prevents claims and publisher reads; no guessed official domain', async () => {
  const { ctx, requests } = fixture({ organizations: [organization, { ...organization, id: 'Q12346' }] })
  const report = await investigateResearch(ctx, { question }, new AbortController().signal, planResearch, executeResearch)
  assert.equal(requests.fetch.length, 1)
  assert.equal(requests.fetch.some(url => url.includes('wbgetclaims')), false)
  assert.equal(report.readRelevantCount, 0)
  assert.match(report.limitations.join(' '), /manufacturer|organization|ambiguous/i)
})

void test('Private or conflicting P856 and uncorroborated site identity never scope searches', async () => {
  for (const options of [{ claims: [claim('https://127.0.0.1/')] },
    { claims: [claim('https://acme.example/'), claim('https://different.example/')] },
    { home: '<html><head><title>Different company</title></head><body>Unrelated text</body></html>' }]) {
    const { ctx, requests } = fixture(options)
    await investigateResearch(ctx, { question }, new AbortController().signal, planResearch, executeResearch)
    assert.equal(requests.search.some(query => query.includes('site:acme.example')), false)
    assert.equal(requests.fetch.some(url => url.includes('127.0.0.1') || url.includes('different.example')), false)
  }
})

void test('Explicit constraints, multiple tasks, DOI and non-manufacturer queries retain normal routing', async () => {
  for (const q of ['Artemis II mission launch', 'ZX900012-XN datasheet', 'Acme Devices 10.1016/j.test.2024.001 reference',
    question + ' site:preferred.example', 'Find flights and ' + question]) {
    const { ctx, requests } = fixture()
    await investigateResearch(ctx, { question: q }, new AbortController().signal, planResearch, executeResearch)
    assert.equal(requests.fetch.some(url => url.includes('wikidata.org')), false, q)
  }
})

void test('Existing exact source success is not slowed by extra manufacturer lookups', async () => {
  const { ctx, requests } = fixture({ initialExact: true })
  const report = await investigateResearch(ctx, { question }, new AbortController().signal, planResearch, executeResearch)
  assert.equal(report.readRelevantCount, 1)
  assert.equal(requests.fetch.some(url => url.includes('wikidata.org')), false)
})

void test('Exact PDF metadata, evil host suffix and unverified sibling hosts never trigger a document fetch', async () => {
  for (const url of ['https://acme.example/technical/variant-XN.PDF', 'https://acme.example.evil/variant-XN.html',
    'https://docs.acme.example/variant-XN.html']) {
    const { ctx, requests } = fixture({ exactUrl: url, familyLead: false })
    const report = await investigateResearch(ctx, { question }, new AbortController().signal, planResearch, executeResearch)
    assert.equal(report.readRelevantCount, 0)
    assert.equal(requests.fetch.includes(url), false)
    if (url.endsWith('.PDF')) assert.equal(report.sources.find(source => source.url === url)?.status, 'not_checked')
    else assert.equal(report.sources.some(source => source.url === url), false)
  }
})

void test('Deprecated or ended claims, cross-origin publisher result and API restrictions fail closed', async () => {
  for (const options of [{ claims: [claim(official, 'deprecated')] },
    { claims: [{ ...claim(official), qualifiers: { P582: [{ value: 'ended' }] } }] },
    { homeUrl: 'https://different.example/' }, { apiUnavailable: true }]) {
    const { ctx, requests } = fixture(options)
    const report = await investigateResearch(ctx, { question }, new AbortController().signal, planResearch, executeResearch)
    assert.equal(report.readRelevantCount, 0)
    assert.equal(requests.search.some(query => query.includes('site:acme.example')), false)
    if ('apiUnavailable' in options) assert.equal(requests.fetch.length, 1)
  }
})

void test('User cancellation during organization lookup wins; no subsequent claim query or publisher read', async () => {
  const calls: string[] = []
  const parent = new AbortController()
  const stop = new Error('synthetic parent cancel')
  const ctx = { web: { search: async () => ({ sources: [], truncated: false }), lookupManufacturer: async () => {
    calls.push('structured manufacturer lookup'); parent.abort(stop); return new Promise<never>(() => {})
  } } } as unknown as Pick<Context, 'web'>
  await assert.rejects(investigateResearch(ctx, { question }, parent.signal, planResearch, executeResearch), stop)
  assert.equal(calls.length, 1)
})

void test('Explicit non-general research domain is not replaced by manufacturer routing', async () => {
  const { ctx, requests } = fixture()
  await investigateResearch(ctx, { question, domain: 'public_health' }, new AbortController().signal, planResearch, executeResearch)
  assert.equal(requests.fetch.some(url => url.includes('wikidata.org')), false)
})

function linkedFixture(redirect = false, catalogMarkup?: string) {
  const base = 'https://www.acmedevices.com/'
  const catalog = 'https://catalog.acmedevices.com/products'
  const lookalike = 'https://catalog.acmedevices.com.evil.example/products'
  const phantom = 'https://phantom.acmedevices.com/products'
  const doc = 'https://catalog.acmedevices.com/spec/variant.html'
  const fetches: string[] = []
  const searches: string[] = []
  const web = {
    async search(req: WebSearchRequest): Promise<WebSearchResult> {
      searches.push(req.query)
      return req.query.includes('site:catalog.acmedevices.com') && req.query.includes('ZX900012-XN')
        ? { sources: [{ url: doc, title: 'Acme Devices ZX900012-XN datasheet' }], truncated: false }
        : { sources: [], truncated: false }
    },
    async fetch({ url }: { url: string }): Promise<WebFetchResult> {
      fetches.push(url)
      const action = new URL(url).searchParams.get('action')
      if (action === 'wbsearchentities') return result(url, JSON.stringify({ search: [organization], success: 1 }))
      if (action === 'wbgetclaims') return result(url, JSON.stringify({ claims: { P856: [claim(base)] }, success: 1 }))
      if (url === base) return result(url, '<html><head><title>Acme Devices - Electronics</title></head>'
        + '<body>Acme Devices electronics manufacturer. <a href="' + lookalike + '">Technical catalog</a>'
        + '<script>let fake=\'<a href="' + phantom + '">Technical resources</a>\'</script>'
        + '<a data-href="https://data.acmedevices.com/products">Technical resources</a>'
        + '<a onclick=\'let href="https://event.acmedevices.com/products"\'>Technical resources</a>'
        + '<textarea><a href="https://text.acmedevices.com/products">Technical resources</a></textarea>'
        + (catalogMarkup ?? '<a href="' + catalog + '">Technical resources</a>') + '</body></html>', 'html')
      if (url === catalog) return result(redirect ? lookalike : url, '<html><head><title>Technical Resources - Acme Devices</title></head>'
        + '<body>Acme Devices technical product documentation and datasheets.</body></html>', 'html')
      if (url === doc) return result(url, 'Acme Devices ZX900012-XN datasheet. Technical specifications. '.repeat(5))
      throw Error('Unexpected fetch: ' + url)
    },
  }
  return { ctx: { web: { ...web, lookupManufacturer: structuredFixture(request => web.fetch(request)) } } as unknown as Pick<Context, 'web'>, base, catalog, lookalike, phantom, doc, fetches, searches }
}

void test('Only a published same-brand catalog landing is corroborated; lookalikes and script links are never followed', async () => {
  const f = linkedFixture()
  const report = await investigateResearch(f.ctx, { question }, new AbortController().signal, planResearch, executeResearch)
  assert.equal(report.readRelevantCount, 1)
  assert.equal(report.sources.find(source => source.url === f.doc)?.status, 'read_relevant')
  assert.equal(f.fetches.filter(url => url === f.catalog).length, 1)
  assert.equal(f.fetches.includes(f.lookalike), false)
  assert.equal(f.fetches.includes(f.phantom), false)
  assert.equal(f.searches.filter(query => query.includes('site:catalog.acmedevices.com')).length, 2)
})

void test('Catalog redirect to another origin does not authorize scoped search on that landing or target', async () => {
  const f = linkedFixture(true)
  const report = await investigateResearch(f.ctx, { question }, new AbortController().signal, planResearch, executeResearch)
  assert.equal(f.fetches.filter(url => url === f.catalog).length, 1)
  assert.equal(f.fetches.includes(f.lookalike), false)
  assert.equal(f.searches.some(query => query.includes('site:catalog.acmedevices.com')), false)
  assert.equal(report.readRelevantCount, 0)
})

void test('Publisher identity appearing only inside an inert script does not corroborate the organization', async () => {
  const { ctx, requests } = fixture({ home: '<html><head><script>var fake="<title>Acme Devices</title>'
    + '<body>Acme Devices manufacturer</body>"</script><title>Different Company</title></head>'
    + '<body>Unrelated page</body></html>' })
  const report = await investigateResearch(ctx, { question }, new AbortController().signal, planResearch, executeResearch)
  assert.equal(requests.search.some(query => query.includes('site:acme.example')), false)
  assert.equal(report.readRelevantCount, 0)
})

void test('Technical document cannot claim evidence from an inert template or hidden ancestor', async () => {
  for (const container of ['template', 'textarea', 'div hidden']) {
    const doc = '<html><head><title>Product page</title></head><body><p>Ordinary generic page. </p><' + container + '>'
      + 'Acme Devices ZX900012-XN datasheet. Technical specifications. '.repeat(6)
      + '</' + (container.split(' ')[0] ?? '') + '></body></html>'
    const { ctx } = fixture({ doc, docKind: 'html' })
    const report = await investigateResearch(ctx, { question }, new AbortController().signal, planResearch, executeResearch)
    assert.equal(report.readRelevantCount, 0, container)
  }
})

void test('An injected cross-origin exact source result cannot establish technical evidence', async () => {
  const { ctx } = fixture({ docUrl: 'https://evil.example/forged.html' })
  const report = await investigateResearch(ctx, { question }, new AbortController().signal, planResearch, executeResearch)
  assert.equal(report.readRelevantCount, 0)
})

void test('Catalog links inside quoted attributes or hidden ancestors cannot authorize a new origin', async () => {
  for (const html of [
    '<div title=\'<a href="https://catalog.acmedevices.com/products">Technical resources</a>\'>Generic</div>',
    '<div hidden><a href="https://catalog.acmedevices.com/products">Technical resources</a></div>',
  ]) {
    const f = linkedFixture(false, html)
    const report = await investigateResearch(f.ctx, { question }, new AbortController().signal, planResearch, executeResearch)
    assert.equal(f.fetches.includes(f.catalog), false)
    assert.equal(report.readRelevantCount, 0)
  }
})

void test('CSS-hidden model text is not read evidence without a governed renderer', async () => {
  const doc = '<html><head><title>Catalog</title><style>.secret {display:none}</style></head>'
    + '<body><div class="secret">' + 'Acme Devices ZX900012-XN datasheet. Technical specification. '.repeat(6)
    + '</div><p>Generic catalog.</p></body></html>'
  const { ctx } = fixture({ doc, docKind: 'html' })
  const report = await investigateResearch(ctx, { question }, new AbortController().signal, planResearch, executeResearch)
  assert.equal(report.readRelevantCount, 0)
  assert.equal(report.sources.find(source => source.url === exact)?.status, 'not_checked')
})

void test('CSS-hidden catalog anchors cannot broaden the already corroborated publisher origin', async () => {
  const html = '<style>.secret {display:none}</style><div class="secret">'
    + '<a href="https://catalog.acmedevices.com/products">Technical resources</a></div>'
  const f = linkedFixture(false, html)
  const report = await investigateResearch(f.ctx, { question }, new AbortController().signal, planResearch, executeResearch)
  assert.equal(f.fetches.includes(f.catalog), false)
  assert.equal(report.readRelevantCount, 0)
})

void test('only proven no_exact can attempt one literal prefix; product family and full model survive', async () => {
  const request = 'Busca la ficha técnica oficial del procesador Acme Devices W-2145. No uses archivos personales.'
  for (const kind of ['no_exact', 'ambiguous', 'malformed', 'incomplete', 'cooldown', 'unavailable'] as const) {
    const names: string[] = []
    const queries: string[] = []
    const web = {
      async resolveManufacturer(input: ManufacturerLookupRequest, allowShorter: boolean) {
        names.push(input.manufacturer)
        assert.equal(allowShorter, true)
        if (kind !== 'no_exact') return { queriedName: input.manufacturer, outcome: { kind } }
        names.push('Acme')
        return { queriedName: 'Acme', outcome: {
          kind: 'match', result: { entityId: 'Q12345', website: official, source: 'https://www.wikidata.org/wiki/Q12345' },
        } }
      },
      async fetch({ url }: { url: string }) {
        assert.equal(url, official)
        return result(url, '<html><head><title>Acme Company</title></head><body>Acme product documentation.</body></html>', 'html')
      },
      async search(req: WebSearchRequest) {
        queries.push(req.query)
        return { sources: [], truncated: false }
      },
    }
    const output = await discoverTechnicalReference({ web } as unknown as Pick<Context, 'web'>, request, new AbortController().signal)
    assert.ok(output)
    assert.deepEqual(names, kind === 'no_exact' ? ['Acme Devices', 'Acme'] : ['Acme Devices'])
    if (kind === 'no_exact') {
      assert.equal(queries.length, 1)
      assert.match(queries[0] ?? '', /"W-2145" "Devices".*site:acme.example/)
    } else assert.equal(queries.length, 0)
  }
})

void test('narrowed publisher leads require full literal model AND preserved product family metadata', async () => {
  const request = 'Find the official datasheet for Acme Devices W-2145.'
  for (const item of [
    { title: 'Acme Devices family', exact: false },
    { title: 'Acme Devices W-2146 datasheet', exact: false },
    { title: 'Acme Devices W-2145-X datasheet', exact: false },
    { title: 'Acme Devices W-2145.2 datasheet', exact: false },
    { title: 'Acme Devices W-2145/2 datasheet', exact: false },
    { title: 'Acme Devices rev.W-2145 datasheet', exact: false },
    { title: 'Acme Devices rev/W-2145 datasheet', exact: false },
    { title: 'Acme Devices W-2145. Technical specifications', exact: true },
    { title: 'Acme W-2145 datasheet', exact: false },
    { title: 'Acme Devices W-2145 technical specifications', exact: true },
    { title: 'Acme Devices ' + 'x'.repeat(480) + ' W-2145-X', exact: false },
    { title: 'Acme Devices ' + 'x'.repeat(480) + ' W-2145.2', exact: false },
    { title: 'Acme Devices ' + 'x'.repeat(480) + ' W-2145 ', exact: true },
    { title: 'Acme Devices', snippet: 'Acme Devices ' + 'x'.repeat(1480) + ' W-2145/2', exact: false },
    { title: 'Acme Devices', snippet: 'Acme Devices ' + 'x'.repeat(1480) + ' W-2145 ', exact: true },
  ]) {
    const target = 'https://acme.example/W-2145.html'
    const web = {
      async resolveManufacturer() {
        return { queriedName: 'Acme', outcome: {
          kind: 'match', result: { entityId: 'Q12345', website: official, source: 'https://www.wikidata.org/wiki/Q12345' },
        } }
      },
      async fetch({ url }: { url: string }) {
        return result(url, '<html><head><title>Acme Company</title></head><body>Acme documentation.</body></html>', 'html')
      },
      async search() { return { sources: [{ url: target, title: item.title,
        ...('snippet' in item ? { snippet: item.snippet } : {}) }], truncated: false } },
    }
    const output = await discoverTechnicalReference({ web } as unknown as Pick<Context, 'web'>, request, new AbortController().signal)
    assert.ok(output)
    assert.equal(output.leads.some(lead => !lead.discoveryOnly), item.exact, item.title)
  }
})

void test('technical read requires literal model and narrowed family in visible body, not URL or metadata', async () => {
  const question = 'Acme Devices W-2145 technical specifications'
  const target = 'https://acme.example/W-2145.html'
  for (const item of [
    { body: 'Acme Devices family technical specifications. ', exact: false },
    { body: 'Acme Devices W-2145-X technical specifications. ', exact: false },
    { body: 'Acme Devices W-2145.2 technical specifications. ', exact: false },
    { body: 'Acme Devices W-2145/2 technical specifications. ', exact: false },
    { body: 'Acme Devices rev.W-2145 technical specifications. ', exact: false },
    { body: 'Acme Devices rev/W-2145 technical specifications. ', exact: false },
    { body: 'Acme Devices W-2145. Technical specifications. ', exact: true },
    { body: 'Acme Devices W-2146 technical specifications. ', exact: false },
    { body: 'Acme W-2145 technical specifications. ', exact: false },
    { body: 'Acme Devices W-2145 technical specifications. ', exact: true },
    { body: 'Acme Devices ' + 'x'.repeat(1430) + ' W-2145-X technical specifications. ', exact: false },
    { body: 'x'.repeat(696) + 'rev/W-2145 Acme Devices technical specifications. ', exact: false },
    { body: 'Acme Devices ' + 'x'.repeat(47970) + ' W-2145.2 technical specifications. ', exact: false },
  ]) {
    const web = {
      async resolveManufacturer() { return { queriedName: 'Acme', outcome: {
        kind: 'match', result: { entityId: 'Q12345', website: official, source: 'https://www.wikidata.org/wiki/Q12345' },
      } } },
      async fetch({ url }: { url: string }) {
        if (url === official)
          return result(url, '<html><head><title>Acme Company</title></head><body>Acme documentation.</body></html>', 'html')
        return result(url, '<html><head><title>Acme Devices W-2145</title></head><body><p>'
          + (item.body.length > 100 ? item.body : item.body.repeat(8)) + '</p></body></html>', 'html')
      },
      async search(req: WebSearchRequest) {
        return { sources: req.query.includes('site:acme.example')
          ? [{ url: target, title: 'Acme Devices W-2145 technical specifications' }] : [], truncated: false }
      },
    }
    const report = await investigateResearch({ web } as unknown as Pick<Context, 'web'>, { question },
      new AbortController().signal, planResearch, executeResearch)
    assert.equal(report.readRelevantCount > 0, item.exact, item.body)
  }
})

void test('technical slices never certify a clipped identifier on an artificial edge', () => {
  const identity = { model: 'W-2145', family: 'Devices' }
  const prefix = 'Devices ' + 'x'.repeat(1435) + ' '
  const text = prefix + 'W-2145-X technical specifications'
  const clipEnd = prefix.length + 'W-2145'.length
  assert.equal(hasTechnicalReadIdentity(boundedTechnicalSlice(text, 0, clipEnd), identity), false)
  const start = 'x'.repeat(696) + 'rev/'
  assert.equal(hasTechnicalReadIdentity(boundedTechnicalSlice(start + 'W-2145 Devices specifications', start.length, 1450), identity), false)
  const short = 'Devices ' + 'x'.repeat(265) + ' W-2145.2'
  assert.equal(hasTechnicalReadIdentity(boundedTechnicalSlice(short, 0, 280), identity), false)
  assert.equal(hasTechnicalReadIdentity(boundedTechnicalSlice('Devices W-2145. Technical specifications', 0, 24), identity), true)
})

void test('bounded front technical identity corrects a software catalogue misclassification without losing explicit publisher', () => {
  const prompts = [
    'Intel Xeon W-2145: memoria DDR4 máxima soportada por el procesador, velocidades compatibles y soporte ECC según ark.intel.com',
    'Intel Xeon W-2145 official specifications memory channels DDR4 max speed ECC support ark.intel.com',
  ]
  for (const q of prompts) {
    const plan = planResearch(q, 'software')
    assert.equal(plan.question, q)
    assert.equal(plan.domain, 'general')
    assert.equal(plan.totalBatches, 1)
    assert.equal(plan.candidates.length, 0)
    assert.ok(plan.queries.length >= 1 && plan.queries.length <= 3)
    assert.ok(plan.queries.every(query => query.includes('"W-2145"') && query.includes('"Intel Xeon"')
      && query.includes('site:ark.intel.com') && !query.includes('"DDR4 max"')))
    assert.equal(planResearch(q, 'public_health').domain, 'public_health')
  }
  const generic = 'Acme Devices ZX900012-XN official specifications voltage power dimensions'
  const plan = planResearch(generic, 'software')
  assert.equal(plan.domain, 'general')
  assert.ok(plan.queries.every(query => query.includes('ZX900012-XN') && query.includes('Acme Devices') && !query.includes('site:')))
  assert.equal(planResearch('Python 3.12 API package installation documentation', 'software').domain, 'software')
  assert.equal(planResearch('Intel Xeon W-2145 versus W-2146 official specifications', 'software').domain, 'software')
})

void test('literal publisher rejects off-host leads and final origin redirects; matching body is still required', async () => {
  const q = 'Acme Devices ZX900012-XN official specifications voltage power dimensions docs.acme.com'
  const wanted = 'https://docs.acme.com/exact'
  const wrong = 'https://other.acme.com/exact'
  const wrongPath = 'https://docs.acme.com/different-document'
  const body = 'Acme Devices ZX900012-XN technical specifications. Voltage power dimensions. '.repeat(5)
  for (const kind of ['success','redirect','wrong-path','wrong-body','wrong-topic','partial-topic','wrong-host'] as const) {
    const fetches: string[] = [], searches: string[] = []
    const web = {
      async search(request: WebSearchRequest): Promise<WebSearchResult> {
        searches.push(request.query)
        return { sources: [{ url: kind === 'wrong-host' ? wrong : wanted, title: 'Acme Devices ZX900012-XN specifications' }], truncated: false }
      },
      async fetch(request: { url: string }): Promise<WebFetchResult> {
        fetches.push(request.url)
        const finalUrl = kind === 'redirect' ? wrong : kind === 'wrong-path' ? wrongPath : wanted
        const visible = kind === 'wrong-body' ? body.replaceAll('ZX900012-XN','ZX900012-XX')
          : kind === 'wrong-topic' ? body.replaceAll('Voltage power dimensions', 'Packaging warranty')
            : kind === 'partial-topic' ? body.replaceAll('Voltage power dimensions', 'Voltage') : body
        return result(finalUrl, visible)
      },
      async resolveManufacturer() { throw Error('must not widen literal host') },
    }
    const report = await investigateResearch({ web } as unknown as Pick<Context, 'web'>,
      { question: q, domain: 'software' }, new AbortController().signal, planResearch, executeResearch)
    assert.equal(report.readRelevantCount, kind === 'success' ? 1 : 0)
    assert.ok(searches.every(query => query.includes('site:docs.acme.com')))
    assert.deepEqual(fetches, kind === 'wrong-host' ? [] : [wanted])
  }
})

void test('front technical identity demands literal requested facets in actual multilingual visible evidence', () => {
  const identity = { model: 'W-2145', family: 'Intel Xeon', frontTopic: 'memoria DDR4 máxima soportada por el procesador, velocidades compatibles y soporte ECC' }
  assert.equal(hasTechnicalReadIdentity('Intel Xeon W-2145. Max Memory Size, DDR4 memory speed, ECC support.', identity), true)
  assert.equal(hasTechnicalReadIdentity('Intel Xeon W-2145. Technical specifications: memory size and DDR4 speed. Warranty.', identity), false)
  assert.equal(hasTechnicalReadIdentity('Intel Xeon W-2145. Technical specifications: packaging and warranty.', identity), false)
  assert.equal(hasTechnicalReadIdentity('Intel Xeon W-2145. Technical specifications: memory size, ECC support and DDR5 speed.', identity), false)
})
