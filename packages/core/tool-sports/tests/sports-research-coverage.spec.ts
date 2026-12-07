import { expect, test } from 'vitest'

import { coverageReport, researchCoverage, researchCredentialRefs } from '../src/sports-research-coverage.ts'

test('catalog reports all documented dimensions without treating planned sources as observed evidence', () => {
  const report = coverageReport(new Set())
  expect(report.coverage.map(({ sport, step }) => [sport, step]))
    .toEqual(researchCoverage.map(({ sport, step }) => [sport, step]))
  const nba = report.coverage.find(row => row.sport === 'basketball' && row.step === 'efficiency')
  expect(nba?.providers).toContainEqual(expect.objectContaining({
    name: 'NBA.com advanced team stats', state: 'planned', configured: true, usable: false,
  }))
  expect(report.coverage.find(row => row.sport === 'basketball' && row.step === 'starters')?.providers)
    .toContainEqual(expect.objectContaining({ state: 'official-followup', usable: false }))
  expect(report.authorizationNotice).toContain('Nunca introducir secretos')
})

test('filters by sport and keeps missing credentials optional and scoped to documented providers', () => {
  const missing = coverageReport(new Set(), 'soccer')
  expect(missing.coverage.length).toBeGreaterThan(0)
  expect(missing.coverage.every(row => row.sport === 'soccer')).toBe(true)
  expect(missing.missingOptionalCredentials).toContainEqual({
    sport: 'soccer', step: 'form', provider: 'API-Football', ref: 'PHOENIX_API_FOOTBALL_KEY',
  })
  expect(missing.missingOptionalCredentials.every(row => row.sport === 'soccer')).toBe(true)
  expect(missing.coverage.find(row => row.step === 'form')?.providers)
    .toContainEqual(expect.objectContaining({ name: 'API-Football', configured: false, usable: false }))
  expect(coverageReport(new Set(), 'unknown')).toMatchObject({ coverage: [], missingOptionalCredentials: [] })
})

test('configured credential references activate only integrated sources', () => {
  const refs = new Set(researchCredentialRefs.map(({ ref }) => ref))
  const report = coverageReport(refs, 'soccer')
  expect(report.missingOptionalCredentials).toEqual([])
  expect(report.coverage.find(row => row.step === 'form')?.providers).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'API-Football', state: 'integrated', configured: true, usable: true }),
    expect.objectContaining({ name: 'Sportmonks', state: 'planned', configured: true, usable: false }),
  ]))
})
