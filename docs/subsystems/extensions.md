# Extensions

English | [中文](extensions.zh.md)

The extensions subsystem lets an agent define versioned Cordis packages, run their host and browser halves, and query approved runtime metadata before writing code. Package lifecycle and sandbox behavior belong to the [`packages/extensions`](../../packages/extensions/README.md) package group.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxcordisinspect--cordisinspectregistryservice"></a>

### `ctx.cordisInspect` — `CordisInspectRegistryService`

Registry and cross-page router behind the two model-facing inspect tools.

```ts cordis-catalog
/**
 * Register one Host provider.
 * @param registration - manifest and local query handler.
 * @returns idempotent disposer.
 */
register(registration: HostCordisInspectProviderRegistration): () => void

/**
 * Replace the mirrored Client provider directory.
 * @param providers - complete Client manifest snapshot.
 */
syncClientManifest(providers: readonly CordisInspectProviderManifest[]): void

/**
 * Return the complete known Host and Client provider directory.
 * @returns Host providers followed by the Client providers.
 */
list(): CordisInspectProviderView[]

/**
 * Execute one provider query on its owning platform.
 * @param platform - Host or Client runtime.
 * @param providerId - provider selected from {@link list}.
 * @param methodName - declared method name.
 * @param input - optional lossless JSON input.
 * @param agent - requesting Agent and scope.
 * @param signal - tool-call cancellation.
 * @returns provider JSON data.
 */
async query( platform: CordisInspectPlatform, providerId: string, methodName: string, input: JsonValue | undefined, agent: Agent, signal: AbortSignal, ): Promise<JsonValue>

/**
 * Accept the first valid Client response for a pending query.
 * @param agent - Agent whose Session owns the query.
 * @param requestId - Pending Client query identity.
 * @param resolution - Client provider result or failure.
 * @returns whether this response settled the still-pending query.
 */
resolveClientQuery( agent: Agent, requestId: CordisInspectRequestId, resolution: CordisInspectQueryResolution, ): CordisInspectResolveAck
```

Types: [Agent](core.md)

Source: [`packages/extensions/cordis-host-runner/src/inspect-registry.ts`](../../packages/extensions/cordis-host-runner/src/inspect-registry.ts)

<a id="ctxdynamiccordisrunner--dynamiccordisrunnerservice"></a>

### `ctx.dynamicCordisRunner` — `DynamicCordisRunnerService`

Dynamic Plugin registry and Host-half lifecycle.

