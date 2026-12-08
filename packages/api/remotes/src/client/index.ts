/** Platform-neutral assembly of generated Host Remote contributions. */

import type { Context } from '@phoenix-ai/cordis'
import agentTeamsRemote from '@phoenix-ai/dsh-agent-team/remote'
export type {} from '@phoenix-ai/dsh-agent-team/remote'
export type {} from '@phoenix-ai/dsh-agent-team/chat-types'
import commandsRemote from '@phoenix-ai/dsh-commands/remote'
import goalsRemote from '@phoenix-ai/dsh-goal/remote'
import dynamicRemote from '@phoenix-ai/dsh-cordis-host-runner/remote'
import fileReferencesRemote from '@phoenix-ai/dsh-file-reference/remote'
import pluginInventoryRemote from '@phoenix-ai/dsh-host-plugin-inventory/remote'
import messageFeedbackRemote from '@phoenix-ai/dsh-message-feedback/remote'
import sessionReferencesRemote from '@phoenix-ai/dsh-session-reference/remote'
import voiceRemote from '@phoenix-ai/dsh-voice/remote'
import type { TypertClientRemote } from '@phoenix-ai/dsh-typert-protocol'

export type { TypertClientRemote as ClientRemote } from '@phoenix-ai/dsh-typert-protocol'
export type {
  BusinessLibraryProduct,
  BusinessLibrarySnapshot,
  ChatGptWebSnapshot,
  PhoenixUpdateRestartReceipt,
  PhoenixUpdateSnapshot,
  HardwareInventorySnapshot,
  TokenTelemetrySnapshot,
  TokenTelemetryRecord,
  PluginInventorySnapshot,
  AnatomyConnectorId, AnatomyConnectorSnapshot, AnatomyConnectorInstallReceipt,
  SportsApiKeyId,SportsApiKeyState,SportsApiKeySaveRequest,SportsApiKeySelectRequest,
  PluginBulkActivationReceipt,
  PluginEnableRequest,
  OpenClawProbeState,
  OpenClawRuntimeSnapshot,
  OpenClawRoutedTool, OpenClawRoutingSnapshot, OpenClawRoutingRequest,
  OpenClawGatewayCredentialState, OpenClawGatewayCredentialRequest,
  OpenClawEngineMode, OpenClawEngineConfig, OpenClawConversationSnapshot, OpenClawConversationSend, OpenClawConversationMessage,
  ClawHubCatalogRequest, ClawHubCatalogItem, ClawHubCatalogSnapshot,
  ClawHubFamily, ClawHubState, ClawHubInstallRequest, ClawHubInstallReceipt,
} from '@phoenix-ai/dsh-host-plugin-inventory/types'
export type {} from '@phoenix-ai/dsh-commands/remote'
export type {} from '@phoenix-ai/dsh-file-reference/remote'
export type {} from '@phoenix-ai/dsh-goal/remote'
export type {} from '@phoenix-ai/dsh-host-plugin-inventory/remote'
export type {} from '@phoenix-ai/dsh-message-feedback/remote'
export type {} from '@phoenix-ai/dsh-session-reference/remote'
export type {} from '@phoenix-ai/dsh-voice/remote'
// The forwarded-event allowlist's selection seat: without it in the consumer's
// compilation face `TypertRemoteEvent` is `never` and every `$on` call fails.
export type { ApiRemoteForwardedEvent } from '../types.ts'
// The owner packages' client-safe `./types` exports supply the `Events`
// signatures `$on` hands to a listener, so a consumer reads the very
// declaration the Host emits rather than a flattened restatement of it.
export type {} from '@phoenix-ai/dsh-commands/types'
export type {} from '@phoenix-ai/dsh-cordis-host-runner/types'
export type {} from '@phoenix-ai/dsh-credentials/types'
export type {} from '@phoenix-ai/dsh-llm/types'
export type {} from '@phoenix-ai/dsh-agent-presets/types'
export type {} from '@phoenix-ai/dsh-settings/types'

/**
 * The carrier's Client-facing types, re-exported so a business package names one
 * assembly package instead of both this facade and the Connection plugin. Type-only:
 * the carrier's runtime values stay behind their own module edge.
 */
