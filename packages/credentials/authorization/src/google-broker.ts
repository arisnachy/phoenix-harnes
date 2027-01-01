/**
 * Host-only Google Workspace OAuth broker.
 *
 * The browser ceremony uses Google's Desktop/installed-application flow with a
 * loopback redirect, PKCE S256, and state. Access and refresh tokens remain
 * Host-owned and are persisted only as an opaque authorization grant in the
 * credential provider so a normal PHOENIX restart can resume the user's Google
 * session and refresh it silently. They are never exposed through model-facing
 * authorization telemetry or Google tool results.
 *
 * API callers choose a fixed Google service rather than supplying an arbitrary
 * URL or OAuth scope. The local credential provider's documented same-UID
 * filesystem limitation still applies; deployments needing a stronger boundary
 * can replace that provider without changing this broker's grant contract.
 *
 * @module @phoenix-ai/dsh-authorization/google
 */

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { Service, type Context } from '@phoenix-ai/cordis'
import { credentialKey, credentialRef, type CredentialKey } from '@phoenix-ai/dsh-credentials'
import { AuthorizationError, type AuthorizationSession, type AuthorizationTelemetry } from './index.ts'
import {
  authorizeGoogleWithOpenClaw,
  disconnectGoogleWithOpenClaw,
  findOpenClawGoogleAccount,
  registerOpenClawGithubAuthorization,
  requestGoogleWithOpenClaw,
} from './openclaw-workspace.ts'

/** Durable Host-owned Google account authorization record. */
export const GOOGLE_ACCOUNT_KEY: CredentialKey = credentialKey('authorization-google', 'account')
/** Durable public OAuth application id used when deployment env does not provide one. */
export const GOOGLE_CLIENT_ID_REF = credentialRef('PHOENIX_GOOGLE_OAUTH_CLIENT_ID')
/** Secret half of a Google Desktop OAuth client, stored only in the credential provider. */
export const GOOGLE_CLIENT_SECRET_REF = credentialRef('PHOENIX_GOOGLE_OAUTH_CLIENT_SECRET')

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke'
const LOOPBACK_HOST = '127.0.0.1'
const CALLBACK_PATH = '/oauth2/callback'
const EXPIRY_SKEW_MS = 60_000

/** Deployment configuration. */
export interface Config {
  /** Google Desktop OAuth client id. It identifies the app; it is not a user secret. */
  clientId?: string
  /** Optional Google Desktop OAuth client secret. Prefer credential storage over source config. */
  clientSecret?: string
  /** Consent set offered to the human. Installed apps do not support incremental authorization. */
  scopes: readonly string[]
}

interface ResolvedSpec {
  clientId?: string
  clientSecret?: string
  scopes: readonly string[]
}

interface GoogleGrant {
  accessToken: string
  refreshToken?: string
  expiresAt: number
  scopes: readonly string[]
}

function sameGoogleGrant(left: GoogleGrant | undefined, right: GoogleGrant): boolean {
  return left !== undefined && left.accessToken === right.accessToken && left.refreshToken === right.refreshToken
    && left.expiresAt === right.expiresAt && left.scopes.length === right.scopes.length
    && right.scopes.every(scope => left.scopes.includes(scope))
}

interface DurableGoogleGrantV1 {
  provider: 'google-oauth'
  version: 1
  accessToken: string
  refreshToken?: string
  expiresAt: number
  scopes: string[]
}

const GOOGLE_GRANT_VERSION = 1

interface TokenResponse {
  access_token: string
  expires_in: number
  token_type: string
  refresh_token?: string
  scope?: string
}

/** Google Workspace surfaces whose destination and scope are broker-owned. */
export type GoogleWorkspaceService =
  | 'gmail'
  | 'calendar'
  | 'drive'
  | 'docs'
  | 'sheets'
  | 'slides'
  | 'contacts'

interface ServiceSpec {
  base: string
  uploadBase?: string
  scope: string
  name: string
  description: string
  category: string
}

const SERVICES: Readonly<Record<GoogleWorkspaceService, ServiceSpec>> = {
  gmail: {
    base: 'https://gmail.googleapis.com/gmail/v1/',
    uploadBase: 'https://gmail.googleapis.com/upload/gmail/v1/',
    scope: 'https://www.googleapis.com/auth/gmail.modify',
    name: 'Gmail',
    description: 'Read, organize, draft, and send mail through the user-authorized Gmail scope.',
    category: 'Communication',
  },
  calendar: {
    base: 'https://www.googleapis.com/calendar/v3/',
    scope: 'https://www.googleapis.com/auth/calendar',
    name: 'Google Calendar',
    description: 'Read and manage calendars and events with the connected Google account.',
    category: 'Productivity',
  },
  drive: {
    base: 'https://www.googleapis.com/drive/v3/',
    uploadBase: 'https://www.googleapis.com/upload/drive/v3/',
    scope: 'https://www.googleapis.com/auth/drive',
    name: 'Google Drive',
    description: 'Find, read, create, and manage files in Google Drive.',
    category: 'Storage',
  },
  docs: {
    base: 'https://docs.googleapis.com/v1/',
    scope: 'https://www.googleapis.com/auth/documents',
    name: 'Google Docs',
    description: 'Read and edit Google Docs through the official Documents API.',
    category: 'Productivity',
  },
  sheets: {
    base: 'https://sheets.googleapis.com/v4/',
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    name: 'Google Sheets',
    description: 'Read and edit spreadsheets through the Google Sheets API.',
    category: 'Productivity',
  },
  slides: {
    base: 'https://slides.googleapis.com/v1/',
    scope: 'https://www.googleapis.com/auth/presentations',
    name: 'Google Slides',
    description: 'Read and edit presentations through the Google Slides API.',
    category: 'Productivity',
  },
  contacts: {
    base: 'https://people.googleapis.com/v1/',
    scope: 'https://www.googleapis.com/auth/contacts',
    name: 'Google Contacts',
    description: 'Read and manage contacts through the Google People API.',
    category: 'Communication',
  },
}

function serviceCatalog(): NonNullable<Extract<AuthorizationTelemetry, { kind: 'account' }>['connectors']> {
  return (Object.entries(SERVICES) as Array<[GoogleWorkspaceService, ServiceSpec]>).map(([id, spec]) => ({
    id,
    name: spec.name,
    description: spec.description,
    category: spec.category,
    accessible: true,
    enabled: true,
    installed: true,
    callable: false,
  }))
}

