import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@phoenix-ai/cordis'
import { createHash } from 'node:crypto'
import { ownerAttachmentSend, mintOwnerAttachmentGrant } from '../src/assistant-mail-attachment.ts'
import { describe, expect, it, vi } from 'vitest'
import { installAssistantMail } from '../src/assistant-mail-runtime.ts'
import type { AssistantMailControl } from '../src/assistant-mail-runtime.ts'
import { JsonProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
import type { MailOutgoingOwnership } from '../src/assistant-mail-types.ts'
import { mailRecord } from '../src/assistant-mail-store.ts'
import { MailOnboarding } from '../src/assistant-mail-onboarding.ts'

const input = { taskId: 'mail-task', scheduledFor: '2026-09-28T02:53:29.000Z', to: 'owner@example.com', subject: 'Report', text: 'Done', idempotencyKey: 'mail-task:deliver:2026-09-28T02:53:29.000Z' }
async function fixture(ready = true, existingDirectory?: string, authorizeOutgoing = async (_ownership: MailOutgoingOwnership) => true) {
  const directory = existingDirectory ?? await mkdtemp(join(tmpdir(), 'phoenix-runtime-'))
  await writeFile(join(directory, 'account.json'), JSON.stringify({ state: ready ? 'ready' : 'pending-verification', inboxId: 'kira@agentmail.to', ownerEmail: input.to, contacts: [] }))
  let credential: string | undefined = 'secret'
  const credentials = {
    resolve: async () => credential === undefined ? undefined : ({ value: credential }),
    set: async (_ref: unknown, value: string) => { credential = value },
    unset: async () => { credential = undefined },
  }
  const ctx = { get: (name: string) => name === 'credentials' ? credentials : undefined, on: () => () => {}, effect: () => {} }
  const runtime = installAssistantMail(ctx as never, { directory, authorizeOutgoing, credentialRef: 'MAIL_KEY', pollMs: 60000, timeoutMs: 1000, workTimeoutMs: 1000 }, { pollMs: 60000, privateWorkProvider: 'spawn', privateWorkResultChars: 1000 })
  return { runtime, directory }
}
async function firstOutgoing(directory: string): Promise<Record<string, unknown>> {
  const rows: unknown = JSON.parse(await readFile(join(directory, 'outbox.json'), 'utf8'))
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('expected a persisted outgoing message')
  return mailRecord(rows[0])
}
it('explicit ensure resumes owner attachment for a pending mailbox', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'phoenix-mail-explicit-ensure-'))
  await writeFile(join(directory, 'account.json'), JSON.stringify({
    state: 'pending-verification',
    inboxId: 'kira@agentmail.to',
    ownerEmail: 'owner@example.com',
    contacts: [],
  }))
  const ctx = new Context()
  let releaseStartup!: () => void
  let startupEntered!: () => void
  const startupWaiting = new Promise<void>((resolve) => { startupEntered = resolve })
  const startupGate = new Promise<void>((resolve) => { releaseStartup = resolve })
  const readStatus = MailOnboarding.prototype.status
  const statusSpy = vi.spyOn(MailOnboarding.prototype, 'status').mockImplementationOnce(async function (this: MailOnboarding) {
    startupEntered()
    await startupGate
    return readStatus.call(this)
  })
  let credential = 'am_pending'
  ctx.reflect.provide('credentials', {
    resolve: async () => ({ value: credential }),
    set: async (_ref: unknown, value: string) => { credential = value },
    unset: async () => { credential = '' },
  })
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toBe('https://api.agentmail.to/v0/agent/human')
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer am_pending')
    return Response.json({ human_email: 'owner@example.com', instructions: 'Enter the OTP.' })
  })
  vi.stubGlobal('fetch', fetch)
  const runtime = installAssistantMail(ctx, {
    directory,
    authorizeOutgoing: async () => true,
    credentialRef: 'MAIL_KEY',
    pollMs: 60_000,
    timeoutMs: 1000,
    workTimeoutMs: 1000,
  }, { pollMs: 60_000, privateWorkProvider: 'spawn', privateWorkResultChars: 1000 })
  try {
    const service = ctx.get('assistantMail') as AssistantMailControl | undefined
    expect(service).toBeDefined()
    await startupWaiting
    // Force startup enrollment to be in flight before explicit recovery joins
    // it. The old promise-only coalescing loses requireOwner in this schedule.
    const recovery = service!.ensure('owner@example.com')
    expect(fetch).not.toHaveBeenCalled()
    releaseStartup()
    await expect(recovery).resolves.toMatchObject({
      state: 'pending-verification',
      inboxId: 'kira@agentmail.to',
    })
    expect(fetch).toHaveBeenCalledOnce()
    // Provider rejection must reject the owned operation without producing a
    // second, unobserved rejection from a derived provider-action promise.
    fetch.mockRejectedValueOnce(new Error('fixture recovery failure'))
    await expect(service!.ensure('owner@example.com')).rejects.toThrow('fixture recovery failure')
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    let providerEntered!: () => void
    let releaseProvider!: () => void
    const entered = new Promise<void>((resolve) => { providerEntered = resolve })
    const providerGate = new Promise<void>((resolve) => { releaseProvider = resolve })
    const order: string[] = []
    fetch.mockImplementationOnce(async () => {
      providerEntered()
      await providerGate
      order.push('provider-returned')
      return Response.json({ human_email: 'owner@example.com', instructions: 'Enter the OTP.' })
    })
    const recovering = service!.ensure('owner@example.com')
    await entered
    const disposal = runtime.dispose().then(() => { order.push('disposed') })
    await new Promise<void>(resolve => setImmediate(resolve))
    releaseProvider()
    await Promise.all([recovering, disposal])
    expect(order).toEqual(['provider-returned', 'disposed'])
    expect(mailRecord(JSON.parse(await readFile(join(directory, 'account.json'), 'utf8'))).ownerLink).toBe('attached')
  } finally {
    releaseStartup()
    await runtime.dispose()
    statusSpy.mockRestore()
    vi.unstubAllGlobals()
    await rm(directory, { recursive: true, force: true })
  }
})

