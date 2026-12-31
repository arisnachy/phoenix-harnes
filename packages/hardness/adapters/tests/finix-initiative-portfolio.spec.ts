import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { JsonProactivityStore, MemoryProactivityStore, ProactivityEngine, type CreateProactivityTaskInput } from '../src/proactivity-engine.ts'
import { parseScheduledTaskCreation } from '../src/proactivity-rpc-input.ts'
import { createFinixAutonomyTool, installFinixAutonomyApproval } from '../src/finix-autonomy-tool.ts'
import { Context } from '@phoenix-ai/cordis'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ApprovalService, { type ApprovalOutcome, type ApprovalRequest } from '@phoenix-ai/dsh-user-approval'
import { CallId } from '@phoenix-ai/dsh-llm'
import type { Agent } from '@phoenix-ai/dsh-agent'

const now = new Date('2026-12-31T17:00:00.000Z')
const base = {
  title: 'Finix initiative', instruction: 'Review local files workflow.',
  createdBy: 'user', delivery: 'work', executionPolicy: 'companion-local', companionInitiative: true,
  targetAgentId: 'owner-chat', runAt: now.toISOString(),
  recurrence: { kind: 'interval', everyMs: 600_000 }, catchUp: 'latest',
} satisfies CreateProactivityTaskInput
const noWork = { execute: async () => ({}) }
const named = (name: string, goal = 'Review ' + name, owner = 'owner-chat') => ({
  ...base, title: name, instruction: goal, targetAgentId: owner, companionInitiativeName: name,
}) as CreateProactivityTaskInput

describe('persistent named Finix initiative portfolio', () => {
  it('preserves legacy singleton while separately named work survives a real JSON ledger restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'finix-portfolio-'))
    try {
      const path = join(dir, 'ledger.json')
      const engine = new ProactivityEngine(new JsonProactivityStore(path), noWork)
      const legacy = await engine.create(base)
      const one = await engine.create(named('Herramientas'))
      const two = await engine.create(named('Investigacion'))
      const restored = new ProactivityEngine(new JsonProactivityStore(path), noWork)
      expect((await restored.get(legacy.id))?.initiative).toEqual({ revision: 0, guidance: [] })
      expect((await restored.get(one.id))?.initiative).toMatchObject({ name: 'Herramientas', revision: 0 })
      expect((await restored.get(two.id))?.initiative).toMatchObject({ name: 'Investigacion', revision: 0 })
      expect((await restored.create(named('Herramientas'))).id).toBe(one.id)
      await expect(restored.create(named('Herramientas', 'Different goal'))).rejects.toThrow()
      await expect(restored.create({ ...base, instruction: 'Different legacy goal' })).rejects.toThrow()
      expect(await restored.list()).toHaveLength(3)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it('admits at most four active initiatives across owners and frees one slot only when terminated', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), noWork)
    const first = await engine.create(named('First'))
    await engine.create(named('Second'))
    await engine.create(named('Third', 'Other task', 'another-chat'))
    await engine.create(named('Fourth'))
    await engine.pause(first.id)
    await expect(engine.create(named('Fifth'))).rejects.toThrow()
    await engine.cancel(first.id)
    await expect(engine.create(named('Fifth'))).resolves.toMatchObject({ status: 'scheduled' })
    expect((await engine.list()).filter(task => task.status === 'scheduled')).toHaveLength(4)
  })

  it('rejects blank, control-character and oversized names or any attempt to add one without initiative scope', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), noWork)
    for (const name of ['', 'bad\nname', 'X'.repeat(81)]) {
      await expect(engine.create(named(name))).rejects.toThrow()
    }
    const injected = { ...named('Injected') }
    delete injected.companionInitiative
    await expect(engine.create(injected)).rejects.toThrow()
    expect(() => parseScheduledTaskCreation({ title: 'QA', instruction: 'QA', runAt: now.toISOString(),
      companionInitiativeName: 'Injected' }, now.getTime())).toThrow('unsupported scheduled task field')
    expect(await engine.list()).toHaveLength(0)
  })
})