function serviceTelemetry(grant: GoogleGrant): NonNullable<Extract<AuthorizationTelemetry, { kind: 'account' }>['connectors']> {
  return serviceCatalog().map((connector) => {
    const spec = SERVICES[connector.id as GoogleWorkspaceService]
    const granted = grant.scopes.includes(spec.scope)
    return { ...connector, callable: granted }
  })
}

/** One Host-side Google API operation through the broker. */
export interface GoogleApiRequest {
  /** Fixed Google service; determines both destination root and required OAuth scope. */
  service: GoogleWorkspaceService
  /** Relative API path below that service root, including an optional query string. */
  path: string
  /** HTTP method; defaults to GET. */
  method?: string
  /** Caller headers; credential and cookie headers are forbidden. */
  headers?: Readonly<Record<string, string>>
  /** Optional body forwarded unchanged. */
  body?: BodyInit | null
  /** Use the service's fixed upload root where one exists. */
  upload?: boolean
  /** Optional cancellation signal. */
  signal?: AbortSignal
}

/** Secret-free Google API result. Response headers are intentionally not forwarded wholesale. */
export interface GoogleApiResponse {
  status: number
  ok: boolean
  contentType?: string
  body: string
}

/** Provider-confirmed calendar identity, for internal scheduling only. */
export interface GoogleCalendarIdentity {
  readonly accountKey: string
  readonly calendarId: string
}

/** Host-only linkage from one reviewed creation to a persistent owner notice. */
export interface GoogleCalendarReminderScheduler {
  link(input: {
    readonly identity: GoogleCalendarIdentity
    readonly ownerAgentId: string
    readonly leadMinutes: number
    readonly event: unknown
  }): Promise<{ readonly taskId: string; readonly runAt: string } | undefined>
}

// Privately scoped to this Host graph, not a Cordis service or model-visible tool.
const calendarReminderSchedulers = new WeakMap<Context, { readonly scheduler: GoogleCalendarReminderScheduler }>()

/** Register the trusted Host's reminder linker for its own root graph.
 * @param ctx - Host context used to identify the root graph.
 * @param scheduler - Local scheduler restricted to reviewed calendar creation.
 * @returns Idempotent disposer that cannot remove a later registration.
 */
export function installGoogleCalendarReminderScheduler(ctx: Context, scheduler: GoogleCalendarReminderScheduler): () => void {
  const root = ctx.root
  if (calendarReminderSchedulers.has(root)) throw Error('Calendar reminder scheduler is already installed')
  const registration = { scheduler }
  calendarReminderSchedulers.set(root, registration)
  return () => {
    if (calendarReminderSchedulers.get(root) === registration) calendarReminderSchedulers.delete(root)
  }
}

/** Resolve only the trusted scheduler in the calling Host graph.
 * @param ctx - Context of the reviewed Workspace tool.
 * @returns The optional private scheduler, never a model-callable service.
 */
export function getGoogleCalendarReminderScheduler(ctx: Context): GoogleCalendarReminderScheduler | undefined {
  return calendarReminderSchedulers.get(ctx.root)?.scheduler
}

function calendarIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024
    && /^[A-Za-z0-9_.@+\-]+$/u.test(value) && value !== '.' && value !== '..'
}

/**
 * Read the actual calendar account and target while the native broker pins the same authorization.
 * @param request - Host-only requester scoped to the existing Calendar permission.
 * @param calendar - Exact requested calendar id, or the primary alias.
 * @returns A hashed account binding and canonical provider calendar id.
 */
export async function readNativeCalendarIdentity(request: (input: GoogleApiRequest) => Promise<GoogleApiResponse>,
  calendar: string): Promise<GoogleCalendarIdentity> {
  if (!calendarIdentifier(calendar)) throw Error('Invalid calendar identity')
  const readId = async (id: string): Promise<string> => {
    const result = await request({ service: 'calendar', path: 'calendars/' + encodeURIComponent(id) + '?fields=id' })
    if (!result.ok || result.status < 200 || result.status >= 300 || result.body.length > 8192) throw Error('Calendar identity unavailable')
    const row: unknown = JSON.parse(result.body)
    if (!row || typeof row !== 'object' || !('id' in row) || !calendarIdentifier(row.id) || row.id === 'primary') {
      throw Error('Unverified calendar identity')
    }
    return row.id
  }
  const primary = await readId('primary')
  const calendarId = calendar === 'primary' || calendar === primary ? primary : await readId(calendar)
  if (calendar !== 'primary' && calendarId !== calendar) throw Error('Calendar identity changed')
  return { accountKey: createHash('sha256').update('phoenix-google-calendar-account-v1:' + primary).digest('hex'), calendarId }
}

interface LoopbackReceiver {
  redirectUri: string
  code: Promise<string>
  close(): Promise<void>
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function normalizeGoogleClientId(value: string): string {
  const clientId = value.trim()
  if (!/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/u.test(clientId)) {
    throw new AuthorizationError(
      'Google OAuth client id must be a Desktop OAuth client id ending in .apps.googleusercontent.com',
      'GOOGLE_CLIENT_INVALID',
    )
  }
  return clientId
}

function gmailProfileEmail(body: string): string | undefined {
  try {
    const value: unknown = JSON.parse(body)
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
    const email = (value as { emailAddress?: unknown }).emailAddress
    if (typeof email !== 'string') return undefined
    const normalized = email.trim()
    if (normalized.length === 0 || normalized.length > 320 || !normalized.includes('@')) return undefined
    return normalized
  } catch {
    return undefined
  }
}

/**
 * Resolve broker configuration without inventing scopes or a deployment identity.
 * @param config - deployment-owned Google OAuth client id and requested scopes.
 * @returns validated, normalized broker configuration.
 */
export function resolveGoogleSpec(config: Config): ResolvedSpec {
  if (!Array.isArray(config.scopes) || config.scopes.length === 0) {
    throw new TypeError('authorization-google: scopes must contain at least one OAuth scope')
  }
  const scopes = config.scopes.map((scope) => {
    if (!nonEmpty(scope)) throw new TypeError('authorization-google: every scope must be a non-empty string')
    return scope.trim()
  })
  if (new Set(scopes).size !== scopes.length) {
    throw new TypeError('authorization-google: scopes must not contain duplicates')
  }
  const clientId = nonEmpty(config.clientId) ? config.clientId.trim() : undefined
  const clientSecret = nonEmpty(config.clientSecret) ? config.clientSecret.trim() : undefined
  return {
    scopes,
    ...(clientId === undefined ? {} : { clientId }),
    ...(clientSecret === undefined ? {} : { clientSecret }),
  }
}

function base64url(value: Buffer): string {
  return value.toString('base64url')
}

function createPkce(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(48))
  return {
    verifier,
    challenge: base64url(createHash('sha256').update(verifier, 'ascii').digest()),
  }
}

