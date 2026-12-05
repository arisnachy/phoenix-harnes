import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { auditUniversalMatchup } from '../src/universal-matchup-factors.js'

const now = Date.parse('2026-10-29T14:00:00Z')
const input = {
  sport: 'baseball', league: 'mlb', eventId: '999', date: '2026-10-29',
  lookbackDays: 5, includeOdds: false,
}
const root = '/apis/site/v2/sports/baseball/mlb/'
const noNetwork = vi.fn<typeof fetch>().mockRejectedValue(new Error('Unexpected external request'))
beforeEach(() => vi.stubGlobal('fetch', noNetwork))
afterEach(() => {
  vi.unstubAllGlobals()
  expect(noNetwork).not.toHaveBeenCalled()
  vi.clearAllMocks()
})

function event(id: string, date: string, state: 'pre' | 'post', withInnings: boolean) {
  const competitors = ['home', 'away'].map((side, index) => ({
    homeAway: side,
    team: {
      id: index + 10, displayName: index === 0 ? 'Example Home' : 'Example Away',
      logo: index === 0 ? 'https://a.espncdn.com/team.png' : undefined,
    },
    score: index === 0 ? '3' : '2',
    linescores: withInnings ? Array.from({ length: 9 }, (_, i) => ({ value: i < 3 - index ? 1 : 0 })) : [],
  }))
  return {
    id, date, status: { type: { state } },
    competitions: [{
      venue: { id: '505', fullName: 'Example Park', location: { latitude: 40.8, longitude: -73.9 } },
      competitors,
    }],
  }
}

function mockFeeds(options: {
  history?: 'empty' | 'error' | 'no-innings'
  missingEvent?: boolean
  starterFailure?: boolean
  weather?: 'unavailable' | 'day'
} = {}) {
  const current = event('999', '2026-10-29T23:00:00Z', 'pre', true)
  const requested: string[] = []
  const fetcher = vi.fn<typeof fetch>(async (arg) => {
    const url = new URL(typeof arg === 'string' ? arg : arg instanceof URL ? arg.href : arg.url)
    requested.push(url.href)
    if (url.pathname.endsWith('/scoreboard')) {
      const date = url.searchParams.get('dates')
      if (date === '20261029') return Response.json({ events: options.missingEvent ? [] : [current] })
      if (options.history === 'error') throw new Error('Synthetic scoreboard outage')
      if (options.history === 'empty') return Response.json({ events: [] })
      const day = String(date).slice(-2)
      return Response.json({ events: [
        event(`30${day}`, `2026-10-${day}T23:00:00Z`, 'post', options.history !== 'no-innings'),
        event('701', '2026-10-30T23:00:00Z', 'post', true),
      ] })
    }
    if (url.host === 'api.open-meteo.com') return Response.json(options.weather === 'unavailable' ? {} : {
      hourly: {
        time: ['2026-10-29T23:00'], temperature_2m: [18], wind_speed_10m: [14],
        wind_direction_10m: [270], is_day: [options.weather === 'day' ? 1 : 0],
        precipitation_probability: [15],
      },
    })
    if (url.pathname === '/api/v1/schedule') return Response.json({ dates: [{ games: [{
      teams: {
        home: { team: { name: 'Example Home' }, probablePitcher: { id: 801, fullName: 'Example Starter' } },
        away: { team: { name: 'Example Away' } },
      },
    }] }] })
    if (url.pathname === '/api/v1/people/801/stats') {
      if (options.starterFailure) throw new Error('Synthetic game log outage')
      return Response.json({ stats: [{ splits: [
        { date: '2026-10-26', stat: { gamesStarted: 1, earnedRuns: 1, inningsPitched: '6.0', strikeOuts: 8 } },
        { date: '2026-10-27', stat: { gamesStarted: 0, earnedRuns: 0 } },
        { date: '2026-10-29', stat: { gamesStarted: 1, earnedRuns: 0 } },
      ] }] })
    }
    if (url.pathname.endsWith('/summary')) return Response.json({
      header: { competitions: [{ date: current.date, competitors: current.competitions[0]?.competitors }] },
    })
    return Response.json({})
  })
  return { fetcher, requested }
}

