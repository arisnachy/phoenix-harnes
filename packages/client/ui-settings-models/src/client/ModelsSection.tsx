/**
 * Theme-aware Models provider catalog. Only registered account flows expose
 * OAuth; all edits and additions use a single keyboard-accessible wizard modal.
 * Host credential writes and runtime-managed local models remain separate.
 */

import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { IApiClient } from '@phoenix-ai/dsh-api-remotes/client'
import { Button, IconPlusOutline16, Modal } from '@phoenix-ai/dsh-client-ui-primitives'
import type { InjectFace } from '@phoenix-ai/dsh-client-ui-slots'
import { CustomProviderCard } from './CustomProviderCard.tsx'
import { deriveKeyRef, messageOf, protocolChoices } from './store.ts'
import type { ModelsSettingsStore, ProviderRow } from './store.ts'
import type { SettingsSchemaOperations } from './schema-operations.ts'
import { ProviderEditor, type ProviderEditorProps } from './ProviderEditor.tsx'
import { AuthorizationAttemptProgress, useAuthorizationAttempt } from './authorization-attempt.tsx'
import type { en } from './locales.ts'
import styles from './ModelsSection.module.css'

/** Injected dependencies of {@link ModelsSection} (slot `inject`). */
export interface ModelsSectionInjected {
  /** The page store (loaded on mount, refreshed on pushed invalidations). */
  controller: ModelsSettingsStore
  hooks: {
    /** Page snapshot bound by the UI renderer as useSnapshot. */
    snapshot: ModelsSettingsStore['store']
  }
  /** Wire faces the editor writes through. */
  api: Pick<IApiClient, 'settings' | 'credentials' | 'llm'> & Partial<Pick<IApiClient, 'authorization'>>
  /** Settings schema and immutable path callbacks. */
  schema: SettingsSchemaOperations
  /** Section copy. */
  t: (key: keyof typeof en) => string
}

/**
 * Props delivered by the slot outlet: the inject face spread flat (the
 * renderer erases the share boundary at the render call).
 */
export type ModelsSectionProps = Partial<InjectFace<ModelsSectionInjected>>

type ModelsSectionFace = InjectFace<ModelsSectionInjected>

/** Provider identity shared by row actions and confirmation copy. */
export interface ProviderIdentity {
  /** Stable provider route id. */
  provider: string
  /** Human-facing provider name. */
  displayName: string
}

/** One existing row or dormant directory entry addressed by an editor action. */
interface EditorTarget extends ProviderIdentity {
  settingsNs: string
  settingsPath: readonly string[]
  /** Writable credential identified under this page's conventional reference. */
  credentialRef?: string
  /** The adapter reports this route as one it does not ship (see {@link ProviderEditorProps.declared}). */
  declared?: boolean
}

/** Values that vary around the shared provider-editor rendering. */
interface ProviderEditorRenderProps extends Pick<
  ProviderEditorProps,
  'namespace' | 'schema' | 'api' | 't' | 'readOnly' | 'onClose' | 'oauth' | 'onAuthorized'
  | 'onSelectOpenAiRoute'
> {
  target: EditorTarget
}

/** One registered account flow as `authorization.list` reports it. */
interface AccountFlow {
  key: string
  label: string
  methods: ReadonlyArray<{ id: string; label: string }>
  /** The record already stored behind the flow (`grant` = signed in). */
  stored?: { kind: string }
}

const NATIVE_CODEX_ACCOUNT_KEY = 'subagent-codex/account'
const CODEX_PROVIDER = 'openai-codex'

/** Prevent unrelated OAuth connectors from spoofing a model provider's AUTH. */
export function accountProviderId(entry: AccountFlow): string | undefined {
  if (entry.key === NATIVE_CODEX_ACCOUNT_KEY) return CODEX_PROVIDER
  const scope = 'llm-pi-ai/'
  if (!entry.key.startsWith(scope)) return undefined
  const provider = entry.key.slice(scope.length)
  return provider.length > 0 && !provider.includes('/') ? provider : undefined
}

function accountFlowConnected(flow: AccountFlow): boolean {
  return flow.key === NATIVE_CODEX_ACCOUNT_KEY
    ? flow.stored !== undefined
    : flow.stored?.kind === 'grant'
}

