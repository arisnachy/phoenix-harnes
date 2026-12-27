import { createLocalExpertHost } from './local-experts/default-host.ts'
import type { HostExpertCall, HostExpertResult } from './local-experts/host.ts'
import type { ExpertTreeSpawner } from './local-experts/python-worker.ts'
import type { ExpertId, ExpertModality } from './local-experts/contracts.ts'
import { fileURLToPath } from 'node:url'
import { renderQwenVoiceArtifact, type QwenVoiceArtifactInput, type QwenVoiceArtifactReceipt } from './qwen-voice-artifact.js'
import { composeH3FaceContactSheet } from './local-h3-visual-review.js'
import { buildNikoLocalizedRepairPrompt, type DrawSceneInput } from './local-h3-niko-anchors.js'
import type { NikoPreviewSink } from './local-h3-niko-production.js'
import { generateLocalNgSingle15, generateLocalNg, localNgDirectorEnabled, ngQualificationEligible, ngSavedRetakeEligible } from './local-h3-ng-host.js'
import { generateLocalNiko, localNikoDirectorEnabled, localNikoGuidedShortCandidateEnabled, startNikoProtectedQualificationMaintenance } from './local-h3-niko-host.js'
import { assertNgEditorialClock, assertNgEditorialClockBeforeFallback } from './local-h3-ng-clock-admission.js'
import { directShots } from './local-h3-shot-contract.js'
import { h3SpeakerVisualDirection, produce, type Plan } from './local-h3-production.js'
import { resolveLocalH3FinishProfile, provisionLocalH3FinishProfile } from './local-h3-finish-runtime.js'
import { verifyLocalH3Dialogue } from './local-h3-dialogue.js'
import { localMediaJobState, localVideoMediaReady, setupMissingMediaForVideo, startLocalMediaJob } from './local-media-job.js'
import { configuredRef2vaProfile, configuredRef2vaRoot, loadRef2vaWorker, readRef2vaGuide, singularityH3Profile,originalH3Profile } from './local-h3-ref2va.js'
import { verifyLocalH3, renderLocalH3 } from './local-h3-video.js'
import { configuredQwenTrialRoot, loadQwenTrialWorker, qwenImagePreferred, qwenImageTrialStatus } from './qwen-image-trial.js'
import { configuredFluxRoot, configuredFluxCinemaReferenceRoot, configuredFluxModel, fluxImagePreferred, loadFluxWorker, type FluxImageInput } from './flux-image.js'
import { applyLocalContextPreference } from './local-model/context-preference.js'
/** Read-only Loader inventory plus trusted PHOENIX update and local-model controls. */

import { join } from 'node:path'
import { readHardwareInventory } from './hardware-inventory.ts'
import { getNativeLocalMetrics } from './local-model/ollama-native-chat.js'
import type { HardwareInventorySnapshot } from './types.ts'
import type { Context, FiberState } from '@phoenix-ai/cordis'
import { credentialRef, type CredentialRef } from '@phoenix-ai/dsh-credentials'
import type {} from '@phoenix-ai/cordis-plugin-loader'
import { TypertRemoteService, Remote } from '@phoenix-ai/dsh-typert-protocol'
// Typert-generated ./typert and ./remote artifacts import Zod at runtime.
import type {} from 'zod'
import {
  readPhoenixUpdateSnapshot,
  requestPhoenixUpdateRefresh,
  requestPhoenixUpdateRestart,
} from './update-state.ts'
import { createChatGptWebIntegration, type ChatGptWebIntegration } from './chatgpt-web.ts'
import {
  createNodeLocalModelRuntimeManager,
  getLocalModelCatalog,
  startPhoenixLocalProxy,
  type LocalModelRuntimeManager,
  type LocalModelRuntimeSnapshot,
} from './local-model/index.ts'
import { searchLocalLibrary } from './local-model/library.ts'
import { resolvePhoenixHome } from './local-model/node-runtime.ts'
import type { LocalMediaJobState, StrataOperation, StrataJob } from './types.ts'
import { startStrataOperation, strataJobState } from './local-model/strata-manager.ts'
import { startEngineMaintenance } from './local-model/engine-maintenance.ts'
import { createLocalModelPaths } from './local-model/paths.ts'
import { join as joinEnginePath } from 'node:path'
import { searchOfficialMcpRegistry } from './mcp-registry.ts'
import { readBlenderLocalState } from './blender-local.ts'
import { readAnatomyConnectors, installAnatomyConnector } from './anatomy-connectors.ts'
import { readBusinessLibrarySnapshot } from './business-library.ts'
import { OpenClawConversation } from './openclaw-conversation.ts'
import { OpenClawConnectorBridge } from './openclaw-connectors.ts'
import { readOpenClawRuntimeSnapshot } from './openclaw-runtime.ts'
import { readOpenClawRouting, setOpenClawRoutingPermission, setOpenClawPluginEnabled } from './openclaw-plugin-routing.ts'
import { prepareLocalOpenClawGateway } from './openclaw-gateway-setup.ts'
import { readClawHubCatalog } from './clawhub-catalog.ts'
import { clawHubInstall, clawHubState, prepareClawHubCli } from './clawhub-marketplace.ts'
import { TokenTelemetryCollector } from './telemetry.ts'
import { IdleLearningScheduler } from './local-learning-scheduler.ts'
import type {} from '@phoenix-ai/dsh-agent'
import { PluginEnablementStore } from './plugin-enablement.ts'
import { readTelegramBotState, saveTelegramBot, removeTelegramBot, TelegramInbox } from './telegram-bot.ts'
import { theOddsApiConnectorState, configureTheOddsApiConnector, disconnectTheOddsApiConnector } from './odds-api-connector.ts'
import { sportsApiKeyStates,saveSportsApiKey,removeSportsApiKey,verifySportsApiKey } from './sports-api-connectors.ts'
import {
  BINANCE_AGENT_OS_SERVER_NAME,
  BINANCE_AGENT_OS_URL,
  JEV_API_KEY_REF,
  X_API_MCP_SERVER_NAME,
  X_PHOENIX_API_MCP_SERVER_NAME,
  X_CLIENT_ID_REF,
  X_CLIENT_SECRET_REF,
  X_DOCS_MCP_SERVER_NAME,
  JEV_MCP_SERVER_NAME,
  ManagedMcpController,
  recoverManagedMcpOverlay,
} from './mcp-managed.ts'
import type {
  BlenderLocalState,
  AnatomyConnectorSnapshot, AnatomyConnectorInstallRequest, AnatomyConnectorInstallReceipt,
  ChatGptWebSnapshot,
  BusinessLibrarySnapshot,
  CuratedMcpInstallRequest,
  JevMcpConfigureRequest,
  JevMcpSnapshot,
  ManagedMcpEntryRequest,
  ManagedMcpRemoveReceipt,
  McpConnectorHubSnapshot,
  McpConnectorRuntimeEntry,
  McpRegistryInstallReceipt,
  McpRegistryInstallRequest,
  XMcpIdentity,
  McpRegistrySearchRequest,
  McpRegistrySearchSnapshot,
  OpenClawConnectorSnapshot,
  OpenClawRuntimeSnapshot,
  OpenClawRoutingSnapshot, OpenClawRoutingRequest, OpenClawPluginActivationRequest,
  OpenClawGatewayCredentialState, OpenClawGatewayCredentialRequest,
  OpenClawEngineConfig, OpenClawConversationSnapshot, OpenClawConversationSend,
  ClawHubCatalogRequest, ClawHubCatalogSnapshot, ClawHubInstallRequest, ClawHubInstallReceipt, ClawHubState,
  PhoenixLocalEndpointReceipt,
  PhoenixLocalModeRequest,
  PhoenixLocalThinkingRequest,
  PhoenixLocalModelRequest,
  PhoenixLocalModelSnapshot,
  LocalLibraryRequest, LocalLibrarySnapshot,
  PhoenixUpdateRestartReceipt,
  PhoenixUpdateRefreshReceipt,
  PhoenixUpdateSnapshot,
  TokenTelemetrySnapshot,
  OddsApiConnectorState,
  SportsApiKeyState,SportsApiKeySaveRequest,SportsApiKeySelectRequest,
  TokenTelemetryPreference,
  TelegramBotSnapshot,
  PluginEntryId,
  PluginFiberPhase,
  PluginInventoryEntry,
  PluginInventorySnapshot,
  PluginEnableRequest,
  PluginBulkActivationReceipt,
} from './types.ts'

export type * from './types.ts'
// Launcher-owned pre-boot recovery uses the same strict Host validator.
export { recoverManagedMcpOverlay }

/** Brand an existing Loader-tree entry id at the owning boundary. */
function pluginEntryId(value: string): PluginEntryId {
  return value as PluginEntryId
}

/** Runtime mirror: FiberState is a cross-package const enum. */
const FIBER_STATE = {
  PENDING: 0 as FiberState.PENDING,
  LOADING: 1 as FiberState.LOADING,
  ACTIVE: 2 as FiberState.ACTIVE,
  FAILED: 3 as FiberState.FAILED,
  DISPOSED: 4 as FiberState.DISPOSED,
  UNLOADING: 5 as FiberState.UNLOADING,
} as const

/** Complete public projection of Cordis Fiber states. */
const FIBER_PHASE = {
  [FIBER_STATE.PENDING]: 'pending',
  [FIBER_STATE.LOADING]: 'loading',
  [FIBER_STATE.ACTIVE]: 'active',
  [FIBER_STATE.FAILED]: 'failed',
  [FIBER_STATE.DISPOSED]: null,
  [FIBER_STATE.UNLOADING]: 'unloading',
} as const satisfies Record<FiberState, PluginFiberPhase>

