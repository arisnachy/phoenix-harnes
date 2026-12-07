import { expect, test } from 'vitest'
import {
  auditTicketDecisions, readDecisionPolicy, ticketIsReadyForReview, type DecisionInput,
} from '../src/sports-ticket-decision.ts'

const policy = readDecisionPolicy({})
const sample = (eventId: string, override: Partial<DecisionInput> = {}): DecisionInput => ({
  eventId, sport: 'basketball', selection: eventId, quotedPrice: 2,
  noVigShare: .6, specialistStatus: 'researched', checklistComplete: true,
  criticalPending: [], modelStatus: 'unavailable', ...override,
})

test('validates both configuration boundaries and rejects absent or repeated events', () => {
  const fromEnv = (exclude: string, caution: string) => readDecisionPolicy({
    PHOENIX_SPORTS_SCREEN_EXCLUDE_BELOW: exclude,
    PHOENIX_SPORTS_SCREEN_CAUTION_BELOW: caution,
  })
  expect(fromEnv('0.5', '0.9')).toEqual({ excludeBelow: .5, cautionBelow: .9 })
  for (const [exclude, caution] of [['NaN', '.65'], ['.49', '.65'], ['.71', '.8'],
    ['.55', 'NaN'], ['.55', '.54'], ['.55', '.91']] as const) {
    expect(() => fromEnv(exclude, caution)).toThrow(/Umbrales/)
  }
  for (const [excludeBelow, cautionBelow] of [[NaN, .6], [.5, NaN], [0, .6],
    [.6, .59], [.6, 1]] as const) {
    expect(() => auditTicketDecisions([], { excludeBelow, cautionBelow })).toThrow(/Política/)
  }
  expect(() => auditTicketDecisions([sample('')], policy)).toThrow(/ausente/)
  expect(() => auditTicketDecisions([sample('a'), sample('a')], policy)).toThrow(/duplicado/)
})

test('preserves evidence order without producing a prediction, edge or stake approval', () => {
  const input = [sample('first', { noVigShare: .2, exploratoryProbabilityPercent: 0 }),
    sample('second', { noVigShare: .8, exploratoryProbabilityPercent: 100 }),
    sample('third', { quotedPrice: 1.5, modelStatus: 'support' })]
  const audit = auditTicketDecisions(input, policy)
  expect(audit.scenarios[0]).toEqual({ count: 3, eventIds: ['first', 'second', 'third'], marketProductPct: null })
  expect(audit.legs.map(x => x.verdict)).toEqual(['candidate', 'candidate', 'candidate'])
  expect(audit.legs.map(x => x.exploratoryProbabilityPct)).toEqual([0, 100, null])
  expect(audit.legs[2]).toMatchObject({
    bookmakerBreakEvenPct: 66.67, modelProbabilityPct: null, expectedValue: null, edgePct: null,
  })
  expect(audit).toMatchObject({ calibrated: false, approvedForBetting: false, marketOnly: true })
  expect(ticketIsReadyForReview(audit)).toBe(true)
  expect(ticketIsReadyForReview({ ...audit, legs: [] })).toBe(false)
  expect(ticketIsReadyForReview({ ...audit, legs: audit.legs.map(x => ({ ...x, verdict: 'exclude' })) })).toBe(false)
})

test('retains incomplete data and unverified starters instead of promoting a synthetic finding', () => {
  const audit = auditTicketDecisions([
    sample('qb', { sport: 'football', criticalPending: ['Schedule', 'Starting QB missing'] }),
    sample('nfl', { sport: 'football', criticalPending: ['Schedule'] }),
    sample('goalie', { sport: 'hockey', criticalPending: ['Schedule', 'Starting goalie missing'] }),
    sample('nhl', { sport: 'hockey', criticalPending: ['Schedule'] }),
    sample('other model', { modelStatus: 'contradiction' }),
    sample('evidence', { specialistStatus: 'unavailable' }),
    sample('checklist', { checklistComplete: false }),
    sample('bilateral', { pregameReviewRequired: true }),
    sample('documents', { pregameConcerns: ['Pending confirming source'] }),
  ], policy)
  expect(audit.heldEvents).toEqual(['qb', 'other model'])
  expect(audit.excludedEvents).toEqual([])
  expect(audit.alternativesNeeded).toBe(2)
  expect(audit.alternativesToReview).toBe(9)
  expect(audit.legs.find(x => x.eventId === 'goalie')?.reasons.join(' ')).toContain('NHL: contrastar porteros')
  expect(audit.legs.find(x => x.eventId === 'bilateral')?.reasons.join(' ')).toContain('comparación cualitativa bilateral')
  expect(audit.legs.find(x => x.eventId === 'documents')?.reasons.join(' ')).toContain('Pending confirming source')
  expect(ticketIsReadyForReview(audit)).toBe(false)
})

test('reports invalid quote, share and exploratory fields as absent', () => {
  const absent = auditTicketDecisions([null, NaN, 1, 1000].map((quotedPrice, i) =>
    sample(String(i), { quotedPrice })), policy)
  expect(absent.legs.every(x => x.bookmakerBreakEvenPct === null && x.verdict === 'hold')).toBe(true)
  const caution = auditTicketDecisions([null, NaN, 0, 1].map((noVigShare, i) =>
    sample(String(i), { noVigShare, exploratoryProbabilityPercent: [null, NaN, -1, 101][i] ?? null })), policy)
  expect(caution.legs.every(x => x.marketNoVigPct === null && x.verdict === 'caution')).toBe(true)
  expect(caution.legs.every(x => x.exploratoryProbabilityPct === null)).toBe(true)
  expect(caution.legs.every(x => x.reasons.join(' ').includes('Falta el lado contrario'))).toBe(true)
})
