import type { MediaSetupStatus } from './LocalMediaSetup.tsx'
import type { AssistantMailClient, AssistantMailSnapshot } from './AssistantMailPanel.tsx'
/**
 * Models, Connectors, and product-onboarding settings plugin, browser half.
 * It registers independent Models and Connectors pages plus the ordered
 * internal-testing and official-DeepSeek onboarding dialogs. Host settings,
 * authorization, credential, and local-runtime contracts stay behind their
 * existing Remote APIs.
 */
import type { ClientContext } from '@phoenix-ai/dsh-client-runtime/client'
import type { ChatGptWebSnapshot, ConnectionHandle, TokenTelemetrySnapshot, PhoenixUpdateSnapshot } from '@phoenix-ai/dsh-api-remotes/client'
import type {} from '@phoenix-ai/dsh-client-ui-settings/client'
import type {} from '@phoenix-ai/dsh-client-locale/client'
import type {} from '@phoenix-ai/dsh-api-remotes/client'
import type { ModelsSectionInjected } from './ModelsSection.tsx'
import { ModelsSection } from './ModelsSection.tsx'
import { HardwarePanel } from './HardwarePanel.tsx'
import type { HardwareInventorySnapshot } from './hardware-types.ts'
import { ModelsWithLocalSection } from './ModelsWithLocalSection.tsx'
import type { ModelsWithLocalSectionInjected } from './ModelsWithLocalSection.tsx'
import { CliAccountsSection } from './CliAccountsSection.tsx'
import { EclipseRoutingPanel } from './EclipseRoutingPanel.tsx'
import type { EclipseCatalogChoice } from './EclipseRoutingPanel.tsx'
import type { LocalLibraryRequest, LocalLibrarySnapshot } from './LocalLibraryExplorer.tsx'
import type {
  PhoenixLocalModelClient,
  PhoenixLocalModelMode,
  PhoenixLocalModelSnapshot,
} from './PhoenixLocalPanel.tsx'
import { ConnectorsSettingsSection } from './AuthorizationPanel.tsx'
import type { ChatGptWebBridgeClient } from './chatgpt-web-toggle.ts'
import type {
  ConnectorsSettingsSectionProps,
  McpConnectorHubSnapshot,
  McpRegistryClient,
  McpRegistrySearchSnapshot,
} from './AuthorizationPanel.tsx'
import type { TelegramBotClient, TelegramBotSnapshot } from './TelegramConnectorSetup.tsx'
import type { TheOddsApiClient, TheOddsApiSnapshot } from './TheOddsApiConnectorSetup.tsx'
import { DeepSeekOnboardingDialog } from './DeepSeekOnboardingDialog.tsx'
import type { DeepSeekOnboardingInjected } from './DeepSeekOnboardingDialog.tsx'
import { WelcomeNotice } from './WelcomeNotice.tsx'
import type { WelcomeNoticeInjected } from './WelcomeNotice.tsx'
import { decodeWelcomeSection, WelcomeNoticeStore } from './welcome-store.ts'
import { ModelsSettingsStore } from './store.ts'
import { createSettingsSchemaOperations } from './schema-operations.ts'
import { en, es, zh, type ModelsKey } from './locales.ts'
import { localEn, localEs, localZh, type PhoenixLocalKey } from './phoenix-local-locales.ts'
import { connectorEn, connectorEs, connectorZh, type ConnectorKey } from './connectors-locales.ts'
import { WELCOME_NOTICE_SETTINGS_NAMESPACE } from '../onboarding-copy.ts'

export type { ModelsSectionInjected, ModelsSectionProps } from './ModelsSection.tsx'
export type { ConnectorsSettingsSectionProps } from './AuthorizationPanel.tsx'
export type { ModelsKey } from './locales.ts'
export type { PhoenixLocalKey } from './phoenix-local-locales.ts'
export type { ConnectorKey } from './connectors-locales.ts'
export { CONNECTOR_CATALOG, CONNECTOR_PRESETS } from './connector-catalog.ts'

declare module '@phoenix-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The Models page + product-onboarding copy. */
    'settings.models': ModelsKey
    /** Phoenix Local settings page copy. */
    'settings.models.local': PhoenixLocalKey
    /** The dedicated Connectors page. */
    'settings.connectors': ConnectorKey
  }
}

const NS = 'settings.models'
const LOCAL_NS = 'settings.models.local'
const CONNECTORS_NS = 'settings.connectors'
export type { ModelsSettingsState, ProviderRow } from './store.ts'

/** Preserve every account-visible model from Codex, in its reported order.
 * A newer GPT family must never hide older models that the account can still
 * select. Only remove duplicate route ids and PHOENIX's virtual auto route.
 * @param choices - Live choices reported by the connected Codex adapter.
 * @returns Detached available Codex choices, without synthetic model ids.
 */
