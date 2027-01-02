import assert from 'node:assert/strict'
import { test } from 'node:test'
import { awaitSearchWork, preciseSearchAnchors, hasSearchLeadQuality, selectSearchLeads, gatherSearchQueries, prioritizeSearchLeads, missingSearchAnchors, searchQueryVariants } from '../src/search-quality.ts'

const lead = (title: string, url = 'https://example.test/source') => ({ title, url })

void test('generic search sources must actually match topic; no special topic list', () => {
  assert.equal(hasSearchLeadQuality('mejores métodos cultivo orquídeas', [lead('Noticias de política')]), false)
  assert.equal(hasSearchLeadQuality('mejores métodos cultivo orquídeas', [lead('Métodos de cultivo de orquídeas')]), true)
  assert.equal(hasSearchLeadQuality('farmers market', [lead('Local farmers market opening times')]), true)
})

void test('literal model and version identifiers survive query parsing and sibling exclusion', () => {
  assert.deepEqual(preciseSearchAnchors('ficha técnica para ABC-123-X revisión v2.1'), ['ABC-123-X', 'v2.1'])
  assert.equal(hasSearchLeadQuality('ABC-123-X manual', [lead('ABC-123-Y manual')]), false)
  assert.equal(hasSearchLeadQuality('ABC-123-X manual', [lead('ABC-123-XP manual')]), false)
  assert.equal(hasSearchLeadQuality('ABC-123-X manual', [lead('ABC-123-X datasheet')]), true)
  assert.equal(hasSearchLeadQuality('ABC-123-X v2.1 manual', [lead('ABC-123-Y v2.1 manual')]), false)
  assert.equal(hasSearchLeadQuality('ABC-123-X and DEF-456-Z', [lead('DEF-456-Z documentation')]), false)
  assert.deepEqual(selectSearchLeads('ABC-123-X and DEF-456-Z', [lead('DEF-456-Z documentation')]), [lead('DEF-456-Z documentation')])
  assert.equal(hasSearchLeadQuality('Widget v2.1 manual', [lead('Widget v2.10 manual')]), false)
  assert.equal(hasSearchLeadQuality('Widget v2.1 manual', [lead('Widget v2.1 manual')]), true)
  assert.deepEqual(selectSearchLeads('ABC-123-X manual', [lead('ABC-123-Y'), lead('ABC-123-X')]), [lead('ABC-123-X')])
})

void test('explicit quoted phrase is preserved and distinct from a sibling', () => {
  assert.deepEqual(preciseSearchAnchors('buscar "Orion Studio 5" manual'), ['Orion Studio 5'])
  assert.equal(hasSearchLeadQuality('buscar "Orion Studio 5" manual', [lead('Orion Studio 50 manual')]), false)
  assert.equal(hasSearchLeadQuality('buscar "Orion Studio 5" manual', [lead('Orion Studio 5 user guide')]), true)
  assert.deepEqual(preciseSearchAnchors('news 2026 site:example.test filetype:pdf'), [])
  assert.equal(hasSearchLeadQuality('Orion II mission', [lead('Orion III mission')]), false)
  assert.equal(hasSearchLeadQuality('Orion II mission', [lead('Orion 2 mission')]), true)
  assert.equal(hasSearchLeadQuality('ab123456 manual', [lead('ab123457 manual')]), false)
})

void test('query batch retains successful sibling and input order on recoverable failure', async () => {
  const result = await gatherSearchQueries(['slow', 'failure', 'fast'], async (query) => {
    if (query === 'failure') throw new Error('fixture provider timeout')
    if (query === 'slow') await new Promise(resolve => setTimeout(resolve, 4))
    return query
  }, new AbortController().signal)
  assert.deepEqual(result.successes, [{ index: 0, value: 'slow' }, { index: 2, value: 'fast' }])
  assert.deepEqual(result.failedIndices, [1])
})