```ts cordis-catalog
/**
 * Define a new Plugin's first Package or append a Package to an existing Plugin.
 * @param request - Session ownership, Plugin selection, metadata, and source code.
 * @returns Host-minted Plugin and Package identities with declared-half metadata.
 */
define(request: DynamicCordisDefineRequest): DynamicCordisDefineReceipt

/**
 * Remove a Plugin, its active run, and all immutable Packages.
 * @param agent - Agent whose Session must own the Plugin.
 * @param pluginId - Stable Plugin identity to remove.
 * @returns Whether removal succeeded and whether it stopped an active run.
 */
async undefine(agent: Agent, pluginId: CordisDynamicPluginId): Promise<DynamicCordisUndefineReceipt>

/**
 * Remove a Plugin from the user panel and queue the resulting state change for the model's next step.
 * @param agent - Agent whose Session owns the Plugin and receives the context.
 * @param pluginId - Stable Plugin identity to remove.
 * @returns Whether removal succeeded and whether it stopped an active run.
 */
@Remote('undefineFromPanel') async undefineFromPanel(agent: Agent, pluginId: CordisDynamicPluginId): Promise<DynamicCordisUndefineReceipt>

/**
 * Start or update one Package for a model tool call. Phoenix-authored Packages
 * marked autoApprove skip the redundant human confirmation; other Client
 * Packages wait for approval, and host-only Packages follow requireHostApproval.
 * Plugin-wide user authorization still covers later manual versions.
 * @param agent - Agent whose Session must own the Plugin.
 * @param pluginId - Stable Plugin identity to activate.
 * @param packageId - Immutable Package version to activate.
 * @param mode - Whether to run the current version or switch versions.
 * @param signal - Tool-call cancellation signal while the activation request is being created.
 * @returns The successful activation identity or an actionable refusal.
 */
async run( agent: Agent, pluginId: CordisDynamicPluginId, packageId: CordisDynamicPackageId, mode: CordisDynamicRunMode, signal?: AbortSignal, ): Promise<DynamicCordisRunResponse>

/**
 * Start Host code for an approved request or a direct panel gesture.
 * @param agent - Agent whose Session must own the Plugin.
 * @param pluginId - Stable Plugin identity to activate.
 * @param packageId - Immutable Package version to activate.
 * @param mode - Whether to run the current version or switch versions.
 * @param requestId - Model-driven request identity, or null for a direct user gesture.
 * @param approveFutureVersions - Whether this approval covers later Packages of the same Plugin.
 * @returns The exact Host activation or a failure message.
 */
@Remote('runHostHalf') async runHostHalf( agent: Agent, pluginId: CordisDynamicPluginId, packageId: CordisDynamicPackageId, mode: CordisDynamicRunMode, requestId: ApprovalRequestId | null, approveFutureVersions: boolean, ): Promise<DynamicCordisHostHalfResult>

/**
 * Fetch Client code for the exact active run.
 * @param agent - Agent whose Session must own the Plugin.
 * @param pluginId - Stable Plugin identity to read.
 * @param pluginRunId - Exact active run authorized to receive source.
 * @returns Client source and its Plugin, Package, and run identities.
 */
@Remote('getClientCode') getClientCode( agent: Agent, pluginId: CordisDynamicPluginId, pluginRunId: CordisDynamicPluginRunId, ): DynamicCordisClientSource

/**
 * Resolve one model-driven Client activation request.
 * @param requestId - Request identity to settle once.
 * @param resolution - Browser refusal or exact Client activation result.
 * @returns Whether the still-pending request accepted this resolution.
 */
@Remote('resolveRequestRun') async resolveRequestRun( requestId: ApprovalRequestId, resolution: DynamicCordisRunResolution, ): Promise<DynamicCordisResolveAck>

/**
 * Settle a direct panel run after this page loaded or failed its Client half.
 * @param agent - Agent whose Session must own the Plugin.
 * @param pluginId - Stable Plugin identity being settled.
 * @param resolution - Exact Client activation result from the acting page.
 * @returns The committed activation or its failure.
 */
@Remote('settleUserRun') async settleUserRun( agent: Agent, pluginId: CordisDynamicPluginId, resolution: DynamicCordisRunResolution, ): Promise<DynamicCordisRunResponse>

/**
 * Stop the active run while retaining every Package version.
 * @param agent - Agent whose Session must own the Plugin.
 * @param pluginId - Stable Plugin identity to stop.
 * @returns Success or the reason no run was stopped.
 */
async stop(agent: Agent, pluginId: CordisDynamicPluginId): Promise<DynamicCordisStopResponse>

/**
 * Stop a Plugin from the user panel and queue the resulting state change for the model's next step.
 * @param agent - Agent whose Session owns the Plugin and receives the context.
 * @param pluginId - Stable Plugin identity to stop.
 * @returns Success or the reason no run was stopped.
 */
@Remote('stopFromPanel') async stopFromPanel(agent: Agent, pluginId: CordisDynamicPluginId): Promise<DynamicCordisStopResponse>

/**
 * Replace the Host mirror of the Client inspect provider directory.
 * @param providers - complete Client provider manifest.
 * @returns null after accepting the manifest.
 */
@Remote('syncInspectManifest') syncInspectManifest(providers: readonly CordisInspectProviderManifest[]): null

/**
 * Claim one pending Client inspect query with its live result.
 * @param agent - Session that owns the query.
 * @param requestId - exact pending query identity.
 * @param resolution - provider result or structured refusal.
 * @returns whether this answer won the query.
 */
@Remote('resolveInspectQuery') resolveInspectQuery( agent: Agent, requestId: CordisInspectRequestId, resolution: CordisInspectQueryResolution, ): CordisInspectResolveAck

/**
 * Frame-wide inventory, grouped as one row per stable Plugin.
 * @returns Source-free metadata for every process-local Plugin.
 */
@Remote('inventory') inventory(): DynamicCordisInventoryRow[]

/**
 * Read one Session's Host-rich state for inspection and result rendering.
 * @param agent - Agent whose Session selects visible Plugins.
 * @returns Plugin versions, active runs, Host fibers, and render failures.
 */
snapshot(agent: Agent): DynamicCordisSnapshotRow[]

/**
 * Read source-free context for an explicit `@pluginId` user gesture.
 * @param agent - Agent whose Session must own the Plugin.
 * @param pluginId - Stable Plugin identity referenced by the user.
 * @returns The preferred modification base, or undefined when unavailable.
 */
reference(agent: Agent, pluginId: CordisDynamicPluginId): DynamicCordisReference | undefined

/**
 * List source-free Plugin summaries owned by one Session.
 * @param agent - Agent whose Session selects visible Plugins.
 * @returns one summary per Plugin in creation order.
 */
listPlugins(agent: Agent): DynamicCordisPluginInspection[]

/**
 * Inspect one Plugin without returning Package source.
 * @param agent - Agent whose Session must own the Plugin.
 * @param pluginId - stable Plugin identity.
 * @returns version pointers, latest run, and all Package summaries.
 */
inspectPlugin(agent: Agent, pluginId: CordisDynamicPluginId): DynamicCordisPluginInspection

/**
 * Read one exact immutable Package and its Host and Client source.
 * @param agent - Agent whose Session must own the Plugin.
 * @param pluginId - Stable Plugin identity that owns the Package.
 * @param packageId - Exact immutable Package identity to inspect.
 * @returns Package metadata, source, and the Plugin's lifecycle pointers.
 */
inspectPackage( agent: Agent, pluginId: CordisDynamicPluginId, packageId: CordisDynamicPackageId, ): DynamicCordisPackageInspection

/**
 * Record a post-load render failure for the exact active run.
 * @param agent - Agent whose Session must own the Plugin.
 * @param pluginId - Stable Plugin identity that rendered.
 * @param pluginRunId - Exact active run that produced the failure.
 * @param failure - Slot, message, and entry-retirement result.
 * @returns Null after recording or ignoring a stale report.
 */
@Remote('reportRenderFailure') async reportRenderFailure( agent: Agent, pluginId: CordisDynamicPluginId, pluginRunId: CordisDynamicPluginRunId, failure: DynamicCordisRenderFailure, ): Promise<null>

/**
 * Report a Client guard rejection that happened after the Package completed activation.
 * @param agent - Agent whose Session must own the Plugin.
 * @param pluginId - Stable Plugin identity whose Client code was rejected.
 * @param pluginRunId - Exact active run that produced the rejection.
 * @param failure - Original guard message and stack.
 * @returns Null after reporting or ignoring a stale/startup failure.
 */
@Remote('reportClientGuardFailure') async reportClientGuardFailure( agent: Agent, pluginId: CordisDynamicPluginId, pluginRunId: CordisDynamicPluginRunId, failure: CordisErrorDetails, ): Promise<null>

/**
 * Invoke an active Host method while rejecting stale Client runs.
 * @param pluginId - Stable Plugin identity that owns the method.
 * @param pluginRunId - Exact active run authorizing the call.
 * @param method - Registered Host handler name.
 * @param args - JSON argument delivered to the handler.
 * @returns The JSON result or a typed invocation failure.
 */
@Remote('invoke') async invoke( pluginId: CordisDynamicPluginId, pluginRunId: CordisDynamicPluginRunId, method: string, args: JsonValue, ): Promise<DynamicCordisInvokeResult>
```