/** Render an editor for either the setup posture or an expanded provider row. */
function renderProviderEditor({ target, ...props }: ProviderEditorRenderProps): ReactNode {
  return (
    <ProviderEditor
      key={target.provider}
      provider={target.provider}
      displayName={target.displayName}
      settingsPath={target.settingsPath}
      hideTitle
      guided
      {...target.declared === true ? { declared: true } : {}}
      {...props}
    />
  )
}

/**
 * Remove one user-added provider and its page-managed credential. Credential
 * removal comes first so a second-step failure leaves the provider row visible
 * and the whole operation safely retryable; both unsets are idempotent.
 * The settings removal names the profile rather than rebuilding its whole
 * namespace from a partial view.
 * @param api - settings and credential wire faces.
 * @param controller - the page store to refresh.
 * @param target - the provider's settings address and optional managed credential.
 * @returns the failure message, or undefined once the write and reload landed.
 */
export async function removeProviderProfile(
  api: Pick<IApiClient, 'settings' | 'credentials'>,
  controller: ModelsSettingsStore,
  target: { settingsNs: string; settingsPath: readonly string[]; credentialRef?: string },
): Promise<string | undefined> {
  try {
    if (target.credentialRef !== undefined) {
      const credential = await api.credentials.unset({ ref: target.credentialRef })
      if (!credential.result.ok) return credential.result.error.message
    }
    const response = await api.settings.mutate({
      ns: target.settingsNs,
      ops: [{ op: 'unset', path: [...target.settingsPath] }],
    })
    if (!response.result.ok) return response.result.error.message
  } catch (error) {
    // The transport rejected rather than answering; the caller must be able
    // to retry the idempotent operation instead of the row silently staying.
    return messageOf(error)
  }
  await controller.load()
  return undefined
}

/**
 * Whether a whole-section provider still needs its first key: an unconfigured
 * credential opens the setup card instead of showing a row. This is the
 * first-run posture alone — a user who can already reach some provider gets an
 * ordinary row with the missing-key dot, since nothing here is blocking them.
 * @param row - the joined provider row.
 * @param anyUsable - whether any joined row can already serve requests.
 * @returns whether to render the setup card.
 */
export function needsSetup(row: ProviderRow, anyUsable: boolean): boolean {
  if (anyUsable) return false
  if (row.entry.settingsPath.length > 0) return false
  return row.credential?.configured !== true
}

function targetOf(row: ProviderRow): EditorTarget {
  const managedRef = deriveKeyRef(row.entry.provider)
  const credentialRef = row.apiKeyEnv === managedRef
    && row.credential?.configured === true
    && row.credential.writable
    ? managedRef
    : undefined
  return {
    provider: row.entry.provider,
    displayName: row.entry.displayName,
    settingsNs: row.entry.settingsNs,
    settingsPath: row.entry.settingsPath,
    ...credentialRef === undefined ? {} : { credentialRef },
    // Absent is not "shipped": an adapter that answers nothing leaves the
    // route-level fields only a declared route owns off the card, exactly as
    // it leaves the custom tag off the row.
    ...row.entry.declared === true ? { declared: true } : {},
  }
}

/** Stable visible and accessible identity for one provider target. */
export function providerTargetLabel(target: ProviderIdentity): string {
  return target.provider === target.displayName
    ? target.provider
    : `${target.displayName} (${target.provider})`
}

/** Replace the one provider placeholder in localized destructive-action copy. */
export function providerCopy(template: string, target: ProviderIdentity): string {
  return template.replace('{provider}', () => providerTargetLabel(target))
}

/**
 * Render the Models section content column.
 * @param props - slot-delivered injected dependencies.
 * @returns the section, or null while the shell has not injected yet.
 */
export function ModelsSection(props: ModelsSectionProps): ReactNode {
  const { controller, useSnapshot, api, schema, t } = props
  if (
    controller === undefined || useSnapshot === undefined || api === undefined
    || schema === undefined || t === undefined
  ) return null
  return <Loaded injected={{ controller, useSnapshot, api, schema, t }} />
}

