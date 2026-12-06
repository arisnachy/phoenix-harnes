import { expect, test } from 'vitest'

import { classifyEspnSeason, isVerifiedRegularSeason } from '../src/sports-regular-season.ts'

test.each([
  [2, 'regular'], ['reg', 'regular'], ['regular', 'regular'], [' REGULAR_SEASON ', 'regular'],
  [1, 'preseason'], ['pre', 'preseason'], ['preseason', 'preseason'], ['pre-season', 'preseason'],
  [3, 'postseason'], ['post', 'postseason'], ['postseason', 'postseason'], ['post-season', 'postseason'],
  ['playoffs', 'postseason'], ['summer league', 'unknown'],
])('classifies ESPN season token %s as %s', (token, expected) => {
  expect(classifyEspnSeason({ seasonType: token })).toBe(expected)
})

test('combines event and first competition evidence without using dates or unrelated events', () => {
  expect(classifyEspnSeason({ season: { type: 2 }, competitions: [{ type: { name: 'regular season' } }] })).toBe('regular')
  expect(classifyEspnSeason({ season: { type: 1 }, competitions: [{ seasonType: { abbreviation: 'REG' } }] })).toBe('unknown')
  expect(classifyEspnSeason({ competitions: [null, { seasonType: 2 }] })).toBe('unknown')
  expect(classifyEspnSeason({ competitions: { season: { type: 2 } }, date: '2026-11-01' })).toBe('unknown')
  expect(classifyEspnSeason([])).toBe('unknown')
  expect(classifyEspnSeason(null)).toBe('unknown')
})

test('only verified regular seasons are eligible', () => {
  expect(isVerifiedRegularSeason({ seasonType: 2 })).toBe(true)
  expect(isVerifiedRegularSeason({ seasonType: 3 })).toBe(false)
  expect(isVerifiedRegularSeason({})).toBe(false)
})
