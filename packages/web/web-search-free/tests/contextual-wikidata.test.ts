import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FreeSearchProvider, type FreeSearchFetcher } from '../src/provider.ts'
import { Context } from '@phoenix-ai/cordis'
import WebRuntime, { hasSearchLeadQuality } from '@phoenix-ai/dsh-web'

const q = 'significado de RD en geografia'
const entity = (id: string, label: string, description: string, code: string) => ({
  id, label, description, aliases: [code], match: { type: 'alias', language: 'es', text: code },
})
const rd = [entity('Q786', 'República Dominicana', 'país de América ubicado en la región del Caribe', 'RD'),
  entity('Q54949532', 'RD', 'línea celular', 'RD'),
  entity('Q6107151', 'Revolución Democrática', 'partido político chileno', 'RD'),
  entity('Q16957', 'Alemania Oriental', 'estado de Europa Central', 'RDA')]
const entityResponse = (search: unknown[]) => new Response(JSON.stringify({ search, success: 1 }), { status: 200 })
const bing = new Response('<li class="b_algo"><h2><a href="https://example.org/weather">'
  + 'weather forecast</a></h2><p>Today weather</p></li>')

function provider(items: unknown[], calls: string[], fallback?: FreeSearchFetcher) {
  return new FreeSearchProvider({ engines: ['bing', 'duckduckgo', 'wikidata'], fetcher: async (url, init) => {
    calls.push(url)
    if (!url.startsWith('https://www.wikidata.org/w/api.php?')) return fallback?.(url, init) ?? bing.clone()
    return entityResponse(items)
  } })
}

void test('Contextual exact alias lookup uses Wikidata before generic HTML and no private context leaves the host', async () => {
  const calls: string[] = []
  const p = provider(rd, calls)
  const result = await p.search({ query: q, maxResults: 5 })
  assert.deepEqual(result.sources.map(source => source.url), ['https://www.wikidata.org/wiki/Q786'])
  assert.match(result.sources[0]?.snippet ?? '', /RD: República Dominicana/)
  assert.match(result.sources[0]?.snippet ?? '', /país de América/)
  assert.match(result.content ?? '', /discovery|unconfirmed/i)
  assert.equal(hasSearchLeadQuality(q, result.sources), true)
  assert.equal(calls.length, 1)
  const url = new URL(calls[0]!)
  assert.equal(url.searchParams.get('action'), 'wbsearchentities')
  assert.equal(url.searchParams.get('search'), 'RD')
  assert.equal(url.searchParams.get('language'), 'es')
  assert.equal(url.href.includes('geografia'), false)
  await p.search({ query: q, maxResults: 5 })
  assert.equal(calls.length, 1)
})

void test('A different acronym resolves using literal context; no hardcoded country or blind ranking', async () => {
  const calls: string[] = []
  const p = provider([entity('Q12', 'Alpha', 'concepto de física', 'ABC'),
    entity('Q13', 'Beta', 'concepto de informática', 'ABC')], calls)
  const result = await p.search({ query: 'significado de ABC en informática' })
  assert.deepEqual(result.sources.map(source => source.url), ['https://www.wikidata.org/wiki/Q13'])
})

void test('Multiple context matches remain explicitly ambiguous even when result cap hides one', async () => {
  const calls: string[] = []
  const p = provider([entity('Q21', 'Alpha', 'país europeo', 'AA'), entity('Q22', 'Alfa', 'país asiático', 'AA')], calls)
  const result = await p.search({ query: 'significado de AA en geografia', maxResults: 1 })
  assert.equal(result.sources.length, 1)
  assert.equal(result.truncated, true)
  assert.match(result.sources[0]?.snippet ?? '', /ambigu/i)
  assert.match(result.content ?? '', /ambigu/i)
})

