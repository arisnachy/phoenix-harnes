import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import AuthorizationService from '@phoenix-ai/dsh-authorization'
import GoogleApiBroker, {
  GOOGLE_ACCOUNT_KEY,
  GOOGLE_CLIENT_SECRET_REF,
  internals,
  resolveGoogleSpec,
} from '@phoenix-ai/dsh-authorization/google'
import { MemoryCredentials } from './memory.ts'
import { openClawInternals } from '../src/openclaw-workspace.ts'

const originalFetch = internals.fetch
const originalNow = internals.now
const originalOpenLoopback = internals.openLoopback

const SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/presentations',
  'https://www.googleapis.com/auth/contacts',
] as const

const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.modify'

function googleApi(ctx: Context): GoogleApiBroker {
  const service: unknown = ctx.get('googleApi')
  if (!(service instanceof GoogleApiBroker)) throw new Error('Google API broker is not mounted')
  return service
}

function surface() {
  const notices: Array<{ message: string; url?: string }> = []
  return {
    notices,
    interaction: {
      notify(notice: { message: string; url?: string }) { notices.push(notice) },
      prompt: () => Promise.reject(new Error('Google loopback flow must not ask for a pasted secret')),
    },
  }
}

async function harness(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(MemoryCredentials)
  await ctx.plugin(AuthorizationService)
  await ctx.plugin(GoogleApiBroker, { clientId: 'client.apps.googleusercontent.com', scopes: SCOPES })
  return ctx
}

function tokenResponse(overrides: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify({
    access_token: 'access-token-private',
    refresh_token: 'refresh-token-private',
    expires_in: 3600,
    token_type: 'Bearer',
    scope: SCOPES.join(' '),
    ...overrides,
  }), { status: 200, headers: { 'content-type': 'application/json' } })
}

async function authorize(ctx: Context, overrides: Record<string, unknown> = {}): Promise<ReturnType<typeof surface>> {
  internals.openLoopback = async () => ({
    redirectUri: 'http://127.0.0.1:49152/oauth2/callback',
    code: Promise.resolve('authorization-code-private'),
    close: () => Promise.resolve(),
  })
  internals.fetch = (async () => tokenResponse(overrides))
  const ui = surface()
  await expect(ctx.authorization.begin({ key: GOOGLE_ACCOUNT_KEY, interaction: ui.interaction }))
    .resolves.toEqual({ status: 'authorized' })
  return ui
}

afterEach(() => {
  internals.fetch = originalFetch
  internals.now = originalNow
  internals.openLoopback = originalOpenLoopback
  vi.restoreAllMocks()
})

describe('Google Workspace OAuth configuration', () => {
  it('requires explicit unique scopes and treats the Desktop client id as public deployment identity', () => {
    expect(resolveGoogleSpec({ scopes: ['openid', 'email'] })).toEqual({ scopes: ['openid', 'email'] })
    expect(resolveGoogleSpec({ clientId: '  desktop.apps.googleusercontent.com  ', scopes: ['openid'] })).toEqual({
      clientId: 'desktop.apps.googleusercontent.com',
      scopes: ['openid'],
    })
    expect(() => resolveGoogleSpec({ scopes: [] })).toThrow(/at least one OAuth scope/)
    expect(() => resolveGoogleSpec({ scopes: ['email', 'email'] })).toThrow(/must not contain duplicates/)
  })
})

