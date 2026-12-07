import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { investigateTennis, tennisSlate, validTennisDate } from '../src/tennis-evidence-research.js'

const date = '2026-10-29'
const now = Date.parse('2026-10-29T14:00:00Z')
const players = [
  { athlete: { id: '11', displayName: 'Example One', rank: 9 }, seed: '2' },
  { player: { id: '22', name: 'Example Two' } },
]
const competition = {
  id: '501', date: '2026-10-29T20:00:00Z', competitors: players,
  typeOfMatch: 'singles', bestOf: 3, status: { type: { state: 'pre' } },
  surface: { name: 'Clay' }, type: { text: 'Quarterfinal' },
}
const tournament = { id: '77', name: 'Example Open', date: '2026-10-29T08:00:00Z' }
const globalFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error('Unexpected real network request'))
beforeEach(() => vi.stubGlobal('fetch', globalFetch))
afterEach(() => {
  vi.unstubAllGlobals()
  expect(globalFetch).not.toHaveBeenCalled()
  vi.clearAllMocks()
})

function feed(options: {
  score?: unknown
  state?: 'post' | 'in'
  profiles?: 'error' | 'missing'
} = {}) {
  return vi.fn<typeof fetch>(async (request) => {
    const url = new URL(typeof request === 'string' ? request : request instanceof URL ? request.href : request.url)
    if (url.pathname.endsWith('/scoreboard')) {
      return Response.json(options.score ?? {
        events: [{ ...tournament, competitions: [{
          ...competition, status: { type: { state: options.state ?? 'pre' } },
        }] }],
      })
    }
    if (options.profiles === 'error') throw new Error('Synthetic source outage')
    if (options.profiles === 'missing') return Response.json(null)
    if (url.pathname.endsWith('/statistics')) {
      return Response.json({ nested: [{ totals: { aces: 8, firstServePct: '67%', unrelated: 123 } }] })
    }
    if (url.pathname.endsWith('/eventlog')) {
      const id = url.pathname.includes('/11/') ? '11' : '22'
      const completed = { type: { completed: true } }
      const history = [{
        date: '2026-10-27T12:00:00Z', status: completed,
        competitions: [{ competitors: [
          { athlete: { id }, winner: id === '11' },
          { athlete: { id: '33', displayName: 'Example Rival' } },
        ] }],
      }]
      return Response.json({ events: [
        ...history, { ...history[0], date: '2026-10-30T12:00:00Z' },
        { ...history[0], date: '2026-10-25T12:00:00Z', status: { type: { state: 'in' } } },
      ] })
    }
    return Response.json({ athlete: { rank: url.pathname.endsWith('/22') ? 17 : 2 } })
  })
}

it('validates dates and stops before any request for invalid input', async () => {
  const fetcher = feed()
  expect(validTennisDate('2028-02-29')).toBe(true)
  expect(validTennisDate('2026-02-29')).toBe(false)
  await expect(tennisSlate('atp', '2026-02-30', fetcher, now, {})).rejects.toThrow('Fecha')
  await expect(investigateTennis('atp', date, 'unknown', fetcher, now, {})).rejects.toThrow('ID')
  expect(fetcher).not.toHaveBeenCalled()
})

it('deduplicates nested matches, sorts by kickoff and never borrows the tournament clock', async () => {
  const fetcher = feed({ score: { events: [{ ...tournament, competitions: [
    competition, competition,
    { ...competition, id: '502', date: undefined },
    { ...competition, id: '503', date: '2026-10-29T17:00:00Z', surface: 'invented', typeOfMatch: 'doubles' },
  ] }] } })
  const r = await tennisSlate('wta', date, fetcher, now, {})
  expect(r.matches.map(m => m.matchId)).toEqual(['503', '501'])
  expect(r.missingMatchClocks).toBe(1)
  expect(r.matches[0]).toMatchObject({ surface: null, format: 'doubles', tour: 'wta' })
  expect(r.matches[1]).toMatchObject({ surface: 'Clay', format: 'singles', bestOf: 3 })
})

it.each(['post', 'in'] as const)('rejects a %s match before fetching athlete records', async (state) => {
  const fetcher = feed({ state })
  await expect(investigateTennis('atp', date, '501', fetcher, now, {})).rejects.toThrow('no iniciado')
  expect(fetcher).toHaveBeenCalledOnce()
})

it('retains observed ranks and only verified pre-match history', async () => {
  const fetcher = feed()
  const r = await investigateTennis('atp', date, '501', fetcher, now, {})
  expect(r.players.map(x => x.player.ranking)).toEqual([9, 17])
  expect(r.players.map(x => x.lastMatches.map(m => m.result))).toEqual([['W'], ['L']])
  expect(r.players[0].statistics).toEqual([
    { name: 'aces', value: '8' }, { name: 'firstServePct', value: '67%' },
  ])
  expect(r.coverage).toMatchObject({ rankCount: 2, advancedStatsPlayers: 2, level: 'C' })
  expect(r.opportunity).toMatchObject({ eligibleForTicket: false, calibratedProbability: false })
  expect(r.uiBlock.component).toBe('sports_espn_dashboard')
  expect(fetcher).toHaveBeenCalledTimes(7)
})

it.each(['error', 'missing'] as const)('reports %s profile feeds without making up evidence', async (profiles) => {
  const r = await investigateTennis('atp', date, '501', feed({ profiles }), now, {})
  expect(r.sources.filter(x => x.status === profiles)).toHaveLength(6)
  expect(r.players.map(x => x.profileAvailable)).toEqual([false, false])
  expect(r.coverage.level).toBe('D')
  expect(r.missingEvidence).toContain('Perfil del primer jugador no disponible')
  expect(r.opportunity.eligibleForTicket).toBe(false)
})