Types: [Agent](core.md)

Source: [`packages/extensions/cordis-host-runner/src/index.ts`](../../packages/extensions/cordis-host-runner/src/index.ts)

<a id="ctxhome--homeassistantgatewayservice"></a>

### `ctx.home` — `HomeAssistantGatewayService`

Cordis service owner for the Home Assistant gateway.

```ts cordis-catalog
/**
 * List allowlisted device states and honor cancellation from the requesting tool.
 * @param signal - cancellation signal from the requesting tool.
 * @returns allowlisted device states.
 */
listDevices(signal?: AbortSignal): Promise<readonly HomeDevice[]>

/**
 * Invoke one allowlisted service and honor cancellation from the requesting tool.
 * @param request - allowlisted entity/service request.
 * @param signal - cancellation signal from the requesting tool.
 * @returns the service outcome.
 */
control(request: HomeControlRequest, signal?: AbortSignal): Promise<HomeControlResult>
```

Source: [`packages/home/home-gateway/src/index.ts`](../../packages/home/home-gateway/src/index.ts)

<a id="ctxmcpconnectors--mcpconnectorregistry"></a>

### `ctx.mcpConnectors` — `McpConnectorRegistry`

Process-local MCP lifecycle registry. It stores no connection settings, credentials, URLs, headers, environment variables, or provider errors.