export function selectCurrentCodexModels(
  choices: readonly EclipseCatalogChoice[],
): EclipseCatalogChoice[] {
  const seen = new Set<string>()
  return choices.filter((choice) => {
    if (choice.provider !== 'openai-codex' || choice.model === 'phoenix-auto') return false
    if (seen.has(choice.model)) return false
    seen.add(choice.model)
    return true
  }).map(choice => ({ ...choice, reasoningEfforts: [...choice.reasoningEfforts] }))
}

/**
 * Read Eclipse choices from the authenticated Codex app-server itself.
 * llm.models can contain configured/pinned or last-good adapter models and is
 * deliberately not an account-visibility authority. Never synthesize models
 * or silently fall back on a stale catalog after discovery fails.
 *
 * @param api - Connected Host API exposing account-scoped model discovery.
 * @returns Every non-hidden Codex model and its advertised reasoning levels.
 */
export async function loadEclipseCodexCatalog(
  api: ConnectionHandle['api'],
): Promise<readonly EclipseCatalogChoice[]> {
  const response = await api.llm.discoverModels({
    settingsNs: 'llm-pi-ai',
    provider: 'openai-codex',
  })
  if (!response.result.ok) throw new Error(response.result.error.message)
  return selectCurrentCodexModels(response.result.value.models.map(model => ({
    provider: 'openai-codex',
    model: model.id,
    name: model.name ?? model.id,
    reasoningEfforts: model.reasoning?.efforts.map(effort => effort.id) ?? [],
  })))
}

type PluginInventoryRemoteResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: string; message: string } }

type PluginInventoryChatGptWebRemote = {
  chatGptWebState(): Promise<PluginInventoryRemoteResult<ChatGptWebSnapshot>>
  enableChatGptWeb(): Promise<PluginInventoryRemoteResult<ChatGptWebSnapshot>>
  disableChatGptWeb(): Promise<PluginInventoryRemoteResult<ChatGptWebSnapshot>>
}


