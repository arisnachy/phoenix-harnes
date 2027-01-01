import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@phoenix-ai/dsh-agent'
import type { SessionEvent } from '@phoenix-ai/dsh-session'
import { parseFinixChat, parseScheduledTaskCreation } from '../src/proactivity-rpc-input.ts'
import { COMPANION_LOCAL_MODEL, COMPANION_LOCAL_TOOLS, companionAvailableTools, companionCognitivePlan, companionCognitiveContext, companionWantsCognitiveReceipt, companionCognitiveReceipt, companionEngineReceipts, companionEngineSummary, companionCompilePlan, companionOperationalEngine, companionOperationalChecks } from '../src/companion-local-policy.ts'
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

describe('Finix engine execution evidence', () => {
  it('counts only authentic bounded table verifier receipts, without leaking fixture data', () => {
    const receipt = { kind: 'table', passed: 3, verifiedInputs: false, persistent: false,
      externalPermissions: false, externalValidation: false, fixtureFingerprint: 'a'.repeat(64) }
    const event = (id: string, value: unknown, error = false) => [
      { type: 'tool/call', time: 2, data: { callId: id, name: 'phoenix_amplifier', arguments: '{"operation":"table-recipe-test"}' } },
      { type: 'tool/result', time: 6, data: { message: { source: { callId: id }, content: [
        { content: [{ type: 'text', text: JSON.stringify(value) }], isError: error },
      ] } } },
    ]
    const events = [{ type: 'turn/start', time: 1, data: {} }, ...event('good', receipt),
      ...event('bound', { ...receipt, definitionFingerprint: 'b'.repeat(64) }),
      ...event('unknown', { ...receipt, fixtureFingerprint: 'bad', secret: 'not evidence' }), ...event('failed', receipt, true)] as unknown as SessionEvent[]
    expect(companionEngineReceipts(events)).toEqual([
      { engine: 'phoenix_amplifier/table-recipe-test', status: 'completed', elapsedMs: 4, suppliedFixturesPassed: 3 },
      { engine: 'phoenix_amplifier/table-recipe-test', status: 'completed', elapsedMs: 4, suppliedFixturesPassed: 3 },
      { engine: 'phoenix_amplifier/table-recipe-test', status: 'unconfirmed', elapsedMs: 4 },
      { engine: 'phoenix_amplifier/table-recipe-test', status: 'failed', elapsedMs: 4 },
    ])
  })
  it('adapts from a recorded task failure and admits the pure amplifier only when registered', () => {
    expect(companionCognitivePlan('Revisa avances', false, true).selected).toContain('failure-immunization')
    expect(companionAvailableTools(['phoenix_amplifier', 'phoenix_cognitive_execute', 'bash']).allow).toEqual(['tool_search', 'phoenix_amplifier'])
  })
  it('does not certify an unpaired or malformed recipe receipt, or promote caller-supplied fixtures', () => {
    const events = [
      { type: 'turn/start', time: 1, data: {} },
      { type: 'tool/call', time: 2, data: { callId: 'bad', name: 'phoenix_amplifier', arguments: '{"operation":"recipe-test"}' } },
      { type: 'tool/result', time: 3, data: { message: { source: { callId: 'bad' }, content: [{ content:[{ type:'text',text:'{"passed":8,"fixtures":[],"verifiedInputs":true,"program":{}}' }] }] } } },
      { type: 'tool/result', time: 4, data: { message: { source: { callId: 'unpaired' }, content: [{ content:[{ type:'text',text:'{"passed":3,"fixtures":[1,2,3],"verifiedInputs":false,"program":{}}' }] }] } } },
      { type: 'tool/call', time: 5, data: { callId: 'rejected', name: 'phoenix_amplifier', arguments: '{"operation":"recipe-test"}' } },
      { type: 'tool/result', time: 6, data: { error:{ code:'FIXTURE_FAILED' }, message: { source: { callId: 'rejected' }, content: [] } } },
    ] as unknown as SessionEvent[]
    const receipts=companionEngineReceipts(events)
    expect(receipts.map(r=>r.status)).toEqual(['unconfirmed','failed'])
    expect(companionEngineSummary(receipts)).not.toContain('casos suministrados aprobados')
  })
  it('correlates only actual child calls and results without exposing payloads', () => {
    const events = [
      { type: 'turn/start', time: 10, data: {} },
      { type: 'tool/call', time: 12, data: { callId: 'a', name: 'phoenix_amplifier', arguments: 'secret' } },
      { type: 'tool/result', time: 15, data: { message: { source: { callId: 'a' }, content: [{ text: 'secret' }] } } },
      { type: 'tool/call', time: 16, data: { callId: 'b', name: 'phoenix_self_assess' } },
      { type: 'tool/result', time: 20, data: { error: { code: 'X' }, message: { source: { callId: 'b' }, content: [] } } },
      { type: 'tool/call', time: 22, data: { callId: 'c', name: 'phoenix_evolution_analyze' } },
    ] as unknown as SessionEvent[]
    const receipts = companionEngineReceipts(events)
    expect(receipts).toEqual([
      { engine: 'phoenix_amplifier', status: 'completed', elapsedMs: 3 },
      { engine: 'phoenix_self_assess', status: 'failed', elapsedMs: 4 },
      { engine: 'phoenix_evolution_analyze', status: 'unconfirmed' },
    ])
    expect(companionEngineSummary(receipts)).not.toContain('secret')
    expect(companionEngineReceipts(events.slice(1))).toEqual([])
  })
})