describe('Google Workspace OAuth authorization boundary', () => {
  it('uses the provisioned desktop client without prompting for gog developer credentials', async () => {
    const ctx = await harness()
    const run = vi.spyOn(openClawInternals, 'run').mockRejectedValue(new Error('gog credentials missing'))
    const ui = await authorize(ctx)
    expect(run).not.toHaveBeenCalled()
    expect(ui.notices[0]?.url).toContain('client_id=client.apps.googleusercontent.com')
    expect(await ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)).toMatchObject({
      kind: 'grant', payload: { provider: 'google-oauth' },
    })
  })

  it('persists the reusable OAuth grant only in Credentials while public authorization surfaces stay redacted', async () => {
    const ctx = await harness()
    internals.now = () => 1_000_000
    const ui = await authorize(ctx)

    const record = await ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)
    expect(record).toMatchObject({
      kind: 'grant',
      payload: {
        provider: 'google-oauth',
        version: 1,
        accessToken: 'access-token-private',
        refreshToken: 'refresh-token-private',
        expiresAt: 4_600_000,
      },
    })

    const described = await ctx.credentials.describeRecord(GOOGLE_ACCOUNT_KEY)
    expect(described).toEqual({ configured: true, kind: 'grant', writable: true })
    expect(JSON.stringify(described)).not.toMatch(/access-token|refresh-token|authorization-code/)

    expect(ctx.authorization.list().find(entry => entry.key === GOOGLE_ACCOUNT_KEY)).toMatchObject({
      key: GOOGLE_ACCOUNT_KEY,
      label: 'Google Workspace',
      methods: [{ id: 'oauth', label: 'Sign in with Google' }],
      inFlight: false,
      disconnectable: true,
    })
    const telemetry = await ctx.authorization.inspect(GOOGLE_ACCOUNT_KEY)
    expect(telemetry).toMatchObject({
      kind: 'account',
      provider: 'Google Workspace',
      accountType: 'oauth',
    })
    if (telemetry?.kind !== 'account') throw new Error('expected Google account telemetry')
    expect(telemetry.connectors).toHaveLength(7)
    expect(telemetry.connectors?.every(service => service.callable === true)).toBe(true)
    expect(JSON.stringify(telemetry)).not.toMatch(/access-token|refresh-token|authorization-code/)

    expect(ui.notices).toHaveLength(1)
    expect(ui.notices[0]?.url).toContain('accounts.google.com/o/oauth2/v2/auth')
    expect(ui.notices[0]?.url).toContain('code_challenge_method=S256')
    expect(ui.notices[0]?.url).not.toContain('authorization-code-private')
  })

  it('retries a rejected Desktop token exchange with a safely prompted client secret', async () => {
    const ctx = await harness()
    internals.openLoopback = async () => ({
      redirectUri: 'http://127.0.0.1:49152/oauth2/callback',
      code: Promise.resolve('authorization-code-private'),
      close: () => Promise.resolve(),
    })
    const seenBodies: string[] = []
    internals.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.body
      seenBodies.push(body instanceof URLSearchParams ? body.toString() : String(body ?? ''))
      if (seenBodies.length === 1) return new Response('{"error":"invalid_client"}', { status: 401 })
      return tokenResponse()
    })
    const notices: Array<{ message: string; url?: string }> = []
    const prompts: string[] = []
    const interaction = {
      notify(notice: { message: string; url?: string }) { notices.push(notice) },
      prompt: async (prompt: { kind: string; message: string }) => {
        prompts.push(`${prompt.kind}:${prompt.message}`)
        return 'desktop-client-secret-private'
      },
    }

    await expect(ctx.authorization.begin({ key: GOOGLE_ACCOUNT_KEY, interaction }))
      .resolves.toEqual({ status: 'authorized' })
    expect(seenBodies).toHaveLength(2)
    expect(seenBodies[0]).not.toContain('client_secret=')
    expect(seenBodies[1]).toContain('client_secret=desktop-client-secret-private')
    expect(prompts).toEqual(['secret:Google Desktop OAuth client secret'])
    expect((await ctx.credentials.resolve(GOOGLE_CLIENT_SECRET_REF))?.value).toBe('desktop-client-secret-private')
    expect(JSON.stringify(notices)).not.toContain('desktop-client-secret-private')
  })

  it('preserves the exact scopes Google granted in Host memory and denies capabilities not consented to', async () => {
    const ctx = await harness()
    internals.now = () => 1_000_000
    await authorize(ctx, {
      scope: 'openid email profile https://www.googleapis.com/auth/gmail.modify',
    })

    await expect(googleApi(ctx).request({ service: 'drive', path: 'files' }))
      .rejects.toMatchObject({ code: 'GOOGLE_SCOPE_DENIED' })
    expect(await ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)).toMatchObject({ kind: 'grant' })
  })

  it('rejects a mismatched OAuth state before accepting an authorization code', async () => {
    const controller = new AbortController()
    const receiver = await originalOpenLoopback('expected-state', controller.signal)
    const rejected = expect(receiver.code).rejects.toMatchObject({ code: 'GOOGLE_STATE_MISMATCH' })
    const callback = new URL(receiver.redirectUri)
    callback.searchParams.set('state', 'wrong-state')
    callback.searchParams.set('code', 'must-not-be-accepted')

    const response = await fetch(callback)
    expect(response.status).toBe(400)
    await rejected
    await receiver.close()
  })
})