void test('Unrelated description, prefix alias and malformed ID never provide coverage', async () => {
  const calls: string[] = []
  const p = provider([rd[1], rd[3], entity('https://evil.test/', 'Alpha', 'país', 'RD'),
    { ...entity('Q1', 'Bogus', 'país', 'RD'), match: { type: 'alias', language: 'es', text: 'RDC' } }], calls)
  const result = await p.search({ query: q })
  assert.equal(result.sources.length, 0)
  assert.equal(hasSearchLeadQuality(q, result.sources), false)
  assert.equal(calls.filter(url => url.includes('wikidata.org')).length, 1)
})

void test('No generic/default search, unconstrained acronym, explicit operator, DOI or exact SKU enters entity API', async () => {
  for (const query of ['weather forecast', 'significado de RD', 'significado de RD en geografia site:example.org',
    'HMA81GR7CJR8N-XN datasheet', '10.1016/j.example.2024.001 citation']) {
    const calls: string[] = []
    const p = provider(rd, calls)
    await p.search({ query }).catch(() => {})
    assert.ok(calls.length > 0)
    assert.ok(calls.every(url => !url.includes('wikidata.org')), query)
  }
})

void test('API rate limiting uses existing cooldown and generic route; never retries challenged Wikidata', async () => {
  const calls: string[] = []
  const p = new FreeSearchProvider({ engines: ['bing', 'wikidata'], fetcher: async (url) => {
    calls.push(url)
    return url.includes('wikidata.org') ? new Response('', { status: 429 }) : bing.clone()
  } })
  await p.search({ query: q })
  await p.search({ query: q })
  assert.equal(calls.filter(url => url.includes('wikidata.org')).length, 1)
  assert.ok(calls.some(url => url.includes('bing.com')))
})

void test('Parent abort stops entity transport, no fallback', async () => {
  const calls: string[] = []
  const controller = new AbortController()
  const p = new FreeSearchProvider({ engines: ['bing', 'wikidata'], fetcher: async (url) => {
    calls.push(url)
    controller.abort(new Error('cancelled by user'))
    return entityResponse(rd)
  } })
  await assert.rejects(p.search({ query: q }, controller.signal), /cancelled by user/)
  assert.equal(calls.length, 1)
  assert.ok(calls[0]?.includes('wikidata.org'))
})
void test('Actual web service preserves scoped alias lead and a non-factual ambiguity notice', async () => {
  const ctx = new Context()
  await ctx.plugin(WebRuntime, { searchProvider: 'free-html' })
  const calls: string[] = []
  ctx.web.registerSearchProvider(provider([entity('Q21', 'Alpha', 'país europeo', 'AA'),
    entity('Q22', 'Alfa', 'país asiático', 'AA')], calls))
  const result = await ctx.web.search({ query: 'significado de AA en geografia', maxResults: 1 })
  assert.equal(result.sources.length, 1)
  assert.equal(result.truncated, true)
  assert.match(result.content ?? '', /ambigu/i)
  assert.match(result.content ?? '', /unverified/i)
  assert.match(result.sources[0]?.snippet ?? '', /ambigu/i)
  assert.equal(calls.length, 1)
})

void test('Trailing English definition intent sends exact language and matches literal context', async () => {
  const calls: string[] = []
  const p = provider([{ ...entity('Q12', 'Alpha', 'computer science', 'ABC'),
    match: { type: 'alias', text: 'ABC', language: 'en' } }], calls)
  const result = await p.search({ query: 'ABC meaning in computer science' })
  assert.deepEqual(result.sources.map(source => source.url), ['https://www.wikidata.org/wiki/Q12'])
  assert.equal(new URL(calls[0]!).searchParams.get('language'), 'en')
})

