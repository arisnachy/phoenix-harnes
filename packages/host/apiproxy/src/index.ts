/**
 * @phoenix-ai/dsh-host-apiproxy — the API gateway every client shape shares:
 * the ApiProxy contract (api/: types + zod schemas, browser-safe), the fetch
 * carrier pair (fetch/: toFetchHandler on the host side, AbstractApiClient +
 * platform subclasses on the client side), and the host-side implementation
 * (api-proxy.ts: createApiProxy + the ApiProxyService gateway plugin providing
 * `ctx.apiProxy`). Transport-agnostic by design: this package registers no
 * routes — physical carriers wrap `ctx.apiProxy` themselves.
 *
 * The gateway consumes `ctx.agentDefaultModel`, the transport-independent default
 * shared with direct entry points. Switching models persists through that
 * service; sessions that have already logged a selection remain unchanged.
 */

import { Context, Service } from '@phoenix-ai/cordis'
import z from '@phoenix-ai/schemastery'
import type {} from '@phoenix-ai/dsh-agent-default-model'
import type { ApiProxy } from './api/index.ts'
import { ClientRealityService } from './client-reality.ts'
import type { RpcResult } from './api/rpc.ts'
import type { FinixHandoffResultProvider, FinixHandoffStatusProvider } from './finix-handoff-status.ts'
import { createFinixPrivateChat } from './finix-private-chat.ts'
import { createApiProxy, DEFAULT_COLD_BLANK_PROBE_MAX_BYTES } from './api-proxy.ts'
import {
  DEFAULT_SESSION_LOG_COMPRESSION_LEVEL,
  type SessionLogCompressionLevel,
} from './session-export.ts'

export type * from './api/index.ts'
export { RpcId } from './api/rpc.ts'
export { toFetchHandler } from './fetch/handler.ts'
export { AbstractApiClient, InProcessApiClient } from './fetch/client.ts'
export type { IApiClient } from './fetch/client.ts'
export { createApiProxy } from './api-proxy.ts'
export type { ApiProxyDefaults } from './api-proxy.ts'
export { ClientRealityService } from './client-reality.ts'
export type { ObservedClientLocation } from './client-reality.ts'

declare module '@phoenix-ai/cordis' {
  interface Context {
    /** The host-side ApiProxy implementation (the transport-agnostic gateway face). */
    apiProxy: ApiProxy
    /** Read-only task ledger view supplied by the host scheduler. */
    finixHandoffStatus: FinixHandoffStatusProvider
    /** Read one explicitly requested, completed Finix delivery. */
    finixHandoffResult: FinixHandoffResultProvider
    /** Private Finix handler for the explicitly opted-in local owner carrier. */
    finixPrivateChat: (endpoint: string, payload: unknown, signal: AbortSignal) => Promise<RpcResult<unknown>>
  }
}

/** Gateway plugin configuration. */
export interface Config {
  /**
   * Whether this deployment can hand paths to a native desktop opener —
   * the `hasDocument` capability the agent-preset roster reports. Absent,
   * the platform is asked (macOS/Windows/WSL yes; Linux only with a display
   * server); set it explicitly where detection misleads, e.g. `false` in a
   * container whose DISPLAY points nowhere a user can see.
   */
  nativeOpen?: boolean
  /**
   * DEFLATE level for every session-log ZIP entry: `0` stores without
   * compression, `1` favors CPU/latency, and `9` favors archive size.
   * @default 6
   */
  sessionExportCompressionLevel?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
  /**
   * Maximum physical size of a cold Session artifact eligible for blankness
   * verification. Zero disables probes.
   * @default 1024
   */
  coldBlankProbeMaxBytes?: number
  /**
   * Borrowed eyes: transcribe incoming chat images through a vision-capable
   * side route when the active session model is text-only. Disabled unless
   * `enabled` is set; without an explicit `provider`/`model` pair, discovery
   * picks the first registered catalog entry declaring image input. The
   * literal `false` pins the fallback off over layered settings.
   */
  visionFallback?: {
    /** Engage transcription instead of refusing prompts with images on text-only routes. */
    enabled?: boolean
    /** Explicit vision provider; requires `model`. */
    provider?: string
    /** Explicit vision model id; requires `provider`. */
    model?: string
  } | false
}

