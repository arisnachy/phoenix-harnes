/**
 * Settings shell and ownerless-copy plugin, browser half: renders the
 * `sidebar.settings` occupant — panel chrome, section navigation, and the
 * onboarding stage — and registers everything on the Settings pages that
 * belongs to no single feature: the trigger/header chrome content,
 * local-document action, General section, and `settings` dictionaries.
 * Feature-owned rows and sections stay with their features.
 * Export discipline: packages/client/AGENTS.md.
 */
import type { ClientContext } from '@phoenix-ai/dsh-client-runtime/client'
import type { ConnectionHandle } from '@phoenix-ai/dsh-api-remotes/client'
import { resolveSlotLabel } from '@phoenix-ai/dsh-client-ui-slots'
// Type-only: the settings slot declarations plus the ctx.settingsScope Context
// merge. Cross-plugin collaboration goes through the service, never a value
// import (client bundle purity gate).
import type {} from '@phoenix-ai/dsh-client-ui-settings/client'
// Type-only: pulls ctx.locale into this program.
import type {} from '@phoenix-ai/dsh-client-locale/client'
import type {
  SettingsOnboardingStep, SettingsRootInjected, SettingsSectionRow,
} from './shell-contract.ts'
import { SettingsRoot } from './SettingsRoot.tsx'
import { CloseLabel, HeaderContent, TriggerContent } from './chrome.tsx'
import { GeneralSection, TaskSettingsSection } from './GeneralSection.tsx'
import { DiagnosticsRow } from './DiagnosticsRow.tsx'
import { LocationRow } from './LocationRow.tsx'
import { VersionHistorySection, type VersionHistorySectionInjected } from './VersionHistorySection.tsx'
import { TokenTelemetrySection, type TokenTelemetrySectionInjected } from './TokenTelemetrySection.tsx'
import type { DiagnosticsRowInjected } from './DiagnosticsRow.tsx'
import { SettingsDocumentAction } from './SettingsDocumentAction.tsx'
import type { SettingsDocumentActionInjected } from './SettingsDocumentAction.tsx'
import { SettingsDocumentStore } from './settings-document-store.ts'
import { en, es, zh, type SettingsKey } from './locales.ts'

export type {
  CloseLabelProps, HeaderContentProps, TriggerContentProps,
} from './chrome.tsx'
export type {
  GeneralSectionComponentProps,
} from './GeneralSection.tsx'
export type { DiagnosticsRowInjected, DiagnosticsRowProps } from './DiagnosticsRow.tsx'
export type { VersionHistorySectionInjected, VersionHistorySectionProps } from './VersionHistorySection.tsx'
export type { TokenTelemetrySectionInjected, TokenTelemetrySectionProps } from './TokenTelemetrySection.tsx'
export type { SettingsDocumentActionInjected, SettingsDocumentActionProps } from './SettingsDocumentAction.tsx'
export type { SettingsDocumentState } from './settings-document-store.ts'
export { SettingsDocumentStore } from './settings-document-store.ts'
export type { SettingsKey } from './locales.ts'

declare module '@phoenix-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Shell chrome + shell-owned General section copy. */
    settings: SettingsKey
  }
}

/** Dictionary namespace owned by this plugin (shell chrome + General copy). */
const NS = 'settings'

/**
 * Required services (cordis fiber inject). The target slots are declared by
 * ui-settings' apply, whose activation order relative to this one is NOT
 * constrained; registrations depend on their slots through `slots.inject()`.
 */
export const inject = ['slots', 'locale', 'connection', 'settingsScope', 'remote', 'remote.pluginInventory']