describe('Google Workspace API broker', () => {
  it('injects Bearer only at the fixed Google service boundary and never returns it', async () => {
    const ctx = await harness()
    internals.now = () => 1_000_000
    let calls = 0
    let seenUrl = ''
    let seenAuthorization: string | null = null
    let seenRedirect: RequestRedirect | undefined
    internals.openLoopback = async () => ({
      redirectUri: 'http://127.0.0.1:49152/oauth2/callback',
      code: Promise.resolve('code'),
      close: () => Promise.resolve(),
    })
    internals.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1
      if (calls === 1) return tokenResponse()
      seenUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      seenAuthorization = new Headers(init?.headers).get('authorization')
      seenRedirect = init?.redirect
      return new Response(JSON.stringify({ messages: [{ id: 'm1' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    await ctx.authorization.begin({ key: GOOGLE_ACCOUNT_KEY, interaction: surface().interaction })
    const result = await googleApi(ctx).request({ service: 'gmail', path: 'users/me/messages?maxResults=1' })

    expect(seenUrl).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=1')
    expect(seenAuthorization).toBe('Bearer access-token-private')
    expect(seenRedirect).toBe('error')
    expect(result).toEqual({
      status: 200,
      ok: true,
      contentType: 'application/json',
      body: JSON.stringify({ messages: [{ id: 'm1' }] }),
    })
    expect(JSON.stringify(result)).not.toMatch(/access-token-private|refresh-token-private/)
  })

  it('restores and silently refreshes a durable Google grant after a process restart', async () => {
    const ctx = new Context()
    await ctx.plugin(MemoryCredentials)
    await ctx.plugin(AuthorizationService)
    await ctx.credentials.modifyRecord(GOOGLE_ACCOUNT_KEY, () => Promise.resolve({
      kind: 'grant',
      payload: {
        provider: 'google-oauth',
        version: 1,
        accessToken: 'expired-before-restart',
        refreshToken: 'durable-refresh',
        expiresAt: 1_000_001,
        scopes: [...SCOPES],
      },
    }))

    internals.now = () => 2_000_000
    let calls = 0
    internals.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === 'https://oauth2.googleapis.com/token') {
        const body = init?.body
        const bodyText = body instanceof URLSearchParams ? body.toString() : String(body ?? '')
        expect(bodyText).toContain('refresh_token=durable-refresh')
        return tokenResponse({
          access_token: 'restored-access',
          refresh_token: 'restored-refresh',
          expires_in: 3600,
        })
      }
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer restored-access')
      return new Response('{}', { status: 200 })
    })

    await ctx.plugin(GoogleApiBroker, {
      clientId: 'client.apps.googleusercontent.com',
      scopes: SCOPES,
    })

    await expect(googleApi(ctx).request({ service: 'calendar', path: 'calendars/primary/events' }))
      .resolves.toMatchObject({ status: 200, ok: true })
    expect(calls).toBe(2)
    expect(await ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)).toMatchObject({
      kind: 'grant',
      payload: {
        provider: 'google-oauth',
        accessToken: 'restored-access',
        refreshToken: 'restored-refresh',
      },
    })
  })

  it('refreshes an expired token and persists the rotated grant for the next restart', async () => {
    const ctx = await harness()
    internals.now = () => 1_000_000
    await authorize(ctx, { expires_in: 1 })

    internals.now = () => 2_000_000
    let calls = 0
    internals.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1
      if (calls === 1) {
        const body = init?.body
        const bodyText = typeof body === 'string' ? body : body instanceof URLSearchParams ? body.toString() : ''
        expect(bodyText).toContain('refresh_token=refresh-token-private')
        return tokenResponse({
          access_token: 'refreshed-access',
          refresh_token: 'rotated-refresh',
          expires_in: 3600,
        })
      }
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer refreshed-access')
      return new Response('{}', { status: 200 })
    })

    await googleApi(ctx).request({ service: 'drive', path: 'files?pageSize=1' })

    expect(await ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)).toMatchObject({
      kind: 'grant',
      payload: {
        provider: 'google-oauth',
        accessToken: 'refreshed-access',
        refreshToken: 'rotated-refresh',
      },
    })
  })

  it('does not swap the restored native Workspace identity to an unrelated gog account', async () => {
    const ctx = await harness()
    internals.now = () => 1_000_000
    await authorize(ctx)
    const run = vi.spyOn(openClawInternals, 'run').mockResolvedValue({
      stdout: JSON.stringify({ accounts: [{ email: 'someone-else@example.com', valid: true }] }),
      stderr: '',
    })
    internals.fetch = async () => new Response(JSON.stringify({
      emailAddress: 'owner@example.com',
    }), { status: 200, headers: { 'content-type': 'application/json' } })

    await expect(ctx.authorization.inspect(GOOGLE_ACCOUNT_KEY)).resolves.toMatchObject({
      kind: 'account', accountType: 'oauth', email: 'owner@example.com',
    })
    expect(run).not.toHaveBeenCalled()
    expect(await ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)).toMatchObject({
      kind: 'grant', payload: { provider: 'google-oauth' },
    })
  })

  it('keeps a durable grant on invalid_client and recovers without another Google login', async () => {
    const ctx = await harness()
    internals.now = () => 1_000_000
    await authorize(ctx, { expires_in: 1 })
    internals.now = () => 2_000_000
    internals.fetch = async () => new Response(JSON.stringify({
      error: 'invalid_client',
      error_description: 'Desktop OAuth application needs configuration',
    }), { status: 401, headers: { 'content-type': 'application/json' } })

    await expect(googleApi(ctx).request({ service: 'calendar', path: 'calendars/primary/events' }))
      .rejects.toMatchObject({ code: 'GOOGLE_REFRESH_FAILED' })
    expect(await ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)).toMatchObject({
      kind: 'grant', payload: { refreshToken: 'refresh-token-private' },
    })

    let apiCalls = 0
    internals.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === 'https://oauth2.googleapis.com/token') return tokenResponse({ access_token: 'recovered-access' })
      apiCalls += 1
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer recovered-access')
      return new Response('{}', { status: 200 })
    }
    await expect(googleApi(ctx).request({ service: 'calendar', path: 'calendars/primary/events' }))
      .resolves.toMatchObject({ status: 200, ok: true })
    expect(apiCalls).toBe(1)
    expect(await ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)).toMatchObject({
      kind: 'grant', payload: { accessToken: 'recovered-access', refreshToken: 'refresh-token-private' },
    })
  })

  it('refreshes a prematurely rejected access token once and persists the replacement', async () => {
    const ctx = await harness()
    internals.now = () => 1_000_000
    await authorize(ctx)
    let apiCalls = 0
    let refreshCalls = 0
    internals.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === 'https://oauth2.googleapis.com/token') {
        refreshCalls += 1
        return tokenResponse({ access_token: 'retry-token', refresh_token: 'rotated-refresh' })
      }
      apiCalls += 1
      const token = new Headers(init?.headers).get('authorization')
      return token === 'Bearer retry-token'
        ? new Response('{}', { status: 200 })
        : new Response('unauthorized', { status: 401 })
    }
    await expect(googleApi(ctx).request({ service: 'gmail', path: 'users/me/messages' }))
      .resolves.toMatchObject({ ok: true, status: 200 })
    expect(apiCalls).toBe(2)
    expect(refreshCalls).toBe(1)
    expect(await ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)).toMatchObject({
      kind: 'grant', payload: { accessToken: 'retry-token', refreshToken: 'rotated-refresh' },
    })
  })

  it('adopts an OAuth grant rotated by the previous Host during restart', async () => {
    const ctx = await harness()
    internals.now = () => 1_000_000
    await authorize(ctx, { expires_in: 1 })
    internals.now = () => 2_000_000
    let attempts = 0
    internals.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === 'https://oauth2.googleapis.com/token') {
        // A side-by-side old Host has already committed the rotated grant
        // after this Host loaded its previous refresh token.
        await ctx.credentials.modifyRecord(GOOGLE_ACCOUNT_KEY, () => Promise.resolve({
          kind: 'grant',
          payload: {
            provider: 'google-oauth', version: 1,
            accessToken: 'updated-by-old-host', refreshToken: 'newer-rotated-refresh',
            expiresAt: 9_000_000, scopes: [...SCOPES],
          },
        }))
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
      }
      attempts += 1
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer updated-by-old-host')
      return new Response('{}', { status: 200 })
    }
    await expect(googleApi(ctx).request({ service: 'drive', path: 'files' }))
      .resolves.toMatchObject({ ok: true, status: 200 })
    expect(attempts).toBe(1)
    expect(await ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)).toMatchObject({
      kind: 'grant', payload: { accessToken: 'updated-by-old-host', refreshToken: 'newer-rotated-refresh' },
    })
  })

  it('removes a revoked refresh token only on explicit Google invalid_grant', async () => {
    const ctx = await harness()
    internals.now = () => 1_000_000
    await authorize(ctx, { expires_in: 1 })
    internals.now = () => 2_000_000
    internals.fetch = async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
    await expect(googleApi(ctx).request({ service: 'drive', path: 'files' }))
      .rejects.toMatchObject({ code: 'GOOGLE_REAUTH_REQUIRED' })
    expect(await ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)).toBeUndefined()
  })

  it('does not lose a grant on malformed or temporary provider errors', async () => {
    const ctx = await harness()
    internals.now = () => 1_000_000
    await authorize(ctx, { expires_in: 1 })
    internals.now = () => 2_000_000
    for (const response of [
      new Response('<html>proxy rejected</html>', { status: 401 }),
      new Response(JSON.stringify({ error: 'temporarily_unavailable' }), { status: 400 }),
      new Response('server unavailable', { status: 503 }),
    ]) {
      internals.fetch = async () => response
      await expect(googleApi(ctx).request({ service: 'calendar', path: 'calendars/primary/events' }))
        .rejects.toMatchObject({ code: 'GOOGLE_REFRESH_FAILED' })
      expect(await ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)).toMatchObject({
        kind: 'grant', payload: { refreshToken: 'refresh-token-private' },
      })
    }
  })

  it('rechecks each caller scope after callers share one in-flight refresh', async () => {
    const ctx = await harness()
    internals.now = () => 1_000_000
    await authorize(ctx, { expires_in: 1 })

    internals.now = () => 2_000_000
    const refresh = Promise.withResolvers<Response>()
    let apiCalls = 0
    let refreshCalls = 0
    internals.fetch = (async (input: RequestInfo | URL) => {
      const inputUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (inputUrl === 'https://oauth2.googleapis.com/token') {
        refreshCalls += 1
        return refresh.promise
      }
      apiCalls += 1
      return new Response('{}', { status: 200 })
    })

    const gmailRequest = googleApi(ctx).request({ service: 'gmail', path: 'users/me/messages?maxResults=1' })
    const driveRequest = googleApi(ctx).request({ service: 'drive', path: 'files?pageSize=1' })
    refresh.resolve(tokenResponse({
      access_token: 'gmail-only-access',
      refresh_token: 'gmail-only-refresh',
      scope: GMAIL_SCOPE,
    }))

    await expect(gmailRequest).resolves.toMatchObject({ status: 200, ok: true })
    await expect(driveRequest).rejects.toMatchObject({ code: 'GOOGLE_SCOPE_DENIED' })
    expect(refreshCalls).toBe(1)
    expect(apiCalls).toBe(1)
    expect(await ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)).toMatchObject({
      kind: 'grant',
      payload: {
        provider: 'google-oauth',
        accessToken: 'gmail-only-access',
        refreshToken: 'gmail-only-refresh',
        scopes: [GMAIL_SCOPE],
      },
    })
  })

  it('fails closed on caller-controlled destinations and credential headers', async () => {
    const ctx = await harness()
    internals.now = () => 1_000_000
    await authorize(ctx)

    await expect(googleApi(ctx).request({ service: 'gmail', path: '//evil.example/steal' }))
      .rejects.toMatchObject({ code: 'GOOGLE_PATH_DENIED' })
    await expect(googleApi(ctx).request({
      service: 'drive',
      path: 'files',
      headers: { Authorization: 'Bearer model-supplied-token' },
    })).rejects.toMatchObject({ code: 'GOOGLE_HEADER_DENIED' })
    await expect(googleApi(ctx).request({ service: 'calendar', path: 'https://evil.example/' }))
      .rejects.toMatchObject({ code: 'GOOGLE_PATH_DENIED' })
  })

  it('disconnects locally even if provider revocation fails and requires reauthorization afterward', async () => {
    const ctx = await harness()
    internals.now = () => 1_000_000
    await authorize(ctx)
    internals.fetch = (async () => { throw new Error('provider unavailable') })

    await expect(googleApi(ctx).disconnect()).resolves.toEqual({ revoked: false })
    expect(await ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)).toBeUndefined()
    await expect(googleApi(ctx).request({ service: 'gmail', path: 'users/me/messages' }))
      .rejects.toMatchObject({ code: 'GOOGLE_REAUTH_REQUIRED' })
  })
})

