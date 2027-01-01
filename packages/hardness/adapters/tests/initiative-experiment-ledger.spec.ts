import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { JsonProactivityStore, MemoryProactivityStore, ProactivityEngine, type ProactivityExecution, type ProactivityExecutionResult } from '../src/proactivity-engine.ts'
import { createFinixAutonomyTool } from '../src/finix-autonomy-tool.ts'
import { verifiedInitiativeExperimentReview } from '../src/initiative-experiment.ts'
import { NO_MATERIAL_UPDATE } from '../src/initiative-proposal.ts'
import { retryFailedProactivityTasks } from '../src/proactivity-retry.ts'

const now = new Date('2027-01-01T04:00:00.000Z')
const interval = 300_000
const request = { title: 'QA ficticia', instruction: 'Observe synthetic local inventory.', createdBy: 'user' as const,
  delivery: 'work' as const, executionPolicy: 'companion-local' as const, companionInitiative: true as const,
  companionInitiativeName: 'Evolution', targetAgentId: 'owner-chat', runAt: now.toISOString(),
  recurrence: { kind: 'interval' as const, everyMs: interval }, catchUp: 'latest' as const }
const proposal = { kind: 'proposal' as const, title: 'Revisar inventario ficticio', next: 'Comparar un inventario local autorizado con la observación anterior.' }
const proposed: ProactivityExecutionResult = { summary: 'Propuesta por evaluar: Revisar inventario ficticio\nPróxima prueba: Comparar observaciones.', experiment: proposal }
const noChange: ProactivityExecutionResult = { summary: NO_MATERIAL_UPDATE }

function cycle(i: number): Date { return new Date(now.getTime() + i * interval) }