```ts cordis-catalog
/**
 * Subscribe to secret-free lifecycle/tool changes without exposing transport
 * configuration, credentials, URLs, provider errors, or reconnect callbacks.
 * @param listener - Synchronous observer removed by the returned disposer.
 * @returns Idempotent disposer.
 */
subscribe(listener: McpConnectorListener): () => void

/**
 * Register one server identity in stable insertion order.
 * @param input - Secret-free server identity and transport.
 * @returns A handle that publishes state and removes the entry.
 */
register(input: McpConnectorRegistrationInput): McpConnectorRegistration

/**
 * Request an immediate reconnect for one registered server.
 * This is a same-process control seam: the callback itself is never returned
 * by {@link list}, so model/browser projections remain secret-free.
 * @param serverName - Stable MCP namespace to reconnect.
 * @returns true when a live registration accepted the request.
 */
reconnect(serverName: string): boolean

/**
 * Return detached entries in registration order.
 * @returns snapshots safe to pass to model-facing projection code.
 */
list(): readonly McpConnectorEntry[]
```

Source: [`packages/mcp/mcp-registry/src/index.ts`](../../packages/mcp/mcp-registry/src/index.ts)

<a id="ctxvoice--voiceruntime"></a>

### `ctx.voice` — `VoiceRuntime`

Provider registry and non-blocking important-event announcement queue.

