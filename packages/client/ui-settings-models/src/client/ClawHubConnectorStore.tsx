import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { ClawHubCatalogItem, ClawHubFamily, ClawHubState, OpenClawRoutingSnapshot, OpenClawRoutedTool, OpenClawGatewayCredentialState } from '@phoenix-ai/dsh-api-remotes/client'
import type { ConnectorKey } from './connectors-locales.ts'
import type { McpRegistryClient } from './AuthorizationPanel.tsx'
import { OpenClawEnginePanel } from './OpenClawEnginePanel.tsx'
import { CONNECTOR_CATALOG } from './connector-catalog.ts'
import css from './ConnectorsSection.module.css'

export interface ClawHubConnectorStoreProps {
  registry?: McpRegistryClient | undefined
  t: (key: ConnectorKey) => string
  connectedIds: readonly string[]
}
const families: readonly ClawHubFamily[] = ['code-plugin', 'bundle-plugin', 'skill']
function duplicate(item: ClawHubCatalogItem, _connectedIds: readonly string[]): boolean {
  // Never duplicate a PHOENIX-native connector, regardless of login status.
  // Installed ClawHub resources are retained instead of silently disappearing.
  const slug = item.name.split('/').at(-1)?.toLowerCase() ?? ''
  return CONNECTOR_CATALOG.some(def =>
    [def.id, def.providerFamily, def.name, ...(def.aliases ?? [])]
      .some(alias => alias?.toLowerCase() === slug))
}