function parseGrantedScopes(value: string | undefined): readonly string[] {
  if (!nonEmpty(value)) {
    throw new AuthorizationError(
      'Google did not report the scopes actually granted; refusing to assume consent',
      'GOOGLE_SCOPE_UNVERIFIED',
    )
  }
  return [...new Set(value.trim().split(/\s+/u))]
}

function durableGoogleGrant(value: unknown): GoogleGrant | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const payload = value as Partial<DurableGoogleGrantV1>
  if (payload.provider !== 'google-oauth' || payload.version !== GOOGLE_GRANT_VERSION) return undefined
  if (!nonEmpty(payload.accessToken)
    || (payload.refreshToken !== undefined && !nonEmpty(payload.refreshToken))
    || typeof payload.expiresAt !== 'number'
    || !Number.isFinite(payload.expiresAt)
    || payload.expiresAt <= 0
    || !Array.isArray(payload.scopes)
    || payload.scopes.length === 0
    || !payload.scopes.every(nonEmpty)) return undefined
  return {
    accessToken: payload.accessToken,
    ...(payload.refreshToken === undefined ? {} : { refreshToken: payload.refreshToken }),
    expiresAt: payload.expiresAt,
    scopes: [...new Set(payload.scopes)],
  }
}

function parseTokenResponse(value: unknown): TokenResponse {
  if (value === null || typeof value !== 'object') {
    throw new AuthorizationError('Google returned an invalid token response', 'GOOGLE_TOKEN_RESPONSE')
  }
  const token = value as Partial<TokenResponse>
  if (!nonEmpty(token.access_token)
    || typeof token.expires_in !== 'number'
    || !Number.isFinite(token.expires_in)
    || token.expires_in <= 0
    || !nonEmpty(token.token_type)) {
    throw new AuthorizationError('Google returned an incomplete token response', 'GOOGLE_TOKEN_RESPONSE')
  }
  if (token.refresh_token !== undefined && !nonEmpty(token.refresh_token)) {
    throw new AuthorizationError('Google returned an invalid refresh credential', 'GOOGLE_TOKEN_RESPONSE')
  }
  if (token.scope !== undefined && typeof token.scope !== 'string') {
    throw new AuthorizationError('Google returned an invalid scope list', 'GOOGLE_TOKEN_RESPONSE')
  }
  return token as TokenResponse
}

async function readTokenResponse(response: Response): Promise<TokenResponse> {
  let value: unknown
  try {
    value = await response.json()
  } catch {
    throw new AuthorizationError('Google returned a non-JSON token response', 'GOOGLE_TOKEN_RESPONSE')
  }
  return parseTokenResponse(value)
}

/** Only Google's explicit invalid_grant proves that the saved refresh token
 * cannot be reused. Other 400/401 errors (invalid_client, malformed OAuth
 * app setup, proxy failures) must NOT delete the user's durable connection. */
async function revokedGoogleRefreshToken(response: Response): Promise<boolean> {
  if (response.status !== 400 && response.status !== 401) return false
  try {
    const body: unknown = await response.json()
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return false
    return (body as { error?: unknown }).error === 'invalid_grant'
  } catch {
    return false
  }
}

function form(fields: Readonly<Record<string, string>>): URLSearchParams {
  const body = new URLSearchParams()
  for (const [key, value] of Object.entries(fields)) body.set(key, value)
  return body
}

function serviceUrl(request: GoogleApiRequest): { url: URL; scope: string } {
  const spec = SERVICES[request.service] as ServiceSpec | undefined
  if (spec === undefined) {
    throw new AuthorizationError('Google broker service is not allowed', 'GOOGLE_SERVICE_DENIED')
  }
  const rawPath = request.path
  if (!nonEmpty(rawPath)
    || rawPath.startsWith('/')
    || rawPath.includes('\\')
    || /^[a-z][a-z0-9+.-]*:/iu.test(rawPath)) {
    throw new AuthorizationError('Google broker path must be relative to the selected service', 'GOOGLE_PATH_DENIED')
  }
  const baseText = request.upload === true ? spec.uploadBase : spec.base
  if (baseText === undefined) {
    throw new AuthorizationError('The selected Google service has no upload endpoint', 'GOOGLE_PATH_DENIED')
  }
  const base = new URL(baseText)
  const url = new URL(rawPath, base)
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || url.hash !== '') {
    throw new AuthorizationError('Google broker path escaped the selected service boundary', 'GOOGLE_PATH_DENIED')
  }
  return { url, scope: spec.scope }
}

function callerHeaders(headers: Readonly<Record<string, string>> | undefined): Headers {
  const result = new Headers()
  for (const [name, value] of Object.entries(headers ?? {})) {
    const lower = name.toLowerCase()
    if (lower === 'authorization'
      || lower === 'proxy-authorization'
      || lower === 'cookie'
      || lower === 'set-cookie') {
      throw new AuthorizationError(`Google broker refuses caller credential header "${name}"`, 'GOOGLE_HEADER_DENIED')
    }
    result.set(name, value)
  }
  return result
}

function apiFetchInit(request: GoogleApiRequest, headers: Headers): RequestInit {
  return {
    method: request.method ?? 'GET',
    headers,
    redirect: 'error',
    ...(request.body === undefined ? {} : { body: request.body }),
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  }
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(0, LOOPBACK_HOST)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') {
    await new Promise<void>(resolve => server.close(() =>{  resolve() }))
    throw new AuthorizationError('Google loopback receiver did not bind an IP port', 'GOOGLE_CALLBACK_BIND')
  }
  return (address).port
}

