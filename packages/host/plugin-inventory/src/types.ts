/** Read-only Blender Lab host prerequisites; never evidence of executed tools. */
export interface BlenderLocalState {
  readonly blenderDetected: boolean
  readonly uvxDetected: boolean
  readonly addonBridgeListening: boolean
}


/** ClawHub entries are catalog metadata, never proof a third-party package is executable. */
export type ClawHubFamily = 'skill' | 'code-plugin' | 'bundle-plugin'
/** Registry listing identifying a ClawHub skill or native plugin package. */
export interface ClawHubListing {
  readonly name: string
  readonly family: ClawHubFamily
  readonly description: string
  readonly version: string
}
/** Bounded search request for one ClawHub artifact family. */
export interface ClawHubQuery {
  readonly query: string
  readonly family: ClawHubFamily
  readonly limit?: number
}
/** Explicit installation request identifying the registry artifact and its family. */
export interface ClawHubInstallRequest {
  readonly name: string
  readonly family: ClawHubFamily
}
/** Installation outcome distinguishing a local skill from a native OpenClaw package. */
export interface ClawHubInstallReceipt {
  readonly name: string
  readonly family: ClawHubFamily
  readonly status: 'installed-skill' | 'installed-in-openclaw'
  readonly detail: string
}
/** Local ClawHub CLI and OpenClaw availability with skill directory metadata. */
export interface ClawHubState {
  readonly cli: 'managed' | 'global' | 'missing'
  readonly openclaw: 'available' | 'missing'
  readonly skillsDirectory: string
  readonly pluginExecution: 'openclaw-runtime' | 'not-configured'
  /** Actual verified local CLI readiness, not just a package.json on disk. */
  readonly cliStatus: 'ready' | 'installing' | 'missing' | 'install-failed' | 'incompatible-node'
  readonly cliVersion?: string
  readonly latestCliVersion?: string
  readonly lastCheckedAt?: number
  /** Safe enum; raw npm output and credential material are never exposed. */
  readonly failureReason?: 'npm-cli-not-found' | 'registry-unreachable' | 'npm-install-or-cli-health-check-failed'
}


/** Search results from the public ClawHub registry; not installed/active tools. */
export interface ClawHubCatalogRequest {
  readonly family: ClawHubFamily
  readonly query?: string
  readonly officialOnly?: boolean
  readonly limit?: number
}
/** Registry catalog entry with display metadata. */
export interface ClawHubCatalogItem {
  readonly name: string
  readonly displayName: string
  readonly description: string
  readonly version: string
  readonly family: ClawHubFamily
  readonly official: boolean
  readonly installed: boolean
}
/** Retrieved catalog page from ClawHub for the requested artifact family. */
export interface ClawHubCatalogSnapshot {
  readonly source: 'clawhub'
  readonly family: ClawHubFamily
  readonly items: readonly ClawHubCatalogItem[]
}

/** Exact allowlisted credential names accepted by the sports Host connector. */
export type SportsApiKeyId=
  |'THE_ODDS_API_KEY'|'THEODDSAPI_API_KEY'|'THERUNDOWN_API_KEY'
  |'SPORTSGAMEODDS_API_KEY'|'PHOENIX_API_FOOTBALL_KEY'
  |'PHOENIX_API_HOCKEY_KEY'|'PHOENIX_API_NFL_KEY'
  |'PHOENIX_BALLDONTLIE_API_KEY'|'PHOENIX_BIGBALLS_API_KEY'
  |'PHOENIX_NFLMETA_KEY'|'PHOENIX_SPORTMONKS_KEY'
/** Browser-safe sports credential metadata. Never includes a secret value. */
export interface SportsApiKeyState{
  readonly id:SportsApiKeyId
  readonly name:string
  readonly signup:string
  readonly purpose:string
  readonly configured:boolean
  readonly verified:boolean
  readonly writable:boolean
  readonly source:'none'|'vault'|'environment'
  readonly status:'missing-key'|'configured-unverified'|'ready'
    |'invalid-key'|'rate-limited'|'unreachable'|'vault-unavailable'
}
/** One human-initiated secret entry, exclusively over the trusted Host Remote. */
export interface SportsApiKeySaveRequest{
  readonly id:SportsApiKeyId
  readonly apiKey:string
}
/** Only an allowlisted provider identifier crosses the deletion/probe boundary. */
export interface SportsApiKeySelectRequest{
  readonly id:SportsApiKeyId
}

