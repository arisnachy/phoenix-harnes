/**
 * Configuration schema and provider-profile validation for the pi-ai adapter.
 * Profiles are a dict keyed by provider route, so the composition base and a
 * user-settings layer merge per provider and the route set is structural.
 *
 * A route key is not required to name an installed pi-ai provider. When it does,
 * that provider's endpoint, protocol, display name, and model catalog are the
 * profile's defaults and the profile overrides them field by field; when it does
 * not, the profile is the whole provider declaration. Resolution therefore ends
 * in a built pi-ai `Provider` per route: everything a request needs is decided
 * once, while the configuration key that made a route unserviceable can still be
 * named in the failure.
 *
 * @module dsh-llm-pi-ai/config
 */

import type { CacheRetention, ChatTemplateKwargValue, ModelThinkingLevel, Provider, ThinkingBudgets, Transport } from '@earendil-works/pi-ai'
import z from '@phoenix-ai/schemastery'
import { credentialRef } from '@phoenix-ai/dsh-credentials'
import type { CredentialRef } from '@phoenix-ai/dsh-credentials'
import { MAX_TIMER_DELAY_MS } from '@phoenix-ai/dsh-timeout'
import { resolveRetryPolicy, RetryPolicySchema } from '@phoenix-ai/dsh-llm'
import { isNonCodexRecoveryModel, RECOVERABLE_PI_AI_ERROR_CODE } from './provider-recovery.ts'
import type { ResolvedRetryPolicy, RetryPolicyConfig } from '@phoenix-ai/dsh-llm'
import {
  CACHE_CONTROL_FORMATS,
  CHAT_TEMPLATE_VARS,
  MAX_TOKENS_FIELDS,
  MODALITIES,
  resolveRouteModels,
  SUPPORTED_THINKING_FORMATS,
  THINKING_LEVELS,
} from './catalog.ts'
import type {
  PiAiCompatProfile,
  PiAiModality,
  PiAiModelOverride,
  PiAiModelProfile,
  PiAiReasoningEfforts,
} from './catalog.ts'
import { buildProvider, supportedProtocols } from './provider.ts'

/** Default maximum idle interval while an adapter stream read is outstanding. */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000

/** Slow local CPU prefill can produce no visible model event for minutes. */
export const DEFAULT_PHOENIX_LOCAL_STREAM_IDLE_TIMEOUT_MS = 9 * 60_000

/** Bound a silent Codex remote-MCP stall without shortening other providers' budgets. */
export const DEFAULT_CODEX_STREAM_IDLE_TIMEOUT_MS = 90_000

/**
 * Default request-level bound on base64-encoded image payload. Every image in
 * history is re-encoded into every request body, so an unbounded conversation
 * eventually exceeds a provider or gateway request-size cap and the session
 * can never complete another request. The 20MiB default admits fifteen 1MiB
 * request versions after base64 expansion and reserves request capacity for
 * system prompts, history, tools, and JSON.
 * Deployments behind stricter gateways lower it per route.
 */
export const DEFAULT_MAX_REQUEST_IMAGE_BYTES = 20 * 1024 * 1024
/** Default total-pixel budget preserves the complete 2048px normalized attachment. */
export const DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET = 2048 * 2048
/** Default raw encoded-byte cap before inline base64 expansion. */
export const DEFAULT_REQUEST_IMAGE_MAX_BYTES = 1024 * 1024
/** Default raw byte bound for projecting one text attachment into a request. */
export const DEFAULT_MAX_INLINE_FILE_BYTES = Number.MAX_SAFE_INTEGER

/** Context capacity assumed for a model neither configuration nor the catalog sizes. */
export const DEFAULT_CONTEXT_WINDOW = 262_144

/** Output capability assumed for a model neither configuration nor the catalog sizes. */
export const DEFAULT_MAX_TOKENS = 32_768

/**
 * Modalities assumed for a model neither configuration nor the catalog
 * declares. Text is the floor every supported protocol certainly carries, so
 * this is the absence of a declaration rather than a guess at the endpoint:
 * nothing can interrogate a gateway for its modalities, and the two wrong
 * answers do not cost the same. Under-claiming refuses the image before it is
 * attached, naming the model. Over-claiming admits one the provider then
 * rejects mid-turn, after the message is durable, leaving the session
 * repeating a request that cannot succeed.
 */