/** Strip process/filesystem-only details before local runtime state crosses the Host boundary. */
function publicLocalSnapshot(snapshot: LocalModelRuntimeSnapshot): PhoenixLocalModelSnapshot {
  const selected = getLocalModelCatalog().find(entry => entry.id === snapshot.selectedModelId)
  const lastNativePass = selected?.backend === 'ollama' ? getNativeLocalMetrics(selected.ollamaModel) : undefined
  return {
    ...(lastNativePass === undefined ? {} : { lastNativePass }),
    mode: snapshot.mode,
    selectedModelId: snapshot.selectedModelId,
    installedModelIds: [...snapshot.installedModelIds],
    ...(snapshot.ollamaInstalledModelIds === undefined ? {} : { ollamaInstalledModelIds: [...snapshot.ollamaInstalledModelIds] }),
    ...(snapshot.strataInstalledModelIds === undefined ? {} : { strataInstalledModelIds:[...snapshot.strataInstalledModelIds] }),
    ...(snapshot.rustingStrataInstalledModelIds === undefined ? {}
      : { rustingStrataInstalledModelIds: [...snapshot.rustingStrataInstalledModelIds] }),
    ...(snapshot.rustingStrataTelemetry === undefined || snapshot.phase !== 'running' ? {}
      : { rustingStrataTelemetry: { ...snapshot.rustingStrataTelemetry } }),
    ...(snapshot.phase === 'running' && snapshot.rustingGatewayFirstAnswerMs !== undefined
      ? { rustingGatewayFirstAnswerMs: snapshot.rustingGatewayFirstAnswerMs } : {}),
    ...(snapshot.strataActive === undefined ? {} : { strataActive:snapshot.strataActive }),
    thinking: snapshot.thinking ?? null,
    ...(snapshot.contextPreferences === undefined ? {} : { contextPreferences: snapshot.contextPreferences }),
    ...(snapshot.contextCalibration === undefined ? {} : { contextCalibration: snapshot.contextCalibration }),
    ...(snapshot.calibratingContext === undefined ? {} : { calibratingContext: snapshot.calibratingContext }),
    ...(snapshot.thinkingCapabilities === undefined ? {} : { thinkingCapabilities: snapshot.thinkingCapabilities }),
    phase: snapshot.phase,
    ...(snapshot.activeRequests === undefined ? {} : { activeRequests: snapshot.activeRequests }),
    ...(snapshot.lastRequiredContext === undefined ? {} : { lastRequiredContext: snapshot.lastRequiredContext }),
    ...(snapshot.installation === undefined ? {} : { installation: { ...snapshot.installation } }),
    ...snapshot.progress === undefined ? {} : { progress: { ...snapshot.progress } },
    ...snapshot.error === undefined ? {} : { error: { ...snapshot.error } },
    catalog: getLocalModelCatalog().map((entry) => {
      const model = applyLocalContextPreference(entry.id === snapshot.selectedModelId && snapshot.calibratedContextWindow !== undefined
        ? { ...entry, contextWindow: snapshot.calibratedContextWindow } : entry, snapshot.contextPreferences?.[entry.id])
      return {
        id: model.id,
        displayName: model.displayName,
        backend: model.backend,
        sizeBytes: model.sizeBytes,
        estimatedRamBytes: model.estimatedRamBytes,
        contextWindow: model.contextWindow,
        ...(model.nativeContextWindow === undefined ? {} : { nativeContextWindow: model.nativeContextWindow }),
        ...(model.residentBytes === undefined ? {} : { residentBytes: model.residentBytes }),
        ...(model.residentVramBytes === undefined ? {} : { residentVramBytes: model.residentVramBytes }),
        ...(model.residentContextWindow === undefined ? {} : { residentContextWindow: model.residentContextWindow }),
        ...(model.capabilities === undefined ? {} : { capabilities: [...model.capabilities] }),
        ...((model.backend === 'strata' || model.backend === 'rustingstrata') && model.weightGroup ? { weightGroup:model.weightGroup } : {}),
        ...(model.backend === 'rustingstrata' && model.runtimeVersion ? { runtimeVersion:model.runtimeVersion } : {}),
        ...(model.backend === 'rustingstrata' && model.vision !== undefined ? { vision:model.vision } : {}),
        ...((model.backend === 'strata' || model.backend === 'rustingstrata') && model.architecture ? { architecture:model.architecture } : {}),
        ...((model.backend === 'strata' || model.backend === 'rustingstrata') && model.lastRates && model.id === snapshot.selectedModelId
          && (model.backend === 'rustingstrata' ? snapshot.phase === 'running' : snapshot.strataActive) ? { lastRates:model.lastRates } : {}),
        ...(model.quantization === undefined ? {} : { quantization: model.quantization }),
        ...(model.parameterSize === undefined ? {} : { parameterSize: model.parameterSize }),
        maxTokens: model.maxTokens,
        recommended: model.recommended,
      }
    }),
  }
}

/** Loader, updater, and Settings modules must not disable their own control plane. */
const PROTECTED_PLUGIN_MODULES = new Set([
  '@phoenix-ai/dsh-host-plugin-inventory',
  '@phoenix-ai/dsh-host-webserver',
  '@phoenix-ai/dsh-api-remotes',
  '@phoenix-ai/dsh-client-ui-settings-plugin-inventory',
  '@phoenix-ai/dsh-client-ui-settings',
  '@phoenix-ai/dsh-client-runtime',
  '@phoenix-ai/cordis-plugin-loader',
  '@phoenix-ai/cordis-plugin-include',
])

/** Remote service exposing trusted Host diagnostics, updater controls, and Phoenix Local lifecycle. */
export class PluginInventoryGateway extends TypertRemoteService {
  // Diagnostics and managed MCPs require Loader; apiProxy is not used by this service.
  // Do not leave inventory pending when the optional API bridge is unavailable.
  static inject = ['loader']

  private readonly localModel: Promise<LocalModelRuntimeManager>
  private readonly localExperts: ReturnType<typeof createLocalExpertHost>
  private readonly chatGptWeb: ChatGptWebIntegration
  private readonly managedMcp: ManagedMcpController
  private readonly openClawConnectors: OpenClawConnectorBridge
  private readonly openClawChat: OpenClawConversation
  private readonly telegram: TelegramInbox
  private readonly telemetry: TokenTelemetryCollector
  private readonly pluginPreferences = new PluginEnablementStore()

  constructor(ctx: Context) {
    super(ctx, 'pluginInventory')
    this.localModel = createNodeLocalModelRuntimeManager()
    this.localExperts = createLocalExpertHost({
      root: process.env.PHOENIX_EXPERT_ROOT ?? 'E:\PHOENIX-Experts',
      scriptsRoot: fileURLToPath(new URL('../workers/', import.meta.url)),
      manager: this.localModel,
      spawner: () => {
        try {
          const service = (ctx.get as (key: string) => unknown)('subprocess') as ExpertTreeSpawner | undefined
          return typeof service?.spawn === 'function' ? service : undefined
        } catch { return undefined }
      },
    })
    this.chatGptWeb = createChatGptWebIntegration()
    this.managedMcp = new ManagedMcpController(ctx.loader)
    this.openClawConnectors = new OpenClawConnectorBridge()
    this.openClawChat = new OpenClawConversation(async () => {
      try {
        const service = (ctx.get as (key: string) => unknown)('credentials') as {
          resolve(ref: CredentialRef): Promise<{ value: string } | undefined>
        } | undefined
        const stored = await service?.resolve(credentialRef('PHOENIX_OPENCLAW_GATEWAY_TOKEN'))
        if (stored?.value) return stored.value
      } catch { /* explicit environment fallback */ }
      return process.env.PHOENIX_OPENCLAW_GATEWAY_TOKEN ?? process.env.OPENCLAW_GATEWAY_TOKEN
    })
    ctx.effect(() => () => { this.openClawChat.cancel() }, 'OpenClaw conversation cleanup')
    // One receiver owned by this Host service, shared by all Settings RPCs.
    this.telemetry = new TokenTelemetryCollector()
    const idleLearning = new IdleLearningScheduler(async () => {
      // Missing agent registry is not evidence of inactivity.
      const agents = (ctx.get as (key: string) => unknown)('agents') as {
        list(): readonly { readonly status: string }[]
      } | undefined
      if (agents === undefined || agents.list().some(agent => agent.status !== 'idle')) return false
      const local = (await this.localModel).snapshot()
      return local.phase === 'ready' || local.phase === 'not-installed' || local.phase === 'error'
    })
    ctx.on('agent/status', ({ status }) => {
      if (status !== 'idle') idleLearning.activity()
    }, { global: true })
    ctx.effect(() => {
      idleLearning.start()
      return async () => { await idleLearning.stop() }
    }, 'owner-opt-in idle local learning')
    ctx.effect(() => startEngineMaintenance(async () => {
      const agents = (ctx.get as (key: string) => unknown)('agents') as {
        list(): readonly { readonly status: string }[]
      } | undefined
      if (agents === undefined || agents.list().some(agent => agent.status !== 'idle')) return false
      const local = (await this.localModel).snapshot()
      return (local.activeRequests ?? 0) === 0 && (local.phase === 'ready' || local.phase === 'not-installed' || local.phase === 'error')
    }, (message) => { ctx.logger.warn(message) }, createLocalModelPaths(joinEnginePath(resolvePhoenixHome(), 'local-models'))), 'idle local engine maintenance')
    ctx.effect(() => startNikoProtectedQualificationMaintenance(() => this.localModel, async () => {
      const agents = (ctx.get as (key: string) => unknown)('agents') as {
        list(): readonly { readonly status: string }[]
      } | undefined
      if (agents === undefined || agents.list().some(agent => agent.status !== 'idle')) return false
      const local = (await this.localModel).snapshot()
      return (local.activeRequests ?? 0) === 0 && local.mode !== 'off' && (local.phase === 'running' || local.phase === 'ready')
    }, (message) => { ctx.logger.warn(message) }), 'owner-opt-in protected H3 qualification')
    void ctx.effect(() => {
      this.schedulePluginRestore()
      return () => undefined
    }, 'durable plugin enablement restoration')
    ctx.effect(() => async () => { await this.telemetry.dispose() }, 'token telemetry counters and listener cleanup')
    this.telegram = new TelegramInbox(ctx)
    this.telegram.start()
    ctx.effect(() => () => { this.telegram.stop() }, 'telegram inbound message receiver')
    void ctx.effect(async () => {
      try {
        await this.managedMcp.retireJev()
      } catch (error: unknown) {
        ctx.logger.warn('managed Jev retirement did not fully unload the live entry; persistent config is already retired')
        ctx.logger.warn(error)
      }
      return () => undefined
    }, 'managed Jev retirement')
    void ctx.effect(() => {
      let active = true
      void this.managedMcp.recoverInvalidOverlay().then(async (recovery) => {
        if (active && recovery.backupCreated) {
          ctx.logger.warn(`quarantined ${recovery.quarantined} invalid managed MCP row(s); ${recovery.recovered} validated row(s) preserved; restart may be required`)
        }
        return this.managedMcp.ensureCoreMcpPack({ installMissing: false })
      }).then((result) => {
        if (!active) return
        if (result.failed.length > 0) {
          ctx.logger.warn(
            `core MCP pack restored with ${result.failed.length} connector(s) pending recovery: ${result.failed.map(item => item.connectorId).join(', ')}`,
          )
        }
      }, (error: unknown) => {
        if (!active) return
        ctx.logger.warn('core MCP pack restore failed safely; Phoenix remains available and will retry on the next start')
        ctx.logger.warn(error)
      })
      return () => { active = false }
    }, 'existing MCP dependency recovery')
    void ctx.effect(async () => {
      try {
        await this.chatGptWeb.restore()
      } catch (error: unknown) {
        ctx.logger.error('chatgpt-web: persisted bridge could not be restored')
        ctx.logger.error(error)
      }
      return () => undefined
    }, 'chatgpt-web persisted integration')
    // Cordis owns both loopback resources so reload/unload cannot leave port
    // 17842 occupied or a llama-server child detached from the Host lifecycle.
    void ctx.effect(async () => {
      try {
        const server = await startPhoenixLocalProxy(this.localModel, {
          virtualCheckpointRoot: join(resolvePhoenixHome(), 'local-models', 'virtual-checkpoints'),
        })
        return async () => {
          server.closeAllConnections()
          await new Promise<void>((resolve) => {
            server.close((error) => {
              if (error !== undefined) ctx.logger.error(error)
              resolve()
            })
          })
          await (await this.localModel).dispose()
        }
      } catch (error: unknown) {
        ctx.logger.error('phoenix-local: loopback proxy could not start')
        ctx.logger.error(error)
        return async () => { await (await this.localModel).dispose() }
      }
    }, 'phoenix-local loopback proxy')
  }