describe('durable experiment in the existing Finix initiative ledger', () => {
  it('preserves a pending experiment through cold load and gives the next cycle its exact identity', async () => {
    const store = new MemoryProactivityStore()
    const engine = new ProactivityEngine(store, { execute: async () => proposed })
    const task = await engine.create(request)
    await engine.runDue(now)
    const persisted = (await engine.get(task.id))?.initiative?.nextExperiment
    expect(persisted).toMatchObject({ state: 'pending', attempts: 0, title: proposal.title, next: proposal.next })
    if (persisted === undefined) throw Error('no experiment')
    const cold = new ProactivityEngine(store, { execute: async (input: ProactivityExecution) => {
      expect(input.task.initiative?.nextExperiment).toEqual(persisted)
      return { ...noChange, experiment: { kind: 'review', id: persisted.id, outcome: 'observed',
        evidenceTool: 'system_runtime_inspect', observation: 'Inventario ficticio comprobado.' } }
    } })
    await cold.runDue(cycle(1))
    const done = await cold.get(task.id)
    expect(done?.initiative?.nextExperiment).toMatchObject({ id: persisted.id, state: 'observed', attempts: 1 })
    expect(done?.history.at(-1)?.summary).toContain('Experimento observado:')
    expect(done?.status).toBe('scheduled')
    const tool = createFinixAutonomyTool(cold)
    const list = await tool.execute({ operation: 'list' }, { agent: { id: 'owner-chat' } } as never)
    expect(list).toMatchObject({ initiatives: [{ next_experiment: { id: persisted.id, state: 'observed' } }] })
    expect(await tool.execute({ operation: 'list' }, { agent: { id: 'foreign-chat' } } as never)).toMatchObject({ initiatives: [] })
    const latest = done?.history.at(-1)
    if (latest === undefined) throw Error('missing occurrence')
    await cold.recordInitiativeNotice(task.id, 'foreign-chat', latest.idempotencyKey)
    expect((await cold.get(task.id))?.initiative?.deliveredNoticeId).toBeUndefined()
    await cold.recordInitiativeNotice(task.id, 'owner-chat', latest.idempotencyKey)
    expect((await cold.get(task.id))?.initiative?.deliveredNoticeId).toBe(latest.idempotencyKey)
  })

  it('round-trips the pending experiment through a real isolated JSON ledger', async () => {
    const tmp = resolve(tmpdir())
    const dir = await mkdtemp(join(tmp, 'finix-experiment-ledger-'))
    try {
      const path = join(dir, 'ledger.json')
      const engine = new ProactivityEngine(new JsonProactivityStore(path), { execute: async () => proposed })
      const task = await engine.create(request)
      await engine.runDue(now)
      const original = (await engine.get(task.id))?.initiative?.nextExperiment
      expect(original).toBeDefined()
      const cold = new ProactivityEngine(new JsonProactivityStore(path), { execute: async () => noChange })
      expect((await cold.get(task.id))?.initiative?.nextExperiment).toEqual(original)
      await cold.runDue(cycle(1))
      const again = new ProactivityEngine(new JsonProactivityStore(path), { execute: async () => noChange })
      expect((await again.get(task.id))?.initiative?.nextExperiment).toMatchObject({ id: original?.id, state: 'pending', attempts: 1 })
    } finally {
      if (resolve(dir).startsWith(tmp + sep) && basename(dir).startsWith('finix-experiment-ledger-')) await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps a complete verified observation in durable history while the task record remains downgrade-safe', async () => {
    const tmp = resolve(tmpdir())
    const dir = await mkdtemp(join(tmp, 'finix-experiment-ledger-'))
    try {
      const path = join(dir, 'ledger.json')
      const engine = new ProactivityEngine(new JsonProactivityStore(path), { execute: async () => proposed })
      const task = await engine.create(request)
      await engine.runDue(now)
      const pending = (await engine.get(task.id))?.initiative?.nextExperiment
      if (pending === undefined) throw Error('missing experiment')
      const observation = 'Synthetic numerical fixture was checked with its limits. '.repeat(13).trim()
      expect(observation.length).toBeGreaterThan(450)
      const review = verifiedInitiativeExperimentReview({ kind: 'review', id: pending.id, outcome: 'observed',
        observation, evidenceTool: 'phoenix_amplifier' }, pending.id, ['phoenix_amplifier'])
      if (review === undefined) throw Error('missing verified review')
      const next = new ProactivityEngine(new JsonProactivityStore(path), { execute: async () => ({ ...noChange, experiment: review }) })
      await next.runDue(cycle(1))
      const cold = new ProactivityEngine(new JsonProactivityStore(path), { execute: async () => noChange })
      const saved = await cold.get(task.id)
      expect(saved?.initiative?.nextExperiment).toMatchObject({ id: pending.id, state: 'observed', attempts: 1 })
      expect(saved?.initiative?.nextExperiment?.observation?.length).toBeLessThanOrEqual(450)
      expect(saved?.history.at(-1)?.summary).toContain(observation)
    } finally {
      if (resolve(dir).startsWith(tmp + sep) && basename(dir).startsWith('finix-experiment-ledger-')) await rm(dir, { recursive: true, force: true })
    }
  })
  it('marks no-evidence after three complete cycles once and keeps the initiative scheduled', async () => {
    let attempts = 0
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ++attempts === 1 ? proposed : noChange })
    const task = await engine.create(request)
    for (let i = 0; i <= 4; i++) await engine.runDue(cycle(i))
    const last = await engine.get(task.id)
    expect(last?.initiative?.nextExperiment).toMatchObject({ state: 'blocked', attempts: 3 })
    expect(last?.status).toBe('scheduled')
    expect(last?.history.filter(row => row.summary?.startsWith('Experimento bloqueado:'))).toHaveLength(1)
  })

  it.each(['steer', 'pause', 'cancel'] as const)('never commits a late review after owner %s during an occurrence', async (action) => {
    let started!: () => void, resolve!: (result: ProactivityExecutionResult) => void
    const began = new Promise<void>((r) => { started = r })
    let count = 0
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => {
      if (++count === 1) return proposed
      started()
      return new Promise<ProactivityExecutionResult>((r) => { resolve = r })
    } })
    const task = await engine.create(request)
    await engine.runDue(now)
    const initial = (await engine.get(task.id))?.initiative?.nextExperiment
    if (initial === undefined) throw Error('missing initial experiment')
    const running = engine.runDue(cycle(1))
    await began
    if (action === 'steer') await engine.steerInitiative(task.id, 'owner-chat', 'Change direction within this goal.')
    else if (action === 'pause') await engine.pause(task.id)
    else await engine.cancel(task.id)
    resolve({ ...noChange, experiment: { kind: 'review', id: initial.id, outcome: 'observed',
      observation: 'Late result from an older occurrence.', evidenceTool: 'system_runtime_inspect' } })
    await running
    const state = await engine.get(task.id)
    expect(state?.initiative?.nextExperiment).toEqual(initial)
    expect(state?.history.some(row => row.summary?.startsWith('Experimento observado:'))).toBe(false)
    if (action === 'steer') expect(state?.initiative?.revision).toBe(1)
    else expect(state?.status).toBe(action === 'pause' ? 'paused' : 'cancelled')
  })

  it('keeps distinct experiment IDs and owner direction across two approved lines', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async input => ({
      summary: 'Propuesta por evaluar: ' + input.task.title,
      experiment: { kind: 'proposal', title: 'Review ' + input.task.title, next: 'Compare a synthetic local observation.' },
    }) })
    const first = await engine.create(request)
    const second = await engine.create({ ...request, title: 'Other QA', companionInitiativeName: 'Creativity', instruction: 'Review another fictional goal.' })
    await engine.runDue(now)
    const a = (await engine.get(first.id))?.initiative?.nextExperiment
    const b = (await engine.get(second.id))?.initiative?.nextExperiment
    expect(a?.id).toBeDefined()
    expect(b?.id).toBeDefined()
    expect(a?.id).not.toBe(b?.id)
    await engine.steerInitiative(first.id, 'owner-chat', 'Only change the first line.')
    expect((await engine.get(first.id))?.initiative?.revision).toBe(1)
    expect((await engine.get(second.id))?.initiative?.nextExperiment).toEqual(b)
    expect((await engine.get(second.id))?.initiative?.revision).toBe(0)
  })

  it('never creates an experiment on an ordinary non-initiative task', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => proposed })
    const task = await engine.create({ title: 'Ordinary', instruction: 'Check fictitious work.', createdBy: 'user', runAt: now.toISOString() })
    await engine.runDue(now)
    expect((await engine.get(task.id))?.initiative).toBeUndefined()
  })
})