/** Secret-free The Odds API v4 credential state projected to trusted clients. */
export interface OddsApiConnectorState {
  readonly configured: boolean
  readonly verified: boolean
  readonly source: 'vault' | 'environment' | 'none'
  readonly status: 'ready' | 'unconfigured' | 'invalid-key' | 'unreachable' | 'rate-limited' | 'vault-unavailable'
  readonly requestsRemaining?: number
  readonly requestsUsed?: number
  readonly lastRequestCost?: number
}

import type { Branded } from '@phoenix-ai/dsh-brand'

/** One request's bounded input and actual provider token counters. No text or session IDs. */
export interface TokenTelemetryRecord {
  readonly at: number
  readonly provider: string
  readonly model: string
  readonly reasoningEffort: string
  readonly systemChars: number
  /** Identical leading system text versus previous request to the same model; not a provider cache hit. */
  readonly reusedSystemPrefixChars?: number
  readonly schemaChars: number
  readonly historyChars: number
  readonly humanChars: number
  readonly assistantChars: number
  readonly toolResultChars: number
  readonly runtimeContextChars: number
  readonly otherHistoryChars: number
  readonly messageCount: number
  readonly toolCount: number
  readonly approximateInputTokens: number
  /** Role/content estimate; older records lack this corrected breakdown. */
  readonly modelHistoryChars?: number
  readonly modelRuntimeContextChars?: number
  readonly historyMetadataChars?: number
  readonly approximateModelInputTokens?: number
  /** Largest rendered registered instruction sections as bounded name=character-count pairs. */
  readonly largestSystemSections?: string
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
  readonly reasoningTokens?: number
  /** Turn/step and local runtime timings; absent on older records. */
  readonly turn?: number
  readonly step?: number
  readonly contextWindow?: number
  readonly residentContextWindow?: number
  readonly stepPreparationMs?: number
  readonly reusedSchemaPrefixChars?: number
  readonly reusedHistoryPrefixChars?: number
  readonly requestBuildMs?: number
  readonly firstChunkMs?: number
  readonly firstTextMs?: number
  readonly streamMs?: number
  /** Public-summary diagnostics are numeric only; no sample or model text. */
  readonly summaryFirstMs?: number
  readonly summaryObservedChunks?: number
  readonly summaryRequested?: number
  readonly summaryEmitted?: number
  readonly summaryRejected?: number
  readonly summaryCancelled?: number
  readonly summaryUnavailable?: number
  readonly summaryBlockedSamples?: number
  readonly summaryPendingAtClose?: number
  readonly streamOutcome?: 'completed' | 'error' | 'aborted'
  readonly failureCode?: string
}

/** Counters collected locally; percentages of provider quotas are not inferred. */
export interface LocalTrainingTelemetry {
  readonly at: number
  readonly state: 'running' | 'completed' | 'failed'
  readonly step: number
  readonly totalSteps: number
  readonly loss?: number
  readonly baselineLoss?: number
  readonly evalLoss?: number
  readonly peakVramMiB?: number
  readonly runId?: string
  readonly model?: string
  readonly configId?: string
  readonly backend?: 'qlora' | 'airllm' | 'fsdp'
  readonly trainableParameters?: number
  readonly trainedTokens?: number
  readonly trainedExamples?: number
  readonly evalExamples?: number
  readonly contractCases?: number
  readonly baselineContractPass?: number
  readonly candidateContractPass?: number
  readonly trainingSeconds?: number
  readonly elapsedSeconds?: number
  readonly curve?: readonly { readonly step: number; readonly loss: number }[]
}

