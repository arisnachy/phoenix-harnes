import { mkdtemp, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ApprovalService, { type ApprovalOutcome, type ApprovalRequest } from '@phoenix-ai/dsh-user-approval'
import { CallId, createToolResultMessage } from '@phoenix-ai/dsh-llm'
import type { Agent } from '@phoenix-ai/dsh-agent'
import { JsonProactivityStore, MemoryProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
import { createProactivityExecutor, retryFailedProactivityTasks } from '../src/proactivity-runtime.ts'
import { createFinixAutonomyTool, installFinixAutonomyApproval } from '../src/finix-autonomy-tool.ts'

const noWork = { execute: async () => ({}) }
const owner = (id: string, origin = 'user') => ({
  agent: { id, session: { header: { origin } } },
}) as never
const start = { operation: 'start-discovery', everyMinutes: 15 } as const

describe('Finix self-directed discovery', () => {
  it('authorizes exploration without specifying a mission, and rejection creates nothing', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(ApprovalService)
      const engine = new ProactivityEngine(new MemoryProactivityStore(), noWork)
      ctx.tools.register(createFinixAutonomyTool(engine))
      installFinixAutonomyApproval(ctx)
      const agent = { id: 'owner-chat', session: { header: { origin: 'user' },
        events: [{ type: 'turn/start' }], append: () => ({}) } } as unknown as Agent
      const approvals: ApprovalRequest[] = []
      let decision: ApprovalOutcome = 'rejected'
      ctx.on('approval/request', (request) => { approvals.push(request); return Promise.resolve(decision) })
      const run = (id: string) => ctx.tools.execute({ name: 'phoenix_finix_autonomy',
        callId: CallId(id), arguments: start, agent, signal: new AbortController().signal })
      expect((await run('deny-discovery')).isError).toBe(true)
      expect(await engine.list()).toHaveLength(0)
      expect(approvals).toHaveLength(1)
      expect(approvals[0]?.reason).toContain('objetivos los elige Fénix')
      decision = 'allowed-once'
      expect((await run('allow-discovery')).isError).toBe(false)
      expect(await engine.list()).toMatchObject([{ targetAgentId: 'owner-chat',
        executionPolicy: 'companion-local', initiative: { discovery: true } }])
    } finally { await ctx.fiber.dispose() }
  })

  it('persists independent exploration after reopen and replays the same authorization once', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'finix-discovery-'))
    const path = join(dir, 'ledger.json')
    try {
      const engine = new ProactivityEngine(new JsonProactivityStore(path), noWork)
      const tool = createFinixAutonomyTool(engine)
      const first = await tool.execute(start as never, owner('owner-chat'))
      expect(first).toMatchObject({ discovery: true, queued: true })
      const stored = (await engine.list())[0]!
      expect(stored.initiative).toMatchObject({ discovery: true, revision: 0 })
      expect(stored.initiative?.nextExperiment).toBeUndefined()
      const reopened = new ProactivityEngine(new JsonProactivityStore(path), noWork)
      const second = await createFinixAutonomyTool(reopened).execute(start as never, owner('owner-chat'))
      expect(second).toMatchObject({ id: stored.id, discovery: true })
      expect(await reopened.list()).toHaveLength(1)
      expect(await createFinixAutonomyTool(reopened).execute({ operation: 'list' }, owner('other-chat')))
        .toMatchObject({ initiatives: [] })
      expect(await createFinixAutonomyTool(reopened).execute({ operation: 'list' }, owner('owner-chat')))
        .toMatchObject({ initiatives: [{ id: stored.id, discovery: true, next_experiment: null }] })
    } finally {
      await unlink(path).catch(() => undefined)
      await rmdir(dir)
    }
  })

  it('does not allow a fixed mission or untrusted subagent to become the autonomous controller', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), noWork)
    const tool = createFinixAutonomyTool(engine)
    for (const bad of [{ ...start, goal: 'Choose this exact mission' },
      { ...start, name: 'Do this project' }, { ...start, everyMinutes: 1 }]) {
      await expect(tool.execute(bad as never, owner('owner-chat'))).rejects.toThrow()
    }
    await expect(tool.execute(start as never, owner('child', 'subagent'))).rejects.toThrow()
    await expect(engine.create({
      title: 'Fake discovery', instruction: 'Run an unrelated fixed mission', createdBy: 'user',
      runAt: new Date().toISOString(), recurrence: { kind: 'interval', everyMs: 600_000 },
      delivery: 'work', executionPolicy: 'companion-local', targetAgentId: 'owner-chat',
      companionInitiative: true, companionDiscovery: true,
    } as never)).rejects.toThrow()
    expect(await engine.list()).toHaveLength(0)
  })
  it('lets the scheduler choose a new mission from fresh aggregate evidence and carry its experiment across cycles', async () => {
    const parent = { id: 'discovery-coordinator', whenIdle: async () => {}, ctx: { tools: { schemas: () => [
      { name: 'system_runtime_inspect' }, { name: 'system_environment_inspect' }, { name: 'phoenix_amplifier' },
      { name: 'phoenix_evolution_analyze' }, { name: 'bash' }, { name: 'gmail_send' }, { name: 'read' },
    ] } } }
    const options: { prompt: { text: string }[]; toolFilter: { allow: string[] } }[] = []
    let response: unknown = { kind: 'proposal', title: 'Fixture consistency review',
      problem: 'Repeated synthetic mismatches suggest a useful test.',
      idea: 'Create a bounded comparison of sample expected values against a deterministic calculation.',
      next: 'Run a pure numeric recipe with three distinct synthetic fixtures.', basis: 'hypothesis' }
    let events: unknown[] = []
    const executor = createProactivityExecutor({
      get: () => undefined, roots: () => [], list: () => [],
      create: async () => ({ agent: parent, dispose: async () => {} }),
    } as never, {
      getProvider: () => ({ capabilities: { persona: true, toolFilter: true, outputSchema: true } }),
      start: async (_provider: string, args: typeof options[number]) => {
        options.push(args)
        return { result: Promise.resolve({ stopReason: 'completed', output: [], structured: response }),
          localAgent: { session: { events } }, dispose: async () => {} }
      },
    } as never, {
      pollMs: 1000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000,
      discoveryObservation: () => ({ tools: 800, capabilities: 950, degraded: 2, failed: 3, repeated: 2,
        due: 1, running: 1, memory: 'normal', privateText: 'PRIVATE_INPUT_MUST_NOT_REACH_DISCOVERY' }),
    } as never)
    const engine = new ProactivityEngine(new MemoryProactivityStore(), executor)
    const tool = createFinixAutonomyTool(engine)
    await tool.execute(start as never, owner('owner-chat'))
    const row = (await engine.list())[0]!
    const at = new Date(row.nextRunAt)
    await engine.runDue(at)
    expect(options[0]?.prompt[0]?.text).toContain('No predefined mission')
    expect(options[0]?.prompt[0]?.text).toContain('"degraded":2')
    expect(options[0]?.prompt[0]?.text).not.toContain('PRIVATE_INPUT_MUST_NOT_REACH_DISCOVERY')
    expect(options[0]?.prompt[0]?.text).not.toContain('Current user message')
    expect(options[0]?.prompt[0]?.text).toContain('The next experiment must be executable by you')
    expect(options[0]?.prompt[0]?.text).toContain('Spanish (Latin America)')
    expect(options[0]?.prompt[0]?.text).not.toContain('governed isolated Kira handoff')
    expect(options[0]).toMatchObject({ outputSchema: { required: ['kind', 'title', 'problem', 'idea', 'next', 'basis'] } })
    expect(options[0]?.toolFilter.allow).toEqual(['phoenix_amplifier', 'phoenix_evolution_analyze'])
    let actual = await engine.get(row.id)
    const mission = actual?.initiative?.nextExperiment
    expect(mission).toMatchObject({ title: 'Fixture consistency review', state: 'pending' })
    if (!mission) throw Error('missing autonomous experiment')
    response = { kind: 'review', id: mission.id, outcome: 'observed', evidenceTool: 'phoenix_amplifier',
      observation: 'Three synthetic deterministic cases completed; no production change was made.' }
    const callId = CallId('pure-local-test')
    events = [{ type: 'turn/start', data: { turn: 1 } },
      { type: 'tool/call', data: { name: 'phoenix_amplifier', callId } },
      { type: 'tool/result', data: { message: createToolResultMessage({ callId, isError: false,
        content: [{ type: 'text', text: JSON.stringify({ status: 'completed' }) }] }) } }]
    await engine.runDue(new Date(at.getTime() + 15 * 60_000))
    actual = await engine.get(row.id)
    expect(actual?.initiative?.nextExperiment).toMatchObject({ id: mission.id, state: 'observed' })
    expect(options[1]?.prompt[0]?.text).toContain(mission.id)
    expect(actual?.history.at(-1)?.summary).toContain('Fixture consistency review')
  })
  it('repairs a malformed proposal on the same scheduled occurrence without inventing success', async () => {
    const parent = { whenIdle: async () => {}, ctx: { tools: { schemas: () => [{ name: 'phoenix_amplifier' }] } } }
    const prompts: string[] = []
    const executor = createProactivityExecutor({
      get: () => undefined, roots: () => [], list: () => [],
      create: async () => ({ agent: parent, dispose: async () => {} }),
    } as never, {
      getProvider: () => ({ capabilities: { persona: true, toolFilter: true, outputSchema: true } }),
      start: async (_provider: string, args: { prompt: { text: string }[] }) => {
        prompts.push(args.prompt[0]!.text)
        const structured = { kind: 'proposal', title: 'Verificar redundancia de pruebas',
          problem: 'Las pruebas ficticias repiten verificaciones.',
          idea: prompts.length === 1 ? 'x'.repeat(701) : 'Comparar tres casos de prueba ficticios para elegir una verificación reutilizable.',
          next: 'Simular tres casos con una receta numérica pura.', basis: 'hypothesis' }
        return { result: Promise.resolve({ stopReason: 'completed', output: [], structured }),
          localAgent: { session: { events: [] } }, dispose: async () => {} }
      },
    } as never, {
      pollMs: 1000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000,
      discoveryObservation: () => ({ tools: 800, capabilities: 950, degraded: 0, failed: 0, repeated: 0, due: 0, running: 1, memory: 'normal' }),
    })
    const engine = new ProactivityEngine(new MemoryProactivityStore(), executor)
    await createFinixAutonomyTool(engine).execute(start as never, owner('owner-chat'))
    const created = (await engine.list())[0]!
    await engine.runDue(new Date(created.nextRunAt))
    const failed = (await engine.get(created.id))!
    expect(failed.history.at(-1)).toMatchObject({ status: 'failed', error: 'invalid initiative field: idea' })
    expect(failed.initiative?.nextExperiment).toBeUndefined()
    const retryAt = new Date(Date.parse(failed.history.at(-1)!.finishedAt) + 60_001)
    expect(await retryFailedProactivityTasks(engine, retryAt)).toBe(1)
    await engine.runDue(retryAt)
    const recovered = (await engine.get(created.id))!
    expect(prompts[1]).toContain('"repair":"invalid initiative field: idea"')
    expect(recovered.history.map(item => item.scheduledFor)).toEqual([created.nextRunAt, created.nextRunAt])
    expect(recovered.history.map(item => item.status)).toEqual(['failed', 'completed'])
    expect(recovered.initiative?.nextExperiment).toMatchObject({ state: 'pending', title: 'Verificar redundancia de pruebas' })
  })
})