it('re-reads an explicit owner that arrives while startup resolves the automatic owner', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'phoenix-mail-explicit-owner-race-'))
  await writeFile(join(directory, 'account.json'), JSON.stringify({ state: 'not-configured', contacts: [] }))
  const ctx = new Context()
  let credential = 'am_startup'
  ctx.reflect.provide('credentials', {
    resolve: async () => ({ value: credential }),
    set: async (_ref: unknown, value: string) => { credential = value },
    unset: async () => { credential = '' },
  })
  let releaseOwner!: () => void
  let ownerEntered!: () => void
  const ownerWaiting = new Promise<void>((resolve) => { ownerEntered = resolve })
  const ownerGate = new Promise<void>((resolve) => { releaseOwner = resolve })
  const signups = vi.fn()
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!url.endsWith('/agent/sign-up')) throw new Error(`unexpected AgentMail request: ${url}`)
    signups()
    const payload = mailRecord(JSON.parse(String(init?.body)))
    expect(payload.human_email).toBe('explicit@example.com')
    return Response.json({ api_key: 'am_new', inbox_id: 'kira-race@agentmail.to' })
  })
  const runtime = installAssistantMail(ctx, {
    directory,
    authorizeOutgoing: async () => true,
    credentialRef: 'MAIL_KEY',
    pollMs: 60_000,
    timeoutMs: 1000,
    workTimeoutMs: 1000,
    resolveOwnerEmail: async () => {
      ownerEntered()
      await ownerGate
      return 'automatic@example.com'
    },
  }, { pollMs: 60_000, privateWorkProvider: 'spawn', privateWorkResultChars: 1000 })
  try {
    await ownerWaiting
    const service = ctx.get('assistantMail') as AssistantMailControl
    const explicit = service.ensure('explicit@example.com')
    releaseOwner()
    await expect(explicit).resolves.toMatchObject({
      state: 'pending-verification',
      ownerEmail: 'explicit@example.com',
      inboxId: 'kira-race@agentmail.to',
    })
    expect(signups).toHaveBeenCalledOnce()
  } finally {
    releaseOwner()
    await runtime.dispose()
    vi.unstubAllGlobals()
    await rm(directory, { recursive: true, force: true })
  }
})

