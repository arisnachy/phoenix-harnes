import { expect, test } from 'vitest'

import type { DeepSportsContext } from '../src/sports-deep-context.ts'
import { composeTicketLegNarrative, enrichSpecialistNarrative } from '../src/sports-ticket-narrative.ts'
import type { TicketNarrativeEvent } from '../src/sports-ticket-narrative.ts'
import type { SpecialistGate } from '../src/ticket-specialist-gate.ts'

const event: TicketNarrativeEvent = {
  eventId: '101', sport: 'soccer', league: 'test-league', home: 'Local', away: 'Visitante',
  kickoff: '2026-11-10T23:00:00Z', pick: 'draw',
}

test('keeps useful, sourced conditions but rejects context from a different fixture', () => {
  const context: DeepSportsContext = {
    eventId: event.eventId, sport: event.sport, league: event.league, scannedAt: event.kickoff,
    sources: [{ name: 'ESPN match summary', status: 'verified', records: 1 }],
    teams: [], injuries: [], playerStats: [], independentFixtureVerified: false, limitations: [],
    venue: { name: 'Estadio Norte', city: 'Santiago' },
    officials: [{ name: 'Referee Example', role: 'Referee' }],
    weather: { status: 'verified', description: 'Lluvia ligera' },
    headlines: [
      { headline: 'Fixture preview', published: event.kickoff, source: 'ESPN News',
        articleUrl: 'https://www.espn.com/example', imageUrl: 'https://cdn.espncdn.com/example.jpg' },
      { headline: 'Unverified preview', published: 'unknown', source: 'ESPN News',
        articleUrl: 'https://example.com/espn.com', imageUrl: 'not a URL' },
      { headline: 'Credentialed URL', published: '', source: 'ESPN News',
        articleUrl: 'https://bad@www.espn.com/example', imageUrl: 'http://espncdn.com/example.jpg' },
      { headline: ' ', published: '', source: 'ESPN News' },
    ],
  }
  const verified = composeTicketLegNarrative(event, {}, context)
  expect(verified).toMatchObject({
    selected: 'Empate', status: 'conditional',
    venue: { name: 'Estadio Norte', city: 'Santiago', venueSplit: 'not-verified' },
    weather: { status: 'verified', description: 'Lluvia ligera', source: 'Open-Meteo Forecast API' },
    referee: { names: ['Referee Example'], bias: 'not-assessed' },
    imagery: { imageUrl: 'https://cdn.espncdn.com/example.jpg', attribution: 'ESPN News' },
  })
  expect(verified.sources[0]?.status).toBe('verified')
  expect(verified.news).toHaveLength(3)
  for (const article of verified.news.slice(1)) {
    expect(article).toMatchObject({ articleUrl: null, imageUrl: null, publishedAt: null })
  }
  const indoor = composeTicketLegNarrative(event, {}, {
    ...context, venue: { name: 'Estadio Norte', city: '' },
    weather: { status: 'not-applicable', description: 'Indoor' },
  })
  expect(indoor.weather).toMatchObject({ status: 'not-applicable', source: null })
  expect(indoor.explanationForChat).toContain('Sede identificada: Estadio Norte.')
  const mismatched = composeTicketLegNarrative(event, {}, { ...context, league: 'other-league' })
  expect(mismatched).toMatchObject({
    weather: { status: 'unavailable', source: null }, venue: { name: null, city: null },
    news: [], referee: { names: [] }, imagery: { imageUrl: null },
  })
})

test.each([
  { input: -1, expected: null }, { input: 101, expected: null },
  { input: Number.NaN, expected: null }, { input: '55', expected: null },
  { input: 0, expected: 0 }, { input: 100, expected: 100 },
])('reports a valid market reference without inventing certainty: $input', ({ input, expected }) => {
  const result = composeTicketLegNarrative(event, {
    legWinProbabilityPercent: input, legProbabilitySource: 'bookmaker-market-no-vig',
    historicalContext: { opponentGames: 2.5, opponentWins: -1, venueGames: 11, venueWins: '5' },
  })
  expect(result.percentage).toMatchObject({
    value: expected, kind: expected === null ? 'unavailable' : 'market-no-vig',
  })
  expect(result.directOpponentHistory).toMatchObject({ status: 'not-verified', games: 0, wins: 0 })
  expect(result.venue).toMatchObject({ venueSplit: 'not-verified', games: 0, wins: 0 })
  expect(result.status).toBe('conditional')
})