type PluginInventoryMcpRegistryRemote = {
  searchMcpRegistry(request: { query: string; limit?: number }): Promise<PluginInventoryRemoteResult<McpRegistrySearchSnapshot>>
  mcpConnectorHubState(): Promise<PluginInventoryRemoteResult<McpConnectorHubSnapshot>>
  blenderLocalState(): Promise<PluginInventoryRemoteResult<{
    blenderDetected: boolean
    uvxDetected: boolean
    addonBridgeListening: boolean
  }>>
  xMcpState(): Promise<PluginInventoryRemoteResult<{
    clientIdConfigured: boolean
    clientSecretConfigured: boolean
    api: { configured: boolean; status?: string }
    phoenixApi: { configured: boolean; status?: string }
    docs: { configured: boolean; status?: string }
  }>>
  configureXDeveloperApplication(request: { clientId: string; clientSecret: string }): Promise<PluginInventoryRemoteResult<{
    saved: true
    clientIdConfigured: true
    clientSecretConfigured: true
  }>>
  enableXMcp(request: { identity?: 'user' | 'phoenix'; username?: string }): Promise<PluginInventoryRemoteResult<{
    api: { status: 'installed' | 'already-installed'; connector: { serverName: string; entryId: string; url: string } }
    docs: { status: 'installed' | 'already-installed'; connector: { serverName: string; entryId: string; url: string } }
  }>>
  reconnectMcpConnector(request: { serverName: string }): Promise<PluginInventoryRemoteResult<{ accepted: boolean }>>
  installMcpRegistryServer(request: { name: string; version?: string }): Promise<PluginInventoryRemoteResult<{
    status: 'installed' | 'already-installed'
    connector: {
      entryId: string
      serverName: string
      url: string
      source?: { kind: 'registry'; name: string; version?: string } | { kind: 'curated'; connectorId: string }
    }
  }>>
  // A transport-facing string avoids coupling this adapter to a previously
  // generated Host union when a new curated MCP (e.g. Blender) is introduced.
  // The Settings UI narrows to known ids; the Host validates its pinned spec.
  installCuratedMcpConnector(request: { connectorId: string }): Promise<PluginInventoryRemoteResult<{
    status: 'installed' | 'already-installed'
    connector: {
      entryId: string
      serverName: string
      url: string
      source?: { kind: 'registry'; name: string; version?: string } | { kind: 'curated'; connectorId: string }
    }
  }>>
  removeManagedMcpConnector(request: { entryId: string }): Promise<PluginInventoryRemoteResult<{
    removed: boolean
    liveUnloaded: boolean
  }>>
  repairManagedMcpConnector(request: { entryId: string }): Promise<PluginInventoryRemoteResult<{
    status: 'installed' | 'already-installed'
    connector: {
      entryId: string
      serverName: string
      url: string
      source?: { kind: 'registry'; name: string; version?: string } | { kind: 'curated'; connectorId: string }
    }
  }>>
  openClawRuntimeState(): Promise<PluginInventoryRemoteResult<import('@phoenix-ai/dsh-api-remotes/client').OpenClawRuntimeSnapshot>>
  openClawConversation(): Promise<PluginInventoryRemoteResult<import('@phoenix-ai/dsh-api-remotes/client').OpenClawConversationSnapshot>>
  configureOpenClawEngine(request: import('@phoenix-ai/dsh-api-remotes/client').OpenClawEngineConfig): Promise<PluginInventoryRemoteResult<import('@phoenix-ai/dsh-api-remotes/client').OpenClawConversationSnapshot>>
  checkOpenClawEngine(): Promise<PluginInventoryRemoteResult<{ available: boolean }>>
  sendOpenClawConversation(request: import('@phoenix-ai/dsh-api-remotes/client').OpenClawConversationSend): Promise<PluginInventoryRemoteResult<import('@phoenix-ai/dsh-api-remotes/client').OpenClawConversationSnapshot>>
  newOpenClawConversation(): Promise<PluginInventoryRemoteResult<import('@phoenix-ai/dsh-api-remotes/client').OpenClawConversationSnapshot>>
  cancelOpenClawConversation(): Promise<PluginInventoryRemoteResult<import('@phoenix-ai/dsh-api-remotes/client').OpenClawConversationSnapshot>>
  openClawPluginTools(): Promise<PluginInventoryRemoteResult<import('@phoenix-ai/dsh-api-remotes/client').OpenClawRoutingSnapshot>>
  openClawGatewayCredential(): Promise<PluginInventoryRemoteResult<import('@phoenix-ai/dsh-api-remotes/client').OpenClawGatewayCredentialState>>
  configureOpenClawGatewayCredential(request: import('@phoenix-ai/dsh-api-remotes/client').OpenClawGatewayCredentialRequest): Promise<PluginInventoryRemoteResult<import('@phoenix-ai/dsh-api-remotes/client').OpenClawGatewayCredentialState>>
  setOpenClawPluginTool(request: import('@phoenix-ai/dsh-api-remotes/client').OpenClawRoutingRequest): Promise<PluginInventoryRemoteResult<import('@phoenix-ai/dsh-api-remotes/client').OpenClawRoutingSnapshot>>
  setOpenClawPluginEnabled(request: { pluginId: string; enabled: boolean }): Promise<PluginInventoryRemoteResult<import('@phoenix-ai/dsh-api-remotes/client').OpenClawRoutingSnapshot>>
  clawHubState(): Promise<PluginInventoryRemoteResult<import('@phoenix-ai/dsh-api-remotes/client').ClawHubState>>
  prepareClawHubCli(): Promise<PluginInventoryRemoteResult<import('@phoenix-ai/dsh-api-remotes/client').ClawHubState>>
  clawHubInstallSkill(request: import('@phoenix-ai/dsh-api-remotes/client').ClawHubInstallRequest): Promise<PluginInventoryRemoteResult<import('@phoenix-ai/dsh-api-remotes/client').ClawHubInstallReceipt>>
  clawHubInstallPackage(request: import('@phoenix-ai/dsh-api-remotes/client').ClawHubInstallRequest): Promise<PluginInventoryRemoteResult<import('@phoenix-ai/dsh-api-remotes/client').ClawHubInstallReceipt>>
  clawHubCatalog(request: import('@phoenix-ai/dsh-api-remotes/client').ClawHubCatalogRequest): Promise<PluginInventoryRemoteResult<import('@phoenix-ai/dsh-api-remotes/client').ClawHubCatalogSnapshot>>
  openClawConnectorState(): Promise<PluginInventoryRemoteResult<{
    connectors: Array<{
      id: 'google-workspace' | 'github'
      skillAlias: 'openclaw-gog' | 'openclaw-github'
      skillInstalled: boolean
      runtimeAvailable: boolean
      connected: boolean
      account?: string
      phase: 'ready' | 'auth-required' | 'missing-runtime' | 'missing-skill'
    }>
  }>>
}

type PluginInventoryOddsRemote = {
  theOddsApiState(): Promise<PluginInventoryRemoteResult<TheOddsApiSnapshot>>
  configureTheOddsApi(request: { apiKey: string }): Promise<PluginInventoryRemoteResult<TheOddsApiSnapshot>>
  disconnectTheOddsApi(): Promise<PluginInventoryRemoteResult<TheOddsApiSnapshot>>
}

/** Expose only secret-free snapshots. Password values travel to the trusted Host and never to Settings JSON. */
function theOddsApiClient(ctx: ClientContext): TheOddsApiClient {
  const remote = (): PluginInventoryOddsRemote => {
    const service = ctx.get('remote.pluginInventory') as PluginInventoryOddsRemote | undefined
    if (service === undefined) throw new Error('The Odds API connector requires the PHOENIX Host.')
    return service
  }
  return {
    state: async () => unwrapPluginInventory('theOddsApiState', await remote().theOddsApiState()),
    configure: async apiKey => unwrapPluginInventory(
      'configureTheOddsApi', await remote().configureTheOddsApi({ apiKey }),
    ),
    disconnect: async () => unwrapPluginInventory(
      'disconnectTheOddsApi', await remote().disconnectTheOddsApi(),
    ),
  }
}

