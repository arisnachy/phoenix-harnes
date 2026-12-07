import { expect, test } from 'vitest'
import { auditTicketMarketRisk, quoteSideNoVig, type MarketSideOffer }
  from '../src/ticket-risk-audit.ts'

const now = Date.parse('2026-11-08T21:00:00Z')
const home: MarketSideOffer = {
  eventId: 'synthetic', bookmaker: 'Fixture', market: 'h2h',
  selection: 'Águilas', price: 1.8, home: 'Águilas', away: 'Tigres',
  time: '2026-11-08T23:00:00Z', updatedAt: '2026-11-08T20:50:00Z',
  source: 'Synthetic feed',
}
const away = { ...home, selection: 'Tigres', price: 2.05 }

test('compares synthetic shares without representing them as calibrated outcomes', () => {
  const a = auditTicketMarketRisk([.8, .7, .6, .59].map((noVigShare, i) => ({
    eventId: String(i), selection: i === 3 ? null : String(i), market: 'h2h', noVigShare,
  })))
  expect(a.legs.map(x => x.relativeRisk)).toEqual(['lower', 'lower', 'moderate', 'elevated'])
  expect(a.weakest).toBeNull()
  expect(a.fullPercent).toBe(19.82)
  expect(a.fourLegPercent).toBe(a.fullPercent)
  expect(a.threeLegPercent).toBe(33.6)
  expect(a.calibrated).toBe(false)
  expect(a.approvedForBetting).toBe(false)
  const narrow = auditTicketMarketRisk([{ eventId: 'a', selection: 'Águilas', market: 'h2h', noVigShare: .8 }])
  expect(narrow.weakest).toEqual({ eventId: 'a', selection: 'Águilas', noVigPercent: 80 })
  expect(narrow.threeLegPercent).toBeNull()
  expect(auditTicketMarketRisk([]).fullPercent).toBeNull()
  const missing = auditTicketMarketRisk([null, NaN, 0, 1].map(noVigShare => ({
    eventId: 'z', selection: null, market: 'h2h', noVigShare,
  })))
  expect(missing.missingQuotes).toBe(4)
  expect(missing.legs.map(x => x.relativeRisk)).toEqual(Array(4).fill('unknown'))
})

test('uses coherent two-way and three-way markets, including normalized selections', () => {
  expect(quoteSideNoVig(home, [{ ...home, selection: 'Aguilas' }, away], now)).toBe(.53247)
  const market = '1x2'
  const offer = { ...home, market }
  const visitor = { ...away, market, price: 4 }
  for (const selection of ['Draw', 'Tie', 'Empate']) {
    expect(quoteSideNoVig(offer, [offer, visitor, { ...offer, selection, price: 3.5 }], now)).toBeGreaterThan(0)
  }
})

test.each<Partial<MarketSideOffer>>([
  { market: 'unknown' }, { updatedAt: 'unavailable' }, { time: 'unavailable' },
  { updatedAt: '2026-11-09T00:00:00Z' }, { time: '2026-11-08T21:00:00Z' },
  { observedAt: '2026-11-08T20:30:00Z' }, { source: 'ESPN Fixture' },
])('rejects a stale or unsuitable offered quote %j', (override) => {
  expect(quoteSideNoVig({ ...home, ...override }, [home, away], now)).toBeNull()
})

test.each<Partial<MarketSideOffer>>([
  { eventId: 'other' }, { bookmaker: 'other' }, { market: '1x2' },
  { source: 'other' }, { home: 'other' }, { away: 'other' },
  { updatedAt: 'unavailable' }, { updatedAt: '2026-11-08T20:10:00Z' },
  { updatedAt: '2026-11-08T21:00:01Z' }, { time: 'unavailable' },
  { time: '2026-11-08T23:30:00Z' }, { price: NaN }, { price: 1 }, { price: 1001 },
  { selection: 'Draw' }, { selection: 'Águilas' },
])('rejects an incompatible quote on the other side %j', (override) => {
  expect(quoteSideNoVig(home, [home, { ...away, ...override }], now)).toBeNull()
})

test('requires the exact offered price and a plausible summed margin', () => {
  expect(quoteSideNoVig(home, [{ ...home, price: 1.9 }, away], now)).toBeNull()
  for (const price of [1.2, 4]) {
    const offer = { ...home, price }
    expect(quoteSideNoVig(offer, [offer, { ...away, price }], now)).toBeNull()
  }
  const offer = { ...home, source: 'ESPN Fixture', observedAt: '2026-11-08T20:56:00Z', updatedAt: 'unavailable' }
  expect(quoteSideNoVig(offer, [offer, { ...offer, selection: 'Tigres', price: 2.05 }], now)).toBe(.53247)
})