  /** Reapply only exact, still-installed Loader identities after a staged restart. */
  private schedulePluginRestore(): void {
    void this.pluginPreferences.list().then(async (choices) => {
      for (const choice of choices) {
        try {
          const entry = this.ctx.loader.resolve(choice.entryId)
          if (entry.options.group || entry.options.name !== choice.moduleName
            || !choice.enabled && PROTECTED_PLUGIN_MODULES.has(entry.options.name)
            || entry.disabled === !choice.enabled) continue
          await this.ctx.loader.update(entry.id, { disabled: !choice.enabled })
        } catch {
          this.ctx.logger.warn('a saved plugin enablement choice could not be restored')
        }
      }
    }).catch(() => {
      this.ctx.logger.warn('plugin enablement preferences could not be read')
    })
  }

  /**
   * Read the Loader directly on every call. Cordis's internal plugin/status
   * events already maintain Entry.fiber and Fiber.state, so a second cache
   * would only add another lifecycle truth to keep synchronized.
   * @returns Current non-group Loader entries in Loader order.
   */
  @Remote('list')
  list(): PluginInventorySnapshot {
    const entries: PluginInventoryEntry[] = []
    for (const entry of this.ctx.loader.entries()) {
      if (entry.options.group) continue
      entries.push({
        entryId: pluginEntryId(entry.id),
        moduleName: entry.options.name,
        enabled: !entry.disabled,
        fiberPhase: entry.fiber === undefined ? null : FIBER_PHASE[entry.fiber.state],
      })
    }
    return { entries }
  }

  /**
   * Change an existing non-group Loader entry, persisting through its tree.
   * @param request - Exact existing entry id and requested state.
   * @returns Actual effective entry state after the Loader applies the change.
   */
  @Remote('setPluginEnabled')
  async setPluginEnabled(request: PluginEnableRequest): Promise<PluginInventoryEntry> {
    if (typeof request?.entryId !== 'string' || request.entryId.trim().length === 0
      || typeof request.enabled !== 'boolean') {
      throw new Error('Invalid plugin enablement request')
    }
    const entry = this.ctx.loader.resolve(request.entryId)
    if (entry.options.group) throw new Error('A plugin group cannot be switched individually')
    if (!request.enabled && PROTECTED_PLUGIN_MODULES.has(entry.options.name)) {
      throw new Error('This Phoenix control-plane plugin cannot be disabled here')
    }
    await this.ctx.loader.update(entry.id, { disabled: !request.enabled })
    const updated = this.ctx.loader.resolve(entry.id)
    if (updated.disabled === request.enabled) {
      throw new Error('Loader did not apply the requested plugin state')
    }
    await this.pluginPreferences.save({
      entryId: updated.id,
      moduleName: updated.options.name,
      enabled: !updated.disabled,
    })
    return {
      entryId: pluginEntryId(updated.id),
      moduleName: updated.options.name,
      enabled: !updated.disabled,
      fiberPhase: updated.fiber === undefined ? null : FIBER_PHASE[updated.fiber.state],
    }
  }

  /**
   * Activate already configured entries, then install the trusted curated MCP
   * pack. Arbitrary ClawHub code and credentials are never installed or granted.
   * @returns Individual Loader results and curated MCP install summary.
   */
  @Remote('activateAvailablePlugins')
  async activateAvailablePlugins(): Promise<PluginBulkActivationReceipt> {
    const activated: PluginEntryId[] = []
    const skipped: PluginEntryId[] = []
    const failed: PluginEntryId[] = []
    const targets = [...this.ctx.loader.entries()].filter(entry => !entry.options.group && entry.disabled)
    for (const entry of targets) {
      const id = pluginEntryId(entry.id)
      // Conditional expressions and disabled parents must not be overwritten.
      if (entry.options.disabled !== true) {
        skipped.push(id)
        continue
      }
      try {
        await this.ctx.loader.update(entry.id, { disabled: false })
        if (this.ctx.loader.resolve(entry.id).disabled) skipped.push(id)
        else {
          await this.pluginPreferences.save({ entryId: entry.id, moduleName: entry.options.name, enabled: true })
          activated.push(id)
        }
      } catch {
        failed.push(id)
      }
    }
    const curated = await this.managedMcp.ensureCoreMcpPack({ installMissing: true })
    return {
      activated,
      skipped,
      failed,
      curatedInstalled: curated.installed.length,
      curatedExisting: curated.alreadyInstalled.length,
      curatedFailed: curated.failed.map(result => result.connectorId),
    }
  }

  /**
   * Read Phoenix Local state and installable catalog without exposing machine paths.
   * @returns Current sanitized Phoenix Local state and catalog.
   */
  /**
   * Read bounded local product metadata without exposing contents, orders or filesystem paths.
   * @returns Secret-free business library snapshot.
   */
  @Remote('businessLibrary')
  async businessLibrary(): Promise<BusinessLibrarySnapshot> {
    return readBusinessLibrarySnapshot()
  }

  /** Search public model metadata without downloading or executing a model.
   * @param request - Public model library query.
   * @returns Timestamped directory results.
   */
  @Remote('searchLocalModelLibrary')
  async searchLocalModelLibrary(request: LocalLibraryRequest): Promise<LocalLibrarySnapshot> {
    return searchLocalLibrary(request)
  }

  /**
   * Read the state of Host-owned Strata maintenance.
   * @returns Current maintenance phase and progress.
   */
  /** Read the optional media installer without starting a download. */
  @Remote('mediaSetupState')
  mediaSetupState(): LocalMediaJobState { return localMediaJobState() }

  /** Begin the allowlisted media install after the Settings consent gesture. */
  @Remote('startMediaSetup')
  startMediaSetup(request: { acceptTerms: boolean }): LocalMediaJobState { return startLocalMediaJob(request) }

  @Remote('strataMaintenanceState')
  strataMaintenanceState(): StrataJob { return strataJobState() }

  /**
   * Start an explicit allowlisted Settings maintenance operation.
   * @param request - Requested Strata maintenance action.
   * @returns Immediate job state; completion is reported separately.
   */
  @Remote('strataMaintenance')
  strataMaintenance(request: { action: StrataOperation }): StrataJob { return startStrataOperation(request.action) }

  /** Read the local Host hardware without changing configuration.
   * @returns Sanitized hardware inventory.
   */
  @Remote('hardwareState')
  async hardwareState(): Promise<HardwareInventorySnapshot> {
    return readHardwareInventory()
  }

  /**
   * Refresh the local model catalog and thinking capabilities when the runtime is idle.
   * @returns Sanitized Phoenix Local runtime and catalog state.
   */
  @Remote('localModelState')
  async localModelState(): Promise<PhoenixLocalModelSnapshot> {
    const local = await this.localModel
    const current = local.snapshot()
    if (['installing', 'starting', 'stopping'].includes(current.phase)) return publicLocalSnapshot(current)
    await local.refreshCatalog()
    return publicLocalSnapshot(await local.refreshThinking())
  }


  /**
   * Probe reusable OpenClaw connector sessions already present on this machine.
   * No token, credential path, or command output crosses the Host boundary.
   * @returns Secret-free OpenClaw Google/GitHub readiness.
   */
  @Remote('openClawConnectorState')
  openClawConnectorState(): OpenClawConnectorSnapshot {
    return this.openClawConnectors.snapshot()
  }

  /**
   * Search the public Official MCP Registry from the Host. The browser never
   * calls the registry directly, avoiding cross-origin failures and centralizing
   * timeout, cache, and provenance policy.
   * @param request - sanitized registry search query and result bound.
   * @returns normalized public registry search snapshot.
   */
  /**
   * Inspect external OpenClaw command readiness without executing plugins or capturing screens.
   * @returns Observed runtime compatibility and readiness.
   */
  @Remote('openClawRuntimeState')
  async openClawRuntimeState(): Promise<OpenClawRuntimeSnapshot> {
    return readOpenClawRuntimeSnapshot()
  }

  /**
   * Browse the official ClawHub registry even if the OpenClaw Gateway is offline.
   * @param request - Registry family, query and catalog options.
   * @returns Public catalog snapshot.
   */
  @Remote('clawHubCatalog')
  async clawHubCatalog(request: ClawHubCatalogRequest): Promise<ClawHubCatalogSnapshot> {
    return readClawHubCatalog(request)
  }

  /**
   * Inspect local ClawHub CLI and OpenClaw availability.
   * @returns Current toolchain and skill directory status.
   */
  @Remote('clawHubState')
  async clawHubState(): Promise<ClawHubState> {
    return clawHubState()
  }
  /**
   * Repair or update the managed ClawHub CLI on explicit request.
   * @returns Resulting toolchain state.
   */
  @Remote('prepareClawHubCli')
  async prepareClawHubCli(): Promise<ClawHubState> {
    return prepareClawHubCli()
  }

  /**
   * Install an explicitly selected skill, never auto-executing native plugins.
   * @param request - Skill identifier and family.
   * @returns Installation outcome.
   */
  @Remote('clawHubInstallSkill')
  async clawHubInstallSkill(request: ClawHubInstallRequest): Promise<ClawHubInstallReceipt> {
    if (request.family !== 'skill') throw new Error('Native ClawHub plugins require runtime review')
    return clawHubInstall(request)
  }

  /**
   * Install an explicitly selected native package disabled pending configuration.
   * @param request - Native code or bundle plugin identifier and family.
   * @returns Installation outcome.
   */
  @Remote('clawHubInstallPackage')
  async clawHubInstallPackage(request: ClawHubInstallRequest): Promise<ClawHubInstallReceipt> {
    if (request.family !== 'code-plugin' && request.family !== 'bundle-plugin') {
      throw new Error('Select a native plugin package for this operation')
    }
    return clawHubInstall(request)
  }