it.each(['discard', 'dispose'] as const)('does not let deferred startup enrollment create a mailbox after %s', async (stop) => {
  const directory = await mkdtemp(join(tmpdir(), 'phoenix-mail-discard-race-'))
  await writeFile(join(directory, 'account.json'), JSON.stringify({ state: 'not-configured', contacts: [] }))
  const ctx = new Context()
  let credential = 'am_startup'
  ctx.reflect.provide('credentials', {
    resolve: async () => ({ value: credential }),
    set: async (_ref: unknown, value: string) => { credential = value },
    unset: async () => { credential = '' },
  })
  let releaseOwner!: () => void
  let ownerEntered!: () => void
  const ownerWaiting = new Promise<void>((resolve) => { ownerEntered = resolve })
  const ownerGate = new Promise<void>((resolve) => { releaseOwner = resolve })
  let ownerLookups = 0
  const signup = vi.fn()
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/agent/sign-up')) signup()
    return Response.json({ api_key: 'am_unexpected', inbox_id: 'kira-unexpected@agentmail.to' })
  })
  const runtime = installAssistantMail(ctx, {
    directory,
    authorizeOutgoing: async () => true,
    credentialRef: 'MAIL_KEY',
    pollMs: 60_000,
    timeoutMs: 1000,
    workTimeoutMs: 1000,
    resolveOwnerEmail: async () => {
      ownerLookups++
      ownerEntered()
      await ownerGate
      return 'automatic@example.com'
    },
  }, { pollMs: 60_000, privateWorkProvider: 'spawn', privateWorkResultChars: 1000 })
  try {
    await ownerWaiting
    const service = ctx.get('assistantMail') as AssistantMailControl
    const disposal = stop === 'dispose' ? runtime.dispose() : undefined
    if (stop === 'discard') await expect(service.discard()).resolves.toMatchObject({ state: 'not-configured' })
    releaseOwner()
    await disposal
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    expect(signup).not.toHaveBeenCalled()
    expect(mailRecord(JSON.parse(await readFile(join(directory, 'account.json'), 'utf8'))).state).toBe('not-configured')
    const lookupsAfterDiscard = ownerLookups
    if (stop === 'discard') {
      await expect(service.ensure('explicit@example.com')).resolves.toMatchObject({
        state: 'pending-verification', ownerEmail: 'explicit@example.com',
      })
      expect(signup).toHaveBeenCalledOnce()
    } else {
      await expect(service.ensure('explicit@example.com')).rejects.toThrow('disposed')
      expect(signup).not.toHaveBeenCalled()
    }
    expect(ownerLookups).toBe(lookupsAfterDiscard)
  } finally {
    releaseOwner()
    await runtime.dispose()
    vi.unstubAllGlobals()
    await rm(directory, { recursive: true, force: true })
  }
})

it.each(['onboarding', 'credentials'] as const)('recovers the reset lifecycle after a caught %s cleanup failure', async (failure) => {
  const directory = await mkdtemp(join(tmpdir(), 'phoenix-mail-reset-failure-'))
  await writeFile(join(directory, 'account.json'), JSON.stringify({ state: 'not-configured', contacts: [] }))
  const ctx = new Context()
  const credentials = {
    resolve: async () => undefined,
    set: vi.fn(async () => {}),
    unset: vi.fn(async () => {}),
  }
  ctx.reflect.provide('credentials', credentials)
  const discard = vi.spyOn(MailOnboarding.prototype, 'discard')
  if (failure === 'onboarding') discard.mockRejectedValueOnce(new Error('fixture reset failed'))
  else credentials.unset.mockRejectedValueOnce(new Error('fixture reset failed'))
  const runtime = installAssistantMail(ctx, {
    directory, authorizeOutgoing: async () => true, credentialRef: 'MAIL_KEY',
    pollMs: 60_000, timeoutMs: 1000, workTimeoutMs: 1000,
  }, { pollMs: 60_000, privateWorkProvider: 'spawn', privateWorkResultChars: 1000 })
  try {
    const service = ctx.get('assistantMail') as AssistantMailControl
    await expect(service.discard()).rejects.toThrow('fixture reset failed')
    // Vitest also catches any orphaned rejection. The internal reset barrier
    // must settle successfully while the original caller observes the error.
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    await expect(service.discard()).resolves.toMatchObject({ state: 'not-configured' })
    expect(discard).toHaveBeenCalledTimes(2)
  } finally {
    await runtime.dispose()
    discard.mockRestore()
    await rm(directory, { recursive: true, force: true })
  }
})