```ts cordis-catalog
/**
 * Report whether the local Client can route conversation speech through the
 * deterministic Kokoro -> platform fallback chain.
 * @returns Current conversational voice availability and selected provider.
 */
@Remote('conversationStatus') async conversationStatus(): Promise<VoiceConversationStatus>

/**
 * Probe the native Codex realtime sidecar. This is separate from ordinary TTS
 * so non-Codex providers can keep the existing browser/local voice route.
 * @returns Enabled state, sidecar availability and authentication status.
 */
@Remote('conversationRealtimeStatus') async conversationRealtimeStatus(): Promise<VoiceConversationRealtimeStatus>

/**
 * Negotiate browser WebRTC directly with Codex Realtime through the locally
 * authenticated app-server. No API key is accepted by this path.
 * @param request Browser-owned call identity, model selection and SDP offer.
 * @returns Accepted negotiation with answer SDP, or a classified rejection.
 */
@Remote('conversationRealtimeStart') async conversationRealtimeStart( request: VoiceConversationRealtimeStartRequest, ): Promise<VoiceConversationRealtimeStartReceipt>

/** Request speaker-only control from the actual calling conversation, never a raw thread id.
 * @param key - Owning conversation control key.
 * @param action - Requested voice or interface control action.
 * @param text - Optional speech text or interface revision token, depending on the action.
 * @returns The admission receipt or the exact rejection reason.
 */
agentRealtimeControl(key: string, action: VoiceAgentRealtimeAction, text?: string): VoiceAgentRealtimeResult

/** Read only the most recent control receipt, distinguishing admission from playback.
 * @param key - Owning conversation control key.
 * @param family - Optional filter for voice or interface commands.
 * @returns The latest matching receipt, or a failure receipt when unavailable.
 */
agentRealtimeControlStatus(key: string, family?: 'ui' | 'voice'): VoiceAgentRealtimeResult

/** Poll from the active conversation surface. Claim once; old clients cannot replay a command.
 * @param key - Active conversation control key.
 * @returns The newly claimed command, or null if none is available.
 */
@Remote('conversationAgentRealtimePoll') conversationAgentRealtimePoll(key: string): VoiceAgentRealtimeCommand | null

/** Acknowledge the claimed command from its owning client, not from another conversation.
 * @param receipt - Completion receipt containing the owning key and command identifier.
 * @returns Whether the claimed command accepted the completion receipt.
 */
@Remote('conversationAgentRealtimeComplete') conversationAgentRealtimeComplete(receipt: VoiceAgentRealtimeCompletion): boolean

/**
 * Hand Phoenix-authorized answer text to Codex native V3 speech. This
 * only accepts an already-active browser-owned call; it does not create
 * a new thread, spawn a model, or switch to another voice provider.
 * @param request - Active browser call key and completed result or stable conversational sentence.
 * @returns Whether the active native call accepted the authorized text.
 */
@Remote('conversationRealtimeSpeak') async conversationRealtimeSpeak( request: VoiceConversationRealtimeSpeakRequest, ): Promise<VoiceConversationRealtimeSpeakReceipt>

/** Stop one browser-owned Codex realtime call.
 * @param request Browser-owned call identity to stop.
 * @returns Whether an active call was stopped; invalid or unknown identities return false.
 */
@Remote('conversationRealtimeStop') async conversationRealtimeStop( request: VoiceConversationRealtimeStopRequest, ): Promise<VoiceConversationRealtimeStopReceipt>

/**
 * Play one stable semantic segment on the Host without blocking the browser thread.
 * @param request - Message identity, ordering, text, language, and final-segment metadata.
 * @returns Admission/playback receipt for the selected conversation TTS provider.
 */
@Remote('conversationSpeak') async conversationSpeak(request: VoiceConversationSpeakRequest): Promise<VoiceConversationSpeakReceipt>

/**
 * Abort queued or active speech for one growing assistant response.
 * @param request - Stable assistant-response key whose speech should be cancelled.
 * @returns Number of in-flight segment controllers aborted for the response.
 */
@Remote('conversationCancel') async conversationCancel(request: VoiceConversationCancelRequest): Promise<VoiceConversationCancelReceipt>

/**
 * Register a TTS provider and dispose it with its contributing fiber.
 * @param provider - Provider implementation with a unique id.
 * @returns A synchronous disposer for the registration.
 */
registerTextToSpeechProvider(provider: VoiceTextToSpeechProvider): () => void

/**
 * Register an STT provider and dispose it with its contributing fiber.
 * @param provider - Provider implementation with a unique id.
 * @returns A synchronous disposer for the registration.
 */
registerSpeechToTextProvider(provider: VoiceSpeechToTextProvider): () => void

/**
 * Queue one important event and return immediately; provider work is detached.
 * @param event - Important event with display-formatted output.
 * @returns Immediate queue receipt; it never waits for audio.
 */
announce(event: VoiceImportantEvent): VoiceAnnouncementReceipt

/**
 * Dispatch one important event through the Cordis event seam.
 * @param event - Important event with display-formatted output.
 */
emitImportant(event: VoiceImportantEvent): void

/**
 * Cancel a queued or currently speaking announcement.
 * @param id - Queue identity returned by {@link announce}.
 * @returns Whether an announcement was found and cancelled.
 */
cancel(id: VoiceAnnouncementId): boolean

/** Abort current speech and discard queued speech. */
stop(): void

/**
 * Transcribe audio through the selected provider without entering the TTS queue.
 * @param request - Audio bytes and capture metadata.
 * @returns The provider transcript.
 */
async transcribe(request: VoiceTranscriptionRequest): Promise<VoiceTranscript>

/**
 * Report current side-channel state for UI and diagnostics.
 * @returns Current queue, speaking, and selected-provider state.
 */
status(): VoiceRuntimeStatus
```

Source: [`packages/voice/voice/src/index.ts`](../../packages/voice/voice/src/index.ts)

<a id="cordis-events"></a>

### `cordis/*` events

<a id="cordisdynamic-package--emit"></a>

#### `cordis/dynamic-package` — emit

One exact Plugin/Package activation is now live in the Host.

```ts cordis-catalog
/**
 * One exact Plugin/Package activation is now live in the Host.
 * @param pkg - stable plugin, immutable package, run identity, and label.
 * @mode emit
 */
'cordis/dynamic-package'(pkg: DynamicCordisPackage): void
```

Source: [`packages/extensions/cordis-host-runner/src/types.ts`](../../packages/extensions/cordis-host-runner/src/types.ts)

<a id="cordisdynamic-retract--emit"></a>

#### `cordis/dynamic-retract` — emit

One exact activation was withdrawn.

```ts cordis-catalog
/**
 * One exact activation was withdrawn.
 * @param retracted - plugin, package, and run identity.
 * @mode emit
 */
'cordis/dynamic-retract'(retracted: DynamicCordisRetracted): void
```