test('preserves the base estimate and marks an invalid external opinion separately', () => {
  expect(enrichSpecialistNarrative(undefined)).toBeNull()
  const prior = composeTicketLegNarrative({ ...event, pick: 'home' }, {
    rationale: 'Resultados previos',
    legWinProbabilityPercent: 60, legProbabilitySource: 'exploratory-recent-form',
  })
  const enriched = enrichSpecialistNarrative(prior, undefined, Number.POSITIVE_INFINITY, {
    status: 'contradiction',
    prediction: { selection: 'Visitante', modelProbabilityPct: 101, updatedAt: 'not a date', provider: 'External' },
  })
  expect(enriched).toMatchObject({
    status: 'conditional', selected: 'Local', percentage: prior.percentage,
    externalModel: { status: 'contradiction', selection: 'Visitante', modelProbabilityPercent: null, updatedAt: null },
  })
  expect(enriched?.explanationForChat).toContain('porcentaje no verificado')
  expect(enriched?.explanationForChat).toContain('reporte no disponible')
})

test('separates verified research, source conflicts and reported availability', () => {
  const match = { ...event, sport: 'hockey', league: 'nhl', pick: 'away' } as const
  const step = {
    key: 'fixture', title: 'Identidad del partido', critical: true, group: 'universal',
    state: 'verified', detail: 'Ambos equipos identificados', sources: ['NHL gamecenter'],
  } as const
  const audit: SpecialistGate = {
    sport: match.sport, league: match.league, eventId: match.eventId,
    specialist: 'NHL', status: 'researched', approvedForBetting: false, checkedAt: match.kickoff,
    verifiedSteps: ['Selección de equipos revisada'], pendingSteps: [],
    checklist: {
      sport: match.sport, checkedAt: match.kickoff, steps: [], verified: 1, missing: 0,
      partial: 0, criticalPending: [], complete: true, fullSteps: [{ ...step, sources: [...step.sources] }],
      fullVerified: 1, fullMissing: 0, fullPartial: 0, fullComplete: true,
    },
    injuryAudit: {
      status: 'verified', league: 'nhl', checkedAt: match.kickoff, feedUpdatedAt: match.kickoff,
      source: 'https://www.espn.com/example', officialSource: null, notes: [],
      home: { name: match.home, matched: true, injuries: [] },
      away: { name: match.away, matched: true, injuries: [] },
    },
    nhlStarterAudit: {
      state: 'confirmed', url: 'https://api-web.nhle.com/example',
      homeGoalie: 'Portero local', awayGoalie: 'Portero visitante', note: '', checkedAt: match.kickoff,
    },
  }
  const prior = composeTicketLegNarrative(match, {
    rationale: 'Muestra histórica', historicalContext: { opponentGames: 1, venueGames: 2 },
  }, undefined, audit)
  expect(prior.status).toBe('documented')
  expect(prior.directOpponentHistory).toMatchObject({ status: 'verified', games: 1 })
  expect(prior.researchSteps?.[0]?.sources).toEqual(step.sources)

  const documented = enrichSpecialistNarrative(prior, audit, 52, {
    status: 'support',
    prediction: { selection: match.away, modelProbabilityPct: 54, updatedAt: match.kickoff, provider: 'External' },
  })
  expect(documented).toMatchObject({
    status: 'documented', percentage: { kind: 'market-no-vig', value: 52 },
    externalModel: { selection: match.away, modelProbabilityPercent: 54, updatedAt: match.kickoff },
  })
  expect(documented?.favorable.join(' ')).toContain('Portero visitante')
  expect(documented?.explanationForChat).toContain('NO confirma plantilla sana')

  const warning: SpecialistGate = {
    ...audit,
    restHours: { home: null, away: 21 },
    checklist: { ...audit.checklist!, complete: false, criticalPending: ['Alinear fuentes'] },
    nhlScratchAudit: {
      state: 'observed', url: 'https://api-web.nhle.com/example', checkedAt: match.kickoff,
      note: '', gameId: match.eventId, home: [],
      away: [{ name: 'Baja observada', id: '1000001', availability: 'scratch-observed' }],
      officialFinalLineup: false, publishedAt: null,
    },
    pendingSteps: ['Confirmar planillas'],
    sourceChecks: [
      { provider: 'NHL Web API', status: 'conflict', url: 'https://api-web.nhle.com/example',
        detail: 'No coincide el parte', checkedAt: match.kickoff },
      { provider: 'TheSportsDB', status: 'partial', url: 'https://example.com/fixture',
        detail: 'Cobertura parcial', checkedAt: match.kickoff },
      { provider: 'OpenLigaDB', status: 'verified', url: 'https://www.openligadb.de/fixture',
        detail: 'Identidad cotejada', checkedAt: match.kickoff },
    ],
    injuryAudit: {
      ...audit.injuryAudit!,
      status: 'partial', feedUpdatedAt: null,
      home: {
        name: match.home, matched: true, injuries: [
          { team: match.home, athlete: 'Jugador no disponible', athleteId: null,
            status: 'Out', reportedAt: null, returnDate: null, details: '', source: 'ESPN' },
          { team: match.home, athlete: 'Jugador disponible', athleteId: null,
            status: 'Active', reportedAt: match.kickoff, returnDate: null, details: '', source: 'ESPN' },
        ],
      },
    },
  }
  const conditional = enrichSpecialistNarrative(prior, warning)
  expect(conditional).toMatchObject({ status: 'conditional', criticalPending: ['Alinear fuentes', 'Confirmar planillas'] })
  expect(conditional?.contradictions).toContain('Conflicto de fuente: No coincide el parte')
  expect(conditional?.contradictions.join(' ')).toContain('Baja observada · planilla final pendiente')
  expect(conditional?.contradictions.join(' ')).toContain('local sin dato h · visitante 21.0 h')
  expect(conditional?.explanationForChat).toContain('Jugador no disponible (Out, fecha no confirmada)')
  expect(conditional?.explanationForChat).not.toContain('Jugador disponible (Active')
  const disputed = composeTicketLegNarrative(match, {}, undefined, warning)
  expect(disputed.status).toBe('conditional')
  expect(disputed.contradictions).toContain('Conflicto entre proveedores: No coincide el parte')
  expect(disputed.sources).toEqual(expect.arrayContaining([
    { name: 'TheSportsDB', status: 'partial', url: null },
    { name: 'OpenLigaDB', status: 'verified', url: 'https://www.openligadb.de/fixture' },
  ]))
  const stale = enrichSpecialistNarrative(
    composeTicketLegNarrative({ ...match, pick: 'home' }, {}),
    {
      ...warning, restHours: { home: 23, away: null },
      injuryAudit: {
        ...warning.injuryAudit!, status: 'stale',
        home: {
          ...warning.injuryAudit!.home,
          injuries: [{ team: match.home, athlete: 'Ausencia reportada', athleteId: null,
            status: 'Out', reportedAt: match.kickoff, returnDate: null, details: '', source: 'ESPN' }],
        },
      },
    },
    undefined,
    { status: 'unavailable', prediction: { selection: ' ', modelProbabilityPct: -1,
      updatedAt: '', provider: 'External' } },
  )
  expect(stale?.contradictions.join(' ')).toContain('Disponibilidad bilateral incompleta')
  expect(stale?.contradictions).toContain('Horas entre inicios programados: local 23.0 h · visitante sin dato h.')
  expect(stale?.explanationForChat).toContain(`Ausencia reportada (Out, ${match.kickoff})`)
  expect(stale?.externalModel).toMatchObject({ selection: null, modelProbabilityPercent: null })
})

test('can enrich a saved narrative that predates the research checklist', () => {
  const prior = composeTicketLegNarrative(event, { rationale: 'Resumen guardado' })
  delete prior.researchSteps

  const result = enrichSpecialistNarrative(prior)
  expect(result).toMatchObject({
    eventId: prior.eventId, selectionWhy: 'Resumen guardado', status: 'conditional',
    researchSteps: [], percentage: prior.percentage,
  })
  expect(result?.explanationForChat).toContain('sin expediente de pasos individuales todavía.')
})


test('retains a saved research step with no source links or specialist evidence', () => {
  const { specialistEvidence, ...prior } = composeTicketLegNarrative(event, {})
  expect(specialistEvidence).toEqual([])
  prior.researchSteps = [{
    key: 'fixture', title: 'Identidad', critical: true, state: 'missing',
    detail: 'No hay registro disponible',
  }]

  const result = enrichSpecialistNarrative(prior)
  expect(result).toMatchObject({ researchSteps: prior.researchSteps, specialistEvidence: [] })
  expect(result?.explanationForChat).toContain('Identidad [missing] No hay registro disponible')
  expect(result?.explanationForChat).not.toContain('Rutas:')
})