export const DEFAULT_INPUT: readonly PiAiModality[] = ['text']

/** Stable route id for the optional local codex-chatgpt-web bridge. */
export const CHATGPT_WEB_PROVIDER = 'chatgpt-web'
/** Default loopback endpoint exposed by codex-chatgpt-web. */
export const CHATGPT_WEB_DEFAULT_BASE_URL = 'http://127.0.0.1:17841/v1'
/** The bridge translates its browser session to the OpenAI Responses wire. */
export const CHATGPT_WEB_DEFAULT_API = 'openai-responses'
/**
 * Non-secret local marker required by pi-ai's OpenAI Responses preflight. The
 * bridge authenticates the browser session, so this value is never a model
 * credential and is sent only to the loopback route.
 */
export const CHATGPT_WEB_LOCAL_AUTHORIZATION = 'Bearer phoenix-chatgpt-web'

/**
 * Models advertised by the optional bridge before its live `/v1/models` list
 * is fetched. The values are deliberately capacity estimates used only to
 * make the route selectable; the bridge remains the authority for availability.
 */
const CHATGPT_WEB_DEFAULT_MODELS: PiAiModelProfile[] = [
  { id: 'gpt-5.6-sol', name: 'ChatGPT Web · GPT-5.6 Sol' },
  { id: 'gpt-5.6-luna', name: 'ChatGPT Web · GPT-5.6 Luna' },
]

/**
 * Return detached defaults for the optional local bridge route.
 * @returns a fresh ChatGPT Web bridge profile with default models.
 */
export function chatgptWebDefaults(): {
  displayName: string
  api: string
  baseURL: string
  models: PiAiModelProfile[]
} {
  return {
    displayName: 'ChatGPT Web',
    api: CHATGPT_WEB_DEFAULT_API,
    baseURL: CHATGPT_WEB_DEFAULT_BASE_URL,
    models: CHATGPT_WEB_DEFAULT_MODELS.map(model => ({ ...model })),
  }
}

export type {
  PiAiCompatProfile,
  PiAiModality,
  PiAiModelOverride,
  PiAiModelProfile,
  PiAiReasoningEfforts,
  PiAiThinkingFormat,
} from './catalog.ts'

