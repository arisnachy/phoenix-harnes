import { describe, expect, it } from 'vitest'
import { LIVING_TEAM_KINDS, normalizeTeamName, validateStudioTeam, type StudioTeam } from '../src/client/team-customization.ts'

describe('Living Team identities', () => {
  it('has exactly Kira and her 20 stable specialist slots', () => {
    expect(LIVING_TEAM_KINDS.length).toBe(21)
    expect(new Set(LIVING_TEAM_KINDS).size).toBe(21)
    expect(LIVING_TEAM_KINDS[0]).toBe('kira')
  })
  it('normalizes user names but rejects executable markup and oversize labels', () => {
    expect(normalizeTeamName('  Senda    Mayor  ')).toBe('Senda Mayor')
    expect(normalizeTeamName('Órbita')).toBe('Órbita')
    expect(() => normalizeTeamName('<img src=x>')).toThrow()
    expect(() => normalizeTeamName('X'.repeat(49))).toThrow()
    expect(() => normalizeTeamName(' ')).toThrow()
  })
})

describe('Team Studio visual collections', () => {
  const draft: StudioTeam = {
    title: '  Galactic Team ', direction: 'Cinematic',
    members: [
      { kind: 'kira', name: 'Aster', specialty: 'Leadership' },
      { kind: 'atlas', name: 'Vector', specialty: 'Engineering' },
    ],
  }
  it('normalizes the collection while preserving stable agent slots', () => {
    const team = validateStudioTeam(draft)
    expect(team.title).toBe('Galactic Team')
    expect(team.members.map(member => member.kind)).toEqual(['kira', 'atlas'])
  })
  it('rejects duplicated slots and aliases, invalid names and missing leader', () => {
    expect(() => validateStudioTeam({ ...draft, members: [{ kind: 'kira', name: 'Aster', specialty: 'Lead' }, { kind: 'kira', name: 'Other', specialty: 'Test' }] })).toThrow()
    expect(() => validateStudioTeam({ ...draft, members: [{ kind: 'kira', name: 'Aster', specialty: 'Lead' }, { kind: 'atlas', name: 'Áster', specialty: 'Test' }] })).toThrow()
    expect(() => validateStudioTeam({ ...draft, members: [{ kind: 'kira', name: '<script>', specialty: 'Lead' }, { kind: 'atlas', name: 'Other', specialty: 'Test' }] })).toThrow()
    expect(() => validateStudioTeam({ ...draft, members: [{ kind: 'nova', name: 'Aster', specialty: 'Lead' }, { kind: 'atlas', name: 'Other', specialty: 'Test' }] })).toThrow()
  })
})