/** Live ClawHub store in the existing Connectors page, not a second settings area. */
export function ClawHubConnectorStore({ registry, t, connectedIds }: ClawHubConnectorStoreProps): ReactNode {
  const [family, setFamily] = useState<ClawHubFamily>('code-plugin')
  const [official, setOfficial] = useState(false)
  const [limit, setLimit] = useState(24)
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const [reload, setReload] = useState(0)
  const [items, setItems] = useState<readonly ClawHubCatalogItem[] | null>(null)
  const [runtime, setRuntime] = useState<ClawHubState | null>(null)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [preparing, setPreparing] = useState(false)
  const [installedPlugins, setInstalledPlugins] = useState<readonly string[]>([])
  const [routing, setRouting] = useState<OpenClawRoutingSnapshot | null>(null)
  const [routingBusy, setRoutingBusy] = useState<string | null>(null)
  const [pluginBusy, setPluginBusy] = useState<string | null>(null)
  const [routingError, setRoutingError] = useState(false)
  const [routingRefresh, setRoutingRefresh] = useState(0)
  const [authorizationUrl, setAuthorizationUrl] = useState<string | null>(null)
  const [gatewayCredential, setGatewayCredential] = useState<OpenClawGatewayCredentialState | null>(null)
  const [gatewaySaving, setGatewaySaving] = useState(false)
  const { browse, readState, installSkill, installPackage, prepareCli, inspectTools,
    setRoutingPermission, setPluginEnabled, readGatewayCredential, saveGatewayCredential } = useMemo(() => ({
    browse: registry?.clawHubCatalog?.bind(registry),
    readState: registry?.clawHubState?.bind(registry),
    installSkill: registry?.clawHubInstallSkill?.bind(registry),
    installPackage: registry?.clawHubInstallPackage?.bind(registry),
    prepareCli: registry?.prepareClawHubCli?.bind(registry),
    inspectTools: registry?.openClawPluginTools?.bind(registry),
    setRoutingPermission: registry?.setOpenClawPluginTool?.bind(registry),
    setPluginEnabled: registry?.setOpenClawPluginEnabled?.bind(registry),
    readGatewayCredential: registry?.openClawGatewayCredential?.bind(registry),
    saveGatewayCredential: registry?.configureOpenClawGatewayCredential?.bind(registry),
  }), [registry])

  useEffect(() => {
    if (readState === undefined) {
      setRuntime(null)
      return
    }
    let active = true
    void readState().then((value) => { if (active) setRuntime(value) }, () => { if (active) setRuntime(null) })
    return () => { active = false }
  }, [readState, reload])
  useEffect(() => {
    setItems(null)
    setError(false)
    if (browse === undefined) return
    let active = true
    void browse({ family, query, officialOnly: official, limit }).then(
      (value) => { if (active) setItems(value.items) },
      () => { if (active) setError(true) },
    )
    return () => { active = false }
  }, [browse, family, query, official, limit, reload])

  useEffect(() => {
    setRoutingError(false)
    if (inspectTools === undefined) {
      setRouting(null)
      return
    }
    let active = true
    void inspectTools().then(
      (snapshot) => { if (active) setRouting(snapshot) },
      () => { if (active) setRoutingError(true) },
    )
    return () => { active = false }
  }, [inspectTools, routingRefresh, reload])

  const approveTool = (tool: OpenClawRoutedTool): void => {
    if (setRoutingPermission === undefined || routingBusy !== null) return
    const key = tool.pluginId + ':' + tool.name
    setRoutingBusy(key)
    setRoutingError(false)
    void setRoutingPermission({ pluginId: tool.pluginId, toolName: tool.name,
      approved: !tool.approved }).then(
      (value) => { setRouting(value) },
      () => { setRoutingError(true) },
    ).finally(() => { setRoutingBusy(null) })
  }

  const togglePlugin = (pluginId: string, enabled: boolean): void => {
    if (setPluginEnabled === undefined || pluginBusy !== null) return
    setPluginBusy(pluginId)
    setRoutingError(false)
    void setPluginEnabled({ pluginId, enabled }).then(
      (value) => { setRouting(value); setRoutingRefresh(n => n + 1) },
      () => { setRoutingError(true) },
    ).finally(() => { setPluginBusy(null) })
  }

  useEffect(() => {
    if (readGatewayCredential === undefined) {
      setGatewayCredential(null)
      return
    }
    let active = true
    void readGatewayCredential().then((value) => {
      if (active) setGatewayCredential(value)
    }, () => { if (active) setGatewayCredential(null) })
    return () => { active = false }
  }, [readGatewayCredential, routingRefresh])

  const saveToken = (): void => {
    if (gatewaySaving || saveGatewayCredential === undefined) return
    setGatewaySaving(true)
    setNotice('')
    void saveGatewayCredential({ auto: true }).then(
      (value) => {
        setGatewayCredential(value)
        setAuthorizationUrl(value.authorizationUrl ?? null)
        setNotice(t(value.configured ? 'storeGatewayTokenSaved' : 'storeGatewayBrowserOnly'))
        setRoutingRefresh(n => n + 1)
      },
      () => { setAuthorizationUrl(null); setNotice(t('storeGatewayTokenError')) },
    ).finally(() => { setGatewaySaving(false) })
  }

  const fresh = (items ?? []).filter(item => item.installed || !duplicate(item, connectedIds))
    .sort((left, right) => Number(right.installed) - Number(left.installed))
  const hidden = (items?.length ?? 0) - fresh.length
  const familyLabel = (value: ClawHubFamily): string => value === 'skill'
    ? t('storeSkills') : value === 'code-plugin' ? t('storePlugins') : t('storeBundles')
  const install = (item: ClawHubCatalogItem): void => {
    if (item.family !== 'skill' || installSkill === undefined || busy !== null || runtime?.cliStatus !== 'ready') return
    setBusy(item.name)
    setNotice('')
    void installSkill({ name: item.name, family: 'skill' }).then(
      () => { setNotice(t('storeInstalled')); setReload(n => n + 1) },
      () => { setNotice(t('storeInstallFailed')) },
    ).finally(() => { setBusy(null) })
  }

  const installNative = (item: ClawHubCatalogItem): void => {
    if (item.family === 'skill' || item.installed || installedPlugins.includes(item.name)
      || busy !== null || installPackage === undefined || runtime?.openclaw !== 'available') return
    setBusy(item.name)
    setNotice('')
    void installPackage({ name: item.name, family: item.family }).then(
      () => {
        setInstalledPlugins(current => current.includes(item.name) ? current : [...current, item.name])
        setNotice(t('storeNativeInstalled'))
        setRoutingRefresh(n => n + 1)
        setReload(n => n + 1)
      },
      () => { setNotice(t('storeNativeInstallError')) },
    ).finally(() => { setBusy(null) })
  }

  const prepare = (): void => {
    if (preparing || prepareCli === undefined) return
    setPreparing(true)
    setNotice('')
    void prepareCli().then(
      (value) => { setRuntime(value); setNotice(t('storeCliRepairSuccess')); setReload(n => n + 1) },
      () => { setNotice(t('storeCliRepairError')); setReload(n => n + 1) },
    ).finally(() => { setPreparing(false) })
  }
  const cliStatus = runtime?.cliStatus
  const cliLabel = cliStatus === 'ready' ? t('storeCliReady')
    : cliStatus === 'installing' ? t('storeCliInstalling')
      : cliStatus === 'install-failed' ? t('storeCliFailed')
        : cliStatus === 'incompatible-node' ? t('storeCliIncompatible')
          : cliStatus === 'missing' ? t('storeCliMissing') : t('storeCliStatusUnknown')
  return (
    <section className={css.block} data-clawhub-store="true" aria-label={t('storeTitle')}>
      <div className={css.heading}>
        <div><h3>{t('storeTitle')}</h3><p>{t('storeDescription')}</p></div>
        <a href="https://clawhub.ai" target="_blank" rel="noreferrer">{t('storeWebsite')}</a>
      </div>
      <div className={css.toolbar}>
        <strong>{cliLabel}</strong>
        <span className={css.safetyNote}>{runtime?.openclaw === 'available'
          ? t('storeRuntimeReady') : t('storeRuntimeNotReady')}</span>
        {runtime?.cliVersion ? <span className={css.safetyNote}>{t('storeCliVersion')}: {runtime.cliVersion}</span> : null}
        {runtime?.latestCliVersion ? <span className={css.safetyNote}>{t('storeCliLatest')}: {runtime.latestCliVersion}</span> : null}
        {runtime?.failureReason ? <span className={css.safetyNote}>{t('storeCliReason')}: {runtime.failureReason}</span> : null}
        <button className={css.compactButton} type="button"
          disabled={preparing || prepareCli === undefined}
          onClick={prepare}>{preparing ? t('storeCliRepairing') : t('storeCliRepair')}</button>
      </div>
      <div className={css.toolbar}>
        <div className={css.filters}>
          {families.map(value => (
            <button type="button" key={value} aria-pressed={family === value}
              className={family === value ? css.filterActive : undefined}
              onClick={() => { setFamily(value); setQuery(''); setDraft('') }}>{familyLabel(value)}</button>
          ))}
        </div>
        <label className={css.safetyNote}>
          <input type="checkbox" checked={official} onChange={(e) => { setOfficial(e.currentTarget.checked) }}/>
          {' '}{t('storeOfficial')}
        </label>
      </div>
      <form className={css.toolbar} onSubmit={(event) => { event.preventDefault(); setQuery(draft.trim()) }}>
        <input className={css.search} type="search" maxLength={80} aria-label={t('storeSearch')}
          placeholder={t('storeSearch')} value={draft} onChange={(e) => { setDraft(e.currentTarget.value) }} />
        <button className={css.compactButton} type="submit">{t('storeSearchAction')}</button>
        <button className={css.compactButton} type="button" onClick={() => { setReload(n => n + 1) }}>
          {t('storeReload')}
        </button>
      </form>
      {error || browse === undefined ? <p role="alert">{t('storeUnavailable')}</p> : null}
      {!error && browse !== undefined && items === null ? <p>{t('storeLoading')}</p> : null}
      {hidden > 0 ? <p className={css.safetyNote}>{hidden} {t('storeHidden')}</p> : null}
      {items !== null && fresh.length === 0 ? <p>{t('storeEmpty')}</p> : null}
      {items !== null && fresh.length > 0 ? (
        <div className={css.presetGrid}>
          {fresh.map(item => (
            <article key={item.family + item.name} className={css.presetCard}>
              <strong className={css.presetName}>{item.displayName}</strong>
              <small>{item.name} · {item.version}</small>
              <p>{item.description}</p>
              <div className={css.chips}>
                <span>{item.official ? t('storeOfficial') : t('storeCommunity')}</span>
                {item.installed ? <span>{t('storeInstalledStatus')}</span> : null}
              </div>
              {item.family === 'skill' ? (
                <button className={css.compactButton} type="button"
                  disabled={busy !== null || item.installed || installSkill === undefined || runtime?.cliStatus !== 'ready'}
                  onClick={() => { install(item) }}>
                  {item.installed ? t('storeInstalledStatus') : busy === item.name ? t('storeInstalling') : t('storeInstall')}
                </button>
              ) : (
                <div className={css.toolbar}>
                  <button className={css.compactButton} type="button"
                    disabled={busy !== null || installPackage === undefined
                      || runtime?.openclaw !== 'available' || item.installed || installedPlugins.includes(item.name)}
                    onClick={() => { installNative(item) }}>
                    {item.installed || installedPlugins.includes(item.name) ? t('storeNativeInstalledStatus')
                      : busy === item.name ? t('storeInstalling') : t('storeNativeInstall')}
                  </button>
                  {runtime?.openclaw !== 'available' ? (
                    <small>{t('storeRuntimeNotReady')}</small>
                  ) : null}
                  <details>
                    <summary>{t('storeAuthGuide')}</summary>
                    <p className={css.safetyNote}>{t('storeAuthExplanation')}</p>
                    <p className={css.safetyNote}>{t('storeAuthEnableStep')}</p>
                    <p><a href="https://docs.openclaw.ai/plugins" target="_blank" rel="noreferrer">
                      {t('storeAuthDocs')}
                    </a></p>
                  </details>
                </div>
              )}
            </article>
          ))}
        </div>
      ) : null}
      {items !== null && items.length >= limit && limit < 60 ? (
        <button type="button" className={css.compactButton}
          onClick={() => { setLimit(current => Math.min(current + 24, 60)) }}>
          {t('storeShowMore')}
        </button>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      <p className={css.safetyNote}>{t('storeInstallIsNotActivation')}</p>
      <div className={css.block} aria-label={t('storeGatewayTokenTitle')}>
        <div className={css.heading}>
          <div>
            <h3>{t('storeGatewayTokenTitle')}</h3>
            <p>{t('storeGatewayTokenHint')}</p>
          </div>
          {saveGatewayCredential !== undefined && authorizationUrl ? (
            <a href={authorizationUrl} target="_blank" rel="noreferrer">
              {t('storeGatewayOpenUi')}
            </a>
          ) : null}
        </div>
        <p className={css.safetyNote}>{gatewayCredential?.configured
          ? t('storeGatewayTokenReady') : t('storeGatewayTokenMissing')}</p>
        <div className={css.toolbar}>
          <button className={css.compactButton} type="button"
            disabled={gatewaySaving || saveGatewayCredential === undefined}
            onClick={saveToken}>
            {gatewaySaving ? t('storeGatewayTokenSaving') : t('storeGatewayTokenSave')}
          </button>
        </div>
        <p className={css.safetyNote}>{t('storeGatewaySecurity')}</p>
      </div>
      <OpenClawEnginePanel registry={registry} />
      <div className={css.block} aria-label={t('storeRoutingTitle')}>
        <div className={css.heading}>
          <div>
            <h3>{t('storeRoutingTitle')}</h3>
            <p>{t('storeRoutingIntro')}</p>
          </div>
          <button className={css.compactButton} type="button"
            disabled={inspectTools === undefined}
            onClick={() => { setRouting(null); setRoutingRefresh(n => n + 1) }}>
            {t('storeRoutingRefresh')}
          </button>
        </div>
        {routingError ? <p role="alert">{t('storeRoutingUnavailable')}</p> : null}
        {routing === null && !routingError ? <p>{t('storeRoutingLoading')}</p> : null}
        {routing !== null && !routing.inspectionAvailable ? <p>{t('storeRoutingUnavailable')}</p> : null}
        {routing !== null && !routing.gatewayCredentialConfigured
          ? <p className={css.safetyNote}>{t('storeRoutingMissingToken')}</p> : null}
        {routing !== null && routing.plugins.length > 0 ? (
          <>
            <h4>{t('storeMyPlugins')}</h4>
            <div className={css.presetGrid}>
              {routing.plugins.map(plugin => (
                <article key={plugin.id} className={css.presetCard}>
                  <strong className={css.presetName}>{plugin.id}</strong>
                  <small>{plugin.loaded ? t('storePluginLoaded')
                    : plugin.enabled ? t('storePluginNeedsRuntime')
                      : plugin.status === 'error' ? t('storePluginFailed') : t('storePluginDisabled')}</small>
                  <button className={css.compactButton} type="button"
                    disabled={pluginBusy !== null || setPluginEnabled === undefined}
                    onClick={() => { togglePlugin(plugin.id, !plugin.enabled) }}>
                    {pluginBusy === plugin.id ? t('storeInstalling')
                      : plugin.enabled ? t('storePluginDisable') : t('storePluginEnable')}
                  </button>
                </article>
              ))}
            </div>
          </>
        ) : null}
        {routing !== null && routing.tools.length === 0 ? <p>{t('storeRoutingEmpty')}</p> : null}
        {routing !== null && routing.tools.length > 0 ? (
          <div className={css.presetGrid}>
            {routing.tools.map(tool => (
              <article className={css.presetCard} key={tool.pluginId + ':' + tool.name}>
                <strong className={css.presetName}>{tool.name}</strong>
                <small>{tool.pluginId}</small>
                <p className={css.safetyNote}>{tool.approved
                  ? t('storeRoutingApproved') : t('storeRoutingDenied')}</p>
                <button className={css.compactButton} type="button"
                  disabled={!tool.imported || routingBusy !== null
                    || setRoutingPermission === undefined}
                  onClick={() => { approveTool(tool) }}>
                  {tool.approved ? t('storeRoutingRevoke') : t('storeRoutingAllow')}
                </button>
              </article>
            ))}
          </div>
        ) : null}
        <p className={css.safetyNote}>{t('storeRoutingPolicy')}</p>
        <p className={css.safetyNote}>{t('storeRoutingOAuth')} {' '}
          <a href="https://docs.openclaw.ai/concepts/oauth" target="_blank" rel="noreferrer">
            {t('storeRoutingDocs')}
          </a>
        </p>
      </div>
      <p className={css.safetyNote}>{t('storeSafety')}</p>
    </section>
  )
}
