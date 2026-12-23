import { describe, expect, it } from 'vitest'
import { localVideoShotLengths, explicitStandaloneSplit24Request } from '../src/local-video-shot-lengths.ts'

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

it('admits six exact four-second standalone cuts only with the narrow host-bound opt-in',()=>{
  expect(localVideoShotLengths(24,6,true)).toEqual([4,4,4,4,4,4])
  expect(()=>localVideoShotLengths(24,6)).toThrow(/5 a 15/)
  expect(()=>localVideoShotLengths(20,5,true)).toThrow(/5 a 15/)
  expect(localVideoShotLengths(24,4,true)).toEqual([6,6,6,6])
  expect(explicitStandaloneSplit24Request('Hazme un corto de 24 segundos exactos, seis tomas de cuatro segundos bien unidas.')).toBe(true)
  expect(explicitStandaloneSplit24Request('Haz un corto de veinticuatro segundos con 6 cortes')).toBe(true)
  expect(explicitStandaloneSplit24Request('Haz un corto de 24 segundos')).toBe(false)
  expect(explicitStandaloneSplit24Request('Haz un corto de 20 segundos, seis tomas')).toBe(false)
})