type PluginInventoryTelegramRemote = {
  telegramBotState(): Promise<PluginInventoryRemoteResult<TelegramBotSnapshot>>
  configureTelegramBot(request: { token: string }): Promise<PluginInventoryRemoteResult<TelegramBotSnapshot>>
  disconnectTelegramBot(): Promise<PluginInventoryRemoteResult<TelegramBotSnapshot>>
  telegramPairingCode(): Promise<PluginInventoryRemoteResult<{ code: string; expiresInSeconds: number }>>
}

function telegramBotClient(ctx: ClientContext): TelegramBotClient {
  const remote = (): PluginInventoryTelegramRemote => {
    const value = ctx.get('remote.pluginInventory') as PluginInventoryTelegramRemote | undefined
    if (value === undefined) throw new Error('Telegram setup is unavailable on this Host.')
    return value
  }
  return {
    state: async () => unwrapPluginInventory('telegramBotState', await remote().telegramBotState()),
    configure: async token => unwrapPluginInventory(
      'configureTelegramBot', await remote().configureTelegramBot({ token }),
    ),
    disconnect: async () => unwrapPluginInventory('disconnectTelegramBot', await remote().disconnectTelegramBot()),
    pairing: async () => unwrapPluginInventory('telegramPairingCode', await remote().telegramPairingCode()),
  }
}

type StrataOperation = 'bootstrap' | 'check' | 'update'
interface StrataJob { readonly phase: 'idle' | 'running' | 'success' | 'error'; readonly action?: StrataOperation; readonly message?: string }

type PluginInventoryLocalRemote = {
  mediaSetupState(): Promise<PluginInventoryRemoteResult<MediaSetupStatus>>
  startMediaSetup(request: { acceptTerms: boolean }): Promise<PluginInventoryRemoteResult<MediaSetupStatus>>
  tokenTelemetry(): Promise<PluginInventoryRemoteResult<TokenTelemetrySnapshot>>
  updateState(): Promise<PluginInventoryRemoteResult<PhoenixUpdateSnapshot>>
  hardwareState(): Promise<PluginInventoryRemoteResult<HardwareInventorySnapshot>>
  strataMaintenance(request: { action: StrataOperation }): Promise<PluginInventoryRemoteResult<StrataJob>>
  strataMaintenanceState(): Promise<PluginInventoryRemoteResult<StrataJob>>
  searchLocalModelLibrary(request: LocalLibraryRequest): Promise<PluginInventoryRemoteResult<LocalLibrarySnapshot>>
  localModelState(): Promise<PluginInventoryRemoteResult<PhoenixLocalModelSnapshot>>
  installLocalModel(request: { modelId: string }): Promise<PluginInventoryRemoteResult<PhoenixLocalModelSnapshot>>
  startLocalModel(): Promise<PluginInventoryRemoteResult<PhoenixLocalModelSnapshot>>
  stopLocalModel(): Promise<PluginInventoryRemoteResult<PhoenixLocalModelSnapshot>>
  uninstallLocalModel(request: { modelId: string }): Promise<PluginInventoryRemoteResult<PhoenixLocalModelSnapshot>>
  deleteInstalledOllamaModel(request: { modelId: string }): Promise<PluginInventoryRemoteResult<PhoenixLocalModelSnapshot>>
  setLocalModelMode(request: { mode: PhoenixLocalModelMode }): Promise<PluginInventoryRemoteResult<PhoenixLocalModelSnapshot>>
  setDefaultLocalModel(request: { modelId: string }): Promise<PluginInventoryRemoteResult<PhoenixLocalModelSnapshot>>
  setLocalModelThinking(request: { thinking: boolean | string | null }): Promise<PluginInventoryRemoteResult<PhoenixLocalModelSnapshot>>
  recalibrateLocalModelContext(request: { modelId: string }): Promise<PluginInventoryRemoteResult<PhoenixLocalModelSnapshot>>
  setLocalModelContext(request: { modelId: string
    preference: 'auto' | 'max' | number }): Promise<PluginInventoryRemoteResult<PhoenixLocalModelSnapshot>>
}

function unwrapPluginInventory<T>(operation: string, result: PluginInventoryRemoteResult<T>): T {
  if (result.ok) return result.value
  throw new Error(`pluginInventory.${operation} failed: ${result.error.code}: ${result.error.message}`)
}

/** Resolve the optional Phoenix Local Remote without making it a plugin load dependency. */
function pluginInventoryLocalRemote(ctx: ClientContext): PluginInventoryLocalRemote {
  const remote = ctx.get('remote.pluginInventory') as PluginInventoryLocalRemote | undefined
  if (remote === undefined) throw new Error('Phoenix Local is unavailable on this host.')
  return remote
}