  /** Inspect the actual OpenClaw plugin runtime; no tool execution or account data. */
  /**
   * Inspect the trusted vault or environment for gateway credential readiness without disclosing its value.
   * @returns Redacted credential configuration status.
   */
  @Remote('openClawGatewayCredential')
  async openClawGatewayCredential(): Promise<OpenClawGatewayCredentialState> {
    const service = (this.ctx.get as (key: string) => unknown)('credentials') as {
      resolve(ref: CredentialRef): Promise<{ value: string } | undefined>
    } | undefined
    let configuredInVault = false
    try {
      configuredInVault = Boolean((await service?.resolve(credentialRef('PHOENIX_OPENCLAW_GATEWAY_TOKEN')))?.value)
    } catch { /* vault may be temporarily unavailable */ }
    return configuredInVault ? { configured: true, source: 'vault' }
      : Boolean(process.env.PHOENIX_OPENCLAW_GATEWAY_TOKEN ?? process.env.OPENCLAW_GATEWAY_TOKEN)
        ? { configured: true, source: 'environment' }
        : { configured: false, source: 'none' }
  }

  /**
   * Configure an owner-supplied operator token or explicitly prepare a local gateway handoff.
   * @param request - Trusted Settings credential configuration request.
   * @returns Redacted configuration outcome and optional pairing link.
   */
  @Remote('configureOpenClawGatewayCredential')
  async configureOpenClawGatewayCredential(
    request: OpenClawGatewayCredentialRequest,
  ): Promise<OpenClawGatewayCredentialState> {
    const service = (this.ctx.get as (key: string) => unknown)('credentials') as {
      set(ref: CredentialRef, value: string): Promise<void>
    } | undefined
    if (service === undefined) throw new Error('PHOENIX credential vault is unavailable')
    if (request.auto === true) {
      const handoff = await prepareLocalOpenClawGateway()
      if (handoff.token !== undefined) {
        await service.set(credentialRef('PHOENIX_OPENCLAW_GATEWAY_TOKEN'), handoff.token)
        return { configured: true, source: 'vault', authorizationUrl: handoff.authorizationUrl }
      }
      // Browser pairing can succeed even when OpenClaw intentionally hides
      // a SecretRef-managed shared operator token from external clients.
      const existing = await this.openClawGatewayCredential()
      return { ...existing, authorizationUrl: handoff.authorizationUrl }
    }
    if (typeof request.token !== 'string' || request.token.length < 16
      || request.token.length > 2048 || /[\u0000-\u0020\u007f]/u.test(request.token)) {
      throw new Error('Invalid OpenClaw Gateway credential')
    }
    await service.set(credentialRef('PHOENIX_OPENCLAW_GATEWAY_TOKEN'), request.token)
    return { configured: true, source: 'vault' }
  }

  /**
   * Read the current OpenClaw conversation state.
   * @returns Conversation snapshot.
   */
  @Remote('openClawConversation')
  openClawConversation(): OpenClawConversationSnapshot { return this.openClawChat.snapshot() }

  /**
   * Configure the selected OpenClaw engine and endpoint.
   * @param request - Engine mode, agent and port configuration.
   * @returns Updated conversation snapshot.
   */
  @Remote('configureOpenClawEngine')
  configureOpenClawEngine(request: OpenClawEngineConfig): OpenClawConversationSnapshot {
    return this.openClawChat.configure(request)
  }

  /**
   * Probe availability of the configured engine.
   * @returns Availability result.
   */
  @Remote('checkOpenClawEngine')
  async checkOpenClawEngine(): Promise<{ available: boolean }> {
    return { available: await this.openClawChat.available() }
  }

  /**
   * Start a text request in the selected conversation thread.
   * @param request - Thread identifier and user text.
   * @returns Immediate conversation snapshot.
   */
  @Remote('sendOpenClawConversation')
  sendOpenClawConversation(request: OpenClawConversationSend): OpenClawConversationSnapshot {
    return this.openClawChat.start(request)
  }

  /**
   * Start a fresh OpenClaw conversation thread.
   * @returns New conversation snapshot.
   */
  @Remote('newOpenClawConversation')
  newOpenClawConversation(): OpenClawConversationSnapshot { return this.openClawChat.newThread() }

  /**
   * Cancel the current OpenClaw conversation operation.
   * @returns Updated conversation snapshot.
   */
  @Remote('cancelOpenClawConversation')
  cancelOpenClawConversation(): OpenClawConversationSnapshot { return this.openClawChat.cancel() }

  /**
   * Read observed OpenClaw plugin routing and credential readiness.
   * @returns Routing snapshot with credential configuration status.
   */
  @Remote('openClawPluginTools')
  async openClawPluginTools(): Promise<OpenClawRoutingSnapshot> {
    const [snapshot, credential] = await Promise.all([
      readOpenClawRouting(), this.openClawGatewayCredential(),
    ])
    return { ...snapshot, gatewayCredentialConfigured: credential.configured }
  }

  /**
   * Apply an owner-approved routing decision for one native plugin tool.
   * @param request - Plugin, tool and approval decision.
   * @returns Updated routing snapshot.
   */
  @Remote('setOpenClawPluginTool')
  async setOpenClawPluginTool(request: OpenClawRoutingRequest): Promise<OpenClawRoutingSnapshot> {
    const [snapshot, credential] = await Promise.all([
      setOpenClawRoutingPermission(request), this.openClawGatewayCredential(),
    ])
    return { ...snapshot, gatewayCredentialConfigured: credential.configured }
  }

  /**
   * Explicitly activate or deactivate an installed native plugin.
   * @param request - Plugin identifier and desired activation state.
   * @returns Updated routing snapshot.
   */
  @Remote('setOpenClawPluginEnabled')
  async setOpenClawPluginEnabled(request: OpenClawPluginActivationRequest): Promise<OpenClawRoutingSnapshot> {
    const [snapshot, credential] = await Promise.all([
      setOpenClawPluginEnabled(request), this.openClawGatewayCredential(),
    ])
    return { ...snapshot, gatewayCredentialConfigured: credential.configured }
  }

  /**
   * Read only Blender Lab's local requirements. Installation and permission to
   * execute model-supplied Python remain explicit user actions.
   * @returns Host-side booleans for Blender, uvx and the local add-on bridge.
   */
  @Remote('blenderLocalState')
  async blenderLocalState(): Promise<BlenderLocalState> {
    return readBlenderLocalState()
  }

  /**
   * Read live anatomy connector installation status without exporting patient data.
   * @returns Connector inventory and installation progress.
   */
  @Remote('anatomyConnectors')
  anatomyConnectors():AnatomyConnectorSnapshot {
    return readAnatomyConnectors()
  }

  /**
   * Start an allowlisted local anatomy connector installation from trusted Settings.
   * @param request - Explicit connector installation target.
   * @returns Immediate installation admission receipt.
   */
  @Remote('installAnatomyConnector')
  installAnatomyConnector(request:AnatomyConnectorInstallRequest):AnatomyConnectorInstallReceipt {
    return installAnatomyConnector(request.id)
  }

  /**
   * Search the official MCP registry through the Host.
   * @param request - Registry query and result bounds.
   * @returns Normalized public registry search snapshot.
   */
  @Remote('searchMcpRegistry')
  async searchMcpRegistry(request: McpRegistrySearchRequest): Promise<McpRegistrySearchSnapshot> {
    return searchOfficialMcpRegistry(request)
  }


  /**
   * Return the current MCP lifecycle plus PHOENIX-managed remote connectors.
   * The projection excludes credentials, headers, provider errors, and local paths.
   * @returns Secret-free connector hub state for Settings.
   */
  @Remote('mcpConnectorHubState')
  async mcpConnectorHubState(): Promise<McpConnectorHubSnapshot> {
    const service = (this.ctx.get as (name: string) => unknown)('mcpConnectors') as
      | { list(): readonly McpConnectorRuntimeEntry[] }
      | undefined
    const runtime = service === undefined ? [] : service.list().map(entry => ({
      serverName: entry.serverName,
      transport: entry.transport,
      status: entry.status,
      toolNames: [...entry.toolNames],
      ...(entry.reasonCode === undefined ? {} : { reasonCode: entry.reasonCode }),
    }))
    try {
      return { runtime, managed: [...await this.managedMcp.snapshot()] }
    } catch {
      // Repair even if corruption was written while PHOENIX was already open.
      // The strict validator quarantines the original before preserving rows.
      // Do not include raw patch data, URLs or credentials in UI/Host logs.
      try {
        const recovery = await this.managedMcp.recoverInvalidOverlay()
        if (recovery.backupCreated) {
          this.ctx.logger.warn(`recovered ${recovery.recovered} valid managed MCP rows; quarantined ${recovery.quarantined} invalid row(s)`)
        }
        return { runtime, managed: [...await this.managedMcp.snapshot()] }
      } catch {
        this.ctx.logger.warn('managed MCP inventory unavailable; live connectors remain visible')
        // Keep the validated Typert response shape; never export raw overlay.
        return { runtime, managed: [] }
      }
    }
  }

