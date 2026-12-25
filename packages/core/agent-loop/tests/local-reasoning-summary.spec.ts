import { describe, expect, it, vi } from 'vitest'
import { LocalReasoningSummary } from '../src/local-reasoning-summary.ts'

const chunk = 'Compare the collection dates and the geographic scope. The reports cover different weeks. '.repeat(5)
const wait = () => new Promise(resolve => setTimeout(resolve, 0))

describe('local public reasoning summary', () => {
  it('emits only the structured result, and forces loopback CPU inference in the configured language', async () => {
    const output = { title: 'Comparando fechas', paragraph: 'Contrasta las semanas cubiertas por los dos informes.' }
    const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      Response.json({ message: { content: JSON.stringify(output) } }))
    const emit = vi.fn()
    const tap = new LocalReasoningSummary('es', emit, fetcher, async () => true)
    tap.push(0, chunk)
    await wait()
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0]!
    expect(url).toBe('http://127.0.0.1:11449/api/chat')
    expect(init?.redirect).toBe('error')
    const body = init?.body
    if (typeof body !== 'string') throw Error('Expected JSON')
    const payload: unknown = JSON.parse(body)
    expect(payload).toMatchObject({ options: { num_gpu: 0 } })
    expect(body).toContain('espa\u00f1ol')
    expect(emit).toHaveBeenCalledWith(0, output)
    tap.close()
  })

  it('derives a Spanish title from the structured sentence without a second generation', async () => {
    const paragraph = 'Compruebo si ambas escenas mantienen la misma luz.'
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({
      message: { content: JSON.stringify({ paragraph }) },
    }))
    const emit = vi.fn()
    const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
    try {
      tap.push(0, chunk)
      await wait()
      expect(emit).toHaveBeenCalledWith(0, { title: paragraph, paragraph })
      const body = fetcher.mock.calls[0]?.[1]?.body
      if (typeof body !== 'string') throw Error('Expected JSON')
      const payload: unknown = JSON.parse(body)
      expect(payload).toMatchObject({ format: { required: ['paragraph'] } })
    } finally { tap.close() }
  })

  it('refreshes the paragraph when a new focus has the same title', async () => {
    const initial = { title: 'Revisando el rodaje', paragraph: 'Compara la luz de ambos planos.' }
    const changed = { title: initial.title, paragraph: 'Comprueba la reacción del personaje.' }
    const make = (section: typeof initial) => Response.json({ message: { content: JSON.stringify(section) } })
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(make(initial)).mockResolvedValueOnce(make(changed)).mockResolvedValueOnce(make(changed))
    let time = 75_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => time)
    const emit = vi.fn()
    const tap = new LocalReasoningSummary('es', emit, fetcher, async () => true)
    try {
      for (let batch = 0; batch < 3; batch++) {
        tap.push(0, chunk)
        await wait()
        time += 8_000
      }
      expect(emit.mock.calls).toEqual([[0, initial], [0, changed]])
    } finally {
      tap.close()
      clock.mockRestore()
    }
  })

  it('does not send even a bounded excerpt if the local model is unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const emit = vi.fn()
    const tap = new LocalReasoningSummary('es', emit, fetcher, async () => false)
    try {
      tap.push(0, chunk)
      await wait()
      expect(fetcher).not.toHaveBeenCalled()
      expect(emit).not.toHaveBeenCalled()
    } finally { tap.close() }
  })

  it.each([
    'Estoy actualizando los documentos del proyecto.',
    'Estoy revisando el diagnóstico de un paciente.',
    'Estoy revisando el correo privado ejemplo@example.com.',
    'Comparo la luz de la cafetería con la luz de la cafetería para elegir un plano.',
  ])('rejects public claims of external actions or private details', async (paragraph) => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({
      message: { content: JSON.stringify({ paragraph }) },
    }))
    const emit = vi.fn()
    const tap = new LocalReasoningSummary('es', emit, fetcher, async () => true)
    try {
      tap.push(0, chunk)
      await wait()
      expect(emit).not.toHaveBeenCalled()
    } finally { tap.close() }
  })

  it('does not publish after cancellation, even if a response arrives late', async () => {
    const fetcher = vi.fn(async () => {
      await wait()
      return Response.json({ message: { content: JSON.stringify({ title: 'Checking dates', paragraph: 'The reports cover different weeks.' }) } })
    })
    const emit = vi.fn()
    const tap = new LocalReasoningSummary('en', emit, fetcher, async () => true)
    tap.push(0, chunk)
    tap.close()
    await wait()
    expect(emit).not.toHaveBeenCalled()
  })

  it('rejects raw echoes and deduplicates while an inference is in flight', async () => {
    const fetcher = vi.fn(async () => Response.json({
      message: { content: JSON.stringify({ title: 'Collection dates', paragraph: 'Compare the collection dates and the geographic scope.' }) },
    }))
    const emit = vi.fn()
    const tap = new LocalReasoningSummary('en', emit, fetcher, async () => true)
    tap.push(0, chunk)
    tap.push(0, chunk)
    await wait()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(emit).not.toHaveBeenCalled()
    tap.close()
  })
})

