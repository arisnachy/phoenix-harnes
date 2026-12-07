import { expect, test, vi } from 'vitest'

import { registerSportsReceipt, type ReceiptInput, type ReceiptLegInput } from '../src/sports-receipt-register.ts'

const date = '2026-11-07'
const now = Date.parse('2026-11-07T10:00:00Z')
const leg: ReceiptLegInput = { sport: 'soccer', league: 'usa.1', team: 'Equipo Azul', market: 'moneyline' }
const receipt: ReceiptInput = { ticketReference: 'fixture-1', date, bookmaker: 'Operador de prueba', legs: [leg] }
const kickoff = '2026-11-08T02:30:00Z' // Still November 7 in Santo Domingo.
const event = (id: string, start = kickoff) => ({
  id, date: start, competitions: [{
    competitors: [
      { homeAway: 'away', team: { name: 'Equipo Verde', logo: 'https://example.invalid/not-espn.png' } },
      { homeAway: 'home', team: { displayName: 'Equipo Azúl', logos: [{ href: 'https://a.espncdn.com/test.png' }] } },
    ],
  }],
})
const mockFeed = (body: unknown) => vi.fn<typeof fetch>().mockImplementation(async () => Response.json(body))

test('links only a verified synthetic fixture and does not infer acceptance or payment', async () => {
  const fetcher = mockFeed({ events: [event('11'), event('12', '2026-11-08T10:00:00Z')] })
  const result = await registerSportsReceipt({
    ...receipt, stake: 12, reportedReturn: 18,
    legs: [{ ...leg, opponent: 'Equipo Verde', eventId: '11', market: 'three-way', side: 'draw', americanOdds: 125 }],
  }, fetcher, {}, now)
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(fetcher.mock.calls[0]?.[0]).toContain('/soccer/usa.1/scoreboard?dates=20261107')
  expect(result).toMatchObject({ linked: 1, gamesVerified: true, operatorAcceptanceVerified: false, paymentVerified: false })
  expect(result.uiBlock.props.combinedOdds).toBe('1.500')
  expect(result.uiBlock.props.legs[0]).toMatchObject({
    selection: 'Empate', homeLogo: 'https://a.espncdn.com/test.png',
    trackedBet: { side: 'draw' }, eventDate: date, eventId: '11',
  })
  expect(result.uiBlock.props.legs[0]).not.toHaveProperty('awayLogo')
})

test('rejects ambiguity, duplicate games, and missing scoreboard evidence', async () => {
  await expect(registerSportsReceipt(receipt, mockFeed({ events: [event('11'), event('12')] }), {}, now))
    .rejects.toThrow(/inequívoca/)
  const fetcher = mockFeed({ events: [event('11'), event('bad-id'), event('12', 'not-a-date')] })
  await expect(registerSportsReceipt({ ...receipt, legs: [leg, leg] }, fetcher, {}, now)).rejects.toThrow(/repetir/)
  expect(fetcher).toHaveBeenCalledTimes(1)
  await expect(registerSportsReceipt(receipt, mockFeed({}), {}, now)).rejects.toThrow(/cartelera verificable/)
})

test('input validation and disabled-provider policy fail before touching any feed', async () => {
  const fetcher = mockFeed({ events: [event('11')] })
  await expect(registerSportsReceipt(receipt, fetcher, { PHOENIX_SPORTS_ESPN_DISABLED: '1' }, now))
    .rejects.toThrow(/no autorizado/)
  for (const [input, message] of [
    [{ ...receipt, ticketReference: 'bad ref' }, /Referencia/],
    [{ ...receipt, date: '2026-02-30' }, /Fecha inválida/],
    [{ ...receipt, stake: -1 }, /monetarios/],
    [{ ...receipt, reportedReturn: Infinity }, /monetarios/],
    [{ ...receipt, legs: [] }, /selecciones/],
    [{ ...receipt, legs: [{ ...leg, league: 'unknown' }] }, /Deporte, liga o equipo/],
    [{ ...receipt, legs: [{ ...leg, eventId: 'bad-id' }] }, /ID ESPN inválido/],
    [{ ...receipt, legs: [{ ...leg, market: 'total', side: 'over' }] }, /Selección sin condición/],
    [{ ...receipt, legs: [{ ...leg, market: 'spread', line: Infinity }] }, /línea numérica/],
    [{ ...receipt, legs: [{ ...leg, line: 1 }] }, /Línea no admitida/],
    [{ ...receipt, legs: [{ ...leg, americanOdds: -1 }] }, /Cuota americana/],
  ] satisfies ReadonlyArray<readonly [ReceiptInput, RegExp]>) {
    await expect(registerSportsReceipt(input, fetcher, {}, now)).rejects.toThrow(message)
  }
  expect(fetcher).not.toHaveBeenCalled()
})

