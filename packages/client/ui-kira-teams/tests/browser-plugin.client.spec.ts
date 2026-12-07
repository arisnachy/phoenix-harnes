// @vitest-environment jsdom
/** ui-kira-teams browser half: activity seat registration, injected actions, lineage read model. */
import { Context } from '@phoenix-ai/cordis'
import { stubSettingsScope } from '@phoenix-ai/dsh-client-test-runtime'
import { describe, expect, it, vi } from 'vitest'
import {
  SlotRegistry, type SessionId, type SessionListState,
  type SessionSummary, type SubagentAddress,
} from '@phoenix-ai/dsh-client-runtime/client'
import { apply as applyLocale, inject as localeInject } from '@phoenix-ai/dsh-client-locale/client'
import {
  activityKeyOf, activityOf, agentNameOf, agentRoleKeyOf,
  KiraTeamsDock, lineageMembers, statusKeyOf,
} from '../src/client/KiraTeamsDock.tsx'
import { KiraTeamMessageView, teamIdentityOf } from '../src/client/TeamChatMessage.tsx'
import { agentAvatarKind } from '../src/client/ModelActivityAvatar.tsx'
import { apply, inject } from '../src/client/index.ts'

function summary(partial: Partial<SessionSummary> & { id: SessionId }): SessionSummary {
  return {
    displayTitle: partial.id,
    running: false,
    updatedAt: 0,
    ...partial,
  } as SessionSummary
}

const sid = (id: string) => id as SessionId

