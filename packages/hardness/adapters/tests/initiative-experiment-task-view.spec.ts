import { expect, it } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import type { HostConnectionHandle } from '@phoenix-ai/dsh-client-connection'
import { FINIX_DISCOVERY_TITLE, FINIX_DISCOVERY_SCOPE, MemoryProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
import { installProactivityRuntime } from '../src/proactivity-runtime.ts'

it('projects the current experiment into the actual task RPC without editable controls or hidden scope', async () => {
  const now = new Date()
  const future = new Date(now.getTime() + 3600_000).toISOString()
  const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({
    summary: 'Propuesta por evaluar: Compare inventory', experiment: { kind: 'proposal', title: 'Compare inventory', next: 'Check the next synthetic inventory fixture.' },
  }) })
  const goal = await engine.create({ title: 'Evolution', instruction: 'Review synthetic inventory.', targetAgentId: 'qa-owner',
    createdBy: 'user', delivery: 'work', executionPolicy: 'companion-local', companionInitiative: true,
    companionInitiativeName: 'Evolution', runAt: now.toISOString(), recurrence: { kind: 'interval', everyMs: 300_000 }, catchUp: 'latest' })
  const regular = await engine.create({ title: 'Ordinary task', instruction: 'Read public notes', createdBy: 'user', runAt: future })
  const video = await engine.create({ title: 'Video QA', instruction: 'Prepare a synthetic video', createdBy: 'user',
    runAt: future, executionPolicy: 'companion-local', companionLocalVideo: true, targetAgentId: 'qa-owner', delivery: 'work' })
  const concealed = await engine.create({ title: 'Surprise not revealed', instruction: 'Private synthetic surprise', createdBy: 'user', runAt: future, visibility: 'surprise' })
  await engine.runDue(now)
  const ctx = new Context()
  let handle: ((endpoint: string, input: unknown) => Promise<unknown>) | undefined
  ctx.provide('connection', { rpc: { handle: (_channel: string, callback: typeof handle) => {
    handle = callback
    return async () => {}
  } } } as unknown as HostConnectionHandle)
  const stop = installProactivityRuntime(ctx, engine, 60_000)
  try {
    const list = async () => {
      const result = await handle?.('list', {}) as { ok: boolean; value: { id: string; [key: string]: unknown }[] }
      expect(result.ok).toBe(true)
      return result.value
    }
    const first = await list()
    const viewed = first.find(row => row.id === goal.id)
    expect(viewed).toMatchObject({ initiative: true, nextExperiment: { title: 'Compare inventory',
      next: 'Check the next synthetic inventory fixture.', state: 'pending', attempts: 0 } })
    expect(viewed).not.toHaveProperty('editable')
    expect(viewed).not.toHaveProperty('instruction')
    expect(viewed).not.toHaveProperty('targetAgentId')
    expect(viewed?.nextExperiment).not.toHaveProperty('id')
    expect(viewed?.nextExperiment).not.toHaveProperty('revision')
    expect(first.find(row => row.id === regular.id)).toMatchObject({ editable: true })
    expect(first.find(row => row.id === video.id)).not.toHaveProperty('editable')
    expect(first.find(row => row.id === concealed.id)).toBeUndefined()
    await engine.pause(goal.id)
    expect((await list()).find(row => row.id === goal.id)).toMatchObject({ status: 'paused', initiative: true, nextExperiment: { state: 'pending' } })
    await engine.steerInitiative(goal.id, 'qa-owner', 'Change the next experiment within approved scope.')
    const stale = (await list()).find(row => row.id === goal.id)
    expect(stale).toMatchObject({ initiative: true, status: 'paused' })
    expect(stale).not.toHaveProperty('nextExperiment')
    await engine.cancel(goal.id)
    expect((await list()).find(row => row.id === goal.id)).not.toHaveProperty('nextExperiment')
  } finally { stop() }
})

it('task RPC projects only bounded resident aggregate history and no arbitrary fields', async () => {
  const now = new Date()
  const summary = JSON.stringify({ identity: 'finix', tools: 802, capabilities: 955, degraded: 0,
    failed: 0, repeated: 0, due: 0, running: 0, memory: 'normal', next: 'observe', unknownPrivateField: 'DO_NOT_EXPORT' })
  const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({ summary }) })
  const resident = await engine.create({ title: 'Resident QA', instruction: 'Synthetic', runAt: now.toISOString(),
    createdBy: 'system', delivery: 'work', executionPolicy: 'companion-resident', recurrence: { kind: 'interval', everyMs: 1800000 } })
  await engine.runDue(now)
  const ctx = new Context()
  let handle: ((endpoint: string, input: unknown) => Promise<unknown>) | undefined
  ctx.provide('connection', { rpc: { handle: (_channel: string, callback: typeof handle) => {
    handle = callback
    return async () => {}
  } } } as unknown as HostConnectionHandle)
  const stop = installProactivityRuntime(ctx, engine, 60_000)
  try {
    const response = await handle?.('list', {}) as { ok: boolean; value: { id: string; recentHistory: { summary?: string }[] }[] }
    expect(response.ok).toBe(true)
    const row = response.value.find(item => item.id === resident.id)
    expect(row?.recentHistory[0]?.summary).toContain('"tools":802')
    expect(JSON.stringify(row)).not.toContain('DO_NOT_EXPORT')
    expect(JSON.stringify(row)).not.toContain('unknownPrivateField')
  } finally { stop(); await ctx.fiber.dispose() }
})
it('exposes autonomous origin only on a valid visible standing discovery task', async () => {
  const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
  const now = new Date(Date.now() + 600_000).toISOString()
  const task = await engine.create({ title: FINIX_DISCOVERY_TITLE, instruction: FINIX_DISCOVERY_SCOPE, targetAgentId: 'qa-owner',
    createdBy: 'user', delivery: 'work', executionPolicy: 'companion-local', companionInitiative: true,
    companionDiscovery: true, runAt: now, recurrence: { kind: 'interval', everyMs: 900_000 }, catchUp: 'latest' })
  const ctx = new Context()
  let handle: ((endpoint: string, input: unknown) => Promise<unknown>) | undefined
  ctx.provide('connection', { rpc: { handle: (_channel: string, callback: typeof handle) => {
    handle = callback
    return async () => {}
  } } } as unknown as HostConnectionHandle)
  const stop = installProactivityRuntime(ctx, engine, 60_000)
  try {
    const result = await handle?.('list', {}) as { ok: boolean; value: Record<string, unknown>[] }
    expect(result.ok).toBe(true)
    const visible = result.value.find(row => row.id === task.id)
    expect(visible).toMatchObject({ initiative: true, discovery: true })
    expect(visible).not.toHaveProperty('targetAgentId')
    expect(visible).not.toHaveProperty('instruction')
    expect(visible).not.toHaveProperty('editable')
  } finally { stop() }
})