/** Token accounting and durable memory activity snapshot; not evidence of model weight updates. */
export interface TokenTelemetrySnapshot {
  readonly enabled: boolean
  readonly records: readonly TokenTelemetryRecord[]
  /** Separate native Ollama streaming observations, not inferred request joins. */
  readonly nativeRequests?: readonly {
    readonly at: number
    readonly model: string
    readonly metrics: Readonly<Record<string, number>>
  }[]
  /** Durable memory writes, not changes to model weights or proof of quality. */
  readonly learning?: readonly {
    readonly at: number
    readonly action: 'recorded' | 'reinforced'
    readonly procedural: boolean
  }[]
  /** Latest explicitly launched local training job, if a worker has reported it. */
  readonly training?: LocalTrainingTelemetry
  /** Bounded independent job receipts; not attributed to general memory writes. */
  readonly trainingHistory?: readonly LocalTrainingTelemetry[]
}

/** Explicit Settings preference update, validated at the Host boundary. */
export interface TokenTelemetryPreference {
  readonly enabled: boolean
}


/** Stable Loader-tree identity of one configured plugin entry. */
export type PluginEntryId = Branded<'PluginEntryId'>

/** Lifecycle state of an entry's root Fiber, or null when it has no live root Fiber. */
export type PluginFiberPhase =
  | 'pending'
  | 'loading'
  | 'active'
  | 'failed'
  | 'unloading'
  | null

/** One non-group Loader entry exposed to trusted clients. */
export interface PluginInventoryEntry {
  readonly entryId: PluginEntryId
  /** Exact module specifier imported by the Loader entry. */
  readonly moduleName: string
  /** Effective Loader enablement, including disabled ancestor groups. */
  readonly enabled: boolean
  readonly fiberPhase: PluginFiberPhase
}

/** Point-in-time inventory returned by the plugin inventory Remote. */
export interface PluginInventorySnapshot {
  readonly entries: readonly PluginInventoryEntry[]
}

/** Exact existing Loader entry request from trusted Settings. */
export interface PluginEnableRequest {
  readonly entryId: PluginEntryId
  readonly enabled: boolean
}

/** Results of activating configured plugins and the pinned curated MCP pack. */
export interface PluginBulkActivationReceipt {
  readonly activated: readonly PluginEntryId[]
  readonly skipped: readonly PluginEntryId[]
  readonly failed: readonly PluginEntryId[]
  readonly curatedInstalled: number
  readonly curatedExisting: number
  readonly curatedFailed: readonly CuratedMcpConnectorId[]
}

/** Secret-free Business Engine product projection. No local paths or order identifiers. */
export interface BusinessLibraryProduct {
  readonly id: string
  readonly title: string
  readonly type: string
  readonly updatedAt: string
  readonly fileCount: number
  readonly chapterCount: number
  readonly listingCount: number
  readonly plannedChapters: number
  readonly writtenWords: number
  readonly targetWords: number | null
  readonly buildStatus: 'not-built' | 'current' | 'stale'
  readonly listingStage: 'not-prepared' | 'assets-missing' | 'review-required' | 'integrity-failed'
}
/** Bounded local business product metadata with total count and truncation indicator. */
export interface BusinessLibrarySnapshot {
  readonly totalCount: number
  readonly truncated: boolean
  readonly products: readonly BusinessLibraryProduct[]
}


/** Supported transport labels projected from Official MCP Registry metadata. */
export type McpRegistryTransport = 'stdio' | 'streamable-http' | 'sse'

/** Sanitized display icon from one registry-listed MCP server. */
export interface McpRegistryIcon {
  readonly src: string
  readonly mimeType?: 'image/png' | 'image/jpeg' | 'image/jpg' | 'image/svg+xml' | 'image/webp'
  readonly sizes?: readonly string[]
}

/** Sanitized package locator from one registry-listed MCP server. */
export interface McpRegistryPackage {
  readonly registryType: string
  readonly identifier: string
  readonly transport: McpRegistryTransport
  readonly version?: string
  readonly runtimeHint?: string
}

/**
 * Registry discovery candidate. `trust` intentionally says only that the
 * server is listed in the Official MCP Registry; it does not imply the named
 * product vendor authored the server.
 */
export interface McpRegistryCandidate {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly version: string
  readonly status: 'active' | 'deprecated' | 'deleted' | 'unknown'
  readonly trust: 'registry-listed'
  readonly icons: readonly McpRegistryIcon[]
  readonly transports: readonly McpRegistryTransport[]
  readonly packages: readonly McpRegistryPackage[]
  readonly repositoryUrl?: string
  readonly websiteUrl?: string
  readonly remoteUrl?: string
  /** A remote is listed but cannot be installed from a bare URL. */
  readonly remoteSetupRequired?: 'headers' | 'variables'
}

