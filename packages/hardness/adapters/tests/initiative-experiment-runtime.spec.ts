import { describe, expect, it, vi } from 'vitest'
import { CallId, createToolResultMessage, type UserMessage } from '@phoenix-ai/dsh-llm'
import { createProactivityExecutor, deliverFinixInitiativeNotice } from '../src/proactivity-runtime.ts'
import { MemoryProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'

const now = new Date('2027-01-01T04:00:00.000Z')
const interval = 300_000
const proposal = { kind: 'proposal', title: 'Review local inventory', problem: 'Inventory needs a bounded check.',
  idea: 'Compare a synthetic fixture to the observed tool inventory.', next: 'Inspect approved aggregate runtime inventory.', basis: 'hypothesis' }
const taskRequest = { title: 'Finix', instruction: 'Review fictional local work.', createdBy: 'user' as const, delivery: 'work' as const,
  executionPolicy: 'companion-local' as const, companionInitiative: true as const, companionInitiativeName: 'Evolution',
  targetAgentId: 'owner-chat', runAt: now.toISOString(), recurrence: { kind: 'interval' as const, everyMs: interval } }

function fixture(withEvidence: boolean) {
  const parent = { id: 'background-owned', whenIdle: async () => {}, ctx: { tools: { schemas: () => [
    { name: 'system_runtime_inspect' }, { name: 'phoenix_amplifier' }, { name: 'bash' }, { name: 'gmail_send' },
  ] } } }
  let response: unknown = proposal
  let events: unknown[] = []
  const start = vi.fn(async (_provider: string, _options: unknown) => ({
    result: Promise.resolve({ stopReason: 'completed', output: [], structured: response }),
    localAgent: { session: { events } }, dispose: async () => {},
  }))
  const executor = createProactivityExecutor({ get: () => undefined, roots: () => [], list: () => [],
    create: async () => ({ agent: parent, dispose: async () => {} }) } as never,
  { getProvider: () => ({ capabilities: { persona: true, toolFilter: true, outputSchema: true } }), start } as never,
  { pollMs: 1000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000 })
  const engine = new ProactivityEngine(new MemoryProactivityStore(), executor)
  const review = (id: string) => {
    response = { kind: 'review', id, outcome: 'observed', evidenceTool: 'system_runtime_inspect', observation: 'Local tool inventory examined.' }
    const callId = CallId('test-observation')
    events = withEvidence ? [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'tool/call', data: { name: 'system_runtime_inspect', callId } },
      { type: 'tool/result', data: { message: createToolResultMessage({ callId, isError: false,
        content: [{ type: 'text', text: JSON.stringify({ status: 'completed' }) }] }) } },
    ] : []
  }
  return { engine, start, review }
}

describe('Finix experiment through the native background executor', () => {
  it('selects the review schema for the next cycle, scopes tools and delivers one observed notice', async () => {
    const f = fixture(true)
    const task = await f.engine.create({ ...taskRequest, companionInitiativeDrafts: true })
    await f.engine.runDue(now)
    const first = (await f.engine.get(task.id))?.initiative?.nextExperiment
    if (first === undefined) throw Error('missing experiment')
    const firstOptions = f.start.mock.calls[0]?.[1] as { outputSchema: { properties: Record<string, unknown> } }
    expect(firstOptions.outputSchema.properties).toHaveProperty('draft')
    f.review(first.id)
    await f.engine.runDue(new Date(now.getTime() + interval))
    const nextOptions = f.start.mock.calls[1]?.[1] as {
      outputSchema: { properties: Record<string, unknown> }
      toolFilter: { allow: string[] }
      prompt: { type: string; text: string }[]
    }
    expect(nextOptions.outputSchema.properties).toHaveProperty('outcome')
    expect(nextOptions.outputSchema.properties).not.toHaveProperty('draft')
    expect(nextOptions.prompt[0]?.text).toContain(first.id)
    expect(nextOptions.prompt[0]?.text).toContain('not new permission')
    expect(nextOptions.toolFilter.allow).not.toContain('bash')
    expect(nextOptions.toolFilter.allow).not.toContain('gmail_send')
    const after = await f.engine.get(task.id)
    expect(after?.initiative?.nextExperiment).toMatchObject({ id: first.id, state: 'observed', evidenceTool: 'system_runtime_inspect' })
    const latest = after?.history.at(-1)
    if (latest === undefined) throw Error('missing review')
    const pending: UserMessage[] = [], ownerEvents: unknown[] = []
    const owner = { status: 'idle', inbox: { nextTurn: pending, nextStep: [] }, session: { events: ownerEvents },
      followup: (message: UserMessage) => { pending.push(message) } }
    const agents = { get: (id: string) => id === 'owner-chat' ? owner : undefined, roots: () => [], list: () => [] }
    const config = { pollMs: 1000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000 }
    const at = new Date(latest.finishedAt)
    await deliverFinixInitiativeNotice(f.engine, agents as never, config, at)
    expect(pending).toHaveLength(1)
    expect(pending[0]?.content).toEqual([{ type: 'text', text: latest.summary + '\nIniciativa: Evolution' }])
    pending.length = 0
    ownerEvents.push({ type:'assistant/message', data:{ message:{ source:{ provider:'phoenix-host', model:'finix-initiative' },
      content:[{ type:'text', text:latest.summary + '\nIniciativa: Evolution' }] } } })
    await deliverFinixInitiativeNotice(f.engine, agents as never, config, at)
    expect(pending).toHaveLength(0)
    expect((await f.engine.get(task.id))?.initiative?.deliveredNoticeId).toBe(latest.idempotencyKey)
  })

  it('does not mark a model-declared observation without a current successful tool receipt', async () => {
    const f = fixture(false)
    const task = await f.engine.create(taskRequest)
    await f.engine.runDue(now)
    const first = (await f.engine.get(task.id))?.initiative?.nextExperiment
    if (first === undefined) throw Error('missing experiment')
    f.review(first.id)
    await f.engine.runDue(new Date(now.getTime() + interval))
    const after = await f.engine.get(task.id)
    expect(after?.initiative?.nextExperiment).toMatchObject({ id: first.id, state: 'pending', attempts: 1 })
    expect(after?.history.at(-1)?.summary).toBe('NO_MATERIAL_UPDATE')
  })
})