describe('owned durable outgoing mail', () => {
  it('commits payload and first attempt before provider IO and deduplicates confirmed sends after restart', async () => {
    const { runtime, directory } = await fixture()
    let calls = 0
    vi.stubGlobal('fetch', async (url: string) => {
      if (!url.endsWith('/send')) return Response.json({ messages: [] })
      calls++
      const row = await firstOutgoing(directory)
      expect(row.firstAttempt).toBeTypeOf('number')
      expect(mailRecord(row.reply).text).toBe('Done')
      return Response.json({ message_id: 'sent', thread_id: 'thread' })
    })
    let restarted: typeof runtime | undefined
    try {
      await runtime.send(input)
      await runtime.dispose()
      restarted = (await fixture(true, directory)).runtime
      await restarted.send(input)
      expect(calls).toBe(1)
      await expect(restarted.send({ ...input, text: 'Changed' })).rejects.toThrow('different content')
    }
    finally {
      await runtime.dispose(); await restarted?.dispose()
      vi.unstubAllGlobals(); await rm(directory, { recursive: true, force: true })
    }
  })
  it('rejects new sends after disposal without provider IO', async () => {
    const { runtime, directory } = await fixture()
    const fetch = vi.fn(async (_request: RequestInfo | URL) => Response.json({ messages: [] }))
    vi.stubGlobal('fetch', fetch)
    try {
      await runtime.dispose()
      await expect(runtime.send(input)).rejects.toThrow('disposed')
      expect(fetch.mock.calls.filter(([url]) => {
        const address = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
        return address.endsWith('/send')
      })).toHaveLength(0)
    }
    finally { vi.unstubAllGlobals(); await rm(directory, { recursive: true, force: true }) }
  })
  it('aborts an owned provider send and waits for it during disposal', async () => {
    const { runtime, directory } = await fixture()
    let started!: () => void
    const sending = new Promise<void>((resolve) => { started = resolve })
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      if (!url.endsWith('/send')) return Response.json({ messages: [] })
      started()
      return new Promise<Response>((_resolve, reject) => options.signal?.addEventListener('abort', () => { reject(new Error('cancelled')) }, { once: true }))
    })
    try {
      const result = runtime.send(input).catch((error: unknown) => error)
      await sending
      await runtime.dispose()
      expect(await result).toBeInstanceOf(Error)
      const row = await firstOutgoing(directory)
      expect(row.state).toBe('pending')
    } finally { vi.unstubAllGlobals(); await rm(directory, { recursive: true, force: true }) }
  })

  it('recovers a bare AgentMail 403 by rotating the stored key and retries the same send once', async () => {
    const { runtime, directory } = await fixture()
    let sends = 0
    let recoveries = 0
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.endsWith('/agent/sign-up')) {
        recoveries++
        return Response.json({ api_key: 'am_rotated', inbox_id: 'kira@agentmail.to' })
      }
      if (url.endsWith('/inboxes/kira%40agentmail.to')) {
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer am_rotated')
        return Response.json({ inbox_id: 'kira@agentmail.to' })
      }
      if (url.endsWith('/send')) {
        sends++
        if (sends === 1) return Response.json({ message: 'Forbidden' }, { status: 403 })
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer am_rotated')
        return Response.json({ message_id: 'sent-after-recovery', thread_id: 'thread-after-recovery' })
      }
      return Response.json({ messages: [] })
    })
    try {
      await expect(runtime.send(input)).resolves.toBeUndefined()
      expect(recoveries).toBe(1)
      expect(sends).toBe(2)
      expect((await firstOutgoing(directory)).state).toBe('sent')
      const account: unknown = JSON.parse(await readFile(join(directory, 'account.json'), 'utf8'))
      expect(mailRecord(account).state).toBe('ready')
    } finally { await runtime.dispose(); vi.unstubAllGlobals(); await rm(directory, { recursive: true, force: true }) }
  })

  it('recovers a provider verification 403 once and preserves the pending send for owner OTP', async () => {
    const { runtime, directory } = await fixture()
    let recoveries = 0
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/send')) {
        return Response.json({
          code: 'missing_permission',
          message: 'Forbidden',
          fix: 'Complete POST /v0/agent/verify before retrying.',
        }, { status: 403 })
      }
      if (url.endsWith('/agent/sign-up')) {
        recoveries++
        return Response.json({ api_key: 'rotated-secret', inbox_id: 'kira@agentmail.to' })
      }
      return Response.json({ messages: [] })
    })
    try {
      await expect(runtime.send(input)).rejects.toThrow('pending')
      await vi.waitFor(async () => {
        const account: unknown = JSON.parse(await readFile(join(directory, 'account.json'), 'utf8'))
        expect(mailRecord(account).state).toBe('pending-verification')
      })
      expect(recoveries).toBe(1)
      const row = await firstOutgoing(directory)
      expect(row.state).toBe('pending')
      expect(mailRecord(row.reply).text).toBe('Done')
    } finally { await runtime.dispose(); vi.unstubAllGlobals(); await rm(directory, { recursive: true, force: true }) }
  })

  it('defers a pending-verification account without issuing provider requests', async () => {
    const { runtime, directory } = await fixture(false)
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    try {
      await expect(runtime.preflight(input.idempotencyKey)).rejects.toThrow('not verified')
      await expect(runtime.send(input)).rejects.toThrow('not verified')
      expect(fetch).not.toHaveBeenCalled()
    } finally { await runtime.dispose(); vi.unstubAllGlobals(); await rm(directory, { recursive: true, force: true }) }
  })

  it.each(['cancelled', 'paused', 'missing'] as const)('suppresses %s task mail during unrelated flush and persisted restart', async (stopped) => {
    const directory = await mkdtemp(join(tmpdir(), 'phoenix-mail-owner-'))
    const store = new JsonProactivityStore(join(directory, 'tasks.json'))
    let engine = new ProactivityEngine(store, { execute: async () => ({ summary: 'unused' }) }, { id: () => input.taskId })
    await engine.create({ title: 'Report', instruction: 'Send report', runAt: input.scheduledFor, createdBy: 'user', delivery: 'email' })
    const authorizeOutgoing = async (ownership: MailOutgoingOwnership) => {
      const task = await engine.get(ownership.taskId)
      return task !== undefined && ownership.scheduledFor === task.nextRunAt && (task.status === 'scheduled' || task.status === 'running')
    }
    const { runtime } = await fixture(true, directory, authorizeOutgoing)
    let restarted: typeof runtime | undefined
    let calls = 0
    vi.stubGlobal('fetch', async (url: string) => {
      if (!url.endsWith('/send')) return Response.json({ messages: [] })
      calls++
      throw new Error('confirmation lost')
    })
    try {
      await expect(runtime.send(input)).rejects.toThrow('pending')
      expect(calls).toBe(1)
      if (stopped === 'cancelled') await engine.cancel(input.taskId)
      else if (stopped === 'paused') await engine.pause(input.taskId)
      else {
        await store.save({ version: 1, tasks: [] })
        engine = new ProactivityEngine(store, { execute: async () => ({ summary: 'unused' }) })
      }
      await runtime.preflight('unrelated-occurrence')
      expect(calls).toBe(1)
      await runtime.dispose()
      engine = new ProactivityEngine(new JsonProactivityStore(join(directory, 'tasks.json')), { execute: async () => ({ summary: 'unused' }) })
      restarted = (await fixture(true, directory, authorizeOutgoing)).runtime
      await restarted.preflight('another-unrelated-occurrence')
      expect(calls).toBe(1)
      const row = await firstOutgoing(directory)
      expect(row.state).toBe('pending')
      expect(row.firstAttempt).toBeTypeOf('number')
      expect(mailRecord(row.reply).taskId).toBe(input.taskId)
      expect(mailRecord(row.reply).scheduledFor).toBe(input.scheduledFor)
      await writeFile(join(directory, 'outbox.json'), JSON.stringify([{ ...row, firstAttempt: Date.now() - 86_400_000 }]))
      await restarted.preflight('expiry-check')
      expect((await firstOutgoing(directory)).state).toBe('ambiguous')
      expect(calls).toBe(1)
    } finally {
      await runtime.dispose(); await restarted?.dispose()
      vi.unstubAllGlobals(); await rm(directory, { recursive: true, force: true })
    }
  })

})