/** Browser/model request for an Official MCP Registry name search. */
export interface McpRegistrySearchRequest {
  readonly query: string
  readonly limit?: number
}

/** Secret-free result from the Host-owned registry proxy. */
export interface McpRegistrySearchSnapshot {
  readonly source: 'official-mcp-registry'
  readonly query: string
  readonly fetchedAt: string
  readonly stale: boolean
  readonly candidates: readonly McpRegistryCandidate[]
}


/** Secret-free runtime lifecycle for one configured MCP server. */
export interface McpConnectorRuntimeEntry {
  readonly serverName: string
  readonly transport: 'stdio' | 'streamable-http'
  readonly status: 'starting' | 'ready' | 'disconnected' | 'failed' | 'auth-required'
  readonly toolNames: readonly string[]
  // This must include every McpConnectorReasonCode published by mcp-registry;
  // a missing literal is rejected at the generated Typert Remote result boundary.
  readonly reasonCode?: 'connection-failed' | 'endpoint-not-found' | 'connection-lost' | 'authorization-required' | 'retry-exhausted'
}

/** Trusted reconstruction source for one PHOENIX-managed MCP. */
export type ManagedMcpSource =
  | { readonly kind: 'registry'; readonly name: string; readonly version?: string }
  | { readonly kind: 'curated'; readonly connectorId: string }

/** One PHOENIX-managed remote MCP persisted in the managed overlay. */
export interface ManagedMcpConnector {
  readonly entryId: string
  readonly serverName: string
  readonly url: string
  readonly source?: ManagedMcpSource
}

/** Combined MCP state used by Settings without exposing credentials or headers. */
export interface McpConnectorHubSnapshot {
  readonly runtime: readonly McpConnectorRuntimeEntry[]
  readonly managed: readonly ManagedMcpConnector[]
}

/** Explicit install request for a registry-listed MCP candidate. */
export interface McpRegistryInstallRequest {
  readonly name: string
  readonly version?: string
}

/** Exact curated connector ids accepted by the Host-owned pinned installer. */
export type CuratedMcpConnectorId =
  | 'blender'
  | 'devpost'
  | 'canva'
  | 'supabase'
  | 'heygen'
  | 'figma'
  | 'github'
  | 'meta-devtools'
  | 'meta-whatsapp-business'
  | 'meta-publishing'
  | 'x'
  | 'x-docs'
  | 'microsoft-learn'
  | 'microsoft-personal'
  | 'outlook-mail'
  | 'outlook-calendar'
  | 'microsoft-contacts'
  | 'onedrive'
  | 'microsoft-teams'
  | 'sharepoint'
  | 'social-engine'
  | 'microsoft-workiq'
  | 'microsoft-azure'
  | 'vercel'
  | 'notion'
  | 'linear'
  | 'cloudflare'
  | 'slack'
  | 'brave-search'
  | 'filesystem'
  | 'memory'
  | 'fetch'

/** Secret-free Telegram Bot API configuration state; this does not mean an inbox is running. */
export interface TelegramBotSnapshot {
  readonly configured: boolean
  readonly verified: boolean
  readonly phase: 'unconfigured' | 'verified' | 'invalid-token' | 'unreachable' | 'credentials-unavailable'
  readonly username?: string
  /** True only after a successful inbound polling request on this Host. */
  readonly inboxActive: boolean
  readonly paired: boolean
  /** A sanitized polling diagnostic, never a Telegram token or URL. */
  readonly reason?: string
}

/** Browser/model-safe request selecting one Host-curated MCP identity. */
export interface CuratedMcpInstallRequest {
  readonly connectorId: CuratedMcpConnectorId
}

/** Result of installing a safe registry-listed Streamable HTTP MCP. */
export interface McpRegistryInstallReceipt {
  readonly status: 'installed' | 'already-installed'
  readonly connector: ManagedMcpConnector
}

