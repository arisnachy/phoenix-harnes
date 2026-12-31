import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@phoenix-ai/dsh-agent-loop-testkit'
import SubagentRuntime from '@phoenix-ai/dsh-subagent'
import { defineContentToolFixture, defineTool } from '@phoenix-ai/dsh-tools'
import { runAmplifier } from '../../../core/tool-living/src/amplifier.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { createForegroundPriority, createProactivityExecutor, retryFailedProactivityTasks } from '../../../hardness/adapters/src/proactivity-runtime.ts'
import { MemoryProactivityStore, ProactivityEngine } from '../../../hardness/adapters/src/proactivity-engine.ts'
import * as spawn from '../src/index.ts'

describe('standalone proactivity through the real in-process spawn and AgentLoop', () => {
  it('starts with no chat, executes the permitted tool, refuses a private tool and releases its coordinator', async () => {
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(spawn, { providerName: 'spawn', worktreeIsolation: false })
    const adapter = new MockAdapter([
      toolCallResponse('safe0', 'system_environment_inspect', {}),
      toolCallResponse('denied0', 'session_search', {}),
      textResponse('Local resource evidence obtained.'),
    ])
    ctx.llm.registerAdapter(['phoenix-local'], adapter)
    const safe = vi.fn(async () => [{ type: 'text' as const, text: 'Fixture: CPU available' }])
    const forbidden = vi.fn(async () => [{ type: 'text' as const, text: 'private fixture' }])
    ctx.tools.register(defineContentToolFixture({
      name: 'system_environment_inspect', description: 'Aggregate environment fixture', parameters: {}, execute: safe,
    }))
    ctx.tools.register(defineContentToolFixture({
      name: 'session_search', description: 'Private session fixture', parameters: {}, execute: forbidden,
    }))
    expect(ctx.agents.roots()).toHaveLength(0)
    const runtime = createProactivityExecutor(ctx.agents, ctx.subagents, {
      pollMs: 1000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000,
      foregroundPriority: createForegroundPriority(ctx, ctx.agents),
    })
    const engine = new ProactivityEngine(new MemoryProactivityStore(), runtime)
    const now = new Date()
    const task = await engine.create({
      title: 'Review', instruction: 'Review local resources', runAt: now.toISOString(),
      createdBy: 'user', delivery: 'work', executionPolicy: 'companion-local',
      recurrence: { kind: 'interval', everyMs: 300_000 },
    })
    await engine.runDue(now)
    expect(safe).toHaveBeenCalledOnce()
    expect(forbidden).not.toHaveBeenCalled()
    expect(adapter.requests[0]?.tools?.map(tool => tool.name)).toContain('system_environment_inspect')
    expect(adapter.requests[0]?.tools?.map(tool => tool.name)).not.toContain('session_search')
    const result = (await engine.get(task.id))?.history.at(-1)
    expect(result?.status).toBe('completed')
    expect(result?.summary).toContain('system_environment_inspect: completed')
    expect(result?.summary).toContain('session_search: failed')
    expect(result?.summary).toContain('Local resource evidence obtained.')
    expect(ctx.agents.list()).toHaveLength(0)
  }, 6000)

  it('can prepare and actually test a bounded numerical recipe offline, without promoting it or accessing private files', async () => {
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(spawn, { providerName: 'spawn', worktreeIsolation: false })
    const program = { inputs: ['quantity', 'price'], steps: [{ id: 'subtotal', dependsOn: [], output: 'amount',
      expression: { op: 'mul', args: [{ var: 'quantity' }, { var: 'price' }] } }] }
    const fixtures = [{ inputs: { quantity: 2, price: 7 }, expected: { amount: 14 } },
      { inputs: { quantity: 0, price: 9 }, expected: { amount: 0 } }, { inputs: { quantity: 3, price: 125 }, expected: { amount: 375 } }]
    const payload = JSON.stringify({ program, fixtures })
    const adapter = new MockAdapter([
      toolCallResponse('verified', 'phoenix_amplifier', { operation: 'recipe-test', input_json: payload }),
      toolCallResponse('denied-save', 'phoenix_recipe', {}),
      toolCallResponse('denied-read', 'read', {}),
      textResponse('Candidate is ready for review, not saved.'),
    ])
    ctx.llm.registerAdapter(['phoenix-local'], adapter)
    // Register the actual deterministic verifier implementation through real ToolRuntime.
    const evaluate = vi.fn((operation: string, input: string) => JSON.stringify(runAmplifier(operation, input)))
    ctx.tools.register(defineTool({ name:'phoenix_amplifier', description:'Pure verifier',
      parameters:{ operation:{ type:'string',required:true },input_json:{ type:'string',required:true } },
      output:{ schema:{ type:'string' },render:(_args,value)=>[{ type:'text',text:value }] },
      execute(args){return Promise.resolve(evaluate(args.operation,args.input_json))},
    }))
    const forbidden = vi.fn(async () => [{ type: 'text' as const, text: 'outside scope' }])
    for (const name of ['phoenix_recipe','read']) ctx.tools.register(defineContentToolFixture({ name, description:'Forbidden fixture', parameters:{}, execute:forbidden }))
    const runtime=createProactivityExecutor(ctx.agents,ctx.subagents,{ pollMs:1000,privateWorkProvider:'spawn',privateWorkResultChars:2000,
      foregroundPriority:createForegroundPriority(ctx,ctx.agents) })
    const engine=new ProactivityEngine(new MemoryProactivityStore(),runtime)
    const now=new Date()
    const task=await engine.create({ title:'Prepare a tool',instruction:'Prepare and test a synthetic subtotal recipe, not save it.',
      runAt:now.toISOString(),createdBy:'user',delivery:'work',executionPolicy:'companion-local',recurrence:{ kind:'interval',everyMs:300_000 } })
    await engine.runDue(now)
    expect(evaluate).toHaveBeenCalledOnce()
    expect(forbidden).not.toHaveBeenCalled()
    expect(adapter.requests[0]?.tools?.map(tool=>tool.name)).toContain('phoenix_amplifier')
    expect(adapter.requests[0]?.tools?.map(tool=>tool.name)).not.toContain('phoenix_recipe')
    const result=(await engine.get(task.id))?.history.at(-1)
    expect(result?.status).toBe('completed')
    expect(result?.summary).toContain('3/3 casos suministrados aprobados')
    expect(result?.summary).toContain('sin validación independiente ni guardado')
    expect(result?.summary).not.toContain('quantity')
    expect(result?.summary).not.toContain('375')
    expect(ctx.agents.list()).toHaveLength(0)
  },6000)

  it('cancels a real stalled child at its cycle deadline without blocking the next task', async () => {
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(spawn, { providerName: 'spawn', worktreeIsolation: false })
    const adapter = new MockAdapter(['hang', textResponse('Second task finished.'), textResponse('Recovered task finished.')])
    ctx.llm.registerAdapter(['phoenix-local'], adapter)
    const runtime = createProactivityExecutor(ctx.agents, ctx.subagents, {
      pollMs: 1000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000, companionCycleMaxMs: 180,
      foregroundPriority: createForegroundPriority(ctx, ctx.agents),
    })
    const store = new MemoryProactivityStore()
    const engine = new ProactivityEngine(store, runtime)
    const now = new Date()
    const task = await engine.create({
      title: 'Stalled review', instruction: 'Review system resources', runAt: now.toISOString(),
      createdBy: 'user', delivery: 'work', executionPolicy: 'companion-local',
      recurrence: { kind: 'interval', everyMs: 300_000 },
    })
    const second = await engine.create({
      title: 'Next review', instruction: 'Review capabilities', runAt: now.toISOString(),
      createdBy: 'user', delivery: 'work', executionPolicy: 'companion-local',
      recurrence: { kind: 'interval', everyMs: 300_000 },
    })
    await engine.runDue(now)
    expect(adapter.requests[0]?.signal?.aborted).toBe(true)
    expect((await engine.get(second.id))?.history.at(-1)).toMatchObject({ status: 'completed' })
    const failed = (await engine.get(task.id))?.history.at(-1)
    expect(failed).toMatchObject({ status: 'failed' });expect(failed?.error).toContain('cycle deadline')
    expect(ctx.agents.list()).toHaveLength(0)
    const restarted = new ProactivityEngine(store, runtime)
    const finished = Date.parse(failed?.finishedAt ?? '')
    expect(await retryFailedProactivityTasks(restarted, new Date(finished + 59_000))).toBe(0)
    const retryAt = new Date(finished + 61_000)
    expect(await retryFailedProactivityTasks(restarted, retryAt)).toBe(1)
    await restarted.runDue(retryAt)
    expect((await restarted.get(task.id))?.history).toMatchObject([
      { status: 'failed', scheduledFor: task.nextRunAt },
      { status: 'completed', scheduledFor: task.nextRunAt },
    ])
    expect(adapter.requests).toHaveLength(3)
    expect(ctx.agents.list()).toHaveLength(0)
  }, 6000)})