it.each([
  { title: 'Comparing reports', paragraph: 'Check scope and dates initially.' },
  { paragraph: 'Title missing, syntax still English.' },
  { paragraph: 3 },
])('ignores mismatched languages and malformed content', async (content) => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ message: { content: JSON.stringify(content) } }))
  const emit = vi.fn()
  const tap = new LocalReasoningSummary('zh', emit, fetcher, async () => true)
  try {
    tap.push(2, chunk)
    await wait()
    expect(emit).not.toHaveBeenCalled()
  } finally { tap.close() }
})

it('ignores a long delivery and remains available for the next turn', async () => {
  const emit = vi.fn()
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ message: { content: 'x'.repeat(1100) } }))
    .mockResolvedValueOnce(Response.json({ message: { content: '{"paragraph":"Reviso las fechas antes de comparar."}' } }))
  const tap = new LocalReasoningSummary('es', emit, fetcher, async () => true)
  try {
    tap.push(0, chunk)
    await wait()
    expect(emit).not.toHaveBeenCalled()
    tap.push(1, chunk)
    await wait()
    expect(emit).toHaveBeenCalledExactlyOnceWith(1, { title: 'Reviso las fechas antes de comparar.', paragraph: 'Reviso las fechas antes de comparar.' })
  } finally { tap.close() }
})

it('checks tags with the real readiness guard and declines an uninstalled model', async () => {
  const readiness = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ models: [{ name: 'other' }] }))
    .mockResolvedValueOnce(Response.json({ models: [{ model: 'qwen2.5:1.5b' }] }))
  const request = vi.fn<typeof fetch>(async () => new Response('', { status: 503 }))
  const emit = vi.fn()
  const tap = new LocalReasoningSummary('es', emit, request)
  vi.stubGlobal('fetch', readiness)
  try {
    tap.push(0, chunk)
    await wait()
    expect(request).not.toHaveBeenCalled()
    tap.push(1, chunk)
    await wait()
    expect(request).toHaveBeenCalledTimes(1)
    expect(emit).not.toHaveBeenCalled()
  } finally {
    tap.close()
    vi.unstubAllGlobals()
  }
})

it('ignores invalid locales and safely handles failure while decoding the sidecar reply', async () => {
  const request = vi.fn<typeof fetch>(async () => new Response('not JSON'))
  const emit = vi.fn()
  const unsupported = new LocalReasoningSummary('not a locale', emit, request, async () => true)
  const supported = new LocalReasoningSummary('es', emit, request, async () => true)
  try {
    unsupported.push(0, chunk)
    await wait()
    expect(request).not.toHaveBeenCalled()
    supported.push(0, chunk)
    await wait()
    expect(request).toHaveBeenCalledTimes(1)
    expect(emit).not.toHaveBeenCalled()
  } finally {
    unsupported.close()
    supported.close()
  }
})

it.each([
  ['es', 'Luz'],
  ['en', 'Brighter'],
  ['en', ''],
])('rejects short language-ambiguous sections (%s)', async (locale, paragraph) => {
  const request = vi.fn<typeof fetch>(async () => Response.json({ message: { content: JSON.stringify({ paragraph }) } }))
  const emit = vi.fn()
  const tap = new LocalReasoningSummary(locale, emit, request, async () => true)
  try {
    tap.push(0, chunk)
    await wait()
    expect(emit).not.toHaveBeenCalled()
  } finally { tap.close() }
})

it('rejects an invalid locale region and ignores pushes after closing', async () => {
  const request = vi.fn<typeof fetch>()
  const tap = new LocalReasoningSummary('en-XXZ', vi.fn(), request, async () => true)
  tap.end(99)
  tap.push(0, chunk)
  tap.close()
  tap.push(1, chunk)
  await wait()
  expect(request).not.toHaveBeenCalled()
})

it('handles a failed sidecar tags query without falling through to inference', async () => {
  const readiness = vi.fn<typeof fetch>(async () => new Response(null, { status: 404 }))
  const request = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', readiness)
  const tap = new LocalReasoningSummary('es', vi.fn(), request)
  try {
    tap.push(0, chunk)
    await wait()
    expect(readiness).toHaveBeenCalledTimes(1)
    expect(request).not.toHaveBeenCalled()
  } finally {
    tap.close()
    vi.unstubAllGlobals()
  }
})

it('rejects unsafe excerpts before they can reach even the local sidecar', async () => {
  const request = vi.fn<typeof fetch>()
  const tap = new LocalReasoningSummary('es', vi.fn(), request, async () => true)
  try {
    tap.push(0, chunk + 'https://example.invalid data')
    await wait()
    expect(request).not.toHaveBeenCalled()
  } finally { tap.close() }
})

it('does not publish a reply without the public sentence field', async () => {
  const request = vi.fn<typeof fetch>(async () => Response.json({ message: {} }))
  const emit = vi.fn()
  const tap = new LocalReasoningSummary('es', emit, request, async () => true)
  try {
    tap.push(0, chunk)
    await wait()
    expect(emit).not.toHaveBeenCalled()
  } finally { tap.close() }
})
