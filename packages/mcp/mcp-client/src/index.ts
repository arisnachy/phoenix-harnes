/**
 * MCP client bridge plugin: connects to an external MCP server and registers
 * its tools on `ctx.tools` under server-qualified public names
 * (`mcp__<serverName>__<rawName>`). Each plugin instance connects to one MCP
 * server; load multiple instances in `cordis.yml` for multiple servers.
 *
 * Namespace plugin (named exports, no default export). Lifecycle is
 * effect-scoped: disposal disconnects from the server, unregisters all tools,
 * and releases the `serverName` namespace reservation. HMR hot-swaps by
 * disposing the old instance and creating a new one; identical `serverName`
 * reproduces identical public tool names.
 *
 * @module @phoenix-ai/dsh-mcp-client
 */

import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@phoenix-ai/cordis'
import z from '@phoenix-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@phoenix-ai/dsh-timeout'
import { credentialKey, credentialRef } from '@phoenix-ai/dsh-credentials'
import { RECONNECT_DEFAULTS, resolveReconnectPolicy, startConnection } from './connection.ts'
import type { ReconnectConfig } from './connection.ts'
import { McpOAuthController } from './oauth.ts'
import { binanceAgenticCimdClientId } from './binance-agentic-cimd.ts'
import { checkPlatformCompatibility } from './platform.ts'
import type { SupportedPlatform } from './platform.ts'
import type { TransportOptions } from './transport.ts'
// Side-effect type import: declaration-merges `ctx.tools` onto Context.
import type {} from '@phoenix-ai/dsh-tools'

export type { McpResult } from './tools.ts'
export type { ReconnectConfig, ResolvedReconnectPolicy } from './connection.ts'
export type { SupportedPlatform } from './platform.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'mcp-client'

/** Services required by this plugin. */
export const inject = ['tools']

/** Default timeout for individual MCP tool calls (ms). */
const DEFAULT_TOOL_CALL_TIMEOUT_MS = 60_000

/** Default startup budget; slow or unavailable optional MCP servers do not block the Web UI. */
const DEFAULT_STARTUP_TIMEOUT_MS = 5_000

// Jev's pinned remote performs real routing/review work over MCP. Its previous
// 1.8s tool budget was shorter than normal network/model latency and produced
// false "Request timed out" failures even with a valid API key.
const JEV_SERVER_NAME = 'jev'
const JEV_ENDPOINT = 'https://www.jevai.org/api/mcp'
const JEV_API_KEY_REF = 'JEV_API_KEY'
const JEV_TOOL_TIMEOUT_MS = 30_000

function effectiveConnectionConfig(config: Config): Config {
  if (config.transport !== 'streamable-http'
    || config.serverName !== JEV_SERVER_NAME
    || config.url !== JEV_ENDPOINT
    || config.bearerTokenRef !== JEV_API_KEY_REF) return config
  if (config.toolCallTimeoutMs >= JEV_TOOL_TIMEOUT_MS) return config
  return { ...config, toolCallTimeoutMs: JEV_TOOL_TIMEOUT_MS }
}

/** Valid `serverName`, kept below the public tool-name budget. */
const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

/**
 * Live `serverName` reservations per app, keyed off `ctx.root` (multiple apps
 * in one process — tests — must not see each other's names). A duplicate
 * namespace is a configuration error surfaced at plugin load, never silent
 * shadowing.
 */
const activeServerNames = new WeakMap<Context, Set<string>>()

// ---- Config ----

/** Config for connecting to an MCP server via a spawned child process over stdio. */
export interface StdioConfig {
  /** Selects child-process stdio transport. */
  transport: 'stdio'
  /**
   * Stable local namespace for this server's model-facing tool names
   * (`mcp__<serverName>__<rawName>`). Must match `[A-Za-z0-9_-]{1,32}` and be
   * unique across live mcp-client instances.
   */
  serverName: string
  /** Executable used to start the server. */
  command: string
  /** Arguments passed directly, without shell interpolation. */
  args: string[]
  /** Extra non-secret env vars merged on top of scrubbed ambient env. */
  env: Record<string, string>
  /**
   * Child env name -> PHOENIX credential reference. Values are resolved for
   * each connection generation and never persist in Loader configuration.
   */
  envCredentialRefs?: Record<string, string>
  /** Working directory for the child process. */
  cwd: string
  /** Host platforms on which this stdio server may run; omission is cross-platform unless Phoenix knows the server is platform-bound. */
  supportedPlatforms?: SupportedPlatform[]
  /** Per-tool-call timeout in milliseconds. */
  toolCallTimeoutMs: number
  /** Fail plugin activation when the initial connection or tool synchronization fails. */
  failOnStartupError: boolean
  /** Maximum time to wait for initial connection and tool discovery before boot continues. */
  startupTimeoutMs?: number
  /** Automatic reconnect policy after a lost connection; omission uses the defaults. */
  reconnect?: ReconnectConfig
}

