import { clearTimeout, setTimeout } from 'node:timers'
import { describe, expect, it, vi } from 'vitest'
import { projectEuropePmcRecords, searchEuropePmc, createScholarlySearchTool } from '../src/scholarly.ts'

const provider = {
  resultList: { result: [
    { pmid: '12345678', doi: '10.1000/test.2026', title: 'Valid scientific record',
      authorString: 'Author A; Author B', pubYear: '2026', journalTitle: 'Research Journal',
      source: 'MED', firstPublicationDate: '2026-10-16', abstractText: '<h3>Summary</h3><p>Observed data</p>' },
    { pmid: '12345678', doi: '10.1000/test.2026', title: 'Duplicate',
      authorString: 'Author A', pubYear: '2026' },
    { id: 'X', title: 'Incomplete record', authorString: 'Unknown', pubYear: '2026' },
  ] },
}
describe('Europe PMC official scholarly metadata', () => {
  it('rejects duplicates and incomplete citations without inventing metadata', () => {
    const results = projectEuropePmcRecords(provider)
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({
      key: 'pmid12345678', pmid: '12345678', doi: '10.1000/test.2026',
      title: 'Valid scientific record', year: '2026',
      url: 'https://doi.org/10.1000/test.2026',
    })
    expect(results[0]?.abstract).toContain('Observed data')
  })
  it('constructs a bounded official Europe PMC API query', async () => {
    const fetcher = vi.fn(async (url: string | URL) => {
      const parsed = new URL(String(url))
      expect(parsed.host).toBe('www.ebi.ac.uk')
      expect(parsed.pathname).toBe('/europepmc/webservices/rest/search')
      expect(parsed.searchParams.get('format')).toBe('json')
      expect(parsed.searchParams.get('pageSize')).toBe('3')
      expect(parsed.searchParams.get('cursorMark')).toBe('*')
      return new Response(JSON.stringify(provider), { status: 200 })
    }) as unknown as typeof fetch
    const response = await searchEuropePmc('Alzheimer 2026', 3, undefined, fetcher)
    expect(response.state).toBe('ok')
    expect(response.records[0]?.key).toBe('pmid12345678')
    expect(fetcher).toHaveBeenCalledOnce()
  })
  it('rejects an oversized metadata stream without waiting for the provider to finish', async () => {
    let handle: ReadableStreamDefaultController<Uint8Array> | undefined
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        handle = controller
        controller.enqueue(new Uint8Array(1_800_001).fill(0x78))
      },
      cancel() { cancelled = true },
    })
    const fetcher = vi.fn(async () => new Response(stream))
    let cancelDeadline: (() => void) | undefined
    try {
      const result = await Promise.race([
        searchEuropePmc('Artemis publications', 3, undefined, fetcher as typeof fetch),
        new Promise<undefined>((resolve) => {
          const timer = setTimeout(() => { resolve(undefined) }, 75)
          cancelDeadline = () => { clearTimeout(timer) }
        }),
      ])
      expect(result).toMatchObject({ state: 'unavailable', records: [], error: 'provider response exceeded safe length' })
      expect(cancelled).toBe(true)
    } finally {
      cancelDeadline?.()
      if (!cancelled) handle?.close()
    }
  })
  it('preserves the HTTP diagnostic when discarding an error body fails', async () => {
    const cancel = vi.fn(() => Promise.reject(new Error('test transport already closed')))
    const stream = new ReadableStream<Uint8Array>({ cancel })
    const fetcher = vi.fn(async () => new Response(stream, { status: 503 }))
    const result = await searchEuropePmc('Artemis publications', 3, undefined, fetcher as typeof fetch)
    expect(result).toMatchObject({ state: 'unavailable', records: [], error: 'provider HTTP 503' })
    expect(cancel).toHaveBeenCalledOnce()
  })
  it('reports genuine provider unavailability instead of fabricated articles', async () => {
    const fail = vi.fn(async () => { throw new Error('connection unavailable') }) as unknown as typeof fetch
    const response = await searchEuropePmc('Alzheimer', 2, undefined, fail)
    expect(response.state).toBe('unavailable')
    expect(response.records).toEqual([])
    await expect(searchEuropePmc('', 20)).rejects.toThrow()
  })
  it('provides a model-facing research tool', () => {
    const tool = createScholarlySearchTool()
    expect(tool.name).toBe('research_scholar')
    expect(tool.timeoutMs).toBeGreaterThan(10000)
  })
  it('paginates real provider metadata instead of treating ten records as a thesis limit', async () => {
    const fetcher = vi.fn(async (url: string | URL) => {
      const parsed = new URL(String(url))
      expect(parsed.searchParams.get('pageSize')).toBe('25')
      expect(parsed.searchParams.get('cursorMark')).toBe('next123')
      return new Response(JSON.stringify({
        ...provider, nextCursorMark: 'next456', hitCount: 72,
      }), { status: 200 })
    }) as unknown as typeof fetch
    const batch = await searchEuropePmc('primary health care', 25, undefined, fetcher, 'next123')
    expect(batch.state).toBe('ok')
    expect(batch.nextCursorMark).toBe('next456')
    expect(batch.hitCount).toBe(72)
    expect(batch.records).toHaveLength(1)
    await expect(searchEuropePmc('primary health care', 31, undefined, fetcher)).rejects.toThrow()
    await expect(searchEuropePmc('primary health care', 5, undefined, fetcher, 'unsafe cursor')).rejects.toThrow()
  })

  it('reads authoritative journal metadata from Europe PMC core results', () => {
    const records = projectEuropePmcRecords({ resultList: { result: [{
      pmid: '99887766', title: 'Assessment of primary health care',
      authorString: 'Scholar A', pubYear: '2023', journalInfo: { journal: { title: 'Health Systems Research' } },
    }] } })
    expect(records).toHaveLength(1)
    expect(records[0]?.journal).toBe('Health Systems Research')
  })


})