it('retains a real AgentMail inbound wake arriving during an active inbox check without waiting for the poll timer', async () => {
  const sockets: EventTarget[] = []
  const messageEvent = (data: unknown): Event => {
    const event = new Event('message') as Event & { data?: unknown }
    Object.defineProperty(event, 'data', { value: JSON.stringify(data) })
    return event
  }
  class Socket extends EventTarget {
    constructor(_url: string) {
      super()
      sockets.push(this)
      queueMicrotask(() => { this.dispatchEvent(new Event('open')) })
    }
    send(_data: string): void {
      queueMicrotask(() => {
        this.dispatchEvent(messageEvent({ type: 'subscribed', inbox_ids: ['kira@agentmail.to'] }))
      })
    }
    close(): void {}
    receive(): void {
      this.dispatchEvent(messageEvent({
        type: 'message_received',
        event_type: 'message.received',
        message: { inbox_id: 'kira@agentmail.to' },
      }))
    }
  }
  let calls = 0
  let release!: () => void
  vi.stubGlobal('WebSocket', Socket)
  vi.stubGlobal('fetch', async () => {
    calls++
    if (calls === 2) await new Promise<void>((resolve) => { release = resolve })
    return Response.json({ messages: [] })
  })
  const { runtime, directory } = await fixture()
  try {
    await vi.waitFor(() => { expect(sockets).toHaveLength(1); expect(calls).toBe(1) })
    ;(sockets[0] as Socket).receive()
    await vi.waitFor(() => { expect(calls).toBe(2) })
    ;(sockets[0] as Socket).receive()
    release()
    await vi.waitFor(() => { expect(calls).toBe(3) })
  } finally { release?.(); await runtime.dispose(); vi.unstubAllGlobals(); await rm(directory, { recursive: true, force: true }) }
})