/** Exact PHOENIX-managed entry request; callers never provide a URL or executable. */
export interface ManagedMcpEntryRequest {
  readonly entryId: string
}

/** Result of removing one PHOENIX-managed connector. */
export interface ManagedMcpRemoveReceipt {
  readonly removed: boolean
  readonly liveUnloaded: boolean
}

/** Secret-bearing Jev setup request accepted only by the trusted Host remote. */
export interface JevMcpConfigureRequest {
  readonly apiKey: string
}

/** Secret-free Jev setup and runtime projection for Settings. */
export interface JevMcpSnapshot {
  readonly configured: boolean
  readonly credentialConfigured: boolean
  readonly status?: McpConnectorRuntimeEntry['status']
  readonly reasonCode?: McpConnectorRuntimeEntry['reasonCode']
}

/** Stable updater lifecycle states projected to trusted Web clients. */
export type PhoenixUpdateStatus =
  | 'idle'
  | 'checking'
  | 'current'
  | 'available'
  | 'preparing'
  | 'ready'
  | 'restarting'
  | 'applying'
  | 'rolling-back'
  | 'updated'
  | 'rolled-back'
  | 'paused'
  | 'error'
  | 'rollback-failed'
  | 'off'

/** Whitelisted durable progress event, without raw terminal output or secrets. */
export interface PhoenixUpdateEvent {
  readonly at: string
  readonly step: string
  readonly result: 'started' | 'ok' | 'failed' | 'info'
  readonly exitCode?: number
  /** Redacted diagnostic output from the failing process, when available. */
  readonly diagnostic?: string
}

/** One bounded, credential-redacted line emitted by a real updater child process. */
export interface PhoenixUpdateConsoleLine {
  readonly at: string
  readonly step: string
  readonly stream: 'stdout' | 'stderr'
  readonly line: string
}

/** Sanitized updater state read from the repository-owned Git directory. */
export interface PhoenixUpdateSnapshot {
  readonly status: PhoenixUpdateStatus
  readonly phase?: string
  readonly current?: string
  readonly target?: string
  readonly previous?: string
  readonly failedTarget?: string
  readonly channelPublishedAt?: string
  readonly detail?: string
  readonly at?: string
  readonly events?: readonly PhoenixUpdateEvent[]
  readonly console?: readonly PhoenixUpdateConsoleLine[]
}

/** Result of asking the live Host to restart into a prepared update. */
export interface PhoenixUpdateRestartReceipt {
  readonly accepted: boolean
  readonly status: PhoenixUpdateStatus
}

/** Result of waking the detached updater for an immediate channel check. */
export interface PhoenixUpdateRefreshReceipt {
  readonly accepted: boolean
}

/** User-selectable Phoenix Local runtime policy. */
export type PhoenixLocalModelMode = 'off' | 'on-demand' | 'always-on'

/** Public Phoenix Local lifecycle state. */
export type PhoenixLocalModelPhase =
  | 'not-installed'
  | 'installing'
  | 'ready'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'error'

/** One installable local-model choice safe to show in Settings. */
export interface PhoenixLocalModelCatalogEntry {
  readonly id: string
  readonly displayName: string
  readonly backend: 'ollama' | 'llama-server' | 'strata' | 'rustingstrata'
  readonly sizeBytes: number
  readonly estimatedRamBytes: number
  readonly contextWindow: number
  readonly nativeContextWindow?: number
  readonly residentBytes?: number
  readonly residentVramBytes?: number
  readonly residentContextWindow?: number
  readonly capabilities?: readonly string[]
  readonly weightGroup?: string
  readonly architecture?: string
  readonly lastRates?: { prefill?: number; decode?: number }
  readonly runtimeVersion?: string
  readonly vision?: boolean
  readonly quantization?: string
  readonly parameterSize?: string
  readonly maxTokens: number
  readonly recommended: boolean
}

/** Sanitized download progress; filesystem paths never cross the Host boundary. */
export interface PhoenixLocalModelProgress {
  readonly receivedBytes: number
  readonly totalBytes?: number
}

/** Sanitized local runtime error suitable for Settings and chat surfaces. */
export interface PhoenixLocalModelError {
  readonly code: string
  readonly message: string
}