describe('Finix automatic compiler dispatch', () => {
  it('uses the real tool pipeline with only catalog dependency IDs', async () => {
    const execute = vi.fn(async () => ({ isError: false, value: '{"valid":true}' }))
    const agent = { ctx: { tools: { schemas: () => [{ name: 'phoenix_amplifier' }], execute } } } as unknown as Agent
    const plan = companionCognitivePlan('Diagnostica el error privado')
    const signal = new AbortController().signal
    expect(await companionCompilePlan(plan, agent, signal)).toMatchObject({ engine: 'phoenix_amplifier/compile', status: 'completed' })
    expect(execute).toHaveBeenCalledOnce()
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ name: 'phoenix_amplifier', agent, signal, arguments: expect.objectContaining({ operation: 'compile' }) }))
    expect(JSON.stringify(execute.mock.calls)).not.toContain('error privado')
  })
  it('does not fabricate success when the compiler is missing or rejects execution', async () => {
    const execute = vi.fn(async () => ({ isError: true }))
    const agent = { ctx: { tools: { schemas: () => [], execute } } } as unknown as Agent
    const plan = companionCognitivePlan('Verifica la evidencia')
    const signal = new AbortController().signal
    expect(await companionCompilePlan(plan, agent, signal)).toMatchObject({ status: 'unavailable' })
    expect(execute).not.toHaveBeenCalled()
    const available = { ctx: { tools: { schemas: () => [{ name: 'phoenix_amplifier' }], execute } } } as unknown as Agent
    expect(await companionCompilePlan(plan, available, signal)).toMatchObject({ status: 'failed' })
  })
})

