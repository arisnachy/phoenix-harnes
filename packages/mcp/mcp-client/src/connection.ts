/**
 * Connection supervisor: owns the MCP client/transport generations for one
 * plugin instance, keeps the harness tool registry in sync with the live
 * generation, and — when the connection drops — restarts the configured
 * server with bounded exponential backoff.
 *
 * One outage shares one attempt budget (`maxAttempts` consecutive failed
 * attempts, delays doubling from `initialDelayMs` up to `maxDelayMs`). A
 * connection that stays up past the stability window closes the outage, so
 * the next disconnect starts a fresh budget while a crash-looping server —
 * even one whose connects briefly succeed — still exhausts the cap instead of
 * restarting forever. Exhaustion unregisters the server's tools and stops;
 * disposal (including HMR) is the only way back from that state.
 *
 * @module
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js'
import { CallToolResultSchema, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import type { Context } from '@phoenix-ai/cordis'
import { MAX_TIMER_DELAY_MS } from '@phoenix-ai/dsh-timeout'
import { createTransport, type TransportOptions } from './transport.ts'
import { syncTools } from './tools.ts'
import type { ToolBridgeOptions, ToolDisposers } from './tools.ts'
import type { Config } from './index.ts'
import type { McpConnectorReasonCode, McpConnectorRegistration, McpConnectorStatus } from '@phoenix-ai/dsh-mcp-connector-registry'

/** Automatic reconnect policy for one MCP server connection. */
export interface ReconnectConfig {
  /** Reconnect automatically after a lost connection (default true). */
  enabled?: boolean
  /** First reconnect delay in milliseconds; doubles per consecutive failed attempt (default 500). */
  initialDelayMs?: number
  /** Backoff ceiling in milliseconds; also the uptime after which the attempt budget resets (default 30000). */
  maxDelayMs?: number
  /** Consecutive failed attempts per outage before giving up for good (default 10). */
  maxAttempts?: number
}

/** Defaults shared by the Config schema and {@link resolveReconnectPolicy}. */
export const RECONNECT_DEFAULTS: Required<ReconnectConfig> = Object.freeze({
  enabled: true,
  initialDelayMs: 500,
  maxDelayMs: 30_000,
  maxAttempts: 10,
})

// The SDK's stdio transport owns two two-second termination grace periods.
// Keep one additional second for the process-close event that proves the old
// generation is gone; timing out fails closed instead of overlapping children.
const GENERATION_CLOSE_TIMEOUT_MS = 5_000

/** Fully resolved reconnect policy captured at plugin load. */
export type ResolvedReconnectPolicy = Readonly<Required<ReconnectConfig>>

/** Model-safe lifecycle sink used by the optional MCP connector registry. */
export interface ConnectionLifecycle {
  /** Publish a closed lifecycle state and stable reason code. */
  setStatus(status: McpConnectorStatus, reasonCode?: McpConnectorReasonCode): void
  /** Publish the current public tool names. */
  setTools(toolNames: readonly string[]): void
}

/**
 * The HTTP status carried by a failed connection attempt. The MCP SDK signals a
 * Streamable HTTP failure with `StreamableHTTPError.code` and attaches no
 * `status`, while other throwers use `status`; reading both keeps the
 * authorization classification independent of which one raised the error. A
 * non-numeric `code` (a Node network code such as `ECONNREFUSED`) is not an HTTP
 * status and is ignored.
 *
 * @param error - The rejection value from a connection or tool-sync attempt.
 * @returns The HTTP status the error carries, or undefined when it carries none.
 */
function httpStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const { status, code } = error as { status?: unknown; code?: unknown }
  if (typeof status === 'number') return status
  return typeof code === 'number' ? code : undefined
}

function failureStatus(error: unknown): { status: McpConnectorStatus; reasonCode: McpConnectorReasonCode } {
  const statusCode = httpStatus(error)
  if (error instanceof UnauthorizedError || statusCode === 401 || statusCode === 403) {
    return { status: 'auth-required', reasonCode: 'authorization-required' }
  }
  // An existing endpoint responding 404/410 is not a transient network
  // failure. Preserve this safe diagnostic code instead of spending the full
  // exponential retry budget and obscuring the root cause.
  if (statusCode === 404 || statusCode === 410) {
    return { status: 'failed', reasonCode: 'endpoint-not-found' }
  }
  return { status: 'failed', reasonCode: 'connection-failed' }
}