/** Complete trusted-client snapshot of Phoenix Local. */
export interface PhoenixLocalModelSnapshot {
  /** Last recorded native Ollama pass for the selected tag; not a live benchmark. */
  readonly lastNativePass?: Readonly<Record<string, number>>
  readonly activeRequests?: number
  readonly lastRequiredContext?: number
  readonly contextPreferences?: Readonly<Record<string, 'auto' | 'max' | number>>
  readonly contextCalibration?: {
    readonly workingProbe?: {
      readonly status: 'passed' | 'failed' | 'deferred'
      readonly context: number
      readonly inputTokens: number
      readonly outputTokens: number
      readonly freeRam: number
      readonly checkedAt: string
    }
    readonly nativeContext: number
    readonly maxAllocated: number
    readonly safeContext: number
    readonly checkedAt: string
    readonly stopReason: 'native' | 'memory' | 'unverified' | 'budget' | 'other-resident'
    readonly samples: readonly { context: number; bytes: number; vramBytes: number; freeRam: number }[]
    readonly tools?: {
      readonly status: 'attempted' | 'completed' | 'unsupported'
      readonly maxTools: number
      readonly maxSchemaChars: number
      readonly checkedAt: string
      readonly levels: readonly {
        count: number
        passed: number
        total: number
        promptTokens: number
        schemaChars: number
        elapsedMs: number
      }[]
    }
  }
  readonly calibratingContext?: boolean
  readonly thinking?: boolean | string | null
  readonly thinkingCapabilities?: { readonly values: readonly (boolean | string)[]; readonly default: boolean | string | null }
  readonly mode: PhoenixLocalModelMode
  readonly selectedModelId: string
  readonly installedModelIds: readonly string[]
  readonly strataInstalledModelIds?: readonly string[]
  readonly rustingStrataInstalledModelIds?: readonly string[]
  readonly rustingGatewayFirstAnswerMs?: number
  readonly rustingStrataTelemetry?: {
    readonly backend: 'cuda'
    readonly contextWindow: number
    readonly vramUsedBytes?: number
    readonly vramTotalBytes?: number
    readonly ramCapBytes?: number
    readonly expertHits?: number
    readonly expertMisses?: number
    readonly lastRates?: { readonly prefill?: number; readonly decode?: number }
  }
  readonly strataActive?: boolean
  readonly phase: PhoenixLocalModelPhase
  readonly installation?: { readonly modelId: string; readonly stage: 'preparing' | 'runtime-download' | 'runtime-extract' | 'model-download' | 'verifying' | 'strata-setup' | 'activating' | 'complete' | 'failed' }
  readonly progress?: PhoenixLocalModelProgress
  readonly error?: PhoenixLocalModelError
  readonly catalog: readonly PhoenixLocalModelCatalogEntry[]
  readonly ollamaInstalledModelIds?: readonly string[]
}

/** Model-address request used by install/uninstall/default actions. */
export interface PhoenixLocalModelRequest {
  readonly modelId: string
  /** Selector requests may only activate an existing artifact; never download. */
  readonly installedOnly?: boolean
}

/** Runtime-mode request used by Settings. */
export interface PhoenixLocalModeRequest {
  readonly mode: PhoenixLocalModelMode
}

/** Ollama thinking choice; a null value delegates to the model default. */
export interface PhoenixLocalThinkingRequest {
  readonly thinking: boolean | string | null
}

/** Loopback endpoint receipt used internally before local inference. */
export interface PhoenixLocalEndpointReceipt {
  readonly baseUrl: string
}

/** User-facing lifecycle phases for the optional local ChatGPT Web bridge. */
export type ChatGptWebPhase = 'off' | 'needs-setup' | 'starting' | 'ready' | 'unavailable'

/** Sanitized ChatGPT Web state exposed to trusted Settings clients. */
export interface ChatGptWebSnapshot {
  readonly enabled: boolean
  readonly phase: ChatGptWebPhase
  readonly baseUrl: string
  readonly detail: string
}


/** OpenClaw-backed connector identities PHOENIX can verify without exposing credentials. */
export type OpenClawConnectorId = 'google-workspace' | 'github'

