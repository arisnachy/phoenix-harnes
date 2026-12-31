import { describe, expect, it } from 'vitest'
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