/** Configuration for one pi-ai provider route; the `providers` dict key IS the route. */
export interface PiAiProviderProfile {
  /** Credential reference (environment-variable name) resolved per request through `ctx.credentials`. */
  apiKeyEnv?: string
  /** Name shown by configuration surfaces; defaults to the route key. */
  displayName?: string
  /**
   * Wire protocol every model on this route speaks. Omission keeps each
   * installed catalog model's own protocol, which is why a catalog route needs
   * no protocol at all; a route the catalog does not ship must name one.
   */
  api?: string
  /** Endpoint for this route's models; defaults to the installed catalog's endpoint. */
  baseURL?: string
  /**
   * This route's model catalog. Omission serves the installed catalog for the
   * route unchanged; an explicit list replaces it, each entry defaulting its
   * unset fields from the installed model of the same id.
   */
  models?: PiAiModelProfile[]
  /**
   * Installed-catalog customizations by model id: each entry reshapes that
   * one model with the same fields a {@link models} entry takes, while the
   * rest of the catalog keeps serving untouched. Only meaningful on a catalog
   * route with no `models` list — `models` already replaces the catalog, so
   * an override beside it, on a route the catalog does not ship, or naming a
   * model the catalog does not describe is refused rather than skipped.
   */
  modelOverrides?: Record<string, PiAiModelOverride>
  /**
   * pi-ai wire-compatibility switches defaulting every model on this route
   * whose protocol declares them; each model's own `compat` overrides per
   * field. What neither sets keeps the installed catalog entry's value, then
   * pi-ai's own detection. A switch no model on the route could read is
   * refused rather than left looking applied.
   */
  compat?: PiAiCompatProfile
  /**
   * Context capacity for a model this route lists that neither the entry nor
   * the installed catalog sizes (default 262,144). A guess by construction, so
   * a deployment whose gateway serves smaller models corrects it here.
   */
  defaultContextWindow?: number
  /**
   * Output capability for a model this route lists that neither the entry nor
   * the installed catalog sizes (default 32,768). This sizes the model; it
   * never becomes a per-request cap on its own.
   */
  defaultMaxTokens?: number
  /**
   * Request modalities for a model this route lists that neither its entry's
   * {@link PiAiModelProfile.input} nor the installed catalog declares (default
   * `[text]`). A fallback like the capacities above, not an override: a
   * catalog model keeps the modalities the catalog records for it, and this
   * value never narrows one. A gateway serving vision models the catalog does
   * not describe declares `[text, image]` once here instead of on every entry.
   * Unlike an entry's list, this one may not be empty — nothing sits below it
   * to answer instead.
   */
  defaultInput?: PiAiModality[]
  /** Provider request headers; Harness attribution wins reserved names. */
  headers?: Record<string, string>
  /** Provider-neutral pi-ai reasoning level. */
  reasoning?: ModelThinkingLevel
  /** Token budgets used by reasoning providers that support them. */
  thinkingBudgets?: ThinkingBudgets
  /** Prompt-cache retention preference. */
  cacheRetention?: CacheRetention
  /** Streaming transport preference. */
  transport?: Transport
  /** HTTP/provider SDK timeout in milliseconds. */
  timeoutMs?: number
  /** WebSocket connection timeout in milliseconds. */
  websocketConnectTimeoutMs?: number
  /** Maximum provider idle time while one stream read is outstanding. */
  streamIdleTimeoutMs?: number
  /**
   * Maximum base64-encoded image payload per request. When a request's
   * accumulated images exceed it, the oldest images are replaced by text
   * placeholders until the request fits, so a long session keeps completing
   * requests instead of being rejected by a request-size cap.
   */
  maxRequestImageBytes?: number
  /** Total-pixel budget for each deterministic inline request version. */
  requestImagePixelBudget?: number
  /** Raw encoded-byte cap for each deterministic inline request version. */
  requestImageMaxBytes?: number
  /** Optional provider-route cap for one text attachment projected into a pi-ai request; default delegates to the selected model context. */
  maxInlineFileBytes?: number
  /** Provider-owned model-request retry policy; omission uses normal mode with two retries. */
  retryPolicy?: RetryPolicyConfig
}

/**
 * When no route policy was specified, only non-Codex routes gain bounded
 * recovery for otherwise unclassified pi-ai provider errors. Explicit
 * policies retain their exact code lists, including opt-outs.
 * @param provider - The route key to resolve.
 * @param configured - The optional deployment-owned policy.
 * @returns A resolved, detached retry policy for this route.
 */
export function resolvePiAiRetryPolicy(provider: string, configured?: RetryPolicyConfig): ResolvedRetryPolicy {
  const resolved = resolveRetryPolicy(configured, `llm-pi-ai: provider "${provider}" retryPolicy`)
  if (configured !== undefined || !isNonCodexRecoveryModel(provider, '') || resolved.mode !== 'normal') {
    return resolved
  }
  return Object.freeze({
    ...resolved,
    retryableCodes: Object.freeze([...resolved.retryableCodes, RECOVERABLE_PI_AI_ERROR_CODE]),
  })
}

/** Validated profile with its route stamped and every adapter-owned default resolved. */
export interface ResolvedPiAiProviderProfile
  extends Omit<PiAiProviderProfile, 'apiKeyEnv' | 'retryPolicy' | 'models' | 'displayName'> {
  /** Harness route key and the `Models` collection key (the configuration dict key). */
  provider: string
  /** Resolved display name for selectors and configuration surfaces. */
  displayName: string
  /** Validated credential reference, when one is configured. */
  apiKeyEnv?: CredentialRef
  /** Positive finite provider-idle interval after defaulting. */
  streamIdleTimeoutMs: number
  /** Positive request-level base64 image payload bound after defaulting. */
  maxRequestImageBytes: number
  /** Positive total-pixel request-version budget after defaulting. */
  requestImagePixelBudget: number
  /** Positive raw request-version byte cap after defaulting. */
  requestImageMaxBytes: number
  /** Positive per-file projection cap after defaulting. */
  maxInlineFileBytes: number
  /** Immutable retry policy captured with this provider route. */
  retryPolicy: ResolvedRetryPolicy
  /**
   * The pi-ai provider this route registers, built from the resolved models.
   * Construction happens here so an unserviceable protocol or an underspecified
   * model fails with the rest of resolution, leaving the last good route set
   * serving requests.
   */
  piProvider: Provider
  /**
   * Per-request output caps this profile explicitly configured, by model id.
   * The seam materializes one only into a request that names no cap of its
   * own, so a catalog capability must not appear here.
   */
  configuredMaxTokens: ReadonlyMap<string, number>
}

