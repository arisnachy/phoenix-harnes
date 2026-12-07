import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { progressiveSportsStage, summarizeSportsPlayer } from '../src/sports-progressive-chat.ts'
import type { ResearchStage } from '../src/sports-progressive-chat.ts'
import type { SpecialistFixture } from '../src/ticket-specialist-gate.ts'

const now = Date.parse('2026-11-17T15:00:00Z')
const fixture: SpecialistFixture = {
  sport: 'basketball', league: 'nba', eventId: '4010001', date: '2026-11-17',
  kickoff: '2026-11-18T01:00:00Z', home: 'Equipo Local', away: 'Equipo Visitante',
}

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected external fetch'))
})

afterEach(() => {
  try {
    expect(globalThis.fetch).not.toHaveBeenCalled()
  } finally {
    vi.restoreAllMocks()
  }
})

test.each([
  [{ eventId: 'not-an-id' }, 'teams', 0, false],
  [{ date: '17/11/2026' }, 'teams', 0, false],
  [{ kickoff: 'unknown' }, 'teams', 0, false],
  [{ kickoff: new Date(now).toISOString() }, 'teams', 0, false],
  [{ away: '  ' }, 'teams', 0, false],
  [{ home: '' }, 'teams', 0, false],
  [{}, 'rosters', 0.5, false],
  [{}, 'rosters', -1, false],
  [{}, 'rosters', 251, false],
  [{}, 'teams', 1, false],
  [{}, 'availability', 0, true],
] satisfies Array<[Partial<SpecialistFixture>, ResearchStage, number, boolean]>)(
  'rejects invalid fixture or pagination before doing research: %j %s %d %s',
  async (override, stage, offset, full) => {
    const source = vi.fn<typeof fetch>().mockRejectedValue(new Error('must not be called'))
    await expect(progressiveSportsStage(
      { ...fixture, ...override }, stage, undefined, source, now, {}, offset, full,
    )).rejects.toThrow(/dos equipos y un partido futuro/u)
    expect(source).not.toHaveBeenCalled()
  },
)

test('keeps both team labels when the upstream feed is entirely down', async () => {
  const unavailable = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline fixture'))
  const result = await progressiveSportsStage(fixture, 'teams', undefined, unavailable, now, {})

  expect(unavailable).toHaveBeenCalled()
  expect(result).toMatchObject({ stage: 'teams', nextStage: 'rosters', nextPlayerOffset: null })
  expect(result.uiBlock).toMatchObject({
    component: 'sports_research_table',
    props: { home: { name: fixture.home }, away: { name: fixture.away } },
  })
  expect(result.uiBlock.props.rows[0]).toMatchObject({ home: 'Pendiente', away: 'Pendiente', state: 'pending' })
  expect(result.uiBlock.props.rows.find(row => row.label === 'Sede')?.state).toBe('pending')
  expect(result.missing.length).toBeGreaterThan(0)
})

const requestUrl = (input: Parameters<typeof fetch>[0]) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

function fixtureSource(article = false): typeof fetch {
  return async (input) => {
    if (!requestUrl(input).includes('/summary?')) return Response.json({})
    const articleFacts = article ? {
      article: {
        gameId: fixture.eventId, headline: 'Vista previa del encuentro',
        description: 'Vista previa del evento', published: '2026-11-17T14:00:00Z',
        source: 'ESPN Preview', story: '<p>Las plantillas aún no han sido confirmadas.</p>',
        links: { api: { self: { href: 'https://content.core.api.espn.com/v1/sports/news/99' } } },
      },
    } : {}
    return Response.json({
      ...articleFacts,
      header: { competitions: [{
        date: fixture.kickoff,
        competitors: [
          { homeAway: 'home', team: { id: '1', displayName: fixture.home,
            logo: 'https://a.espncdn.com/i/teamlogos/nba/500/example.png' } },
          { homeAway: 'away', team: { id: '2', displayName: fixture.away } },
        ],
      }] },
      gameInfo: { venue: { fullName: 'Arena de prueba', indoor: true, address: { city: 'Santiago' } } },
    })
  }
}

