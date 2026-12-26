import { Context } from '@phoenix-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import HardnessRegistry from '@phoenix-ai/dsh-hardness/src/index.ts'
import type { CapabilityId, HardnessService } from '@phoenix-ai/dsh-hardness/src/types.ts'
import ToolRuntime, { defineTool, ToolOutcomeUnknownError } from '@phoenix-ai/dsh-tools'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import { recoverCurrentMissionKernelSession } from '../src/mission-kernel.ts'
import { AcquisitionRegistry } from '../src/acquisition-registry.ts'
import { ArtifactRuntime } from '../src/artifact-runtime.ts'
import { runHardnessMission } from '../src/mission-orchestrator.ts'
import { LabMode, SelfImprovementLedger } from '../src/lab-mode.ts'
import type { HardnessMissionAuditWriter } from '../src/mission-audit.ts'
import type { HardnessMissionJudge } from '../src/mission-orchestrator.ts'

const descriptor = { id: 'tool:weather' as CapabilityId, kind: 'weather', name: 'Weather', description: 'fixture', inputs: ['city'], outputs: ['forecast'], dependencies: [], requiredPermissions: [], provider: 'fixture', location: 'tool-registry', version: '1', compatibility: [], limitations: [], modalities: ['native'], status: 'experimental' } as const

function passingJudge(): HardnessMissionJudge {
  return async () => ({
    verdict: 'pass' as const,
    summary: 'artifact satisfies the mission objective',
    evidence: ['forecast'],
    requiredChanges: [],
    criteria: [
      { id: 'artifact-produced', verdict: 'pass' as const, evidence: ['forecast'], findings: [] },
      { id: 'artifact-rendered', verdict: 'pass' as const, evidence: ['forecast'], findings: [] },
    ],
    quality: { verdict: 'pass' as const, summary: 'complete and reproducible', evidence: ['forecast'], findings: [] },
  })
}

