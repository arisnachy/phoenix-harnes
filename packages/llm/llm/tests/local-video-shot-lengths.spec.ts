import { describe, expect, it } from 'vitest'
import { localVideoShotLengths } from '../src/local-video-shot-lengths.ts'

describe('local video editorial duration', () => {
  it('preserves exact NG four-second cuts at 8, 12 and 16 seconds', () => {
    expect(localVideoShotLengths(8, 2)).toEqual([4, 4])
    expect(localVideoShotLengths(12, 3)).toEqual([4, 4, 4])
    expect(localVideoShotLengths(16, 4)).toEqual([4, 4, 4, 4])
  })
  it('keeps unqualified short subdivisions and ordinary durations constrained', () => {
    expect(() => localVideoShotLengths(20, 5)).toThrow(/5 a 15/)
    expect(localVideoShotLengths(16, 3)).toEqual([6, 5, 5])
  })
})
