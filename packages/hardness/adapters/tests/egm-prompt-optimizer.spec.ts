import { describe, expect, it } from 'vitest'
import { classifyPromptComplexity, optimizeUserPromptForEgm } from '../src/egm-prompt-optimizer.ts'
import { buildGoldfishReviewPanel } from '../src/egm-goldfish-panel.ts'

describe('PHOENIX Adaptive EGM Engine', () => {
  it('classifies simple vs complex prompts proportionally', () => {
    expect(classifyPromptComplexity('hola')).toBe('simple')
    expect(classifyPromptComplexity('Arregla Strata para que funcione más rápido')).toBe('complex')
  })

  it('optimizes complex prompt and activates full HARDNESS pipeline', () => {
    const optimized = optimizeUserPromptForEgm('Arregla Strata para que funcione más rápido')
    expect(optimized.requiresEgmPanel).toBe(true)
    expect(optimized.pipeline).toEqual(['inspect', 'resolve', 'plan', 'approve', 'execute', 'verify', 'present', 'audit'])
  })

  it('builds 3 independent Goldfish reviewers with fresh context', () => {
    const panel = buildGoldfishReviewPanel('Optimizar Strata', 'Plan maestro Elephant')
    expect(panel).toHaveLength(3)
    expect(panel.every(reviewer => reviewer.freshContext === true)).toBe(true)
    expect(panel.map(r => r.role)).toEqual(['logic-comprehension', 'technical-architecture', 'risk-quality'])
  })
})