describe('universal matchup evidence with offline feeds', () => {
  it('reconciles past results, same-venue records, inning splits and probable starter logs', async () => {
    const { fetcher, requested } = mockFeeds()
    const r = await auditUniversalMatchup(input, fetcher, now, {})
    expect(r.home.form).toMatchObject({ games: 5, wins: 5 })
    expect(r.away.form).toMatchObject({ games: 5, losses: 5 })
    expect(r.headToHead).toHaveLength(5)
    expect(r.headToHead.some(item => item.eventId === '701')).toBe(false)
    expect(r.stadium.homeAtVenue).toBe(5)
    expect(r.mlb.innings.map(row => row.exploratoryTotal)).toEqual([5, 5, 5])
    expect(r.mlb.probableStarters[0]?.outings).toEqual([
      { date: '2026-10-26', earnedRuns: 1, inningsPitched: '6.0', strikeouts: 8 },
    ])
    expect(r.weather?.dayNight).toBe('Noche')
    expect(r.marketComparisons).toEqual([])
    expect(r.predictionCalibrated).toBe(false)
    expect(requested.some(url => url.includes('api.the-odds-api.com'))).toBe(false)
  })

  it('does not invent inning totals or starter outings when the underlying records are missing', async () => {
    const { fetcher } = mockFeeds({ history: 'no-innings', weather: 'day', starterFailure: true })
    const r = await auditUniversalMatchup(input, fetcher, now, {})
    expect(r.mlb.innings.map(row => row.exploratoryTotal)).toEqual([null, null, null])
    expect(r.mlb.probableStarters[0]?.outings).toEqual([])
    expect(r.weather?.dayNight).toBe('Día')
  })

  it('keeps unavailable evidence distinct from an observed zero', async () => {
    const { fetcher } = mockFeeds({ history: 'error', weather: 'unavailable' })
    const r = await auditUniversalMatchup(input, fetcher, now, {})
    expect(r.home.form.scoredPerGame).toBeNull()
    expect(r.weather).toBeNull()
    expect(r.coverage.find(row => row.source === 'ESPN: históricos diarios')?.status).toBe('unavailable')
    expect(r.headToHead).toEqual([])
  })

  it('keeps a successful empty feed distinct from a failed history request', async () => {
    const { fetcher } = mockFeeds({ history: 'empty' })
    const r = await auditUniversalMatchup(input, fetcher, now, {})
    expect(r.coverage.find(row => row.source === 'ESPN: históricos diarios')).toMatchObject({
      status: 'verified', records: 5,
    })
    expect(r.home.form.games).toBe(0)
    expect(r.headToHead).toEqual([])
  })

  it('skips baseball feeds for basketball and honors the weather opt-out', async () => {
    const { fetcher, requested } = mockFeeds()
    const r = await auditUniversalMatchup({ ...input, sport: 'basketball', league: 'nba' },
      fetcher, now, { PHOENIX_SPORTS_WEATHER_DISABLED: '1' })
    expect(r.mlb).toEqual({ innings: [], probableStarters: [] })
    expect(r.weather).toBeNull()
    expect(requested.some(url => url.includes('statsapi.mlb.com') || url.includes('api.open-meteo.com'))).toBe(false)
  })

  it('rejects a date that does not exist and invalid lookbacks before making requests', async () => {
    const { fetcher } = mockFeeds()
    await expect(auditUniversalMatchup({ ...input, date: '2026-02-30' }, fetcher, now, {})).rejects.toThrow('inválidos')
    await expect(auditUniversalMatchup({ ...input, lookbackDays: 2 }, fetcher, now, {})).rejects.toThrow('entre 3 y 28')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('does not fetch historical sources when the current event is unverified', async () => {
    const { fetcher, requested } = mockFeeds({ missingEvent: true })
    await expect(auditUniversalMatchup(input, fetcher, now, {})).rejects.toThrow('no coincide')
    expect(requested).toEqual([`https://site.api.espn.com${root}scoreboard?dates=20261029`])
  })
})