  /**
   * Ask one already-registered MCP runtime to reconnect immediately.
   * The browser supplies only the stable server namespace; no URL, credential,
   * command, header, or provider detail crosses this boundary.
   * @param request - MCP server namespace currently present in the live registry.
   * @returns Whether a live connector accepted the reconnect request.
   */
  @Remote('reconnectMcpConnector')
  reconnectMcpConnector(request: { serverName: string }): { accepted: boolean } {
    const serverName = request.serverName.trim()
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(serverName)) {
      throw new Error('invalid MCP server name')
    }
    const service = (this.ctx.get as (name: string) => unknown)('mcpConnectors') as
      | { reconnect(serverName: string): boolean }
      | undefined
    return { accepted: service?.reconnect(serverName) ?? false }
  }

  /**
   * Install one registry-listed Streamable HTTP MCP after Host-side revalidation.
   * Browser arguments cannot supply a URL, executable, environment, or headers.
   * @param request - Exact registry identity selected from a search result.
   * @returns Idempotent managed connector installation receipt.
   */
  @Remote('installMcpRegistryServer')
  async installMcpRegistryServer(request: McpRegistryInstallRequest): Promise<McpRegistryInstallReceipt> {
    return this.managedMcp.install(request)
  }

  /**
   * Install one Host-curated MCP whose endpoint is pinned in Phoenix code.
   * Browser input selects only a known connector id and can never supply a URL.
   * @param request - Exact curated connector id.
   * @returns Idempotent managed connector installation receipt.
   */
  @Remote('installCuratedMcpConnector')
  async installCuratedMcpConnector(request: CuratedMcpInstallRequest): Promise<McpRegistryInstallReceipt> {
    return this.managedMcp.installCuratedMcp(request.connectorId)
  }

  /**
   * Remove one exact PHOENIX-managed MCP from persistence and the live Loader.
   * The browser supplies only the managed entry id.
   * @param request - Exact PHOENIX-managed entry id to remove.
   * @returns Persistent/live removal result.
   */
  @Remote('removeManagedMcpConnector')
  async removeManagedMcpConnector(request: ManagedMcpEntryRequest): Promise<ManagedMcpRemoveReceipt> {
    return this.managedMcp.remove(request)
  }

  /**
   * Repair one PHOENIX-managed MCP strictly from its persisted trusted source.
   * No browser-provided URL, package, command, or environment is accepted.
   * @param request - Exact PHOENIX-managed entry id to repair.
   * @returns Managed connector installation receipt after trusted re-resolution.
   */
  @Remote('repairManagedMcpConnector')
  async repairManagedMcpConnector(request: ManagedMcpEntryRequest): Promise<McpRegistryInstallReceipt> {
    return this.managedMcp.repair(request)
  }

  /**
   * List optional sports connector credential metadata without exposing secret values.
   * @returns Redacted provider credential states.
   */
  @Remote('sportsApiKeyStates')
  async sportsApiKeyStates():Promise<SportsApiKeyState[]>{
    return sportsApiKeyStates(this.ctx)
  }

  /**
   * Store an owner-entered sports API key only in the secure vault.
   * @param request - Allowlisted provider identifier and supplied key.
   * @returns Redacted updated credential state.
   */
  @Remote('saveSportsApiKey')
  async saveSportsApiKey(request:SportsApiKeySaveRequest):Promise<SportsApiKeyState>{
    return saveSportsApiKey(this.ctx,request.id,request.apiKey)
  }

  /**
   * Remove a vault-owned sports API credential.
   * @param request - Exact allowlisted provider identifier.
   * @returns Redacted updated credential state.
   */
  @Remote('removeSportsApiKey')
  async removeSportsApiKey(request:SportsApiKeySelectRequest):Promise<SportsApiKeyState>{
    return removeSportsApiKey(this.ctx,request.id)
  }

  /**
   * Probe a sports provider without exposing the key to the client or model.
   * @param request - Exact allowlisted provider identifier.
   * @returns Redacted verification state.
   */
  @Remote('verifySportsApiKey')
  async verifySportsApiKey(request:SportsApiKeySelectRequest):Promise<SportsApiKeyState>{
    return verifySportsApiKey(this.ctx,request.id)
  }

  /**
   * Read The Odds API vault status through its zero-credit sports catalog.
   * @returns Secret-free connector state.
   */
  @Remote('theOddsApiState')
  async theOddsApiState():Promise<OddsApiConnectorState>{
    return theOddsApiConnectorState(this.ctx)
  }

  /**
   * Store an owner-entered The Odds API key in the Host vault.
   * @param request - Provider API key supplied by trusted Settings.
   * @returns Redacted connector configuration outcome.
   */
  @Remote('configureTheOddsApi')
  async configureTheOddsApi(request:{ apiKey:string }):Promise<OddsApiConnectorState>{
    return configureTheOddsApiConnector(this.ctx,request.apiKey)
  }

  /**
   * Remove the vault-owned Odds API key without modifying the environment.
   * @returns Updated redacted connector state.
   */
  @Remote('disconnectTheOddsApi')
  async disconnectTheOddsApi():Promise<OddsApiConnectorState>{
    return disconnectTheOddsApiConnector(this.ctx)
  }

  /** Describe the configured Telegram bot without revealing its token.
   * @returns Secret-free Telegram bot status.
   */
  @Remote('telegramBotState')
  async telegramBotState(): Promise<TelegramBotSnapshot> {
    this.telegram.start()
    return readTelegramBotState(this.ctx, this.telegram)
  }

  /** Verify with Telegram getMe *before* persisting the supplied bot token.
   * @param request - Bot token submitted to the secure configuration endpoint.
   * @returns Verified Telegram bot status without exposing the token.
   */
  @Remote('configureTelegramBot')
  async configureTelegramBot(request: { token: string }): Promise<TelegramBotSnapshot> {
    return saveTelegramBot(this.ctx, request.token, this.telegram)
  }

  /** Issue an ephemeral owner-linking code; only a private chat presenting it may issue tasks.
   * @returns One-time pairing code and its validity in seconds.
   */
  @Remote('telegramPairingCode')
  async telegramPairingCode(): Promise<{ code: string; expiresInSeconds: number }> {
    this.telegram.start()
    return { code: await this.telegram.pairing(), expiresInSeconds: 900 }
  }

  /** Forget the local Telegram credential without issuing a Telegram-side token revocation.
   * @returns Disconnected Telegram bot status.
   */
  @Remote('disconnectTelegramBot')
  async disconnectTelegramBot(): Promise<TelegramBotSnapshot> {
    return removeTelegramBot(this.ctx, this.telegram)
  }

  /**
   * Read the official Binance Agent OS connector state for in-process policy
   * consumers. This is intentionally not a browser Remote: real activation is
   * mediated by the HARDNESS approval tool rather than a silent Settings call.
   * @returns Secret-free pinned connector lifecycle.
   */
  async binanceAgentOsState(): Promise<{
    configured: boolean
    status?: McpConnectorRuntimeEntry['status']
    reasonCode?: McpConnectorRuntimeEntry['reasonCode']
    toolNames: readonly string[]
  }> {
    const managed = await this.managedMcp.snapshot()
    const configured = managed.some(connector =>
      connector.serverName === BINANCE_AGENT_OS_SERVER_NAME || connector.url === BINANCE_AGENT_OS_URL)
    const registry = (this.ctx.get as (name: string) => unknown)('mcpConnectors') as
      | { list(): readonly McpConnectorRuntimeEntry[] }
      | undefined
    const runtime = registry?.list().find(entry => entry.serverName === BINANCE_AGENT_OS_SERVER_NAME)
    return {
      configured,
      toolNames: runtime?.status === 'ready' ? [...runtime.toolNames] : [],
      ...(runtime === undefined ? {} : {
        status: runtime.status,
        ...(runtime.reasonCode === undefined ? {} : { reasonCode: runtime.reasonCode }),
      }),
    }
  }

  /**
   * Request a safe reconnect for the already-installed official Binance MCP.
   * Does not authorize scopes, refresh grants silently, or place orders.
   * @returns Whether an existing live MCP connector accepted the request.
   */
  async reconnectBinanceAgentOs(): Promise<{ accepted: boolean }> {
    const state = await this.binanceAgentOsState()
    if (!state.configured) return { accepted: false }
    const registry = (this.ctx.get as (name: string) => unknown)('mcpConnectors') as
      | { reconnect(serverName: string): boolean }
      | undefined
    return { accepted: registry?.reconnect(BINANCE_AGENT_OS_SERVER_NAME) ?? false }
  }

  /**
   * Activate the pinned official Binance Agent OS MCP after the model-facing
   * approval boundary has been satisfied. This method never places an order.
   * @returns Idempotent managed MCP receipt.
   */
  async enableBinanceAgentOs(): Promise<McpRegistryInstallReceipt> {
    const receipt = await this.managedMcp.installBinanceAgentOs()
    // An already-installed row is not evidence of a live MCP. Ask the owning
    // registered client to reconnect when it lost its transport or tools.
    // Auth-required stays explicit: only a user can complete browser OAuth.
    if (receipt.status === 'already-installed') {
      const snapshot = await this.binanceAgentOsState()
      if (snapshot.status === 'disconnected' || snapshot.status === 'failed'
        || snapshot.status === 'ready' && snapshot.toolNames.length === 0) {
        await this.reconnectBinanceAgentOs()
      }
    }
    return receipt
  }

  /**
   * Remove the managed Binance Agent OS route so PAPER mode cannot accidentally
   * retain real-account tools from an earlier session.
   * @returns Whether a managed Binance Agent OS entry was removed.
   */
  async disableBinanceAgentOs(): Promise<{ disabled: boolean }> {
    return { disabled: await this.managedMcp.removeBinanceAgentOs() }
  }

  /**
   * Repair the managed official OAuth MCP using its pinned endpoint, without
   * deleting the user's separately stored Binance authorization grant.
   * @returns New Loader receipt; actual connectivity must be reverified.
   */
  async repairBinanceAgentOs(): Promise<McpRegistryInstallReceipt> {
    return this.managedMcp.repairBinanceAgentOs()
  }

  /**
   * Read the official X MCP bundle state without exposing OAuth application secrets.
   * @returns Secret-free credential presence plus API/Docs connector lifecycle.
   */
  @Remote('xMcpState')
  async xMcpState(): Promise<{
    clientIdConfigured: boolean
    clientSecretConfigured: boolean
    api: {
      configured: boolean
      status?: McpConnectorRuntimeEntry['status']
      reasonCode?: McpConnectorRuntimeEntry['reasonCode']
    }
    phoenixApi: {
      configured: boolean
      status?: McpConnectorRuntimeEntry['status']
      reasonCode?: McpConnectorRuntimeEntry['reasonCode']
    }
    docs: {
      configured: boolean
      status?: McpConnectorRuntimeEntry['status']
      reasonCode?: McpConnectorRuntimeEntry['reasonCode']
    }
  }> {
    const credentials = (this.ctx.get as (name: string) => unknown)('credentials') as
      | { describe(ref: string): Promise<{ configured: boolean }> }
      | undefined
    const [clientIdConfigured, clientSecretConfigured] = credentials === undefined
      ? [false, false]
      : await Promise.all([
        credentials.describe(X_CLIENT_ID_REF).then(info => info.configured),
        credentials.describe(X_CLIENT_SECRET_REF).then(info => info.configured),
      ])
    const managed = await this.managedMcp.snapshot()
    const apiConfigured = managed.some(connector => connector.serverName === X_API_MCP_SERVER_NAME)
    const phoenixApiConfigured = managed.some(connector =>
      connector.serverName === X_PHOENIX_API_MCP_SERVER_NAME)
    const docsConfigured = managed.some(connector => connector.serverName === X_DOCS_MCP_SERVER_NAME)
    const registry = (this.ctx.get as (name: string) => unknown)('mcpConnectors') as
      | { list(): readonly McpConnectorRuntimeEntry[] }
      | undefined
    const apiRuntime = registry?.list().find(entry => entry.serverName === X_API_MCP_SERVER_NAME)
    const phoenixApiRuntime = registry?.list().find(entry =>
      entry.serverName === X_PHOENIX_API_MCP_SERVER_NAME)
    const docsRuntime = registry?.list().find(entry => entry.serverName === X_DOCS_MCP_SERVER_NAME)
    const runtimeState = (configured: boolean, runtime: McpConnectorRuntimeEntry | undefined) => ({
      configured,
      ...(runtime === undefined ? {} : {
        status: runtime.status,
        ...(runtime.reasonCode === undefined ? {} : { reasonCode: runtime.reasonCode }),
      }),
    })
    return {
      clientIdConfigured,
      clientSecretConfigured,
      api: runtimeState(apiConfigured, apiRuntime),
      phoenixApi: runtimeState(phoenixApiConfigured, phoenixApiRuntime),
      docs: runtimeState(docsConfigured, docsRuntime),
    }
  }

  /**
   * Activate the exact official X API xurl bridge and X Docs MCP pair.
   * @param options - X identity selection and optional cached-account username.
   * @returns Idempotent receipts for both pinned connectors.
   */
  @Remote('enableXMcp')
  async enableXMcp(options: { identity?: XMcpIdentity; username?: string }): Promise<{
    api: McpRegistryInstallReceipt
    docs: McpRegistryInstallReceipt
  }> {
    return this.managedMcp.installXMcp(options)
  }

  /**
   * Store X Developer App credentials only through trusted Settings and the Host credential provider.
   * @param request - X application client identifier and secret.
   * @returns Confirmation flags without credential values.
   */
  @Remote('configureXDeveloperApplication')
  async configureXDeveloperApplication(request: {
    clientId: string
    clientSecret: string
  }): Promise<{ saved: true; clientIdConfigured: true; clientSecretConfigured: true }> {
    if (typeof request.clientId !== 'string'
      || !/^[A-Za-z0-9_-]{5,256}$/u.test(request.clientId)
      || typeof request.clientSecret !== 'string'
      || request.clientSecret.length < 8 || request.clientSecret.length > 2048
      || /\s/u.test(request.clientSecret)) {
      throw new Error('Credenciales de aplicación X incompletas o inválidas.')
    }
    const credentials = (this.ctx.get as (name: string) => unknown)('credentials') as
      | { set(ref: CredentialRef, value: string): Promise<void> }
      | undefined
    if (credentials === undefined) {
      throw new Error('El almacén seguro de credenciales no está disponible en este Host.')
    }
    await credentials.set(credentialRef(X_CLIENT_ID_REF), request.clientId)
    await credentials.set(credentialRef(X_CLIENT_SECRET_REF), request.clientSecret)
    return { saved: true, clientIdConfigured: true, clientSecretConfigured: true }
  }

  /**
   * Remove only the PHOENIX-managed X API and X Docs connector rows.
   * @returns Whether one or more X MCP rows were removed.
   */
  async disableXMcp(): Promise<{ disabled: boolean }> {
    return { disabled: await this.managedMcp.removeXMcp() }
  }

  /**
   * Return Jev setup state without exposing the stored API key.
   * @returns Secret-free configured, credential, and runtime status.
   */
  @Remote('jevMcpState')
  async jevMcpState(): Promise<JevMcpSnapshot> {
    const credentials = (this.ctx.get as (name: string) => unknown)('credentials') as
      | { describe(ref: string): Promise<{ configured: boolean }> }
      | undefined
    const credentialConfigured = credentials === undefined
      ? false
      : (await credentials.describe(JEV_API_KEY_REF)).configured
    const managed = await this.managedMcp.snapshot()
    const configured = managed.some(connector => connector.serverName === JEV_MCP_SERVER_NAME)
    const registry = (this.ctx.get as (name: string) => unknown)('mcpConnectors') as
      | { list(): readonly McpConnectorRuntimeEntry[] }
      | undefined
    const runtime = registry?.list().find(entry => entry.serverName === JEV_MCP_SERVER_NAME)
    return {
      configured,
      credentialConfigured,
      ...(runtime === undefined ? {} : {
        status: runtime.status,
        ...(runtime.reasonCode === undefined ? {} : { reasonCode: runtime.reasonCode }),
      }),
    }
  }

  /**
   * Store the Jev key in PHOENIX credentials and activate the pinned optional MCP.
   * The secret never enters the managed loader overlay.
   * @param _request - Retired Jev setup request retained only for wire compatibility.
   * @returns Installation receipt for the pinned Jev connector.
   */
  @Remote('configureJevMcp')
  async configureJevMcp(_request: JevMcpConfigureRequest): Promise<McpRegistryInstallReceipt> {
    throw new Error('Jev integration is retired because new Jev accounts are unavailable; PHOENIX uses native routing instead')
  }

  /**
   * Install the selected local model and pinned runtime after cryptographic verification.
   * @param request - Local-model installation request.
   * @returns Updated sanitized Phoenix Local state.
   */
  @Remote('installLocalModel')
  async installLocalModel(request: PhoenixLocalModelRequest): Promise<PhoenixLocalModelSnapshot> {
    const local = await this.localModel
    return publicLocalSnapshot(local.beginInstall ? local.beginInstall(request.modelId) : await local.install(request.modelId))
  }

  /**
   * Start Phoenix Local now, regardless of whether a chat has requested it yet.
   * @returns Updated sanitized Phoenix Local state.
   */
  @Remote('startLocalModel')
  async startLocalModel(): Promise<PhoenixLocalModelSnapshot> {
    return publicLocalSnapshot(await (await this.localModel).start())
  }

  /**
   * Stop local inference while leaving the Phoenix Host itself running.
   * @returns Updated sanitized Phoenix Local state.
   */
  /** In-process expert tools only; no arbitrary process or qualification RPC. */
  localExpertStatus(signal: AbortSignal) { return this.localExperts.status(signal) }

  async executeLocalExpert(call: HostExpertCall, signal: AbortSignal): Promise<HostExpertResult> {
    return await this.localExperts.executeForAuthorizedRequest(call, signal)
  }

  /** Local operator qualification harness only; deliberately not a language-model tool or Remote method. */
  qualifyLocalExpert(id: ExpertId, modality: ExpertModality, signal: AbortSignal) {
    return this.localExperts.qualifyGpu(id, modality, signal)
  }

  /** Host-only bridge, not exposed to RPC callers. */
  fluxGpuConfigured(): boolean { return !qwenImagePreferred() && configuredFluxRoot() !== undefined }

  /** Admit FLUX only after the same Strata model cedes the GPU. */
  async generateFluxImage(args: FluxImageInput, signal: AbortSignal): Promise<Buffer> {
    if (qwenImagePreferred()) throw new Error('El perfil de imágenes requiere Qwen-Image.')
    const root = configuredFluxRoot()
    if (root === undefined) throw new Error('FLUX GPU no está configurado.')
    const local = await this.localModel
    if (!local.withImageGpuTurn) throw new Error('Strata no puede ceder la GPU de manera segura.')
    const worker = await loadFluxWorker()
    const { profile } = await worker.preflightFluxGpuRequest(root, args, signal)
    return await local.withImageGpuTurn(() => worker.runFluxGpu(root, args, signal, undefined, profile), signal)
  }

  /** Host-only actor voice artifact; never routes to interactive speech or RPC. */
  async generateQwenVoiceArtifact(input: QwenVoiceArtifactInput, signal: AbortSignal): Promise<QwenVoiceArtifactReceipt> {
    return await renderQwenVoiceArtifact(await this.localModel, input, signal)
  }
  /** Owner-selected local image preference. */
  qwenImagePreferred(): boolean { return qwenImagePreferred() }
  fluxImagePreferred(): boolean { return fluxImagePreferred() }
  fluxImageModel(): string { return configuredFluxModel() }
  async fluxImageStatus():Promise<'no_configurado'|'archivos_incompletos'|'archivos_presentes'>{
    const root=configuredFluxRoot()
    if(!root)return 'no_configurado'
    try{await (await loadFluxWorker()).verifyFluxInstall(root);return 'archivos_presentes'}
    catch{return 'archivos_incompletos'}
  }

  /** Read local Qwen image file presence without loading any model. */
  qwenImageTrialStatus(): ReturnType<typeof qwenImageTrialStatus> { return qwenImageTrialStatus() }

  /** Host-only, opt-in Qwen-Image GPU trial. */
  async generateQwenTrialImage(
    args: { prompt: string; seed: number; width: number; height: number; reference?: Blob },
    signal: AbortSignal,
  ): Promise<Buffer> {
    const root = configuredQwenTrialRoot()
    if (root === undefined) throw new Error('Qwen-Image trial is not configured.')
    const local = await this.localModel
    if (!local.withImageGpuTurn) throw new Error('Strata cannot safely release the GPU.')
    const worker = await loadQwenTrialWorker()
    const files = await worker.verifyQwenTrial(root, signal, args.reference !== undefined)
    return await local.withImageGpuTurn(
      () => worker.runQwenTrial(root, files, args, signal), signal, { publishBeforeRestore: true },
    )
  }


  hybridVideoAvailable(): boolean { return configuredRef2vaRoot() !== undefined }
  guidedShortVoiceCandidateAvailable(): Promise<boolean> { return localNikoGuidedShortCandidateEnabled() }

  videoModelProfile(): string | undefined {
    try {
      const requested = configuredRef2vaProfile().id
      return requested === singularityH3Profile || requested === originalH3Profile || configuredRef2vaRoot() ? requested : undefined
    } catch { return undefined }
  }

  localH3Configured(): boolean {
    if ([singularityH3Profile,originalH3Profile].includes(this.videoModelProfile()??'') && !configuredRef2vaRoot()) return false
    return localVideoMediaReady()
  }

  async generateLocalH3(brief: { imagePrompt: string; videoPrompt: string } | Plan, signal: AbortSignal, preview?: NikoPreviewSink) {
    const opening = directShots(brief)[0]
    if (!('scenes' in brief) && opening) brief = { ...brief, videoPrompt: opening.direction }
    const profile = configuredRef2vaProfile()
    const requestedRef2va = configuredRef2vaRoot()
    if('scenes' in brief&&brief.standaloneSingle15){
      if(profile.id!==singularityH3Profile||!requestedRef2va)throw Error('La prueba single15 requiere Singularity Ref2VA local; no se inicia otro video.')
      const local=await this.localModel,ref=await loadRef2vaWorker()
      const media=await ref.verifyRef2va(requestedRef2va,signal,profile)
      return await generateLocalNgSingle15(brief,local,signal,media,preview)
    }
    if('scenes' in brief&&brief.standalonePreencoderResume){
      if(brief.standaloneReview||brief.standaloneRepair||brief.standaloneMemoryQualification||brief.durationSeconds!==60
        ||profile.id!==singularityH3Profile||!requestedRef2va||!await localNgDirectorEnabled(60))
        throw Error('No hay reanudacion local exacta de 60s; no se inicia otro render.')
      const local=await this.localModel,ref=await loadRef2vaWorker()
      const media=await ref.verifyRef2va(requestedRef2va,signal,profile)
      return await generateLocalNg(brief,local,signal,async()=>{throw Error('Reanudacion: no se permite regenerar referencias.')},media,preview)
    }
    if('scenes' in brief&&brief.standaloneMemoryQualification){
      if(brief.standaloneReview||brief.standaloneRepair||brief.durationSeconds!==16||profile.id!==singularityH3Profile
        ||!requestedRef2va||!await localNgDirectorEnabled(16))
        throw Error('La calificacion local de memoria no esta disponible. No se inicia otro render.')
      const local=await this.localModel,ref=await loadRef2vaWorker()
      const media=await ref.verifyRef2va(requestedRef2va,signal,profile)
      return await generateLocalNg(brief,local,signal,async()=>{throw Error('Calificacion de memoria: no se permite regenerar referencias.')},media,preview)
    }
    if('scenes' in brief&&brief.standaloneRepair&&brief.durationSeconds===16){
      if(profile.id!==singularityH3Profile||!requestedRef2va||!await localNgDirectorEnabled(16)||!await ngSavedRetakeEligible(brief))
        throw Error('La ultima toma de 16 segundos no tiene calificacion local para retoma selectiva; no se inicia otro video.')
      const local=await this.localModel,ref=await loadRef2vaWorker()
      const media=await ref.verifyRef2va(requestedRef2va,signal,profile)
      return await generateLocalNg(brief,local,signal,async()=>{throw Error('No se permite regenerar la referencia original.')},media,preview)
    }
    if('scenes' in brief&&brief.standaloneRepair&&(![singularityH3Profile,originalH3Profile].includes(profile.id)||!requestedRef2va||!await localNikoDirectorEnabled()))
      throw Error('El director local de revisión está indisponible; no se regenerarán tomas.')
    if (profile.id===originalH3Profile&&(!requestedRef2va||!await localNikoDirectorEnabled()))
      throw Error('El perfil original AnyFlow2 necesita sus pesos y director local calificados; no se usará otro modelo.')
    if (profile.id === singularityH3Profile && requestedRef2va === undefined) {
      throw Error('Singularity está seleccionado pero no se encontró su instalación; no se sustituyó el modelo.')
    }
    if('scenes' in brief&&brief.standaloneReview){
      if(profile.id!==singularityH3Profile||!requestedRef2va||!await localNgDirectorEnabled(brief.durationSeconds))
        throw Error('No esta disponible el revisor del candidato NG. No se inicia otro render.')
      const local=await this.localModel,ref=await loadRef2vaWorker()
      const media=await ref.verifyRef2va(requestedRef2va,signal,profile)
      return await generateLocalNg(brief,local,signal,async()=>{throw Error('Revision de solo lectura: no se permite generar referencias.')},media,preview)
    }
    // The 12/3 and 16/4 four-second clocks are NG-only. Ordinary shot plans
    // retain the existing route; a special clock must qualify before setup.
    if ('scenes' in brief) await assertNgEditorialClock(brief, {
      singularity: profile.id === singularityH3Profile,
      ref2vaAvailable: requestedRef2va !== undefined,
      eligible: async () => ngQualificationEligible(brief) || await ngSavedRetakeEligible(brief),
      enabled: localNgDirectorEnabled,
    })
    // Never let the experimental six-cut clock fall through to Niko/legacy.
    // The Host, not model arguments, owns and revalidates the exact qualification.
    if('scenes' in brief&&brief.durationSeconds===24&&brief.scenes.length===6){
      if(profile.id!==singularityH3Profile||!requestedRef2va||!ngQualificationEligible(brief)||!await localNgDirectorEnabled(24))
        throw Error('El perfil local calificado de 24 segundos y seis tomas no esta disponible. No se inicia otro render.')
    }
    const useFlux=fluxImagePreferred()
    const primaryFluxRoot=useFlux?configuredFluxRoot():undefined
    if(useFlux&&!primaryFluxRoot)throw Error('FLUX principal no configurado; no se usara otro motor.')
    const root = useFlux?undefined:configuredQwenTrialRoot()
    if ((!primaryFluxRoot&&root===undefined) || !this.localH3Configured()) {
      const setup = setupMissingMediaForVideo()
      if (setup.phase === 'running') {
        throw new Error('PHOENIX está descargando los archivos que faltan. Consulta Ajustes → Modelos.')
      }
      if (setup.phase === 'missing' || setup.phase === 'error') {
        throw new Error('Abre Ajustes → Modelos → Video e imágenes locales para aceptar las licencias o reanudar la instalación.')
      }
      throw new Error('El generador local de video no está disponible en este despliegue.')
    }
    const local = await this.localModel
    if (!local.withImageGpuTurn) throw new Error('Strata no puede ceder la GPU de manera segura.')
    const primaryFluxWorker=primaryFluxRoot?await loadFluxWorker():undefined
    const primaryFluxProfile=primaryFluxWorker&&primaryFluxRoot
      ?(await primaryFluxWorker.verifyFluxInstall(primaryFluxRoot)).profile:undefined
    const worker = root?await loadQwenTrialWorker():undefined
    const files = worker&&root?await worker.verifyQwenTrial(root,signal):undefined
    const drawImage=async(input:FluxImageInput,editing=false)=>{
      if(primaryFluxWorker&&primaryFluxRoot)return primaryFluxWorker.runFluxGpu(primaryFluxRoot,input,signal,undefined,primaryFluxProfile)
      if(!worker||!root||!files)throw Error('Motor de imagen local no disponible.')
      const selected=editing?await worker.verifyQwenTrial(root,signal,true):files
      return worker.runQwenTrial(root,selected,input,signal)
    }
    const ref2vaRoot = requestedRef2va
    if ('scenes' in brief && brief.guideWav !== undefined && (
      ref2vaRoot === undefined || brief.dialogue !== undefined || brief.series !== undefined
      || brief.scenes.length !== 1 || brief.durationSeconds < 5 || brief.durationSeconds > 15
    )) throw Error('La guía WAV requiere MiniMax híbrido y una sola toma de 5 a 15 segundos sin doblaje.')
    const speakerDirection = 'scenes' in brief ? h3SpeakerVisualDirection(brief.nativeAudio?.speakerAppearance) : ''
    const draw = () => drawImage({
      prompt: [opening?.staging, speakerDirection, brief.imagePrompt].filter(Boolean).join(' '), width: 1536, height: 1024, seed: 42,
    })
    if (ref2vaRoot === undefined) {
      if ('scenes' in brief && (brief.durationSeconds !== 5 || brief.scenes.some(Boolean))) throw Error('El montaje por tomas requiere el perfil híbrido Ref2VA.')
      const video = await verifyLocalH3(signal)
      return local.withImageGpuTurn(async () => renderLocalH3(video, await draw(), brief.videoPrompt, signal), signal)
    }
    const ref = await loadRef2vaWorker()
    const media = await ref.verifyRef2va(ref2vaRoot, signal, profile)
    if('scenes' in brief&&brief.actorVoiceGuide&&(profile.id!==originalH3Profile||!await localNikoDirectorEnabled()))throw Error('La prueba de voz requiere el director Original local; no habrá sustitución.')
    if ('scenes' in brief && profile.id === singularityH3Profile && !brief.artReferences?.length && !brief.universalCast && (ngQualificationEligible(brief)||await ngSavedRetakeEligible(brief)) && await localNgDirectorEnabled(brief.durationSeconds)) {
      return await generateLocalNg(brief, local, signal, draw, media, preview)
    }
    if('scenes' in brief&&brief.durationSeconds===24&&brief.scenes.length===6)
      throw Error('La calificacion de seis tomas cambio antes de la generacion. No se usara otro director.')
    if ('scenes' in brief) assertNgEditorialClockBeforeFallback(brief)
    if ('scenes' in brief && await localNikoDirectorEnabled()) {
      if (![singularityH3Profile,originalH3Profile].includes(profile.id)) throw Error('El director activo requiere un perfil Ref2VA validado.')
      const hasCuts=brief.scenes.slice(1).some(scene=>/^\s*\[(?:cut|scene change)\]/iu.test(scene))
      const editing=Boolean(hasCuts||brief.artReferences?.length||brief.universalCast)
      const drawScene=async(input:DrawSceneInput)=>{
        const art=input.artReferences??[]
        const composite=art.length>0||!!input.universalCast||!!input.continuityReference||!!input.designReference||input.references.length>1
        const units=[...input.references.map(r=>({ ...r,role:input.continuityReference?'composition':'character' })),...art.map(r=>({ ...r,role:r.kind })),
          ...(input.continuityReference?[{ name:'Actual previous retained frame',png:input.continuityReference,role:'continuity' }]:[]),
          ...(input.designReference?[{ name:'Approved prior object design, not prior pose',png:input.designReference,role:'object-design' }]:[])]
        const labels=units.map((r,i)=>({ label:String.fromCharCode(65+i),png:r.png,name:r.name,role:r.role }))
        const reference=input.pairedSceneReference??(composite&&labels.length>1
          ?await composeH3FaceContactSheet(media.python,labels,signal,576):units[0]?.png)
        const designInstruction=input.designReference?' Preserve exact continuing object geometry, component count, shape, scale, materials and features from the approved prior design reference; its pose and state are NOT the target state. Obey the new opening action and camera. ':''
        const instructions=input.pairedSceneReference?' Edit the supplied single approved shared scene. Preserve both identities, clothing, proportions, actual relative positions, scenery, props and style. Change camera, poses and gaze to the new opening instructions; do not copy the original pose. One continuous cinematic frame, no panels, labels, collage or split screen.':composite?' Reference identity and design by role: '+labels.map(r=>r.label+' '+r.role+' '+r.name).join('; ')
          +(input.continuityReference?'. Composition panel is target framing only; continuity panel is the real prior physical state of the actor and props. Preserve exact continuing objects and their holder, respecting the requested new camera.':'. Use these references only as visual design evidence.')
          +' Create one cinematic opening frame, not a collage or labels. Only the requested cast appears.':''
        const blob=(png:Buffer)=>new Blob([Uint8Array.from(png)],{ type:'image/png' })
        const [firstRef,secondRef]=labels
        if(useFlux&&!input.pairedSceneReference&&labels.length===2&&firstRef&&secondRef){
          return drawImage({ prompt:input.prompt+designInstruction
            +' First reference: '+firstRef.role+' '+firstRef.name
            +'. Second reference: '+secondRef.role+' '+secondRef.name
            +(firstRef.role==='character'&&secondRef.role==='character'
              ?'. Match face, markings, proportions and clothing only. Use the requested opening pose, placement and expression. '
              +'One cinematic frame with subjects inside the central 16:9 safe area.'
              :'. Preserve identities, current physical state, environment and style, one cinematic frame, no collage or labels.'),
          width:input.width??1536,height:input.height??1024,seed:input.seed,
          reference:blob(firstRef.png),secondaryReference:blob(secondRef.png) },true)
        }
        return drawImage({
          prompt:input.prompt+instructions+designInstruction,width:input.width??1536,height:input.height??1024,seed:input.seed,
          ...(reference?{ reference:blob(reference) }:{}),
        },editing)
      }
      const fluxPortraitRoot=primaryFluxRoot??configuredFluxCinemaReferenceRoot()
      const fluxPortraitWorker=fluxPortraitRoot?await loadFluxWorker():undefined
      const fluxPortraitProfile=fluxPortraitRoot&&fluxPortraitWorker?
        (fluxPortraitRoot===primaryFluxRoot?primaryFluxProfile
          :(await fluxPortraitWorker.verifyFluxInstall(fluxPortraitRoot)).profile):undefined
      const drawPortrait=fluxPortraitRoot&&fluxPortraitWorker?async(input:import('./local-h3-niko-anchors.js').GeneratedPortraitInput)=>
        fluxPortraitWorker.runFluxGpu(fluxPortraitRoot,{ prompt:input.prompt,seed:42,width:1024,height:1024,
          reference:new Blob([Uint8Array.from(input.source)],{ type:'image/png' }) },signal,undefined,fluxPortraitProfile):undefined
      const drawReturnScene=fluxPortraitRoot&&fluxPortraitWorker?async(input:DrawSceneInput)=>{
        const primary=input.references[0]?.png,secondary=input.continuityReference
        if(input.references.length!==1||!primary?.length||!secondary?.length)throw Error('Faltan las dos referencias cinematograficas reales.')
        return fluxPortraitWorker.runFluxGpu(fluxPortraitRoot,{
          prompt:input.prompt,width:input.width??1536,height:input.height??1024,seed:input.seed,
          reference:new Blob([Uint8Array.from(primary)],{ type:'image/png' }),
          secondaryReference:new Blob([Uint8Array.from(secondary)],{ type:'image/png' }),
        },signal,undefined,fluxPortraitProfile)
      }:undefined
      const repairScene=primaryFluxRoot&&primaryFluxWorker?async(input:import('./local-h3-niko-anchors.js').RepairSceneInput)=>
        primaryFluxWorker.runFluxGpu(primaryFluxRoot,{
          prompt:buildNikoLocalizedRepairPrompt(input)+(input.designReference?' Second image is the prior approved object design only; restore the original component geometry and size, not its old pose.':''),
          seed:input.seed??44,width:1536,height:1024,reference:new Blob([Uint8Array.from(input.candidate)],{ type:'image/png' }),
          ...(input.designReference?{ secondaryReference:new Blob([Uint8Array.from(input.designReference)],{ type:'image/png' }) }:{}),
        },signal,undefined,primaryFluxProfile):undefined
      return await generateLocalNiko(media, brief, local, signal, draw, preview, drawScene, drawPortrait, drawReturnScene,repairScene)
    }
    if ('scenes' in brief && (brief.artReferences?.length||brief.universalCast))throw Error('Biblioteca visual requiere el director local Niko activo.')
    if ('scenes' in brief && brief.guideWav !== undefined) {
      const input = await readRef2vaGuide(brief.workspace, brief.guideWav, signal)
      const wav = ref.prepareRef2vaWav(input, brief.durationSeconds)
      const prompt = [brief.videoPrompt, brief.scenes[0]].filter(Boolean).join('\n')
      return local.withImageGpuTurn(async () =>
        ref.renderRef2va(media, await draw(), prompt, signal, brief.durationSeconds, undefined, wav), signal)
    }
    if (!('scenes' in brief)) {
      return local.withImageGpuTurn(async () => ref.renderRef2va(media, await draw(), brief.videoPrompt, signal), signal)
    }
    let finishProfile = await resolveLocalH3FinishProfile(media.root)
    if (!finishProfile && process.platform === 'win32' && process.arch === 'x64' && process.env.PHOENIX_H3_RESOLUTION !== '768p') {
      try {
        const [{ execFile }, { promisify }, { join }] = await Promise.all([
          import('node:child_process'), import('node:util'), import('node:path'),
        ])
        await promisify(execFile)(media.python, ['-I', '-c', provisionLocalH3FinishProfile,
          join(media.root, 'phoenix-h3-finish-v1')], { signal, windowsHide: true, timeout: 120_000, cwd: media.root })
        finishProfile = await resolveLocalH3FinishProfile(media.root)
      } catch { signal.throwIfAborted() }
    }
    return local.withImageGpuTurn(() => produce(media, brief, signal, draw,
      (image, prompt, seconds, previous, namedRefs, seed, previousTail) =>
        ref.renderRef2vaTakes(media, image, prompt, signal, seconds, previous, undefined, namedRefs, seed, previousTail),
      verifyLocalH3Dialogue, finishProfile), signal)
  }

  @Remote('stopLocalModel')
  async stopLocalModel(): Promise<PhoenixLocalModelSnapshot> {
    return publicLocalSnapshot(await (await this.localModel).stop())
  }

  /**
   * Remove one managed local model, stopping it first when necessary.
   * @param request - Local-model uninstall request.
   * @returns Updated sanitized Phoenix Local state.
   */
  @Remote('uninstallLocalModel')
  async uninstallLocalModel(request: PhoenixLocalModelRequest): Promise<PhoenixLocalModelSnapshot> {
    return publicLocalSnapshot(await (await this.localModel).uninstall(request.modelId))
  }

  /**
   * Permanently remove an explicitly confirmed model from the local Ollama daemon.
   * @param request - Exact local model identifier selected by the user.
   * @returns Updated sanitized local model state.
   */
  @Remote('deleteInstalledOllamaModel')
  async deleteInstalledOllamaModel(request: PhoenixLocalModelRequest): Promise<PhoenixLocalModelSnapshot> {
    return publicLocalSnapshot(await (await this.localModel).deleteOllamaModel(request.modelId))
  }

  /**
   * Persist Phoenix Local's off/on-demand/always-on policy.
   * @param request - Requested Phoenix Local runtime mode.
   * @returns Updated sanitized Phoenix Local state.
   */
  @Remote('setLocalModelMode')
  async setLocalModelMode(request: PhoenixLocalModeRequest): Promise<PhoenixLocalModelSnapshot> {
    return publicLocalSnapshot(await (await this.localModel).setMode(request.mode))
  }

  /**
   * Choose which installed or installable local model the stable Phoenix route represents.
   * @param request - Requested default local model.
   * @returns Updated sanitized Phoenix Local state.
   */
  /**
   * Apply a thinking value supported by the live Ollama model metadata.
   * @param request - Requested thinking value.
   * @returns Updated sanitized local model state.
   */
  @Remote('setLocalModelThinking')
  async setLocalModelThinking(request: PhoenixLocalThinkingRequest): Promise<PhoenixLocalModelSnapshot> {
    return publicLocalSnapshot(await (await this.localModel).setThinking(request.thinking))
  }

  /** Explicit settings-only recalibration of the selected local model. */
  @Remote('recalibrateLocalModelContext')
  async recalibrateLocalModelContext(request: { modelId: string }): Promise<PhoenixLocalModelSnapshot> {
    const local = await this.localModel
    if (local.refreshContextCalibration === undefined) throw new Error('Context calibration is unavailable.')
    return publicLocalSnapshot(await local.refreshContextCalibration(true, request.modelId))
  }

  /** Set a per-model context preference within the runtime's memory limits.
   * @param request - Model identity and context preference.
   * @returns Updated sanitized Phoenix Local state.
   */
  @Remote('setLocalModelContext')
  async setLocalModelContext(request: { modelId: string; preference: 'auto' | 'max' | number }): Promise<PhoenixLocalModelSnapshot> {
    const local = await this.localModel
    if (local.setContextPreference === undefined) throw new Error('Context configuration is unavailable.')
    return publicLocalSnapshot(await local.setContextPreference(request.modelId, request.preference))
  }

  /**
   * Choose which local model the stable Phoenix route represents.
   * @param request - Requested model identifier and optional installed-only restriction.
   * @returns Updated sanitized local model state.
   */
  @Remote('setDefaultLocalModel')
  async setDefaultLocalModel(request: PhoenixLocalModelRequest): Promise<PhoenixLocalModelSnapshot> {
    return publicLocalSnapshot(await (await this.localModel).setDefaultModel(request.modelId, request.installedOnly))
  }

  /**
   * Ensure the on-demand runtime is healthy before local inference. This is
   * also exposed to trusted clients as a diagnostic action.
   * @returns Loopback endpoint receipt for the healthy Phoenix Local runtime.
   */
  @Remote('ensureLocalModelRunning')
  async ensureLocalModelRunning(): Promise<PhoenixLocalEndpointReceipt> {
    return { baseUrl: await (await this.localModel).ensureRunning() }
  }

  /**
   * Read the persisted ChatGPT Web switch and current loopback health.
   * @returns Sanitized integration state with no browser credentials.
   */
  @Remote('chatGptWebState')
  async chatGptWebState(): Promise<ChatGptWebSnapshot> {
    return this.chatGptWeb.state()
  }

  /**
   * Start and health-check ChatGPT Web before Settings exposes its route.
   * @returns Ready state or setup/availability guidance.
   */
  @Remote('enableChatGptWeb')
  async enableChatGptWeb(): Promise<ChatGptWebSnapshot> {
    return this.chatGptWeb.enable()
  }

  /**
   * Persist ChatGPT Web OFF and stop only the bridge process Phoenix owns.
   * @returns Off state after cleanup.
   */
  @Remote('disableChatGptWeb')
  async disableChatGptWeb(): Promise<ChatGptWebSnapshot> {
    return this.chatGptWeb.disable()
  }

  /** Read bounded local request counters without exposing prompts or identities.
   * @returns Current telemetry status and recent model-request counters.
   */
  @Remote('tokenTelemetry')
  tokenTelemetry(): TokenTelemetrySnapshot {
    return this.telemetry.snapshot()
  }

  /** Set persisted, local-only telemetry collection preference.
   * @param request - Explicit enabled value.
   * @returns Updated counters and collection state.
   */
  @Remote('setTokenTelemetry')
  setTokenTelemetry(request: TokenTelemetryPreference): Promise<TokenTelemetrySnapshot> {
    return this.telemetry.setEnabled(request.enabled)
  }

  /** Clear telemetry counters without altering user conversations or model memory.
   * @returns Empty telemetry snapshot with previous preference unchanged.
   */
  @Remote('clearTokenTelemetry')
  clearTokenTelemetry(): Promise<TokenTelemetrySnapshot> {
    return this.telemetry.clear()
  }

  /**
   * Read the stable updater's sanitized durable state.
   * @returns Current update lifecycle snapshot; `idle` when no watcher state exists.
   */
  @Remote('updateState')
  updateState(): PhoenixUpdateSnapshot {
    return readPhoenixUpdateSnapshot()
  }

  /**
   * Request activation of an already prepared stable release and terminate this
   * Host only after the request has been durably written. The detached watcher
   * owns activation, rollback and relaunch after this process exits.
   * @returns Whether a prepared update accepted the restart request.
   */
  @Remote('restartForUpdate')
  restartForUpdate(): PhoenixUpdateRestartReceipt {
    const receipt = requestPhoenixUpdateRestart()
    if (receipt.accepted) {
      const timer = setTimeout(() => { process.exit(0) }, 250)
      timer.unref()
    }
    return receipt
  }

  /**
   * Wake the detached updater for a real stable-channel check.
   * @returns Whether the request was durably queued for the watcher.
   */
  @Remote('refreshForUpdate')
  refreshForUpdate(): PhoenixUpdateRefreshReceipt {
    return requestPhoenixUpdateRefresh()
  }
}

export default PluginInventoryGateway
