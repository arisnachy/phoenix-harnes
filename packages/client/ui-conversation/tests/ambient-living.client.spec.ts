import { describe, expect, it } from 'vitest'
import { ambientSeason, ambientCommand } from '../src/client/skeleton/AmbientLiving.tsx'

describe('Ambient Living', () => {
  it('selects special local dates, including the year boundary', () => {
    expect(ambientSeason(new Date(2026, 11, 1))).toBe('christmas')
    expect(ambientSeason(new Date(2026, 11, 24))).toBe('eve')
    expect(ambientSeason(new Date(2026, 11, 25))).toBe('day')
    expect(ambientSeason(new Date(2026, 11, 31))).toBe('new-year-eve')
    expect(ambientSeason(new Date(2027, 0, 1))).toBe('new-year')
    expect(ambientSeason(new Date(2027, 0, 6))).toBe('kings')
    expect(ambientSeason(new Date(2027, 0, 7))).toBe('none')
    expect(ambientSeason(new Date(2026, 11, 25), true)).toBe('none')
    expect(ambientSeason(new Date(NaN))).toBe('none')
  })
  it('only intercepts explicit local presentation commands', () => {
    expect(ambientCommand('Finix, quita la decoración navideña.')).toBe(false)
    expect(ambientCommand('@Finix vuelve al diseño original')).toBe(false)
    expect(ambientCommand('Activa la Navidad')).toBe(true)
    expect(ambientCommand('Investiga cómo quita la decoración')).toBeUndefined()
    expect(ambientCommand('Quita la decoración del documento')).toBeUndefined()
  })
})
