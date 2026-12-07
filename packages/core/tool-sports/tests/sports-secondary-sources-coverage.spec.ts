import { describe, expect, it } from 'vitest'
import {
  isKnownSecondaryMarketPage,
  secondaryMarketSourceCatalog,
} from '../src/sports-secondary-sources.ts'

describe('secondary research source provenance', () => {
  it('publishes a reference-only catalog without claiming retrieval or execution', () => {
    const { sources, workflow, policy, instruction } = secondaryMarketSourceCatalog()
    expect(sources.map(({ id }) => id)).toEqual([
      'scoresandodds', 'covers', 'vegasinsider', 'oddsportal',
    ])
    expect(policy).toMatchObject({
      registryStatus: 'reference_only',
      retrievalStatus: 'not_attempted',
      automaticAdapters: false,
      directPortalExtraction: false,
      sportsbookExecution: false,
      requireAuthorizedAccess: true,
    })
    expect(workflow.join(' ')).toContain('vigencia no verificada')
    expect(policy.timestampRule).toMatch(/pageObservedAt.*quoteUpdatedAt/u)
    expect(instruction).toContain('no feeds API activados')
  })

  it('accepts each exact directory host and rejects a mismatched source', () => {
    const { sources } = secondaryMarketSourceCatalog()
    for (const source of sources) {
      for (const host of source.hosts) {
        expect(isKnownSecondaryMarketPage(source.id, `https://${host}/research`)).toBe(true)
      }
    }
    expect(isKnownSecondaryMarketPage('covers', sources[0].url)).toBe(false)
    expect(isKnownSecondaryMarketPage('unknown', sources[0].url)).toBe(false)
  })

  it.each([
    'http://www.covers.com/',
    'https://fixture@www.covers.com/',
    'https://:fixture@www.covers.com/',
    'https://www.covers.com:8443/',
    'not a URL',
    'https://www.covers.com/' + 'a'.repeat(1200),
  ])('does not attribute malformed or noncanonical input %s', (href) => {
    expect(isKnownSecondaryMarketPage('covers', href)).toBe(false)
  })
})