/** Explicit operator attestation of a zero-overage, zero-cost provider model. */
export interface NexusFreeRoutePolicy {
  /** Exact provider identifier of the authorized route; never inferred from display text. */
  provider: string
  /** Exact model identifier whose billing and tool capabilities were independently verified. */
  model: string
  /** HTTPS endpoint to which this attestation is bound, not a general provider-wide grant. */
  baseURL: string
  /** Unix epoch milliseconds at which the operator verified this particular route. */
  verifiedAt: number
  /** Unix epoch milliseconds after which this attestation must be rejected. */
  expiresAt: number
  /** Explicit operator confirmation that every applicable charge dimension is zero. */
  allChargesZero: boolean
  /** Explicit operator confirmation that this route cannot incur paid overage. */
  noOverage: boolean
  /** Explicit operator confirmation that this exact model supports tool calls. */
  supportsTools: boolean
  /** Verified positive context capacity in tokens for preflight admission checks. */
  contextWindow: number
}

/** Plugin configuration: the provider routes this instance owns. */
export interface Config {
  /**
   * Register only the native image-generation tool in an agent preset. The
   * host adapter keeps owning provider routes; this mode lets the same package
   * contribute its model-facing image tool on the agent plane without
   * registering a second LLM adapter instance.
   */
  imageOnly?: boolean
  /**
   * pi-ai provider routes, keyed by provider. An empty (or omitted) dict is
   * the dormant settings-driven posture: the adapter mounts with no routes
   * and registers them the moment a settings section supplies profiles.
   */
  providers?: Record<string, PiAiProviderProfile>
  /** Optional bounded attestations for additional providers; never inferred from a model name. */
  nexusFreeRoutes?: NexusFreeRoutePolicy[]
}

const thinkingBudgets = z.object({
  minimal: z.number(),
  low: z.number(),
  medium: z.number(),
  high: z.number(),
})

/**
 * One `chat_template_kwargs` value. The `$var` member is pi-ai's placeholder
 * for a value dispatch fills from the request's thinking state, which is what
 * makes a chat-template gateway configurable without restating its template.
 */
const chatTemplateKwarg: z<ChatTemplateKwargValue> = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.const(null),
  z.object({
    $var: z.union(CHAT_TEMPLATE_VARS).required(),
    omitWhenOff: z.boolean(),
  }),
])

const compatProfile: z<PiAiCompatProfile> = z.object({
  supportsStore: z.boolean(),
  supportsDeveloperRole: z.boolean(),
  supportsReasoningEffort: z.boolean(),
  supportsUsageInStreaming: z.boolean(),
  maxTokensField: z.union(MAX_TOKENS_FIELDS),
  requiresToolResultName: z.boolean(),
  requiresAssistantAfterToolResult: z.boolean(),
  requiresThinkingAsText: z.boolean(),
  requiresReasoningContentOnAssistantMessages: z.boolean(),
  thinkingFormat: z.union(SUPPORTED_THINKING_FORMATS),
  chatTemplateKwargs: z.dict(chatTemplateKwarg),
  supportsStrictMode: z.boolean(),
  cacheControlFormat: z.union(CACHE_CONTROL_FORMATS),
  supportsLongCacheRetention: z.boolean(),
  supportsEagerToolInputStreaming: z.boolean(),
  supportsCacheControlOnTools: z.boolean(),
  supportsTemperature: z.boolean(),
  forceAdaptiveThinking: z.boolean(),
  allowEmptySignature: z.boolean(),
  supportsStrictTools: z.boolean(),
})

