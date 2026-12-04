import { expect, test } from 'vitest'
import { settleTennisMarket, type TennisMarket, type TennisResult } from '../src/tennis-market-settlement.ts'

const fixture: TennisResult = {
  playerAId: '11', playerBId: '22', winnerId: '11', official: true, status: 'completed',
  sets: [{ aGames: 6, bGames: 3, kind: 'regular' }, { aGames: 6, bGames: 4, kind: 'regular' }],
}
const winner = { kind: 'match_winner', playerId: '11', retirementRule: 'unknown' } as const
const total = {
  kind: 'total_games', pick: 'over', line: 18, retirementRule: 'unknown', matchTiebreakRule: 'exclude',
} as const
const handicap = {
  kind: 'game_handicap', playerId: '11', line: -5, retirementRule: 'unknown', matchTiebreakRule: 'exclude',
} as const

test('rejects inconsistent player identities and invalid market lines', () => {
  expect(() => settleTennisMarket({ ...fixture, playerAId: 'invalid' }, winner)).toThrow(/Identidad/)
  expect(() => settleTennisMarket({ ...fixture, playerBId: '11' }, winner)).toThrow(/Identidad/)
  expect(() => settleTennisMarket(fixture, { ...winner, playerId: '33' })).toThrow(/Identidad/)
  for (const line of [NaN, 251, 2.25]) {
    expect(() => settleTennisMarket(fixture, { ...total, line })).toThrow(/Línea/)
  }
})

test('requires a verified result and an explicit retirement policy', () => {
  for (const update of [
    { official: false }, { status: 'suspended' }, { status: 'unknown' },
    { status: 'walkover' }, { status: 'retired' }, { winnerId: null }, { winnerId: '33' },
  ] satisfies Partial<TennisResult>[]) {
    expect(settleTennisMarket({ ...fixture, ...update }, winner).status).toBe('pending')
  }
  const retired = { ...fixture, status: 'retired' } as const
  expect(settleTennisMarket(retired, { ...winner, retirementRule: 'void' }).status).toBe('void')
  expect(settleTennisMarket(retired, { ...winner, retirementRule: 'action' }).status).toBe('win')
  expect(settleTennisMarket(fixture, { ...winner, playerId: '22' }).status).toBe('loss')
})

test('rejects incomplete and invalid set scores instead of fabricating a result', () => {
  expect(settleTennisMarket({ ...fixture, sets: [] }, total).status).toBe('pending')
  for (const [aGames, bGames] of [[NaN, 6], [6, 2.5], [-1, 6], [6, -1], [21, 6], [6, 21]] as const) {
    expect(settleTennisMarket({ ...fixture, sets: [{ aGames, bGames, kind: 'regular' }] }, total).status)
      .toBe('pending')
  }
})

test('uses only regular game counts when the policy permits and preserves both handicap signs', () => {
  const withTiebreak: TennisResult = {
    ...fixture, sets: [...fixture.sets, { aGames: 10, bGames: 8, kind: 'match_tiebreak' }],
  }
  expect(settleTennisMarket(withTiebreak, { ...total, matchTiebreakRule: 'pending' }).status).toBe('pending')
  expect(settleTennisMarket(withTiebreak, total)).toMatchObject({ status: 'win', observed: 19 })
  const scenarios: [TennisMarket, string, number][] = [
    [{ ...total, pick: 'under' }, 'loss', 19],
    [{ ...total, line: 19 }, 'push', 19],
    [handicap, 'push', 5],
    [{ ...handicap, playerId: '22', line: 4.5 }, 'loss', -5],
  ]
  for (const [market, status, observed] of scenarios) {
    expect(settleTennisMarket(fixture, market)).toMatchObject({ status, observed })
  }
})
