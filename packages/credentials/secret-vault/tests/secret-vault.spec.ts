import { Context } from '@phoenix-ai/cordis'
import { credentialRef, originCredentialRef } from '@phoenix-ai/dsh-credentials'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import CommandRuntime from '@phoenix-ai/dsh-commands'
import { describe, expect, it, vi } from 'vitest'
import { apply } from '../src/index.ts'

async function mount() {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(CommandRuntime)
  const values = new Map<string, string>()
  ctx.provide('credentials', {
    resolve: vi.fn(async (ref: string) => values.has(ref) ? { value: values.get(ref) as string, source: 'vault' } : undefined),
    set: vi.fn(async (ref: string, value: string) => { values.set(ref, value) }),
    unset: vi.fn(async (ref: string) => { values.delete(ref) }),
    describe: vi.fn(async (ref: string) => ({
      configured: values.has(ref), source: values.has(ref) ? 'vault' : undefined, writable: true,
    })),
  } as never)
  apply(ctx)
  const session = ctx.sessions.create(SessionId('secret-vault-test'))
  const agent = { id: session.id, session } as never
  return { ctx, agent, values }
}

describe('/secret', () => {
  it('stores a value without putting it in the model-visible command log', async () => {
    const { ctx, agent, values } = await mount()
    const secret = 'synthetic-unit-secret'

    const result = await ctx.commands.execute(agent, `/secret set OPENAI_API_KEY ${secret}`, [], new AbortController().signal)

    expect(result?.result).toEqual({ kind: 'success', text: 'Secret OPENAI_API_KEY stored securely.' })
    expect(values.get(credentialRef('OPENAI_API_KEY'))).toBe(secret)
    expect(JSON.stringify(ctx.sessions.list().flatMap(item => item.events))).not.toContain(secret)
    expect(ctx.sessions.list()[0]?.events.find(event => event.type === 'command/run')).toMatchObject({
      type: 'command/run', data: { name: 'secret' },
    })
    const run = ctx.sessions.list()[0]?.events.find(event => event.type === 'command/run')
    expect(run?.type === 'command/run' && Object.hasOwn(run.data, 'args')).toBe(false)
  })

  it('reports presence without revealing the stored value and supports deletion', async () => {
    const { ctx, agent } = await mount()
    await ctx.commands.execute(agent, '/secret set DEMO_SECRET synthetic-hidden-value', [], new AbortController().signal)

    const status = await ctx.commands.execute(agent, '/secret status DEMO_SECRET', [], new AbortController().signal)
    expect(status?.result).toEqual({ kind: 'success', text: 'Secret DEMO_SECRET is configured from vault.' })

    const deleted = await ctx.commands.execute(agent, '/secret delete DEMO_SECRET', [], new AbortController().signal)
    expect(deleted?.result).toEqual({ kind: 'success', text: 'Secret DEMO_SECRET removed.' })
    const missing = await ctx.commands.execute(agent, '/secret status DEMO_SECRET', [], new AbortController().signal)
    expect(missing?.result).toEqual({ kind: 'success', text: 'Secret DEMO_SECRET is not configured.' })
  })

  it('rejects credential messages and keeps login values out of storage and events', async () => {
    const { ctx, agent, values } = await mount()
    const credentialUpdates: string[] = []
    const disposeReference = ctx.on('credentials/reference-updated', (ref) => { credentialUpdates.push(ref) })
    const disposeRecord = ctx.on('credentials/record-updated', (key) => { credentialUpdates.push(key) })
    const origin = 'https://Example.com/login'
    const account = 'unit-user@example.com'
    const loginSecret = 'synthetic-login-secret'

    const stored = await ctx.commands.execute(
      agent,
      `/secret login-set ${origin} ${account} ${loginSecret}`,
      [],
      new AbortController().signal,
    )

    expect(stored?.result).toEqual({
      kind: 'error',
      text: 'Guarda los accesos web desde la tarjeta Secure Ask debajo del navegador; nunca escribas contraseñas como mensajes.',
    })
    expect(values).toEqual(new Map())
    const events = ctx.sessions.list().flatMap(item => item.events)
    const log = JSON.stringify(events)
    expect(log).not.toContain(account)
    expect(log).not.toContain(loginSecret)
    expect(credentialUpdates).toEqual([])
    disposeReference()
    disposeRecord()
    const run = events.find(event => event.type === 'command/run')
    expect(run?.type === 'command/run' && Object.hasOwn(run.data, 'args')).toBe(false)
  })

  it('rejects insecure remote login origins', async () => {
    const { ctx, agent, values } = await mount()
    const result = await ctx.commands.execute(
      agent, '/secret login-set http://example.com unit-user synthetic-login-secret', [], new AbortController().signal,
    )
    expect(result?.result).toEqual({ kind: 'error', text: 'Login origin must be HTTPS (loopback HTTP is allowed).' })
    expect(values.size).toBe(0)
  })

  it('removes all origin-scoped login references without exposing their contents', async () => {
    const { ctx, agent, values } = await mount()
    const origin = 'https://example.com'
    for (const kind of ['account', 'secret', 'autonomous'] as const) {
      values.set(originCredentialRef(origin, kind), 'synthetic-private-value')
    }
    values.set(credentialRef('UNRELATED'), 'keep')
    const status = await ctx.commands.execute(agent, `/secret login-status ${origin}`, [], new AbortController().signal)
    expect(status?.result.kind).toBe('success')
    const removed = await ctx.commands.execute(agent, `/secret login-delete ${origin}`, [], new AbortController().signal)
    expect(removed?.result).toEqual({ kind: 'success', text: `Login for ${origin} removed.` })
    expect([...values]).toEqual([[credentialRef('UNRELATED'), 'keep']])
    expect(JSON.stringify(ctx.sessions.list().flatMap(item => item.events))).not.toContain('synthetic-private-value')
  })

  it('reports a stable error without echoing provider exceptions or secrets', async () => {
    const { ctx, agent, values } = await mount()
    vi.mocked(ctx.credentials.set).mockRejectedValueOnce(new Error('synthetic-provider-secret'))
    const result = await ctx.commands.execute(agent, '/secret set DEMO_SECRET synthetic-input-secret', [], new AbortController().signal)
    expect(result?.result).toEqual({ kind: 'error', text: 'Secret DEMO_SECRET could not be updated. Check the vault configuration.' })
    expect(values.size).toBe(0)
    expect(JSON.stringify(ctx.sessions.list().flatMap(item => item.events))).not.toContain('synthetic-input-secret')
    expect(JSON.stringify(result)).not.toContain('synthetic-provider-secret')
  })

  it('rejects missing secret values without calling storage', async () => {
    const { ctx, agent } = await mount()
    const result = await ctx.commands.execute(agent, '/secret set DEMO_SECRET', [], new AbortController().signal)
    expect(result?.result.kind).toBe('error')
    expect(ctx.credentials.set).not.toHaveBeenCalled()
  })

  it('rejects malformed input without invoking the provider', async () => {
    const { ctx, agent, values } = await mount()
    const result = await ctx.commands.execute(agent, '/secret set BAD-NAME value', [], new AbortController().signal)

    expect(result?.result.kind).toBe('error')
    expect(values.size).toBe(0)
  })

  it('reports configured credentials without inventing a source', async () => {
    const { ctx, agent } = await mount()
    vi.mocked(ctx.credentials.describe).mockResolvedValueOnce({ configured: true, writable: true })
    const result = await ctx.commands.execute(agent, '/secret status DEMO_SECRET', [], new AbortController().signal)
    expect(result?.result).toEqual({ kind: 'success', text: 'Secret DEMO_SECRET is configured.' })
  })

  it('sanitizes origin-scoped deletion failures without disclosing provider details', async () => {
    const { ctx, agent } = await mount()
    const origin = 'https://example.com'
    vi.mocked(ctx.credentials.unset).mockRejectedValueOnce(new Error('synthetic-private-provider-detail'))
    const result = await ctx.commands.execute(agent, `/secret login-delete ${origin}`, [], new AbortController().signal)
    expect(result?.result).toEqual({
      kind: 'error',
      text: `Login for ${origin} could not be updated. Check the vault configuration.`,
    })
    expect(JSON.stringify(result)).not.toContain('synthetic-private-provider-detail')
    expect(JSON.stringify(ctx.sessions.list().flatMap(item => item.events))).not.toContain('synthetic-private-provider-detail')
    expect(ctx.credentials.unset).toHaveBeenCalledTimes(1)
  })
})
