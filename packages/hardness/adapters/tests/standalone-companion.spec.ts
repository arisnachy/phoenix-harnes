import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProactivityExecutor } from '../src/proactivity-runtime.ts'
import { JsonProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(path => rm(path, { force: true, recursive: true })))
})

const now = new Date('2026-12-30T22:00:00.000Z')
const request = {
  title: 'Review system health', instruction: 'Review local resource status',
  runAt: now.toISOString(), createdBy: 'user' as const, delivery: 'work' as const,
  executionPolicy: 'companion-local' as const, recurrence: { kind: 'interval' as const, everyMs: 300_000 },
}

function fixture(privateRoot = false, failCreate = false) {
  const privateAgent = { id: 'private-chat', ctx: { tools: { schemas: () => [{ name: 'read' }] } } }
  const owned = { id: 'background-owned', ctx: { tools: { schemas: () => [
    { name: 'system_environment_inspect' }, { name: 'read' }, { name: 'session_search' },
    { name: 'gmail_send' }, { name: 'local_video_generation' }, { name: 'bash' },
  ] } }, whenIdle: async () => {} }
  const dispose = vi.fn(async () => {})
  const create = vi.fn(async () => {
    if (failCreate) throw new Error('factory unavailable')
    return { agent: owned, dispose }
  })
  const start = vi.fn(async () => ({
    result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'Verified resource status' }] }),
    dispose: async () => {},
  }))
  const roots = vi.fn(() => privateRoot ? [privateAgent] : [])
  const registry = { get: () => undefined, roots, list: roots, create }
  const executor = createProactivityExecutor(registry as never,
    { getProvider: () => ({ capabilities: { toolFilter: true, persona: true } }), start } as never,
    { pollMs: 1000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000 })
  return { executor, create, start, owned, privateAgent, dispose, roots }
}

describe('standalone scheduled companion work', () => {
  it('runs a durable user-authorized occurrence after a cold start with no open chat', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'phoenix-global-task-'))
    dirs.push(dir)
    const ledger = join(dir, 'tasks.json')
    const original = new ProactivityEngine(new JsonProactivityStore(ledger), { execute: async () => ({}) })
    const task = await original.create(request)
    const first = fixture()
    const restarted = new ProactivityEngine(new JsonProactivityStore(ledger), first.executor)
    await restarted.runDue(now)
    expect(first.create).toHaveBeenCalledWith(expect.objectContaining({
      meta: { origin: 'subagent' }, agentOptions: { provider: 'phoenix-local', model: 'phoenix-local' },
    }))
    expect(first.start).toHaveBeenCalledWith('spawn', expect.objectContaining({
      parent: first.owned, toolFilter: { allow: ['system_environment_inspect'] },
    }))
    expect(first.dispose).toHaveBeenCalledOnce()
    const completed = await restarted.get(task.id)
    expect(completed?.history).toMatchObject([{ scheduledFor: task.nextRunAt, status: 'completed' }])
    const second = fixture()
    const coldAgain = new ProactivityEngine(new JsonProactivityStore(ledger), second.executor)
    await coldAgain.runDue(now)
    expect(second.start).not.toHaveBeenCalled()
    await coldAgain.runDue(new Date(now.getTime() + 300_000))
    expect(second.start).toHaveBeenCalledOnce()
    expect((await coldAgain.get(task.id))?.history).toHaveLength(2)
  })
  it('does not borrow the first private session even when one exists', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'phoenix-global-task-'))
    dirs.push(dir)
    const f = fixture(true)
    const engine = new ProactivityEngine(new JsonProactivityStore(join(dir, 'tasks.json')), f.executor)
    await engine.create(request)
    await engine.runDue(now)
    expect(f.roots).not.toHaveBeenCalled()
    expect(f.start).toHaveBeenCalledWith('spawn', expect.objectContaining({ parent: f.owned }))
  })
  it('parks the occurrence if the isolated coordinator cannot be created, never substituting another chat', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'phoenix-global-task-'))
    dirs.push(dir)
    const f = fixture(true, true)
    const engine = new ProactivityEngine(new JsonProactivityStore(join(dir, 'tasks.json')), f.executor)
    const task = await engine.create(request)
    await engine.runDue(now)
    expect(f.start).not.toHaveBeenCalled()
    expect(f.roots).not.toHaveBeenCalled()
    expect(await engine.get(task.id)).toMatchObject({ status: 'scheduled', history: [], nextRunAt: task.nextRunAt })
  })
})
