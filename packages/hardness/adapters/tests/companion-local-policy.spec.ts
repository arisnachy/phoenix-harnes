import { describe, expect, it } from 'vitest'
import { parseScheduledTaskCreation } from '../src/proactivity-rpc-input.ts'
import { COMPANION_LOCAL_MODEL, COMPANION_LOCAL_TOOLS, companionAvailableTools, companionCognitivePlan, companionCognitiveContext, companionWantsCognitiveReceipt, companionCognitiveReceipt } from '../src/companion-local-policy.ts'
const payload = { title: 'Revisar proyecto', instruction: 'Revisa avances', runAt: '2026-11-28T10:00:00Z', delivery: 'work' }
describe('local companion admission', () => {
  it('persists explicit local-only requests without changing ordinary tasks', () => {
    expect(parseScheduledTaskCreation({ ...payload, executionPolicy: 'companion-local' }, 0).executionPolicy).toBe('companion-local')
    expect(parseScheduledTaskCreation(payload, 0).executionPolicy).toBeUndefined()
  })
  it('refuses direct email, chat delivery and unknown policy values', () => {
    for (const delivery of ['chat', 'email']) expect(() => parseScheduledTaskCreation({ ...payload, delivery, executionPolicy: 'companion-local' }, 0)).toThrow()
    expect(() => parseScheduledTaskCreation({ ...payload, executionPolicy: 'remote' }, 0)).toThrow()
  })
  it('selects the managed local route instead of inheriting the parent', () => {
    expect(COMPANION_LOCAL_MODEL).toEqual({ provider: 'phoenix-local', model: 'phoenix-local' })
    expect(COMPANION_LOCAL_TOOLS.allow).not.toContain('bash')
    expect(COMPANION_LOCAL_TOOLS.allow).not.toContain('phoenix_task_create')
  })
})

describe('Finix live capability selection', () => {
  it('does not fail when optional diagnostics are absent or expose unauthorized tools', () => {
    expect(companionAvailableTools(['read', 'bash', 'mcp__mail__send']).allow).toEqual(['tool_search', 'read'])
    expect(companionAvailableTools(['phoenix_self_assess', 'system_runtime_inspect']).allow).toEqual(['tool_search', 'system_runtime_inspect', 'phoenix_self_assess'])
    expect(companionAvailableTools([]).allow).toEqual(['tool_search'])
  })
})

describe('Finix host-owned cognitive preflight', () => {
  it('runs the existing deterministic planner and distinguishes selection from execution', () => {
    const plan = companionCognitivePlan('Diagnostica el fallo y verifica la causa')
    expect(plan.selected).toContain('systematic-debugging')
    expect(plan.selected).toContain('verification-gate')
    expect(companionCognitiveContext(plan)).toContain('Selected flows are not completed executions')
    expect(companionCognitiveReceipt(plan)).toContain('Planner executed')
    expect(companionCognitiveReceipt(plan)).toContain('Flow execution not verified')
  })
  it('keeps simple turns light and recovers persistent context', () => {
    expect(companionCognitivePlan('Explícame el concepto').executionMode).toBe('fast')
    expect(companionCognitivePlan('Revisa avances', true).selected).toContain('context-recovery')
  })
  it('offers only registered pure planning, not nested workers or writes', () => {
    expect(companionAvailableTools(['hardness_workflow', 'phoenix_cognitive_execute', 'bash']).allow).toEqual(['tool_search', 'hardness_workflow'])
    expect(companionWantsCognitiveReceipt('¿Qué motores cognitivos utilizas?')).toBe(true)
    expect(companionWantsCognitiveReceipt('Hola')).toBe(false)
  })
})
