import { describe, expect, it } from 'vitest'
import { auditPlan, auditPlanMarkdown } from '../src/plan-quality.ts'

const task = (id: string, dependsOn: string[] = [], requirementIds = ['R1']) => ({
  id, dependsOn, requirementIds, action: 'Implement ' + id,
  acceptance: 'Output exists', verification: 'Run independent test',
})
const plan = (tasks: unknown[], requirements = ['R1']) => ({ goal: 'Deliver', requirements, tasks })

describe('adaptive planning contract', () => {
  it('computes dependency waves without treating them as execution receipts', () => {
    expect(auditPlan(plan([task('A'), task('B'), task('C', ['A', 'B'])]))).toEqual({
      errors: [], waves: [['A', 'B'], ['C']], coverage: 1,
    })
  })
  it('rejects missing coverage, unknown dependencies and duplicate tasks', () => {
    const result = auditPlan(plan([task('A', ['missing']), task('A')], ['R1', 'R2']))
    expect(result.errors).toEqual(expect.arrayContaining([
      'Duplicate task: A', 'Uncovered requirement: R2', 'Unknown dependency: A -> missing',
    ]))
    expect(result.waves).toEqual([])
    expect(result.coverage).toBe(0.5)
  })
  it('rejects cycles and self dependencies', () => {
    expect(auditPlan(plan([task('A', ['B']), task('B', ['A'])])).errors[0]).toContain('cycle')
    expect(auditPlan(plan([task('A', ['A'])])).errors[0]).toContain('cycle')
  })
  it('rejects missing verification and malformed contracts', () => {
    expect(auditPlan(plan([{ ...task('A'), verification: '' }])).errors.length).toBeGreaterThan(0)
    expect(auditPlan(null).errors.length).toBeGreaterThan(0)
  })
  it('preserves plain Markdown and audits a fenced appendix', () => {
    expect(auditPlanMarkdown('# Simple plan')).toBeUndefined()
    const fence = String.fromCharCode(96).repeat(3)
    expect(auditPlanMarkdown('# Plan\n' + fence + 'phoenix-plan\n' +
      JSON.stringify(plan([task('A')])) + '\n' + fence)?.errors).toEqual([])
    expect(auditPlanMarkdown(fence + 'phoenix-plan\nnot JSON\n' + fence)?.errors).toContain(
      'Invalid JSON in phoenix-plan appendix.',
    )
  })
})