void test('all query failures reject instead of looking like successful zero results', async () => {
  const err = new Error('fixture provider unavailable')
  await assert.rejects(gatherSearchQueries(['a', 'b'], async () => { throw err }, new AbortController().signal), err)
})

void test('parent cancel wins even when a transport never returns', async () => {
  const controller = new AbortController()
  const stop = new Error('fixture cancelled')
  const result = gatherSearchQueries(['fast', 'stuck'], async query =>
    query === 'fast' ? 'ready' : new Promise<string>(() => {}), controller.signal)
  controller.abort(stop)
  await assert.rejects(result, stop)
})

void test('local search deadline retains already settled leads and aborts only outstanding work', async () => {
  let peerSignal: AbortSignal | undefined
  const result = await gatherSearchQueries(['fast', 'stuck'], async (query, signal) => {
    if (query === 'fast') return 'ready'
    peerSignal = signal
    return new Promise<string>(() => {})
  }, new AbortController().signal, 15)
  assert.deepEqual(result.successes, [{ index: 0, value: 'ready' }])
  assert.deepEqual(result.failedIndices, [1])
  assert.equal(peerSignal?.aborted, true)
})
void test('multi-entity route quality requires complete metadata coverage across independent leads', () => {
  const query = 'compare ABC-123-X and DEF-456-Z at 3200'
  const first = lead('ABC-123-X manual', 'https://one.test/spec')
  const second = lead('DEF-456-Z specification', 'https://two.test/spec')
  const wrong = lead('DEF-456-Y specification 3200', 'https://wrong.test/spec')
  assert.deepEqual(preciseSearchAnchors(query), ['ABC-123-X', 'DEF-456-Z'])
  assert.deepEqual(selectSearchLeads(query, [first, wrong, second]), [first, second])
  assert.equal(hasSearchLeadQuality(query, [first, wrong]), false)
  assert.equal(hasSearchLeadQuality(query, [first, second]), true)
  assert.equal(hasSearchLeadQuality('ABC-123-X v2.1 and DEF-456-Z v2.1', [first, second]), false)
  assert.equal(hasSearchLeadQuality('ABC-123-X v2.1 and DEF-456-Z v2.1', [
    lead('ABC-123-X v2.1 specification'), lead('DEF-456-Z v2.1 specification'),
  ]), true)
})
void test('bounded lead selection prioritizes uncovered identities rather than duplicate hits', () => {
  const query = 'ABC-123-X and DEF-456-Z'
  const first = lead('ABC-123-X manual', 'https://one.test/spec')
  const duplicate = lead('ABC-123-X more results', 'https://one.test/extra')
  const second = lead('DEF-456-Z specification', 'https://two.test/spec')
  assert.deepEqual(prioritizeSearchLeads(query, [first, duplicate, second], 2), [first, second])
  assert.deepEqual(missingSearchAnchors(query, [first]), ['DEF-456-Z'])
  assert.deepEqual(missingSearchAnchors(query, [first, second]), [])
})
void test('separated named model and standard numbers remain exact without converting measurements or years to IDs', () => {
  assert.deepEqual(preciseSearchAnchors('RTX 3060 vs RTX 4060'), ['RTX 3060', 'RTX 4060'])
  assert.deepEqual(preciseSearchAnchors('ISO 9001:2015 requirements'), ['ISO 9001:2015'])
  assert.deepEqual(preciseSearchAnchors('news in 2026; NASA 2026; RAM 3200 MHz; 3200'), [])
  assert.equal(hasSearchLeadQuality('RTX 3060 datasheet', [lead('RTX 4060 datasheet')]), false)
  assert.equal(hasSearchLeadQuality('RTX 3060 datasheet', [lead('RTX 3060 datasheet')]), true)
  assert.equal(hasSearchLeadQuality('ISO 9001:2015', [lead('ISO 9001:2008')]), false)
  assert.equal(hasSearchLeadQuality('Qwen 4.1 guide', [lead('Qwen 4.10 guide')]), false)
  assert.equal(hasSearchLeadQuality('Qwen 4.1 guide', [lead('Qwen 4.1.1 guide')]), false)
  assert.equal(hasSearchLeadQuality('Qwen4.1 guide', [lead('Qwen4.10 guide')]), false)
  assert.equal(hasSearchLeadQuality('Qwen4.1 guide', [lead('Qwen4.1.1 guide')]), false)
  assert.equal(hasSearchLeadQuality('Qwen4.1 guide', [lead('Qwen4.1 guide')]), true)
})
void test('explicit short-code definition lookup requires code and definition context in source metadata', () => {
  const query = 'significado de RD'
  const login = lead('WhatsApp Web login', 'https://social.test/rd/login')
  const photo = lead('Stock photo and gallery', 'https://photos.test/rd')
  const unrelatedCode = lead('Significado de RT', 'https://dictionary.test/rt')
  const incidentalCode = lead('RD login page', 'https://social.test/significado-rd')
  const actualDefinition = lead('RD: significado de una abreviatura', 'https://dictionary.test/entry')
  assert.deepEqual(preciseSearchAnchors(query), ['RD'])
  assert.deepEqual(selectSearchLeads(query, [login, photo, unrelatedCode, incidentalCode, actualDefinition]), [actualDefinition])
  assert.equal(hasSearchLeadQuality('what does API mean', [lead('API stands for application programming interface')]), true)
  assert.equal(hasSearchLeadQuality('what does API mean', [lead('Login via API')]), false)
  assert.equal(hasSearchLeadQuality('"RD" abbreviation meaning', [actualDefinition]), true)
  assert.deepEqual(preciseSearchAnchors('significado de casa'), [])
})
void test('an explicit short-code context is retained rather than guessing a country or industry', () => {
  const query = 'what does RD mean in healthcare'
  const finance = lead('RD abbreviation meaning in finance')
  const healthcare = lead('RD stands for a healthcare abbreviation')
  assert.deepEqual(selectSearchLeads(query, [finance, healthcare]), [healthcare])
  assert.deepEqual(selectSearchLeads('significado de RD', [finance, healthcare]), [finance, healthcare])
  assert.equal(hasSearchLeadQuality('what does API mean in login', [lead('API stands for an interface used for login requests')]), true)
})
void test('citation identifiers retain exact DOI suffix rather than sharing a numeric family prefix', () => {
  const query = 'find DOI 10.1000/abc-123'
  assert.deepEqual(preciseSearchAnchors(query), ['10.1000/abc-123'])
  assert.equal(hasSearchLeadQuality(query, [lead('DOI 10.1000/abc-124')]), false)
  assert.equal(hasSearchLeadQuality(query, [lead('DOI 10.1000/abc-123/supplement')]), false)
  assert.equal(hasSearchLeadQuality(query, [lead('Study citation 10.1000/abc-123')]), true)
})
void test('lowercase named references are precise, ordinary labeled quantities and years are not', () => {
  assert.deepEqual(preciseSearchAnchors('rtx 3060 vs rtx 4060'), ['rtx 3060', 'rtx 4060'])
  assert.deepEqual(preciseSearchAnchors('qwen 4.1 manual'), ['qwen 4.1'])
  assert.deepEqual(preciseSearchAnchors('iso 9001 revision'), ['iso 9001'])
  assert.deepEqual(preciseSearchAnchors('precio 3200, cost 3200, ram 3200 MHz, nasa 2026'), [])
  assert.equal(hasSearchLeadQuality('rtx 3060 manual', [lead('RTX 4060 manual')]), false)
  assert.equal(hasSearchLeadQuality('qwen 4.1 manual', [lead('Qwen 4.1.1 manual')]), false)
})

