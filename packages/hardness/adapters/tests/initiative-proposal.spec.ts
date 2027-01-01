import { describe, expect, it } from 'vitest'
import { initiativeSummary, NO_MATERIAL_UPDATE } from '../src/initiative-proposal.ts'

const proposal = {
  kind:'proposal', title:'Monitor de informes repetidos', problem:'Se repiten verificaciones en la preparación de informes.',
  idea:'Combinar la comprobación del archivo y su lectura usando un procedimiento reutilizable.',
  next:'Diseñar una prueba aislada con tres archivos sintéticos y medir tiempo sin cambiar resultados.',
  basis:'hypothesis',
}

describe('Finix creative initiative quality gate', () => {
  it('accepts a concrete original hypothesis without claiming implementation or research', () => {
    const summary = initiativeSummary(proposal, [], [])
    expect(summary).toContain('Propuesta por evaluar: Monitor de informes repetidos')
    expect(summary).toContain('prueba aislada')
    expect(summary).not.toContain('verificado')
  })
  it('suppresses unchanged or repeated ideas, including non-consecutive history', () => {
    const first = initiativeSummary(proposal, [], [])
    expect(initiativeSummary({ ...proposal, title:' monitor de informes repetidos ' }, [first, 'Other result'], [])).toBe(NO_MATERIAL_UPDATE)
    expect(initiativeSummary({ kind:'none' }, [], [])).toBe(NO_MATERIAL_UPDATE)
  })
  it('requires actual successful native tool evidence for observed proposals', () => {
    const observed = { ...proposal, basis:'observed', evidenceTool:'system_runtime_inspect' }
    expect(initiativeSummary(observed, [], [])).toBe(NO_MATERIAL_UPDATE)
    expect(initiativeSummary(observed, [], ['system_runtime_inspect'])).toContain('Evidencia de ejecución: inventario de herramientas')
  })
  it('rejects incomplete or overlong model output instead of announcing a fake result', () => {
    expect(()=>initiativeSummary({ kind:'proposal', title:'Idea' }, [], [])).toThrow()
    expect(()=>initiativeSummary({ ...proposal, idea:'x'.repeat(1001) }, [], [])).toThrow('invalid initiative field: idea')
  })
})