it('warms the native People API search cache only inside the authorized contacts service boundary', async () => {
  const ctx = await harness()
  await authorize(ctx)
  const requests: Array<{ url: string; method: string }> = []
  internals.fetch = (async (input, init) => {
    requests.push({ url: typeof input==='string'?input:input instanceof URL?input.href:input.url, method: init?.method ?? 'GET' })
    return new Response(JSON.stringify(requests.length === 1 ? {} : { results: [{ person: { names: [{ displayName: 'QA' }] } }] }), { status: 200 })
  })
  const result = await googleApi(ctx).request({ service: 'contacts', path: './people:searchContacts?query=QA&readMask=names%2CemailAddresses&pageSize=5' })
  expect(result.ok).toBe(true)
  expect(requests).toHaveLength(2)
  const first = new URL(requests[0]!.url), second = new URL(requests[1]!.url)
  expect(first.origin).toBe('https://people.googleapis.com')
  expect(first.pathname).toBe('/v1/people:searchContacts')
  expect(first.searchParams.get('query')).toBe('')
  expect(second.searchParams.get('query')).toBe('QA')
  expect(first.searchParams.get('readMask')).toBe('names,emailAddresses')
  expect(requests.every(request => request.method === 'GET')).toBe(true)
})
it('does not run the named People API search when its native warmup fails', async () => {
  const ctx = await harness()
  await authorize(ctx)
  const fetchSpy = vi.fn(async () => new Response('{"error":"temporary"}', { status: 503 }))
  internals.fetch = fetchSpy
  const result = await googleApi(ctx).request({ service: 'contacts', path: './people:searchContacts?query=QA&readMask=names%2CemailAddresses' })
  expect(result).toMatchObject({ status: 503, ok: false })
  expect(fetchSpy).toHaveBeenCalledOnce()
})

