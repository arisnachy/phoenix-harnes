import { expect, it } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import type { HostConnectionHandle } from '@phoenix-ai/dsh-client-connection'
import { MemoryProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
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