/**
 * Keys are the offered levels, values their wire spellings. A valueless key
 * (`off:`) survives validation because schemastery passes nullable data
 * through before any member schema runs — `z.const(null)` only controls the
 * error for non-null wrong values and what a configuration UI renders.
 * Only resolution decides which levels may leave the value empty, so the
 * diagnostic can name the route and model. The assertion narrows
 * schemastery's `Dict`, which types every literal key as required; dict
 * validation checks only present keys, so the runtime value is a partial record.
 */
const reasoningEfforts = z.dict(
  z.union([z.string(), z.const(null)]),
  z.union(THINKING_LEVELS),
) as unknown as z<PiAiReasoningEfforts>

/** The fields a `models` entry and a `modelOverrides` value share; only the id's home differs. */
const modelFields = {
  name: z.string(),
  contextWindow: z.number().step(1).min(1),
  maxTokens: z.number().step(1).min(1),
  // No explicit default, unlike the route's `defaultInput`: schemastery
  // materializes `[]` for an absent array, and resolution reads that as "no
  // answer here" so the catalog entry below still applies.
  input: z.array(z.union(MODALITIES)),
  // The union, not a bare dict: schemastery materializes an absent dict as
  // `{}`, and absent must stay distinguishable — it means "inherit the
  // installed catalog's capability", while `false` disables reasoning.
  reasoningEfforts: z.union([z.const(false), reasoningEfforts]),
  compat: compatProfile,
}

const modelProfile: z<PiAiModelProfile> = z.object({
  id: z.string().required(),
  ...modelFields,
})

/** A {@link modelProfile} whose id lives in the `modelOverrides` dict key. */
const modelOverride: z<PiAiModelOverride> = z.object(modelFields)

const profile = z.object({
  apiKeyEnv: z.string().role('credential-ref'),
  displayName: z.string(),
  api: z.union(supportedProtocols()),
  baseURL: z.string(),
  models: z.array(modelProfile),
  modelOverrides: z.dict(modelOverride),
  compat: compatProfile,
  defaultContextWindow: z.number().step(1).min(1).default(DEFAULT_CONTEXT_WINDOW),
  defaultMaxTokens: z.number().step(1).min(1).default(DEFAULT_MAX_TOKENS),
  defaultInput: z.array(z.union(MODALITIES)).default([...DEFAULT_INPUT]),
  headers: z.dict(z.string()),
  reasoning: z.union(THINKING_LEVELS),
  thinkingBudgets,
  cacheRetention: z.union(['none', 'short', 'long']),
  transport: z.union(['sse', 'websocket', 'websocket-cached', 'auto']),
  timeoutMs: z.natural(),
  websocketConnectTimeoutMs: z.natural(),
  streamIdleTimeoutMs: z.number().min(Number.MIN_VALUE).max(MAX_TIMER_DELAY_MS),
  maxRequestImageBytes: z.number().step(1).min(1).default(DEFAULT_MAX_REQUEST_IMAGE_BYTES),
  requestImagePixelBudget: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET),
  requestImageMaxBytes: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_MAX_BYTES),
  maxInlineFileBytes: z.number().step(1).min(1).default(DEFAULT_MAX_INLINE_FILE_BYTES),
  retryPolicy: RetryPolicySchema,
})

/** Runtime schema for {@link Config}. */
export const Config: z<Config> = z.object({
  imageOnly: z.boolean().default(false),
  providers: z.dict(profile).default({}),
  nexusFreeRoutes: z.array(z.object({
    provider: z.string().required(), model: z.string().required(), baseURL: z.string().required(),
    verifiedAt: z.number().step(1).min(0).required(), expiresAt: z.number().step(1).min(0).required(),
    allChargesZero: z.boolean().required(), noOverage: z.boolean().required(),
    supportsTools: z.boolean().required(), contextWindow: z.number().step(1).min(1).required(),
  })).default([]),
})

/**
 * Reject a section this adapter could not serve. Registered as the settings
 * namespace's validator, so an unserviceable profile is refused where it is
 * *written* — `settings.mutate` answers `settings-rejected` with the offending
 * route and model named — instead of being stored and then quietly disabling
 * every route in the namespace. It stays a validator rather than a schema
 * transform because the schema is also the shape a configuration surface
 * renders and the value an absent section resolves to; wrapping it would break
 * both.
 * @param config - the resolved section to check.
 * @throws Error naming the route and model that cannot be served.
 */