/**
 * The API gateway service: implements the ApiProxy contract over the composed
 * host context and provides it as `ctx.apiProxy`. The Host cwd is the default
 * project directory.
 */
export class ApiProxyService extends Service implements ApiProxy {
  static inject = [
    'agentDefaultModel', 'agents', 'attachments', 'directoryPicker', 'llm', 'sessions', 'subagents', 'sessionQuery',
    'tools', 'userQuestions', 'workspaceRegistry',
  ]

  static Config: z<Config> = z.object({
    nativeOpen: z.boolean(),
    sessionExportCompressionLevel: z.number().step(1).min(0).max(9)
      .default(DEFAULT_SESSION_LOG_COMPRESSION_LEVEL) as z<SessionLogCompressionLevel>,
    coldBlankProbeMaxBytes: z.natural().default(DEFAULT_COLD_BLANK_PROBE_MAX_BYTES),
    // `false` pins the fallback off; the union keeps the key absent (instead
    // of schemastery's eager `{}`) while unset.
    visionFallback: z.union([z.const(false), z.object({
      enabled: z.boolean(),
      provider: z.string(),
      model: z.string(),
    })]),
  })

  /** Browser-observation service used by host-side Reality Context consumers. */
  readonly clientReality: ClientRealityService
  readonly sessions: ApiProxy['sessions']
  readonly subagents: ApiProxy['subagents']
  readonly workspace: ApiProxy['workspace']
  readonly host: ApiProxy['host']
  readonly goals: ApiProxy['goals']
  readonly skills: ApiProxy['skills']
  readonly agentPresets: ApiProxy['agentPresets']
  readonly settings: ApiProxy['settings']
  readonly credentials: ApiProxy['credentials']
  readonly llm: ApiProxy['llm']
  readonly authorization: ApiProxy['authorization']
  readonly events: ApiProxy['events']
  readonly downloads: ApiProxy['downloads']
  readonly respond: ApiProxy['respond']

  constructor(ctx: Context, config: Config) {
    super(ctx, 'apiProxy')
    this.clientReality = new ClientRealityService(ctx)
    const handleFinix = createFinixPrivateChat(ctx)
    ctx.provide('finixPrivateChat', (endpoint, payload, signal) =>
      handleFinix(endpoint, payload, signal, id => ctx.workspaceRegistry.get(id) !== undefined))
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ctx.agentDefaultModel.currentSelection(),
      defaultDisplayModelSelection: () => ctx.agentDefaultModel.preferredSelection(),
      saveDefaultModelSelection: selection => ctx.agentDefaultModel.saveSelection(selection),
      saveWebModelSelection: (selected, runtime) => ctx.agentDefaultModel.saveWebSelection(selected, runtime),
      cwd: process.cwd(),
      ...config.nativeOpen === undefined ? {} : { canOpenPath: () => config.nativeOpen as boolean },
      ...(config.sessionExportCompressionLevel === undefined
        ? {}
        : { sessionExportCompressionLevel: config.sessionExportCompressionLevel }),
      ...(config.coldBlankProbeMaxBytes === undefined
        ? {}
        : { coldBlankProbeMaxBytes: config.coldBlankProbeMaxBytes }),
      // Truthiness excludes both `undefined` and the `false` off-pin.
      ...(config.visionFallback ? { visionFallback: config.visionFallback } : {}),
    })
    this.sessions = api.sessions
    this.subagents = api.subagents
    this.workspace = api.workspace
    this.host = api.host
    this.goals = api.goals
    this.skills = api.skills
    this.agentPresets = api.agentPresets
    this.settings = api.settings
    this.credentials = api.credentials
    this.llm = api.llm
    this.authorization = api.authorization
    this.events = api.events
    this.downloads = api.downloads
    // createApiProxy returns closures (no `this` capture), so the bind is
    // behavior-neutral.
    this.respond = api.respond.bind(api)
  }
}

export default ApiProxyService