async function closeServer(server: Server): Promise<void> {
  if (!server.listening) return
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error === undefined) resolve()
      else reject(error)
    })
  })
}

async function openLoopback(expectedState: string, signal: AbortSignal): Promise<LoopbackReceiver> {
  const settled = Promise.withResolvers<string>()
  let finished = false
  const server = createServer((request, response) => {
    const finish = (status: number, text: string): void => {
      response.statusCode = status
      response.setHeader('content-type', 'text/plain; charset=utf-8')
      response.setHeader('cache-control', 'no-store')
      response.setHeader('x-content-type-options', 'nosniff')
      response.end(text)
    }
    if (request.method !== 'GET' || request.url === undefined) {
      finish(404, 'Not found')
      return
    }
    const callback = new URL(request.url, `http://${LOOPBACK_HOST}`)
    if (callback.pathname !== CALLBACK_PATH) {
      finish(404, 'Not found')
      return
    }
    if (finished) {
      finish(409, 'Authorization already completed. Return to PHOENIX.')
      return
    }
    if (callback.searchParams.get('state') !== expectedState) {
      finished = true
      finish(400, 'Authorization rejected. Return to PHOENIX and try again.')
      settled.reject(new AuthorizationError('Google OAuth state did not match', 'GOOGLE_STATE_MISMATCH'))
      return
    }
    if (callback.searchParams.get('error') !== null) {
      finished = true
      finish(400, 'Google authorization was not completed. Return to PHOENIX.')
      settled.reject(new AuthorizationError('Google authorization was declined or refused', 'GOOGLE_AUTH_REFUSED'))
      return
    }
    const code = callback.searchParams.get('code')
    if (!nonEmpty(code)) {
      finished = true
      finish(400, 'Authorization response was incomplete. Return to PHOENIX.')
      settled.reject(new AuthorizationError('Google returned no authorization code', 'GOOGLE_CODE_MISSING'))
      return
    }
    finished = true
    finish(200, 'Google authorization completed. You can close this tab and return to PHOENIX.')
    settled.resolve(code)
  })
  const port = await listen(server)
  const onAbort = (): void => {
    if (!finished) {
      finished = true
      settled.reject(signal.reason ?? new Error('Google authorization cancelled'))
    }
    void closeServer(server)
  }
  signal.addEventListener('abort', onAbort, { once: true })
  return {
    redirectUri: `http://${LOOPBACK_HOST}:${String(port)}${CALLBACK_PATH}`,
    code: settled.promise.finally(() => { signal.removeEventListener('abort', onAbort) }),
    close: () => closeServer(server),
  }
}

function createAuthorizationUrl(spec: ResolvedSpec, redirectUri: string, state: string, challenge: string): string {
  const clientId = spec.clientId
  if (clientId === undefined) {
    throw new AuthorizationError(
      'Google OAuth is not configured. Set PHOENIX_GOOGLE_OAUTH_CLIENT_ID to a Google Desktop OAuth client id and restart PHOENIX.',
      'GOOGLE_CLIENT_UNCONFIGURED',
    )
  }
  const url = new URL(GOOGLE_AUTH_ENDPOINT)
  for (const [key, value] of Object.entries({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: spec.scopes.join(' '),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    access_type: 'offline',
    prompt: 'consent',
  })) url.searchParams.set(key, value)
  return url.toString()
}

declare module '@phoenix-ai/cordis' {
  interface Context {
    googleApi: GoogleApiBroker
  }
}

