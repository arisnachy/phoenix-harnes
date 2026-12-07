import { describe, expect, it } from 'vitest'
import { projectDirectedTicketResearch, projectPricedTicketForModel } from '../src/ticket-output-projection.ts'

const fixture = {
  eventId: 'synthetic-1',
  sport: 'basketball',
  league: 'nba',
  date: '2026-11-19',
  home: 'Local',
  away: 'Visitante',
  kickoff: '2026-11-20T01:00:00Z',
} as const
type Check = Parameters<typeof projectDirectedTicketResearch>[1]
type PricedTicket = Parameters<typeof projectPricedTicketForModel>[0]
const basicCheck = {
  ...fixture,
  checkedAt: '2026-11-19T20:00:00Z',
  status: 'incomplete',
  verifiedSteps: [],
  pendingSteps: [],
} as const

function makeProjection(props: Record<string, unknown>, specialistChecks: unknown[] = []) {
  return projectPricedTicketForModel({
    card: { component: 'sports_ticket_card', version: 1, props },
    researchFixtures: [fixture],
    specialistChecks,
    sourceAudit: [{ source: 'Synthetic fixture', status: 'ok', internalError: 'not for display' }],
  } as unknown as PricedTicket)
}

describe('ticket output projection', () => {
  it('keeps missing and stale evidence out of the directed table', () => {
    for (const injuryAudit of [
      undefined,
      { status: 'unavailable', source: 'https://example.invalid/report' },
      { status: 'stale', source: 'https://example.invalid/report' },
    ]) {
      const report = projectDirectedTicketResearch(fixture, {
        ...basicCheck,
        injuryAudit,
        restHours: { home: null, away: null },
      } as unknown as Check)
      expect(report.complete).toBe(false)
      expect(report.uiBlock.props.rows).toEqual(expect.arrayContaining([
        { label: 'Plantilla recuperada', home: '0', away: '0' },
        { label: 'Disponibilidad reportada', home: 'Sin datos verificados', away: 'Sin datos verificados', state: 'reported' },
      ]))
      expect(report.uiBlock.props.rows).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ label: 'Horas entre inicios' }),
      ]))
    }
  })

  it('preserves both sides of the table, without turning unknown rest into zero', () => {
    const home = {
      name: fixture.home,
      recentResults: ['90–80'],
      teamStats: [{ name: 'Rebotes', value: '34' }],
      players: [
        { name: 'Jugador A', stats: [{ name: 'Puntos', value: '9' }], recent: [], starterConfirmed: true },
        { name: 'Jugador B', stats: [], recent: ['Actuación anterior'], starterConfirmed: false },
        { name: 'Jugador C', stats: [], recent: [], starterConfirmed: false },
      ],
    }
    for (const [restHours, homeRest, awayRest] of [
      [{ home: 10, away: null }, '10.0', 'Sin datos verificados'],
      [{ home: null, away: 26 }, 'Sin datos verificados', '26.0'],
    ] as const) {
      const report = projectDirectedTicketResearch(fixture, {
        ...basicCheck,
        teamComparison: { home, away: { ...home, name: fixture.away } },
        injuryAudit: {
          status: 'partial',
          source: 'https://site.api.espn.com/synthetic',
          home: { injuries: [{ athlete: 'Jugador A', status: 'Duda' }] },
          away: { injuries: [{ athlete: 'Jugador D', status: 'Duda', reportedAt: '12:00' }] },
        },
        checklist: { complete: true },
        verifiedSteps: ['Plantillas'],
        restHours,
      } as unknown as Check)
      expect(report.complete).toBe(true)
      expect(report.verifiedSteps).toEqual(['Plantillas'])
      expect(report.uiBlock.props.rows).toEqual(expect.arrayContaining([
        { label: 'Titulares confirmados', home: '1', away: '1' },
        { label: 'Horas entre inicios', home: homeRest, away: awayRest },
        expect.objectContaining({ label: 'Disponibilidad reportada', url: 'https://site.api.espn.com/synthetic', home: 'Jugador A · Duda', away: 'Jugador D · Duda · 12:00' }),
      ]))
    }
  })

  it('drops malformed optional arrays, without dropping selected fixture identity', () => {
    const report = makeProjection({ legs: {}, modelComparisonBriefs: null, selectedBilateralDossiers: 'invalid' })
    expect(report.uiBlock.props.legs).toEqual([])
    expect(report.researchFixtures).toEqual([fixture])
    expect(report.modelComparisonBriefs).toEqual([])
    expect(report.selectedResearchBriefs).toEqual([])
    expect(report.sourceAudit).toEqual([{ source: 'Synthetic fixture', status: 'ok' }])
  })

  it('keeps only bounded evidence for selected fixtures and does not invent confirmation', () => {
    const fixtureId = fixture.eventId
    const unavailable = { eventId: fixtureId, selectionWhy: '  ' }
    const report = makeProjection({
      legs: [
        { eventId: fixtureId, narrative: unavailable, decisionReview: { verdict: 'unverified', bookmakerBreakEvenPct: -1 } },
        { eventId: fixtureId, narrative: { eventId: 'wrong', selectionWhy: 'Otro evento' }, decisionReview: { verdict: 'hold', bookmakerBreakEvenPct: 101 } },
        { narrative: { selectionWhy: 'Sin evento' }, decisionReview: { bookmakerBreakEvenPct: Number.NaN } },
        { eventId: fixtureId, narrative: { eventId: fixtureId, selectionWhy: 10 }, decisionReview: { bookmakerBreakEvenPct: '23' } },
        {
          eventId: fixtureId, quoteAcceptedByBookmaker: false,
          decisionReview: { verdict: 'caution', bookmakerBreakEvenPct: 60 },
          narrative: { eventId: fixtureId, selectionWhy: 'Datos comparables', researchSteps: ['raw'], explanationForChat: 'raw' },
          pendingEvidence: [undefined, ' ', 'Dato pendiente'],
        },
      ],
      selectedBilateralDossiers: [
        {
          ...fixture, selectedSide: 'away', endpointAudit: [{ url: 'https://example.invalid/evidence', raw: 'private' }],
          teamComparison: {
            away: {
              players: [null, { stats: [] }, { recent: ['synthetic'] }],
              recentResults: ['90–80'],
              teamStats: [{ name: 'Rebotes', value: '34' }],
            },
          },
          qualitativeAvailability: { rest: { selectedHours: 10, opposingHours: -1 } },
        },
        { eventId: fixtureId, selectedSide: 'invalid', qualitativeAvailability: { rest: { selectedHours: Infinity } } },
        { eventId: 'off-list', selectedSide: 'home' },
      ],
      modelComparisonBriefs: [{ ...fixture }, { ...fixture, eventId: 'alternative' }],
    }, [{ ...basicCheck }, { ...basicCheck, checklist: { complete: true }, sourceChecks: [{ provider: 'Synthetic', url: 'https://example.invalid/evidence' }] }])
    const legs = report.uiBlock.props.legs as Array<Record<string, unknown>>
    for (const leg of legs.slice(0, 4)) {
      expect(leg).not.toHaveProperty('bookmakerBreakEvenPct')
      expect(leg).not.toHaveProperty('narrative')
      expect(leg).not.toHaveProperty('quoteAcceptedByBookmaker')
    }
    expect(legs[4]).toMatchObject({
      quoteAcceptedByBookmaker: false,
      bookmakerBreakEvenPct: 60,
      decisionVerdict: 'caution',
      pendingEvidence: ['Dato pendiente'],
      narrative: { selectionWhy: 'Datos comparables', explanationForChat: 'Datos comparables' },
    })
    expect(legs[4]?.narrative).not.toHaveProperty('researchSteps')
    expect(report.modelComparisonBriefs).toEqual([{ ...fixture, eventId: 'alternative' }])
    expect(report.selectedResearchBriefs).toHaveLength(2)
    expect(report.selectedResearchBriefs[0]).toMatchObject({
      selectedSide: 'away',
      fullDossierAvailable: true,
      sourceUrl: 'https://example.invalid/evidence',
      teamComparison: {
        away: { rosterCount: 3, playersWithMetrics: 1, facts: ['90–80', 'name: Rebotes · value: 34'] },
      },
      availability: { rest: { selectedHours: 10, opposingHours: null } },
    })
    expect(report.selectedResearchBriefs[1]).not.toHaveProperty('selectedSide')
    expect(report.selectedResearchBriefs[1]).not.toHaveProperty('sourceUrl')
    expect(report.specialistChecks).toMatchObject([
      { checklistComplete: false, sourceChecks: [] },
      { checklistComplete: true, sourceChecks: [{ provider: 'Synthetic', url: 'https://example.invalid/evidence' }] },
    ])
  })
})
