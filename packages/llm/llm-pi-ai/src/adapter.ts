/**
 * Generic pi-ai-backed implementation of the Harness LLM seam.
 *
 * Each resolution produces one **immutable** snapshot — the profiles plus a
 * `Models` collection holding the `Provider` each route built — and an
 * operation captures a whole snapshot before its first `await`. A
 * configuration change builds a *new* collection rather than mutating the one
 * in use, because `Models.streamSimple()` is lazy: it resolves the provider
 * when the stream is first consumed, which is after the credential await, so a
 * mutated collection would let a request that started under one configuration
 * finish under another — or fail with a provider that no longer exists. This is
 * what makes the seam's per-step call freeze (`llm.prepareCall()`) hold all the
 * way down: switching models mid-reply takes effect on the next step, never
 * inside the one in flight.
 *
 * A route naming a credential reference still resolves it through the harness
 * seam and passes it as the request's `apiKey` option, which pi-ai treats as
 * the highest-priority auth override — that is what keeps the fail-loud
 * reference semantics. Everything that override does not cover reaches pi-ai
 * through the collection's own auth: the credential store holds the records a
 * login wrote and a refresh rotates, and the auth context answers the ambient
 * questions a provider asks while resolving. Both are stable across snapshots,
 * so a configuration change rebuilds the collection without forgetting who is
 * signed in.
 *
 * @module dsh-llm-pi-ai/adapter
 */