describe('pinned native Google workspace transactions', () => {
  it('uses one authorized native grant with no fallback or retry after 401', async () => {
    const ctx = await harness()
    try {
      await authorize(ctx)
      const fetch = vi.fn(async (_url: URL | RequestInfo, _init?: RequestInit) => new Response('{}', { status: 401 }))
      internals.fetch = fetch
      const api = googleApi(ctx)
      const result = await api.nativeWorkspaceTransaction(['drive','docs'], async (request) => {
        const first = await request({ service: 'drive', path: 'files/root' })
        expect(first.status).toBe(401)
        return first.status
      })
      expect(result).toBe(401)
      expect(fetch).toHaveBeenCalledOnce()
      expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer access-token-private')
    } finally { await ctx.fiber.dispose() }
  })
  it('requires every requested scope before starting, and expires callback access when finished', async () => {
    const ctx = await harness()
    try {
      await authorize(ctx, { scope: 'https://www.googleapis.com/auth/drive' })
      const fetch = vi.fn(async () => new Response('{}', { status: 200 }))
      internals.fetch = fetch
      const action = vi.fn(async () => {})
      await expect(googleApi(ctx).nativeWorkspaceTransaction(['drive','docs'], action)).rejects.toMatchObject({ code: 'GOOGLE_SCOPE_DENIED' })
      expect(action).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
      const late = await googleApi(ctx).nativeWorkspaceTransaction(['drive'], async (request) => {
        await expect(request({ service: 'docs', path: 'documents/synthetic1234' })).rejects.toMatchObject({ code: 'GOOGLE_SCOPE_DENIED' })
        return request
      })
      await expect(late({ service: 'drive', path: 'files/root' })).rejects.toMatchObject({ code: 'GOOGLE_TRANSACTION_CLOSED' })
      expect(fetch).not.toHaveBeenCalled()
    } finally { await ctx.fiber.dispose() }
  })
  it('propagates transaction cancellation even when an individual request supplies another signal', async () => {
    const ctx = await harness()
    try {
      await authorize(ctx)
      const transaction = new AbortController()
      const perRequest = new AbortController()
      let observed: AbortSignal | null | undefined
      internals.fetch = async (_url, init) => {
        observed = init?.signal
        transaction.abort()
        expect(observed?.aborted).toBe(true)
        return new Response('{}')
      }
      await googleApi(ctx).nativeWorkspaceTransaction(['drive'], async (request) => {
        await request({ service: 'drive', path: 'files/root', signal: perRequest.signal })
      }, transaction.signal)
      expect(observed?.aborted).toBe(true)
    } finally { await ctx.fiber.dispose() }
  })
  it('stops when a separate Host removes the durable native grant between steps', async () => {
    const ctx = await harness()
    try {
      await authorize(ctx)
      const fetch = vi.fn(async () => new Response('{}'))
      internals.fetch = fetch
      await googleApi(ctx).nativeWorkspaceTransaction(['drive'], async (request) => {
        await request({ service: 'drive', path: 'files/root' })
        await ctx.credentials.deleteRecord(GOOGLE_ACCOUNT_KEY)
        await expect(request({ service: 'drive', path: 'files/synthetic1234/copy', method: 'POST' }))
          .rejects.toMatchObject({ code: 'GOOGLE_TRANSACTION_CLOSED' })
      })
      expect(fetch).toHaveBeenCalledOnce()
    } finally { await ctx.fiber.dispose() }
  })
  it('requires a fresh native grant before calling the transaction callback', async () => {
    const ctx = await harness()
    try {
      await authorize(ctx, { expires_in: 1 })
      const fetch = vi.fn()
      internals.fetch = fetch
      const action = vi.fn(async () => {})
      await expect(googleApi(ctx).nativeWorkspaceTransaction(['drive', 'docs'], action))
        .rejects.toMatchObject({ code: 'GOOGLE_REAUTH_REQUIRED' })
      expect(fetch).not.toHaveBeenCalled()
      expect(action).not.toHaveBeenCalled()
    } finally { await ctx.fiber.dispose() }
  })
  it('does not fall back to the cached native token after adopting a different CLI account', async () => {
    const ctx = await harness()
    try {
      await authorize(ctx)
      await ctx.credentials.modifyRecord(GOOGLE_ACCOUNT_KEY, async () => ({
        kind: 'grant', payload: { provider: 'openclaw-gog', account: 'qa@example.invalid' },
      }))
      const fetch = vi.fn(), action = vi.fn(async () => {})
      internals.fetch = fetch
      await expect(googleApi(ctx).nativeWorkspaceTransaction(['drive', 'docs'], action))
        .rejects.toMatchObject({ code: 'GOOGLE_NATIVE_REQUIRED' })
      expect(fetch).not.toHaveBeenCalled()
      expect(action).not.toHaveBeenCalled()
    } finally { await ctx.fiber.dispose() }
  })
  it('refuses invalid scopes and a durable grant already removed before entering', async () => {
    const ctx = await harness()
    try {
      await authorize(ctx)
      const fetch = vi.fn(), action = vi.fn(async () => {})
      internals.fetch = fetch
      await expect(googleApi(ctx).nativeWorkspaceTransaction([], action)).rejects.toMatchObject({ code: 'GOOGLE_SCOPE_DENIED' })
      await expect(googleApi(ctx).nativeWorkspaceTransaction(['not-a-service' as never], action))
        .rejects.toMatchObject({ code: 'GOOGLE_SCOPE_DENIED' })
      await ctx.credentials.deleteRecord(GOOGLE_ACCOUNT_KEY)
      await expect(googleApi(ctx).nativeWorkspaceTransaction(['drive'], action)).rejects.toMatchObject({ code: 'GOOGLE_TRANSACTION_CLOSED' })
      expect(action).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
    } finally { await ctx.fiber.dispose() }
  })
  it('does not refresh or send another native request after expiry between steps', async () => {
    const ctx = await harness()
    try {
      let now = 1_000_000
      internals.now = () => now
      await authorize(ctx, { expires_in: 3600 })
      const fetch = vi.fn(async () => new Response('{}'))
      internals.fetch = fetch
      await googleApi(ctx).nativeWorkspaceTransaction(['drive'], async (request) => {
        await request({ service: 'drive', path: 'files/root' })
        now += 3_600_001
        await expect(request({ service: 'drive', path: 'files/synthetic1234/copy', method: 'POST' }))
          .rejects.toMatchObject({ code: 'GOOGLE_TRANSACTION_CLOSED' })
      })
      expect(fetch).toHaveBeenCalledOnce()
    } finally { await ctx.fiber.dispose() }
  })
  it('does not invent a content type for a native empty response', async () => {
    const ctx = await harness()
    try {
      await authorize(ctx)
      internals.fetch = async () => new Response(null, { status: 204 })
      const result = await googleApi(ctx).nativeWorkspaceTransaction(['drive'], async request => request({ service: 'drive', path: 'files/root' }))
      expect(result).toEqual({ status: 204, ok: true, body: '' })
    } finally { await ctx.fiber.dispose() }
  })
  it('supports an individual signal or transaction signal alone and never sends an aborted request', async () => {
    const ctx = await harness()
    try {
      await authorize(ctx)
      const parent = new AbortController(), child = new AbortController()
      const received: Array<AbortSignal | null | undefined> = []
      internals.fetch = async (_url, init) => {
        received.push(init?.signal)
        return new Response('{}')
      }
      await googleApi(ctx).nativeWorkspaceTransaction(['drive'], async (request) => {
        await request({ service: 'drive', path: 'files/root', signal: child.signal })
      })
      await googleApi(ctx).nativeWorkspaceTransaction(['drive'], async (request) => {
        await request({ service: 'drive', path: 'files/root' })
        parent.abort()
        await expect(request({ service: 'drive', path: 'files/other' })).rejects.toMatchObject({ name: 'AbortError' })
      }, parent.signal)
      expect(received).toEqual([child.signal, parent.signal])
    } finally { await ctx.fiber.dispose() }
  })
  it('refreshes an expired native grant before a pinned read-only background transaction', async () => {
    const ctx = await harness()
    try {
      internals.now = () => 1_000_000
      await authorize(ctx, { expires_in: 1 })
      internals.now = () => 2_000_000
      const requests: string[] = []
      internals.fetch = async (input, init) => {
        const url = String(input)
        requests.push(url)
        if (url === 'https://oauth2.googleapis.com/token') {
          return tokenResponse({ access_token: 'fresh-native-read-token', refresh_token: 'fresh-native-read-refresh' })
        }
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fresh-native-read-token')
        return new Response('{}')
      }
      await googleApi(ctx).nativeWorkspaceReadTransaction(['calendar'], async (request) => {
        await expect(request({ service: 'calendar', path: 'calendars/primary?fields=id' })).resolves.toMatchObject({ ok: true })
        await expect(request({ service: 'calendar', path: 'calendars/primary/events', method: 'POST', body: '{}' }))
          .rejects.toMatchObject({ code: 'GOOGLE_SCOPE_DENIED' })
      })
      expect(requests).toHaveLength(2)
      expect(requests[0]).toBe('https://oauth2.googleapis.com/token')
      expect(requests[1]).toContain('/calendars/primary?fields=id')
    } finally { await ctx.fiber.dispose() }
  })
  it('does not accept a delayed refresh response after the human has revoked the native authorization', async () => {
    const ctx = await harness()
    try {
      internals.now = () => 1_000_000
      await authorize(ctx, { expires_in: 1 })
      internals.now = () => 2_000_000
      const read = vi.fn(async () => {})
      internals.fetch = async (input) => {
        expect(String(input)).toBe('https://oauth2.googleapis.com/token')
        await ctx.credentials.deleteRecord(GOOGLE_ACCOUNT_KEY)
        return tokenResponse({ access_token: 'must-not-be-restored', refresh_token: 'must-not-be-restored-refresh' })
      }
      await expect(googleApi(ctx).nativeWorkspaceReadTransaction(['calendar'], read))
        .rejects.toMatchObject({ code: 'GOOGLE_TRANSACTION_CLOSED' })
      expect(read).not.toHaveBeenCalled()
      expect(await ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)).toBeUndefined()
    } finally { await ctx.fiber.dispose() }
  })
  it('does not adopt a different durable account after a rejected background refresh', async () => {
    const ctx = await harness()
    try {
      internals.now = () => 1_000_000
      await authorize(ctx, { expires_in: 1 })
      internals.now = () => 2_000_000
      const read = vi.fn(async () => {})
      internals.fetch = async (input) => {
        expect(String(input)).toBe('https://oauth2.googleapis.com/token')
        await ctx.credentials.modifyRecord(GOOGLE_ACCOUNT_KEY, () => Promise.resolve({ kind: 'grant',
          payload: { provider: 'google-oauth', version: 1, accessToken: 'other-account-token',
            refreshToken: 'other-account-refresh', expiresAt: 9_000_000, scopes: [...SCOPES] } }))
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
      }
      await expect(googleApi(ctx).nativeWorkspaceReadTransaction(['calendar'], read))
        .rejects.toMatchObject({ code: 'GOOGLE_REAUTH_REQUIRED' })
      expect(read).not.toHaveBeenCalled()
      expect(await ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)).toMatchObject({ payload: { accessToken: 'other-account-token' } })
    } finally { await ctx.fiber.dispose() }
  })
  it('does not attempt a background refresh after another Host replaces the durable grant', async () => {
    const ctx = await harness()
    try {
      internals.now = () => 1_000_000
      await authorize(ctx, { expires_in: 1 })
      internals.now = () => 2_000_000
      await ctx.credentials.deleteRecord(GOOGLE_ACCOUNT_KEY)
      const fetch = vi.fn(); internals.fetch = fetch
      const read = vi.fn(async () => {})
      await expect(googleApi(ctx).nativeWorkspaceReadTransaction(['calendar'], read))
        .rejects.toMatchObject({ code: 'GOOGLE_TRANSACTION_CLOSED' })
      expect(read).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
    } finally { await ctx.fiber.dispose() }
  })
  it('does not enter the native transaction without a grant', async () => {
    const ctx = await harness()
    try {
      const fetch = vi.fn(); internals.fetch = fetch
      const action = vi.fn(async () => {})
      await expect(googleApi(ctx).nativeWorkspaceTransaction(['drive','docs'], action)).rejects.toMatchObject({ code: 'GOOGLE_REAUTH_REQUIRED' })
      expect(action).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled()
    } finally { await ctx.fiber.dispose() }
  })
})