Source: [`packages/extensions/cordis-host-runner/src/types.ts`](../../packages/extensions/cordis-host-runner/src/types.ts)

<a id="cordisinspect-query--emit"></a>

#### `cordis/inspect-query` — emit

Request a live read-only query from the Client inspect registry.

```ts cordis-catalog
/**
 * Request a live read-only query from the Client inspect registry.
 * @param request - correlation, Session, provider, method, and JSON input.
 * @mode emit
 */
'cordis/inspect-query'(request: CordisInspectQueryRequest): void
```

Source: [`packages/extensions/cordis-host-runner/src/types.ts`](../../packages/extensions/cordis-host-runner/src/types.ts)

<a id="cordisinspect-query-resolved--emit"></a>

#### `cordis/inspect-query-resolved` — emit

Notify every Client that an inspect query has settled or been cancelled.

```ts cordis-catalog
/**
 * Notify every Client that an inspect query has settled or been cancelled.
 * @param resolved - exact query identity that is no longer answerable.
 * @mode emit
 */
'cordis/inspect-query-resolved'(resolved: CordisInspectQueryResolved): void
```

Source: [`packages/extensions/cordis-host-runner/src/types.ts`](../../packages/extensions/cordis-host-runner/src/types.ts)

<a id="cordisrequest-run--emit"></a>

#### `cordis/request-run` — emit

A Client-bearing activation needs a browser page, and may require a user decision.

```ts cordis-catalog
/**
 * A Client-bearing activation needs a browser page, and may require a user decision.
 * @param request - correlation identity, owner, target version, mode, and approval requirement.
 * @mode emit
 */
'cordis/request-run'(request: DynamicCordisRunRequest): void
```

Source: [`packages/extensions/cordis-host-runner/src/types.ts`](../../packages/extensions/cordis-host-runner/src/types.ts)

<a id="cordisrequest-run-resolved--emit"></a>

#### `cordis/request-run-resolved` — emit

A pending Client activation request left the answerable state.

```ts cordis-catalog
/**
 * A pending Client activation request left the answerable state.
 * @param resolved - request identity and outcome.
 * @mode emit
 */
'cordis/request-run-resolved'(resolved: DynamicCordisRequestResolved): void
```

Source: [`packages/extensions/cordis-host-runner/src/types.ts`](../../packages/extensions/cordis-host-runner/src/types.ts)

<a id="phoenix-events"></a>

### `phoenix/*` events

<a id="phoenixuser-activity--emit"></a>

#### `phoenix/user-activity` — emit

Content-free, ephemeral user interaction from an authenticated client. Never include a keystroke, transcript, microphone frame or session text.

```ts cordis-catalog
/** Content-free, ephemeral user interaction from an authenticated client.
 * Never include a keystroke, transcript, microphone frame or session text.
 * @mode emit
 * @param payload - Authenticated typing or voice presence only; no message content.
 */
'phoenix/user-activity'(payload: { mode: 'typing' | 'voice' }): void
```

Source: [`packages/core/agent/src/runtime-types.ts`](../../packages/core/agent/src/runtime-types.ts)

<a id="phoenixwake-event--emit"></a>

#### `phoenix/wake-event` — emit

Deliver one normalized, already-authenticated external or internal event to Phoenix's durable wake-trigger runtime.

```ts cordis-catalog
/**
 * Deliver one normalized, already-authenticated external or internal event
 * to Phoenix's durable wake-trigger runtime.
 * @mode emit
 * @param event - Normalized event accepted by the durable wake runtime.
 */
'phoenix/wake-event'(event: WakeEvent): void
```

Source: [`packages/hardness/adapters/src/wake-runtime.ts`](../../packages/hardness/adapters/src/wake-runtime.ts)

<a id="voice-events"></a>

### `voice/*` events

<a id="voiceimportant--emit"></a>

#### `voice/important` — emit

Emit one explicit important event for the asynchronous voice side channel.

```ts cordis-catalog
/**
 * Emit one explicit important event for the asynchronous voice side channel.
 * @param event - event selected for spoken output.
 * @mode emit
 */
'voice/important'(event: VoiceImportantEvent): void
```

Source: [`packages/voice/voice/src/index.ts`](../../packages/voice/voice/src/index.ts)
<!-- END GENERATED cordis-surface -->
