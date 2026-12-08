import type { Context } from '@phoenix-ai/cordis'
import { SessionId } from '@phoenix-ai/dsh-session'
import { WorkspaceId } from '@phoenix-ai/dsh-workspace'
import { expect, it, vi } from 'vitest'
import { createFinixSessionOwner } from '../src/finix-session-owner.ts'

const workspaceId = WorkspaceId('finix-workspace')
const id = SessionId('session-finix-fixture')
const cwd = '/synthetic-finix-space'
const header = { version: 0 as const, createdAt: 1, id, cwd }
const local = { provider: 'phoenix-local', model: 'phoenix-local', requiredProvider: 'phoenix-local', preserveFollowupOnDispose: true }

function setupFixture() {
  const registered = new Map<string, unknown>()
  const stored = new Map<string, typeof header>()
  const dispose = vi.fn(async () => { registered.delete(id) })
  const handlers = {
    get: vi.fn((candidate: string) => registered.get(candidate)),
    create: vi.fn(async ({ sessionId }: { sessionId: string; setup: (ctx: Context) => unknown }) => {
      const agent = { id: sessionId, session: { id: sessionId, header }, options: local, wakeRetainedFollowup: vi.fn() }
      registered.set(sessionId, agent)
      return { agent, dispose }
    }),
    resume: vi.fn(async ({ resumeSessionId }: { resumeSessionId: string }) => {
      const agent = { id: resumeSessionId, session: { id: resumeSessionId, header }, options: local, wakeRetainedFollowup: vi.fn() }
      registered.set(resumeSessionId, agent)
      return { agent, dispose }
    }),
  }
  const workspace = { id: workspaceId, path: cwd }
  const reserveFinixSession = vi.fn(async () => id)
  const persistence = { list: vi.fn(async () => [...stored.values()]) }
  const ctx = {
    get: (name: string) => name === 'sessionPersistence' ? persistence : undefined,
    workspaceRegistry: {
      get: (candidate: string) => candidate === workspaceId ? workspace : undefined,
      reserveFinixSession,
    },
    agents: handlers,
    sessions: { get: () => undefined },
    effect: vi.fn(),
  } as unknown as Context
  return { ctx, handlers, registered, stored, dispose, reserveFinixSession, workspace }
}

it('opens one workspace-owned local agent and uses the same options on cold resume', async () => {
  const first = setupFixture()
  const owner = createFinixSessionOwner(first.ctx)
  const [one, two] = await Promise.all([owner.open(workspaceId), owner.open(workspaceId)])
  expect(one).toBe(two)
  expect(one.id).toBe(id)
  expect(first.handlers.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    sessionId: id, meta: { cwd }, agentOptions: local, setup: expect.any(Function) as unknown,
  }))
  expect(first.handlers.resume).not.toHaveBeenCalled()

  const second = setupFixture()
  second.stored.set(id, header)
  const resumed = await createFinixSessionOwner(second.ctx).open(workspaceId)
  expect(resumed.id).toBe(id)
  expect(second.handlers.resume).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    resumeSessionId: id, agentOptions: local, setup: expect.any(Function) as unknown,
  }))
  expect(second.handlers.create).not.toHaveBeenCalled()
})

it('does not adopt a coincident live agent or a stored session from another workspace', async () => {
  const first = setupFixture()
  first.registered.set(id, { id, session: { id, header }, options: local })
  await expect(createFinixSessionOwner(first.ctx).open(workspaceId)).rejects.toThrow(/another owner/u)
  expect(first.handlers.create).not.toHaveBeenCalled()
  expect(first.handlers.resume).not.toHaveBeenCalled()

  const second = setupFixture()
  second.stored.set(id, { ...header, cwd: '/different-synthetic-space' })
  await expect(createFinixSessionOwner(second.ctx).open(workspaceId)).rejects.toThrow(/workspace identity mismatch/u)
  expect(second.handlers.create).not.toHaveBeenCalled()
  expect(second.handlers.resume).not.toHaveBeenCalled()
})

it('installs a separate persona and denies tools before the agent is published', async () => {
  const fixture = setupFixture()
  await createFinixSessionOwner(fixture.ctx).open(workspaceId)
  const options = fixture.handlers.create.mock.calls[0]?.[0]
  if (options === undefined) throw new Error('Finix agent factory was not called')
  const restrict = vi.fn()
  const guard = vi.fn<(callback: () => string) => void>()
  const section = vi.fn()
  const scope = {
    agent: { session: { header } },
    tools: { restrict, guard },
    systemPrompt: { section },
  }
  options.setup(scope as unknown as Context)
  expect(restrict).toHaveBeenCalledExactlyOnceWith({ allow: [] })
  expect(guard.mock.calls[0]?.[0]()).toMatch(/Tools are not enabled/u)
  expect(section).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    name: 'deployment:persona', text: expect.stringContaining('You are Finix') as unknown,
  }))
  expect(() => options.setup({
    ...scope, agent: { session: { header: { ...header, cwd: '/different-synthetic-space' } } },
  } as unknown as Context)).toThrow(/workspace identity mismatch/u)
  expect(restrict).toHaveBeenCalledOnce()
})


it('does not reuse a warm owner after its workspace path changes', async () => {
  const fixture = setupFixture()
  const owner = createFinixSessionOwner(fixture.ctx)
  await owner.open(workspaceId)
  fixture.workspace.path = '/synthetic-replacement'
  await expect(owner.open(workspaceId)).rejects.toThrow(/workspace identity mismatch/u)
  expect(fixture.handlers.create).toHaveBeenCalledOnce()
})