void test('short-code natural expansion is discoverable without requiring a magic definition word', () => {
  assert.equal(hasSearchLeadQuality('significado de RD en geografia', [
    lead('RD es Republica Dominicana en geografia'),
  ]), true)
  assert.equal(hasSearchLeadQuality('what does RD mean in healthcare', [
    lead('RD refers to a registered dietitian in healthcare'),
  ]), true)
  assert.equal(hasSearchLeadQuality('what does RD mean in healthcare', [
    lead('RD refers to a roadway in transport'),
  ]), false)
})
void test('explicit site and document operators prevent unconstrained reformulation', () => {
  assert.deepEqual(searchQueryVariants('ABC-123-X datasheet site:manufacturer.test'), [])
  assert.deepEqual(searchQueryVariants('ABC-123-X manual filetype:pdf'), [])
  assert.deepEqual(searchQueryVariants('RD significado -site:social.test'), [])
  assert.ok(searchQueryVariants('ABC-123-X datasheet').some(query => query.includes('"ABC-123-X"')))
})

void test('explicit site/filetype discovery constraints reject unrelated hosts and wrong URL suffixes', () => {
  const query = 'Orion-II datasheet site:vendor.example filetype:pdf'
  const wrongHost = lead('Orion II datasheet', 'https://unrelated.example/orion-ii.pdf')
  const deceptiveHost = lead('Orion II datasheet', 'https://vendor.example.bad/orion-ii.pdf')
  const wrongFile = lead('Orion II datasheet', 'https://vendor.example/orion-ii.html')
  const right = lead('Orion II datasheet', 'https://docs.vendor.example/orion-ii.PDF')
  const wrongSibling = lead('Orion III datasheet', 'https://vendor.example/orion-iii.pdf')
  assert.deepEqual(preciseSearchAnchors(query), ['Orion-II'])
  assert.deepEqual(selectSearchLeads(query, [wrongHost, deceptiveHost, wrongFile, wrongSibling, right]), [right])
  assert.equal(hasSearchLeadQuality(query, [wrongHost, wrongFile]), false)
  assert.equal(hasSearchLeadQuality(query, [right]), true)
  assert.deepEqual(selectSearchLeads('Orion-II datasheet -site:vendor.example', [right, wrongHost]), [wrongHost])
  assert.equal(hasSearchLeadQuality('Orion-II datasheet after:2026-01-01', [right]), false)
})
void test('short contiguous model generation and compound hardware identity reject plausible siblings', () => {
  const model = 'Qwen4 Max technical documentation'
  assert.equal(hasSearchLeadQuality(model, [lead('Qwen3 Max technical documentation')]), false)
  assert.equal(hasSearchLeadQuality(model, [lead('Qwen4 Max technical documentation')]), true)
  const hardware = 'HP Z4 G4 manual'
  assert.equal(hasSearchLeadQuality(hardware, [lead('HP Z4 G5 manual')]), false)
  assert.deepEqual(selectSearchLeads(hardware, [lead('HP Z4 G5 manual')]), [])
  assert.equal(hasSearchLeadQuality(hardware, [lead('HP Z4 G4 manual')]), true)
  assert.deepEqual(preciseSearchAnchors('area m2, speed 10 MHz, 3200'), [])
})

void test('non-Error provider rejection is an Error retaining the original cause', async () => {
  const reason = { code: 'FIXTURE_UNKNOWN', marker: 'public synthetic value' }
  await assert.rejects(awaitSearchWork(new AbortController().signal, async () => { throw reason }),
    error => error instanceof Error && error.cause === reason)
})

void test('non-Error parent cancellation remains a rejection with original cause, never partial success', async () => {
  const controller = new AbortController()
  const reason = 'fixture cancelled by parent'
  const pending = gatherSearchQueries(['a', 'b'], async () => new Promise<string>(() => {}), controller.signal)
  controller.abort(reason)
  await assert.rejects(pending, error => error instanceof Error && error.cause === reason)
})

void test('all failed query routes preserve non-Error rejection cause instead of reporting empty success', async () => {
  const reason = 'synthetic upstream unavailable'
  await assert.rejects(gatherSearchQueries(['a'], async () => { throw reason }, new AbortController().signal),
    error => error instanceof Error && error.cause === reason)
})