/** Adapt the Host-owned Official MCP Registry proxy to the Connectors search surface. */
function mcpRegistryClient(ctx: ClientContext): McpRegistryClient {
  const remote = (): PluginInventoryMcpRegistryRemote => {
    const value = ctx.get('remote.pluginInventory') as PluginInventoryMcpRegistryRemote | undefined
    if (value === undefined) throw new Error('Official MCP Registry search is unavailable on this host.')
    return value
  }
  return {
    search: async request => unwrapPluginInventory(
      'searchMcpRegistry',
      await remote().searchMcpRegistry(request),
    ),
    state: async () => unwrapPluginInventory(
      'mcpConnectorHubState',
      await remote().mcpConnectorHubState(),
    ),
    blenderState: async () => unwrapPluginInventory(
      'blenderLocalState',
      await remote().blenderLocalState(),
    ),
    xState: async () => unwrapPluginInventory('xMcpState', await remote().xMcpState()),
    configureX: async request => unwrapPluginInventory(
      'configureXDeveloperApplication',
      await remote().configureXDeveloperApplication(request),
    ),
    connectX: async request => unwrapPluginInventory(
      'enableXMcp', await remote().enableXMcp(request),
    ),
    reconnect: async request => unwrapPluginInventory(
      'reconnectMcpConnector',
      await remote().reconnectMcpConnector(request),
    ),
    install: async request => unwrapPluginInventory(
      'installMcpRegistryServer',
      await remote().installMcpRegistryServer(request),
    ),
    installCurated: async request => unwrapPluginInventory(
      'installCuratedMcpConnector',
      await remote().installCuratedMcpConnector(request),
    ),
    remove: async request => unwrapPluginInventory(
      'removeManagedMcpConnector',
      await remote().removeManagedMcpConnector(request),
    ),
    repair: async request => unwrapPluginInventory(
      'repairManagedMcpConnector',
      await remote().repairManagedMcpConnector(request),
    ),
    openClawState: async () => unwrapPluginInventory(
      'openClawConnectorState',
      await remote().openClawConnectorState(),
    ),
    openClawRuntimeState: async () => unwrapPluginInventory(
      'openClawRuntimeState',
      await remote().openClawRuntimeState(),
    ),
    clawHubCatalog: async request => unwrapPluginInventory('clawHubCatalog', await remote().clawHubCatalog(request)),
    openClawConversation: async () => unwrapPluginInventory('openClawConversation', await remote().openClawConversation()),
    configureOpenClawEngine: async request => unwrapPluginInventory('configureOpenClawEngine', await remote().configureOpenClawEngine(request)),
    checkOpenClawEngine: async () => unwrapPluginInventory('checkOpenClawEngine', await remote().checkOpenClawEngine()),
    sendOpenClawConversation: async request => unwrapPluginInventory('sendOpenClawConversation', await remote().sendOpenClawConversation(request)),
    newOpenClawConversation: async () => unwrapPluginInventory('newOpenClawConversation', await remote().newOpenClawConversation()),
    cancelOpenClawConversation: async () => unwrapPluginInventory('cancelOpenClawConversation', await remote().cancelOpenClawConversation()),
    openClawPluginTools: async () => unwrapPluginInventory(
      'openClawPluginTools', await remote().openClawPluginTools(),
    ),
    openClawGatewayCredential: async () => unwrapPluginInventory(
      'openClawGatewayCredential', await remote().openClawGatewayCredential(),
    ),
    configureOpenClawGatewayCredential: async request => unwrapPluginInventory(
      'configureOpenClawGatewayCredential', await remote().configureOpenClawGatewayCredential(request),
    ),
    setOpenClawPluginTool: async request => unwrapPluginInventory(
      'setOpenClawPluginTool', await remote().setOpenClawPluginTool(request),
    ),
    setOpenClawPluginEnabled: async request => unwrapPluginInventory(
      'setOpenClawPluginEnabled', await remote().setOpenClawPluginEnabled(request),
    ),
    clawHubState: async () => unwrapPluginInventory('clawHubState', await remote().clawHubState()),
    prepareClawHubCli: async () => unwrapPluginInventory('prepareClawHubCli', await remote().prepareClawHubCli()),
    clawHubInstallSkill: async request => unwrapPluginInventory('clawHubInstallSkill', await remote().clawHubInstallSkill(request)),
    clawHubInstallPackage: async request => unwrapPluginInventory('clawHubInstallPackage', await remote().clawHubInstallPackage(request)),
  }
}