test('an explicit under selection preserves its line without inventing prices or return', async () => {
  const row: ReceiptLegInput = { ...leg, team: 'Equipo Verde', opponent: 'Equipo Azul', market: 'total', side: 'under', line: 2.5 }
  const result = await registerSportsReceipt({ ...receipt, legs: [row] }, mockFeed({ events: [event('11')] }), {}, now)
  expect(result.uiBlock.props.combinedOdds).toBe('No disponible')
  expect(result.uiBlock.props.legs[0]).toMatchObject({
    selection: 'Abajo 2.5', price: 'No informada', trackedBet: { line: 2.5, side: 'under' },
  })
})

test('discards incomplete cards and preserves signed spreads and sourced logos', async () => {
  const missingTime = { id: '20', competitions: [] }
  const unnamed = { id: '21', date: kickoff, competitions: [{ competitors: [{ homeAway: 'home', team: {} }] }] }
  const source = event('22')
  source.competitions[0]?.competitors.unshift({
    homeAway: 'away', team: { name: 'Equipo Verde', logo: 'https://a.espncdn.com/away-test.png' },
  })
  const fetcher = mockFeed({ events: [missingTime, unnamed, source] })
  const run = (selection: ReceiptLegInput) => registerSportsReceipt({ ...receipt, legs: [selection] }, fetcher, {}, now)
  const home = await run({ ...leg, market: 'spread', line: 1.5 })
  expect(home.uiBlock.props.legs[0]).toMatchObject({
    selection: 'Equipo Azúl +1.5', awayLogo: 'https://a.espncdn.com/away-test.png', eventId: '22',
  })
  const away = await run({ ...leg, team: 'Equipo Verde', market: 'spread', line: -1.5 })
  expect(away.uiBlock.props.legs[0]).toMatchObject({
    selection: 'Equipo Verde -1.5', trackedBet: { side: 'away' },
  })
  const over = await run({ ...leg, opponent: 'Equipo Verde', market: 'total', side: 'over', line: 2.5, americanOdds: -110 })
  expect(over.uiBlock.props.legs[0]).toMatchObject({ selection: 'Arriba 2.5', price: '-110' })
  await expect(run({ ...leg, opponent: 'Equipo Azul' })).rejects.toThrow(/inequívoca/)
  await expect(run({ ...leg, opponent: 'Equipo Rojo' })).rejects.toThrow(/inequívoca/)
})

test('invalid market values at the untyped receipt boundary are rejected before lookup', async () => {
  const fetcher = mockFeed({ events: [] })
  const invalid = { ...leg, market: 'unsupported' as ReceiptLegInput['market'] }
  await expect(registerSportsReceipt({ ...receipt, legs: [invalid] }, fetcher, {}, now)).rejects.toThrow(/Mercado fuera/)
  expect(fetcher).not.toHaveBeenCalled()
})

test('an explicit fixture ID does not match alternatives or unlabeled games', async () => {
  const source = mockFeed({ events: [{ date: kickoff }, event('10'), event('11')] })
  const result = await registerSportsReceipt({ ...receipt, legs: [{ ...leg, eventId: '11' }] }, source, {}, now)
  expect(result.linkedEvents.map(({ eventId }) => eventId)).toEqual(['11'])
  await expect(registerSportsReceipt({
    ...receipt, legs: [{ ...leg, eventId: '999' }],
  }, source, {}, now)).rejects.toThrow(/inequívoca/)
})

test('three-way selection rejects an incompatible total side before any lookup', async () => {
  const fetcher = mockFeed({ events: [] })
  await expect(registerSportsReceipt({
    ...receipt, legs: [{ ...leg, market: 'three-way', side: 'under' }],
  }, fetcher, {}, now)).rejects.toThrow(/Selección sin condición/)
  expect(fetcher).not.toHaveBeenCalled()
})
