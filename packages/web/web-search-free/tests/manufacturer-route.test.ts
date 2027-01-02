import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FreeSearchProvider } from '../src/provider.ts'

const name = 'Acme Devices'
const website = 'https://acme.example/'
const row = { id: 'Q12345', label: name, description: 'electronics manufacturer',
  match: { type: 'label', language: 'en', text: name } }
const statement = { id: 'Q12345$abc', rank: 'preferred', mainsnak: { snaktype: 'value', property: 'P856',
  datatype: 'url', datavalue: { type: 'string', value: website } } }

void test('documented provider obtains exact entity and P856 with only two anonymous fixed GET requests', async () => {
  const calls: URL[] = []
  const provider = new FreeSearchProvider({ engines: ['bing', 'wikidata'], fetcher: async (raw, init) => {
    const url = new URL(raw)
    calls.push(url)
    assert.equal(url.origin + url.pathname, 'https://www.wikidata.org/w/api.php')
    assert.equal(init?.credentials, 'omit')
    assert.equal(init?.redirect, 'error')
    if (url.searchParams.get('action') === 'wbsearchentities') {
      assert.equal(url.searchParams.get('search'), name)
      return Response.json({ search: [row], success: 1 })
    }
    assert.equal(url.searchParams.get('entity'), row.id)
    assert.equal(url.searchParams.get('property'), 'P856')
    return Response.json({ claims: { P856: [statement] }, success: 1 })
  } })
  const output = await provider.lookupManufacturer({ manufacturer: name, collectionBudgetMs: 1000 })
  assert.deepEqual(output, { entityId: row.id, website, source: 'https://www.wikidata.org/wiki/Q12345' })
  assert.equal(calls.length, 2)
  await provider.lookupManufacturer({ manufacturer: name, collectionBudgetMs: 1000 })
  assert.equal(calls.length, 2)
})

void test('parent abort while looking up organization prevents the claim request', async () => {
  const parent = new AbortController()
  const reason = new Error('parent cancellation')
  let calls = 0
  const provider = new FreeSearchProvider({ engines: ['wikidata'], fetcher: async () => {
    calls++; parent.abort(reason); return new Promise<Response>(() => {})
  } })
  await assert.rejects(provider.lookupManufacturer({ manufacturer: name, collectionBudgetMs: 1000 }, parent.signal), reason)
  assert.equal(calls, 1)
})

void test('disabled engine, ambiguous entities and API rate limit never authorize a website', async () => {
  let calls = 0
  const disabled = new FreeSearchProvider({ engines: ['bing'], fetcher: async () => { calls++; return new Response() } })
  assert.equal(await disabled.lookupManufacturer({ manufacturer: name, collectionBudgetMs: 1000 }), undefined)
  assert.equal(calls, 0)
  for (const response of [Response.json({ search: [row, { ...row, id: 'Q12346' }], success: 1 }),
    Response.json({ error: { code: 'ratelimited' } }, { status: 200 })]) {
    const provider = new FreeSearchProvider({ engines: ['wikidata'], fetcher: async () => { calls++; return response } })
    assert.equal(await provider.lookupManufacturer({ manufacturer: name, collectionBudgetMs: 1000 }), undefined)
  }
  assert.equal(calls, 2)
})

void test('manufacturer lookup shares cooldown with contextual search and does not retry an API maxlag denial', async () => {
  let calls = 0
  const provider = new FreeSearchProvider({ engines: ['wikidata'], fetcher: async () => {
    calls++; return Response.json({ error: { code: 'maxlag' } }, { headers: { 'retry-after': '300' } })
  } })
  assert.equal(await provider.lookupManufacturer({ manufacturer: name, collectionBudgetMs: 1000 }), undefined)
  assert.equal(await provider.lookupManufacturer({ manufacturer: name, collectionBudgetMs: 1000 }), undefined)
  await assert.rejects(provider.search({ query: 'significado de RD en geografia', collectionBudgetMs: 1000 }))
  assert.equal(calls, 1)
})

void test('a concurrent manufacturer query cannot start a second API request while the first is unresolved', async () => {
  let calls = 0
  let complete: (response: Response) => void = () => {}
  const provider = new FreeSearchProvider({ engines: ['wikidata'], fetcher: async () => {
    calls++
    return new Promise<Response>((resolve) => { complete = resolve })
  } })
  const first = provider.lookupManufacturer({ manufacturer: name, collectionBudgetMs: 1000 })
  await Promise.resolve()
  assert.equal(await provider.lookupManufacturer({ manufacturer: 'Other Devices', collectionBudgetMs: 1000 }), undefined)
  await assert.rejects(provider.search({ query: 'significado de RD en geografia', collectionBudgetMs: 1000 }))
  complete(Response.json({ search: [], success: 1 }))
  assert.equal(await first, undefined)
  assert.equal(calls, 1)
})