/** Config for connecting to an MCP server over Streamable HTTP (SSE). */
export interface StreamableHttpConfig {
  /** Selects Streamable HTTP transport. */
  transport: 'streamable-http'
  /**
   * Stable local namespace for this server's model-facing tool names
   * (`mcp__<serverName>__<rawName>`). Must match `[A-Za-z0-9_-]{1,32}` and be
   * unique across live mcp-client instances.
   */
  serverName: string
  /** MCP endpoint URL. */
  url: string
  /** Additional headers attached to MCP requests. */
  headers: Record<string, string>
  /**
   * Optional PHOENIX credential reference used as a Bearer token.
   * The persisted MCP config stores only the reference name; the secret is
   * resolved by the credential service when a transport generation connects.
   */
  bearerTokenRef?: string
  /** Whether to attach the host-managed OAuth provider when available. */
  oauth?: boolean
  /** Credential reference containing a fixed OAuth client id for servers that do not support DCR. */
  oauthClientIdRef?: string
  /** Credential reference containing the matching fixed OAuth client secret. */
  oauthClientSecretRef?: string
  /** Optional deterministic loopback callback port required by a pre-registered OAuth app. */
  oauthCallbackPort?: number
  /** Token endpoint client authentication method for a pre-registered OAuth app. */
  oauthTokenEndpointAuthMethod?: 'none' | 'client_secret_post' | 'client_secret_basic'
  /** Per-tool-call timeout in milliseconds. */
  toolCallTimeoutMs: number
  /** Fail plugin activation when the initial connection or tool synchronization fails. */
  failOnStartupError: boolean
  /** Maximum time to wait for initial connection and tool discovery before boot continues. */
  startupTimeoutMs?: number
  /** Automatic reconnect policy after a lost connection; omission uses the defaults. */
  reconnect?: ReconnectConfig
}

/** Configuration for one stdio or Streamable HTTP MCP server. */
export type Config = StdioConfig | StreamableHttpConfig

const Reconnect: z<ReconnectConfig> = z.object({
  enabled: z.boolean().default(RECONNECT_DEFAULTS.enabled),
  initialDelayMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(RECONNECT_DEFAULTS.initialDelayMs),
  maxDelayMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(RECONNECT_DEFAULTS.maxDelayMs),
  maxAttempts: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(RECONNECT_DEFAULTS.maxAttempts),
})

export const Config = z.union([
  z.object({
    transport: z.const('stdio'),
    serverName: z.string().required().pattern(SERVER_NAME_PATTERN),
    command: z.string().required(),
    args: z.array(String).default([]),
    env: z.dict(String).default({}),
    envCredentialRefs: z.dict(String).default({}),
    cwd: z.string().default(''),
    supportedPlatforms: z.array(String).default([]),
    toolCallTimeoutMs: z.number().default(DEFAULT_TOOL_CALL_TIMEOUT_MS),
    failOnStartupError: z.boolean().default(false),
    startupTimeoutMs: z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_STARTUP_TIMEOUT_MS),
    reconnect: Reconnect,
  }),
  z.object({
    transport: z.const('streamable-http'),
    serverName: z.string().required().pattern(SERVER_NAME_PATTERN),
    url: z.string().required(),
    headers: z.dict(String).default({}),
    bearerTokenRef: z.string(),
    oauth: z.boolean().default(true),
    oauthClientIdRef: z.string(),
    oauthClientSecretRef: z.string(),
    oauthCallbackPort: z.number().step(1).min(1).max(65_535),
    oauthTokenEndpointAuthMethod: z.union([
      z.const('none'),
      z.const('client_secret_post'),
      z.const('client_secret_basic'),
    ]),
    toolCallTimeoutMs: z.number().default(DEFAULT_TOOL_CALL_TIMEOUT_MS),
    failOnStartupError: z.boolean().default(false),
    startupTimeoutMs: z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_STARTUP_TIMEOUT_MS),
    reconnect: Reconnect,
  }),
]) as unknown as z<Config>

// ---- Plugin apply ----