/** Adapt the optional Host Remote to the ChatGPT Web Settings switch. */
function chatGptWebClient(ctx: ClientContext): ChatGptWebBridgeClient {
  const remote = (): PluginInventoryChatGptWebRemote => {
    const value = ctx.get('remote.pluginInventory') as PluginInventoryChatGptWebRemote | undefined
    if (value === undefined) throw new Error('ChatGPT Web is unavailable on this host.')
    return value
  }
  return {
    state: async () => unwrapPluginInventory('chatGptWebState', await remote().chatGptWebState()),
    enable: async () => unwrapPluginInventory('enableChatGptWeb', await remote().enableChatGptWeb()),
    disable: async () => unwrapPluginInventory('disableChatGptWeb', await remote().disableChatGptWeb()),
  }
}

/** Adapt the generated Host Remote to the tiny browser-safe card interface. */
function localModelClient(ctx: ClientContext): PhoenixLocalModelClient {
  const remote = (): PluginInventoryLocalRemote => pluginInventoryLocalRemote(ctx)
  return {
    state: async () => unwrapPluginInventory('localModelState', await remote().localModelState()),
    mediaSetupState: async () => unwrapPluginInventory('mediaSetupState', await remote().mediaSetupState()),
    startMediaSetup: async () => unwrapPluginInventory('startMediaSetup', await remote().startMediaSetup({ acceptTerms: true })),
    hardwareState: async () => unwrapPluginInventory('hardwareState', await remote().hardwareState()),
    searchLibrary: async request => unwrapPluginInventory('searchLocalModelLibrary', await remote().searchLocalModelLibrary(request)),
    strataMaintenance: async action => unwrapPluginInventory('strataMaintenance', await remote().strataMaintenance({ action })),
    strataMaintenanceState: async () => unwrapPluginInventory('strataMaintenanceState', await remote().strataMaintenanceState()),
    install: async modelId => unwrapPluginInventory('installLocalModel', await remote().installLocalModel({ modelId })),
    start: async () => unwrapPluginInventory('startLocalModel', await remote().startLocalModel()),
    stop: async () => unwrapPluginInventory('stopLocalModel', await remote().stopLocalModel()),
    uninstall: async modelId => unwrapPluginInventory('uninstallLocalModel', await remote().uninstallLocalModel({ modelId })),
    removeFromOllama: async modelId => unwrapPluginInventory(
      'deleteInstalledOllamaModel', await remote().deleteInstalledOllamaModel({ modelId }),
    ),
    setMode: async mode => unwrapPluginInventory('setLocalModelMode', await remote().setLocalModelMode({ mode })),
    setThinking: async thinking => unwrapPluginInventory('setLocalModelThinking', await remote().setLocalModelThinking({ thinking })),
    recalibrateContext: async modelId => unwrapPluginInventory('recalibrateLocalModelContext', await remote().recalibrateLocalModelContext({ modelId })),
    setContextPreference: async (modelId, preference) => unwrapPluginInventory('setLocalModelContext', await remote().setLocalModelContext({ modelId, preference })),
    setDefaultModel: async modelId => unwrapPluginInventory(
      'setDefaultLocalModel',
      await remote().setDefaultLocalModel({ modelId }),
    ),
  }
}

/**
 * Refetch the Models snapshot only after its first load.
 *
 * @param controller - Models settings store whose loaded snapshot may be refreshed.
 * @returns Nothing; refresh is dispatched asynchronously when the store is active.
 */
export function refreshIfLoaded(controller: ModelsSettingsStore): void {
  if (controller.store.getSnapshot().status === 'idle') return
  void controller.load()
}

/** Services required by the Models/Connectors settings plugin. */
export const inject = [
  'slots',
  'locale',
  'connection',
  'remote',
  'settingsScope',
  'settingsSchema',
]