/** Secret-free readiness of one OpenClaw connector route. */
export interface OpenClawConnectorEntry {
  readonly id: OpenClawConnectorId
  readonly skillAlias: 'openclaw-gog' | 'openclaw-github'
  readonly skillInstalled: boolean
  readonly runtimeAvailable: boolean
  readonly connected: boolean
  readonly account?: string
  readonly phase: 'ready' | 'auth-required' | 'missing-runtime' | 'missing-skill' | 'api-unavailable'
}

/** Current OpenClaw connector readiness projected to Settings. */
export interface OpenClawConnectorSnapshot {
  readonly connectors: readonly OpenClawConnectorEntry[]
}


/** CLI readiness is not proof of live runtime state or granted capabilities. */
export type OpenClawProbeState = 'not-installed' | 'responded' | 'unavailable'
/** Observed OpenClaw runtime readiness and PHOENIX Host compatibility. */
export interface OpenClawRuntimeSnapshot {
  /** Runtime compatibility of PHOENIX's Host Node, not the Gateway Node. */
  readonly hostNodeSupported: boolean
  readonly installed: boolean
  readonly gateway: OpenClawProbeState
  readonly browser: OpenClawProbeState
  readonly plugins: OpenClawProbeState
  readonly channels: OpenClawProbeState
  readonly nativePluginsRoutedToPhoenix: false
}

/** OpenClaw tools can only be routed after the owner approves the exact registered identity. */
export interface OpenClawRoutedTool {
  readonly pluginId: string
  readonly name: string
  readonly enabled: boolean
  readonly imported: boolean
  readonly approved: boolean
}
/** Observed native plugin identity, activation and loaded state. */
export interface OpenClawInstalledPlugin {
  readonly id: string
  readonly enabled: boolean
  readonly loaded: boolean
  readonly status: 'loaded' | 'enabled' | 'disabled' | 'error' | 'unknown'
}
/** Gateway credential readiness and observed plugin/tool routing permissions. */
export interface OpenClawRoutingSnapshot {
  readonly gatewayCredentialConfigured: boolean
  readonly tools: readonly OpenClawRoutedTool[]
  readonly plugins: readonly OpenClawInstalledPlugin[]
  readonly inspectionAvailable: boolean
}
/** Explicit request to activate or deactivate one installed native plugin. */
export interface OpenClawPluginActivationRequest {
  readonly pluginId: string
  readonly enabled: boolean
}
/** Redacted gateway credential configuration and trusted pairing metadata. */
export interface OpenClawGatewayCredentialState {
  readonly configured: boolean
  readonly source: 'vault' | 'environment' | 'none'
  /** Short-lived local pairing link; only sent to the trusted Settings UI. */
  readonly authorizationUrl?: string
}
/** Trusted settings request to configure an operator token or use automatic discovery. */
export interface OpenClawGatewayCredentialRequest {
  readonly token?: string
  readonly auto?: boolean
}
/** Owner decision to allow or deny one specific native plugin tool. */
export interface OpenClawRoutingRequest {
  readonly pluginId: string
  readonly toolName: string
  readonly approved: boolean
}

/** Public X connector identity accepted by the Host remote boundary. */
export type XMcpIdentity = 'user' | 'phoenix'

/** Medical research packages are separate from Cordis plugin toggles. */
export type AnatomyConnectorId='slicerheart'|'monai-nnunet'|'totalsegmentator'|
  'ohif-cornerstone'|'simvascular'|'opencarp'|'three-vtk'
/** Observed local anatomy connector installation and readiness metadata. */
export interface AnatomyConnectorEntry {
  readonly id:AnatomyConnectorId
  readonly title:string
  readonly installed:boolean
  readonly operational:boolean
  readonly canInstall:boolean
  readonly phase:'ready'|'libraries'|'installing'|'missing'|'error'|'external'
  readonly detail:string
  readonly docs?:string
}
/** Inventory of supported anatomy connectors and bounded installation progress. */
export interface AnatomyConnectorSnapshot {
  readonly entries:readonly AnatomyConnectorEntry[]
  readonly running:boolean
  readonly progress?:{ readonly completed:number;readonly total:number;readonly current?:AnatomyConnectorId;readonly status:'running'|'finished'|'error' }
  readonly readyCount:number
  readonly clinicalValidation:'not-validated'
}
/** Explicit installation target for one allowlisted anatomy connector or the supported set. */
export interface AnatomyConnectorInstallRequest { readonly id:AnatomyConnectorId|'all' }
/** Immediate installation admission outcome, not proof of successful completion. */
export interface AnatomyConnectorInstallReceipt {
  readonly id:AnatomyConnectorId|'all'
  readonly status:'started'|'running'|'blocked'|'error'
  readonly detail:string
}

