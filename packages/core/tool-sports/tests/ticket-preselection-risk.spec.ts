import { expect, test } from 'vitest'
import { assessPregamePreselectionRisk } from '../src/ticket-preselection-risk.ts'
import type { SpecialistGate } from '../src/ticket-specialist-gate.ts'

const checkedAt = '2026-11-16T18:00:00Z'
const now = Date.parse(checkedAt)
const kickoff = '2026-11-17T01:00:00Z'
const base: SpecialistGate = {
  sport: 'basketball', league: 'synthetic', eventId: 'fixture', specialist: 'test',
  status: 'researched', verifiedSteps: [], pendingSteps: [], approvedForBetting: false, checkedAt,
}
const selected = { sport: 'basketball', pick: 'away', kickoff } as const
const report = (athlete: string, status: string, reportedAt: string | null = checkedAt) =>
  ({ athlete, status, reportedAt })
const club = { name: 'Fixture club', matched: true, injuries: [] }
const injuryAudit: NonNullable<SpecialistGate['injuryAudit']> = {
  status: 'verified', league: 'synthetic', checkedAt, feedUpdatedAt: null,
  source: 'Synthetic fixture', officialSource: null, home: club, away: club, notes: [],
}
const checklist = (key: string, state: 'verified' | 'partial'): NonNullable<SpecialistGate['checklist']> => ({
  sport: 'synthetic', checkedAt, complete: false, verified: 0, partial: 0, missing: 0,
  criticalPending: [], fullSteps: [], fullVerified: 0, fullPartial: 0, fullMissing: 0, fullComplete: false,
  steps: [{ key: 'fixture', title: 'Fixture', state: 'verified', critical: true, detail: 'Synthetic', sources: [] },
    { key, title: 'Starter', state, critical: true, detail: 'Synthetic', sources: [] }],
})

test('uses the newest roster-confirmed reports and only facts available before kickoff', () => {
  const review = assessPregamePreselectionRisk(selected, {
    ...base, injuryAudit,
    rosterMatchedInjuries: {
      home: [report('Rival', 'Available')],
      away: [
        report('Ána', 'Out', '2026-11-16T15:00:00Z'),
        report('ana', 'Available', '2026-11-16T17:00:00Z'),
        report('Ana', 'Unknown', '2026-11-16T14:00:00Z'),
        report('  ', 'Out'), report('Future', 'Out', '2026-11-16T19:00:00Z'),
        report('Missing date', 'Out', null),
      ],
    },
    restHours: { home: null, away: 24 },
  }, now)
  expect(review.selectedAvailability).toEqual([expect.objectContaining({
    athlete: 'ana', status: 'Available', source: 'roster-reconciled',
  })])
  expect(review.opposingAvailability.map(x => x.athlete)).toEqual(['Rival'])
  expect(review.rest).toEqual({ selectedHours: 24, opposingHours: null })
  expect(review.needsRecheck).toBe(false)
  expect(review).not.toHaveProperty('score')
})

test('keeps league data separate and discloses stale or unmatched club sources', () => {
  for (const status of ['stale', 'unavailable'] as const) {
    const review = assessPregamePreselectionRisk({ ...selected, pick: 'home' }, {
      ...base, status: 'unavailable', injuryAudit: { ...injuryAudit, status },
    }, now)
    expect(review.criticalUnknowns.join(' ')).toMatch(/Sin parte reciente.*Expediente/u)
  }
  for (const missing of ['home', 'away'] as const) {
    const review = assessPregamePreselectionRisk(selected, {
      ...base, injuryAudit: {
        ...injuryAudit, away: { ...club, injuries: [{ athlete: 'Player', status: 'Out',
          reportedAt: checkedAt, athleteId: '7', details: 'Synthetic', team: 'Fixture club',
          source: 'Fixture', returnDate: null }] },
        [missing]: { ...club, matched: false },
      },
      restHours: { home: 72, away: null },
    }, now)
    expect(review.criticalUnknowns.join(' ')).toMatch(/Conciliar bajas.*no identifica ambos/u)
    expect(review.observations.join(' ')).toMatch(/no disponible.*72/u)
    if (missing === 'home') expect(review.selectedAvailability[0]?.source).toBe('league-report-unreconciled')
  }
  expect(assessPregamePreselectionRisk(selected, base, now).criticalUnknowns.join(' ')).toMatch(/Sin parte reciente/u)
})

test('does not use injury observations for games already started or without a valid start', () => {
  for (const start of [checkedAt, 'unknown']) {
    const review = assessPregamePreselectionRisk({ ...selected, kickoff: start }, {
      ...base, rosterMatchedInjuries: { home: [report('Home', 'Out')], away: [report('Away', 'Out')] },
    }, now)
    expect(review.selectedAvailability).toEqual([])
    expect(review.opposingAvailability).toEqual([])
  }
})

test('reports unknown quarterbacks and goalies only when their evidence is unverified', () => {
  for (const [sport, key, message] of [['football', 'qb', /QB/u], ['hockey', 'goalies', /porteros/u]] as const) {
    const game = { sport, pick: 'draw', kickoff } as const
    for (const state of ['verified', 'partial'] as const) {
      const review = assessPregamePreselectionRisk(game, { ...base, checklist: checklist(key, state) }, now)
      expect(review.criticalUnknowns.some(x => message.test(x))).toBe(state === 'partial')
    }
    expect(assessPregamePreselectionRisk(game, base, now).criticalUnknowns.some(x => message.test(x))).toBe(true)
  }
})