import { createModels, getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import type {
  Api,
  AuthContext,
  CredentialStore,
  Model,
  Models,
  ModelThinkingLevel,
  MutableModels,
  SimpleStreamOptions,
  ThinkingLevel,
} from '@earendil-works/pi-ai'
import {
  attributionHeaders,
  CONTEXT_WINDOW_EXCEEDED_CODE,
  contentHasFile,
  contentHasImage,
  carryLocalToolProjection,
  errorChain,
  isContextWindowExceededError,
  LlmAdapter,
  LlmError,
  ReasoningEffortId,
  recordLocalOfferedTools,
} from '@phoenix-ai/dsh-llm'
import type {
  GenerateOptions,
  LlmModelInfo,
  LlmModelReasoningInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  PreparedAdapterCall,
  ReasoningEffortId as ReasoningEffortIdType,
  ResolvedRetryPolicy,
  StreamChunk,
} from '@phoenix-ai/dsh-llm'
import type { AttachmentStore } from '@phoenix-ai/dsh-attachment'
import { idleWatchdog, timeoutOf } from '@phoenix-ai/dsh-timeout'
import {
  CHATGPT_WEB_LOCAL_AUTHORIZATION,
  CHATGPT_WEB_PROVIDER,
} from './config.ts'
import type { ResolvedPiAiProviderProfile } from './config.ts'
import { CODEX_PROVIDER, isForeignCodexModel } from './codex-live-catalog.ts'
import { codexPlatformFallbackModel, isChatGptAccessJwt, isChatGptAccountJwt } from './codex-platform.ts'
import { applyMondayCodexMembrane, normalizeCodexToolSchemas, recoverRejectedCodexFunctionSchema, scopeCodexToolsForPaint, normalizeOpenAiFunctionToolPayload, surfaceRejectedCodexSchemaEvent, requiresMondayCodexMembrane, requiresObjectRootFunctionSchemas } from './codex-tool-schema.ts'
import { estimateGenerateOptionsTokens, fitGenerateOptionsToContext, fitPhoenixLocalTextTurn, measurePhoenixLocalTextTurn, minimumPhoenixLocalWorkingContext, recoverPhoenixLocalVirtualHistory, resolvePhoenixLocalMaxOutput, toPiContext } from './context.ts'
import { toStreamChunks } from './stream.ts'
import { isNonCodexRecoveryModel } from './provider-recovery.ts'

/** OpenRouter's official chat endpoint accepts an omitted output budget.
 * @param provider - Effective provider route.
 * @param api - Wire API.
 * @param baseUrl - Effective endpoint; custom gateways keep their own contract.
 * @param maxTokens - Explicit request or deployment output cap, if present.
 * @returns Whether the provider should determine the output budget.
 */
export function usesProviderOutputBudget(provider: string, api: string, baseUrl: string, maxTokens: number | undefined): boolean {
  return provider === 'openrouter' && api === 'openai-completions'
    && /^https:\/\/openrouter\.ai\/api\/v1\/?$/u.test(baseUrl) && maxTokens === undefined
}

/** Remove only synthetic SDK output caps on the official optional-budget route.
 * @param payload - Final chat payload produced by the SDK.
 * @returns Payload with provider-owned output sizing; all other fields retained.
 */
export function omitSyntheticOutputBudget(payload: unknown): unknown {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return payload
  const { max_tokens: _maxTokens, max_completion_tokens: _maxCompletionTokens, ...rest } = payload as Record<string, unknown>
  return rest
}

/** One resolution's frozen view: the profiles and the collection built from them. */
interface PiAiSnapshot {
  /** The resolved profiles this collection was built from, used as its identity. */
  profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile>
  /** Providers for exactly those profiles; never mutated once published. */
  models: Models
}

/** Request-time capabilities of the model selected in the local Host. */
export interface PhoenixLocalModelMetadata {
  selectedModelId: string
  contextWindow: number
  maxTokens: number
  /** Initial admission reserve, not a generation ceiling. Also negotiates adaptive Host support. */
  outputPlanningTokens?: number
  /** Exact live Ollama residency, distinct from its candidate context. */
  residentContextWindow?: number
  /** Host supports encrypted ephemeral paging on the same resident model. */
  virtualHistorySupported?: boolean
  /** Measured token density from the exact selected local backend. */
  promptTokensPerChar?: number
  localToolCapacity?: { maxTools: number; maxSchemaChars: number }
  /** Host-owned candidate ceiling, not a guarantee of current allocation. */
  recoveryContextWindow?: number
  /** Smallest tested passing representative local workload, not a universal guarantee. */
  minimumWorkingContext?: number
  /** Sanitized outcome of the Host's context allocation negotiation. */
  contextNegotiation?: { status: 'blocked' | 'confirmed'; reason: string; requested: number; freeRamBytes: number; detail?: string }
}

/** Constructor options for {@link PiAiAdapter}: the two resolution hooks the plugin owns. */
export interface PiAiAdapterOptions {
  /** Current validated profiles by provider route; called once per operation. */
  profiles: () => ReadonlyMap<string, ResolvedPiAiProviderProfile>
  /**
   * Resolve the credential for one already-resolved profile; called once per
   * stream call and frozen for that call. `undefined` defers to the route's own
   * pi-ai auth, which for an installed catalog route is its provider-native
   * ambient discovery; the plugin allows that only for a profile naming no
   * credential at all, because a named reference that misses throws `LlmError`
   * `MISSING_CREDENTIAL` rather than falling back.
   */
  resolveApiKey: (provider: string, profile: ResolvedPiAiProviderProfile) => Promise<string | undefined>
  /**
   * How every collection this adapter builds resolves auth the request-level
   * `apiKey` override does not cover. Required rather than optional: a
   * collection built without them gets pi-ai's in-memory default store, which
   * is empty at every boot and discarded on every configuration change, so a
   * route whose only method is a login would report itself unconfigured on
   * every request no matter how often the human signed in.
   */
  auth: PiAiAuthInjection
  /**
   * Refresh one provider's advisory model catalog before listing it, or on an
   * exact-model miss. The plugin owns caching/fallback; the adapter only asks.
   */
  refreshModels?: (provider: string, force?: boolean) => Promise<readonly string[] | undefined>
  /** Account-visible replacement for a model removed from a live catalog. */
  preferredModel?: (provider: string, model: string, needsImage: boolean) => string | undefined
  /** Quarantine HTTP 410, refresh, and choose at most one replacement per turn. */
  onModelUnavailable?: (provider: string, model: string, needsImage: boolean) => Promise<string | undefined>
  /**
   * Authoritative per-model reasoning metadata supplied by a live provider
   * catalog. Codex uses this to preserve effort names added after pi-ai's
   * fixed thinking-level vocabulary.
   */
  reasoningForModel?: (provider: string, model: string) => LlmModelReasoningInfo | undefined
  /** Resolve the live selection for the built-in loopback route. */
  resolveLocalModel?: (profile: ResolvedPiAiProviderProfile, signal?: AbortSignal) => Promise<PhoenixLocalModelMetadata | undefined>
  /** Negotiate one larger local context before any generation is emitted. */
  negotiateLocalContext?: (profile: ResolvedPiAiProviderProfile,
    modelId: string, requiredContext: number,
    signal?: AbortSignal) => Promise<PhoenixLocalModelMetadata | undefined>
  /** Resolve the optional durable attachment service at request time. */
  resolveAttachments?: () => AttachmentStore | undefined
  /**
   * Observe one assistant history message degrading to provider-neutral
   * conversion because its stored replay state is unusable by this build.
   */
  onReplayDegrade?: (detail: { provider: string; model: string; reason: string }) => void
}

/** The two auth injectables a pi-ai collection is built with. */
export interface PiAiAuthInjection {
  /** Durable storage for credentials pi-ai itself writes: logins, and the refreshes it runs under its own lock. */
  credentials: CredentialStore
  /** Ambient lookups a provider performs while resolving its own auth. */
  authContext: AuthContext
}

/** Copy profile stream knobs into pi-ai's common option vocabulary. */
function profileOptions(
  profile: ResolvedPiAiProviderProfile,
  reasoning: ModelThinkingLevel | undefined,
  apiKey: string | undefined,
): SimpleStreamOptions {
  const enabledReasoning: ThinkingLevel | undefined = reasoning === 'off' ? undefined : reasoning
  return {
    ...apiKey === undefined ? {} : { apiKey },
    ...enabledReasoning === undefined ? {} : { reasoning: enabledReasoning },
    ...profile.thinkingBudgets === undefined ? {} : { thinkingBudgets: profile.thinkingBudgets },
    ...profile.cacheRetention === undefined ? {} : { cacheRetention: profile.cacheRetention },
    ...profile.transport === undefined ? {} : { transport: profile.transport },
    ...profile.timeoutMs === undefined ? {} : { timeoutMs: profile.timeoutMs },
    ...profile.websocketConnectTimeoutMs === undefined ? {} : { websocketConnectTimeoutMs: profile.websocketConnectTimeoutMs },
    // The agent recovery layer owns visible attempts; one adapter call is one SDK attempt.
    maxRetries: 0,
  }
}

/**
 * The profile default this exact model can actually take, for DESCRIBING it.
 * A configured level the model does not support yields none rather than
 * throwing: `resolveModel` builds the model catalog, and a catalog that fails
 * takes its whole provider out of every picker — so one mis-set profile field
 * would hide every model on the route, including the ones that support the
 * level. The request path still refuses, which is where a bad configuration
 * belongs: describing what a model can do must not fail because a deployment
 * asked it for something it cannot.
 * @param model - the resolved model descriptor.
 * @param effort - the profile's configured level, if any.
 * @returns the level when this model supports it, otherwise undefined.
 */
function describableReasoningLevel(
  model: Model<Api>,
  effort: ReasoningEffortIdType | ModelThinkingLevel | undefined,
): ModelThinkingLevel | undefined {
  if (effort === undefined) return undefined
  return getSupportedThinkingLevels(model).some(level => level === effort)
    ? effort as ModelThinkingLevel
    : undefined
}

/** Validate an explicit Harness/profile effort without invoking pi-ai's clamp. */
function resolveReasoningLevel(
  model: Model<Api>,
  effort: ReasoningEffortIdType | ModelThinkingLevel | undefined,
): ModelThinkingLevel | undefined {
  if (effort === undefined) return undefined
  const supported = getSupportedThinkingLevels(model)
  if (supported.some(level => level === effort)) return effort as ModelThinkingLevel
  throw new LlmError(
    `pi-ai provider "${model.provider}" model "${model.id}" does not support reasoning effort "${effort}"`,
    'UNSUPPORTED_REASONING_EFFORT',
  )
}

/**
 * Selectable reasoning efforts for one model, or nothing at all.
 *
 * A model that carries no reasoning metadata — every hand-declared one, and
 * every catalog model pi-ai marks as non-reasoning — is reported by pi-ai as
 * supporting the single level `off`. Passing that through would offer a control
 * that cannot do what it says: `off` is translated to *omitting* the reasoning
 * option, which for such a model is byte-for-byte the same request as naming no
 * effort — so a provider whose own default is to think would keep thinking with
 * `off` selected. Omitting `reasoning` entirely is the seam's way of saying the
 * capability is unavailable, which leaves the surface offering only the
 * provider's default.
 * @param model - the resolved model descriptor.
 * @param defaultLevel - the profile's configured effort, already validated.
 * @returns the `reasoning` field, or an empty object when none can be offered.
 */
function reasoningInfo(
  model: Model<Api>,
  defaultLevel: ModelThinkingLevel | undefined,
): Pick<LlmResolvedModelInfo, 'reasoning'> | Record<string, never> {
  if (!model.reasoning) return {}
  const levels = getSupportedThinkingLevels(model)
  return {
    reasoning: {
      efforts: levels.map(level => ({
        id: ReasoningEffortId(level),
        name: `${level.charAt(0).toUpperCase()}${level.slice(1)}`,
      })),
      ...defaultLevel === undefined ? {} : { defaultEffort: ReasoningEffortId(defaultLevel) },
    },
  }
}

/**
 * Override one final provider payload with the exact Codex effort advertised
 * by app-server. pi-ai may have used a fixed internal carrier level to reach
 * this hook; that implementation detail must never leak onto the Codex wire.
 */
function withCodexReasoningEffort<T>(payload: T, effort: string): T {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return payload
  const record = payload as Record<string, unknown>
  const current = typeof record.reasoning === 'object' && record.reasoning !== null && !Array.isArray(record.reasoning)
    ? record.reasoning as Record<string, unknown>
    : {}
  return {
    ...record,
    reasoning: {
      ...current,
      effort,
    },
  } as unknown as T
}

/** Merge deployment headers while removing case-insensitive attribution collisions. */
function requestHeaders(
  provider: string,
  headers: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  const attribution = attributionHeaders()
  const reserved = new Set(Object.keys(attribution).map(name => name.toLowerCase()))
  const merged = {
    ...Object.fromEntries(Object.entries(headers ?? {}).filter(([name]) => !reserved.has(name.toLowerCase()))),
    ...attribution,
  }
  const hasResponsesAuth = Object.entries(merged).some(([name, value]) =>
    (name.toLowerCase() === 'authorization' || name.toLowerCase() === 'cf-aig-authorization')
    && value.trim().length > 0,
  )
  if (provider === CHATGPT_WEB_PROVIDER && !hasResponsesAuth) {
    merged.Authorization = CHATGPT_WEB_LOCAL_AUTHORIZATION
  }
  return merged
}

/**
 * pi-ai-backed multi-provider adapter. Each operation reads the current
 * profiles, so a configuration change reaches the next request without a
 * restart; model descriptors come from the collection those profiles built.
 */
export class PiAiAdapter extends LlmAdapter {
  private snapshot: PiAiSnapshot | undefined

  constructor(private readonly config: PiAiAdapterOptions) {
    super()
  }

  /**
   * The snapshot for the current profiles. Resolution memoizes its result, so
   * an unchanged configuration is recognized by identity; a changed one gets a
   * brand-new collection, leaving any snapshot an operation already captured
   * untouched for as long as that operation holds it.
   */
  private current(): PiAiSnapshot {
    const profiles = this.config.profiles()
    if (this.snapshot?.profiles === profiles) return this.snapshot
    const models: MutableModels = createModels(this.config.auth)
    for (const profile of profiles.values()) models.setProvider(profile.piProvider)
    this.snapshot = { profiles, models }
    return this.snapshot
  }

  /** The profile for one route within one snapshot, or the not-owned failure. */
  private profileOf(snapshot: PiAiSnapshot, provider: string): ResolvedPiAiProviderProfile {
    const profile = snapshot.profiles.get(provider)
    if (profile === undefined) {
      throw new LlmError(`pi-ai adapter does not own provider "${provider}"`, 'NO_ADAPTER')
    }
    return profile
  }

  /** The configured descriptor for one exact route/model pair within one snapshot. */
  private modelOf(snapshot: PiAiSnapshot, provider: string, model: string): Model<Api> {
    this.profileOf(snapshot, provider)
    if (provider === CODEX_PROVIDER && isForeignCodexModel(model)) {
      throw new LlmError(`Model "${model}" cannot execute with a ChatGPT Codex account. Select its actual provider in the model picker.`, 'UNKNOWN_MODEL')
    }
    const resolved = snapshot.models.getModel(provider, model)
    if (resolved === undefined) {
      throw new LlmError(`pi-ai provider "${provider}" has no configured model "${model}"`, 'UNKNOWN_MODEL')
    }
    return resolved
  }

  /**
   * Capture a snapshot that contains the requested model. Existing configured
   * models stay zero-I/O; only a miss asks the plugin for a forced live refresh.
   */
  private async snapshotForModel(provider: string, model: string): Promise<PiAiSnapshot> {
    let snapshot = this.current()
    this.profileOf(snapshot, provider)
    if (snapshot.models.getModel(provider, model) !== undefined) return snapshot
    await this.config.refreshModels?.(provider, true)
    snapshot = this.current()
    this.profileOf(snapshot, provider)
    return snapshot
  }

  override providerInfo(provider: string): LlmProviderInfo {
    // The configured name, not the route key: `displayName` exists so a
    // deployment can label a route, and a label only the configuration surface
    // reads would leave every selector showing the raw key.
    return { id: provider, name: this.current().profiles.get(provider)?.displayName ?? provider }
  }

  override providerRetryPolicy(provider: string): ResolvedRetryPolicy | undefined {
    return this.current().profiles.get(provider)?.retryPolicy
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const advertised = await this.config.refreshModels?.(provider)
    const snapshot = this.current()
    this.profileOf(snapshot, provider)
    const available = snapshot.models.getModels(provider)
    const ordered = advertised === undefined
      ? available
      : advertised.flatMap((id) => {
        const model = available.find(candidate => candidate.id === id)
        return model === undefined ? [] : [model]
      })
    return ordered.filter(model => provider !== CODEX_PROVIDER || !isForeignCodexModel(model.id)).map(model => ({
      provider,
      id: model.id,
      name: model.name,
      inputModalities: [...model.input],
    }))
  }

  override async resolveModel(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    if (provider === 'nvidia') await this.config.refreshModels?.(provider)
    const selected = this.config.preferredModel?.(provider, model, false) ?? model
    const snapshot = await this.snapshotForModel(provider, selected)
    const localModel = await this.localModelFor(snapshot, provider, selected, signal)
    return this.modelInfo(snapshot, provider, selected, undefined, localModel)
  }

  private localModelFor(
    snapshot: PiAiSnapshot,
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<PhoenixLocalModelMetadata | undefined> | undefined {
    if (provider !== 'phoenix-local' || model !== 'phoenix-local') return undefined
    return this.config.resolveLocalModel?.(this.profileOf(snapshot, provider), signal)
  }

  private modelInfo(
    snapshot: PiAiSnapshot,
    provider: string,
    model: string,
    liveReasoning = this.config.reasoningForModel?.(provider, model),
    localModel?: PhoenixLocalModelMetadata,
  ): LlmResolvedModelInfo {
    const profile = this.profileOf(snapshot, provider)
    const resolvedModel = this.modelOf(snapshot, provider, model)
    const defaultLevel = describableReasoningLevel(resolvedModel, profile.reasoning)
    // Only a cap the deployment configured is a request default; the
    // catalog's `maxTokens` sizes the model and stops there.
    const configuredMaxTokens = localModel?.outputPlanningTokens !== undefined
      ? undefined : localModel?.maxTokens ?? profile.configuredMaxTokens.get(model)
    return {
      provider,
      id: model,
      name: resolvedModel.name,
      inputModalities: [...resolvedModel.input],
      context: { contextWindow: localModel?.contextWindow ?? resolvedModel.contextWindow,
        ...(localModel?.residentContextWindow === undefined ? {} : { residentContextWindow: localModel.residentContextWindow }),
        ...(localModel?.localToolCapacity === undefined ? {} : { localToolCapacity: localModel.localToolCapacity }) },
      ...configuredMaxTokens === undefined ? {} : { defaultMaxTokens: configuredMaxTokens },
      ...liveReasoning === undefined
        ? reasoningInfo(resolvedModel, defaultLevel)
        : {
          reasoning: {
            efforts: liveReasoning.efforts.map(effort => ({ ...effort })),
            ...liveReasoning.defaultEffort === undefined ? {} : { defaultEffort: liveReasoning.defaultEffort },
          },
        },
    }
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    if (provider === 'nvidia') await this.config.refreshModels?.(provider)
    const selected = this.config.preferredModel?.(provider, model, false) ?? model
    const snapshot = await this.snapshotForModel(provider, selected)
    const liveReasoning = this.config.reasoningForModel?.(provider, selected)
    const localModel = await this.localModelFor(snapshot, provider, selected, signal)
    return {
      model: this.modelInfo(snapshot, provider, selected, liveReasoning, localModel),
      stream: options => this.streamWithSnapshot(
        carryLocalToolProjection(options, { ...options, model: selected }), snapshot, liveReasoning, false, false, localModel ?? null,
      ),
    }
  }

  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const liveReasoning = this.config.reasoningForModel?.(options.provider, options.model)
    return this.streamWithSnapshot(options, this.current(), liveReasoning)
  }

  private async * streamWithSnapshot(
    options: GenerateOptions,
    snapshot: PiAiSnapshot,
    liveReasoning: LlmModelReasoningInfo | undefined,
    recoveredSchema = false,
    recoveredModel = false,
    preparedLocalModel?: PhoenixLocalModelMetadata | null,
    recoveredLocalContext = false,
  ): AsyncIterable<StreamChunk> {
    if (options.stop !== undefined) {
      throw new LlmError('llm-pi-ai does not support GenerateOptions.stop', 'UNSUPPORTED_OPTION')
    }
    // A live NVIDIA catalog may retire a model between two turns. Redirect
    // before any provider I/O, never after producing content or tool calls.
    if (!recoveredModel) {
      let selected: string | undefined
      try {
        const needsImage = options.messages.some(message => contentHasImage(message.content))
        selected = this.config.preferredModel?.(options.provider, options.model, needsImage)
      } catch (error: unknown) {
        // Model selection runs before the stream watchdog and its error boundary.
        // Preserve ordinary conversion errors, but honor cancellation by the caller.
        if (options.signal?.aborted) {
          throw new LlmError('pi-ai request aborted by caller', 'ABORTED', { cause: error })
        }
        throw error
      }
      if (selected !== undefined && selected !== options.model) {
        yield* this.streamWithSnapshot(
          carryLocalToolProjection(options, { ...options, model: selected }),
          this.current(),
          this.config.reasoningForModel?.(options.provider, selected),
          recoveredSchema,
          true,
        )
        return
      }
    }
    // One capture per stream call, taken before any await: the profile, the
    // model descriptor, and the collection all come from the same immutable
    // snapshot, and the credential freezes with them. A configuration change
    // mid-request builds a separate snapshot, so this request finishes under
    // the one it started with and the next call picks up the new one.
    const profile = this.profileOf(snapshot, options.provider)
    const descriptor = this.modelOf(snapshot, options.provider, options.model)
    const localModelLookup = preparedLocalModel === undefined
      ? this.localModelFor(snapshot, options.provider, options.model, options.signal)
      : undefined
    let localModel = localModelLookup === undefined ? preparedLocalModel : await localModelLookup
    if (localModel == null && options.provider === 'phoenix-local' && this.config.negotiateLocalContext !== undefined) {
      localModel = await this.localModelFor(snapshot, options.provider, options.model, options.signal)
      if (localModel == null && profile.baseURL === 'http://127.0.0.1:17842/v1') {
        throw new LlmError('Phoenix Local: el Host no confirmó el contexto operativo del modelo; no se sustituirá por un límite ficticio de 4096.', 'SERVER')
      }
    }
    const model = localModel == null
      ? descriptor
      : { ...descriptor, contextWindow: localModel.contextWindow, maxTokens: localModel.maxTokens }
    const requestedReasoning = options.reasoningEffort ?? profile.reasoning
    let reasoning: ModelThinkingLevel | undefined
    let codexWireReasoningEffort: string | undefined

    if (liveReasoning !== undefined && requestedReasoning !== undefined) {
      const requested = String(requestedReasoning)
      if (!liveReasoning.efforts.some(effort => effort.id === requested)) {
        throw new LlmError(
          `pi-ai provider "${model.provider}" model "${model.id}" does not support reasoning effort "${requested}"`,
          'UNSUPPORTED_REASONING_EFFORT',
        )
      }

      // pi-ai 0.82 has a closed internal effort vocabulary. Use any supported
      // non-off level as a carrier when Codex advertises a newer name, then
      // replace the final payload with the exact app-server value below.
      const supported = getSupportedThinkingLevels(model)
      reasoning = supported.find(level => level === requested)
        ?? supported.find(level => level !== 'off')
        ?? (supported.includes('off') ? 'off' : undefined)
      if (reasoning === undefined) {
        throw new LlmError(
          `pi-ai provider "${model.provider}" model "${model.id}" has no reasoning carrier for "${requested}"`,
          'UNSUPPORTED_REASONING_EFFORT',
        )
      }
      if (options.provider === CODEX_PROVIDER) codexWireReasoningEffort = requested
    } else {
      reasoning = resolveReasoningLevel(model, requestedReasoning)
    }
    const apiKey = await this.config.resolveApiKey(options.provider, profile)
    // One credential-shape repair: pi-ai's ChatGPT Codex backend authenticates
    // only with its OAuth access JWT (`Failed to extract accountId from
    // token` otherwise), so a resolved platform key serves the same model id
    // over the standard OpenAI Responses protocol instead of dying inside wire
    // code. An explicitly configured route endpoint stays honored.
    const platformKeyFallback = apiKey !== undefined
      && !isChatGptAccessJwt(apiKey)
      && model.api === 'openai-codex-responses'
    // The other half of the same repair: a credential that has the JWT shape
    // but no ChatGPT account claim passes the fallback check above and still
    // dies inside pi-ai's wire before any request (`Failed to extract
    // accountId from token`). Failing here says what the route needs instead.
    if (!platformKeyFallback && apiKey !== undefined
      && model.api === 'openai-codex-responses'
      && !isChatGptAccountJwt(apiKey)) {
      throw new LlmError(
        `pi-ai: provider "${options.provider}" needs a ChatGPT Codex sign-in — the Codex backend derives`
        + ' the account from the token\'s chatgpt_account_id claim and this credential has none.'
        + ' Sign in on the OpenAI Codex card (Models page); a platform sk-… key serves these models'
        + ' through the OpenAI Responses protocol only when it is stored as that card\'s API key',
        'AUTH',
      )
    }
    const providerWireModel = options.provider === 'deepseek' && model.id === 'deepseek-v4.1-flash'
      ? { ...model, id: 'deepseek-flash' }
      : model
    const wireModel = platformKeyFallback
      ? codexPlatformFallbackModel(model, profile.baseURL)
      : providerWireModel

    const consumer = new AbortController()
    const upstream = options.signal === undefined
      ? consumer.signal
      : AbortSignal.any([options.signal, consumer.signal])
    const streamIdleTimeoutMs = profile.streamIdleTimeoutMs
    using watchdog = idleWatchdog(upstream, streamIdleTimeoutMs, 'LLM_STREAM_IDLE_TIMEOUT')
    let emittedChunk = false

    try {
      const localCompletions = options.provider === 'phoenix-local' && wireModel.api === 'openai-completions'
      const adaptiveOutput = localCompletions && localModel?.outputPlanningTokens !== undefined && options.maxTokens === undefined
      let desiredMaxOutput = localCompletions
        ? Math.min(options.maxTokens ?? localModel?.outputPlanningTokens ?? model.maxTokens, model.maxTokens)
        : options.maxTokens ?? model.maxTokens
      let fitted = localCompletions
        ? fitPhoenixLocalTextTurn(options, model.contextWindow, desiredMaxOutput, localModel?.promptTokensPerChar)
        : fitGenerateOptionsToContext(options, model.contextWindow, desiredMaxOutput)
      if (options.provider === 'phoenix-local' && process.env.PHOENIX_TOKEN_AUDIT === '1') {
        // The agent-loop INPUT audit measures the assembled request BEFORE the
        // local context fitter. This counterpoint explains what is retained.
        // Never log actual messages, instructions, schemas or credentials.
        console.info('[PHOENIX LOCAL CONTEXT FIT] ' + JSON.stringify({
          provider: options.provider,
          model: options.model,
          modelContextTokens: model.contextWindow,
          requestedOutputTokens: desiredMaxOutput,
          promptTokensPerChar: localModel?.promptTokensPerChar ?? 1 / 3.5,
          initialSystemChars: options.system?.length ?? 0,
          fittedSystemChars: fitted.options.system?.length ?? 0,
          initialMessageCount: options.messages.length,
          fittedMessageCount: fitted.options.messages.length,
          initialToolCount: options.tools?.length ?? 0,
          fittedToolCount: fitted.options.tools?.length ?? 0,
          estimatedInputTokens: fitted.estimatedTokens,
          safeInputBudgetTokens: fitted.inputBudgetTokens,
          compacted: fitted.compacted,
          textOnlyFallback: fitted.options.system !== options.system,
        }))
      }
      let localNegotiation: PhoenixLocalModelMetadata['contextNegotiation']
      const canNegotiate = localCompletions && localModel != null && this.config.negotiateLocalContext !== undefined
      // A representative benchmark is a quality hint, not a hard per-turn
      // requirement. Reserve the actual output budget used on the wire.
      const workingOutput = localCompletions
        ? resolvePhoenixLocalMaxOutput(model.contextWindow, desiredMaxOutput) : desiredMaxOutput
      const estimatedMinimum = localCompletions
        ? minimumPhoenixLocalWorkingContext(fitted.estimatedTokens, workingOutput) : undefined
      let workingMinimum = estimatedMinimum === undefined ? undefined
        : fitted.estimatedTokens <= fitted.inputBudgetTokens
          ? Math.min(estimatedMinimum, model.contextWindow) : estimatedMinimum
      if (localCompletions && !recoveredLocalContext && localModel != null && this.config.negotiateLocalContext !== undefined) {
        const ceiling = localModel.recoveryContextWindow ?? 65_536
        // Capacity calibration owns the preferred 64K floor. A fitting,
        // intact turn must not synchronously reload a warm runner just to
        // probe that preference. Keep its complete cognitive prefix and let
        // the host reuse the native prompt cache. Negotiate only if the actual
        // request needs more space, fitting projected part of the context,
        // or the Host has not verified enough resident capacity for a cold load.
        const originalInput = measurePhoenixLocalTextTurn(options, model.contextWindow, workingOutput, localModel.promptTokensPerChar).estimatedTokens
        const fullMinimum = minimumPhoenixLocalWorkingContext(originalInput, workingOutput, ceiling)
        const required = fitted.compacted && fullMinimum !== undefined && fullMinimum > model.contextWindow
          ? fullMinimum
          : workingMinimum !== undefined && workingMinimum <= ceiling
            && (workingMinimum > model.contextWindow
              || (localModel.recoveryContextWindow !== undefined && (localModel.residentContextWindow ?? 0) < workingMinimum))
            ? workingMinimum : undefined
        let negotiated = required === undefined ? undefined
          : await this.config.negotiateLocalContext(profile, localModel.selectedModelId, required, options.signal)
        options.signal?.throwIfAborted()
        // If full admission failed, try the smaller viable request once.
        // A cold allocation still needs verified residency.
        if (required !== undefined && workingMinimum !== undefined && workingMinimum < required
          && (workingMinimum > model.contextWindow
            || (localModel.recoveryContextWindow !== undefined && (localModel.residentContextWindow ?? 0) < workingMinimum))
          && (negotiated?.selectedModelId !== localModel.selectedModelId
            || negotiated.contextWindow < workingMinimum
            || negotiated.contextNegotiation?.status === 'blocked')) {
          const fallback = await this.config.negotiateLocalContext(profile, localModel.selectedModelId, workingMinimum, options.signal)
          if (fallback?.selectedModelId === localModel.selectedModelId) negotiated = fallback
        }
        options.signal?.throwIfAborted()
        if (negotiated?.selectedModelId === localModel.selectedModelId) localNegotiation = negotiated.contextNegotiation
        if (negotiated?.selectedModelId === localModel.selectedModelId) {
          if (negotiated.contextWindow > model.contextWindow
            || (negotiated.residentContextWindow !== undefined && negotiated.contextWindow < model.contextWindow)) {
            yield* this.streamWithSnapshot(options, snapshot, liveReasoning, recoveredSchema, recoveredModel, negotiated, true)
            return
          }
          // Residency can become verified without changing the 4K estimate.
          localModel = negotiated
        }
      }
      // A blocked optional expansion must not starve an otherwise fitting
      // local turn. If the exact model is still usable, trade reply headroom
      // for input before rejecting the request, without replacing its policy.
      if (localCompletions && fitted.estimatedTokens > fitted.inputBudgetTokens
        && localNegotiation?.reason !== 'context-recovery-memory-pressure') {
        for (const cap of [256, 128]) {
          if (cap >= desiredMaxOutput) continue
          const candidate = fitPhoenixLocalTextTurn(options, model.contextWindow, cap, localModel?.promptTokensPerChar)
          if (candidate.estimatedTokens > candidate.inputBudgetTokens) continue
          fitted = candidate
          desiredMaxOutput = cap
          workingMinimum = Math.min(model.contextWindow,
            minimumPhoenixLocalWorkingContext(candidate.estimatedTokens, cap) ?? model.contextWindow)
          break
        }
      }
      if (localCompletions && localNegotiation?.reason === 'context-recovery-memory-pressure') {
        const freeGiB = (localNegotiation.freeRamBytes / 1024 ** 3).toFixed(2)
        throw new LlmError('Phoenix Local: memoria insuficiente para cargar o ampliar el modelo seleccionado de forma segura. '
          + 'RAM libre: ' + freeGiB + ' GiB. Libera memoria o selecciona un modelo local más pequeño. '
          + 'No se cambió de modelo ni se redujo el objetivo lógico de 65.536 tokens.', 'LOCAL_MEMORY_PRESSURE')
      }
      // Cloud token estimates are advisory, not a provider rejection.
      // Retain request fitting and the actual provider's context error/recovery
      // path; never reject a cloud request solely on this character heuristic.
      if (options.provider === 'phoenix-local' && (fitted.estimatedTokens > fitted.inputBudgetTokens
        || (canNegotiate && workingMinimum !== undefined && workingMinimum > model.contextWindow))) {
        // Report aggregate request sizes only: useful for diagnosing residual
        // harness bloat without logging private instructions or tool contents.
        const projectedTokens = (request: GenerateOptions): number =>
          Math.ceil(estimateGenerateOptionsTokens(request) * 4 * (localModel?.promptTokensPerChar ?? 1 / 3.5))
        const negotiationDetail = localNegotiation?.status === 'blocked'
          ? ` Ampliación a ${localNegotiation.requested} rechazada por el Host: ${localNegotiation.reason}.`
            + ` RAM libre: ${(localNegotiation.freeRamBytes / 1024 ** 3).toFixed(2)} GiB.`
            + (localNegotiation.detail === undefined ? '' : ` ${localNegotiation.detail}`)
          : ''
        const localDetails = ` Desglose estimado: instrucciones ${projectedTokens({ ...fitted.options, messages: [], tools: [] })}`
          + `, mensajes/contexto ${projectedTokens({ ...fitted.options, system: '', tools: [] })}`
          + `, esquemas de herramientas ${projectedTokens({ ...fitted.options, system: '', messages: [] })}`
          + ' tokens. No se ha cambiado de modelo ni eliminado el acceso autorizado a herramientas.' + negotiationDetail
        throw new LlmError(
          `Phoenix Local: la solicitud requiere aproximadamente ${fitted.estimatedTokens} tokens de entrada. `
            + `Phoenix dispone de ${fitted.inputBudgetTokens} tokens de entrada para este turno (ventana operativa de ${model.contextWindow}). `
            + ` Mínimo operativo estimado para este turno: ${workingMinimum ?? 'no calculable'} tokens.` + localDetails,
          CONTEXT_WINDOW_EXCEEDED_CODE,
        )
      }
      // Under physical pressure, recover old completed textual exchanges using
      // the Host's encrypted disk-backed paging route. Never send trusted
      // system policy, active tool cycles or private data to another provider.
      if (localCompletions && localModel?.virtualHistorySupported === true
        && profile.baseURL === 'http://127.0.0.1:17842/v1'
        && (localModel.residentContextWindow ?? 0) >= model.contextWindow && fitted.compacted) {
        const exactModel = localModel.selectedModelId
        try {
          fitted = await recoverPhoenixLocalVirtualHistory(options, fitted, model.contextWindow, desiredMaxOutput,
            exactModel, async (document, question) => {
              const response = await fetch('http://127.0.0.1:17842/v1/phoenix-local/virtual-context', {
                method: 'POST', redirect: 'error',
                signal: AbortSignal.any([watchdog.signal, AbortSignal.timeout(600_000)]),
                headers: { authorization: 'Bearer phoenix-local', 'content-type': 'application/json',
                  'x-phoenix-local-model-id': exactModel, 'x-phoenix-local-ephemeral-history': '1' },
                body: JSON.stringify({ document, question }),
              })
              if (!response.ok) { await response.body?.cancel(); return undefined }
              return await response.json() as unknown
            }, localModel.promptTokensPerChar)
        } catch (error) {
          watchdog.signal.throwIfAborted()
          // A failed auxiliary read must not discard an otherwise valid turn.
          // No partial or unverified evidence is passed to the model.
          if (process.env.PHOENIX_TOKEN_AUDIT === '1') console.info('[PHOENIX LOCAL HISTORY] recovery not verified')
        }
      }
      const requiresFunctionSchemaProjection = requiresObjectRootFunctionSchemas(options.provider, model.api)
      const requiresMondayMembrane = requiresMondayCodexMembrane(options.provider, model.api)
      const projectedOptions = requiresFunctionSchemaProjection
        ? normalizeCodexToolSchemas(scopeCodexToolsForPaint(fitted.options))
        : fitted.options
      const requestOptions = requiresMondayMembrane
        ? applyMondayCodexMembrane(projectedOptions)
        : projectedOptions
      const containsImage = requestOptions.messages.some(message => contentHasImage(message.content))
      const containsFile = requestOptions.messages.some(message => contentHasFile(message.content))
      if (containsImage && !model.input.includes('image')) {
        throw new LlmError(`pi-ai model "${model.id}" does not support image input`, 'UNSUPPORTED_CONTENT')
      }
      const attachments = containsImage || containsFile ? this.config.resolveAttachments?.() : undefined
      if ((containsImage || containsFile) && attachments === undefined) {
        throw new LlmError('pi-ai attachment input requires the durable attachment service', 'UNSUPPORTED_CONTENT')
      }
      const onReplayDegrade = (reason: string): void => {
        this.config.onReplayDegrade?.({ provider: options.provider, model: options.model, reason })
      }
      const context = attachments === undefined
        ? toPiContext(requestOptions, undefined, onReplayDegrade)
        : await toPiContext({ ...requestOptions, signal: watchdog.signal }, attachments, onReplayDegrade, profile.maxRequestImageBytes, {
          maxPixels: profile.requestImagePixelBudget,
          maxBytes: profile.requestImageMaxBytes,
        }, profile.maxInlineFileBytes)
      // Defense before pi-ai performs any provider-side validation or tool
      // transformation. onPayload below remains the final wire defense.
      const providerContext = requiresFunctionSchemaProjection
        ? normalizeOpenAiFunctionToolPayload(context, requiresMondayMembrane) as typeof context
        : context
      if (options.provider === 'phoenix-local') {
        recordLocalOfferedTools(options, providerContext.tools?.map(tool => tool.name) ?? [])
      }
      const auditLocalWire = options.provider === 'phoenix-local' && process.env.PHOENIX_TOKEN_AUDIT_CONSOLE === '1'
      // Codex /fast selects a serving tier, not a model or reasoning level.
      const codexFast = options.provider === CODEX_PROVIDER && options.serviceTier === 'fast'
      const providerOwnsOutput = usesProviderOutputBudget(options.provider, wireModel.api, wireModel.baseUrl, options.maxTokens)
      const needsPayloadProjection = requiresFunctionSchemaProjection || codexWireReasoningEffort !== undefined
        || auditLocalWire || codexFast || providerOwnsOutput
      const streamOptions: SimpleStreamOptions = {
        ...profileOptions(profile, reasoning, apiKey),
        ...needsPayloadProjection
          ? {
            onPayload: (payload) => {
              const projected = requiresFunctionSchemaProjection
                ? normalizeOpenAiFunctionToolPayload(payload, requiresMondayMembrane)
                : payload
              const wire = codexWireReasoningEffort === undefined
                ? projected
                : withCodexReasoningEffort(projected, codexWireReasoningEffort)
              const accelerated = codexFast && typeof wire === 'object' && wire !== null && !Array.isArray(wire)
                ? { ...wire, service_tier: 'priority' }
                : wire
              if (auditLocalWire) {
                // Only token counts, never the actual prompt, response or tool schemas.
                const fields = accelerated as Record<string, unknown>
                console.info('[PHOENIX LOCAL WIRE BUDGET] ' + JSON.stringify({
                  provider: options.provider,
                  model: options.model,
                  modelContextTokens: model.contextWindow,
                  modelMaxTokens: model.maxTokens,
                  requestedMaxTokens: options.maxTokens ?? model.maxTokens,
                  effectiveMaxTokens: fields['max_tokens'] ?? fields['max_completion_tokens'] ?? null,
                  estimatedInputTokens: fitted.estimatedTokens,
                  inputBudgetTokens: fitted.inputBudgetTokens,
                  compacted: fitted.compacted,
                }))
              }
              return providerOwnsOutput ? omitSyntheticOutputBudget(accelerated) : accelerated
            },
          }
          : {},
        ...options.temperature === undefined ? {} : { temperature: options.temperature },
        ...localCompletions
          ? { maxTokens: resolvePhoenixLocalMaxOutput(model.contextWindow, desiredMaxOutput) }
          : options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens },
        ...options.sessionId === undefined ? {} : { sessionId: String(options.sessionId) },
        signal: watchdog.signal,
        // Profile headers are deployment-owned; attribution names are
        // Harness-owned and therefore win collisions.
        headers: {
          ...requestHeaders(profile.provider, profile.headers),
          ...localModel == null ? {} : { 'x-phoenix-local-model-id': localModel.selectedModelId },
          ...(adaptiveOutput ? { 'x-phoenix-local-adaptive-output': '1' } : {}),
          ...(localCompletions && workingMinimum !== undefined && workingMinimum <= model.contextWindow
            ? { 'x-phoenix-local-required-context': String(workingMinimum) } : {}),
          // Only Phoenix Local gets one native Ollama length continuation.
          // Keep explicit short caps (e.g. 64 tokens) authoritative; agent
          // defaults at model capability are eligible too.
          ...options.provider === 'phoenix-local'
            && (options.maxTokens === undefined || options.maxTokens >= model.maxTokens)
            ? { 'x-phoenix-local-auto-continue': '1' } : {},
        },
      }
      // Phoenix has already reserved context using the actual local model window.
      // The simple API applies an additional fixed 4096-token reserve.
      const events = localCompletions
        ? openAICompletionsApi().stream(wireModel, providerContext, streamOptions)
        : platformKeyFallback
          // The collection dispatches Codex routes to the Codex wire, so
          // platform credentials use the Responses implementation directly.
          ? openAIResponsesApi().streamSimple(wireModel, providerContext, streamOptions)
          : snapshot.models.streamSimple(wireModel, providerContext, streamOptions)
      const iterator = toStreamChunks(
        requiresFunctionSchemaProjection ? surfaceRejectedCodexSchemaEvent(events) : events,
        model.contextWindow,
        desiredMaxOutput,
        options.provider === 'openrouter' || options.provider === 'phoenix-local',
        isNonCodexRecoveryModel(options.provider, options.model),
      )[Symbol.asyncIterator]()
      let exhausted = false
      let pendingUsage: StreamChunk | undefined
      try {
        while (true) {
          const result = await watchdog.next(iterator)
          const timeout = timeoutOf(watchdog.signal, 'LLM_STREAM_IDLE_TIMEOUT')
          if (timeout !== undefined) throw timeout
          if (result.done) {
            exhausted = true
            if (pendingUsage !== undefined) yield pendingUsage
            return
          }
          // pi-ai sends usage immediately before terminal finish. Hold only
          // this metadata while inspecting a 410 so a recovered turn cannot
          // emit duplicate token usage or a stale error finish.
          if (result.value.type === 'usage') {
            pendingUsage = result.value
            continue
          }
          if (!emittedChunk && !recoveredModel
            && result.value.type === 'finish'
            && result.value.reason.kind === 'error'
            && result.value.reason.failure.code === 'MODEL_UNAVAILABLE') {
            const needsImage = options.messages.some(message => contentHasImage(message.content))
            const replacement = await this.config.onModelUnavailable?.(
              options.provider, options.model, needsImage,
            )
            if (replacement !== undefined && replacement !== options.model) {
              yield* this.streamWithSnapshot(
                carryLocalToolProjection(options, { ...options, model: replacement }),
                this.current(),
                this.config.reasoningForModel?.(options.provider, replacement),
                recoveredSchema,
                true,
              )
              return
            }
          }
          if (pendingUsage !== undefined) {
            emittedChunk = true
            yield pendingUsage
            pendingUsage = undefined
          }
          emittedChunk = true
          yield result.value
        }
      } finally {
        if (!exhausted) {
          consumer.abort('pi-ai stream consumer stopped')
          try {
            await iterator.return(undefined)
          } catch (_abortedSdkTeardown) {
            // The stable signal already owns SDK termination; return-time abort cannot add an outcome.
          }
        }
      }
    } catch (error: unknown) {
      if (timeoutOf(watchdog.signal, 'LLM_STREAM_IDLE_TIMEOUT') !== undefined) {
        throw new LlmError(`pi-ai stream idle timeout after ${streamIdleTimeoutMs}ms`, 'TIMEOUT', { cause: error })
      }
      if (options.signal?.aborted) {
        throw new LlmError('pi-ai request aborted by caller', 'ABORTED', { cause: error })
      }
      if (error instanceof LlmError && error.code === 'LOCAL_MEMORY_PRESSURE') throw error
      const detail = errorChain(error)
      // Some SDKs throw transport errors instead of emitting terminal error
      // events. Treat a bare NVIDIA 410 the same way: one safe replacement
      // attempt before any streamed content, never an unbounded retry.
      if (!emittedChunk && !recoveredModel && /\b410\b/u.test(detail)) {
        const needsImage = options.messages.some(message => contentHasImage(message.content))
        const replacement = await this.config.onModelUnavailable?.(
          options.provider, options.model, needsImage,
        )
        if (replacement !== undefined && replacement !== options.model) {
          yield* this.streamWithSnapshot(
            carryLocalToolProjection(options, { ...options, model: replacement }),
            this.current(),
            this.config.reasoningForModel?.(options.provider, replacement),
            recoveredSchema,
            true,
          )
          return
        }
      }
      // Codex can reject one broken *tool definition* before generating any
      // response, even after normalization (e.g. a deferred MCP catalog). That
      // is not a failed social campaign action. Quarantine only its exact
      // function name and make at most one fresh model attempt. Once streaming
      // has begun, never silently replay a potentially side-effecting turn.
      if (!emittedChunk && !recoveredSchema
        && requiresObjectRootFunctionSchemas(options.provider, model.api)) {
        const recovered = recoverRejectedCodexFunctionSchema(options, detail)
        if (recovered !== undefined) {
          yield* this.streamWithSnapshot(recovered, snapshot, liveReasoning, true)
          return
        }
      }
      // pi-ai transports several OpenAI-compatible providers (including the
      // Phoenix Local loopback). Normalize their provider-specific context
      // overflow wording so compaction-basic can repair the durable surface
      // and retry instead of exposing a raw HTTP 400 to the user.
      if (isContextWindowExceededError(detail)) {
        throw new LlmError(detail, CONTEXT_WINDOW_EXCEEDED_CODE, { cause: error })
      }
      // Defensive twin of the pre-flight above: a credential that reaches
      // pi-ai's own resolution and still lacks the account claim dies there
      // with an opaque wire error; translate it once, at the seam.
      if (detail.includes('Failed to extract accountId from token')) {
        throw new LlmError(
          `pi-ai: provider "${options.provider}" needs a ChatGPT Codex sign-in — its backend could not`
          + ' find a ChatGPT account in the credential that reached it. Sign in on the OpenAI Codex'
          + ' card (Models page) and retry',
          'AUTH',
          { cause: error },
        )
      }
      throw error
    } finally {
      consumer.abort('pi-ai stream consumer stopped')
    }
  }
}