void test('contextual alias maxlag or Retry-After denial blocks manufacturer requests for the same cooldown', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  for (const response of [Response.json({ error: { code: 'maxlag' } }, { headers: { 'retry-after': '300' } }),
    new Response('', { status: 429, headers: { 'retry-after': '300' } }),
    new Response('malformed JSON', { status: 200, headers: { 'retry-after': '300' } }),
    Response.json({ success: 1 }, { headers: { 'retry-after': '300' } })]) {
    const calls: URL[] = []
    const provider = new FreeSearchProvider({ engines: ['wikidata'], fetcher: async (url) => {
      calls.push(new URL(url))
      return response
    } })
    await assert.rejects(provider.search({ query: 'significado de RD en geografia', collectionBudgetMs: 1000 }))
    assert.equal(calls[0]?.searchParams.get('maxlag'), '5')
    now += 121_000
    assert.equal(await provider.lookupManufacturer({ manufacturer: name, collectionBudgetMs: 1000 }), undefined)
    assert.equal(calls.length, 1)
  }
})

void test('a denial installs cooldown before releasing the API lock to queued work', async () => {
  let calls = 0
  let queued: Promise<unknown> | undefined
  const blocked = new Response('', { status: 429, headers: { 'retry-after': '300' } })
  const get = blocked.headers.get.bind(blocked.headers)
  blocked.headers.get = (key: string) => {
    if (key === 'retry-after') queueMicrotask(() => {
      queued = provider.lookupManufacturer({ manufacturer: name, collectionBudgetMs: 1000 })
    })
    return get(key)
  }
  const provider = new FreeSearchProvider({ engines: ['wikidata'], fetcher: async () => {
    calls++
    return calls === 1 ? blocked : Response.json({ search: [], success: 1 })
  } })
  await assert.rejects(provider.search({ query: 'significado de RD en geografia', collectionBudgetMs: 1000 }))
  assert.notEqual(queued, undefined)
  assert.equal(await queued, undefined)
  assert.equal(calls, 1)
})

void test('only complete valid no-exact results permit a caller to consider a shorter literal name', async () => {
  const cases = [
    { body: { search: [], success: 1 }, expected: 'no_exact' },
    { body: { search: [], success: 1, 'search-continue': 8 }, expected: 'incomplete' },
    { body: { search: Array.from({ length: 8 }, () => row), success: 1 }, expected: 'incomplete' },
    { body: { search: [{ ...row, match: {} }], success: 1 }, expected: 'malformed' },
    { body: { search: [{ ...row, label: 'Other Company', match: { ...row.match, text: 'Wrong Company' } }], success: 1 },
      expected: 'malformed' },
    { body: { search: [{ ...row, label: 'Other Company', match: { ...row.match, type: 'alias', text: 'Wrong Company' },
      aliases: ['Unrelated Company'] }], success: 1 }, expected: 'malformed' },
    { body: { search: [{ ...row, label: 'Other Company', match: { ...row.match, text: 'Other Company' } },
      { ...row, label: 'Other Company', match: { ...row.match, text: 'Other Company' } }], success: 1 }, expected: 'malformed' },
    { body: { search: [row, { ...row, id: 'Q12346' }], success: 1 }, expected: 'ambiguous' },
    { body: { search: [{ ...row, description: 'product family' }], success: 1 }, expected: 'ambiguous' },
    { body: { search: [], success: 1, warnings: {} }, expected: 'incomplete' },
  ]
  for (const fixture of cases) {
    let requests = 0
    const provider = new FreeSearchProvider({ engines: ['wikidata'], fetcher: async () => {
      requests++
      return Response.json(fixture.body)
    } })
    const outcome = await provider.lookupManufacturerOutcome({ manufacturer: name, collectionBudgetMs: 1000 })
    assert.equal(outcome.kind, fixture.expected)
    assert.equal(requests, 1)
  }
})

void test('missing P856 and blocked response are never no_exact', async () => {
  let calls = 0
  const provider = new FreeSearchProvider({ engines: ['wikidata'], fetcher: async () => {
    calls++
    return calls === 1 ? Response.json({ search: [row], success: 1 }) : Response.json({ claims: {}, success: 1 })
  } })
  assert.equal((await provider.lookupManufacturerOutcome({ manufacturer: name, collectionBudgetMs: 1000 })).kind, 'unavailable')
  assert.equal(calls, 2)
  const blocked = new FreeSearchProvider({ engines: ['wikidata'], fetcher: async () => new Response('', { status: 429 }) })
  assert.equal((await blocked.lookupManufacturerOutcome({ manufacturer: name, collectionBudgetMs: 1000 })).kind, 'cooldown')
})
