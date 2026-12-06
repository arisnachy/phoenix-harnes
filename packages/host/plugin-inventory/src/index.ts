/** Read-only Loader inventory plus trusted PHOENIX update and local-model controls. */

import { availableParallelism, freemem, totalmem } from 'node:os'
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
import { getNativeLocalMetrics } from './local-model/ollama-native-chat.js'
import { estimateManagedCpuCapacity } from './local-model/context-plan.js'
import { observeLocalGpuMemory } from './local-model/gpu-memory.js'
import { benchmarkRunningLocal } from './local-model/benchmark-running.js'
import type { StrataOperation, StrataJob } from './types.ts'
import { startStrataOperation, strataJobState } from './local-model/strata-manager.ts'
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
import {sportsApiKeyStates,saveSportsApiKey,removeSportsApiKey,verifySportsApiKey} from './sports-api-connectors.ts'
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
  PhoenixLocalBenchmark,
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
  return {
    mode: snapshot.mode,
    selectedModelId: snapshot.selectedModelId,
    installedModelIds: [...snapshot.installedModelIds],
    ...(snapshot.ollamaInstalledModelIds === undefined ? {} : { ollamaInstalledModelIds: [...snapshot.ollamaInstalledModelIds] }),
    ...(snapshot.strataInstalledModelIds === undefined ? {} : {strataInstalledModelIds:[...snapshot.strataInstalledModelIds]}),
    ...(snapshot.strataActive === undefined ? {} : {strataActive:snapshot.strataActive}),
    thinking: snapshot.thinking ?? null,
    ...(snapshot.thinkingCapabilities === undefined ? {} : { thinkingCapabilities: snapshot.thinkingCapabilities }),
    phase: snapshot.phase,
    ...(snapshot.installation === undefined ? {} : { installation: { ...snapshot.installation } }),
    ...snapshot.progress === undefined ? {} : { progress: { ...snapshot.progress } },
    ...snapshot.error === undefined ? {} : { error: { ...snapshot.error } },
    catalog: getLocalModelCatalog().map(model => ({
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
      ...(model.quantization === undefined ? {} : { quantization: model.quantization }),
      ...(model.parameterSize === undefined ? {} : { parameterSize: model.parameterSize }),
      maxTokens: model.maxTokens,
      recommended: model.recommended,
    })),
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
        const server = await startPhoenixLocalProxy(this.localModel)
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
    void this.pluginPreferences.list().then(async choices => {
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
  /** Read local products without exposing contents, orders or filesystem paths. */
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

  /** Read the state of the Host-owned Strata maintenance operation. */
  @Remote('strataMaintenanceState')
  strataMaintenanceState(): StrataJob { return strataJobState() }

  /** Explicit Settings maintenance action; no arbitrary command or path. */
  @Remote('strataMaintenance')
  strataMaintenance(request: { action: StrataOperation }): StrataJob { return startStrataOperation(request.action) }

  /** Execute a fixed synthetic completion without starting or changing the engine.
   * @param request - Exact selected model identity.
   * @returns Bounded measurement or a typed refusal.
   */
  @Remote('benchmarkLocalModel')
  async benchmarkLocalModel(request: PhoenixLocalModelRequest): Promise<PhoenixLocalBenchmark> {
    const local = await this.localModel
    return benchmarkRunningLocal(local.snapshot(), request.modelId)
  }

  @Remote('localModelState')
  async localModelState(): Promise<PhoenixLocalModelSnapshot> {
    const local = await this.localModel
    const current = local.snapshot()
    let snapshot = current
    if (!['installing', 'starting', 'stopping'].includes(current.phase)) {
      await local.refreshCatalog()
      snapshot = await local.refreshThinking()
    }
    const catalog = getLocalModelCatalog()
    const selected = catalog.find(model => model.id === snapshot.selectedModelId)
    const gpuDevices = await observeLocalGpuMemory()
    const freeRamBytes = freemem()
    const managedCpuEstimates = catalog.flatMap(model => {
      if (model.backend !== 'llama-server') return []
      const estimate = estimateManagedCpuCapacity(model.contextWindow, freeRamBytes, model.sizeBytes, model.id)
      return estimate === undefined ? [] : [{ modelId: model.id, ...estimate }]
    })
    const metrics = selected?.backend === 'ollama' ? getNativeLocalMetrics(selected.ollamaModel) : undefined
    const observed = metrics?.['observedAtMs']
    const readMetric = (key: string): number | undefined => {
      const value = metrics?.[key]
      return value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined
    }
    const ttftMs = readMetric('ttftMs')
    const firstGeneratedMs = readMetric('firstGeneratedMs')
    const loadMs = readMetric('loadMs')
    const prefillMs = readMetric('prefillMs')
    const decodeTokensPerSecond = readMetric('decodeTokensPerSecond')
    return {
      ...publicLocalSnapshot(snapshot),
      optimizationDiagnostics: {
        observedAtMs: Date.now(), cpuThreads: availableParallelism(), totalRamBytes: totalmem(), freeRamBytes,
        managedCpuEstimates, gpuDevices,
        ...(observed === undefined ? {} : { lastNativePass: {
          observedAtMs: observed,
          ...(ttftMs === undefined ? {} : { ttftMs }),
          ...(firstGeneratedMs === undefined ? {} : { firstGeneratedMs }),
          ...(loadMs === undefined ? {} : { loadMs }),
          ...(prefillMs === undefined ? {} : { prefillMs }),
          ...(decodeTokensPerSecond === undefined ? {} : { decodeTokensPerSecond }),
        } }),
      },
    }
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
  /** Optional external OpenClaw command readiness; never executes plugins or captures a screen. */
  @Remote('openClawRuntimeState')
  async openClawRuntimeState(): Promise<OpenClawRuntimeSnapshot> {
    return readOpenClawRuntimeSnapshot()
  }

  /** The official ClawHub registry is browseable even when OpenClaw Gateway is offline. */
  @Remote('clawHubCatalog')
  async clawHubCatalog(request: ClawHubCatalogRequest): Promise<ClawHubCatalogSnapshot> {
    return readClawHubCatalog(request)
  }

  @Remote('clawHubState')
  async clawHubState(): Promise<ClawHubState> {
    return clawHubState()
  }
  /** Repair/update the ClawHub CLI in the user's PHOENIX toolchain on explicit click. */
  @Remote('prepareClawHubCli')
  async prepareClawHubCli(): Promise<ClawHubState> {
    return prepareClawHubCli()
  }

  /** Only an explicitly clicked skill installation; plugins are never auto-executed. */
  @Remote('clawHubInstallSkill')
  async clawHubInstallSkill(request: ClawHubInstallRequest): Promise<ClawHubInstallReceipt> {
    if (request.family !== 'skill') throw new Error('Native ClawHub plugins require runtime review')
    return clawHubInstall(request)
  }

  /** Explicitly install an OpenClaw-native ClawHub plugin disabled, pending configuration. */
  @Remote('clawHubInstallPackage')
  async clawHubInstallPackage(request: ClawHubInstallRequest): Promise<ClawHubInstallReceipt> {
    if (request.family !== 'code-plugin' && request.family !== 'bundle-plugin') {
      throw new Error('Select a native plugin package for this operation')
    }
    return clawHubInstall(request)
  }

  /** Inspect the actual OpenClaw plugin runtime; no tool execution or account data. */
  /** Gateway operator token is stored only in the trusted credential vault. */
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

  /** Explicit owner-supplied operator token; it never crosses the model prompt. */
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

  @Remote('openClawConversation')
  openClawConversation(): OpenClawConversationSnapshot { return this.openClawChat.snapshot() }

  @Remote('configureOpenClawEngine')
  configureOpenClawEngine(request: OpenClawEngineConfig): OpenClawConversationSnapshot {
    return this.openClawChat.configure(request)
  }

  @Remote('checkOpenClawEngine')
  async checkOpenClawEngine(): Promise<{ available: boolean }> {
    return { available: await this.openClawChat.available() }
  }

  @Remote('sendOpenClawConversation')
  sendOpenClawConversation(request: OpenClawConversationSend): OpenClawConversationSnapshot {
    return this.openClawChat.start(request)
  }

  @Remote('newOpenClawConversation')
  newOpenClawConversation(): OpenClawConversationSnapshot { return this.openClawChat.newThread() }

  @Remote('cancelOpenClawConversation')
  cancelOpenClawConversation(): OpenClawConversationSnapshot { return this.openClawChat.cancel() }

  @Remote('openClawPluginTools')
  async openClawPluginTools(): Promise<OpenClawRoutingSnapshot> {
    const [snapshot, credential] = await Promise.all([
      readOpenClawRouting(), this.openClawGatewayCredential(),
    ])
    return { ...snapshot, gatewayCredentialConfigured: credential.configured }
  }

  /** Owner-approved single-tool routing, stored outside the model's reach. */
  @Remote('setOpenClawPluginTool')
  async setOpenClawPluginTool(request: OpenClawRoutingRequest): Promise<OpenClawRoutingSnapshot> {
    const [snapshot, credential] = await Promise.all([
      setOpenClawRoutingPermission(request), this.openClawGatewayCredential(),
    ])
    return { ...snapshot, gatewayCredentialConfigured: credential.configured }
  }

  /** Explicit activation or deactivation of an installed OpenClaw-native plugin. */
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

  /** Read live installed status, not configured flags. No patient data leaves Host. */
  @Remote('anatomyConnectors')
  anatomyConnectors():AnatomyConnectorSnapshot {
    return readAnatomyConnectors()
  }

  /** Explicit trusted Settings action; allowlisted local installers only. */
  @Remote('installAnatomyConnector')
  installAnatomyConnector(request:AnatomyConnectorInstallRequest):AnatomyConnectorInstallReceipt {
    return installAnatomyConnector(request.id)
  }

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

  /** List optional sports connectors as vault metadata; no secret ever crosses to Kira. */
  @Remote('sportsApiKeyStates')
  async sportsApiKeyStates():Promise<SportsApiKeyState[]>{
    return sportsApiKeyStates(this.ctx)
  }

  /** Owner-only secure input: keep the raw secret out of prompts and settings. */
  @Remote('saveSportsApiKey')
  async saveSportsApiKey(request:SportsApiKeySaveRequest):Promise<SportsApiKeyState>{
    return saveSportsApiKey(this.ctx,request.id,request.apiKey)
  }

  /** Remove a vault-owned credential by exact allowlisted provider ID. */
  @Remote('removeSportsApiKey')
  async removeSportsApiKey(request:SportsApiKeySelectRequest):Promise<SportsApiKeyState>{
    return removeSportsApiKey(this.ctx,request.id)
  }

  /** Check a provider without passing its key to the client/model. */
  @Remote('verifySportsApiKey')
  async verifySportsApiKey(request:SportsApiKeySelectRequest):Promise<SportsApiKeyState>{
    return verifySportsApiKey(this.ctx,request.id)
  }

  /** Read The Odds API vault state and verify using the provider's zero-credit sports catalog.
   * The returned snapshot contains no key, endpoint URL, or user secrets.
   */
  @Remote('theOddsApiState')
  async theOddsApiState():Promise<OddsApiConnectorState>{
    return theOddsApiConnectorState(this.ctx)
  }

  /** Save an owner-entered The Odds API v4 key only in the Host credential vault. */
  @Remote('configureTheOddsApi')
  async configureTheOddsApi(request:{apiKey:string}):Promise<OddsApiConnectorState>{
    return configureTheOddsApiConnector(this.ctx,request.apiKey)
  }

  /** Forget the vault-owned The Odds API key without modifying ambient environment. */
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
   * Store X Developer App credentials in the Host credential provider, never
   * in an MCP configuration or a chat response. The caller must be a trusted
   * Settings session; the bridge receives values through envCredentialRefs.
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

  /** Permanently remove a user-confirmed Ollama model from the local daemon. */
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
  /** Apply only a thinking value supported by Ollama's live model metadata. */
  @Remote('setLocalModelThinking')
  async setLocalModelThinking(request: PhoenixLocalThinkingRequest): Promise<PhoenixLocalModelSnapshot> {
    return publicLocalSnapshot(await (await this.localModel).setThinking(request.thinking))
  }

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
