import { describe, expect, it, vi } from 'vitest'
import { createWorldBankHealthSeriesTool, fetchWorldBankHealthSeries, HEALTH_INDICATORS } from '../src/health-series.ts'

describe('Official World Bank health indicator series', () => {
  it('keeps missing years explicit, returns original units, and reports source URI', async () => {
    const request = vi.fn(async (value: string | URL) => {
      const url = new URL(String(value))
      expect(url.origin).toBe('https://api.worldbank.org')
      expect(url.pathname).toBe('/v2/country/DOM/indicator/SP.DYN.IMRT.IN')
      expect(url.searchParams.get('date')).toBe('2023:2025')
      return new Response(JSON.stringify([
        { page: 1, pages: 1, total: 3 },
        [
          { indicator: { id: 'SP.DYN.IMRT.IN' }, date: '2025', value: null },
          { indicator: { id: 'SP.DYN.IMRT.IN' }, date: '2024', value: 25.5, obs_status: '' },
          { indicator: { id: 'SP.DYN.IMRT.IN' }, date: '2023', value: 26.2 },
        ],
      ]), { status: 200 })
    }) as unknown as typeof fetch
    const result = await fetchWorldBankHealthSeries('SP.DYN.IMRT.IN', 'DOM', 2023, 2025, request)
    expect(result.status).toBe('partial')
    expect(result.observations).toEqual([
      { year: 2023, value: 26.2, status: null, footnote: null },
      { year: 2024, value: 25.5, status: '', footnote: null },
      { year: 2025, value: null, status: null, footnote: null },
    ])
    expect(result.missingYears).toEqual([2025])
    expect(result.latestAvailableYear).toBe(2024)
    expect(result.unit).toBe('muertes por 1.000 nacidos vivos')
    expect(result.sourceUrl).toContain('format=json')
  })

  it('distinguishes missing provider data from failed network access', async () => {
    const empty = vi.fn(async () => new Response(JSON.stringify([
      { pages: 1 }, [{ indicator: { id: 'SH_UHC_SCI' }, date: '2025', value: null }],
    ]), { status: 200 })) as unknown as typeof fetch
    const nothing = await fetchWorldBankHealthSeries('SH_UHC_SCI', 'DO', 2025, 2025, empty)
    expect(nothing.status).toBe('empty')
    expect(nothing.observations[0]?.value).toBeNull()
    const offline = vi.fn(async () => { throw new Error('network blocked') }) as unknown as typeof fetch
    const absent = await fetchWorldBankHealthSeries('SH_UHC_SCI', 'DO', 2023, 2025, offline)
    expect(absent.status).toBe('unavailable')
    expect(absent.missingYears).toEqual([2023, 2024, 2025])
    expect(absent.warnings[0]).toContain('network blocked')
  })

  it('stops reading an oversized response before the provider finishes', async () => {
    const abort = vi.fn().mockRejectedValue(new Error('Upstream closed before cancel was acknowledged'))
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(125_001))
        controller.enqueue(new Uint8Array(125_001))
        // Leave the connection open. Buffering the entire response would hang.
      },
      cancel: abort,
    })
    const request = vi.fn<typeof fetch>(async () => new Response(stream))
    let watchdog: ReturnType<typeof setTimeout> | undefined
    try {
      const result = await Promise.race([
        fetchWorldBankHealthSeries('SH_UHC_SCI', 'DOM', 2024, 2024, request),
        new Promise<never>((_resolve, reject) => {
          watchdog = setTimeout(() => { reject(new Error('Oversized response was not stopped')) }, 150)
        }),
      ])
      expect(result).toMatchObject({ status: 'unavailable', observations: [], missingYears: [2024] })
      expect(result.warnings[0]).toContain('safe size')
      expect(abort).toHaveBeenCalledOnce()
    } finally {
      clearTimeout(watchdog)
    }
  })

  it('preserves split UTF-8 notes and rejects rows outside the requested series', async () => {
    const code = 'SH_UHC_SCI'
    const bytes = new TextEncoder().encode(JSON.stringify([null, [
      null, [], 'not a row',
      { date: 'invalid', indicator: { id: code }, value: 77 },
      { date: '2023', indicator: { id: code }, value: 77 },
      { date: '2025', indicator: { id: code }, value: 77 },
      { date: '2024', indicator: 'other', value: 77 },
      { date: '2024', indicator: null, value: 77 },
      { date: '2024', indicator: { id: 'other' }, value: 77 },
      { date: '2024', indicator: { id: code }, value: 64, obs_status: 'F', footnote: 'Estimación' },
    ]]))
    const split = bytes.indexOf(0xC3) + 1
    const request = vi.fn<typeof fetch>(async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, split))
        controller.enqueue(bytes.subarray(split))
        controller.close()
      },
    })))
    const result = await fetchWorldBankHealthSeries(code, 'do', 2024, 2024, request)
    expect(result).toMatchObject({
      country: 'DO', status: 'ok', missingYears: [], latestAvailableYear: 2024,
      observations: [{ year: 2024, value: 64, status: 'F', footnote: 'Estimación' }],
    })
    expect(result.warnings.join(' ')).toContain('pronóstico')
  })

  it.each([
    { response: () => new Response('unavailable', { status: 503 }), warning: 'HTTP 503' },
    { response: () => new Response(JSON.stringify({ message: 'not a series' })), warning: 'indicator series' },
    { response: () => new Response(JSON.stringify([{}, null])), warning: 'indicator series' },
    { response: () => new Response(JSON.stringify([{ pages: 2 }, []])), warning: 'incomplete series' },
    { response: () => new Response(null), warning: 'JSON' },
  ])('does not treat a missing or incomplete provider response as an observation: $warning', async ({ response, warning }) => {
    const result = await fetchWorldBankHealthSeries('SH_UHC_SCI', 'DOM', 2024, 2024, async () => response())
    expect(result).toMatchObject({ status: 'unavailable', observations: [], missingYears: [2024] })
    expect(result.warnings[0]).toContain(warning)
  })

  it('does not expose opaque provider rejection values in the result', async () => {
    const request = vi.fn<typeof fetch>().mockRejectedValue('opaque provider failure')
    const result = await fetchWorldBankHealthSeries('SH_UHC_SCI', 'DOM', 2024, 2024, request)
    expect(result).toMatchObject({
      status: 'unavailable', warnings: ['Proveedor inaccesible: error no identificado'],
    })
  })

  it('propagates cancellation rather than recording it as unavailable provider evidence', async () => {
    const caller = new AbortController()
    const reason = new DOMException('User cancelled', 'AbortError')
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      caller.abort(reason)
      init?.signal?.throwIfAborted()
      throw new Error('Signal was not forwarded')
    })
    await expect(fetchWorldBankHealthSeries('SH_UHC_SCI', 'DOM', 2024, 2024, request, caller.signal)).rejects.toBe(reason)
  })

  it('uses the tool defaults and projects original results for the UI without synthesis', async () => {
    const code = 'SH_UHC_SCI'
    const tool = createWorldBankHealthSeriesTool()
    const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (value) => {
      const url = new URL(String(value))
      expect(url.pathname).toBe('/v2/country/DOM/indicator/' + code)
      expect(url.searchParams.get('date')).toBe('2015:2025')
      return new Response(JSON.stringify([{ pages: 1 }, [
        { date: '2024', indicator: { id: code }, value: 64 },
      ]]))
    })
    try {
      const args = { indicator: code }
      const exec = { signal: new AbortController().signal } as Parameters<typeof tool.execute>[1]
      const result = await tool.execute(args, exec)
      expect(result).toMatchObject({ country: 'DOM', status: 'partial', latestAvailableYear: 2024 })
      expect(tool.presentCall?.(args)).toMatchObject({ card: 'generic', kind: 'search' })
      expect(tool.output.render(args, { status: 'empty' })).toEqual([{ type: 'text', text: '{"status":"empty"}' }])
      expect(request).toHaveBeenCalledOnce()
    } finally {
      request.mockRestore()
    }
  })

  it('rejects invalid provider selectors and exposes a bounded tool', async () => {
    await expect(fetchWorldBankHealthSeries('unknown')).rejects.toThrow()
    await expect(fetchWorldBankHealthSeries('SH_UHC_SCI', '../../admin')).rejects.toThrow()
    for (const [start, end] of [[2024.5, 2025], [2024, 2025.5], [1949, 1950], [2099, 2101], [2025, 2015], [1950, 1985]] as const) {
      await expect(fetchWorldBankHealthSeries('SH_UHC_SCI', 'DOM', start, end)).rejects.toThrow()
    }
    expect(createWorldBankHealthSeriesTool().name).toBe('research_health_series')
  })
  it('covers six independently identified primary-health indicators without guessing unavailable values', () => {
    expect(Object.keys(HEALTH_INDICATORS)).toEqual([
      'SP.DYN.IMRT.IN', 'SH_UHC_SCI', 'SH.DYN.MORT',
      'SH.XPD.CHEX.GD.ZS', 'SH.XPD.OOPC.CH.ZS', 'SH.MED.PHYS.ZS',
    ])
    expect(HEALTH_INDICATORS['SH.XPD.CHEX.GD.ZS'].unit).toBe('porcentaje del PIB')
    expect(HEALTH_INDICATORS['SH.XPD.OOPC.CH.ZS'].unit).toContain('gasto corriente')
  })

})
