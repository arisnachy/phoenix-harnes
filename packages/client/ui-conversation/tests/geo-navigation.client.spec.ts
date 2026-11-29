import { describe, expect, it } from 'vitest'
import { navigationSegments, parseNavigationRoute, type NavigationPoint } from '../src/client/chat/GeoNavigation.ts'

const response = {code:'Ok', routes:[{distance:300,duration:60,geometry:{coordinates:[[-70,19],[-70.01,19.01]]},
  legs:[{steps:[{distance:300,duration:60,name:'Calle de prueba',maneuver:{type:'turn',modifier:'right'}},
    {distance:0,duration:0,name:'',maneuver:{type:'arrive'}}]}]}]}
describe('local road navigation', () => {
  it('preserves measured geometry and translates returned maneuvers', () => {
    const route = parseNavigationRoute(response)
    expect(route.meters).toBe(300)
    expect(route.coordinates).toEqual(response.routes[0]?.geometry.coordinates)
    expect(route.steps[0]?.text).toBe('Gira a la derecha · Calle de prueba')
  })
  it('rejects missing route or missing instructions', () => {
    expect(() => parseNavigationRoute({code:'NoRoute',routes:[]})).toThrow()
    expect(() => parseNavigationRoute({code:'Ok',routes:[{...response.routes[0],legs:[]}]})).toThrow()
  })
  it('preserves endpoints and continuity across native layer segments', () => {
    const points: NavigationPoint[] = Array.from({length:1000},(_,i)=>[-70+i/10000,19])
    const segments = navigationSegments(points)
    expect(segments.every(s=>s.length<=400)).toBe(true)
    expect(segments[0]?.[0]).toEqual(points[0])
    expect(segments.at(-1)?.at(-1)).toEqual(points.at(-1))
    expect(segments[0]?.at(-1)).toEqual(segments[1]?.[0])
  })
})