function Loaded({ injected }: { injected: ModelsSectionFace }): ReactNode {
  const { controller, api, schema, t } = injected
  const state = injected.useSnapshot(snapshot => snapshot)
  const [editing, setEditing] = useState<EditorTarget | undefined>(undefined)
  const [adding, setAdding] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<EditorTarget | undefined>(undefined)
  const [deleting, setDeleting] = useState(false)
  const [deleteFailure, setDeleteFailure] = useState<string | undefined>(undefined)
  const [savedTarget, setSavedTarget] = useState<ProviderIdentity | undefined>(undefined)
  const [declaring, setDeclaring] = useState(false)
  // Registered account flows, keyed by the provider id after the scope slash
  // (`llm-pi-ai/openai-codex` → `openai-codex`): the same join the cards use.
  const [accountFlows, setAccountFlows] = useState<ReadonlyMap<string, AccountFlow>>(() => new Map())
  const [accountRegistryStatus, setAccountRegistryStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading')
  const [authRefresh, setAuthRefresh] = useState(0)
  // Codex's native sign-in remains available even when a stale marker reports
  // connected: authorization.begin performs the authoritative refresh check.
  const {
    attempt: codexAttempt, answer: codexAnswer, setAnswer: setCodexAnswer,
    failure: codexAuthFailure, preparingKey: codexPreparingKey,
    begin: beginCodexAuthorization, submitAnswer: submitCodexAnswer, cancel: cancelCodexAuthorization,
  } = useAuthorizationAttempt(api.authorization, () => {
    setAuthRefresh(value => value + 1)
    void controller.load()
  })
  const [reordering, setReordering] = useState(false)
  const [organizing, setOrganizing] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [credentialFilter, setCredentialFilter] = useState<'all' | 'stored'>('all')
  const [orderFailure, setOrderFailure] = useState<string | undefined>(undefined)
  const editingProviderId = editing?.provider

  // The authorization service and pi-ai flows may initialize after the model
  // directory. Opening a wizard must refresh capabilities instead of freezing
  // the empty first registry response for the entire Settings session.
  useEffect(() => {
    if (editingProviderId !== undefined && api.authorization !== undefined) {
      setAuthRefresh(value => value + 1)
    }
  }, [editingProviderId, api.authorization])

  useEffect(() => {
    if (api.authorization === undefined) {
      setAccountRegistryStatus('unavailable')
      return
    }
    let stale = false
    setAccountRegistryStatus('loading')
    void api.authorization.list({}).then((response) => {
      if (stale) return
      if (!response.result.ok) {
        setAccountRegistryStatus('unavailable')
        return
      }
      setAccountFlows(new Map(response.result.value.entries.flatMap(entry => {
        const provider = accountProviderId(entry)
        return provider === undefined ? [] : [[provider, entry] as const]
      })))
      setAccountRegistryStatus('ready')
    }, () => {
      if (!stale) setAccountRegistryStatus('unavailable')
    })
    return () => { stale = true }
  }, [api.authorization, authRefresh])

  /**
   * The provider's account flow, when this deployment registers one. A flow
   * whose stored record is a grant is already signed in — that is what lets a
   * card show connected state without ever seeing a credential value.
   */
  const accountFlowFor = (provider: string): ProviderEditorProps['oauth'] => {
    if (api.authorization === undefined) return undefined
    // The canonical Antigravity card uses only the native CLI marker; an old direct OAuth grant cannot mark it connected.
    const flow = accountFlows.get(provider === 'google-antigravity' ? 'google-account' : provider)
    return flow === undefined ? undefined : {
      key: flow.key,
      label: flow.label,
      methods: [...flow.methods],
      connected: accountFlowConnected(flow),
    }
  }

  const announceSaved = (target: ProviderIdentity): void => {
    // Announced only once the refreshed directory is in the snapshot the
    // notice reads its name from: an apply can rename the route, and the
    // target captured when the card opened still carries the old name.
    void controller.load().then(() => { setSavedTarget(target) })
  }

  const closeEditor = (changed: boolean, target: ProviderIdentity): void => {
    setEditing(undefined)
    setAdding(false)
    setDeclaring(false)
    if (changed) announceSaved(target)
  }

  const closeDelete = (): void => {
    if (deleting) return
    setDeleteTarget(undefined)
    setDeleteFailure(undefined)
  }

  const confirmDelete = (): void => {
    /* v8 ignore next -- the action only renders with a target and is disabled while a deletion is pending */
    if (deleteTarget === undefined || deleting) return
    setDeleting(true)
    setDeleteFailure(undefined)
    void removeProviderProfile(api, controller, deleteTarget)
      .then((failure) => {
        if (failure !== undefined) {
          setDeleteFailure(failure)
          return
        }
        setDeleteTarget(undefined)
      })
      .finally(() => { setDeleting(false) })
  }

  if (state.status === 'idle') void controller.load()
  if (state.status === 'error') {
    /* v8 ignore next -- an error status always carries text; the fallback satisfies the nullable type */
    const errorText = state.error ?? ''
    return (
      <div className={styles['section']}>
        <p className={styles['error']}>{`${t('loadFailed')}: ${errorText}`}</p>
        <button type="button" className={styles['secondaryButton']} onClick={() => { void controller.load() }}>
          {t('retry')}
        </button>
      </div>
    )
  }

  // The saved provider as the directory currently names it. The route id is
  // what the apply cannot change, so it is what the notice is keyed by; a row
  // the same apply removed keeps the captured identity, since nothing newer
  // exists to name it with.
  const savedRow = savedTarget === undefined
    ? undefined
    : state.rows.find(row => row.entry.provider === savedTarget.provider)
  const savedIdentity = savedRow === undefined
    ? savedTarget
    : { provider: savedRow.entry.provider, displayName: savedRow.entry.displayName }

  // Configured providers remain visible in the grid; setup is opened in the wizard.
  const configured = state.rows.filter(row => row.configured)
  const hasStoredAccess = (row: ProviderRow): boolean =>
    row.credential?.configured === true || (accountRegistryStatus === 'ready' && accountFlowFor(row.entry.provider)?.connected === true)
  const storedCount = configured.filter(hasStoredAccess).length
  const filteredConfigured = configured.filter(row =>
    (credentialFilter === 'all' || hasStoredAccess(row)) &&
    `${row.entry.displayName} ${row.entry.provider}`.toLocaleLowerCase()
      .includes(searchQuery.trim().toLocaleLowerCase()))
  const addable = state.rows.filter(row => !row.configured && row.entry.settingsNs !== '')
  const openAiPairReady = state.rows.some(row => row.entry.provider === 'openai')
    && state.rows.some(row => row.entry.provider === CODEX_PROVIDER)
  const changeOpenAiRoute = (provider: 'openai' | 'openai-codex'): void => {
    const next = state.rows.find(row => row.entry.provider === provider)
    if (next === undefined || state.namespaces.get(next.entry.settingsNs) === undefined) return
    setEditing(targetOf(next))
    // A configured sibling can be edited; a dormant sibling first needs adoption.
    setAdding(!next.configured)
  }
  const addTarget = adding ? editing : undefined
  const addNamespace = addTarget === undefined ? undefined : state.namespaces.get(addTarget.settingsNs)
  // Hand-declared routes live in the pi-ai namespace, which is also the only
  // one whose schema names the protocols one may speak; without it mounted
  // there is nothing to declare and the entry point stays disabled.
  const protocols = protocolChoices(state.namespaces.get('llm-pi-ai'), schema)
  const moveProvider = (provider: string, direction: 'up' | 'down'): void => {
    if (reordering) return
    setReordering(true)
    setOrderFailure(undefined)
    void controller.moveProvider(provider, direction)
      .catch((error: unknown) => { setOrderFailure(messageOf(error)) })
      .finally(() => { setReordering(false) })
  }

  return (
    <div className={styles['section']}>
      <div className={styles['cloudHeader']}>
        <div className={styles['cloudHeading']}>
          <h2 className={styles['title']}>{t('nav')}</h2>
          <p className={styles['intro']}>{t('intro')}</p>
        </div>
        <button type="button" className={styles['secondaryButton']} disabled={state.status === 'loading'}
          onClick={() => { setAuthRefresh(current => current + 1); void controller.load() }}>{t('cloudRefresh')}</button>
      </div>
      <div className={styles['cloudMetrics']} aria-label={t('cloudOverview')}>
        <div><span>{t('cloudConfigured')}</span><strong>{state.status === 'ready' ? configured.length : '—'}</strong></div>
        <div><span>{t('cloudStored')}</span><strong>{state.status === 'ready' && state.credentialError === null && accountRegistryStatus === 'ready' ? storedCount : '—'}</strong></div>
        <div><span>{t('cloudAddable')}</span><strong>{state.status === 'ready' ? addable.length : '—'}</strong></div>
      </div>
      <div className={styles['catalogToolbar']}>
        <input className={styles['catalogSearch']} type="search" value={searchQuery}
          aria-label={t('searchProviders')} placeholder={t('searchProviders')}
          onChange={(event) => { setSearchQuery(event.target.value) }} />
        <button type="button" className={styles['secondaryButton']}
          onClick={() => { setOrganizing(current => !current); setSearchQuery(''); setCredentialFilter('all') }}>
          {organizing ? t('finishOrder') : t('manageOrder')}
        </button>
      </div>
      {organizing ? <p className={styles['intro']}>{t('providerOrder')}</p> : null}
      {accountRegistryStatus !== 'ready' ? (
        <div className={styles['authorizationPrompt']} role="status">
          <span>{t(accountRegistryStatus === 'loading' ? 'wizardAuthRegistryLoading' : 'wizardAuthRegistryUnavailable')}</span>
          {accountRegistryStatus === 'unavailable' ? (
            <button className={styles['secondaryButton']} type="button"
              disabled={api.authorization === undefined}
              onClick={() => { setAuthRefresh(current => current + 1) }}>
              {t('retry')}
            </button>
          ) : null}
        </div>
      ) : null}
      <div className={styles['cloudListHead']}>
        <h3 className={styles['catalogHeading']}>{t('catalogTitle')}</h3>
        <div className={styles['cloudFilters']} role="group" aria-label={t('cloudFilterLabel')}>
          <button type="button" aria-pressed={credentialFilter === 'all'} onClick={() => { setCredentialFilter('all') }}>{t('cloudAll')}</button>
          <button type="button" disabled={organizing || state.status !== 'ready' || state.credentialError !== null || accountRegistryStatus !== 'ready'} aria-pressed={credentialFilter === 'stored'} onClick={() => { setCredentialFilter('stored') }}>{t('cloudStored')}</button>
        </div>
      </div>
      {!state.writable && state.status === 'ready' ? <p className={styles['notice']}>{t('readOnly')}</p> : null}
      {savedIdentity === undefined
        ? null
        : (
          <p className={styles['savedNotice']} role="status" aria-live="polite">
            {providerCopy(t('savedProvider'), savedIdentity)}
          </p>
        )}
      {orderFailure === undefined ? null : <p className={styles['notice']} role="status">{`${t('orderSaveFailed')}: ${orderFailure}`}</p>}
      {codexAttempt?.key !== NATIVE_CODEX_ACCOUNT_KEY ? null : (
        <section className={styles['authorizationPrompt']} aria-label="Autenticación de Codex">
          <AuthorizationAttemptProgress
            attempt={codexAttempt} answer={codexAnswer} setAnswer={setCodexAnswer}
            submitAnswer={submitCodexAnswer} cancel={cancelCodexAuthorization} t={t}
          />
        </section>
      )}
      {codexAuthFailure === undefined ? null : <p role="alert" className={styles['error']}>{codexAuthFailure}</p>}
      {state.status === 'ready' && filteredConfigured.length === 0 && <p className={styles['cloudEmpty']} role="status">{t('cloudNoMatches')}</p>}
      <ul className={styles['rows']}>
        {filteredConfigured.map(row => {
          const index = configured.indexOf(row)
          const target = targetOf(row)
          const namespace = state.namespaces.get(target.settingsNs)
          /* v8 ignore next -- the join marks a row configured only when its namespace resolved */
          if (namespace === undefined) return null
          const open = !adding && editing?.provider === row.entry.provider
          const isCodex = row.entry.provider === CODEX_PROVIDER
          const accountConnected = accountRegistryStatus === 'ready' && accountFlowFor(row.entry.provider)?.connected === true
          const credentialConfigured = row.credential?.configured === true
          const credentialMissing = !credentialConfigured
            && row.apiKeyEnv !== undefined
            && row.credential?.configured === false
          return (
            <li key={row.entry.provider} className={open ? `${styles['rowCard']} ${styles['rowExpanded']}` : styles['rowCard']}>
              <div className={styles['rowHead']}>
                <span className={styles['cloudGlyph']} aria-hidden="true">{row.entry.displayName.trim().slice(0, 1).toUpperCase() || '?'}</span>
                <span className={styles['rowIdentity']}>
                  <span className={styles['rowName']}>{isCodex && row.entry.displayName === CODEX_PROVIDER ? 'OpenAI Codex' : row.entry.displayName}</span>
                  {(isCodex || accountFlowFor(row.entry.provider)?.methods.some(method => method.id === 'oauth' || method.id === 'cli') === true) ? (
                    <span role="img" className={styles['rowTag']}
                      aria-label={t(accountConnected ? 'accountAuthConnected' : 'accountAuthMissing')}
                      title={t(accountConnected ? 'accountAuthConnected' : 'accountAuthMissing')}>
                      AUTH
                    </span>
                  ) : null}
                  {/* Only the adapter can tell a hand-declared route from a
                      shipped one it also has a stored profile for, so the tag
                      follows its answer and stays off when it gives none. */}
                  {row.entry.declared === true
                    ? <span className={styles['rowTag']}>{t('customTag')}</span>
                    : null}
                  {credentialConfigured
                    ? (
                      <span
                        className={`${styles['credentialDot']} ${styles['credentialDotConfigured']}`}
                        role="img"
                        aria-label={t('credentialConfigured')}
                        title={t('credentialConfigured')}
                      />
                    )
                    : credentialMissing
                      ? (
                        <span
                          className={`${styles['credentialDot']} ${styles['credentialDotMissing']}`}
                          role="img"
                          aria-label={t('credentialMissing')}
                          title={t('credentialMissing')}
                        />
                      )
                      : null}
                  <span className={styles['providerStatus']}>
                    <span>{row.entry.provider}</span><span aria-hidden="true"> · </span>
                    <span data-access={accountConnected || credentialConfigured ? 'stored' : 'unverified'}>
                      {accountConnected ? t('accountAuthConnected') : credentialConfigured ? t('statusConnected')
                        : accountRegistryStatus !== 'ready' && !credentialMissing ? t('cloudAccessUnknown')
                          : credentialMissing ? t('statusUnconfigured') : isCodex ? t('statusAccount') : t('statusUnconfigured')}
                    </span>
                  </span>
                </span>
                <span className={styles['rowActions']}>
                  {isCodex ? (
                    <button
                      type="button"
                      className={styles['secondaryButton']}
                      disabled={api.authorization === undefined || (
                        codexPreparingKey === NATIVE_CODEX_ACCOUNT_KEY
                        || (codexAttempt?.key === NATIVE_CODEX_ACCOUNT_KEY && codexAttempt.status === 'pending')
                      )}
                      onClick={() => { beginCodexAuthorization(NATIVE_CODEX_ACCOUNT_KEY, 'oauth') }}
                    >
                      {codexPreparingKey === NATIVE_CODEX_ACCOUNT_KEY || codexAttempt?.status === 'pending'
                        ? t('signingIn') : 'Autenticar Codex'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={organizing ? styles['iconButton'] : `${styles['iconButton']} ${styles['orderGhost']}`}
                    aria-label={`${t('moveUp')}: ${row.entry.displayName}`}
                    title={t('moveUp')}
                    disabled={!state.writable || reordering || searchQuery.trim().length > 0 || credentialFilter !== 'all' || index === 0}
                    onClick={() => { moveProvider(row.entry.provider, 'up') }}
                  >↑</button>
                  <button
                    type="button"
                    className={organizing ? styles['iconButton'] : `${styles['iconButton']} ${styles['orderGhost']}`}
                    aria-label={`${t('moveDown')}: ${row.entry.displayName}`}
                    title={t('moveDown')}
                    disabled={!state.writable || reordering || searchQuery.trim().length > 0 || credentialFilter !== 'all' || index === configured.length - 1}
                    onClick={() => { moveProvider(row.entry.provider, 'down') }}
                  >↓</button>
                  <button
                    type="button"
                    className={styles['secondaryButton']}
                    aria-label={providerCopy(t('editProvider'), target)}
                    onClick={() => {
                      setSavedTarget(undefined)
                      // One card at a time: leaving `declaring` set would show
                      // the create card beside this editor, and closing either
                      // one discards the other's draft.
                      setDeclaring(false)
                      setAdding(false)
                      setEditing(open ? undefined : target)
                    }}
                  >
                    {t('edit')}
                  </button>
                  {row.removable
                    ? (
                      <button
                        type="button"
                        className={styles['dangerButton']}
                        aria-label={providerCopy(t('removeProvider'), target)}
                        disabled={!state.writable}
                        onClick={() => {
                          setSavedTarget(undefined)
                          setDeleteFailure(undefined)
                          setDeleteTarget(target)
                        }}
                      >
                        {t('remove')}
                      </button>
                    )
                    : null}
                </span>
              </div>
            </li>
          )
        })}
      </ul>
      <div className={styles['addActions']}>
        <button type="button" className={styles['addButton']}
          disabled={addable.length === 0 || !state.writable}
          onClick={() => {
            const first = addable[0]
            if (first === undefined) return
            setSavedTarget(undefined)
            setDeclaring(false)
            setAdding(true)
            setEditing(targetOf(first))
          }}>
          <IconPlusOutline16 size={14} />{t('add')}
        </button>
        <button type="button" className={styles['addButton']}
          disabled={protocols.length === 0 || !state.writable}
          onClick={() => {
            setSavedTarget(undefined)
            setAdding(false)
            setEditing(undefined)
            setDeclaring(true)
          }}>
          <IconPlusOutline16 size={14} />{t('customAdd')}
        </button>
      </div>
      <Modal
        open={editing !== undefined || declaring}
        onClose={() => { setEditing(undefined); setAdding(false); setDeclaring(false) }}
        title={declaring ? t('customTitle')
          : editing?.provider === 'openai' ? t('wizardOpenAiApi')
            : editing?.provider === CODEX_PROVIDER ? t('wizardOpenAiAuth')
              : editing?.displayName ?? ''}
        closeLabel={t('close')}
        className={styles['modelWizardDialog'] as string}
      >
        {adding && addTarget !== undefined && addNamespace !== undefined ? (
          <label className={styles['field']}>
            <span className={styles['fieldLabel']}>{t('provider')}</span>
            <select className={styles['input']} value={addTarget.provider}
              aria-label={t('provider')}
              onChange={event => {
                const row = addable.find(candidate => candidate.entry.provider === event.currentTarget.value)
                if (row !== undefined) setEditing(targetOf(row))
              }}>
              {addable.map(row => <option key={row.entry.provider}
                value={row.entry.provider}>{row.entry.provider === CODEX_PROVIDER
                  ? t('wizardOpenAiAuth')
                  : row.entry.provider === 'openai' ? t('wizardOpenAiApi') : row.entry.displayName}</option>)}
            </select>
          </label>
        ) : null}
        {editing !== undefined && !declaring ? (() => {
          const namespace = state.namespaces.get(editing.settingsNs)
          return namespace === undefined ? <p className={styles['error']}>{t('loadFailed')}</p>
            : renderProviderEditor({
              target: editing, namespace, schema, api, t,
              readOnly: !state.writable,
              oauth: accountFlowFor(editing.provider),
              ...(openAiPairReady && (editing.provider === 'openai' || editing.provider === CODEX_PROVIDER)
                ? { onSelectOpenAiRoute: changeOpenAiRoute } : {}),
              onAuthorized: () => { setAuthRefresh(value => value + 1); void controller.load() },
              onClose: changed => { closeEditor(changed, editing) },
            })
        })() : null}
        {declaring ? (
          <CustomProviderCard guided
            taken={state.rows.map(row => row.entry.provider)}
            protocols={protocols}
            revision={state.namespaces.get('llm-pi-ai')?.revision ?? 0}
            api={api} t={t} readOnly={!state.writable}
            onClose={changed => {
              setDeclaring(false)
              if (changed) void controller.load()
            }}
          />
        ) : null}
      </Modal>
      <Modal
        open={deleteTarget !== undefined}
        onClose={closeDelete}
        title={deleteTarget === undefined ? '' : providerCopy(t('deleteTitle'), deleteTarget)}
        closeLabel={t('close')}
        description={deleteTarget === undefined
          ? ''
          : providerCopy(
            deleteTarget.credentialRef === undefined
              ? t('deleteDescription')
              : t('deleteDescriptionWithCredential'),
            deleteTarget,
          )}
        className={styles['deleteDialog'] as string}
        footer={(
          <>
            <Button variant="outline" autoFocus disabled={deleting} onClick={closeDelete}>
              {t('cancel')}
            </Button>
            <Button
              variant="outline"
              className={styles['deleteConfirm']}
              disabled={deleting}
              onClick={confirmDelete}
            >
              {deleteTarget === undefined
                ? ''
                : providerCopy(deleting ? t('deleting') : t('deleteConfirm'), deleteTarget)}
            </Button>
          </>
        )}
      >
        {deleteFailure === undefined ? null : <p className={styles['error']}>{deleteFailure}</p>}
      </Modal>
    </div>
  )
}