// Only the PHOENIX deployment directory is trusted for application identity.
// Never use the active workspace, another application's client or JSON endpoints.
async function desktopClient(): Promise<{ id: string; secret: string } | undefined> {
  try {
    const raw = await readFile(join(homedir(), '.phoenix', 'google-desktop.json'), 'utf8')
    const config: unknown = JSON.parse(raw.replace(/^\uFEFF/u, ''))
    if (config && typeof config === 'object' && 'installed' in config) {
      const client = config.installed
      if (client && typeof client === 'object'
        && 'client_id' in client && typeof client.client_id === 'string'
        && 'client_secret' in client && typeof client.client_secret === 'string' && client.client_secret.trim()) {
        return { id: normalizeGoogleClientId(client.client_id), secret: client.client_secret.trim() }
      }
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
  }
  throw new AuthorizationError('Invalid PHOENIX Google Desktop configuration.', 'GOOGLE_CLIENT_INVALID')
}

/** Google Host broker. OAuth material never leaves this service instance. */
export default class GoogleApiBroker extends Service {
  static inject = ['authorization', 'credentials']

  private readonly spec: ResolvedSpec
  private readonly startupRestore: Promise<void>
  private grant: GoogleGrant | undefined
  private refreshInFlight: Promise<GoogleGrant> | undefined
  private accountEmail: string | undefined
  private emailLookupInFlight: Promise<string | undefined> | undefined

  constructor(ctx: Context, config: Config) {
    super(ctx, 'googleApi')
    this.spec = resolveGoogleSpec(config)
    this.startupRestore = this.restoreStoredGrant()
    // Restore starts at construction so authorization inspection and tool calls
    // see one consistent persisted session. Attach a rejection handler
    // immediately to avoid an unhandled rejection; every public operation still
    // awaits the original promise and fails loud.
    void this.startupRestore.catch(() => {})
    ctx.effect(() => ctx.authorization.registerFlow({
      key: GOOGLE_ACCOUNT_KEY,
      label: 'Google Workspace',
      methods: [{ id: 'oauth', label: 'Sign in with Google' }],
      connectors: serviceCatalog(),
      inspect: () => this.inspect(),
      disconnect: () => this.disconnect().then(() => undefined),
      run: session => this.authorize(session),
    }))

    ctx.effect(() => registerOpenClawGithubAuthorization(ctx), 'authorization-openclaw-github')

  }

  /**
   * Secret-free telemetry exists only while this process owns a live grant.
   * @returns sanitized Google account and service capability telemetry, when connected.
   */
  async inspect(): Promise<AuthorizationTelemetry | undefined> {
    await this.startupRestore
    // A gog account is available only after the user explicitly adopted that
    // account. Never silently switch a restored native grant to an arbitrary
    // first account reported by a globally installed gog CLI.
    const preferredOpenClawAccount = await this.openClawMarkerAccount()
    const openClawAccount = preferredOpenClawAccount === undefined
      ? undefined : await findOpenClawGoogleAccount(undefined, preferredOpenClawAccount)
    if (openClawAccount !== undefined) {
      return {
        kind: 'account',
        provider: 'Google Workspace',
        accountType: 'openclaw-gog',
        email: openClawAccount,
        connectors: serviceCatalog().map(connector => ({ ...connector, callable: true })),
      }
    }
    const grant = this.grant
    if (grant === undefined) return undefined
    const email = await this.inspectAccountEmail(grant)
    return {
      kind: 'account',
      provider: 'Google Workspace',
      accountType: 'oauth',
      ...(email === undefined ? {} : { email }),
      connectors: serviceTelemetry(grant),
    }
  }

  private inspectAccountEmail(grant: GoogleGrant): Promise<string | undefined> {
    if (this.accountEmail !== undefined) return Promise.resolve(this.accountEmail)
    if (!grant.scopes.includes(SERVICES.gmail.scope)) return Promise.resolve(undefined)
    if (this.emailLookupInFlight !== undefined) return this.emailLookupInFlight
    const running = this.request({ service: 'gmail', path: 'users/me/profile' })
      .then((response) => {
        if (!response.ok) return undefined
        const email = gmailProfileEmail(response.body)
        if (email !== undefined) this.accountEmail = email
        return email
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.emailLookupInFlight === running) this.emailLookupInFlight = undefined
      })
    this.emailLookupInFlight = running
    return running
  }

  /** Run a bounded multi-service operation against one native OAuth grant.
   * No provider fallback, account switch or automatic replay is allowed inside a mutation sequence.
   * @param services - Fixed allowed Google services whose scopes must all exist.
   * @param operation - Trusted Host callback using the pinned requester.
   * @param signal - Cancellation for the entire transaction.
   * @returns The result of the bounded operation.
   */
  async nativeWorkspaceTransaction<T>(services: readonly GoogleWorkspaceService[],
    operation: (request: (request: GoogleApiRequest) => Promise<GoogleApiResponse>) => Promise<T>,
    signal?: AbortSignal): Promise<T> {
    await this.startupRestore
    if (await this.openClawMarkerAccount() !== undefined) {
      throw new AuthorizationError('This operation needs a directly authorized native Google Workspace session; no CLI fallback.', 'GOOGLE_NATIVE_REQUIRED')
    }
    const allowed = new Set(services)
    const initial = this.grant
    if (initial === undefined) throw new AuthorizationError('Google is not signed in for this PHOENIX process', 'GOOGLE_REAUTH_REQUIRED')
    if (!allowed.size || services.some(service => !Object.hasOwn(SERVICES, service) || !initial.scopes.includes(SERVICES[service].scope))) {
      throw new AuthorizationError('Google permission for all transaction services was not granted', 'GOOGLE_SCOPE_DENIED')
    }
    // Do not start a multi-step mutation with a near-expiry grant. The normal
    // request path can refresh it separately, but this transaction never trades
    // credentials midway, even if a concurrent authorization rotates them.
    if (initial.expiresAt <= internals.now() + EXPIRY_SKEW_MS) {
      throw new AuthorizationError('Refresh the native Google session before starting this operation.', 'GOOGLE_REAUTH_REQUIRED')
    }
    // Another Host can revoke or replace the persisted authorization while this
    // process still holds an older in-memory token. A cached grant alone is not
    // sufficient authority for a multi-step mutation.
    const stillAuthorized = async (): Promise<boolean> => {
      const stored = await this.ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)
      const durable = stored?.kind === 'grant' ? durableGoogleGrant(stored.payload) : undefined
      return this.grant === initial && sameGoogleGrant(durable, initial)
    }
    if (!await stillAuthorized()) throw new AuthorizationError('Google native authorization is no longer current.', 'GOOGLE_TRANSACTION_CLOSED')
    let open = true
    const assertOpen = (): void => {
      if (!open) throw new AuthorizationError('Google transaction has ended', 'GOOGLE_TRANSACTION_CLOSED')
    }
    const pinned = async (request: GoogleApiRequest): Promise<GoogleApiResponse> => {
      assertOpen()
      if (!allowed.has(request.service)) throw new AuthorizationError('Google service not allowed in this transaction', 'GOOGLE_SCOPE_DENIED')
      const destination = serviceUrl(request)
      const headers = callerHeaders(request.headers)
      if (!await stillAuthorized() || initial.expiresAt <= internals.now()) {
        throw new AuthorizationError('Google authorization changed during the operation; verify any previous writes.', 'GOOGLE_TRANSACTION_CLOSED')
      }
      assertOpen()
      signal?.throwIfAborted()
      request.signal?.throwIfAborted()
      headers.set('authorization', `Bearer ${initial.accessToken}`)
      const effectiveSignal = signal !== undefined && request.signal !== undefined
        ? AbortSignal.any([signal, request.signal]) : request.signal ?? signal
      const response = await internals.fetch(destination.url, apiFetchInit({ ...request,
        ...(effectiveSignal === undefined ? {} : { signal: effectiveSignal }) }, headers))
      const body = await response.text()
      const contentType = response.headers.get('content-type') ?? undefined
      return { status: response.status, ok: response.ok, ...(contentType === undefined ? {} : { contentType }), body }
    }
    try { return await operation(pinned) } finally { open = false }
  }

  /**
   * Renew an already authorized native grant before a pinned READ-ONLY background operation.
   * No CLI fallback, no mutation, no refresh during the callback. Account-bound callers must
   * verify the current account identity before reading the exact authorized resource.
   * @param services - Previously granted Google services needed for the read.
   * @param operation - Host-only read sequence accepting a scoped requester.
   * @param signal - Optional cancellation for the whole sequence.
   * @returns The bounded operation's result.
   */
  async nativeWorkspaceReadTransaction<T>(services: readonly GoogleWorkspaceService[],
    operation: (request: (request: GoogleApiRequest) => Promise<GoogleApiResponse>) => Promise<T>,
    signal?: AbortSignal): Promise<T> {
    await this.startupRestore
    signal?.throwIfAborted()
    if (await this.openClawMarkerAccount() !== undefined) {
      throw new AuthorizationError('A native Google session is required for this read.', 'GOOGLE_NATIVE_REQUIRED')
    }
    const initial = this.grant
    if (initial === undefined) throw new AuthorizationError('Google is not signed in.', 'GOOGLE_REAUTH_REQUIRED')
    if (services.length === 0 || services.some(service => !Object.hasOwn(SERVICES, service)
      || !initial.scopes.includes(SERVICES[service].scope))) {
      throw new AuthorizationError('Google permission for the read was not granted.', 'GOOGLE_SCOPE_DENIED')
    }
    const stored = await this.ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)
    const durable = stored?.kind === 'grant' ? durableGoogleGrant(stored.payload) : undefined
    if (this.grant !== initial || !sameGoogleGrant(durable, initial)) {
      throw new AuthorizationError('Google native authorization is no longer current.', 'GOOGLE_TRANSACTION_CLOSED')
    }
    const first = services[0]
    if (first !== undefined && initial.expiresAt <= internals.now() + EXPIRY_SKEW_MS) {
      await this.refresh(initial, SERVICES[first].scope, signal, true)
    }
    return this.nativeWorkspaceTransaction(services, async request => operation(async (input) => {
      if ((input.method ?? 'GET').toUpperCase() !== 'GET' || input.upload === true || input.body != null) {
        throw new AuthorizationError('Background native read transactions cannot mutate Google Workspace.', 'GOOGLE_SCOPE_DENIED')
      }
      return request(input)
    }), signal)
  }

  /**
   * Execute one request inside a fixed Google service boundary.
   * @param request - bounded Google service request.
   * @returns the bounded response without credential-bearing headers.
   */
  async request(request: GoogleApiRequest): Promise<GoogleApiResponse> {
    const preferredOpenClawAccount = await this.openClawMarkerAccount()
    const openClawAccount = preferredOpenClawAccount === undefined
      ? undefined : await findOpenClawGoogleAccount(request.signal, preferredOpenClawAccount)
    if (openClawAccount !== undefined) {
      const bridged = await requestGoogleWithOpenClaw(openClawAccount, request)
      if (bridged !== undefined) return bridged
      if (this.grant === undefined) {
        throw new AuthorizationError(
          'This Google Workspace operation is connected through OpenClaw gog but is not mapped to the legacy REST tool. Use the official openclaw-gog skill for this operation.',
          'GOOGLE_OPENCLAW_UNMAPPED',
        )
      }
    }
    const destination = serviceUrl(request)
    const headers = callerHeaders(request.headers)
    let grant = await this.usableGrant(destination.scope, request.signal)
    let refreshedOnce = false
    const fetchAuthorized = async (url: URL, operation: GoogleApiRequest): Promise<Response> => {
      headers.set('authorization', `Bearer ${grant.accessToken}`)
      let response = await internals.fetch(url, apiFetchInit(operation, headers))
      // Refresh at most once per bounded operation, preserving token rotation.
      if (response.status === 401 && grant.refreshToken !== undefined && !refreshedOnce) {
        refreshedOnce = true
        grant = await this.refresh(grant, destination.scope, request.signal)
        headers.set('authorization', `Bearer ${grant.accessToken}`)
        response = await internals.fetch(url, apiFetchInit(operation, headers))
      }
      return response
    }
    // People API search needs a cache warmup. The Gog route above performs its
    // own warmup; only direct OAuth requires this narrow empty-query GET here.
    let response: Response | undefined
    if (request.service === 'contacts' && (request.method ?? 'GET') === 'GET'
      && destination.url.pathname === '/v1/people:searchContacts' && destination.url.searchParams.get('query')) {
      const warm = new URL(destination.url)
      warm.searchParams.set('query', '')
      warm.searchParams.set('pageSize', '1')
      const warmed = await fetchAuthorized(warm, { service: 'contacts', path: './people:searchContacts',
        ...(request.signal === undefined ? {} : { signal: request.signal }) })
      if (!warmed.ok) response = warmed
      else await warmed.body?.cancel()
    }
    response ??= await fetchAuthorized(destination.url, request)
    const contentType = response.headers.get('content-type') ?? undefined
    const body = await response.text()
    return {
      status: response.status,
      ok: response.ok,
      ...(contentType === undefined ? {} : { contentType }),
      body,
    }
  }

  /**
   * Clear the in-memory and durable grant even when provider revocation fails.
   * @returns whether Google acknowledged token revocation.
   */
  async disconnect(): Promise<{ revoked: boolean }> {
    await this.startupRestore
    const openClawAccount = await this.openClawMarkerAccount()
    const grant = this.grant
    this.grant = undefined
    this.refreshInFlight = undefined
    this.accountEmail = undefined
    this.emailLookupInFlight = undefined
    let revoked = grant === undefined && openClawAccount === undefined
    if (openClawAccount !== undefined) {
      try {
        revoked = await disconnectGoogleWithOpenClaw(openClawAccount)
      } catch {
        revoked = false
      }
    } else if (grant !== undefined) {
      const token = grant.refreshToken ?? grant.accessToken
      try {
        revoked = (await internals.fetch(GOOGLE_REVOKE_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: form({ token }),
          redirect: 'error',
        })).ok
      } catch {
        revoked = false
      }
    }
    await this.ctx.credentials.deleteRecord(GOOGLE_ACCOUNT_KEY)
    return { revoked }
  }

  private async authorize(session: AuthorizationSession): Promise<void> {
    await this.startupRestore
    // A provisioned PHOENIX OAuth client must not be intercepted by gog's
    // separate developer-credentials setup on a clean installation.
    const storedClient = this.spec.clientId === undefined
      ? await this.ctx.credentials.resolve(GOOGLE_CLIENT_ID_REF)
      : undefined
    let provisioned = false
    if (this.spec.clientId === undefined && storedClient === undefined && this.spec.clientSecret === undefined
      && await this.openClawMarkerAccount() === undefined
      && await this.ctx.credentials.resolve(GOOGLE_CLIENT_SECRET_REF) === undefined) {
      const client = await desktopClient()
      if (client !== undefined) {
        await this.ctx.credentials.set(GOOGLE_CLIENT_ID_REF, client.id)
        await this.ctx.credentials.set(GOOGLE_CLIENT_SECRET_REF, client.secret)
        provisioned = true
      }
    }
    const nativeConfigured = this.spec.clientId !== undefined
      || provisioned
      || (storedClient !== undefined && nonEmpty(storedClient.value))
    const openClawAccount = nativeConfigured ? undefined : await authorizeGoogleWithOpenClaw(session)
    if (openClawAccount !== undefined) {
      await this.ctx.credentials.modifyRecord(GOOGLE_ACCOUNT_KEY, () => Promise.resolve({
        kind: 'grant',
        payload: { provider: 'openclaw-gog', account: openClawAccount },
      }))
      this.grant = undefined
      this.refreshInFlight = undefined
      this.accountEmail = openClawAccount
      this.emailLookupInFlight = undefined
      return
    }
    const clientId = await this.resolveClientId(session)
    let clientSecret = await this.resolveClientSecret()
    const state = base64url(randomBytes(32))
    const pkce = createPkce()
    const receiver = await internals.openLoopback(state, session.signal)
    try {
      session.notify({
        message: 'Continue with Google in your browser. PHOENIX keeps OAuth tokens in its Host-only credential store so this connection survives normal restarts.',
        url: createAuthorizationUrl({ ...this.spec, clientId }, receiver.redirectUri, state, pkce.challenge),
      })
      const code = await receiver.code
      const exchange = (secret: string | undefined): Promise<Response> => internals.fetch(GOOGLE_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form({
          client_id: clientId,
          ...(secret === undefined ? {} : { client_secret: secret }),
          code,
          code_verifier: pkce.verifier,
          grant_type: 'authorization_code',
          redirect_uri: receiver.redirectUri,
        }),
        signal: session.signal,
        redirect: 'error',
      })
      let response = await exchange(clientSecret)
      if (!response.ok && clientSecret === undefined && (response.status === 400 || response.status === 401)) {
        session.notify({
          message: 'Google rejected the Desktop OAuth client without its client secret. Enter the secret from the same Google Desktop OAuth credentials file; Phoenix stores it only in Credentials.',
        })
        clientSecret = await this.resolveClientSecret(session)
        response = await exchange(clientSecret)
      }
      if (!response.ok) {
        throw new AuthorizationError(`Google token exchange failed with HTTP ${String(response.status)}`, 'GOOGLE_TOKEN_EXCHANGE')
      }
      const token = await readTokenResponse(response)
      if (token.token_type.toLowerCase() !== 'bearer') {
        throw new AuthorizationError('Google returned an unsupported token type', 'GOOGLE_TOKEN_RESPONSE')
      }
      const next: GoogleGrant = {
        accessToken: token.access_token,
        ...(token.refresh_token === undefined ? {} : { refreshToken: token.refresh_token }),
        expiresAt: internals.now() + token.expires_in * 1000,
        scopes: parseGrantedScopes(token.scope),
      }
      await this.persistGrant(next)
      this.accountEmail = undefined
      this.emailLookupInFlight = undefined
      this.grant = next
    } finally {
      await receiver.close()
    }
  }

  private async usableGrant(requiredScope: string, signal?: AbortSignal): Promise<GoogleGrant> {
    await this.startupRestore
    const current = this.grant
    if (current === undefined) {
      throw new AuthorizationError('Google is not signed in for this PHOENIX process', 'GOOGLE_REAUTH_REQUIRED')
    }
    if (!current.scopes.includes(requiredScope)) {
      throw new AuthorizationError('Google permission for this capability was not granted', 'GOOGLE_SCOPE_DENIED')
    }
    if (current.expiresAt > internals.now() + EXPIRY_SKEW_MS) return current
    return this.refresh(current, requiredScope, signal)
  }

  private async refresh(current: GoogleGrant, requiredScope: string, signal?: AbortSignal, strictNative = false): Promise<GoogleGrant> {
    const checkScope = (next: GoogleGrant): GoogleGrant => {
      if (!next.scopes.includes(requiredScope)) {
        throw new AuthorizationError('Google permission for this capability was not granted', 'GOOGLE_SCOPE_DENIED')
      }
      return next
    }
    if (this.refreshInFlight !== undefined) {
      if (strictNative) throw new AuthorizationError('Another Google refresh is in progress; retry the read later.', 'GOOGLE_TRANSACTION_CLOSED')
      return this.refreshInFlight.then(checkScope)
    }
    // A concurrent request may have already refreshed this grant. Do not
    // re-send its superseded refresh token, which can trigger invalid_grant.
    if (this.grant !== undefined && this.grant.accessToken !== current.accessToken) {
      if (strictNative) throw new AuthorizationError('Google authorization changed before refresh.', 'GOOGLE_TRANSACTION_CLOSED')
      return checkScope(this.grant)
    }
    const refreshToken = current.refreshToken
    if (refreshToken === undefined) {
      throw new AuthorizationError('Google session needs interactive authorization again', 'GOOGLE_REAUTH_REQUIRED')
    }
    // Publish the shared refresh before awaiting credential lookup; otherwise
    // simultaneous callers can exchange the same rotating refresh token twice.
    const running = (async () => {
      const clientId = await this.resolveClientId()
      const clientSecret = await this.resolveClientSecret()
      return this.refreshGrant(current, clientId, clientSecret, refreshToken, signal, strictNative)
    })().finally(() => {
      if (this.refreshInFlight === running) this.refreshInFlight = undefined
    })
    this.refreshInFlight = running
    return running.then(checkScope)
  }

  private async resolveClientSecret(session?: AuthorizationSession): Promise<string | undefined> {
    if (this.spec.clientSecret !== undefined) return this.spec.clientSecret

    const stored = await this.ctx.credentials.resolve(GOOGLE_CLIENT_SECRET_REF)
    if (stored !== undefined && nonEmpty(stored.value)) return stored.value.trim()
    if (session === undefined) return undefined

    const entered = await session.prompt({
      kind: 'secret',
      message: 'Google Desktop OAuth client secret',
      placeholder: 'GOCSPX-…',
    })
    if (!nonEmpty(entered)) {
      throw new AuthorizationError('Google OAuth client secret cannot be empty', 'GOOGLE_CLIENT_INVALID')
    }
    const clientSecret = entered.trim()
    await this.ctx.credentials.set(GOOGLE_CLIENT_SECRET_REF, clientSecret)
    return clientSecret
  }

  private async resolveClientId(session?: AuthorizationSession): Promise<string> {
    if (this.spec.clientId !== undefined) return normalizeGoogleClientId(this.spec.clientId)

    const stored = await this.ctx.credentials.resolve(GOOGLE_CLIENT_ID_REF)
    if (stored !== undefined) return normalizeGoogleClientId(stored.value)

    if (session === undefined) {
      throw new AuthorizationError(
        'Google OAuth application is not configured; authorize Google Workspace again to configure it.',
        'GOOGLE_CLIENT_UNCONFIGURED',
      )
    }

    session.notify({
      message: 'Google Workspace needs a Google Desktop OAuth client id once. Phoenix will store this public application id locally, then open Google authorization.',
    })
    const entered = await session.prompt({
      kind: 'text',
      message: 'Google Desktop OAuth client ID',
      placeholder: '1234567890-abc.apps.googleusercontent.com',
    })
    const clientId = normalizeGoogleClientId(entered)
    await this.ctx.credentials.set(GOOGLE_CLIENT_ID_REF, clientId)
    return clientId
  }

  private async refreshGrant(
    current: GoogleGrant,
    clientId: string,
    clientSecret: string | undefined,
    refreshToken: string,
    signal?: AbortSignal,
    strictNative = false,
  ): Promise<GoogleGrant> {
    const response = await internals.fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form({
        client_id: clientId,
        ...(clientSecret === undefined ? {} : { client_secret: clientSecret }),
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
      ...(signal === undefined ? {} : { signal }),
      redirect: 'error',
    })
    if (!response.ok) {
      if (await revokedGoogleRefreshToken(response)) {
        // A background read cannot establish whether a different durable token belongs to the
        // same person. Leave the durable authorization untouched and let the owner reconnect.
        if (strictNative) throw new AuthorizationError('Google rejected the native background refresh.', 'GOOGLE_REAUTH_REQUIRED')
        // Side-by-side old/new Hosts may have rotated the refresh token in
        // the same durable store. Adopt that newer grant instead of deleting
        // the account or telling the user to authorize again.
        const persisted = await this.ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)
        const durable = persisted?.kind === 'grant' ? durableGoogleGrant(persisted.payload) : undefined
        if (durable !== undefined && durable.refreshToken !== refreshToken) {
          this.grant = durable
          return durable
        }
        if (durable?.refreshToken === refreshToken && this.grant?.refreshToken === refreshToken) {
          this.grant = undefined
          this.accountEmail = undefined
          await this.ctx.credentials.deleteRecord(GOOGLE_ACCOUNT_KEY)
        }
        throw new AuthorizationError('Google revoked or expired the refresh token; reconnect Google', 'GOOGLE_REAUTH_REQUIRED')
      }
      // Retain the durable grant for invalid_client, transient failures and
      // malformed error bodies. Fixing the OAuth app config must not require
      // the user to grant access again.
      throw new AuthorizationError(
        `Google token refresh temporarily failed with HTTP ${String(response.status)}; saved authorization retained`,
        'GOOGLE_REFRESH_FAILED',
      )
    }
    const token = await readTokenResponse(response)
    if (token.token_type.toLowerCase() !== 'bearer') {
      throw new AuthorizationError('Google returned an unsupported token type', 'GOOGLE_TOKEN_RESPONSE')
    }
    const next: GoogleGrant = {
      accessToken: token.access_token,
      refreshToken: token.refresh_token ?? refreshToken,
      expiresAt: internals.now() + token.expires_in * 1000,
      scopes: token.scope === undefined ? current.scopes : parseGrantedScopes(token.scope),
    }
    // Conditional commit prevents a delayed refresh response from restoring a revoked grant
    // or overwriting a different grant installed while the request was in flight.
    await this.persistGrant(next, current)
    if (this.grant !== current) throw new AuthorizationError('Google authorization changed during refresh.', 'GOOGLE_TRANSACTION_CLOSED')
    this.grant = next
    return next
  }

  private async persistGrant(grant: GoogleGrant, expected?: GoogleGrant): Promise<void> {
    const payload: DurableGoogleGrantV1 = {
      provider: 'google-oauth',
      version: GOOGLE_GRANT_VERSION,
      accessToken: grant.accessToken,
      ...(grant.refreshToken === undefined ? {} : { refreshToken: grant.refreshToken }),
      expiresAt: grant.expiresAt,
      scopes: [...grant.scopes],
    }
    let committed = false
    await this.ctx.credentials.modifyRecord(GOOGLE_ACCOUNT_KEY, (current) => {
      if (expected !== undefined) {
        const durable = current?.kind === 'grant' ? durableGoogleGrant(current.payload) : undefined
        if (this.grant !== expected || !sameGoogleGrant(durable, expected)) return Promise.resolve(undefined)
      }
      committed = true
      return Promise.resolve({ kind: 'grant', payload })
    })
    if (!committed) throw new AuthorizationError('Google authorization changed during refresh.', 'GOOGLE_TRANSACTION_CLOSED')
  }

  /** Read the durable, secret-free OpenClaw account adoption marker. */
  private async openClawMarkerAccount(): Promise<string | undefined> {
    const stored = await this.ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)
    if (stored?.kind !== 'grant' || typeof stored.payload !== 'object' || stored.payload === null) return undefined
    const payload = stored.payload as { provider?: unknown; account?: unknown }
    return payload.provider === 'openclaw-gog'
      && typeof payload.account === 'string'
      && payload.account.trim().length > 0
      ? payload.account.trim()
      : undefined
  }

  /**
   * Restore a durable native Google grant or OpenClaw adoption. Legacy
   * secret-free markers and pre-versioned secret payloads are not guessed:
   * they cannot prove a reusable current authorization and are removed once.
   */
  private async restoreStoredGrant(): Promise<void> {
    const stored = await this.ctx.credentials.readRecord(GOOGLE_ACCOUNT_KEY)
    if (stored === undefined) return
    if (await this.openClawMarkerAccount() !== undefined) return
    if (stored.kind === 'grant') {
      const restored = durableGoogleGrant(stored.payload)
      if (restored !== undefined) {
        this.grant = restored
        return
      }
    }
    await this.ctx.credentials.deleteRecord(GOOGLE_ACCOUNT_KEY)
  }
}

/** Test seams for network, clock, and loopback I/O; production never mutates them. */
export const internals: {
  fetch: typeof fetch
  now: () => number
  openLoopback: typeof openLoopback
} = {
  fetch,
  now: Date.now,
  openLoopback,
}
