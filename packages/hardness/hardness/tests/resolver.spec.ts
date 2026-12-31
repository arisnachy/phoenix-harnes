import { describe, expect, it } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import HardnessRegistry from '../src/index.ts'
import type { CapabilityDescriptor, CapabilityId, HardnessService } from '../src/types.ts'

const id = 'tool:calendar-ics' as CapabilityId

const descriptor: CapabilityDescriptor = {
  id,
  kind: 'tool',
  name: 'Calendar invite generator',
  description: 'Generates an iCalendar invite.',
  inputs: ['calendar_event'],
  outputs: ['text/calendar'],
  dependencies: [],
  requiredPermissions: [],
  provider: 'fixture',
  location: 'local',
  version: '1.0.0',
  compatibility: ['calendar_event→text/calendar'],
  limitations: [],
  modalities: ['native'],
  status: 'verified',
}

const restricted: CapabilityDescriptor = {
  ...descriptor,
  id: 'tool:restricted' as CapabilityId,
  requiredPermissions: [{ kind: 'network', scope: 'calendar.example' }],
}

describe('HARDNESS capability resolver', () => {
  it('returns have, missing, and unknown without selecting unsafe candidates', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const service = ctx.get('hardness') as HardnessService | undefined
    if (service === undefined) throw new Error('hardness service missing')
    service.register(descriptor)
    service.register(restricted)

    const available = service.resolveNeed({ kind: 'tool', inputs: ['calendar_event'], outputs: ['text/calendar'] })
    expect(available.kind).toBe('have')
    expect(available.capability?.id).toBe(id)

    const missingInput = service.resolveNeed({ kind: 'tool', inputs: ['missing_input'] })
    expect(missingInput.kind).toBe('missing')
    expect(missingInput.reasons.some(reason => /input/i.test(reason))).toBe(true)

    const unknown = service.resolveNeed({ kind: 'future-format' })
    expect(unknown.kind).toBe('unknown')
    expect(unknown.reasons.some(reason => /class|kind|unknown/i.test(reason))).toBe(true)

    const missingPermission = service.resolveNeed({ kind: 'tool', permissions: ['filesystem'] })
    expect(missingPermission.kind).toBe('missing')
    expect(missingPermission.reasons.some(reason => /permission/i.test(reason))).toBe(true)

    await ctx.fiber.dispose()
  })

  it('rejects a verified parent with a missing transitive dependency, then recovers after actual registration', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const service = ctx.get('hardness') as HardnessService
    try {
      const dep = 'fixture:verified-renderer' as CapabilityId
      const missing = 'fixture:render-library' as CapabilityId
      const goal = { ...descriptor, id: 'fixture:parent' as CapabilityId, kind: 'document-fixture', dependencies: [dep] }
      service.register(goal)
      service.register({ ...descriptor, id: dep, kind: 'renderer-fixture', dependencies: [missing] })
      expect(service.resolveNeed({ kind: 'document-fixture' }).kind).toBe('missing')
      service.register({ ...descriptor, id: missing, kind: 'library-fixture' })
      expect(service.resolveNeed({ kind: 'document-fixture' }).capability?.id).toBe(goal.id)
    } finally { await ctx.fiber.dispose() }
  })

  it('rejects cycles and denied transitive permissions without blocking a legitimate alternative', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const service = ctx.get('hardness') as HardnessService
    try {
      const parent = 'fixture:cycle-parent' as CapabilityId
      const child = 'fixture:cycle-child' as CapabilityId
      service.register({ ...descriptor, id: parent, kind: 'cycle-fixture', dependencies: [child] })
      service.register({ ...descriptor, id: child, kind: 'cycle-dependency', dependencies: [parent] })
      expect(service.resolveNeed({ kind: 'cycle-fixture' }).kind).toBe('missing')
      const guarded = 'fixture:guarded' as CapabilityId
      service.register({ ...descriptor, id: guarded, kind: 'restricted-fixture', requiredPermissions: [{ kind: 'network' }] })
      service.register({ ...descriptor, id: 'fixture:guarded-parent' as CapabilityId, kind: 'parent-fixture', dependencies: [guarded] })
      expect(service.resolveNeed({ kind: 'parent-fixture' }).kind).toBe('missing')
      expect(service.resolveNeed({ kind: 'parent-fixture' }, { permissions: ['network'] }).kind).toBe('have')
      const alternative = 'fixture:safe' as CapabilityId
      service.register({ ...descriptor, id: alternative, kind: 'cycle-fixture', dependencies: [] })
      expect(service.resolveNeed({ kind: 'cycle-fixture' }).capability?.id).toBe(alternative)
    } finally { await ctx.fiber.dispose() }
  })

  it('allows shared verified dependency DAGs and fails closed on an excessively deep chain', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const service = ctx.get('hardness') as HardnessService
    const ref = (value: string): CapabilityId => `fixture:${value}` as CapabilityId
    try {
      const leaf = ref('shared-leaf')
      service.register({ ...descriptor, id: leaf, kind: 'leaf-fixture' })
      for (const branch of ['left', 'right']) service.register({ ...descriptor, id: ref(branch), kind: 'branch-fixture', dependencies: [leaf] })
      service.register({ ...descriptor, id: ref('diamond'), kind: 'diamond-fixture', dependencies: [ref('left'), ref('right')] })
      expect(service.resolveNeed({ kind: 'diamond-fixture' }).kind).toBe('have')
      for (let i = 0; i < 80; i++) service.register({ ...descriptor, id: ref(`depth-${i}`),
        kind: i === 0 ? 'deep-fixture' : 'chain-fixture', dependencies: i === 79 ? [] : [ref(`depth-${i + 1}`)] })
      const deep = service.resolveNeed({ kind: 'deep-fixture' })
      expect(deep.kind).toBe('missing')
      expect(deep.reasons.join(' ')).toContain('limit')
    } finally { await ctx.fiber.dispose() }
  })

  it('prefers a verified available capability over an alphabetically earlier testing adapter', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const service = ctx.get('hardness') as HardnessService | undefined
    if (service === undefined) throw new Error('hardness service missing')
    service.register({ ...descriptor, id: 'a-testing-calendar' as CapabilityId, status: 'testing' })
    service.register({ ...descriptor, id: 'z-verified-calendar' as CapabilityId, status: 'verified' })
    const result = service.resolveNeed({ kind: 'tool', inputs: ['calendar_event'], outputs: ['text/calendar'] })
    expect(result.capability?.id).toBe('z-verified-calendar')
    await ctx.fiber.dispose()
  })


  it('prefers verified adapters with stronger distinct-case success evidence', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const service = ctx.get('hardness') as HardnessService
    const unreliable = { ...descriptor, id: 'a-unreliable' as CapabilityId }
    const reliable = { ...descriptor, id: 'z-reliable' as CapabilityId }
    service.register(unreliable)
    service.register(reliable)
    for (let i = 0; i < 3; i += 1) {
      for (const capability of [unreliable, reliable]) {
        service.recordEvidence({
          id: `${capability.id}-evidence-${i}`,
          capabilityId: capability.id,
          descriptorVersion: capability.version,
          caseId: `independent-case-${i}`,
          inputSummary: 'Actual verification input, not a model claim',
          outcome: capability === reliable ? 'passed' : i === 0 ? 'passed' : 'failed',
          durationMs: 100,
          artifactRefs: [],
        })
      }
    }
    expect(service.resolveNeed({ kind: 'tool' }).capability?.id).toBe(reliable.id)
    await ctx.fiber.dispose()
  })

  it('uses median successful duration only when both verified adapters have enough quality evidence', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const service = ctx.get('hardness') as HardnessService
    const slower = { ...descriptor, id: 'a-slower' as CapabilityId }
    const faster = { ...descriptor, id: 'z-faster' as CapabilityId }
    service.register(slower)
    service.register(faster)
    for (let i = 0; i < 3; i += 1) {
      for (const capability of [slower, faster]) {
        service.recordEvidence({
          id: `${capability.id}-case-${i}`,
          capabilityId: capability.id,
          descriptorVersion: capability.version,
          caseId: `verification-${i}`,
          inputSummary: 'Verified comparable tool operation',
          outcome: 'passed',
          durationMs: capability === faster ? 40 + i : 500 + i,
          artifactRefs: [],
        })
      }
    }
    expect(service.resolveNeed({ kind: 'tool' }).capability?.id).toBe(faster.id)
    await ctx.fiber.dispose()
  })

  it('ignores stale-version and sparse evidence; verified status outranks testing', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const service = ctx.get('hardness') as HardnessService
    const baseline = { ...descriptor, id: 'a-baseline' as CapabilityId }
    const unproven = { ...descriptor, id: 'z-unproven' as CapabilityId }
    service.register(baseline)
    service.register(unproven)
    service.register({ ...descriptor, id: 'testing-fast' as CapabilityId, status: 'testing' })
    for (let i = 0; i < 4; i += 1) {
      service.recordEvidence({
        id: `stale-${i}`,
        capabilityId: unproven.id,
        descriptorVersion: '0.9.0',
        caseId: `old-${i}`,
        inputSummary: 'Stale previous revision',
        outcome: 'passed',
        durationMs: 1,
        artifactRefs: [],
      })
    }
    service.recordEvidence({
      id: 'sparse-current',
      capabilityId: unproven.id,
      descriptorVersion: unproven.version,
      caseId: 'only-one-case',
      inputSummary: 'Insufficient distinct case coverage',
      outcome: 'passed',
      durationMs: 1,
      artifactRefs: [],
    })
    expect(service.resolveNeed({ kind: 'tool' }).capability?.id).toBe(baseline.id)
    await ctx.fiber.dispose()
  })

  it('routes an exact tool name as a semantic capability kind without treating descriptive need text as atlas tags', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const service = ctx.get('hardness') as HardnessService | undefined
    if (service === undefined) throw new Error('hardness service missing')
    const imageTool: CapabilityDescriptor = {
      id: 'tool:image_generation' as CapabilityId,
      kind: 'tool',
      name: 'image_generation',
      description: 'Generate an actual image.',
      inputs: [],
      outputs: [],
      dependencies: [],
      requiredPermissions: [],
      provider: 'dsh-tools',
      location: 'tool-registry',
      version: '1.0.0',
      compatibility: [],
      limitations: [],
      modalities: ['native'],
      status: 'testing',
    }
    service.register(imageTool)

    const available = service.resolveNeed({
      kind: 'image_generation',
      inputs: ['brief visual de Kira'],
      outputs: ['imagen fotorealista'],
    })

    expect(available.kind).toBe('have')
    expect(available.capability?.id).toBe(imageTool.id)
    await ctx.fiber.dispose()
  })
})