void test('Extra substantive context is not dropped and missing qualifier never selects an alias', async () => {
  const calls: string[] = []
  const p = provider([entity('Q12', 'Alpha', 'país europeo', 'AA')], calls)
  const result = await p.search({ query: 'significado de AA en geografia europeo asiatico' })
  assert.equal(result.sources.length, 0)
})
void test('Exclusions and additional clauses retain the whole original query without alias narrowing', async () => {
  for (const query of ['significado de RD en geografia; no pais', 'significado de RD en geografia? no pais',
    'significado de RD en geografia sin paises', 'what does RD mean in geography except countries',
    'significado de RD en geografia, pero no en paises', 'significado de RD en geografia -pais',
    'significado de RD en geografia. medicina', 'significado de RD en geografia o medicina',
    'what does RD mean in geography unless country',
    'Busca vuelos a Madrid y dime qué significa RD en geografía', 'quién fue Juan y significado de RD en geografía',
    'significado de RD en geografía - pais', 'significado de RD en geografía menos paises',
    'significado de RD en geografía ni paises', 'significado de RD en geografía además busca vuelos',
    'what does RD mean in geography then find flights']) {
    const calls: string[] = []
    const p = provider(rd, calls)
    await p.search({ query }).catch(() => {})
    assert.ok(calls.length > 0)
    assert.ok(calls.every(url => !url.includes('wikidata.org')), query)
    assert.ok(calls.every(url => new URL(url).searchParams.get('q') === query), query)
  }
})

void test('Ordinary question punctuation and an acronym spelled NO do not require generic fallback', async () => {
  const calls: string[] = []
  const p = provider([...rd, entity('Q42', 'Óxido nítrico', 'compuesto de química', 'NO')], calls)
  const a = await p.search({ query: 'Por favor, ¿qué significa RD en geografía?' })
  assert.deepEqual(a.sources.map(source => source.url), ['https://www.wikidata.org/wiki/Q786'])
  const b = await p.search({ query: '¿Qué significa NO en química?' })
  assert.deepEqual(b.sources.map(source => source.url), ['https://www.wikidata.org/wiki/Q42'])
  assert.equal(calls.length, 2)
})

void test('Live API may match an English alias while displaying Spanish label and description', async () => {
  const calls: string[] = []
  const live = { ...rd[0], match: { type: 'alias', language: 'en', text: 'RD' }, aliases: ['RD'],
    display: { label: { language: 'es', value: 'República Dominicana' },
      description: { language: 'es', value: 'país de América ubicado en la región del Caribe' } } }
  const prefix = { ...entity('Q865', 'República de China', 'país de Asia oriental', 'RDC'),
    match: { type: 'alias', language: 'en', text: 'RDC' } }
  const p = provider([live, prefix], calls)
  const result = await p.search({ query: q })
  assert.deepEqual(result.sources.map(source => source.url), ['https://www.wikidata.org/wiki/Q786'])
  const snippet = result.sources[0]?.snippet ?? ''
  assert.match(snippet, /alias language: en/i)
  assert.match(snippet, /label language: es/i)
  assert.match(snippet, /description language: es/i)
  assert.match(snippet, /unverified/i)
  assert.equal(calls.length, 1)
})

void test('Cross-language alias needs literal corroboration and actual contextual description, not inferred language', async () => {
  const calls: string[] = []
  const valid = { ...entity('Q11', 'Alpha', 'país de Europa', 'AA'), match: { type: 'alias', language: 'en', text: 'AA' } }
  const p = provider([valid,
    { ...valid, id: 'Q12', aliases: ['AAA'] },
    { ...valid, id: 'Q13', match: { type: 'alias', language: 'bad:<url>', text: 'AA' } },
    { ...valid, id: 'Q14', description: 'línea celular' },
    { ...valid, id: 'Q15', match: { type: 'label', language: 'en', text: 'AA' } }], calls)
  const result = await p.search({ query: 'significado de AA en geografía' })
  assert.deepEqual(result.sources.map(source => source.url), ['https://www.wikidata.org/wiki/Q11'])
  const snippet = result.sources[0]?.snippet ?? ''
  assert.match(snippet, /alias language: en/i)
  assert.match(snippet, /description language: unreported/i)
  assert.match(snippet, /unverified/i)
})