describe('current scoped review receipt', () => {
  it('correlates the exact pending experiment ID and actual observed evidence without inventing results', () => {
    const review = { kind: 'review', id: 'exp-0123456789abcdef01234567', outcome: 'observed',
      observation: 'Inventario local comprobado.', evidenceTool: 'system_runtime_inspect' }
    expect(verifiedInitiativeExperimentReview(review, review.id, [])).toBeUndefined()
    expect(verifiedInitiativeExperimentReview(review, 'exp-other', ['system_runtime_inspect'])).toBeUndefined()
    expect(verifiedInitiativeExperimentReview({ ...review, evidenceTool: 'unknown_tool' }, review.id, ['unknown_tool'])).toBeUndefined()
    expect(verifiedInitiativeExperimentReview(review, review.id, ['system_runtime_inspect'])).toEqual(review)
    expect(verifiedInitiativeExperimentReview({ ...review, outcome: 'blocked' }, review.id, [])).toBeUndefined()
    const blocked = { kind: 'review', id: review.id, outcome: 'blocked', observation: 'Falta un permiso específico para continuar.' }
    expect(verifiedInitiativeExperimentReview(blocked, review.id, [])).toEqual(blocked)
  })
})


describe('bounded recovery of an approved standing initiative', () => {
  const policy = { maxAttempts: 1, retryBaseMs: 1000, retryMaxMs: 1000 }
  it('preserves the exhausted failure, blocks that experiment and rearms only a future cycle', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    try {
      const store = new MemoryProactivityStore()
      let calls = 0
      const engine = new ProactivityEngine(store, { execute: async () => {
        if (++calls === 1) return proposed
        throw Error('Finix [LOCAL_CONNECTION]: Temporary local outage.')
      } })
      const task = await engine.create(request)
      await engine.runDue(now)
      const pending = (await engine.get(task.id))?.initiative?.nextExperiment
      if (pending === undefined) throw Error('missing experiment')
      vi.setSystemTime(cycle(1))
      await engine.runDue(cycle(1))
      const failed = await engine.get(task.id)
      expect(failed?.status).toBe('failed')
      const after = new ProactivityEngine(store, { execute: vi.fn(async () => noChange) })
      vi.setSystemTime(new Date(cycle(1).getTime() + 1000))
      expect(await retryFailedProactivityTasks(after, new Date(), policy)).toBe(1)
      const rearmed = await after.get(task.id)
      expect(rearmed).toMatchObject({ status: 'scheduled', nextRunAt: cycle(2).toISOString(), history: failed?.history,
        initiative: { nextExperiment: { id: pending.id, state: 'blocked', attempts: 1 } } })
      await after.runDue(new Date())
      expect((await after.get(task.id))?.history).toEqual(failed?.history)
    } finally { vi.useRealTimers() }
  })
  it('does not rearm a stale receipt when the owner changes direction after the failure', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    try {
      const engine = new ProactivityEngine(new MemoryProactivityStore(), {
        execute: async () => { throw Error('Finix [LOCAL_CONNECTION]: Temporary outage.') },
      })
      const task = await engine.create(request)
      await engine.runDue(now)
      const stale = await engine.get(task.id), failure = stale?.history.at(-1)
      if (stale === undefined || failure === undefined) throw Error('missing receipt')
      vi.setSystemTime(new Date(now.getTime() + 1000))
      await engine.steerInitiative(task.id, 'owner-chat', 'Change the experiment.')
      expect(await engine.rearmExhaustedInitiative(stale, failure, new Date())).toBe(false)
      expect((await engine.get(task.id))?.initiative?.revision).toBe(1)
    } finally { vi.useRealTimers() }
  })

  it.each(['ordinary', 'disabled', 'paused'] as const)('never re-arms %s work after exhaustion', async (kind) => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    try {
      const failure = kind === 'disabled' ? 'Finix [LOCAL_DISABLED]: Disabled by owner.' : 'Finix [LOCAL_CONNECTION]: Temporary outage.'
      const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => { throw Error(failure) } })
      const ordinary = { title: 'Ordinary work', instruction: 'Check synthetic information.', createdBy: 'user' as const,
        runAt: now.toISOString(), recurrence: request.recurrence, delivery: 'work' as const, executionPolicy: 'companion-local' as const,
        targetAgentId: 'owner-chat', catchUp: 'latest' as const }
      const task = await engine.create(kind === 'ordinary' ? ordinary : request)
      await engine.runDue(now)
      if (kind === 'paused') await engine.pause(task.id)
      vi.setSystemTime(new Date(now.getTime() + 1000))
      expect(await retryFailedProactivityTasks(engine, new Date(), policy)).toBe(0)
      expect((await engine.get(task.id))?.status).toBe(kind === 'paused' ? 'paused' : 'failed')
    } finally { vi.useRealTimers() }
  })
})
