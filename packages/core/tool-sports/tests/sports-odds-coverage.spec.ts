import { test, vi } from 'vitest'
import assert from 'node:assert/strict'
import { belongsToLeague, scanOddsDisciplines } from '../src/sports-odds-coverage.ts'

test('league matching requires the correct competition and geographic evidence', () => {
  const cases: Array<[string, string, string, boolean]> = [
    ['basketball_nba', 'NBA', '', true],
    ['basketball_nba', 'NBA G League', '', false],
    ['basketball_nba', 'WNBA', '', false],
    ['basketball_wnba', 'WNBA', '', true],
    ['baseball_mlb', 'MLB', '', true],
    ['americanfootball_nfl', 'NFL', '', true],
    ['icehockey_nhl', 'NHL', '', true],
    ['tennis_atp', 'ATP', '', true],
    ['tennis_wta', 'WTA', '', true],
    ['soccer_epl', 'Premier League England', '', true],
    ['soccer_epl', 'Premier League', '/england/', true],
    ['soccer_epl', 'Premier League', '', false],
    ['soccer_epl', 'Other league', '/england/', false],
    ['soccer_spain_la_liga', 'La Liga España', '', true],
    ['soccer_spain_la_liga', 'La Liga', '/spain/', true],
    ['soccer_spain_la_liga', 'La Liga', '', false],
    ['soccer_spain_la_liga', 'Other league', '/spain/', false],
    ['soccer_mexico_ligamx', 'Liga MX México', '', true],
    ['soccer_mexico_ligamx', 'Liga MX', '/mexico/', true],
    ['soccer_mexico_ligamx', 'Liga MX', '', false],
    ['soccer_mexico_ligamx', 'Other league', '/mexico/', false],
    ['soccer_usa_mls', 'MLS', '', true],
    ['soccer_usa_mls', 'MLS Next Pro', '', false],
    ['soccer_usa_mls', 'Other league', '', false],
    ['soccer_uefa_champs_league', 'UEFA Champions League', '', true],
    ['soccer_uefa_champs_league', 'Champions League', '/europe/', true],
    ['soccer_uefa_champs_league', 'Champions League', '', false],
    ['soccer_uefa_champs_league', 'UEFA Women Champions League', '', false],
    ['soccer_uefa_champs_league', 'Other league', '/europe/', false],
    ['soccer_uefa_womens_champions_league', 'UEFA Women Champions League', '', true],
    ['soccer_uefa_womens_champions_league', 'Women Champions League', '/europe/', true],
    ['soccer_uefa_womens_champions_league', 'Women Champions League', '', false],
    ['soccer_uefa_womens_champions_league', 'UEFA Champions League', '', false],
    ['soccer_uefa_womens_champions_league', 'Other league', '/europe/', false],
    ['unknown', '', '', false],
  ]
  for (const [key, league, matchLink, expected] of cases) {
    assert.equal(belongsToLeague(key, { league, matchLink }), expected, `${key}: ${league} ${matchLink}`)
  }
  assert.equal(belongsToLeague('basketball_nba', {}), false)
})

test('scan distinguishes observed, empty, errors and disabled probes', async () => {
  const quote = { home: 'H', away: 'A', bookmaker: 'B', market: 'h2h', selection: 'H', price: 2, updatedAt: '2026-10-29T18:05:00Z' }
  const rejectExternalValue = vi.fn<() => Promise<never>>().mockRejectedValue('untyped failure')
  const result = await scanOddsDisciplines({}, async (sport) => {
    if (sport === 'football') return [quote, { ...quote, league: 'Premier League' }]
    if (sport === 'baseball') throw new Error('a'.repeat(800))
    if (sport === 'american-football') return rejectExternalValue()
    return []
  })
  assert.deepEqual(result.checked.map(row => row.status), ['observed', 'empty', 'error', 'error'])
  assert.equal(result.checked[0]?.sample[0]?.league, 'Liga no identificada')
  assert.equal(result.checked[0]?.sample[1]?.league, 'Premier League')
  assert.equal(result.checked[2]?.error?.length, 750)
  assert.equal(result.checked[3]?.error, 'Error desconocido')
  assert.equal(result.nextOffset, 4)
  assert.equal(result.complete, false)
  assert.equal(result.unprobed.length, 7)
  const disabled = await scanOddsDisciplines({ sport: 'tennis' }, async () => {
    assert.fail('disabled scan must never call the lookup')
  }, false)
  assert.equal(disabled.checked[0]?.status, 'disabled')
  assert.equal(disabled.nextOffset, null)
  assert.equal(disabled.complete, true)
})

test('scan rejects every invalid window before invoking a provider', async () => {
  const lookup = async () => { assert.fail('invalid window must never call the lookup') }
  await assert.rejects(() => scanOddsDisciplines({ sport: 'unknown' }, lookup), /Disciplina no soportada/)
  for (const params of [{ offset: 0.5 }, { offset: -1 }, { offset: 11 }, { limit: 1.5 }, { limit: 0 }, { limit: 5 }]) {
    await assert.rejects(() => scanOddsDisciplines(params, lookup), /Ventana del escaneo inválida/)
  }
})