export function assertServiceable(config: Config): void {
  resolveProfiles(config.providers)
}

/** Reject removed pre-release profile fields and name their replacements. */
function rejectRemovedFields(provider: string, source: PiAiProviderProfile): void {
  const legacy = source as PiAiProviderProfile & {
    provider?: unknown
    maxRetries?: unknown
    maxRetryDelayMs?: unknown
  }
  if ('provider' in legacy) {
    throw new Error(`llm-pi-ai: provider "${provider}" sets "provider", which moved to the providers dict key`)
  }
  if ('maxRetries' in legacy || 'maxRetryDelayMs' in legacy) {
    throw new Error(
      `llm-pi-ai: provider "${provider}" sets maxRetries or maxRetryDelayMs, which were removed;`
      + ' compose agent recovery with dsh-llm-retry',
    )
  }
}

/**
 * Validate profiles and return a detached route-keyed map suitable for
 * per-request reads. This is the one explicit resolve step, so an omitted dict
 * resolves to the empty (dormant) route set here rather than through a hidden
 * fallback, and each route's models and pi-ai provider are materialized once.
 * @param providers - configured provider profiles keyed by route.
 * @returns validated profiles in configuration order.
 */
export function resolveProfiles(
  providers: Readonly<Record<string, PiAiProviderProfile>> | undefined,
): Map<string, ResolvedPiAiProviderProfile> {
  if (Array.isArray(providers)) {
    throw new Error('llm-pi-ai: providers is now a dict keyed by provider route, not an array of profiles')
  }
  const entries = Object.entries(providers ?? {})
  const resolved = new Map<string, ResolvedPiAiProviderProfile>()
  for (const [provider, rawSource] of entries) {
    const source = provider === CHATGPT_WEB_PROVIDER
      ? {
        ...rawSource,
        ...rawSource.displayName === undefined ? { displayName: chatgptWebDefaults().displayName } : {},
        ...rawSource.api === undefined ? { api: chatgptWebDefaults().api } : {},
        ...rawSource.baseURL === undefined ? { baseURL: chatgptWebDefaults().baseURL } : {},
        // The loader materializes an omitted list as `[]`. Treat that form the
        // same as an omitted list so the optional bridge remains serviceable
        // after settings have been written and read back.
        ...rawSource.models === undefined || rawSource.models.length === 0
          ? { models: chatgptWebDefaults().models }
          : {},
      }
      : rawSource
    rejectRemovedFields(provider, source)
    if (provider.length === 0) throw new Error('llm-pi-ai: provider names must be non-empty')
    if (source.baseURL !== undefined && source.baseURL.length === 0) {
      throw new Error(`llm-pi-ai: provider "${provider}" has an empty baseURL`)
    }
    if (source.displayName !== undefined && source.displayName.length === 0) {
      throw new Error(`llm-pi-ai: provider "${provider}" has an empty displayName`)
    }
    // Explicit external local engines keep their own hardware and cache policy.
    // Give long local prefills time to complete, without relaxing cloud routes
    // or silently overriding operator-configured limits.
    let externalLocal = false
    if ((provider === 'strata' || provider === 'localai') && source.api === 'openai-completions'
      && source.baseURL !== undefined) {
      try {
        const url = new URL(source.baseURL)
        externalLocal = (url.protocol === 'http:' || url.protocol === 'https:')
          && (url.hostname === '127.0.0.1' || url.hostname === '[::1]')
          && url.username === '' && url.password === ''
      } catch {
        // Existing endpoint validation remains authoritative.
      }
    }
    const streamIdleTimeoutMs = source.streamIdleTimeoutMs
      ?? (provider === 'openai-codex'
        ? DEFAULT_CODEX_STREAM_IDLE_TIMEOUT_MS
        : provider === 'phoenix-local' || externalLocal
          ? DEFAULT_PHOENIX_LOCAL_STREAM_IDLE_TIMEOUT_MS
          : DEFAULT_STREAM_IDLE_TIMEOUT_MS)
    if (!Number.isFinite(streamIdleTimeoutMs)
      || streamIdleTimeoutMs <= 0
      || streamIdleTimeoutMs > MAX_TIMER_DELAY_MS) {
      throw new Error(
        `llm-pi-ai: provider "${provider}" streamIdleTimeoutMs must be a positive finite number no greater than ${MAX_TIMER_DELAY_MS}`,
      )
    }
    const maxRequestImageBytes = source.maxRequestImageBytes ?? DEFAULT_MAX_REQUEST_IMAGE_BYTES
    if (!Number.isInteger(maxRequestImageBytes) || maxRequestImageBytes <= 0) {
      throw new Error(`llm-pi-ai: provider "${provider}" maxRequestImageBytes must be a positive integer`)
    }
    const requestImagePixelBudget = source.requestImagePixelBudget ?? DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET
    if (!Number.isSafeInteger(requestImagePixelBudget) || requestImagePixelBudget <= 0) {
      throw new Error(`llm-pi-ai: provider "${provider}" requestImagePixelBudget must be a positive safe integer`)
    }
    const requestImageMaxBytes = source.requestImageMaxBytes ?? DEFAULT_REQUEST_IMAGE_MAX_BYTES
    if (!Number.isSafeInteger(requestImageMaxBytes) || requestImageMaxBytes <= 0) {
      throw new Error(`llm-pi-ai: provider "${provider}" requestImageMaxBytes must be a positive safe integer`)
    }
    const maxInlineFileBytes = source.maxInlineFileBytes ?? DEFAULT_MAX_INLINE_FILE_BYTES
    if (!Number.isSafeInteger(maxInlineFileBytes) || maxInlineFileBytes <= 0) {
      throw new Error(`llm-pi-ai: provider "${provider}" maxInlineFileBytes must be a positive safe integer`)
    }
    // Detached from the configuration object because pi-ai types `Model.input`
    // mutable. The schema's explicit default covers an absent key, so an empty
    // list here is always one someone typed — and unlike an entry's, nothing
    // below it can answer instead — so it is refused rather than read as "no
    // answer".
    const defaultInput = [...source.defaultInput ?? DEFAULT_INPUT]
    if (defaultInput.length === 0) {
      throw new Error(`llm-pi-ai: provider "${provider}" defaultInput must name at least one modality`)
    }
    // The route key, not the installed provider's own name: the directory has
    // always shown route keys, and a catalog route must not silently rename
    // itself on every configuration surface just because it gained a profile.
    const displayName = source.displayName ?? provider
    const catalog = resolveRouteModels({
      provider,
      ...source.api === undefined ? {} : { api: source.api },
      ...source.baseURL === undefined ? {} : { baseURL: source.baseURL },
      ...source.models === undefined ? {} : { models: source.models },
      ...source.modelOverrides === undefined ? {} : { modelOverrides: source.modelOverrides },
      ...source.compat === undefined ? {} : { compat: source.compat },
      defaultInput,
      defaultContextWindow: source.defaultContextWindow ?? DEFAULT_CONTEXT_WINDOW,
      defaultMaxTokens: source.defaultMaxTokens ?? DEFAULT_MAX_TOKENS,
    })
    const { apiKeyEnv, retryPolicy, models: _models, displayName: _displayName, ...rest } = source
    resolved.set(provider, {
      ...rest,
      ...(externalLocal && rest.timeoutMs === undefined ? { timeoutMs: 12 * 60_000 } : {}),
      provider,
      displayName,
      ...apiKeyEnv === undefined ? {} : { apiKeyEnv: credentialRef(apiKeyEnv) },
      streamIdleTimeoutMs,
      maxRequestImageBytes,
      requestImagePixelBudget,
      requestImageMaxBytes,
      maxInlineFileBytes,
      retryPolicy: resolvePiAiRetryPolicy(provider, retryPolicy),
      ...rest.headers === undefined ? {} : { headers: { ...rest.headers } },
      ...rest.thinkingBudgets === undefined ? {} : { thinkingBudgets: { ...rest.thinkingBudgets } },
      configuredMaxTokens: catalog.configuredMaxTokens,
      piProvider: buildProvider({
        provider,
        displayName,
        ...source.api === undefined ? {} : { api: source.api },
        ...source.baseURL === undefined ? {} : { baseURL: source.baseURL },
        models: catalog.models,
        namesCredential: apiKeyEnv !== undefined,
      }),
    })
  }
  return resolved
}