it('keeps the inbound AgentMail channel connected when message_send is missing and does not rotate the key', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'phoenix-mail-send-permission-'))
  await writeFile(join(directory, 'account.json'), JSON.stringify({
    state: 'ready',
    inboxId: 'kira@agentmail.to',
    ownerEmail: 'owner@example.com',
    contacts: [],
  }))
  const ctx = new Context()
  let credential = 'am_restricted'
  ctx.reflect.provide('credentials', {
    resolve: async () => ({ value: credential }),
    set: async (_ref: unknown, value: string) => { credential = value },
    unset: async () => { credential = '' },
  })
  const messageEvent = (data: unknown): Event =>
    new MessageEvent('message', { data: JSON.stringify(data) })
  class Socket extends EventTarget {
    constructor(_url: string) {
      super()
      void Promise.resolve().then(() => { this.dispatchEvent(new Event('open')) })
    }
    send(_data: string): void {
      void Promise.resolve().then(() => {
        this.dispatchEvent(messageEvent({ type: 'subscribed', inbox_ids: ['kira@agentmail.to'] }))
      })
    }
    close(): void { this.dispatchEvent(new Event('close')) }
  }
  let signups = 0
  vi.stubGlobal('WebSocket', Socket)
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/agent/sign-up')) {
      signups++
      return Response.json({ message: 'must not recover permissions through signup' }, { status: 403 })
    }
    if (url.endsWith('/send')) {
      return Response.json({
        code: 'missing_permission',
        message: 'Forbidden',
        fix: "This API key does not have the 'message_send' permission.",
      }, { status: 403 })
    }
    if (url.includes('/messages?')) return Response.json({ messages: [], count: 0 })
    return Response.json({ inbox_id: 'kira@agentmail.to' })
  })
  const runtime = installAssistantMail(ctx, {
    directory,
    authorizeOutgoing: async () => true,
    credentialRef: 'MAIL_KEY',
    pollMs: 60_000,
    timeoutMs: 1000,
    workTimeoutMs: 1000,
  }, { pollMs: 60_000, privateWorkProvider: 'spawn', privateWorkResultChars: 1000 })
  try {
    const service = ctx.get('assistantMail') as AssistantMailControl | undefined
    expect(service).toBeDefined()
    await vi.waitFor(async () => {
      expect((await service!.status()).connection).toBe('connected')
    })
    await expect(service!.sendToOwner('Phoenix test', 'Confirm AgentMail send access', 'agentmail-permission-test'))
      .rejects.toThrow('message_send')
    const identity = await service!.status()
    expect(identity.connection).toBe('connected')
    expect(identity.providerIssue).toMatchObject({
      status: 403,
      code: 'missing_permission',
      reason: 'permission-missing',
      permission: 'message_send',
    })
    expect(signups).toBe(0)
  } finally {
    await runtime.dispose()
    vi.unstubAllGlobals()
    await rm(directory, { recursive: true, force: true })
  }
})