/** Owner-selected external agent mode, not a native model route. */
export type OpenClawEngineMode = 'native' | 'direct' | 'hybrid'
/** Configuration selecting the native, direct or hybrid engine and its local agent endpoint. */
export interface OpenClawEngineConfig {
  readonly mode: OpenClawEngineMode
  readonly agent: string
  readonly port: number
}
/** User or assistant text message within an OpenClaw conversation. */
export interface OpenClawConversationMessage {
  readonly role: 'user' | 'assistant'
  readonly text: string
}
/** Current engine configuration, conversation thread and message state. */
export interface OpenClawConversationSnapshot {
  readonly config: OpenClawEngineConfig
  readonly thread: string
  readonly messages: readonly OpenClawConversationMessage[]
  readonly phase: 'idle' | 'running' | 'failed' | 'unconfirmed'
  readonly partial: string
}
/** Text submission bound to an existing OpenClaw conversation thread. */
export interface OpenClawConversationSend {
  readonly thread: string
  readonly text: string
}

/** Public model-library discovery; no credentials or local machine data. */
export interface LocalLibraryRequest {
  readonly source: 'ollama' | 'huggingface' | 'strata'
  readonly query: string
  /** Exact Ollama family to enumerate instead of searching families. */
  readonly family?: string
  readonly sort?: 'popular' | 'recent'
}
/** Public directory entry; metadata is not proof of runtime compatibility. */
export interface LocalLibraryEntry {
  /** Advisory architecture evidence from the public directory. */
  readonly architecture?: 'moe' | 'dense'
  readonly name: string
  readonly url: string
  readonly family?: string
  readonly installId?: string
  readonly downloads?: number
  readonly updatedAt?: string
  readonly strataId?: string
  readonly strataInstalled?: boolean
  readonly strataOffered?: boolean
  readonly strataUpdate?: boolean
  readonly downloadGb?: number
  readonly memoryGb?: number
  readonly fit?: string
}
/** Bounded, timestamped search results. */
export interface LocalLibrarySnapshot {
  readonly entries: readonly LocalLibraryEntry[]
  readonly fetchedAt: string
  readonly stale?: boolean
}

/** Browser-safe state of a Host-owned Strata maintenance operation. */
export type StrataOperation = 'bootstrap' | 'check' | 'update'
/** Observed phase and optional operation details for Host-owned Strata maintenance. */
export interface StrataJob {
  readonly phase: 'idle' | 'running' | 'success' | 'error'
  readonly action?: StrataOperation
  readonly message?: string
}

/** Read-only inventory of the machine running the PHOENIX Host. */
export interface HardwareInventorySnapshot {
  readonly observedAt: string
  readonly platform: string
  readonly architecture: string
  readonly cpuModel: string | null
  readonly logicalCores: number
  readonly availableParallelism: number
  readonly totalRamBytes: number
  readonly freeRamBytes: number
  readonly gpuNames: readonly string[] | null
  /** Current Guardian placement policy, not proof of actual GPU execution. */
  readonly ollamaDevicePolicy?: 'cpu-only' | 'backend-auto'
  /** NVIDIA driver readings; null means unavailable, not zero GPUs. */
  readonly nvidiaGpus?: readonly {
    readonly index: number
    readonly totalVramBytes: number
    readonly freeVramBytes: number
  }[] | null
  readonly fixedDiskBytes: number | null
  readonly freeDiskBytes: number | null
}

/** Public status of the optional Windows media installation. */
export interface LocalMediaJobState {
  phase: 'unavailable' | 'missing' | 'running' | 'ready' | 'error'
  downloadBytes: number
}