/**
 * The one explicit resolve step from raw reconnect config to the policy the
 * supervisor runs. Programmatic construction may bypass Schemastery
 * normalization, so every default and bound is re-judged here — misconfiguration
 * fails the plugin instance at load.
 *
 * @param config - Raw `reconnect` config; omission uses the defaults.
 * @param path - Diagnostic prefix naming the config location in thrown messages.
 * @returns The frozen resolved policy.
 */
export function resolveReconnectPolicy(config: ReconnectConfig | undefined, path: string): ResolvedReconnectPolicy {
  if (config !== undefined) {
    for (const key of Object.keys(config)) {
      if (!Object.hasOwn(RECONNECT_DEFAULTS, key)) throw new Error(`${path}.${key} is not a reconnect option`)
    }
  }
  const enabled = config?.enabled ?? RECONNECT_DEFAULTS.enabled
  const initialDelayMs = config?.initialDelayMs ?? RECONNECT_DEFAULTS.initialDelayMs
  const maxDelayMs = config?.maxDelayMs ?? RECONNECT_DEFAULTS.maxDelayMs
  const maxAttempts = config?.maxAttempts ?? RECONNECT_DEFAULTS.maxAttempts
  /* jscpd:ignore-start — domain-specific delay validation parallels llm retry-policy; not extractable */
  if (!Number.isFinite(initialDelayMs) || initialDelayMs <= 0 || initialDelayMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`${path}.initialDelayMs must be a positive finite number no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  if (!Number.isFinite(maxDelayMs) || maxDelayMs <= 0 || maxDelayMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`${path}.maxDelayMs must be a positive finite number no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  if (initialDelayMs > maxDelayMs) {
    throw new Error(`${path}.initialDelayMs must be less than or equal to maxDelayMs`)
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error(`${path}.maxAttempts must be a positive integer`)
  }
  /* jscpd:ignore-end */
  return Object.freeze({ enabled, initialDelayMs, maxDelayMs, maxAttempts })
}

/** Result from the initial connection attempt, for startup-await semantics. */
export interface ConnectionOutcome {
  /** If the initial connection or tool sync failed, the error; otherwise absent. */
  error?: unknown
}

/** Handle for one plugin instance's supervised connection. */
export interface ConnectionHandle {
  /**
   * Start a fresh connection attempt after the supervisor exhausted its retry budget.
   * No-op while a generation or reconnect timer is already active.
   */
  reconnect(): void
  /**
   * Settles when the first connection attempt completes (success or failure).
   * The supervisor enters its reconnect loop regardless; the caller decides
   * whether a failed startup is fatal via `failOnStartupError`.
   */
  ready: Promise<ConnectionOutcome>
  /** Call a Host-owned Microsoft device authorization operation on the live child. */
  microsoftAuth(name: 'microsoft_status' | 'microsoft_login_start' | 'microsoft_login_complete' | 'microsoft_profile' | 'microsoft_disconnect', args?: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
  /**
   * Stop reconnection, close the live client, wait for the in-flight attempt
   * and queued tool syncs to quiesce, then unregister every tool this server
   * still owns.
   */
  dispose(): Promise<void>
}

/**
 * Start the supervised connection for one MCP server and keep it alive per
 * the reconnect policy.
 *
 * @param ctx - Cordis context providing the `tools` registry and logger.
 * @param config - Resolved plugin config selecting the transport and server identity.
 * @param policy - Resolved reconnect policy from {@link resolveReconnectPolicy}.
 * @param lifecycle - Optional model-safe state publisher for the connector registry.
 * @param transportOptions - Optional generation-scoped auth resolvers and transport hooks.
 * @returns Handle with a `ready` promise for startup-await and a `dispose` for teardown.
 */
export function startConnection(
  ctx: Context,
  config: Config,
  policy: ResolvedReconnectPolicy,
  lifecycle?: ConnectionLifecycle | McpConnectorRegistration,
  transportOptions?: TransportOptions,
): ConnectionHandle {
  const label = `mcp-client(${config.serverName})`
  const publishStatus = lifecycle?.setStatus.bind(lifecycle)
  const publishTools = lifecycle?.setTools.bind(lifecycle)
  const opts: ToolBridgeOptions = {
    registrationFailure: 'contain',
    serverName: config.serverName,
    toolCallTimeoutMs: config.toolCallTimeoutMs,
    onAuthorizationRequired: () => { markAuthorizationRequired() },
  }
  // Every new connection generation must prove that MCP tools really
  // registered. Containing the registration error made the supervisor announce
  // "ready" with no callable tools, even though the registry swap failed.
  // Notification re-syncs retain the existing compatibility policy.
  const generationOpts: ToolBridgeOptions = { ...opts, registrationFailure: 'throw' }

  let disposed = false
  /** Current generation: the connecting or connected client; undefined during backoff waits and after final failure. */
  let client: Client | undefined
  /** Close signal paired with {@link client}; captured by dispose before current ownership is cleared. */
  let clientClosed: Promise<void> | undefined
  /** Live tool registrations owned by this server; only {@link enqueueSync} and dispose swap it. */
  let disposers: ToolDisposers = new Map()
  let reconnectTimer: NodeJS.Timeout | undefined
  /** Consecutive failed connection attempts within the current outage. */
  let failedAttempts = 0
  /** When the current generation finished connect + initial sync; undefined while down. */
  let connectedAt: number | undefined
  /** The real error from the first connection attempt, for startup-await diagnostics. */
  let firstAttemptError: unknown
  publishStatus?.('starting')

  /** A generation may act only while it is the current one on a live plugin. */
  const isCurrent = (generation: Client): boolean => !disposed && client === generation

  /**
   * Serializes every syncTools call — initial syncs and notification re-syncs
   * across all generations — so two syncs can never interleave their
   * dispose-previous/register-next swap (which would double-dispose one
   * generation and leak another).
   */
  let syncChain: Promise<void> = Promise.resolve()
  function enqueueSync(generation: Client, syncOpts: ToolBridgeOptions = opts): Promise<void> {
    const run = syncChain.then(async () => {
      if (!isCurrent(generation)) return
      disposers = await syncTools(generation, ctx, syncOpts, disposers)
    })
    // The chain tail must survive a failed sync; the enqueuing caller owns reporting.
    syncChain = run.catch(() => {})
    return run
  }

  /** One disconnect decision per generation: the isCurrent guard makes racing close/error signals idempotent. */
  function generationDown(generation: Client, status?: { status: McpConnectorStatus; reasonCode: McpConnectorReasonCode }): void {
    if (!isCurrent(generation)) return
    if (status !== undefined) publishStatus?.(status.status, status.reasonCode)
    else if (connectedAt !== undefined) publishStatus?.('disconnected', 'connection-lost')
    else publishStatus?.('failed', 'connection-failed')
    client = undefined
    clientClosed = undefined
    // A server that demands authorization cannot be reached by retrying: the
    // remaining step is a human action. Spending the retry budget would replace
    // the actionable `auth-required` state with `retry-exhausted` and hide the
    // reason the connector is down. Committing a grant calls reconnect(), which
    // is the only transition that can succeed from here.
    if (status?.status === 'auth-required' || status?.reasonCode === 'endpoint-not-found') {
      // A resolved 404/410 endpoint cannot be repaired by repeated reconnects;
      // also unregister any tools left from a previously healthy generation.
      if (status.reasonCode === 'endpoint-not-found') {
        syncChain = syncChain.then(() => {
          for (const dispose of disposers.values()) dispose()
          disposers = new Map()
          publishTools?.([])
        })
        ctx.logger.warn(`${label}: configured MCP endpoint responded 404/410; verify its URL or hosted server before retrying`)
      }
      return
    }
    scheduleReconnect()
  }

  function markAuthorizationRequired(): void {
    const generation = client
    if (generation === undefined) {
      publishStatus?.('auth-required', 'authorization-required')
      return
    }
    generationDown(generation, { status: 'auth-required', reasonCode: 'authorization-required' })
    connectedAt = undefined
    syncChain = syncChain.then(() => {
      for (const dispose of disposers.values()) dispose()
      disposers = new Map()
      publishTools?.([])
    })
    void generation.close().catch((error: unknown) => {
      ctx.logger.warn(`${label}: failed to close generation after an authorization rejection: ${String(error)}`)
    })
  }

  /** Wait for the transport-owned close signal without letting a broken transport wedge teardown forever. */
  function waitForClose(closed: Promise<void>): Promise<boolean> {
    return new Promise((resolve) => {
      const timeout = setTimeout(() => { resolve(false) }, GENERATION_CLOSE_TIMEOUT_MS)
      timeout.unref()
      void closed.then(() => {
        clearTimeout(timeout)
        resolve(true)
      })
    })
  }

  function scheduleReconnect(): void {
    const lostEstablishedConnection = connectedAt !== undefined
    if (!policy.enabled) {
      const message = lostEstablishedConnection
        ? 'connection lost and reconnect is disabled — registered tools will fail until an HMR reload or Host restart'
        : 'connection failed and reconnect is disabled — no tools were registered; reload the plugin or restart the Host to connect'
      ctx.logger.error(`${label}: ${message}`)
      return
    }
    // A connection that stayed up past the stability window (= maxDelayMs, the
    // longest backoff spacing) ended the previous outage: start a fresh budget.
    if (connectedAt !== undefined && Date.now() - connectedAt >= policy.maxDelayMs) failedAttempts = 0
    connectedAt = undefined
    failedAttempts += 1
    if (failedAttempts > policy.maxAttempts) {
      // Enqueue the give-up disposal so it cannot race an in-flight sync's
      // phase-2 swap (which checks isCurrent inside the queue).
      syncChain = syncChain.then(() => {
        for (const dispose of disposers.values()) dispose()
        disposers = new Map()
        publishTools?.([])
      })
      publishStatus?.('failed', 'retry-exhausted')
      ctx.logger.error(`${label}: giving up after ${policy.maxAttempts} consecutive failed reconnect attempts — tools unregistered; reload the plugin or restart the Host to reconnect`)
      return
    }
    const delayMs = Math.min(policy.maxDelayMs, policy.initialDelayMs * 2 ** (failedAttempts - 1))
    const action = lostEstablishedConnection ? 'connection lost; reconnecting' : 'connection failed; retrying'
    ctx.logger.warn(`${label}: ${action} in ${delayMs}ms (attempt ${failedAttempts}/${policy.maxAttempts})`)
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined
      publishStatus?.('starting')
      settling = connectGeneration()
    }, delayMs)
    // An armed reconnect timer must never hold the process open on its own.
    reconnectTimer.unref()
  }

  /**
   * One connection attempt: fresh transport + client (the MCP SDK binds a
   * Protocol to one transport for life), connect, then queue the initial tool
   * sync. The startup flag belongs to the attempt rather than the shared sync
   * queue, so an early notification cannot consume strict startup semantics.
   * Every failure funnels through {@link generationDown}; success arms the
   * onclose-driven disconnect path. Never rejects.
   *
   */
  async function connectGeneration(): Promise<void> {
    const generation = new Client(
      { name: 'dsh-mcp-client', version: '0.0.1' },
      { capabilities: {} },
    )
    const closed: PromiseWithResolvers<void> = Promise.withResolvers()
    let attemptSettled = false
    let closeObserved = false
    const hasClosed = (): boolean => closeObserved
    client = generation
    clientClosed = closed.promise
    generation.onclose = () => {
      closeObserved = true
      closed.resolve()
      // A failed connect owns its close barrier in the catch path below. An
      // established generation can transition down directly from this signal.
      if (attemptSettled) generationDown(generation)
    }
    // Registered before connect so a list change during the initial sync is
    // queued behind it rather than dropped.
    generation.setNotificationHandler(
      ToolListChangedNotificationSchema,
      async () => {
        if (!isCurrent(generation)) return
        ctx.logger.info(`${label}: tool list changed, re-syncing`)
        try {
          await enqueueSync(generation)
        } catch (error) {
          // Fetch-phase failure: the previous generation is still registered
          // and `disposers` still owns it — keep serving the last good list.
          if (!disposed) ctx.logger.error(`${label}: tool re-sync failed: ${String(error)}`)
        }
      },
    )
    try {
      let generationTransportOptions = transportOptions
      if (config.transport === 'stdio' && config.envCredentialRefs !== undefined
        && Object.keys(config.envCredentialRefs).length > 0) {
        const stdioCredentialEnv: Record<string, string> = {}
        for (const [envName, ref] of Object.entries(config.envCredentialRefs)) {
          const value = await transportOptions?.resolveCredentialRef?.(ref)
          if (value === undefined) {
            throw Object.assign(
              new Error(`${label}: credential reference "${ref}" is not configured`),
              { status: 401 },
            )
          }
          stdioCredentialEnv[envName] = value
        }
        generationTransportOptions = { ...transportOptions, stdioCredentialEnv }
      }
      if (config.transport === 'streamable-http' && config.bearerTokenRef !== undefined) {
        const token = await transportOptions?.resolveBearerToken?.(config.bearerTokenRef)
        generationTransportOptions = {
          ...transportOptions,
          ...(token === undefined ? {} : { bearerToken: token }),
        }
      }
      await generation.connect(createTransport(config, generationTransportOptions))
      if (hasClosed()) {
        attemptSettled = true
        generationDown(generation, { status: 'failed', reasonCode: 'connection-failed' })
        return
      }
      await enqueueSync(generation, generationOpts)
    } catch (error) {
      if (firstAttemptError === undefined) firstAttemptError = error
      // Disposal clears current ownership before it closes the generation, so
      // only a live supervisor reports an attempt failure.
      const status = failureStatus(error)
      if (isCurrent(generation)) {
        publishStatus?.(status.status, status.reasonCode)
        ctx.logger.warn(`${label}: connection attempt failed: ${String(error)}`)
      }
      try { await generation.close() } catch { /* transport already gone */ }
      const quiesced = hasClosed() || await waitForClose(closed.promise)
      attemptSettled = true
      if (!isCurrent(generation)) return
      if (!quiesced) {
        client = undefined
        clientClosed = undefined
        ctx.logger.error(`${label}: failed generation did not close within ${GENERATION_CLOSE_TIMEOUT_MS}ms — reconnect stopped to avoid overlapping server processes; reload the plugin or restart the Host to retry`)
        return
      }
      generationDown(generation, status)
      return
    }
    attemptSettled = true
    if (hasClosed()) {
      generationDown(generation, { status: 'failed', reasonCode: 'connection-failed' })
      return
    }
    if (!isCurrent(generation)) return
    connectedAt = Date.now()
    publishTools?.([...disposers.keys()])
    publishStatus?.('ready')
    if (failedAttempts > 0) ctx.logger.info(`${label}: reconnected and re-synced tools (attempt ${failedAttempts}/${policy.maxAttempts})`)
  }

  /** The in-flight (or last settled) connection attempt; dispose awaits it for quiescence. */
  let settling = connectGeneration()

  // The ready promise settles when the first attempt finishes (regardless of
  // success). If the first attempt fails and reconnect is enabled, the
  // supervisor is already scheduling a retry — ready just reports the outcome.
  const ready: Promise<ConnectionOutcome> = settling.then(() => {
    // After settling: if client is set the initial connect+sync succeeded.
    // If not, the supervisor either scheduled a retry (error logged) or gave
    // up (error logged). Either way the outcome is reported with the real error.
    // Note: settling.then() is a microtask; stdio onclose is a macrotask — so
    // a server that crashes AFTER a successful initial sync cannot flip client
    // to undefined before this continuation runs.
    if (client !== undefined) return {}
    /* v8 ignore next -- defensive: firstAttemptError is always set when connect/sync fails */
    return { error: firstAttemptError ?? new Error(`${label}: initial connection failed`) }
  })

  function reconnect(): void {
    if (disposed || client !== undefined) return
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer)
      reconnectTimer = undefined
    }
    failedAttempts = 0
    publishStatus?.('starting')
    settling = connectGeneration()
  }

  return {
    reconnect,
    ready,
    async microsoftAuth(name, args = {}, signal) {
      if (client === undefined) throw new Error('Microsoft connector is not running. Retry authorization.')
      const result = await client.request({ method: 'tools/call', params: { name, arguments: args } }, CallToolResultSchema,
        { timeout: 30_000, ...(signal === undefined ? {} : { signal }) })
      const content = result.content[0]
      if (result.isError || content?.type !== 'text') throw new Error(content?.type === 'text' ? content.text : 'Microsoft authorization failed')
      const data: unknown = JSON.parse(content.text)
      if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid Microsoft authorization response')
      return data as Record<string, unknown>
    },
    async dispose(): Promise<void> {
      disposed = true
      if (reconnectTimer !== undefined) {
        clearTimeout(reconnectTimer)
        reconnectTimer = undefined
      }
      const current = client
      const currentClosed = clientClosed
      client = undefined
      clientClosed = undefined
      if (current !== undefined) {
        try { await current.close() } catch { /* transport already gone */ }
        if (currentClosed !== undefined && !await waitForClose(currentClosed)) {
          ctx.logger.error(`${label}: generation did not close within ${GENERATION_CLOSE_TIMEOUT_MS}ms during disposal — server shutdown may be incomplete`)
        }
      }
      // Quiesce, don't just request it: the in-flight attempt enqueues its
      // sync before settling, so awaiting both leaves `disposers` final.
      await settling
      await syncChain
      for (const dispose of disposers.values()) dispose()
      disposers = new Map()
    },
  }
}