test('reports the venue and logo from the injected fixture without suggesting a winner', async () => {
  const result = await progressiveSportsStage(fixture, 'teams', undefined, fixtureSource(), now, {})
  expect(result.uiBlock.props.home.logo).toBe('https://a.espncdn.com/i/teamlogos/nba/500/example.png')
  expect(result.uiBlock.props.rows[0]).toMatchObject({ home: fixture.home, away: fixture.away, state: 'verified' })
  expect(result.uiBlock.props.rows.find(row => row.label === 'Sede')).toMatchObject({
    home: 'Arena de prueba', state: 'verified',
  })
  expect(result.uiBlock.props).not.toHaveProperty('winner')
  expect(result.uiBlock.props).not.toHaveProperty('confidence')
})

test('labels the preview as event-bound evidence rather than confirming the lineups', async () => {
  const result = await progressiveSportsStage(fixture, 'news', undefined, fixtureSource(true), now, {})
  expect(result).toMatchObject({ stage: 'news', nextStage: 'odds' })
  expect(result.uiBlock.props.rows[0]).toMatchObject({
    label: 'ESPN · artículo vinculado al evento',
    url: 'https://content.core.api.espn.com/v1/sports/news/99',
  })
  expect(result.uiBlock.props.rows[0]?.note).toContain('aún no han sido confirmadas')
})

test('limits displayed individual metrics and distinguishes a confirmed starter', () => {
  const summary = summarizeSportsPlayer({
    name: 'Jugador de prueba', role: 'C', dataStatus: 'Plantilla publicada',
    starterConfirmed: true,
    stats: Array.from({ length: 6 }, (_, i) => ({ name: 'Métrica ' + String(i + 1), value: '10' })),
    splits: [], recent: [],
  })
  expect(summary).toContain('titular identificado')
  expect(summary).toContain('Métrica 5')
  expect(summary).not.toContain('Métrica 6')
  expect(summary).not.toContain('local/visita')
})

test('marks missing availability as pending and does not treat source suggestions as evidence', async () => {
  const result = await progressiveSportsStage(
    fixture, 'availability', 'confirmar las plantillas', fixtureSource(), now, {},
  )
  expect(result).toMatchObject({ stage: 'availability', nextStage: 'context' })
  expect(result.uiBlock.props.rows.some(row => row.state === 'pending')).toBe(true)
  expect(result.sourceEscalation?.mustOpenOriginals).toBe(true)
  expect(result.missing.length).toBeGreaterThan(0)
})

test('keeps the roster stage open until every recovered player page has been read', async () => {
  const base = fixtureSource()
  const source: typeof fetch = async (input) => {
    const url = requestUrl(input)
    if (url.includes('/scoreboard?')) return Response.json({ events: [{
      id: fixture.eventId, date: fixture.kickoff, status: { type: { state: 'pre' } },
      competitions: [{ id: fixture.eventId, date: fixture.kickoff, competitors: [
        { homeAway: 'home', team: { id: '1', displayName: fixture.home } },
        { homeAway: 'away', team: { id: '2', displayName: fixture.away } },
      ] }],
    }] })
    const team = url.match(/\/teams\/(1|2)\/roster/u)?.[1]
    if (!team) return base(input)
    return Response.json({ athletes: [{ items: Array.from({ length: 8 }, (_, i) => ({
      id: team + String(i), displayName: 'Titular de prueba ' + team + '.' + String(i + 1),
      position: { abbreviation: 'F' },
    })) }] })
  }
  const first = await progressiveSportsStage(fixture, 'rosters', undefined, source, now, {})
  expect(first).toMatchObject({ nextStage: 'rosters', nextPlayerOffset: 6 })
  const last = await progressiveSportsStage(fixture, 'rosters', undefined, source, now, {}, 6)
  expect(last).toMatchObject({
    nextStage: 'availability', nextPlayerOffset: null,
    evidence: { teamComparison: { home: { players: [
      { name: 'Titular de prueba 1.7' }, { name: 'Titular de prueba 1.8' },
    ] } } },
  })
})