/**
 * Register the `settings` dictionaries, the chrome content, and the General
 * section, each once its slot declaration is on the ledger.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, es }), 'ui-settings-general: dictionaries')

  // Copy freshness is framework-owned: components read the standard `t`
  // seat, and the nav label is a thunk the owner resolves per render — no
  // locale/change re-registration wiring.
  const t = ctx.locale.bind(NS)
  const connection = ctx.get('connection') as ConnectionHandle
  // The action follows the shared describe mirror, whose owning plugin
  // already refreshes it on document commits and reconnects.
  const documentController = connection.isLoopback
    ? new SettingsDocumentStore(connection.api, ctx.settingsScope.describe())
    : undefined
  const documentInjected = documentController === undefined
    ? undefined
    : (): SettingsDocumentActionInjected => ({
      controller: documentController,
      hooks: { snapshot: documentController.store },
    })
  ctx.effect(() => () => { documentController?.dispose() }, 'ui-settings-general: document action directory')
  // The settings shell: this package occupies the sidebar-owned hole and
  // declares the settings slots. Ledger → nav-row projection as an observable
  // source (uSES contract: getSnapshot returns the cached rows until the
  // ledger version moves). Labels may be locale-following thunks, so the cache
  // key includes the locale revision and subscribers ride both sources.
  let rowsVersion = -1
  let rowsRevision = -1
  let rows: readonly SettingsSectionRow[] = []
  let onboardingVersion = -1
  let onboardingSteps: readonly SettingsOnboardingStep[] = []
  const shellInjected = (): SettingsRootInjected => ({
    shellText: t,
    hooks: {
      sections: {
        getSnapshot: () => {
          const version = ctx.slots.getVersion('settings.section')
          const revision = ctx.locale.getSnapshot().revision
          if (version !== rowsVersion || revision !== rowsRevision) {
            rowsVersion = version
            rowsRevision = revision
            rows = ctx.slots.entries('settings.section')
              .map(e => ({
                /* v8 ignore next -- list-slot registration requires id (SlotCore rejects an entry without one) */
                id: e.options.id ?? '',
                order: e.options.order ?? 0,
                label: resolveSlotLabel(e.options.label) ?? '',
              }))
              .sort((a, b) => a.order - b.order)
          }
          return rows
        },
        subscribe: (listener) => {
          const offLedger = ctx.slots.subscribe('settings.section', listener)
          const offLocale = ctx.locale.subscribe(listener)
          return () => {
            offLedger()
            offLocale()
          }
        },
      },
      onboardingSteps: {
        getSnapshot: () => {
          const version = ctx.slots.getVersion('settings.onboarding')
          if (version !== onboardingVersion) {
            onboardingVersion = version
            onboardingSteps = ctx.slots.entries('settings.onboarding')
              .map(e => ({
                /* v8 ignore next -- list-slot registration requires id */
                id: e.options.id ?? '',
                order: e.options.order ?? 0,
              }))
              .sort((a, b) => a.order - b.order)
          }
          return onboardingSteps
        },
        subscribe: listener => ctx.slots.subscribe('settings.onboarding', listener),
      },
    },
  })
  ctx.slots.inject('sidebar.settings', () => ctx.slots.register({
    name: 'sidebar.settings',
    children: {
      'settings.trigger': { kind: 'single', scope: 'root' },
      'settings.trigger.trailing': { kind: 'single', scope: 'session-maybe' },
      'settings.header': { kind: 'single', scope: 'root' },
      'settings.action': { kind: 'list', scope: 'root' },
      'settings.close': { kind: 'single', scope: 'root' },
      'settings.section': { kind: 'list', scope: 'root' },
      'settings.onboarding': { kind: 'list', scope: 'root' },
    },
    inject: shellInjected,
  }, SettingsRoot))

  ctx.slots.inject('settings.trigger', () =>
    ctx.slots.register({ name: 'settings.trigger', locale: NS }, TriggerContent))
  ctx.slots.inject('settings.header', () =>
    ctx.slots.register({ name: 'settings.header', locale: NS }, HeaderContent))
  if (documentInjected !== undefined) {
    ctx.slots.inject('settings.action', () => ctx.slots.register({
      name: 'settings.action',
      id: 'open-document',
      order: 0,
      locale: NS,
      inject: documentInjected,
    }, SettingsDocumentAction))
  }
  ctx.slots.inject('settings.close', () =>
    ctx.slots.register({ name: 'settings.close', locale: NS }, CloseLabel))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'general',
    order: 0,
    label: () => t('general.nav'),
    locale: NS,
    children: { 'settings.general.item': { kind: 'list', scope: 'root' } },
  }, GeneralSection))
  const taskSettingsRpc = connection as unknown as {
    rpc: { call(channel: string, endpoint: string, payload: unknown): Promise<{ ok: true; value: unknown } | { ok: false; error: { message: string } }> }
  }
  const taskPolicy = async (endpoint: string, payload: unknown) => {
    const reply = await taskSettingsRpc.rpc.call('/phoenix-tasks', endpoint, payload)
    if (!reply.ok) throw new Error(reply.error.message)
    const value = reply.value
    if (value === null || typeof value !== 'object' || !('enabled' in value) || typeof value.enabled !== 'boolean'
      || !('catchUpBatch' in value) || typeof value.catchUpBatch !== 'number') throw new Error('Invalid scheduler settings')
    return { enabled: value.enabled, catchUpBatch: value.catchUpBatch }
  }
  const taskSettings = {
    readSettings: () => taskPolicy('settings', {}),
    saveSettings: (settings: { enabled: boolean; catchUpBatch: number }) => taskPolicy('settings-update', settings),
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'tasks',
    order: 48,
    label: 'Tareas y automatizaciones',
    inject: () => taskSettings,
  }, TaskSettingsSection))
  const history: VersionHistorySectionInjected = {
    readUpdateState: async () => {
      const bridge = ctx.remote.pluginInventory
      if (typeof bridge.updateState !== 'function') throw new Error('PHOENIX_UPDATE_HOST_REQUIRED')
      const reply = await bridge.updateState()
      if (!reply.ok) throw new Error(reply.error.code)
      return reply.value
    },
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'versions',
    order: 55,
    label: () => t('version.nav'),
    locale: NS,
    inject: () => history,
  }, VersionHistorySection))

  const telemetry: TokenTelemetrySectionInjected = {
    readTelemetry: async () => {
      const bridge = ctx.remote.pluginInventory
      if (typeof bridge.tokenTelemetry !== 'function') {
        throw new Error('TELEMETRY_HOST_UPDATE_REQUIRED')
      }
      const reply = await bridge.tokenTelemetry()
      if (!reply.ok) throw new Error(reply.error.code)
      return reply.value
    },
    setTelemetry: async (enabled) => {
      const bridge = ctx.remote.pluginInventory
      if (typeof bridge.setTokenTelemetry !== 'function') {
        throw new Error('TELEMETRY_HOST_UPDATE_REQUIRED')
      }
      const reply = await bridge.setTokenTelemetry({ enabled })
      if (!reply.ok) throw new Error(reply.error.code)
      return reply.value
    },
    clearTelemetry: async () => {
      const bridge = ctx.remote.pluginInventory
      if (typeof bridge.clearTokenTelemetry !== 'function') {
        throw new Error('TELEMETRY_HOST_UPDATE_REQUIRED')
      }
      const reply = await bridge.clearTokenTelemetry()
      if (!reply.ok) throw new Error(reply.error.code)
      return reply.value
    },
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'telemetry',
    order: 65,
    label: () => t('telemetry.nav'),
    locale: NS,
    inject: () => telemetry,
  }, TokenTelemetrySection))

  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'phoenix-location',
    order: 85,
    locale: NS,
  }, LocationRow))

  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'phoenix-diagnostics',
    order: 90,
    locale: NS,
    inject: (): DiagnosticsRowInjected => ({ host: connection.api.host }),
  }, DiagnosticsRow))
}