describe('owner-scoped initiative tool', () => {
  it('lists only the current conversation, and requires the exact mission ID for ambiguous control', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), noWork)
    const tool = createFinixAutonomyTool(engine)
    const exec = (id: string) => ({ agent: { id } }) as never
    const one = await engine.create(named('First'))
    const two = await engine.create(named('Second'))
    const foreign = await engine.create(named('Private', 'Private scope', 'another-chat'))
    const listing = await tool.execute({ operation: 'list' }, exec('owner-chat'))
    expect(listing).toMatchObject({ initiatives: [{ id: one.id, name: 'First' }, { id: two.id, name: 'Second' }] })
    expect(JSON.stringify(listing)).not.toContain(foreign.id)
    await expect(tool.execute({ operation: 'pause' }, exec('owner-chat'))).rejects.toThrow()
    await expect(tool.execute({ operation: 'status', initiativeId: foreign.id }, exec('owner-chat'))).rejects.toThrow()
    await expect(tool.execute({ operation: 'pause', initiativeId: foreign.id }, exec('owner-chat'))).rejects.toThrow()
    await tool.execute({ operation: 'steer', initiativeId: two.id, guidance: 'Review new file operations' }, exec('owner-chat'))
    await tool.execute({ operation: 'pause', initiativeId: two.id }, exec('owner-chat'))
    expect(await engine.get(two.id)).toMatchObject({ status: 'paused', initiative: { revision: 1 } })
    expect(await engine.get(one.id)).toMatchObject({ status: 'scheduled', initiative: { revision: 0 } })
    expect(await engine.get(foreign.id)).toMatchObject({ status: 'scheduled', initiative: { revision: 0 } })
    await tool.execute({ operation: 'resume', initiativeId: two.id }, exec('owner-chat'))
    await tool.execute({ operation: 'cancel', initiativeId: two.id }, exec('owner-chat'))
    expect(await engine.get(two.id)).toMatchObject({ status: 'cancelled' })
  })

  it('starts two separately named objectives through the native tool without changing provider or draft scope', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), noWork)
    const tool = createFinixAutonomyTool(engine)
    const exec = { agent: { id: 'owner-chat' } } as never
    await tool.execute({ operation: 'start', name: 'Hardware', goal: 'Review aggregate health', everyMinutes: 10 }, exec)
    await tool.execute({ operation: 'start', name: 'Ideas', goal: 'Review local creative opportunities', drafts: true }, exec)
    expect(await engine.list()).toMatchObject([
      { title: 'Hardware', instruction: 'Review aggregate health', executionPolicy: 'companion-local', initiative: { name: 'Hardware' } },
      { title: 'Ideas', instruction: 'Review local creative opportunities', executionPolicy: 'companion-local', initiative: { name: 'Ideas', draftsAllowed: true } },
    ])
    expect((await engine.list())[0]?.initiative?.draftsAllowed).toBeUndefined()
  })
})

it('requires a separate visible approval for each exact named initiative, and rejects without creating it', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(ApprovalService)
    const engine = new ProactivityEngine(new MemoryProactivityStore(), noWork)
    ctx.tools.register(createFinixAutonomyTool(engine))
    installFinixAutonomyApproval(ctx)
    const agent = { id: 'owner-chat', session: { events: [{ type: 'turn/start' }], append: () => ({}) } } as unknown as Agent
    const approvals: ApprovalRequest[] = []
    let decision: ApprovalOutcome = 'allowed-once'
    ctx.on('approval/request', (request) => { approvals.push(request); return Promise.resolve(decision) })
    const start = (id: string, name: string, goal: string) => ctx.tools.execute({ name: 'phoenix_finix_autonomy',
      callId: CallId(id), arguments: { operation: 'start', name, goal, everyMinutes: 15 }, agent, signal: new AbortController().signal })
    expect((await start('qa-first', 'Hardware', 'Review aggregate health')).isError).toBe(false)
    decision = 'rejected'
    expect((await start('qa-second', 'Research', 'Plan evidence review')).isError).toBe(true)
    expect(approvals).toHaveLength(2)
    expect(approvals[0]?.reason).toContain('Nombre: Hardware')
    expect(approvals[0]?.reason).toContain('Objetivo: Review aggregate health')
    expect(approvals[1]?.reason).toContain('Nombre: Research')
    expect(await engine.list()).toMatchObject([{ initiative: { name: 'Hardware' }, targetAgentId: 'owner-chat' }])
  } finally { await ctx.fiber.dispose() }
})

it('runs four due initiatives sequentially, keeping exactly one background execution in flight', async () => {
  let active = 0, peak = 0
  const order: string[] = []
  const engine = new ProactivityEngine(new MemoryProactivityStore(), {
    execute: async ({ task }) => {
      active++
      peak = Math.max(active, peak)
      order.push(task.title)
      await Promise.resolve()
      active--
      return { summary: 'NO_MATERIAL_UPDATE' }
    },
  })
  for (const name of ['A', 'B', 'C', 'D']) await engine.create(named(name))
  await Promise.all([engine.runDue(now), engine.runDue(now)])
  expect(peak).toBe(1)
  expect(order).toEqual(['A', 'B', 'C', 'D'])
  expect((await engine.list()).every(task => task.history.length === 1)).toBe(true)
})
