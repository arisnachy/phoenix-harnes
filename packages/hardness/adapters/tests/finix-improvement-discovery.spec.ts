import { describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AttentionStore } from '../src/proactivity-attention-store.ts'
import { createFinixStatusTool } from '../src/proactivity-tools.ts'
import { Context } from '@phoenix-ai/cordis'
import HardnessRegistry, { type CapabilityDescriptor, type CapabilityId, type HardnessService } from '@phoenix-ai/dsh-hardness'
import { ensureFinixResident, executeFinixResident, finixAttention, latestFinixObservation, observeFinix } from '../src/companion-resident.ts'
import { parseFinixImprovement } from '../src/finix-improvement-discovery.ts'
import { MemoryProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'

const id = (value: string): CapabilityId => value as CapabilityId
function cap(name: string, dependencies: string[] = []): CapabilityDescriptor {
  return { id: id(name), kind: 'fixture', name, description: 'Synthetic qualification', inputs: [], outputs: [],
    dependencies: dependencies.map(id), requiredPermissions: [], provider: 'local', location: 'private fixture path',
    version: '1.0', compatibility: [], limitations: [], modalities: ['native'], status: 'verified' }
}

async function fixture() {
  const ctx = new Context()
  await ctx.plugin(HardnessRegistry)
  const hardness = ctx.get('hardness') as HardnessService | undefined
  if (!hardness) throw new Error('missing atlas')
  const store = new MemoryProactivityStore()
  const engine: ProactivityEngine = new ProactivityEngine(store, {
    execute: async input => executeFinixResident(input, engine, hardness, 4, new Date(), { free: 60, total: 100 }),
  })
  return { ctx, hardness, store, engine }
}

describe('Finix autonomous improvement discovery from the real atlas', () => {
  it('detects an actual missing declared dependency, persists one review-only repair proposal, and survives restart', async () => {
    const h = await fixture()
    try {
      h.hardness.register(cap('office-fixture', ['missing-renderer']))
      const observation = observeFinix([], h.hardness, 4, new Date(), { free: 60, total: 100 })
      expect(observation.next).toBe('verify')
      expect(observation.improvement).toMatchObject({ capability: 'office-fixture', reason: 'missing-dependency',
        missingDependencies: 1, unresolvedCases: 0, state: 'review-required', mayApply: false })
      await ensureFinixResident(h.engine, new Date(Date.now() - 1000))
      await h.engine.runDue(new Date())
      const restarted = new ProactivityEngine(h.store, { execute: async () => ({}) })
      const rows = await restarted.list()
      const persisted = latestFinixObservation(rows)?.observation.improvement
      expect(persisted).toEqual(observation.improvement)
      expect(finixAttention(rows)[0]?.detail).toContain('office-fixture')
      expect(JSON.stringify(rows)).not.toContain('private fixture path')
      h.hardness.register(cap('missing-renderer'))
      expect(observeFinix([], h.hardness, 4, new Date(), { free: 60, total: 100 }).improvement).toBeUndefined()
    } finally { await h.ctx.fiber.dispose() }
  })

  it('records a concrete transitive dependency investigation and does not treat permission denials as repairs', async () => {
    const h = await fixture()
    try {
      h.hardness.register(cap('a-document-fixture', ['renderer-fixture']))
      h.hardness.register(cap('renderer-fixture', ['missing-engine']))
      const current = () => observeFinix([], h.hardness, 4, new Date(), { free: 60, total: 100 }).improvement
      const proposal = current()
      expect(proposal).toMatchObject({ capability: 'a-document-fixture', missingDependencies: 1,
        investigation: { outcome: 'structural-blocker', missing: 1, unverified: 0, cycles: 0,
          bounded: true, nextStep: 'restore-verified-dependency', mayExecute: false } })
      expect(JSON.stringify(proposal)).not.toContain('missing-engine')
      await ensureFinixResident(h.engine, new Date(Date.now() - 1000))
      await h.engine.runDue(new Date())
      expect(latestFinixObservation(await h.engine.list())?.observation.improvement).toEqual(proposal)
      h.hardness.register({ ...cap('missing-engine'), requiredPermissions: [{ kind: 'network', scope: 'private scope' }] })
      expect(current()).toBeUndefined()
      expect(h.hardness.resolveNeed({ kind: 'fixture' }, { permissions: [] }).capability?.id).not.toBe('a-document-fixture')
    } finally { await h.ctx.fiber.dispose() }
  })

  it('reports a cyclic or unverified branch without fabricating a repaired capability', async () => {
    const h = await fixture()
    try {
      h.hardness.register(cap('a-cycle', ['b-cycle']))
      h.hardness.register(cap('b-cycle', ['a-cycle']))
      const current = () => observeFinix([], h.hardness, 4, new Date(), { free: 60, total: 100 }).improvement
      expect(current()).toMatchObject({ reason: 'dependency-not-ready', investigation: { cycles: 1,
        outcome: 'structural-blocker', nextStep: 'review-dependency-graph', mayExecute: false } })
      const forged = { ...current(), investigation: { ...current()?.investigation, mayExecute: true } }
      expect(parseFinixImprovement(forged)).toBeUndefined()
    } finally { await h.ctx.fiber.dispose() }
  })

  it('rotates to another real candidate and rejects altered authority on recovery', async () => {
    const h = await fixture()
    try {
      h.hardness.register(cap('a-fixture', ['missing-a']))
      h.hardness.register(cap('b-fixture', ['missing-b']))
      await ensureFinixResident(h.engine, new Date(Date.now() - 1000))
      await h.engine.runDue(new Date())
      const prior = await h.engine.list()
      const first = latestFinixObservation(prior)?.observation.improvement
      expect(first?.capability).toBe('a-fixture')
      expect(parseFinixImprovement({ ...first, mayApply: true })).toBeUndefined()
      const second = observeFinix(prior, h.hardness, 4, new Date(), { free: 60, total: 100 })
      expect(second.improvement?.capability).toBe('b-fixture')
      expect(second.next).toBe('verify')
    } finally { await h.ctx.fiber.dispose() }
  })

  it('keeps unresolved review findings visible during quiet cycles, then removes resolved revisions', async () => {
    const h = await fixture()
    try {
      const base = new Date('2027-01-01T04:00:00Z')
      const at = (n: number) => new Date(base.getTime() + n * 30 * 60_000)
      await ensureFinixResident(h.engine, base)
      const resident = (await h.engine.list({ now: base }))[0]
      if (!resident) throw Error('Missing resident fixture')
      const row = (observation: ReturnType<typeof observeFinix>, n: number) => ({
        phase: 'deliver' as const, scheduledFor: at(n).toISOString(), idempotencyKey: 'finding-' + String(n),
        startedAt: at(n).toISOString(), finishedAt: at(n).toISOString(), status: 'completed' as const,
        summary: JSON.stringify(observation),
      })
      h.hardness.register(cap('a-fixture', ['missing-a']))
      h.hardness.register(cap('b-fixture', ['missing-b']))
      const observe = (history: typeof resident.history, n: number) => observeFinix([{ ...resident, history }], h.hardness,
        4, at(n), { free: 60, total: 100 })
      const first = observe([], 0)
      expect(first.improvement?.capability).toBe('a-fixture')
      const firstHistory = [row(first, 0)]
      const firstItem = finixAttention([{ ...resident, history: firstHistory }], at(0))[0]
      expect(firstItem?.detail).toContain('a-fixture')
      const second = observe(firstHistory, 1)
      expect(second.improvement?.capability).toBe('b-fixture')
      const secondHistory = [...firstHistory, row(second, 1)]
      const secondFeed = finixAttention([{ ...resident, history: secondHistory }], at(1))
      expect(secondFeed).toHaveLength(2)
      expect(secondFeed.map(item => item.revision)).toContain(firstItem?.revision)
      expect(secondFeed.find(item => item.revision === firstItem?.revision)?.at).toBe(firstItem?.at)
      const { pendingReviews: firstPending, ...legacyFirst } = first
      const { pendingReviews: quietPending, improvement: quietImprovement, ...legacyRest } = second
      expect(firstPending?.length).toBe(1)
      expect(quietPending?.length).toBe(2)
      expect(quietImprovement?.capability).toBe('b-fixture')
      const legacyQuiet = { ...legacyRest, next: 'observe' as const }
      const legacyRow = { ...row(legacyFirst, 0), finishedAt: '2027-01-01T00:00:00-04:00' }
      const migrated = observe([legacyRow, row(legacyQuiet, 1)], 2)
      expect(migrated.pendingReviews?.find(review => review.candidate.revision === firstItem?.revision)?.at).toBe(base.toISOString())
      const quiet = observe(secondHistory, 2)
      expect(quiet.next).toBe('observe')
      const quietHistory = [...secondHistory, row(quiet, 2)]
      const quietFeed = finixAttention([{ ...resident, history: quietHistory }], at(2))
      expect(quietFeed.map(item => item.revision).sort()).toEqual(secondFeed.map(item => item.revision).sort())
      // Reopen actual scheduler storage and use the model-facing read-only status tool.
      const present = new Date().toISOString()
      const persistedQuiet = { ...row(quiet, 2), finishedAt: present, startedAt: present, scheduledFor: present }
      await h.store.save({ version: 1, tasks: [{ ...resident, nextRunAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        history: [...secondHistory, persistedQuiet] }] })
      const cold = new ProactivityEngine(h.store, { execute: async () => ({}) })
      const status = await createFinixStatusTool(cold).execute({}, {} as never)
      expect(status).toMatchObject({ observation: { next: 'observe', pendingReviews: [
        { candidate: { capability: 'a-fixture', mayApply: false } },
        { candidate: { capability: 'b-fixture', mayApply: false } },
      ] } })
      const resumed = observe(quietHistory, 9)
      const resumedFeed = finixAttention([{ ...resident, history: [...quietHistory, row(resumed, 9)] }], at(9))
      expect(resumedFeed.map(item => item.revision).sort()).toEqual(secondFeed.map(item => item.revision).sort())
      expect(resumedFeed.find(item => item.revision === firstItem?.revision)?.at).toBe(firstItem?.at)
      const receiptsPath = join(await mkdtemp(join(tmpdir(), 'finix-review-ack-')), 'attention.json')
      if (!firstItem) throw Error('Expected original finding')
      await new AttentionStore(receiptsPath).record({ itemId: firstItem.id, revision: firstItem.revision, state: 'dismissed' })
      const filtered = await new AttentionStore(receiptsPath).filter(resumedFeed)
      expect(filtered).toHaveLength(1)
      expect(filtered[0]?.detail).toContain('b-fixture')
      h.hardness.register(cap('missing-a'))
      const repaired = observe(quietHistory, 3)
      const remaining = finixAttention([{ ...resident, history: [...quietHistory, row(repaired, 3)] }], at(3))
      expect(remaining).toHaveLength(1)
      expect(remaining[0]?.detail).toContain('b-fixture')
      expect(remaining[0]?.revision).not.toBe(firstItem?.revision)
      h.hardness.register(cap('missing-b'))
      const allRepaired = observe([...quietHistory, row(repaired, 3)], 4)
      expect(finixAttention([{ ...resident, history: [...quietHistory, row(repaired, 3), row(allRepaired, 4)] }], at(4))).toEqual([])
    } finally { await h.ctx.fiber.dispose() }
  })
  it('bounds and validates stored review entries without projecting unverified fields', async () => {
    const h = await fixture()
    try {
      const base = new Date('2027-01-01T04:00:00Z')
      const at = (n: number) => new Date(base.getTime() + n * 30 * 60_000)
      await ensureFinixResident(h.engine, base)
      const resident = (await h.engine.list({ now: base }))[0]
      if (!resident) throw Error('Missing resident fixture')
      for (let i = 0; i < 7; i++) h.hardness.register(cap('fixture-' + String(i), ['missing-' + String(i)]))
      let history: typeof resident.history = []
      for (let n = 0; n < 8; n++) {
        const observation = observeFinix([{ ...resident, history }], h.hardness, 4, at(n), { free: 60, total: 100 })
        expect(observation.pendingReviews?.length ?? 0).toBeLessThanOrEqual(4)
        history = [...history, { phase: 'deliver', scheduledFor: at(n).toISOString(), idempotencyKey: 'n-' + String(n),
          startedAt: at(n).toISOString(), finishedAt: at(n).toISOString(), status: 'completed', summary: JSON.stringify(observation) }]
      }
      const valid = latestFinixObservation([{ ...resident, history }], at(7))?.observation
      expect(valid?.pendingReviews).toHaveLength(4)
      const review = valid?.pendingReviews?.[0]
      if (!review || !valid) throw Error('Expected verified pending entry')
      const summary = (pendingReviews: unknown) => JSON.stringify({ ...valid, next: 'observe', improvement: undefined, pendingReviews })
      const last = history.at(-1)
      if (!last) throw Error('Expected last observation')
      const project = (raw: unknown) => finixAttention([{ ...resident, history: [{ ...last, summary: summary(raw) }] }], at(7))
      expect(project([review, review])).toEqual([])
      expect(project([{ ...review, at: at(9).toISOString() }])).toEqual([])
      expect(project([{ ...review, candidate: { ...review.candidate, mayApply: true } }])).toEqual([])
      expect(project(Array.from({ length: 5 }, () => review))).toEqual([])
      const projected = project([{ ...review, unexpectedPrivate: 'DO_NOT_EXPORT', candidate: { ...review.candidate, raw: 'DO_NOT_EXPORT' } }])
      expect(projected).toHaveLength(1)
      expect(JSON.stringify(projected)).not.toContain('DO_NOT_EXPORT')
    } finally { await h.ctx.fiber.dispose() }
  })
  it('uses distinct unresolved current-version failing cases, never permission denials, raw evidence or stale versions', async () => {
    const h = await fixture()
    try {
      h.hardness.register(cap('tool-fixture'))
      let i = 0
      const record = (caseId: string, outcome: 'passed' | 'failed' | 'denied', descriptorVersion = '1.0') => h.hardness.recordEvidence({
        id: 'fixture-' + String(++i), capabilityId: id('tool-fixture'), descriptorVersion, caseId, outcome,
        inputSummary: 'private untrusted example content', durationMs: 17, artifactRefs: ['secret-path'] })
      const observe = () => observeFinix([], h.hardness, 4, new Date(), { free: 60, total: 100 })
      record('stale', 'failed', '0.9'); record('denied', 'denied'); record('one', 'failed'); record('one', 'failed')
      expect(observe().improvement).toBeUndefined()
      record('two', 'failed')
      const plan = observe().improvement
      expect(plan).toMatchObject({ capability: 'tool-fixture', reason: 'repeated-failure', unresolvedCases: 2, mayApply: false })
      expect(observe().improvement).toEqual(plan)
      expect(JSON.stringify(plan)).not.toMatch(/secret-path|private untrusted|fixture-\d/)
      record('one', 'passed')
      expect(observe().improvement).toBeUndefined()
    } finally { await h.ctx.fiber.dispose() }
  })
})