it('keeps a REST-valid AgentMail inbox active by polling when realtime cannot connect', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'phoenix-mail-polling-fallback-'))
  await writeFile(join(directory, 'account.json'), JSON.stringify({
    state: 'ready',
    inboxId: 'kira@agentmail.to',
    ownerEmail: 'owner@example.com',
    contacts: [],
  }))
  const ctx = new Context()
  ctx.reflect.provide('credentials', {
    resolve: async () => ({ value: 'am_rest_valid' }),
    set: async () => {},
    unset: async () => {},
  })
  class FailedSocket extends EventTarget {
    constructor(_url: string) {
      super()
      void Promise.resolve().then(() => { this.dispatchEvent(new Event('error')) })
    }
    send(_data: string): void {}
    close(): void {}
  }
  vi.stubGlobal('WebSocket', FailedSocket)
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/messages?')) return Response.json({ messages: [], count: 0 })
    return Response.json({ inbox_id: 'kira@agentmail.to' })
  })
  const runtime = installAssistantMail(ctx, {
    directory,
    authorizeOutgoing: async () => true,
    credentialRef: 'MAIL_KEY',
    pollMs: 60_000,
    timeoutMs: 1000,
    workTimeoutMs: 1000,
  }, { pollMs: 60_000, privateWorkProvider: 'spawn', privateWorkResultChars: 1000 })
  try {
    const service = ctx.get('assistantMail') as AssistantMailControl | undefined
    expect(service).toBeDefined()
    await vi.waitFor(async () => {
      expect((await service!.status()).connection).toBe('connected-polling')
    })
  } finally {
    await runtime.dispose()
    vi.unstubAllGlobals()
    await rm(directory, { recursive: true, force: true })
  }
})

