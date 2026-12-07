import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@phoenix-ai/cordis'
import AgentRegistry from '@phoenix-ai/dsh-agent'
import LlmRuntime from '@phoenix-ai/dsh-llm'
import SessionStore from '@phoenix-ai/dsh-session'
import Storage from '@phoenix-ai/dsh-storage'
import { DomainFacility } from '@phoenix-ai/dsh-storage-domain'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import WorkspaceRegistry from '@phoenix-ai/dsh-workspace'
import { expect, it } from 'vitest'
import AgentLoop from '../../../core/agent-loop/src/index.ts'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import SystemPrompt from '../../../core/system-prompt/src/index.ts'
import JsonlSessionPersistence from '../../../session/session-persistence-jsonl/src/index.ts'
import { JsonStorageBackend } from '../../../storage/storage-json/src/index.ts'
import { createFinixPrivateChat } from '../src/finix-private-chat.ts'
import { createFinixSessionOwner } from '../src/finix-session-owner.ts'

async function host(root: string, adapter: MockAdapter) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'sessions') })
  await ctx.plugin(Storage)
  ctx.storage.backend.register('disk', new JsonStorageBackend(join(root, 'domain')))
  const domain = new DomainFacility(ctx, { backend: 'disk', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(WorkspaceRegistry)
  ctx.llm.registerAdapter(['phoenix-local'], adapter)
  const owner = createFinixSessionOwner(ctx)
  return { ctx, owner, chat: createFinixPrivateChat(ctx, owner) }
}

it('continues an accepted unclaimed private draft once after reopening its durable workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'finix-private-reopen-'))
  const signal = new AbortController().signal
  const text = 'Verifica la nota sintética guardada'
  const attempt = 'd'.repeat(32)
  let first: Awaited<ReturnType<typeof host>> | undefined
  let second: Awaited<ReturnType<typeof host>> | undefined
  try {
    const workspace = join(root, 'workspace')
    await mkdir(workspace)
    const sleeping = new MockAdapter([])
    first = await host(root, sleeping)
    const { id: workspaceId } = await first.ctx.workspaceRegistry.create(workspace)
    const agent1 = await first.owner.open(workspaceId)
    // Simulate a Host boundary that has accepted a wake but has not yet
    // admitted the message to any inference. Teardown aborts maintenance.
    const maintenance = agent1.runMaintenance(abort => new Promise<void>(resolve => {
      abort.addEventListener('abort', () => resolve(), { once: true })
    }))
    const draft = { workspaceId, text, attempt }
    const allowed = (candidate: typeof workspaceId) => candidate === workspaceId
    const receipt = await first.chat('send', draft, signal, allowed)
    expect(receipt).toMatchObject({ ok: true, value: { accepted: true } })
    expect(agent1.inbox.nextTurn).toHaveLength(1)
    const sessionId = agent1.id
    await first.ctx.fiber.dispose()
    await maintenance
    first = undefined
    expect(sleeping.requests).toHaveLength(0)

    const receiving = new MockAdapter([textResponse('Respuesta local recuperada')])
    second = await host(root, receiving)
    expect(await second.chat('feed', { workspaceId }, signal, () => false))
      .toMatchObject({ ok: false, error: { code: 'workspace-not-found' } })
    expect(await second.chat('availability', { workspaceId }, signal, allowed))
      .toEqual({ ok: true, value: { available: true } })
    expect(receiving.requests).toHaveLength(0)
    const [a, b] = await Promise.all([
      second.chat('feed', { workspaceId }, signal, allowed),
      second.chat('send', draft, signal, allowed),
    ])
    expect(a.ok).toBe(true)
    expect(b).toEqual(receipt)
    const agent2 = await second.owner.open(workspaceId)
    expect(agent2.id).toBe(sessionId)
    await agent2.whenIdle()
    expect(receiving.requests).toHaveLength(1)
    expect(receiving.requests[0]?.provider).toBe('phoenix-local')
    expect(agent2.session.events.filter(event => event.type === 'user/message')).toHaveLength(1)
    expect(await second.chat('feed', { workspaceId }, signal, allowed)).toMatchObject({
      ok: true, value: { rows: [{ text, status: 'completed', answer: 'Respuesta local recuperada' }] },
    })
    expect(await second.chat('send', draft, signal, allowed)).toEqual(receipt)
    expect(receiving.requests).toHaveLength(1)
  } finally {
    await second?.ctx.fiber.dispose()
    await first?.ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
}, 10_000)

it('resumes only the queued private draft, not the earlier claimed turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'finix-private-interrupted-'))
  const signal = new AbortController().signal
  let first: Awaited<ReturnType<typeof host>> | undefined
  let second: Awaited<ReturnType<typeof host>> | undefined
  try {
    const workspace = join(root, 'workspace')
    await mkdir(workspace)
    const interrupted = new MockAdapter(['hang'])
    first = await host(root, interrupted)
    const { id: workspaceId } = await first.ctx.workspaceRegistry.create(workspace)
    const allow = (candidate: typeof workspaceId) => candidate === workspaceId
    const original = { workspaceId, text: 'Primer turno sintético', attempt: 'a'.repeat(32) }
    const next = { workspaceId, text: 'Segundo turno sintético', attempt: 'b'.repeat(32) }
    const originalReceipt = await first.chat('send', original, signal, allow)
    expect(originalReceipt).toMatchObject({ ok: true, value: { accepted: true } })
    const agent1 = await first.owner.open(workspaceId)
    expect(agent1.inbox.nextTurn).toHaveLength(0)
    const queuedReceipt = await first.chat('send', next, signal, allow)
    expect(queuedReceipt).toMatchObject({ ok: true, value: { accepted: true } })
    expect(agent1.inbox.nextTurn).toHaveLength(1)
    await first.ctx.fiber.dispose()
    first = undefined

    const restored = new MockAdapter([textResponse('Solo continuó el segundo')])
    second = await host(root, restored)
    expect(await second.chat('feed', { workspaceId }, signal, allow)).toMatchObject({ ok: true })
    const agent2 = await second.owner.open(workspaceId)
    await agent2.whenIdle()
    expect(restored.requests).toHaveLength(1)
    expect(agent2.session.events.filter(event => event.type === 'user/message').map(event => event.data.content)).toEqual([
      [{ type: 'text', text: original.text }], [{ type: 'text', text: next.text }],
    ])
    const feed = await second.chat('feed', { workspaceId }, signal, allow)
    if (!feed.ok) throw new Error('Recovered feed unavailable')
    expect(feed.value).toMatchObject({ rows: [
      { text: original.text, status: expect.stringMatching(/^(failed|partial)$/u) },
      { text: next.text, status: 'completed', answer: 'Solo continuó el segundo' },
    ] })
    expect(await second.chat('send', original, signal, allow)).toEqual(originalReceipt)
    expect(await second.chat('send', next, signal, allow)).toEqual(queuedReceipt)
    expect(restored.requests).toHaveLength(1)
  } finally {
    await second?.ctx.fiber.dispose()
    await first?.ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
}, 10_000)