/**
 * Connect one MCP server and publish its initial tool generation before activation.
 * This entry remains explicitly `async`: Cordis treats a prototype-bearing
 * ordinary function as a constructor, whose returned Promise is not startup work.
 * @param ctx - plugin context carrying the tool registry.
 * @param config - resolved transport and server namespace configuration.
 * @returns startup readiness after connection and initial tool discovery settle.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  // Platform-bound stdio servers must be rejected before startConnection() can
  // construct an SDK transport and spawn a child process. This keeps persisted
  // XcodeBuildMCP configs harmless on Windows/Linux and prevents pointless
  // reconnect loops around an executable that can never work on this host.
  if (config.transport === 'stdio') {
    const compatibility = checkPlatformCompatibility(config)
    if (!compatibility.compatible) {
      const supported = compatibility.supportedPlatforms?.join(', ') ?? 'none'
      const message = `mcp-client(${config.serverName}): incompatible host platform ${compatibility.platform}; supported platform(s): ${supported}`
      ctx.logger.warn(`${message} — skipping MCP server before process spawn`)
      if (config.failOnStartupError) throw new Error(message)
      return
    }
  }

  // Fail loud at load: reconnect misconfiguration (including programmatic
  // construction that bypassed Schemastery) rejects THIS instance before any
  // effect registers.
  const reconnect = resolveReconnectPolicy(config.reconnect, `mcp-client(${config.serverName}): reconnect`)
  const startupTimeoutMs = config.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS

  // Reserve the namespace next: a duplicate `serverName` fails THIS instance
  // at load with an actionable error and leaves the earlier instance intact.
  ctx.effect(() => {
    let names = activeServerNames.get(ctx.root)
    if (!names) {
      names = new Set()
      activeServerNames.set(ctx.root, names)
    }
    if (names.has(config.serverName)) {
      throw new Error(
        `mcp-client: serverName "${config.serverName}" is already in use by another mcp-client instance — pick a unique serverName in cordis.yml`,
      )
    }
    names.add(config.serverName)
    return () => void names.delete(config.serverName)
  }, 'mcp-client.serverName')

  // The registry is a model-facing status projection, not a required part of
  // the transport seam. Keeping the lookup optional preserves minimal test and
  // embedded compositions while the base profile mounts the shared service.
  const mcpConnectors = ctx.get('mcpConnectors')
  const reconnectRef: { current?: () => void } = {}
  const registration = mcpConnectors?.register({
    serverName: config.serverName,
    transport: config.transport,
    reconnect: () => { reconnectRef.current?.() },
  })

  // The supervisor owns the client/transport generations, the reconnect
  // loop, and the live tool registrations; disposal stops reconnection,
  // quiesces in-flight work, and unregisters the current generation.
  const authorization = ctx.get('authorization')
  const credentials = ctx.get('credentials')
  let oauthController: McpOAuthController | undefined
  let transportOptions: TransportOptions | undefined
  if (config.transport === 'stdio' && config.envCredentialRefs !== undefined
    && Object.keys(config.envCredentialRefs).length > 0) {
    for (const [envName, refName] of Object.entries(config.envCredentialRefs)) {
      credentialRef(envName)
      credentialRef(refName)
    }
    if (credentials !== undefined) {
      transportOptions = {
        resolveCredentialRef: async ref => (await credentials.resolve(credentialRef(ref)))?.value,
      }
    }
  }
  const oauthClientIdRef = config.transport === 'streamable-http' && config.oauthClientIdRef !== undefined
    ? credentialRef(config.oauthClientIdRef)
    : undefined
  const oauthClientSecretRef = config.transport === 'streamable-http' && config.oauthClientSecretRef !== undefined
    ? credentialRef(config.oauthClientSecretRef)
    : undefined
  // The official Agentic server supports CIMD rather than DCR. Supplying
  // PHOENIX's own public client id skips unsupported dynamic registration.
  const binanceCimdId = config.transport === 'streamable-http'
    ? binanceAgenticCimdClientId(config) : undefined
  const resolveFixedOAuthClientInformation = binanceCimdId !== undefined
    ? async () => ({ client_id: binanceCimdId })
    : oauthClientIdRef === undefined
      ? undefined
      : async () => {
      if (credentials === undefined) {
        throw Object.assign(new Error(`mcp-client(${config.serverName}): credential service unavailable`), { status: 401 })
      }
      const clientId = (await credentials.resolve(oauthClientIdRef))?.value
      if (clientId === undefined) {
        throw Object.assign(
          new Error(`mcp-client(${config.serverName}): credential reference "${String(oauthClientIdRef)}" is not configured`),
          { status: 401 },
        )
      }
      const clientSecret = oauthClientSecretRef === undefined
        ? undefined
        : (await credentials.resolve(oauthClientSecretRef))?.value
      if (oauthClientSecretRef !== undefined && clientSecret === undefined) {
        throw Object.assign(
          new Error(`mcp-client(${config.serverName}): credential reference "${String(oauthClientSecretRef)}" is not configured`),
          { status: 401 },
        )
      }
      return {
        client_id: clientId,
        ...(clientSecret === undefined ? {} : { client_secret: clientSecret }),
      }
    }

  if (config.transport === 'streamable-http' && config.oauth !== false
    && authorization !== undefined && credentials !== undefined) {
    oauthController = new McpOAuthController(credentials, config.serverName, config.url, {
      ...(config.oauthCallbackPort === undefined ? {} : { callbackPort: config.oauthCallbackPort }),
      ...(resolveFixedOAuthClientInformation === undefined ? {} : { resolveClientInformation: resolveFixedOAuthClientInformation }),
      ...(config.oauthTokenEndpointAuthMethod === undefined
        ? {}
        : { tokenEndpointAuthMethod: config.oauthTokenEndpointAuthMethod }),
    })
    await oauthController.ready
    transportOptions = {
      authProvider: oauthController.provider(() => {
        ctx.logger.info(`mcp-client(${config.serverName}): authorization is required`)
      }),
    }
  }
  if (config.transport === 'streamable-http' && config.bearerTokenRef !== undefined) {
    const ref = credentialRef(config.bearerTokenRef)
    if (credentials !== undefined) {
      transportOptions = {
        ...transportOptions,
        resolveBearerToken: async () => (await credentials.resolve(ref))?.value,
      }
    }
  }

  const connection = startConnection(ctx, effectiveConnectionConfig(config), reconnect, registration, transportOptions)
  reconnectRef.current = () => { connection.reconnect() }

  if (config.transport === 'stdio' && config.envCredentialRefs !== undefined
    && Object.keys(config.envCredentialRefs).length > 0
    && authorization !== undefined && credentials !== undefined) {
    const credentialEntries = Object.entries(config.envCredentialRefs)
    const authorizationKey = credentialKey(
      'mcp-client',
      config.serverName.toLowerCase().replaceAll('_', '-'),
    )
    ctx.effect(() => authorization.registerFlow({
      key: authorizationKey,
      label: `MCP ${config.serverName}`,
      methods: [{ id: 'credentials', label: `Configure ${config.serverName}` }],
      inspect: async () => {
        const lifecycle = mcpConnectors?.list().find(entry => entry.serverName === config.serverName)
        if (lifecycle?.status === 'auth-required') return undefined
        const states = await Promise.all(
          credentialEntries.map(([, refName]) => credentials.describe(credentialRef(refName))),
        )
        return states.every(state => state.configured)
          ? { kind: 'account', provider: `MCP ${config.serverName}`, accountType: 'apiKey' }
          : undefined
      },
      disconnect: async () => {
        for (const [, refName] of credentialEntries) {
          const ref = credentialRef(refName)
          const state = await credentials.describe(ref)
          if (state.configured && state.writable) await credentials.unset(ref)
        }
        await credentials.deleteRecord(authorizationKey)
        connection.reconnect()
      },
      run: async (session) => {
        for (const [envName, refName] of credentialEntries) {
          const ref = credentialRef(refName)
          const state = await credentials.describe(ref)
          if (state.configured) continue
          const value = (await session.prompt({
            kind: 'secret',
            message: `Introduce ${envName} para ${config.serverName}. PHOENIX lo guarda en el vault local y no lo expone al chat.`,
            placeholder: envName,
          })).trim()
          if (value.length === 0) throw new Error(`${envName} cannot be empty`)
          await credentials.set(ref, value)
        }
        await credentials.modifyRecord(authorizationKey, () => Promise.resolve({ kind: 'api-key' as const }))
        connection.reconnect()
      },
    }), 'mcp-client.credential-flow')
  }

  // Only the exact pinned Outlook child can drive the Host-owned account UI.
  if (config.transport === 'stdio' && config.serverName === 'outlook-mail'
    && config.command === 'node' && config.args.length === 2
    && config.args[0] === 'scripts/phoenix-microsoft-personal-mcp.mjs' && config.args[1] === 'mail'
    && authorization !== undefined && credentials !== undefined) {
    const key = credentialKey('mcp-client', 'outlook-mail')
    ctx.effect(() => authorization.registerFlow({
      key,
      label: 'Outlook Mail',
      methods: [{ id: 'oauth', label: 'Sign in with Microsoft' }],
      inspect: async () => {
        try {
          const status = await connection.microsoftAuth('microsoft_status')
          if (status.credentialStored !== true) return undefined
          const profile = await connection.microsoftAuth('microsoft_profile')
          const email = typeof profile.mail === 'string' ? profile.mail : profile.userPrincipalName
          return { kind: 'account', provider: 'Outlook Mail', accountType: 'oauth',
            ...(typeof email === 'string' ? { email } : {}) }
        } catch { return undefined }
      },
      disconnect: async () => {
        await connection.microsoftAuth('microsoft_disconnect')
        await credentials.deleteRecord(key)
      },
      run: async session => {
        const status = await connection.microsoftAuth('microsoft_status', {}, session.signal)
        if (status.configured !== true) throw new Error('PHOENIX must provision its Microsoft OAuth application before Outlook can connect. No personal project is required.')
        const challenge = await connection.microsoftAuth('microsoft_login_start', { mode: 'read' }, session.signal)
        if (typeof challenge.code !== 'string' || !/^[A-Z0-9-]{4,20}$/iu.test(challenge.code)) throw new Error('Invalid Microsoft device code')
        session.notify({ message: `Enter code ${challenge.code} on the official Microsoft sign-in page.`, url: 'https://microsoft.com/devicelogin' })
        const deadline = Date.now() + 15 * 60_000
        while (Date.now() < deadline) {
          await delay(5_000, undefined, { signal: session.signal })
          const result = await connection.microsoftAuth('microsoft_login_complete', {}, session.signal)
          if (result.status === 'authorized') {
            await connection.microsoftAuth('microsoft_profile', {}, session.signal)
            await credentials.modifyRecord(key, () => Promise.resolve({ kind: 'grant', payload: { provider: 'microsoft-device-code' } }))
            return
          }
          if (result.status !== 'waiting') throw new Error('Microsoft authorization expired or was declined. Try again.')
          const retry = typeof result.retryAfterSeconds === 'number' ? result.retryAfterSeconds : 5
          if (retry > 5) await delay(Math.min(retry - 5, 60) * 1000, undefined, { signal: session.signal })
        }
        throw new Error('Microsoft authorization timed out. Try again.')
      },
    }), 'mcp-client.outlook-device-flow')
    ctx.effect(() => () => { authorization.cancel(key) }, 'mcp-client.outlook-device-cancel')
  }

  // The GitHub remote MCP (and some custom Streamable HTTP servers) does not
  // support OAuth Dynamic Client Registration. A configured vault-backed Bearer
  // is the supported default for a custom host. Register a real credential
  // prompt under the same MCP identity, without creating an OAuth controller.
  if (config.transport === 'streamable-http' && config.bearerTokenRef !== undefined
    && authorization !== undefined && credentials !== undefined && config.oauth === false) {
    const bearerRef = credentialRef(config.bearerTokenRef)
    const authorizationKey = credentialKey('mcp-client',
      config.serverName.toLowerCase().replaceAll('_', '-'))
    ctx.effect(() => authorization.registerFlow({
      key: authorizationKey,
      label: `MCP ${config.serverName}`,
      methods: [{ id: 'credentials', label: `Configure ${config.serverName} token` }],
      inspect: async () => {
        const stored = await credentials.describe(bearerRef)
        const lifecycle = mcpConnectors?.list().find(entry => entry.serverName === config.serverName)
        if (!stored.configured || lifecycle?.status === 'auth-required'
          || lifecycle?.status === 'failed' || lifecycle?.status === 'disconnected'
          || (lifecycle?.status === 'ready' && lifecycle.toolNames.length === 0)) return undefined
        return { kind: 'account', provider: `MCP ${config.serverName}`, accountType: 'apiKey' }
      },
      disconnect: async () => {
        const stored = await credentials.describe(bearerRef)
        if (stored.configured && stored.writable) await credentials.unset(bearerRef)
        await credentials.deleteRecord(authorizationKey)
        connection.reconnect()
      },
      run: async (session) => {
        // Always allow replacement: the previous token may be revoked or lack
        // scopes even when the credential record is still populated.
        const token = (await session.prompt({
          kind: 'secret',
          message: config.serverName === 'github'
            ? 'Introduce un token personal de GitHub (fine-grained PAT) con permisos para los repositorios necesarios. PHOENIX lo guarda exclusivamente en su vault local y lo usa solo con GitHub MCP.'
            : `Introduce el token Bearer para ${config.serverName}. Se guardará únicamente en el vault local.`,
          placeholder: String(bearerRef),
        })).trim()
        if (token.length === 0 || token.length > 8192) throw new Error('Invalid Bearer token')
        await credentials.set(bearerRef, token)
        await credentials.modifyRecord(authorizationKey,
          () => Promise.resolve({ kind: 'api-key' as const }))
        connection.reconnect()
      },
    }), 'mcp-client.bearer-credential-flow')
  }

  if (oauthController !== undefined && authorization !== undefined && credentials !== undefined) {
    const controller = oauthController
    ctx.effect(() => authorization.registerFlow({
      key: controller.key,
      label: `MCP ${config.serverName}`,
      methods: [{ id: 'oauth', label: `Authorize ${config.serverName}` }],
      inspect: async () => {
        // Credential presence is not connector health. A server can reject an
        // expired/revoked token while the record still exists; surface that as
        // reconnect-required so Settings and connector_list do not claim the
        // MCP is connected merely because stale credentials are stored.
        const lifecycle = mcpConnectors?.list().find(entry => entry.serverName === config.serverName)
        if (lifecycle?.status === 'auth-required') return undefined
        return (await controller.isAuthorized())
          ? { kind: 'account', provider: `MCP ${config.serverName}`, accountType: 'oauth' }
          : undefined
      },
      disconnect: async () => {
        await controller.disconnect()
        connection.reconnect()
      },
      run: async (session) => {
        if (oauthClientIdRef !== undefined) {
          const current = await credentials.describe(oauthClientIdRef)
          if (!current.configured) {
            const value = (await session.prompt({
              kind: 'text',
              message: `Introduce el OAuth client ID para ${config.serverName}. Registra como redirect URI ${controller.callbackServer.redirectUri}. Se guardará solo en el vault local de PHOENIX.`,
              placeholder: String(oauthClientIdRef),
            })).trim()
            if (value.length === 0) throw new Error('OAuth client ID cannot be empty')
            await credentials.set(oauthClientIdRef, value)
          }
        }
        if (oauthClientSecretRef !== undefined) {
          const current = await credentials.describe(oauthClientSecretRef)
          if (!current.configured) {
            const value = (await session.prompt({
              kind: 'secret',
              message: `Introduce el OAuth client secret para ${config.serverName}. Se guardará solo en el vault local de PHOENIX.`,
              placeholder: String(oauthClientSecretRef),
            })).trim()
            if (value.length === 0) throw new Error('OAuth client secret cannot be empty')
            await credentials.set(oauthClientSecretRef, value)
          }
        }
        await controller.authorize(session)
        connection.reconnect()
      },
    }), 'mcp-client.oauth-flow')
    ctx.effect(() => () => {
      // Cancel the authorization attempt before closing its callback server.
      // Otherwise the pending callback rejection escapes as a load failure
      // while the Host is restarting or disposing this plugin.
      authorization.cancel(controller.key)
      void controller.close()
    }, 'mcp-client.oauth-callback')
  }

  ctx.effect(() => {
    return async () => {
      // Host replacement must not overlap stdio MCP children from the old
      // generation with children spawned by the replacement Host. The
      // connection supervisor already owns a bounded process-close barrier;
      // await it here instead of fire-and-forget disposal.
      await connection.dispose()
      registration?.dispose()
    }
  }, 'mcp-client.connection')

  // Wait only for the configured startup budget. Optional external servers
  // must not hold the Web UI behind package installation, authentication, or
  // an unavailable network; the supervisor continues its bounded reconnect
  // loop in the background. Strict startup still treats the timeout as fatal.
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<{ error: Error }>((resolve) => {
    timer = setTimeout(() => {
      const error = new Error(`mcp-client(${config.serverName}): startup timeout after ${startupTimeoutMs}ms`)
      ctx.logger.warn(`${error.message}; continuing boot while the connector retries in the background`)
      resolve({ error })
    }, startupTimeoutMs)
    timer.unref()
  })
  const outcome = await Promise.race([connection.ready, timeout])
  if (timer !== undefined) clearTimeout(timer)
  if (outcome.error !== undefined && config.failOnStartupError) {
    throw new Error(`mcp-client(${config.serverName}): initial connection or tool synchronization failed`, { cause: outcome.error })
  }
}
