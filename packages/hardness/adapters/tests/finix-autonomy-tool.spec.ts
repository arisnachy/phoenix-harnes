import { describe, expect, it, vi } from 'vitest'
import { MemoryProactivityStore, ProactivityEngine, type ProactivityExecution } from '../src/proactivity-engine.ts'
import { createFinixAutonomyTool } from '../src/finix-autonomy-tool.ts'

const now = new Date('2026-12-30T22:40:00.000Z')
const request = {
  title: 'Finix iniciativa propia', instruction: 'Busca ideas útiles para mejorar mi trabajo.',
  createdBy: 'user' as const, delivery: 'work' as const, executionPolicy: 'companion-local' as const,
  companionInitiative: true as const, targetAgentId: 'owner-chat', runAt: now.toISOString(),
  recurrence: { kind: 'interval' as const, everyMs: 600_000 }, catchUp: 'latest' as const,
}

describe('durable creative initiative and live user steering', () => {
  it('keeps one approved recurring initiative and rejects different duplicate goals or conversation scope', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
    const task = await engine.create(request)
    expect(task.initiative).toEqual({ revision: 0, guidance: [] })
    expect((await engine.create(request)).id).toBe(task.id)
    await expect(engine.create({ ...request, instruction: 'Different goal' })).rejects.toThrow()
    await expect(engine.create({ ...request, targetAgentId: 'other-chat' })).rejects.toThrow()
    expect(await engine.list()).toHaveLength(1)
    await expect(engine.steerInitiative(task.id, 'other-chat', 'Change scope')).rejects.toThrow()
    expect((await engine.get(task.id))?.initiative).toEqual({ revision: 0, guidance: [] })
  })

  it('records a correction while running and resumes that same occurrence rather than accepting stale output', async () => {
    let begin!: () => void
    let finish!: (result: { summary: string }) => void
    let calls = 0
    const started = new Promise<void>((resolve) => { begin = resolve })
    const store = new MemoryProactivityStore()
    const engine = new ProactivityEngine(store, {
      execute: vi.fn(async (execution:ProactivityExecution) => {
        calls++
        if (calls === 1) { begin(); return new Promise<{ summary: string }>((resolve) => { finish = resolve }) }
        expect(execution.task.initiative?.guidance).toEqual(['Prioriza herramientas de archivos.'])
        expect(execution.task.initiative?.checkpoint).toContain('Idea provisional')
        return { summary: 'Nueva propuesta basada en la corrección.' }
      }),
    })
    const task = await engine.create(request)
    const pass = engine.runDue(now)
    await started
    expect((await engine.get(task.id))?.status).toBe('running')
    const steered = await engine.steerInitiative(task.id, 'owner-chat', 'Prioriza herramientas de archivos.')
    expect(steered.initiative?.revision).toBe(1)
    finish({ summary: 'Idea provisional anterior al cambio' })
    await pass
    const parked = await engine.get(task.id)
    expect(parked).toMatchObject({ status: 'scheduled', nextRunAt: task.nextRunAt, history: [],
      initiative:{ revision:1, checkpoint:'Idea provisional anterior al cambio' } })
    await engine.runDue(now)
    expect(calls).toBe(2)
    expect((await engine.get(task.id))?.history).toMatchObject([{ status:'completed', scheduledFor:task.nextRunAt }])
    const recovered = new ProactivityEngine(store, { execute: async () => ({}) })
    expect((await recovered.get(task.id))?.initiative?.guidance).toEqual(['Prioriza herramientas de archivos.'])
  })

  it('cannot create an initiative through non-user, one-shot, external or unbound policy', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
    for (const bad of [
      { createdBy:'harness' }, { recurrence:{ kind:'once' } }, { delivery:'email' },
      { targetAgentId:undefined }, { companionLocalVideo:true },
    ]) await expect(engine.create({ ...request, ...bad } as never)).rejects.toThrow()
    expect(await engine.list()).toHaveLength(0)
  })

  it('exposes the native tool and starts a scoped, persistent mission, not an immediate claimed completion', async () => {
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => ({}) })
    const tool = createFinixAutonomyTool(engine)
    const args = { operation:'start', goal:'Encuentra y prueba ideas nuevas para mejores herramientas.', everyMinutes:10 }
    await expect(tool.execute(args,{} as never)).rejects.toThrow()
    const receipt = await tool.execute(args,{ agent:{ id:'owner-chat' } } as never)
    expect(receipt).toMatchObject({ status:'scheduled', queued:true, execution_policy:'companion-local', initiative:true })
    const tasks = await engine.list()
    expect(tasks[0]).toMatchObject({ targetAgentId:'owner-chat', createdBy:'user', recurrence:{ kind:'interval', everyMs:600_000 } })
    const result = await tool.execute({ operation:'steer', guidance:'Mantén el enfoque universal.' },{ agent:{ id:'owner-chat' } } as never)
    expect(result).toMatchObject({ status:'scheduled', revision:1 })
    await expect(tool.execute({ operation:'steer', guidance:'Cambiar otra tarea.' },{ agent:{ id:'unrelated' } } as never)).rejects.toThrow()
  })
})
