import { describe, expect, it } from 'vitest'
import { auditDeepProtocol, deepProtocolCounts } from '../src/sports-original-deep-protocol.js'

describe('deep sports protocol evidence', () => {
  it('audits all universal and specialist steps without fabricating evidence', () => {
    expect(deepProtocolCounts).toEqual({
      basketball: 12, hockey: 12, baseball: 13, football: 12, soccer: 13, tennis: 12,
    })
    for (const [sport, count] of Object.entries(deepProtocolCounts)) {
      const rows = auditDeepProtocol(sport, {})
      expect(rows.filter(row => row.group === 'universal')).toHaveLength(10)
      expect(rows.filter(row => row.group === 'specialist')).toHaveLength(count)
      expect(new Set(rows.map(row => row.key)).size).toBe(count + 10)
      expect(rows.every(row => row.state === 'missing' && row.sources.length > 0)).toBe(true)
    }
    expect(auditDeepProtocol('unknown-sport', {})).toEqual([])
  })

  it.each(['verified', 'partial', 'missing', 'conflict', 'stale'] as const)(
    'preserves exact %s evidence ahead of the aggregate',
    (state) => {
      const rows = auditDeepProtocol('basketball', {
        B04: { state, detail: 'Metric specific to this step' },
        efficiency: { state: 'conflict', detail: 'Providers disagree on another metric' },
      })
      expect(rows.find(row => row.key === 'B04')).toMatchObject({
        state, detail: 'Metric specific to this step',
      })
      expect(rows.find(row => row.key === 'B05')).toMatchObject({ state: 'conflict' })
    },
  )

  it.each([
    ['verified', 'partial'],
    ['partial', 'partial'],
    ['missing', 'missing'],
    ['conflict', 'conflict'],
    ['stale', 'stale'],
  ] as const)('maps %s aggregate evidence to %s', (state, expected) => {
    const rows = auditDeepProtocol('basketball', {
      efficiency: { state, detail: 'General report' },
    })
    expect(rows.find(row => row.key === 'B04')?.state).toBe(expected)
    expect(rows.find(row => row.key === 'B04')?.detail).toContain('Falta verificar este subindicador')
    expect(rows.find(row => row.key === 'B07')).toMatchObject({ state: 'missing' })
  })

  it('falls back from blank exact text without replacing the exact state', () => {
    const rows = auditDeepProtocol('basketball', {
      B04: { state: 'stale', detail: '  ' },
      B06: { state: 'verified', detail: 'a'.repeat(250) },
      efficiency: { state: 'verified', detail: 'General report' },
    })
    expect(rows.find(row => row.key === 'B04')?.state).toBe('stale')
    expect(rows.find(row => row.key === 'B04')?.detail).toContain('General report')
    expect(rows.find(row => row.key === 'B06')?.detail).toHaveLength(220)
  })

  it('uses the missing-evidence message when both details are blank', () => {
    const rows = auditDeepProtocol('basketball', {
      B04: { state: 'partial', detail: '' },
      efficiency: { state: 'verified', detail: '  ' },
    })
    expect(rows.find(row => row.key === 'B04')?.state).toBe('partial')
    expect(rows.find(row => row.key === 'B04')?.detail).toContain('Sin cifra o fuente individual')
  })
})