it('exposes authenticated received mail and sends only to contacts allowed by Kira owner', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'phoenix-mail-operations-'))
  await writeFile(join(directory, 'account.json'), JSON.stringify({
    state: 'ready', inboxId: 'kira@agentmail.to', ownerEmail: 'owner@example.com',
    contacts: ['trusted@example.com'],
  }))
  const ctx = new Context()
  ctx.reflect.provide('credentials', {
    resolve: async () => ({ value: 'am_console_approved' }),
    set: async () => {},
    unset: async () => {},
  })
  let sends = 0
  const attachedPayloads: unknown[] = []
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/messages?')) {
      return Response.json({ count: 2, messages: [
        { message_id: 'owner-message' }, { message_id: 'stranger-message' },
      ] })
    }
    if (url.endsWith('/messages/owner-message')) return Response.json({
      inbox_id: 'kira@agentmail.to', thread_id: 'thread-1', message_id: 'owner-message',
      from: 'owner@example.com', subject: 'Revisa el informe',
      extracted_text: 'Comprueba los datos', labels: ['received'],
    })
    if (url.endsWith('/messages/stranger-message')) return Response.json({
      inbox_id: 'kira@agentmail.to', thread_id: 'thread-2', message_id: 'stranger-message',
      from: 'stranger@example.com', subject: 'No autorizado',
      extracted_text: 'No debe ejecutarse', labels: ['received'],
    })
    if (url.endsWith('/messages/send')) {
      sends++
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer am_console_approved')
      if (typeof init?.body !== 'string') throw Error('expected serialized fixture request')
      const body = JSON.parse(init.body) as Record<string, unknown>
      if (body.attachments !== undefined) attachedPayloads.push(body)
      else expect(body).toMatchObject({ to: ['trusted@example.com'], subject: 'Prueba', text: 'Hola' })
      return Response.json({ message_id: 'provider-confirmed', thread_id: 'thread-sent' })
    }
    throw new Error(`unexpected AgentMail call: ${url}`)
  })
  vi.stubGlobal('fetch', fetcher)
  class OfflineSocket extends EventTarget {
    constructor(_url: string) {
      super()
      queueMicrotask(() => { this.dispatchEvent(new Event('error')) })
    }
    close(): void {}
    send(_payload: string): void {}
  }
  vi.stubGlobal('WebSocket', OfflineSocket)
  const runtime = installAssistantMail(ctx, {
    directory, authorizeOutgoing: async () => false, credentialRef: 'MAIL_KEY',
    pollMs: 60_000, timeoutMs: 1000, workTimeoutMs: 1000,
  }, { pollMs: 60_000, privateWorkProvider: 'spawn', privateWorkResultChars: 1000 })
  try {
    const service = ctx.get('assistantMail') as AssistantMailControl
    const inbox = await service.readInbox(10)
    expect(inbox.messages).toHaveLength(1)
    expect(inbox.messages[0]).toMatchObject({ messageId: 'owner-message', from: 'owner@example.com', subject: 'Revisa el informe' })
    expect(inbox.messages[0]).not.toHaveProperty('taskState')
    await expect(service.readInbox(1, 'stranger-message')).rejects.toThrow('not found')
    expect((await service.readInbox(1, 'owner-message')).messages[0]?.text).toBe('Comprueba los datos')
    await expect(service.sendToAuthorized('stranger@example.com', 'Prueba', 'Hola', 'chat-denied'))
      .rejects.toThrow('not the verified owner')
    expect(sends).toBe(0)
    await expect(service.sendToAuthorized('trusted@example.com', 'Prueba', 'Hola', 'chat-confirmed'))
      .resolves.toMatchObject({ from: 'kira@agentmail.to', to: 'trusted@example.com', messageId: 'provider-confirmed' })
    await service.sendToAuthorized('trusted@example.com', 'Prueba', 'Hola', 'chat-confirmed')
    expect(sends).toBe(1)
    const data = '<html><h1>Fixture</h1></html>'
    const sha256 = createHash('sha256').update(data).digest('hex')
    const payload = { inboxId:'kira@agentmail.to',to:'owner@example.com',subject:'Adjunto',text:'Archivo separado',
      key:'phoenix-chat-mail-session-web',sessionId:'session',callId:'web',token:Symbol('native fixture'),signal:new AbortController().signal,
      attachments:[{ id:'phoenix-canvas:fixture',name:'Fixture.html',mime:'text/html',bytes:Buffer.byteLength(data),sha256,data }] }
    const attachmentMethod = service[ownerAttachmentSend]?.bind(service)
    expect(attachmentMethod).toBeDefined()
    if (attachmentMethod===undefined) throw Error('missing private attachment method')
    await expect(attachmentMethod({})).rejects.toThrow('absent')
    await expect(attachmentMethod(mintOwnerAttachmentGrant({ ...payload,inboxId:'other@agentmail.to' }))).rejects.toThrow('inbox')
    await expect(attachmentMethod(mintOwnerAttachmentGrant(payload))).resolves.toMatchObject({ messageId:'provider-confirmed' })
    expect(attachedPayloads).toEqual([{ to:['owner@example.com'],subject:'Adjunto',text:'Archivo separado',headers:{ 'Auto-Submitted':'auto-generated' },
      attachments:[{ filename:'Fixture.html',content_type:'text/html',content:Buffer.from(data).toString('base64') }] }])
    await expect(service.sendToAuthorized(payload.to,payload.subject,payload.text,payload.key)).rejects.toThrow('different attachment mode')
    await expect(attachmentMethod(mintOwnerAttachmentGrant(payload))).resolves.toMatchObject({ messageId:'provider-confirmed' })
    expect(sends).toBe(2)
    const persisted = await readFile(join(directory,'owner-attachment-outbox-v1.json'),'utf8')
    expect(persisted).toContain(sha256)
    expect(await readFile(join(directory,'owner-outbox.json'),'utf8')).not.toContain(sha256)
  } finally {
    await runtime.dispose()
    vi.unstubAllGlobals()
    await rm(directory, { recursive: true, force: true })
  }
})