describe('HARDNESS mission orchestrator', () => {
  it('does not start an already-cancelled mission regardless of capability kind', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const hardness = ctx.get('hardness') as HardnessService
    const acquisition = new AcquisitionRegistry(hardness)
    const execute = vi.fn<ToolRuntime['execute']>()
    const controller = new AbortController()
    controller.abort(new Error('Kira stopped this task'))
    try {
      await expect(runHardnessMission({
        hardness, acquisition, tools: { execute },
        approval: { request: vi.fn(async () => ({ kind: 'approved' as const, grants: [] })) },
        artifacts: new ArtifactRuntime(),
        need: { kind: 'report' }, args: {},
        context: { callId: 'mission-stopped' as never, signal: controller.signal },
      })).rejects.toThrow('Kira stopped this task')
      expect(execute).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('does not re-run an alternate provider after cancellation inside a failing tool', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const hardness = ctx.get('hardness') as HardnessService
    const acquisition = new AcquisitionRegistry(hardness)
    acquisition.register(async need => need.kind === 'weather' ? descriptor : undefined)
    const controller = new AbortController()
    const execute = vi.fn<ToolRuntime['execute']>(async () => {
      controller.abort(new Error('Kira ended the turn'))
      return { isError: true as const, error: { message: 'transient provider failure' }, content: [] }
    })
    try {
      await expect(runHardnessMission({
        hardness, acquisition, tools: { execute },
        approval: { request: vi.fn(async () => ({ kind: 'approved' as const, grants: [] })) },
        artifacts: new ArtifactRuntime(),
        need: { kind: 'weather', inputs: ['city'], outputs: ['forecast'] },
        args: { city: 'Madrid' },
        context: { callId: 'mission-cancel-during-tool' as never, signal: controller.signal },
      })).rejects.toThrow('Kira ended the turn')
      expect(execute).toHaveBeenCalledTimes(1)
      expect(hardness.get(descriptor.id)?.status).not.toBe('verified')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('promotes a prepared capability only after successful execution and artifact verification', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const hardness = ctx.get('hardness') as HardnessService
    const lab = new LabMode('mission')
    const ledger = new SelfImprovementLedger()
    const acquisition = new AcquisitionRegistry(hardness, { lab, ledger })
    acquisition.register(async need => need.kind === 'weather' ? descriptor : undefined)
    const execute = vi.fn<ToolRuntime['execute']>(async () => ({ isError: false as const, value: null, content: [], meta: { artifact: { id: 'forecast', mime: 'text/plain', data: 'sunny' } } }))
    const tools = { execute }
    const approval = { request: vi.fn(async () => ({ kind: 'approved' as const, grants: [] })) }
    const artifacts = new ArtifactRuntime()
    artifacts.register('text/plain', artifact => ({ kind: 'text', artifactId: artifact.id }))
    const record = vi.fn<HardnessMissionAuditWriter['record']>()
    const audit = { record }
    const judge = vi.fn<HardnessMissionJudge>(passingJudge())

    const result = await runHardnessMission({ hardness, acquisition, tools, approval, artifacts, audit, judge, need: { kind: 'weather', inputs: ['city'], outputs: ['forecast'] }, args: { city: 'Madrid' }, context: { callId: 'mission-1' as never, signal: new AbortController().signal } })

    expect(result).toMatchObject({ kind: 'completed', artifact: { id: 'forecast' }, rendered: { kind: 'text' } })
    expect(tools.execute).toHaveBeenCalledTimes(1)
    expect(judge).toHaveBeenCalledWith(expect.objectContaining({ artifactId: 'forecast', evidenceId: expect.any(String) as unknown }) as unknown)
    expect(hardness.get(descriptor.id)?.status).toBe('verified')
    expect(hardness.evidenceFor(descriptor.id)).toHaveLength(1)
    expect(hardness.evidenceFor(descriptor.id)[0]).toMatchObject({ outcome: 'passed', artifactRefs: ['forecast'] })
    expect(record.mock.calls.map(([entry]) => [entry.step, entry.outcome])).toEqual([
      ['inspect', 'completed'],
      ['resolve', 'completed'],
      ['plan', 'completed'],
      ['approve', 'completed'],
      ['execute', 'completed'],
      ['verify', 'completed'],
      ['present', 'completed'],
      ['audit', 'completed'],
    ])
    expect(lab.snapshot().experiments).toHaveLength(1)
    expect(ledger.snapshot()).toHaveLength(1)
    await ctx.fiber.dispose()
  })

  it('executes a freshly prepared testing capability once to earn a requested verified status', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const hardness = ctx.get('hardness') as HardnessService
    const acquisition = new AcquisitionRegistry(hardness)
    acquisition.register(async need => need.kind === 'weather' ? descriptor : undefined)
    const execute = vi.fn<ToolRuntime['execute']>(async () => ({
      isError: false as const,
      value: null,
      content: [],
      meta: { artifact: { id: 'forecast', mime: 'text/plain', data: 'sunny' } },
    }))
    const artifacts = new ArtifactRuntime()
    artifacts.register('text/plain', artifact => ({ kind: 'text', artifactId: artifact.id }))

    const result = await runHardnessMission({
      hardness,
      acquisition,
      tools: { execute },
      approval: { request: vi.fn(async () => ({ kind: 'approved' as const, grants: [] })) },
      artifacts,
      judge: passingJudge(),
      need: { kind: 'weather', inputs: ['city'], outputs: ['forecast'], requiredStatus: 'verified' },
      args: { city: 'Madrid' },
      context: { callId: 'mission-bootstrap-verified' as never, signal: new AbortController().signal },
    })

    expect(result).toMatchObject({ kind: 'completed', artifact: { id: 'forecast' } })
    expect(execute).toHaveBeenCalledOnce()
    expect(hardness.get(descriptor.id)?.status).toBe('verified')
    await ctx.fiber.dispose()
  })

  it('quarantines a testing capability when real execution reports an error', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const hardness = ctx.get('hardness') as HardnessService
    const acquisition = new AcquisitionRegistry(hardness)
    acquisition.register(async need => need.kind === 'weather' ? descriptor : undefined)
    const execute = vi.fn<ToolRuntime['execute']>(async () => ({ isError: true as const, error: { message: 'provider failed' }, content: [{ type: 'text' as const, text: 'provider failed' }] }))
    const tools = { execute }
    const approval = { request: vi.fn(async () => ({ kind: 'approved' as const, grants: [] })) }
    const artifacts = new ArtifactRuntime()
    artifacts.register('text/plain', artifact => ({ kind: 'text', artifactId: artifact.id }))
    const record = vi.fn<HardnessMissionAuditWriter['record']>()
    const audit = { record }

    const result = await runHardnessMission({ hardness, acquisition, tools, approval, artifacts, audit, need: { kind: 'weather', inputs: ['city'], outputs: ['forecast'] }, args: { city: 'Madrid' }, context: { callId: 'mission-fail' as never, signal: new AbortController().signal } })

    expect(result).toMatchObject({ kind: 'blocked' })
    expect(hardness.get(descriptor.id)?.status).toBe('quarantined')
    expect(hardness.evidenceFor(descriptor.id)).toHaveLength(1)
    expect(hardness.evidenceFor(descriptor.id)[0]).toMatchObject({ outcome: 'failed' })
    expect(record.mock.calls.map(([entry]) => [entry.step, entry.outcome])).toEqual([
      ['inspect', 'completed'],
      ['resolve', 'completed'],
      ['plan', 'completed'],
      ['approve', 'completed'],
      ['execute', 'completed'],
      ['execute', 'blocked'],
      ['audit', 'completed'],
      ['inspect', 'completed'],
      ['resolve', 'blocked'],
      ['audit', 'completed'],
    ])
    await ctx.fiber.dispose()
  })

  it('keeps a mission active when the independent judge requires changes', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const hardness = ctx.get('hardness') as HardnessService
    const acquisition = new AcquisitionRegistry(hardness)
    acquisition.register(async need => need.kind === 'weather' ? descriptor : undefined)
    const execute = vi.fn<ToolRuntime['execute']>(async () => ({ isError: false as const, value: null, content: [], meta: { artifact: { id: 'forecast', mime: 'text/plain', data: 'sunny' } } }))
    const tools = { execute }
    const approval = { request: vi.fn(async () => ({ kind: 'approved' as const, grants: [] })) }
    const artifacts = new ArtifactRuntime()
    artifacts.register('text/plain', artifact => ({ kind: 'text', artifactId: artifact.id }))
    const session = { events: [], append: vi.fn() }
    const judge = vi.fn<HardnessMissionJudge>(async () => ({
      verdict: 'needs_changes' as const,
      summary: 'the result needs an independently reproducible check',
      evidence: ['forecast'],
      requiredChanges: ['add a reproducible verification'],
      criteria: [],
      quality: { verdict: 'fail' as const, summary: 'reproducibility is missing', evidence: [], findings: ['add a reproducible verification'] },
    }))

    const result = await runHardnessMission({
      hardness, acquisition, tools, approval, artifacts, judge,
      need: { kind: 'weather', inputs: ['city'], outputs: ['forecast'] },
      args: { city: 'Madrid' },
      context: { callId: 'mission-judge-changes' as never, signal: new AbortController().signal, agent: { session } as never },
    })

    expect(result).toMatchObject({ kind: 'blocked', reason: expect.stringContaining('add a reproducible verification') as unknown })
    expect(judge).toHaveBeenCalledOnce()
    expect(hardness.get(descriptor.id)?.status).not.toBe('verified')
    expect(session.append).toHaveBeenCalledWith('hardness/kernel', expect.objectContaining({ kind: 'judge', status: 'ACTIVE' }))
    await ctx.fiber.dispose()
  })

  it('automatically retries a disposable tool failure through an alternate ATLAS provider', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const hardness = ctx.get('hardness') as HardnessService
    const alternate = { ...descriptor, id: 'tool:weather-alt' as CapabilityId, provider: 'alternate', version: '2' as const }
    const acquisition = new AcquisitionRegistry(hardness)
    acquisition.register(async need => need.kind === 'weather' ? descriptor : undefined)
    acquisition.register(async need => need.kind === 'weather' ? alternate : undefined)
    const execute = vi.fn<ToolRuntime['execute']>()
      .mockResolvedValueOnce({ isError: true as const, error: { message: 'provider failed' }, content: [] })
      .mockResolvedValueOnce({ isError: false as const, value: null, content: [], meta: { artifact: { id: 'forecast', mime: 'text/plain', data: 'sunny' } } })
    const tools = { execute }
    const approval = { request: vi.fn(async () => ({ kind: 'approved' as const, grants: [] })) }
    const artifacts = new ArtifactRuntime()
    artifacts.register('text/plain', artifact => ({ kind: 'text', artifactId: artifact.id }))
    const judge = vi.fn<HardnessMissionJudge>(async () => ({
      verdict: 'pass' as const,
      summary: 'alternate provider delivered a verified result',
      evidence: ['forecast'],
      requiredChanges: [],
      criteria: [
        { id: 'artifact-produced', verdict: 'pass' as const, evidence: ['forecast'], findings: [] },
        { id: 'artifact-rendered', verdict: 'pass' as const, evidence: ['forecast'], findings: [] },
      ],
      quality: { verdict: 'pass' as const, summary: 'complete', evidence: ['forecast'], findings: [] },
    }))

    const result = await runHardnessMission({
      hardness, acquisition, tools, approval, artifacts, judge,
      need: { kind: 'weather', inputs: ['city'], outputs: ['forecast'] }, args: { city: 'Madrid' },
      context: { callId: 'mission-recovery' as never, signal: new AbortController().signal },
    })

    expect(result).toMatchObject({ kind: 'completed', artifact: { id: 'forecast' } })
    expect(tools.execute).toHaveBeenCalledTimes(2)
    expect(hardness.get(descriptor.id)?.status).toBe('quarantined')
    expect(hardness.get(alternate.id)?.status).toBe('verified')
    expect(judge).toHaveBeenCalledOnce()
    await ctx.fiber.dispose()
  })

  it('does not automatically repeat an invocation with an unknown outcome', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const hardness = ctx.get('hardness') as HardnessService
    const acquisition = new AcquisitionRegistry(hardness)
    acquisition.register(async () => descriptor)
    const execute = vi.fn<ToolRuntime['execute']>(async () => { throw new Error('transport disconnected before receipt') })
    try {
      const result = await runHardnessMission({
        hardness, acquisition, tools: { execute },
        approval: { request: async () => ({ kind: 'approved', grants: [] }) },
        artifacts: new ArtifactRuntime(), judge: passingJudge(),
        need: { kind: 'weather' }, args: {},
        context: { callId: 'unknown-outcome' as never, signal: new AbortController().signal },
      })
      expect(result).toMatchObject({ kind: 'blocked', status: 'RECOVERING', nextAction: 'repair_and_replan' })
      expect(execute).toHaveBeenCalledOnce()
      expect(hardness.get(descriptor.id)?.status).not.toBe('quarantined')
      expect(hardness.evidenceFor(descriptor.id)).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('honors the normalized runtime unknown-outcome code without an alternate dispatch', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    const hardness = ctx.get('hardness') as HardnessService
    const acquisition = new AcquisitionRegistry(hardness)
    acquisition.register(async () => descriptor)
    let effects = 0
    ctx.tools.register(defineTool({
      name: 'weather', description: 'Local test of an ambiguous receipt', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute() { effects++; throw new ToolOutcomeUnknownError('receipt disappeared') },
    }))
    try {
      const result = await runHardnessMission({
        hardness, acquisition, tools: ctx.tools, artifacts: new ArtifactRuntime(), judge: passingJudge(),
        approval: { request: async () => ({ kind: 'approved', grants: [] }) },
        need: { kind: 'weather' }, args: {},
        context: { callId: 'unknown-normalized' as never, signal: new AbortController().signal },
      })
      expect(result).toMatchObject({ kind: 'blocked', nextAction: 'repair_and_replan' })
      expect(effects).toBe(1)
      expect(hardness.evidenceFor(descriptor.id)).toEqual([])
      expect(hardness.get(descriptor.id)?.status).not.toBe('quarantined')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('retains the existing artifact when the renderer is missing rather than invoking generation again', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const hardness = ctx.get('hardness') as HardnessService
    const acquisition = new AcquisitionRegistry(hardness)
    acquisition.register(async () => descriptor)
    const execute = vi.fn<ToolRuntime['execute']>(async () => ({ isError: false, value: null, content: [],
      meta: { artifact: { id: 'already-produced', mime: 'video/mp4', data: 'fixture' } } }))
    try {
      const result = await runHardnessMission({
        hardness, acquisition, tools: { execute }, artifacts: new ArtifactRuntime(),
        approval: { request: async () => ({ kind: 'approved', grants: [] }) },
        need: { kind: 'weather' }, args: {}, context: { callId: 'missing-renderer' as never, signal: new AbortController().signal },
      })
      expect(result).toMatchObject({ kind: 'blocked', status: 'WAITING_EXTERNAL', reason: expect.stringContaining('already-produced') as unknown })
      expect(execute).toHaveBeenCalledOnce()
      expect(hardness.get(descriptor.id)?.status).not.toBe('quarantined')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('executes actual registered alternative tools and records only the judged recovery in the terminal journal', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    const hardness = ctx.get('hardness') as HardnessService
    const acquisition = new AcquisitionRegistry(hardness)
    const alternate = { ...descriptor, id: 'tool:weather-alt' as CapabilityId, provider: 'local-alternate', version: '2' }
    acquisition.register(async () => descriptor)
    acquisition.register(async () => alternate)
    const observed: string[] = []
    ctx.tools.register(defineTool({
      name: 'weather',
      description: 'Local failing fixture',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute() { observed.push('weather'); throw new Error('explicit tool failure') },
    }))
    ctx.tools.register(defineTool({
      name: 'weather-alt',
      description: 'Local alternate fixture',
      parameters: {},
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
        presentationMeta: (_args, value) => ({ artifact: { id: 'forecast', mime: 'text/plain', data: value } }),
      },
      async execute() { observed.push('weather-alt'); return 'sunny' },
    }))
    const artifacts = new ArtifactRuntime()
    artifacts.register('text/plain', artifact => ({ kind: 'text', artifactId: artifact.id }))
    const session = ctx.sessions.create(SessionId('strategy-verification'), { meta: {} })
    try {
      const result = await runHardnessMission({
        hardness, acquisition, tools: ctx.tools, artifacts, judge: passingJudge(),
        approval: { request: async () => ({ kind: 'approved', grants: [] }) },
        need: { kind: 'weather' }, args: {},
        context: { callId: 'strategy-verification' as never, signal: new AbortController().signal, agent: { session } as never },
      })
      expect(result.kind).toBe('completed')
      expect(observed).toEqual(['weather', 'weather-alt'])
      const recovered = recoverCurrentMissionKernelSession(session.events, 'strategy-verification' as never, 1)
      expect(recovered?.status).toBe('DONE')
      expect(recovered?.learnings.filter(item => item.verification === 'verified')).toEqual([{
        fingerprint: 'tool-result:tool:weather',
        solution: 'Verified alternate route: capability:tool:weather-alt@2',
        evidence: ['mission:strategy-verification:tool:weather-alt:passed', 'forecast'],
        verification: 'verified',
      }])
      expect(recovered?.learnings.some(item => item.verification === 'hypothesis')).toBe(true)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('records approval authority when the broker denies execution', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const hardness = ctx.get('hardness') as HardnessService
    const acquisition = new AcquisitionRegistry(hardness)
    acquisition.register(async need => need.kind === 'weather' ? descriptor : undefined)
    const session = { events: [], append: vi.fn() }

    const result = await runHardnessMission({
      hardness,
      acquisition,
      tools: { execute: vi.fn() },
      approval: { request: vi.fn(async () => ({ kind: 'denied' as const, reason: 'user declined' })) },
      artifacts: new ArtifactRuntime(),
      need: { kind: 'weather' },
      args: {},
      context: { callId: 'mission-approval-denied' as never, signal: new AbortController().signal, agent: { session } as never },
    })

    expect(result).toMatchObject({ kind: 'blocked', reason: 'user declined' })
    expect(session.append).toHaveBeenCalledWith('hardness/kernel', expect.objectContaining({
      kind: 'authority-conflict',
      status: 'ACTIVE',
      conflict: expect.objectContaining({ left: 'approval', right: 'executor', winningAuthority: 'approval' }),
    }))
    await ctx.fiber.dispose()
  })

  it('does not close or promote a mission when no judge is available', async () => {
    const ctx = new Context()
    await ctx.plugin(HardnessRegistry)
    const hardness = ctx.get('hardness') as HardnessService
    const acquisition = new AcquisitionRegistry(hardness)
    acquisition.register(async need => need.kind === 'weather' ? descriptor : undefined)
    const approval = { request: vi.fn(async () => ({ kind: 'approved' as const, grants: [] })) }
    const artifacts = new ArtifactRuntime()
    artifacts.register('text/plain', artifact => ({ kind: 'text', artifactId: artifact.id }))

    const result = await runHardnessMission({
      hardness, acquisition,
      tools: { execute: vi.fn(async () => ({ isError: false as const, value: null, content: [], meta: { artifact: { id: 'forecast', mime: 'text/plain', data: 'sunny' } } })) },
      approval, artifacts,
      need: { kind: 'weather' }, args: {},
      context: { callId: 'mission-no-judge' as never, signal: new AbortController().signal },
    })

    expect(result).toMatchObject({ kind: 'blocked', reason: expect.stringContaining('independent judge') as unknown })
    expect(hardness.get(descriptor.id)?.status).not.toBe('verified')
    await ctx.fiber.dispose()
  })
})
