import { expect, it } from 'vitest'
import { shotLengths } from '../src/local-h3-production.js'

it('keeps a single timeline for shorts and hour-long productions', () => {
  expect(shotLengths(16)).toEqual([11, 5])
  expect(shotLengths(60)).toEqual([15, 15, 15, 15])
  expect(shotLengths(3600)).toHaveLength(240)
  expect(() => shotLengths(4)).toThrow()
  for (let seconds = 5; seconds <= 3600; seconds++) {
    const shots = shotLengths(seconds)
    expect(shots.reduce((a, b) => a + b, 0)).toBe(seconds)
    expect(shots.every(n => n >= 5 && n <= 15)).toBe(true)
  }
})