/**
 * Register Models, Connectors, and onboarding surfaces.
 *
 * @param ctx - Browser Cordis context that owns slots, locale, connection, and settings services.
 * @returns Nothing; registrations are owned and disposed by the Cordis fiber.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, es }), 'ui-settings-models: copy dictionaries')
  ctx.effect(
    () => ctx.locale.register(LOCAL_NS, { zh: localZh, en: localEn, es: localEs }),
    'ui-settings-models: Phoenix Local copy dictionaries',
  )
  ctx.effect(
    () => ctx.locale.register(CONNECTORS_NS, { zh: connectorZh, en: connectorEn, es: connectorEs }),
    'ui-settings-models: connector dictionaries',
  )

  const connection = ctx.get('connection') as ConnectionHandle
  const schema = createSettingsSchemaOperations(ctx.settingsSchema)
  const controller = new ModelsSettingsStore(connection.api, schema, ctx.settingsScope.describe())
  const t = ctx.locale.bind(NS) as ModelsSectionInjected['t']
  const localT = ctx.locale.bind(LOCAL_NS) as ModelsWithLocalSectionInjected['localT']
  const connectorT = ctx.locale.bind(CONNECTORS_NS) as ConnectorsSettingsSectionProps['connectorT']
  const localModel = localModelClient(ctx)
  const readHardware = async () => unwrapPluginInventory('hardwareState', await pluginInventoryLocalRemote(ctx).hardwareState())
  const readTelemetry = async () => unwrapPluginInventory('tokenTelemetry', await pluginInventoryLocalRemote(ctx).tokenTelemetry())
  const readUpdate = async () => unwrapPluginInventory('updateState', await pluginInventoryLocalRemote(ctx).updateState())
  const mcpRegistry = mcpRegistryClient(ctx)
  const telegram = telegramBotClient(ctx)
  const oddsApi = theOddsApiClient(ctx)
  const loadEclipseCatalog = (): Promise<readonly EclipseCatalogChoice[]> =>
    loadEclipseCodexCatalog(connection.api)
  const injected = (): ModelsSectionInjected => ({
    controller,
    hooks: { snapshot: controller.store },
    api: connection.api,
    schema,
    t,
  })
  const localInjected = (): ModelsWithLocalSectionInjected => ({ localModel, localT })
  const eclipseInjected = () => ({
    controller,
    api: connection.api,
    t,
    loadCatalog: loadEclipseCatalog,
  })
  const assistantMailRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
  const assistantMail: AssistantMailClient = {
    call: async (action, input = {}) => {
      const result = await connection.rpc.call('/phoenix-mail', action, input)
      if (!result.ok) throw new Error(result.error.message)
      const value: unknown = result.value
      const stringOrAbsent = (candidate: unknown): boolean => candidate === undefined || typeof candidate === 'string'
      if (!assistantMailRecord(value) || !assistantMailRecord(value.account)
        || !Array.isArray(value.jobs) || !Array.isArray(value.account.contacts)
        || typeof value.account.state !== 'string' || typeof value.connection !== 'string'
        || !(value.account.contacts as unknown[]).every(contact => typeof contact === 'string')
        || ![value.account.inboxId, value.account.ownerEmail, value.account.ownerLink, value.account.sessionId].every(stringOrAbsent)
        || (value.account.ownerLink !== undefined
          && (typeof value.account.ownerLink !== 'string'
             || !['attached', 'pending', 'provider-conflict'].includes(value.account.ownerLink)))
        || !(value.jobs as unknown[]).every(job => assistantMailRecord(job)
          && typeof job.id === 'string' && typeof job.title === 'string' && typeof job.state === 'string'
          && stringOrAbsent(job.summary) && stringOrAbsent(job.error))
        || (value.providerIssue !== undefined && (!assistantMailRecord(value.providerIssue)
          || typeof value.providerIssue.status !== 'number'
          || ![value.providerIssue.code, value.providerIssue.reason,
            value.providerIssue.permission, value.providerIssue.fix].every(stringOrAbsent)))
        || (value.startup !== undefined && (!assistantMailRecord(value.startup)
          || typeof value.startup.supported !== 'boolean' || typeof value.startup.enabled !== 'boolean'))) {
        throw new Error('Invalid local mailbox response')
      }
      return value as unknown as AssistantMailSnapshot
    },
    checkConsoleKey: async (apiKey) => {
      const result = await connection.rpc.call('/phoenix-mail', 'console-key-check', { apiKey })
      if (!result.ok) throw new Error(result.error.message)
      const value: unknown = result.value
      if (!assistantMailRecord(value)
        || value.valid !== true
        || typeof value.organizationId !== 'string'
        || typeof value.inboxCount !== 'number'
        || (value.inboxLimit !== undefined && typeof value.inboxLimit !== 'number')
        || typeof value.capacityAvailable !== 'boolean'
        || typeof value.inboxRead !== 'boolean'
        || (value.reusableInboxId !== undefined && typeof value.reusableInboxId !== 'string')
        || (value.scopeType !== undefined && (typeof value.scopeType !== 'string'
           || !['organization', 'pod', 'inbox'].includes(value.scopeType)))
        || (value.inboxCreate !== undefined && typeof value.inboxCreate !== 'boolean')
        || (value.messageSend !== undefined && typeof value.messageSend !== 'boolean')
        || (value.currentInboxAccess !== undefined && typeof value.currentInboxAccess !== 'boolean')
        || (value.messageRead !== undefined && typeof value.messageRead !== 'boolean')
        || (value.realtime !== undefined && typeof value.realtime !== 'boolean')
        || (value.authenticationType !== undefined && typeof value.authenticationType !== 'string')) {
        throw new Error('Invalid AgentMail API key check response')
      }
      return {
        valid: true as const,
        organizationId: value.organizationId,
        ...(value.authenticationType === undefined ? {} : { authenticationType: value.authenticationType }),
        inboxCount: value.inboxCount,
        ...(value.inboxLimit === undefined ? {} : { inboxLimit: value.inboxLimit }),
        capacityAvailable: value.capacityAvailable,
        inboxRead: value.inboxRead,
        ...(value.reusableInboxId === undefined ? {} : { reusableInboxId: value.reusableInboxId }),
        ...(value.scopeType === undefined ? {} : { scopeType: value.scopeType as 'organization' | 'pod' | 'inbox' }),
        ...(value.inboxCreate === undefined ? {} : { inboxCreate: value.inboxCreate }),
        ...(value.messageSend === undefined ? {} : { messageSend: value.messageSend }),
        ...(value.currentInboxAccess === undefined ? {} : { currentInboxAccess: value.currentInboxAccess }),
        ...(value.messageRead === undefined ? {} : { messageRead: value.messageRead }),
        ...(value.realtime === undefined ? {} : { realtime: value.realtime }),
      }
    },
    prepareClaim: async () => {
      const result = await connection.rpc.call('/phoenix-mail', 'claim', {})
      if (!result.ok) throw new Error(result.error.message)
      const value: unknown = result.value
      if (!assistantMailRecord(value)
        || value.copied !== true
        || typeof value.inboxId !== 'string'
        || typeof value.claimUrl !== 'string'
        || value.claimUrl !== 'https://console.agentmail.to/claim') {
        throw new Error('Invalid local mailbox claim response')
      }
      return { copied: true as const, inboxId: value.inboxId, claimUrl: value.claimUrl }
    },
  }
  const connectorsInjected = (): ConnectorsSettingsSectionProps => ({
    api: connection.api.authorization,
    assistantMail,
    t,
    connectorT,
    chatGptWeb: chatGptWebClient(ctx),
    settings: connection.api.settings,
    mcpRegistry,
    telegram,
    oddsApi,
    onAuthorized: () => { refreshIfLoaded(controller) },
  })
  const deepSeekOnboardingInjected = (): DeepSeekOnboardingInjected => ({
    controller,
    hooks: { models: controller.store },
    api: connection.api,
    schema,
    t,
  })
  const welcomeController = new WelcomeNoticeStore(ctx.settingsScope.bind({
    namespace: WELCOME_NOTICE_SETTINGS_NAMESPACE,
    decode: decodeWelcomeSection,
  }))
  const welcomeInjected = (): WelcomeNoticeInjected => ({
    controller: welcomeController,
    hooks: { welcome: welcomeController.store },
    t,
  })

  ctx.effect(() => {
    const refreshModels = (): void => { refreshIfLoaded(controller) }
    const disposers = [
      ctx.remote.$on('settings/document-updated', () => { refreshModels() }),
      ctx.remote.$on('credentials/reference-updated', refreshModels),
      ctx.remote.$on('llm/adapters-updated', refreshModels),
      ctx.on('connection/reset', refreshModels),
    ]
    return () => {
      welcomeController.dispose()
      for (const dispose of disposers) dispose()
    }
  }, 'ui-settings-models: pushed invalidations')

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'models',
    order: 10,
    label: () => t('nav'),
    inject: injected,
  }, ModelsSection))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'models-local',
    order: 10.5,
    label: () => localT('nav'),
    inject: localInjected,
  }, ModelsWithLocalSection))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'hardware',
    order: 30,
    label: () => localT('hardwareNav'),
    inject: () => ({ readHardware, readRuntime: localModel.state.bind(localModel), readTelemetry, readUpdate, t: localT }),
  }, HardwarePanel))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'agents-cli',
    order: 10.75,
    label: () => t('cliNav'),
    inject: () => ({ api: connection.api.authorization, t }),
  }, CliAccountsSection))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'eclipse',
    order: 11,
    label: () => t('eclipseNav'),
    inject: eclipseInjected,
  }, EclipseRoutingPanel))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'connectors',
    order: 12,
    label: () => connectorT('nav'),
    inject: () => ({ ...connectorsInjected(), scope: 'mcp' as const }),
  }, ConnectorsSettingsSection))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'mail',
    order: 12.1,
    label: () => connectorT('mailNav'),
    inject: () => ({ ...connectorsInjected(), scope: 'mail' as const }),
  }, ConnectorsSettingsSection))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'connected-services',
    order: 12.2,
    label: () => connectorT('servicesNav'),
    inject: () => ({ ...connectorsInjected(), scope: 'services' as const }),
  }, ConnectorsSettingsSection))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'browser-models',
    order: 10.6,
    label: () => connectorT('browserNav'),
    inject: () => ({ ...connectorsInjected(), scope: 'browser' as const }),
  }, ConnectorsSettingsSection))
  ctx.slots.inject('settings.onboarding', () => ctx.slots.register({
    name: 'settings.onboarding',
    id: 'welcome-notice',
    order: -100,
    inject: welcomeInjected,
  }, WelcomeNotice))
  ctx.slots.inject('settings.onboarding', () => ctx.slots.register({
    name: 'settings.onboarding',
    id: 'deepseek-official',
    order: 0,
    inject: deepSeekOnboardingInjected,
  }, DeepSeekOnboardingDialog))
}
