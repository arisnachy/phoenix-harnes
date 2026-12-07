import { describe, expect, it } from 'vitest'
import type { KeylessQuote } from '../src/keyless-odds.ts'
import { preferredObservedQuote, presentObservedTicketLegs } from '../src/ticket-quote-presentation.ts'

function sample(overrides: Partial<KeylessQuote> = {}): KeylessQuote {
  return {
    eventId: 'test-event', bookmaker: 'Fixture provider', market: 'h2h', selection: 'Team A',
    home: 'Team A', away: 'Team B', price: 1.7, point: null, sportKey: 'basketball_nba',
    source: 'ESPN Site/Core', time: '2026-11-16T23:00:00Z', updatedAt: '2026-11-16T16:00:00Z',
    ...overrides,
  }
}

describe('observed quote presentation', () => {
  it('rejects nonfinite, out-of-range and unattributed observations', () => {
    expect(preferredObservedQuote([
      sample({ price: Number.NaN }),
      sample({ price: 1 }),
      sample({ price: 1000 }),
      sample({ bookmaker: '  ' }),
    ])).toBeNull()
  })

  it('prefers the verified first-party observation without mutating the input order', () => {
    const provider = sample({ source: 'Fixture secondary source', price: 3 })
    const espn = sample()
    const group = Object.freeze([provider, espn])
    expect(preferredObservedQuote(group)).toBe(espn)
    expect(group).toEqual([provider, espn])
  })

  it('uses observed time first, with updated time as a fallback', () => {
    const stale = sample({ price: 9 })
    const fresh = sample({ observedAt: '2026-11-16T17:00:00Z' })
    expect(preferredObservedQuote([stale, fresh])).toBe(fresh)
  })

  it('does not use an invalid timestamp as evidence of freshness', () => {
    const first = sample({ updatedAt: 'unavailable', price: 5 })
    const second = sample({ price: 2 })
    expect(preferredObservedQuote([first, second])).toBe(first)
    expect(preferredObservedQuote([second, first])).toBe(first)
    const tied = sample({ price: 3 })
    expect(preferredObservedQuote([second, tied])).toBe(tied)
  })

  it('retains conditional evidence on a partial ticket without claiming bookmaker acceptance', () => {
    const priced = sample({ source: 'Fixture secondary source', observedAt: '2026-11-16T17:00:00Z' })
    const first = { researchStatus: 'conditional', retainedEvidence: 'synthetic' }
    const actual = presentObservedTicketLegs([first, null, 'not a leg', []], [[priced]])
    expect(actual).toEqual([
      {
        ...first, price: '1.7', bookmaker: 'Fixture provider', quoteStatus: 'provider-observed',
        quoteSource: priced.source, quoteSelection: 'Team A', quoteMarket: 'h2h',
        quoteEventId: 'test-event', quoteObservedAt: priced.observedAt,
        bookmakerUpdatedAt: priced.updatedAt, quoteAcceptedByBookmaker: false,
      },
      ...Array.from({ length: 3 }, () => ({
        price: 'Por verificar', bookmaker: 'Sin casa confirmada', quoteStatus: 'unpriced',
      })),
    ])
    expect(first).not.toHaveProperty('quoteStatus')
  })

  it('does not invent missing timestamp metadata on an observed price', () => {
    const priced = sample({ updatedAt: 'unavailable' })
    expect(presentObservedTicketLegs([{}], [[priced]])[0]).toMatchObject({
      quoteStatus: 'espn-observed', price: '1.7', quoteObservedAt: null,
      bookmakerUpdatedAt: null, quoteAcceptedByBookmaker: false,
    })
  })

  it('keeps legacy observations without source or time marked as unaccepted', () => {
    const legacy = sample({ price: 2 })
    const comparison = sample()
    for (const quote of [legacy, comparison]) {
      expect(Reflect.deleteProperty(quote, 'source')).toBe(true)
      expect(Reflect.deleteProperty(quote, 'updatedAt')).toBe(true)
    }
    expect(preferredObservedQuote([comparison, legacy])).toBe(legacy)
    expect(presentObservedTicketLegs([{}], [[legacy]])[0]).toMatchObject({
      price: '2', quoteStatus: 'provider-observed', quoteSource: undefined, quoteObservedAt: null,
      bookmakerUpdatedAt: null, quoteAcceptedByBookmaker: false,
    })
  })
})
