import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { JsonProactivityStore, MemoryProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
import { createFinixDelegateTool } from '../src/proactivity-tools.ts'
import { parseFinixChat } from '../src/proactivity-rpc-input.ts'
describe('Finix direct chat admission', () => {
  it('targets the actual conversation, using the host clock and local route', () => {
    expect(parseFinixChat({ sessionId:'session-1',instruction:'Hola' },0)).toMatchObject({
      targetAgentId:'session-1', instruction:'Hola', runAt:'1970-01-01T00:00:00.000Z',
      createdBy:'user', executionPolicy:'companion-local', delivery:'work', attentionMode:'result',
    })
  })
  it('rejects attempts to supply a provider, external delivery, or an empty message', () => {
    expect(() => parseFinixChat({ sessionId:'session-1',instruction:'Hola',provider:'remote' })).toThrow()
    expect(() => parseFinixChat({ sessionId:'session-1',instruction:'Hola',delivery:'email' })).toThrow()
    expect(() => parseFinixChat({ sessionId:'../x',instruction:'Hola' })).toThrow()
    expect(() => parseFinixChat({ sessionId:'session-1',instruction:' ' })).toThrow()
  })
})

it('creates an explicit persistent local mission without widening permissions', () => {
  expect(parseFinixChat({ sessionId:'session-1',instruction:'misión: mejorar PHOENIX' },0)).toMatchObject({
    instruction:'mejorar PHOENIX', recurrence:{ kind:'interval',everyMs:3600_000 }, catchUp:'latest', executionPolicy:'companion-local', delivery:'work',
  })
  expect(parseFinixChat({ sessionId:'session-1',instruction:'misión cada 6 horas: revisar CI' },0).recurrence).toEqual({ kind:'interval',everyMs:21600_000 })
  expect(parseFinixChat({ sessionId:'session-1',instruction:'quiero una misión' },0).recurrence).toBeUndefined()
  expect(() => parseFinixChat({ sessionId:'session-1',instruction:'misión cada 0 horas: revisar' })).toThrow()
  expect(() => parseFinixChat({ sessionId:'session-1',instruction:'misión:' })).toThrow()
})


it('persists a one-time Kira handoff separately from an identical recurring Finix mission', async () => {
  const root = await mkdtemp(join(tmpdir(), 'finix-handoff-'))
  const path = join(root, 'tasks.json')
  const executor = { execute: async () => ({ summary: 'Synthetic local result' }) }
  let next = 0
  const newEngine = (): ProactivityEngine => new ProactivityEngine(
    new JsonProactivityStore(path), executor, { id: () => `fixture-${++next}` },
  )
  try {
    const title = 'Revisar evidencia sintética'
    const args = { title, instruction: title }
    const context = { agent: { id: 'session-kira' } } as never
    const engine = newEngine()
    const recurring = await engine.create(parseFinixChat({
      sessionId: 'session-kira', instruction: 'misión: ' + title,
    }, Date.now() + 3_600_000))
    const delegated = await createFinixDelegateTool(engine).execute(args, context)
    expect(delegated).toMatchObject({
      id: 'fixture-2', recurrence: { kind: 'once' }, status: 'scheduled', delivery: 'work', execution_policy: 'companion-local',
    })
    const restarted = newEngine()
    expect(await createFinixDelegateTool(restarted).execute(args, context)).toEqual(delegated)
    expect(await restarted.get(recurring.id)).toMatchObject({ recurrence: { kind: 'interval', everyMs: 3_600_000 } })
    expect(await restarted.get('fixture-2')).toMatchObject({ targetAgentId: 'session-kira', recurrence: { kind: 'once' } })
    expect(await restarted.list()).toHaveLength(2)
    await restarted.runDue(new Date())
    expect(await newEngine().get('fixture-2')).toMatchObject({
      status: 'completed', history: [expect.objectContaining({ summary: 'Synthetic local result' })],
    })
    expect(await newEngine().get(recurring.id)).toMatchObject({ status: 'scheduled', history: [] })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('commits one durable handoff for simultaneous retries and preserves separate sessions', async () => {
  const store = new MemoryProactivityStore()
  const engine = new ProactivityEngine(store, { execute: async () => ({}) })
  const tool = createFinixDelegateTool(engine)
  const args = { title: 'Revisar pruebas', instruction: 'Revisar las pruebas sintéticas' }
  const sessionA = { agent: { id: 'kira-a' } } as never
  const sessionB = { agent: { id: 'kira-b' } } as never
  const [original, retry, separate] = await Promise.all([
    tool.execute(args, sessionA), tool.execute(args, sessionA), tool.execute(args, sessionB),
  ])
  expect(retry).toEqual(original)
  expect(separate).not.toEqual(original)
  const saved = await store.load()
  expect(saved.tasks.map(task => task.targetAgentId)).toEqual(['kira-a', 'kira-b'])
})