export type {
  ClientResponse, ConfigurableProviderView, ConnectionHandle, ConnectionSinks, ContentBlock,
  CredentialView, DirectoryListing, DiscoveredModelView, HistoryEntry, HostFrame, IApiClient,
  MessageId, ModelCatalogFailure, ModelProviderGroup, ModelReasoningEffort, ModelSelection,
  MuxFrame, PromptContentPart, QuestionResponsePayload, QueueAction, RpcError, RpcId, RpcReceipt,
  RpcRequest, RpcResponse, RpcResult, SessionId, SessionModels, SessionSearchItem,
  SessionSummary, SettingsNamespaceView, SettingsPathOpView, SkillEntry, StreamChunk,
  SubagentAddress, SubagentCatalog, JobView, ToolCallView, ToolEventView, ToolResultView,
  WorkspaceId, WorkspaceView,
} from '@phoenix-ai/dsh-client-connection/client'
export type {} from '@phoenix-ai/dsh-api-gateway/client'
export type {} from '@phoenix-ai/dsh-cordis-host-runner/remote'

// The payload vocabulary of the selected namespaces, re-exported so a Client
// contribution can name what it sends and receives without importing a Host
// package: this assembly is the one place both planes legitimately meet.
export type {
  ApprovalRequestId,
  CordisHalfState,
  CordisDynamicPackageId,
  CordisDynamicPluginId,
  CordisDynamicPluginRunId,
  CordisDynamicRunMode,
  CordisInspectMethodManifest,
  CordisInspectPlatform,
  CordisInspectProviderManifest,
  CordisInspectProviderView,
  CordisInspectQueryRequest,
  CordisInspectQueryResolution,
  CordisInspectQueryResolved,
  CordisInspectRequestId,
  CordisInspectResolveAck,
  CordisRunDiagnostic,
  CordisRunStatus,
  DynamicCordisClientSource,
  DynamicCordisHostHalfResult,
  DynamicCordisInventoryRow,
  DynamicCordisInvokeResult,
  DynamicCordisPackage,
  DynamicCordisRequestResolved,
  DynamicCordisResolveAck,
  DynamicCordisRetracted,
  DynamicCordisRunRequest,
  DynamicCordisRunResolution,
  DynamicCordisRunAttempt,
  DynamicCordisRunResponse,
  DynamicCordisStopResponse,
  DynamicCordisUndefineReceipt,
  RequestRunOutcome,
} from '@phoenix-ai/dsh-cordis-host-runner/types'
// The JSON vocabulary those payloads are built from, re-exported for the same
// reason: a Client contribution names what it sends without importing a Host
// package, and this assembly is where both planes legitimately meet.
export type { JsonValue } from '@phoenix-ai/dsh-session/types'
// Reference-discovery result vocabulary for the fileReferences and
// sessionReferenceResolver namespaces.
export type { FileReferenceCandidate } from '@phoenix-ai/dsh-file-reference/types'
export type { SessionReferenceMentionCandidate } from '@phoenix-ai/dsh-session-reference/types'
export type {
  VoiceConversationCancelReceipt,
  VoiceConversationCancelRequest,
  VoiceConversationRealtimeStartReceipt,
  VoiceConversationRealtimeStartRequest,
  VoiceConversationRealtimeStatus,
  VoiceConversationRealtimeStopReceipt,
  VoiceConversationRealtimeStopRequest,
  VoiceConversationSpeakReceipt,
  VoiceConversationSpeakRequest,
  VoiceConversationStatus,
} from '@phoenix-ai/dsh-voice/types'

declare module '@phoenix-ai/cordis' {
  interface Context {
    /** Generated Remote namespaces selected by this Client assembly. */
    remote: TypertClientRemote
  }
}

/** Required service: the typed Client Remote contribution mount. */
export const inject = ['remote']

/**
 * Mount the Host capabilities explicitly selected for this Client assembly.
 * @param ctx - Client Cordis root carrying the typed API service.
 * @returns disposer after every selected Remote namespace is ready.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const disposers: Array<() => Promise<void>> = []
  try {
    for (const contribution of [
      commandsRemote, goalsRemote, dynamicRemote, fileReferencesRemote,
      agentTeamsRemote, pluginInventoryRemote, messageFeedbackRemote, sessionReferencesRemote, voiceRemote,
    ]) {
      disposers.push(await ctx.remote.$mount(contribution))
    }
  } catch (error) {
    for (const dispose of disposers.reverse()) await dispose()
    throw error
  }
  // Unwound in reverse mount order, so a namespace never outlives one mounted
  // after it.
  return async () => {
    for (const dispose of disposers.reverse()) await dispose()
  }
}