/** Fake root sessions face for dock actions. */
function sessionsWith(sessions: SessionSummary[], current?: SessionId) {
  const byId: Record<string, SessionSummary> = {}
  for (const s of sessions) byId[s.id] = s
  let snapshot = {
    ids: sessions.map(s => s.id), byId, current,
    subagentsByParent: {}, jobsBySession: {}, phase: 'ready',
  } as unknown as SessionListState
  const actionCalls: { method: string; args: unknown[] }[] = []
  const listeners = new Set<() => void>()
  return {
    select(id: SessionId) {
      snapshot = { ...snapshot, current: id }
      for (const listener of listeners) listener()
    },
    list: {
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    actionCalls,
    openSubagent: (address: SubagentAddress) => {
      actionCalls.push({ method: 'openSubagent', args: [address] })
    },
    refreshSubagents: (parentSessionId: SessionId) => {
      actionCalls.push({ method: 'refreshSubagents', args: [parentSessionId] })
      return Promise.resolve()
    },
  }
}

async function provideSlotFaces(ctx: Context): Promise<void> {
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({
    name: 'root',
    children: {
      'shell.workspace': { kind: 'list', scope: 'root' },
      'shell.overlay': { kind: 'list', scope: 'root' },
      'conversation.side.activity': { kind: 'list', scope: 'root' },
      'conversation.chat.message-actions': { kind: 'list', scope: 'session' },
      'conversation.chat.message-author': { kind: 'list', scope: 'session' },
      'conversation.input.dock': { kind: 'list', scope: 'session' },
      'conversation.chat.node': { kind: 'keyed', scope: 'session' },
    },
  } as never, () => null)
}

/** Boot the plugin over fake sessions and slot faces. */
async function fullBench(sessions: SessionSummary[], current?: SessionId) {
  const ctx = new Context()
  const face = sessionsWith(sessions, current)
  const scope = vi.fn((id: SessionId) => id === current ? { id } : undefined)
  ctx.provide('sessions', { ...face, scope })
  const teamRpc = { call: vi.fn() }
  ctx.provide('connection', { api: { settings: {} }, rpc: teamRpc, isLoopback: false } as never)
  type Message = { senderKind: string; senderId: string; senderName: string }
  type Failure = { ok: false; error: { message: string } }
  type ReadResult = { ok: true; value: { messages: Message[]; participants: Array<{ id: string; name: string }> } } | Failure
  type ReplyResult = { ok: true; value: { messageId: string; queued?: boolean } } | Failure
  type ReactionResult = { ok: true; value: undefined } | Failure
  const agentTeams = {
    chatMessages: vi.fn(async (_request: { sessionId: SessionId }): Promise<ReadResult> => ({
      ok: true,
      value: { messages: [], participants: [{ id: 'c1', name: 'Zenith' }, { id: 'c2', name: 'Argo' }] },
    })),
    chatReply: vi.fn(async (_request: unknown): Promise<ReplyResult> => ({ ok: true, value: { messageId: 'reply' } })),
    chatReact: vi.fn(async (): Promise<ReactionResult> => ({ ok: true, value: undefined })),
  }
  ctx.provide('remote', { $on: () => () => {}, agentTeams } as never)
  ctx.provide('remote.agentTeams', agentTeams as never)
  const setDraft = vi.fn<(draft: string) => void>()
  ctx.provide('conversation', { input: { for: () => ({ setDraft, state: { getSnapshot: () => ({ draft: 'existing draft' }) } }) } } as never)
  ctx.provide('settingsScope', { bind: () => stubSettingsScope().scope } as never)
  const layout = {
    toggleSidebar() {},
    openDetails() {},
    closeDetails() {},
    setWorkspaceOccupant() {},
    getWorkspaceOccupancy: () => ({ subagent: false, cordis: false }),
    subscribeWorkspaceOccupancy: () => () => {},
  }
  ctx.provide('layout', layout as never)
  await provideSlotFaces(ctx)
  await ctx.plugin({ inject: localeInject, apply: applyLocale }).await()
  await ctx.plugin({ inject: [...inject], apply }).await()
  return { face, ctx, layout, agentTeams, teamRpc, setDraft }
}

const FAMILY: SessionSummary[] = [
  summary({ id: sid('root'), displayTitle: 'Misión raíz', running: true }),
  summary({
    id: sid('c1'),
    parentId: sid('root'),
    origin: 'subagent',
    displayTitle: 'VEGA-1',
    running: true,
    agentPreset: 'luna',
    projectionValues: {
      subagentActivity: {
        provider: 'openai-codex',
        model: 'gpt-5.6-luna',
        phase: 'running-tools',
      },
    },
  }),
  summary({ id: sid('g1'), parentId: sid('c1'), origin: 'subagent', displayTitle: 'nieto', running: false }),
  summary({ id: sid('c2'), parentId: sid('root'), origin: 'subagent', displayTitle: 'CONSTELACIÓN-2', running: false }),
  summary({ id: sid('x1'), parentId: sid('other'), origin: 'subagent', displayTitle: 'otro-equipo', running: true }),
  summary({ id: sid('f1'), parentId: sid('root'), displayTitle: 'fork-ordinario', running: true }),
]

describe('lineageMembers', () => {
  it('reads the durable child model activity projection', () => {
    const child = FAMILY.find(item => item.id === sid('c1'))!
    expect(activityOf(child)).toEqual({
      provider: 'openai-codex',
      model: 'gpt-5.6-luna',
      phase: 'running-tools',
    })
    expect(agentNameOf(child)).toBe('Argo')
    expect(agentNameOf(FAMILY.find(item => item.id === sid('c2'))!)).toBe('Argo')
  })

  it('maps activity phases to visible status labels without exposing prompts', () => {
    const verifying = summary({
      id: sid('verifying'), parentId: sid('root'), origin: 'subagent', running: true,
      projectionValues: { subagentActivity: { model: 'gpt-5.6-luna', phase: 'verifying' } },
    })
    const preparing = summary({ id: sid('preparing'), parentId: sid('root'), origin: 'subagent', running: true })
    const waiting = summary({
      id: sid('waiting'), parentId: sid('root'), origin: 'subagent',
      running: false, pendingInteraction: 'question',
    })
    const done = summary({ id: sid('done'), parentId: sid('root'), origin: 'subagent', running: false })
    expect(statusKeyOf(FAMILY.find(item => item.id === sid('c1'))!)).toBe('status.tools')
    expect(statusKeyOf(verifying)).toBe('status.verifying')
    expect(statusKeyOf(preparing)).toBe('status.running')
    expect(statusKeyOf(waiting)).toBe('status.waiting')
    expect(statusKeyOf(done)).toBe('status.done')
  })

  it('derives a visible team role from the durable subagent label', () => {
    const judge = summary({
      id: sid('judge'), parentId: sid('root'), origin: 'subagent', running: true,
      projectionValues: {
        subagent: { mode: 'continuable', label: 'Juez de calidad', seq: 1 },
        subagentActivity: { phase: 'verifying' },
      },
    })
    const researcher = summary({
      id: sid('research'), parentId: sid('root'), origin: 'subagent', running: true,
      projectionValues: {
        subagent: { mode: 'continuable', label: 'Investigador de referencias', seq: 2 },
        subagentActivity: { phase: 'running-tools' },
      },
    })
    const generic = summary({ id: sid('generic'), parentId: sid('root'), origin: 'subagent', running: true })
    expect(agentRoleKeyOf(judge)).toBe('role.judge')
    expect(agentRoleKeyOf(researcher)).toBe('role.researcher')
    expect(agentRoleKeyOf(generic)).toBe('role.agent')
  })

  it('exposes the current action independently from the role', () => {
    const verifying = summary({
      id: sid('verifying-action'), parentId: sid('root'), origin: 'subagent', running: true,
      projectionValues: { subagentActivity: { phase: 'verifying' } },
    })
    const waiting = summary({
      id: sid('waiting-action'), parentId: sid('root'), origin: 'subagent', running: false,
      pendingInteraction: 'question',
    })
    const done = summary({ id: sid('done-action'), parentId: sid('root'), origin: 'subagent', running: false })
    expect(activityKeyOf(FAMILY.find(item => item.id === sid('c1'))!)).toBe('activity.tools')
    expect(activityKeyOf(verifying)).toBe('activity.verifying')
    expect(activityKeyOf(waiting)).toBe('activity.waiting')
    expect(activityKeyOf(done)).toBe('activity.done')
  })

  it('assigns the approved 20-portrait avatar roster by agent id', () => {
    expect(agentAvatarKind('c1')).toBe('vega')
    expect(agentAvatarKind('c2')).toBe('eclipse')
    expect(agentAvatarKind('c1')).not.toBe(agentAvatarKind('c2'))
  })

  it('collects only the current lineage subagents with depths, root-walking through children', () => {
    const { root, rows } = lineageMembers(
      sessionsWith(FAMILY, sid('g1')).list.getSnapshot(),
    )
    expect(root?.id).toBe(sid('root'))
    expect(rows.map(row => row.summary.id)).toEqual([sid('c1')])
    expect(rows.map(row => row.depth)).toEqual([1])
  })

  it('returns nothing without a current session', () => {
    const { root, rows } = lineageMembers(
      sessionsWith(FAMILY).list.getSnapshot(),
    )
    expect(root).toBeUndefined()
    expect(rows).toEqual([])
  })

  it('removes settled children from the active team roster', () => {
    const { rows } = lineageMembers(
      sessionsWith([
        summary({ id: sid('root') }),
        summary({ id: sid('done'), parentId: sid('root'), origin: 'subagent', running: false }),
      ], sid('root')).list.getSnapshot(),
    )
    expect(rows).toEqual([])
  })

  it('keeps agents awaiting interaction visible even when execution is paused', () => {
    const { rows } = lineageMembers(
      sessionsWith([
        summary({ id: sid('root') }),
        summary({
          id: sid('waiting'), parentId: sid('root'), origin: 'subagent',
          running: false, pendingInteraction: 'question',
        }),
      ], sid('root')).list.getSnapshot(),
    )
    expect(rows.map(row => row.summary.id)).toEqual([sid('waiting')])
  })
})

describe('team chat identity', () => {
  it('keeps Kira personas stable while models remain internal engines', () => {
    expect(teamIdentityOf('lead', 'root')).toMatchObject({ name: 'Kira', role: 'Coordinación' })
    expect(teamIdentityOf('la-forja', 'worker-a')).toMatchObject({ name: 'La Forja', role: 'Programación' })
    expect(teamIdentityOf('argo', 'worker-b')).toMatchObject({ name: 'Argo', role: 'Verificación' })
    expect(teamIdentityOf('gpt-6-luna', 'worker-c').name).not.toBe('GPT 6 Luna')
  })
})

describe('apply', () => {
  it('declares the services it binds', () => {
    expect(inject).toEqual(['sessions', 'slots', 'locale', 'layout', 'conversation', 'remote', 'remote.agentTeams', 'connection'])
  })

  it('registers Kira once inside the shared Finix activity seat, not in a second shell panel', async () => {
    const { ctx, face, layout, teamRpc } = await fullBench(FAMILY, sid('root'))
    const entries = ctx.slots.entries('conversation.side.activity')
      .filter(slotEntry => slotEntry.component === KiraTeamsDock)
    expect(entries).toHaveLength(1)
    const [entry] = entries
    expect(ctx.slots.entries('shell.overlay').some(slotEntry => slotEntry.component === KiraTeamsDock)).toBe(false)
    expect(ctx.slots.entries('shell.workspace').some(slotEntry => slotEntry.component === KiraTeamsDock)).toBe(false)
    expect(ctx.slots.entries('conversation.chat.node')
      .some(slotEntry => slotEntry.component === KiraTeamMessageView)).toBe(true)
    const injected = (entry?.inject as unknown as () => {
      hooks: { list: { getSnapshot(): SessionListState } }
      layout: unknown
      teamRpc: unknown
      openChild: (address: SubagentAddress) => void
      refresh: (parentSessionId: SessionId) => void
    })()
    expect(injected.hooks.list.getSnapshot().current).toBe(sid('root'))
    expect(injected.layout).toBe(layout)
    expect(injected.teamRpc).toBe(teamRpc)
    const address: SubagentAddress = {
      parentSessionId: sid('root'),
      childSessionId: sid('c1'),
      mode: 'continuable',
    }
    const row = document.createElement('div')
    row.dataset.teamSenderId = 'c1'
    const scroll = vi.fn()
    row.scrollIntoView = scroll
    document.body.append(row)
    injected.openChild(address)
    expect(row.dataset.teamHighlighted).toBe('true')
    expect(scroll).toHaveBeenCalled()
    row.remove()
    injected.refresh(sid('root'))
    expect(face.actionCalls).toEqual([
      { method: 'refreshSubagents', args: [sid('root')] },
    ])
  })
})

it('reuses the durable request identity after a committed RPC response is lost', async () => {
  const { ctx, agentTeams } = await fullBench(FAMILY, sid('root'))
  agentTeams.chatReply.mockRejectedValueOnce(new Error('Connection lost after commit'))
  const request = { sessionId: sid('root'), text: '@Zenith @Argo focus on #12', hasImages: false, signal: new AbortController().signal }
  const first = await ctx.bail('conversation/addressed-submit', request)
  expect(first).toMatchObject({ kind: 'error' })
  const second = await ctx.bail('conversation/addressed-submit', request)
  expect(second).toMatchObject({ kind: 'success' })
  expect(agentTeams.chatReply).toHaveBeenCalledTimes(2)
  expect(agentTeams.chatReply.mock.calls[0]?.[0]).toEqual(agentTeams.chatReply.mock.calls[1]?.[0])
  expect(agentTeams.chatReply.mock.calls[0]?.[0]).toMatchObject({ targetIds: ['c1', 'c2'] })
  await ctx.fiber.dispose()
})

describe('addressed team submissions', () => {
  it('keeps unaddressed text, image turns and unknown names out of the team RPC', async () => {
    const { ctx, agentTeams } = await fullBench(FAMILY, sid('root'))
    try {
      const request = { sessionId: sid('root'), hasImages: false, signal: new AbortController().signal }
      agentTeams.chatMessages.mockClear()
      expect(await ctx.bail('conversation/addressed-submit', { ...request, text: 'Focus on the update' })).toBeUndefined()
      expect(await ctx.bail('conversation/addressed-submit', { ...request, text: '@Zenith', hasImages: true })).toBeUndefined()
      expect(agentTeams.chatMessages).not.toHaveBeenCalled()
      expect(await ctx.bail('conversation/addressed-submit', { ...request, text: '@Unknown' })).toBeUndefined()
      expect(agentTeams.chatMessages).toHaveBeenCalledOnce()
      expect(agentTeams.chatReply).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('does not look up targets or send a reply for an already cancelled turn', async () => {
    const { ctx, agentTeams } = await fullBench(FAMILY, sid('root'))
    try {
      agentTeams.chatMessages.mockClear()
      const signal = AbortSignal.abort(new Error('Cancelled before dispatch'))
      const request = { sessionId: sid('root'), text: '@Zenith', hasImages: false, signal }
      expect(await ctx.bail('conversation/addressed-submit', request))
        .toEqual({ kind: 'error', text: 'Cancelled before dispatch' })
      expect(agentTeams.chatMessages).not.toHaveBeenCalled()
      expect(agentTeams.chatReply).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('replays a queued reply on reconnect and stops retrying after confirmation', async () => {
    const { ctx, agentTeams } = await fullBench(FAMILY, sid('root'))
    try {
      agentTeams.chatReply.mockResolvedValueOnce({ ok: true, value: { messageId: 'reply', queued: true } })
      const request = { sessionId: sid('root'), text: '@Zenith send the update', hasImages: false, signal: new AbortController().signal }
      expect(await ctx.bail('conversation/addressed-submit', request)).toEqual({ kind: 'success' })
      ctx.emit('connection/reset')
      await vi.waitFor(() => { expect(agentTeams.chatReply).toHaveBeenCalledTimes(2) })
      expect(agentTeams.chatReply.mock.calls[1]?.[0]).toEqual(agentTeams.chatReply.mock.calls[0]?.[0])
      ctx.emit('connection/reset')
      expect(agentTeams.chatReply).toHaveBeenCalledTimes(2)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

it('prepares a reply in the correct draft and sends it once with the original message ID', async () => {
  const root = sid('root')
  const { ctx, agentTeams, setDraft } = await fullBench(FAMILY, root)
  try {
    const actions = ctx.slots.entries('conversation.chat.message-actions').find(item => item.options.id === 'team-reactions')
    const dock = ctx.slots.entries('conversation.input.dock').find(item => item.options.id === 'team-reply')
    const injectActions = actions?.inject as unknown as (id: SessionId) => {
      reply(messageId: string, authorId: string, authorName: string, preview: string): void
    }
    const injectDock = dock?.inject as unknown as (id: SessionId) => {
      hooks: { replyChoice: { getSnapshot(): unknown; subscribe(listener: () => void): () => void } }
      clearReply(): void
    }
    const ui = injectDock(root)
    const listener = vi.fn()
    const unsubscribe = ui.hooks.replyChoice.subscribe(listener)
    injectActions(root).reply('m-7', 'worker-a', 'la-forja', 'prior answer')
    expect(setDraft).toHaveBeenCalledWith('@"La Forja" existing draft')
    expect(ui.hooks.replyChoice.getSnapshot()).toMatchObject({ messageId: 'm-7', authorId: 'worker-a' })
    expect(listener).toHaveBeenCalledTimes(1)
    const request = { sessionId: root, text: 'Thanks', hasImages: false, signal: new AbortController().signal }
    expect(await ctx.bail('conversation/addressed-submit', request)).toEqual({ kind: 'success' })
    expect(agentTeams.chatReply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      sessionId: root, targetId: 'worker-a', targetIds: ['worker-a'], replyTo: 'm-7', text: 'Thanks',
    }))
    expect(ui.hooks.replyChoice.getSnapshot()).toBeUndefined()
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
    ui.clearReply()
    expect(listener).toHaveBeenCalledTimes(2)
  } finally {
    await ctx.fiber.dispose()
  }
})

it('inserts a mention into an existing session without changing another draft', async () => {
  const root = sid('root')
  const { ctx, setDraft } = await fullBench(FAMILY, root)
  try {
    const dock = ctx.slots.entries('conversation.input.dock').find(item => item.options.id === 'team-mention')
    const injectDock = dock?.inject as unknown as (id: SessionId) => { setDraft(draft: string): void }
    injectDock(sid('missing')).setDraft('@Argo')
    expect(setDraft).not.toHaveBeenCalled()
    injectDock(root).setDraft('@Zenith')
    expect(setDraft).toHaveBeenCalledExactlyOnceWith('@Zenith')
  } finally {
    await ctx.fiber.dispose()
  }
})

it('propagates reaction failures instead of reporting a successful toggle', async () => {
  const root = sid('root')
  const { ctx, agentTeams } = await fullBench(FAMILY, root)
  try {
    const entry = ctx.slots.entries('conversation.chat.message-actions').find(item => item.options.id === 'team-reactions')
    const injectActions = entry?.inject as unknown as (id: SessionId) => {
      react(messageId: string, emoji: string, active: boolean): Promise<void>
    }
    const actions = injectActions(root)
    await expect(actions.react('m-7', '👍', true)).resolves.toBeUndefined()
    agentTeams.chatReact.mockResolvedValueOnce({ ok: false, error: { message: 'Reaction unavailable' } })
    await expect(actions.react('m-7', '👍', false)).rejects.toThrow('Reaction unavailable')
    expect(agentTeams.chatReact.mock.calls).toEqual([
      [{ sessionId: root, messageId: 'm-7', emoji: '👍', active: true }],
      [{ sessionId: root, messageId: 'm-7', emoji: '👍', active: false }],
    ])
  } finally {
    await ctx.fiber.dispose()
  }
})

it('can address an agent found only in restored conversation messages', async () => {
  const root = sid('root')
  const { ctx, agentTeams } = await fullBench(FAMILY, root)
  try {
    agentTeams.chatMessages.mockResolvedValueOnce({ ok: true, value: {
      participants: [],
      messages: [
        { senderKind: 'human', senderId: 'user-7', senderName: 'Zenith' },
        { senderKind: 'agent', senderId: 'worker-7', senderName: 'la-forja' },
      ],
    } })
    const request = { sessionId: root, text: '@Zenith @"La Forja" follow up', hasImages: false, signal: new AbortController().signal }
    expect(await ctx.bail('conversation/addressed-submit', request)).toEqual({ kind: 'success' })
    expect(agentTeams.chatReply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      targetId: 'worker-7', targetIds: ['worker-7'],
    }))
  } finally {
    await ctx.fiber.dispose()
  }
})

it('reports a failed participant lookup without sending a team reply', async () => {
  const root = sid('root')
  const { ctx, agentTeams } = await fullBench(FAMILY, root)
  try {
    agentTeams.chatMessages.mockResolvedValueOnce({ ok: false, error: { message: 'Participant lookup failed' } })
    const request = { sessionId: root, text: '@Zenith continue', hasImages: false, signal: new AbortController().signal }
    expect(await ctx.bail('conversation/addressed-submit', request))
      .toEqual({ kind: 'error', text: 'Participant lookup failed' })
    expect(agentTeams.chatReply).not.toHaveBeenCalled()
  } finally {
    await ctx.fiber.dispose()
  }
})

it('reports a failed reply delivery and retries with the original request ID', async () => {
  const root = sid('root')
  const { ctx, agentTeams } = await fullBench(FAMILY, root)
  try {
    agentTeams.chatReply.mockResolvedValueOnce({ ok: false, error: { message: 'Delivery unavailable' } })
    const request = { sessionId: root, text: '@Zenith continue', hasImages: false, signal: new AbortController().signal }
    expect(await ctx.bail('conversation/addressed-submit', request))
      .toEqual({ kind: 'error', text: 'Delivery unavailable' })
    expect(await ctx.bail('conversation/addressed-submit', request)).toEqual({ kind: 'success' })
    expect(agentTeams.chatReply).toHaveBeenCalledTimes(2)
    expect(agentTeams.chatReply.mock.calls[1]?.[0]).toEqual(agentTeams.chatReply.mock.calls[0]?.[0])
  } finally {
    await ctx.fiber.dispose()
  }
})

it('preserves a newer reply selection while the previous delivery is in flight', async () => {
  const root = sid('root')
  const { ctx, agentTeams } = await fullBench(FAMILY, root)
  try {
    const entry = ctx.slots.entries('conversation.chat.message-actions')
      .find(item => item.options.id === 'team-reactions')
    const dock = ctx.slots.entries('conversation.input.dock').find(item => item.options.id === 'team-reply')
    const actions = (entry?.inject as unknown as (id: SessionId) => {
      reply(messageId: string, authorId: string, authorName: string, preview: string): void
    })(root)
    const current = (dock?.inject as unknown as (id: SessionId) => {
      hooks: { replyChoice: { getSnapshot(): unknown } }
    })(root)
    const delivery = Promise.withResolvers<{ ok: true; value: { messageId: string } }>()
    agentTeams.chatReply.mockReturnValueOnce(delivery.promise)
    const request = { sessionId: root, hasImages: false, signal: new AbortController().signal }

    actions.reply('first', 'c1', 'Zenith', 'first result')
    const first = ctx.bail('conversation/addressed-submit', { ...request, text: '@Zenith Thanks' })
    await vi.waitFor(() => { expect(agentTeams.chatReply).toHaveBeenCalledOnce() })
    actions.reply('second', 'c2', 'Argo', 'second result')
    delivery.resolve({ ok: true, value: { messageId: 'sent-first' } })
    expect(await first).toEqual({ kind: 'success' })
    expect(current.hooks.replyChoice.getSnapshot()).toMatchObject({ messageId: 'second' })
    expect(await ctx.bail('conversation/addressed-submit', { ...request, text: '@Argo Thanks' }))
      .toEqual({ kind: 'success' })
    expect(agentTeams.chatReply.mock.calls.map(([submission]) => submission)).toEqual([
      expect.objectContaining({ targetId: 'c1', targetIds: ['c1'], replyTo: 'first' }),
      expect.objectContaining({ targetId: 'c2', targetIds: ['c2'], replyTo: 'second' }),
    ])
    expect(current.hooks.replyChoice.getSnapshot()).toBeUndefined()
  } finally {
    await ctx.fiber.dispose()
  }
})

it('retains a queued delivery if reconnect fails, and retires it after a later acknowledgment', async () => {
  const root = sid('root')
  const { ctx, agentTeams } = await fullBench(FAMILY, root)
  try {
    agentTeams.chatReply
      .mockResolvedValueOnce({ ok: true, value: { messageId: 'reply', queued: true } })
      .mockRejectedValueOnce(new Error('Still disconnected'))
    const request = { sessionId: root, text: '@Zenith continue', hasImages: false, signal: new AbortController().signal }
    expect(await ctx.bail('conversation/addressed-submit', request)).toEqual({ kind: 'success' })
    ctx.emit('connection/reset')
    await vi.waitFor(() => { expect(agentTeams.chatReply).toHaveBeenCalledTimes(2) })
    ctx.emit('connection/reset')
    await vi.waitFor(() => { expect(agentTeams.chatReply).toHaveBeenCalledTimes(3) })
    const original = agentTeams.chatReply.mock.calls[0]?.[0]
    expect(agentTeams.chatReply.mock.calls.map(([submission]) => submission)).toEqual([original, original, original])
    ctx.emit('connection/reset')
    expect(agentTeams.chatReply).toHaveBeenCalledTimes(3)
  } finally {
    await ctx.fiber.dispose()
  }
})


it.each(['failure result', 'transport rejection'] as const)('retries chat hydration after a %s without duplicate in-flight reads', async (failure) => {
  const root = sid('root')
  const child = sid('c1')
  const { ctx, face, agentTeams } = await fullBench(FAMILY)
  try {
    expect(agentTeams.chatMessages).not.toHaveBeenCalled()
    const first = Promise.withResolvers<{ ok: false; error: { message: string } }>()
    agentTeams.chatMessages.mockReturnValueOnce(first.promise)
    face.select(root)
    face.select(root)
    expect(agentTeams.chatMessages).toHaveBeenCalledExactlyOnceWith({ sessionId: root })

    if (failure === 'transport rejection') first.reject(new Error('Transport unavailable'))
    else first.resolve({ ok: false, error: { message: 'Temporarily unavailable' } })
    await vi.waitFor(() => {
      face.select(root)
      expect(agentTeams.chatMessages).toHaveBeenCalledTimes(2)
    })
    face.select(child)
    await vi.waitFor(() => { expect(agentTeams.chatMessages).toHaveBeenCalledTimes(3) })
    expect(agentTeams.chatMessages.mock.calls.map(([request]) => request)).toEqual([
      { sessionId: root }, { sessionId: root }, { sessionId: child },
    ])
    await Promise.resolve()
    face.select(root)
    expect(agentTeams.chatMessages).toHaveBeenCalledTimes(3)
  } finally {
    await ctx.fiber.dispose()
  }
})

it('refreshes only the current chat on reconnect and tolerates a rejected refresh', async () => {
  const root = sid('root')
  const { ctx, face, agentTeams } = await fullBench(FAMILY)
  try {
    ctx.emit('connection/reset')
    expect(agentTeams.chatMessages).not.toHaveBeenCalled()

    face.select(root)
    expect(agentTeams.chatMessages).toHaveBeenCalledExactlyOnceWith({ sessionId: root })
    agentTeams.chatMessages.mockClear()
    const refresh = Promise.withResolvers<never>()
    agentTeams.chatMessages.mockReturnValueOnce(refresh.promise)
    ctx.emit('connection/reset')
    expect(agentTeams.chatMessages).toHaveBeenCalledExactlyOnceWith({ sessionId: root })
    refresh.reject(new Error('Transport unavailable'))
    await expect(refresh.promise).rejects.toThrow('Transport unavailable')

    ctx.emit('connection/reset')
    expect(agentTeams.chatMessages.mock.calls).toEqual([[{ sessionId: root }], [{ sessionId: root }]])
    expect(agentTeams.chatReply).not.toHaveBeenCalled()
  } finally {
    await ctx.fiber.dispose()
  }
})

it('does not replay a reply on reconnect when cancelled during participant lookup', async () => {
  const root = sid('root')
  const { ctx, agentTeams } = await fullBench(FAMILY, root)
  try {
    const controller = new AbortController()
    agentTeams.chatMessages.mockImplementationOnce(async () => {
      controller.abort(new Error('Cancelled before sending'))
      return { ok: true, value: { participants: [{ id: 'c1', name: 'Zenith' }], messages: [] } }
    })
    const request = { sessionId: root, text: '@Zenith continue', hasImages: false, signal: controller.signal }

    expect(await ctx.bail('conversation/addressed-submit', request))
      .toEqual({ kind: 'error', text: 'Cancelled before sending' })
    expect(agentTeams.chatReply).not.toHaveBeenCalled()
    ctx.emit('connection/reset')
    expect(agentTeams.chatReply).not.toHaveBeenCalled()
  } finally {
    await ctx.fiber.dispose()
  }
})

it('addresses the current participant rather than a same-named historical sender', async () => {
  const root = sid('root')
  const { ctx, agentTeams } = await fullBench(FAMILY, root)
  try {
    agentTeams.chatMessages.mockResolvedValueOnce({
      ok: true,
      value: {
        participants: [{ id: 'current-kira', name: 'la-forja' }],
        messages: [{ senderKind: 'agent', senderId: 'past-kira', senderName: 'la-forja' }],
      },
    })
    const request = {
      sessionId: root,
      text: '@"La Forja" continue the current task',
      hasImages: false,
      signal: new AbortController().signal,
    }

    expect(await ctx.bail('conversation/addressed-submit', request)).toEqual({ kind: 'success' })
    expect(agentTeams.chatReply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      targetId: 'current-kira', targetIds: ['current-kira'],
    }))
  } finally {
    await ctx.fiber.dispose()
  }
})

it('coalesces reconnect notifications while a queued reply is already being retried', async () => {
  const root = sid('root')
  const { ctx, agentTeams } = await fullBench(FAMILY, root)
  try {
    const replay = Promise.withResolvers<{ ok: true; value: { messageId: string } }>()
    agentTeams.chatReply
      .mockResolvedValueOnce({ ok: true, value: { messageId: 'queued', queued: true } })
      .mockReturnValueOnce(replay.promise)
    const request = { sessionId: root, text: '@Zenith continue', hasImages: false, signal: new AbortController().signal }
    expect(await ctx.bail('conversation/addressed-submit', request)).toEqual({ kind: 'success' })

    ctx.emit('connection/reset')
    ctx.emit('connection/reset')
    expect(agentTeams.chatReply).toHaveBeenCalledTimes(2)
    expect(agentTeams.chatReply.mock.calls[0]?.[0]).toEqual(agentTeams.chatReply.mock.calls[1]?.[0])

    replay.resolve({ ok: true, value: { messageId: 'delivered' } })
    await replay.promise
    ctx.emit('connection/reset')
    expect(agentTeams.chatReply).toHaveBeenCalledTimes(2)
  } finally {
    await ctx.fiber.dispose()
  }
})

it('uses one coalesced reconnect to recover a failed replay without changing its request ID', async () => {
  const root = sid('root')
  const { ctx, agentTeams } = await fullBench(FAMILY, root)
  try {
    const replay = Promise.withResolvers<{ ok: false; error: { message: string } }>()
    agentTeams.chatReply
      .mockResolvedValueOnce({ ok: true, value: { messageId: 'queued', queued: true } })
      .mockReturnValueOnce(replay.promise)
    const request = { sessionId: root, text: '@Zenith continue', hasImages: false, signal: new AbortController().signal }
    expect(await ctx.bail('conversation/addressed-submit', request)).toEqual({ kind: 'success' })

    ctx.emit('connection/reset')
    ctx.emit('connection/reset')
    ctx.emit('connection/reset')
    expect(agentTeams.chatReply).toHaveBeenCalledTimes(2)
    replay.resolve({ ok: false, error: { message: 'Retry failed' } })

    await vi.waitFor(() => { expect(agentTeams.chatReply).toHaveBeenCalledTimes(3) })
    expect(agentTeams.chatReply.mock.calls.map(([value]) => value)).toEqual(
      Array.from({ length: 3 }, () => agentTeams.chatReply.mock.calls[0]?.[0]),
    )
    ctx.emit('connection/reset')
    expect(agentTeams.chatReply).toHaveBeenCalledTimes(3)
  } finally {
    await ctx.fiber.dispose()
  }
})