describe('automatic operational intelligence', () => {
  it('selects bounded operational checks only for relevant tasks', () => {
    expect(companionOperationalChecks(companionCognitivePlan('Hola'), false)).toEqual([])
    expect(companionOperationalChecks(companionCognitivePlan('Hola'), true)).toEqual(['assess', 'metrics'])
    expect(companionOperationalChecks(companionCognitivePlan('Revisa', true), false)).toEqual(['assess', 'dreaming'])
    expect(companionOperationalChecks(companionCognitivePlan('Revisa', false, true), false)).toEqual(['assess', 'dreaming'])
  })
  it('uses the real pipeline and exposes only safe schema-validated observations', async () => {
    const execute = vi.fn(async () => ({ isError: false, value: JSON.stringify({ schema: 'phoenix.self.initiative.v1', evidence: { retries: 3, secret: 'private text' }, next: 'diagnose-before-retry' }) }))
    const agent = { ctx: { tools: { schemas: () => [{ name: 'phoenix_self_assess' }], execute } } } as unknown as Agent
    const signal = new AbortController().signal
    const result = await companionOperationalEngine(agent, 'assess', signal)
    expect(result.receipt.status).toBe('completed')
    expect(result.context).toContain('retries=3')
    expect(result.context).not.toContain('private text')
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ name: 'phoenix_self_assess', arguments: { goal: 'auto' }, agent, signal }))
    expect((await companionOperationalEngine(agent, 'dreaming', signal)).receipt.status).toBe('unavailable')
    expect(execute).toHaveBeenCalledOnce()
  })
})

describe('Finix direct local video work', () => {
  const request = { sessionId: 'session-test', instruction: 'Hazme un video cortito con un Playmobil.' }
  it('admits only an explicit, one-off video request from the Finix chat', () => {
    expect(parseFinixChat(request, 0).companionLocalVideo).toBe(true)
    for (const instruction of ['No hagas un video', '¿Puedes explicarme cómo hacer un video?', 'Dame un guion para un video', 'misión cada 2 horas: Hazme un video', 'Hazme un video con HeyGen', 'Hazme un video, pero no lo generes todavía']) {
      expect(parseFinixChat({ ...request, instruction }, 0).companionLocalVideo).toBeUndefined()
    }
    expect(parseScheduledTaskCreation({ ...payload, instruction: request.instruction, executionPolicy: 'companion-local' }, 0).companionLocalVideo).toBeUndefined()
    expect(() => parseFinixChat({ ...request, companionLocalVideo: true }, 0)).toThrow()
  })
  it('accepts an unambiguous typed video request without treating quotations as orders', () => {
    expect(parseFinixChat({ ...request, instruction: 'crame un video de 12 segundos de un anime' }, 0).companionLocalVideo).toBe(true)
    for (const instruction of ['No crame un video', 'Corrige la frase «crame un video»', 'Crame un video, pero no lo generes todavía', 'Crame un video con HeyGen']) {
      expect(parseFinixChat({ ...request, instruction }, 0).companionLocalVideo).toBeUndefined()
    }
  })
  it('exposes only native video and status for that task, never shell or cloud', () => {
    const registry = ['read', 'bash', 'mcp__heygen__generate_video', 'local_video_generation', 'local_video_status']
    expect(companionAvailableTools(registry, true).allow).toEqual(['tool_search', 'local_video_status', 'local_video_generation'])
    expect(companionAvailableTools(registry).allow).toEqual(['tool_search', 'read'])
    expect(companionAvailableTools([], true).allow).toEqual(['tool_search'])
  })
})

it('routes the actual natural native 15-second conversation through the companion video lane, not read-only chat',()=>{
  const instruction='Haz una sola toma continua de 15 segundos en video, con una conversación entre Elena y Tomás en el faro.'
  const base={ sessionId:'session-test',instruction }
  expect(parseFinixChat(base,0).companionLocalVideo).toBe(true)
  for(const text of ['Explica cómo hacer una sola toma continua de 15 segundos','No hagas una sola toma continua de 15 segundos','Haz una sola toma continua de 15 segundos con HeyGen','Haz una sola toma continua de 15 segundos pero no la generes todavía'])expect(parseFinixChat({ ...base,instruction:text },0).companionLocalVideo).toBeUndefined()
  expect(companionAvailableTools(['local_h3_reference_read','local_video_generation','pwsh','bash','mcp__heygen__generate_video'],true).allow).toEqual(['tool_search','local_h3_reference_read','local_video_generation'])
})
