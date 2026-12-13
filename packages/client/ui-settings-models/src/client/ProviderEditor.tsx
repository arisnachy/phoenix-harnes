/**
 * One provider's editor card, hand-written per adapter family: the primary
 * field is a single write-only **API key** input (the page never asks for an
 * environment-variable name — a typed key stores through `credentials.set`
 * under the profile's reference, deriving `<ROUTE>_API_KEY` when the profile
 * has none. The pi-ai profile records that derivation as `apiKeyEnv` only when
 * a key is entered; a blank key materializes a reference-free profile for
 * provider-native authentication);
 * a provider whose deployment registers an account flow renders an inline
 * sign-in above the key field, and an account-only flow (no api-key method)
 * replaces the key field with it;
 * the collapsed 自定义设置 area carries the per-family extras (`baseURL` for
 * both families, DeepSeek's id/name/context-window model catalog, and the
 * display name and wire protocol of a pi-ai route the adapter does not ship —
 * the two fields the create card asked that route for, editable here for the
 * same reason).
 * Reasoning effort is deliberately absent: it is a per-MODEL capability, and
 * the models under one provider disagree about it, so a provider-scoped
 * control can only be set to a value some of them reject. The composer's
 * model picker offers each model its own levels; `settings.yaml` keeps the
 * profile field for a deployment that knows its route. Everything else stays
 * owned by `settings.yaml`. Profile edits land as minimal `settings.mutate`
 * path ops against the stored section — the card names only the fields it can
 * see instead of rebuilding the whole subtree from a partial descriptor.
 */

import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { CredentialView, IApiClient, SettingsNamespaceView, SettingsPathOpView } from '@phoenix-ai/dsh-api-remotes/client'
import {
  DeepSeekModelsEditor, modelDrafts, validateDeepSeekModels,
} from './DeepSeekModelsEditor.tsx'
import { apiKeyFailure } from './apiKey.ts'
import { AuthorizationAttemptProgress, useAuthorizationAttempt } from './authorization-attempt.tsx'
import { EditorFooter } from './EditorFooter.tsx'
import { ModelListEditor } from './ModelListEditor.tsx'
import { deriveKeyRef, messageOf, protocolChoices } from './store.ts'
import type { SettingsSchemaOperations } from './schema-operations.ts'
import type { en } from './locales.ts'
import styles from './ModelsSection.module.css'

/** Per-adapter-family curated field sets (unknown namespaces get the hint alone). */
type EditorLayout = 'deepseek' | 'pi-ai' | 'unknown'

/** The public DeepSeek endpoint shown as the deepseek base-URL placeholder. */
const DEEPSEEK_PUBLIC_BASE_URL = 'https://api.deepseek.com'
/** Stable route id for the local ChatGPT Web tunnel. */
const CHATGPT_WEB_PROVIDER = 'chatgpt-web'
/** Default endpoint exposed by the local ChatGPT Web tunnel. */
const CHATGPT_WEB_DEFAULT_BASE_URL = 'http://127.0.0.1:17841/v1'

/** Props of {@link ProviderEditor}. */
export interface ProviderEditorProps {
  /** Provider route id. */
  provider: string
  /** Display name for the card title. */
  displayName: string
  /** Hide the title row (the add card renders its own provider select). */
  hideTitle?: boolean
  /** Present connection, configuration and verification as guided steps. */
  guided?: boolean
  /** Switches between separate OpenAI API and native Codex routes. */
  onSelectOpenAiRoute?: (provider: 'openai' | 'openai-codex') => void
  /**
   * Whether the adapter reports this route as hand-declared — absent from its
   * installed catalog. Such a route carries its own wire protocol, chosen when
   * it was created and editable here for the same reason; a catalog route's
   * models each carry theirs, so a route-level protocol there could only
   * override every one of them and the card does not offer it.
   */
  declared?: boolean
  /** The owning namespace view (schema, layers, secrets). */
  namespace: SettingsNamespaceView
  /** Settings-owned synchronous schema and immutable path operations. */
  schema: SettingsSchemaOperations
  /** Path from the section root to this provider's profile. */
  settingsPath: readonly string[]
  /** Wire faces for writes and for interrogating a provider endpoint. */
  api: Pick<IApiClient, 'settings' | 'credentials' | 'llm'> & Partial<Pick<IApiClient, 'authorization'>>
  /** Section copy. */
  t: (key: keyof typeof en) => string
  /** Disable writes (read-only settings provider). */
  readOnly: boolean
  /** Render only the credential field and actions, without provider settings. */
  credentialOnly?: boolean
  /** Require a newly entered credential before this editor can submit. */
  credentialRequired?: boolean
  /**
   * The provider's account sign-in flow, when the deployment registers one for
   * it. Rendered above the key field; a flow that offers no api-key method is
   * account-only, so the key field steps aside for the sign-in buttons.
   */
  oauth?: {
    /** The registered flow's credential key (`llm-pi-ai/<provider>`). */
    key: string
    /** The flow label — the account name the host registered. */
    label: string
    /** Offered methods in registration order (`oauth`, sometimes `api-key`). */
    methods: ReadonlyArray<{ id: string; label: string }>
    /** Whether a stored grant already authenticates this route. */
    connected: boolean
  } | undefined
  /** Called after a sign-in attempt ends authorized (page refresh hook). */
  onAuthorized?: (() => void) | undefined
  /** Give the credential field initial focus when this editor mounts. */
  autoFocusCredential?: boolean
  /** Override the dismiss action copy. */
  cancelLabel?: keyof typeof en
  /** Override the idle commit action copy. */
  submitLabel?: keyof typeof en
  /** Override the in-flight commit action copy. */
  submitBusyLabel?: keyof typeof en
  /** Close the editor; `changed` reports whether an Apply committed. */
  onClose: (changed: boolean) => void
}

/** A user-section subtree as a plain draft object (absent → empty). */
function draftAt(
  schema: SettingsSchemaOperations,
  namespace: SettingsNamespaceView,
  path: readonly string[],
): Record<string, unknown> {
  const subtree = schema.getPath(namespace.user, path)
  if (typeof subtree !== 'object' || subtree === null || Array.isArray(subtree)) return {}
  return structuredClone(subtree) as Record<string, unknown>
}

/**
 * The minimal path ops carrying `after` over `before`, both as the card sees
 * them. Only keys the card observed are named; fields absent from both sides
 * produce no op, which is why edits are path-addressed rather than a rebuilt
 * section.
 * @param base - path of the edited subtree inside the user section.
 * @param before - the subtree as loaded, or undefined when it is new.
 * @param after - the subtree as edited.
 * @returns ordered set/unset ops; empty when nothing changed.
 */
export function pathOps(
  base: readonly string[],
  before: unknown,
  after: Record<string, unknown>,
): SettingsPathOpView[] {
  const previous = typeof before === 'object' && before !== null && !Array.isArray(before)
    ? before as Record<string, unknown>
    : {}
  const ops: SettingsPathOpView[] = []
  for (const [key, value] of Object.entries(after)) {
    if (JSON.stringify(previous[key]) === JSON.stringify(value)) continue
    ops.push({ op: 'set', path: [...base, key], value })
  }
  for (const key of Object.keys(previous)) {
    if (!(key in after)) ops.push({ op: 'unset', path: [...base, key] })
  }
  return ops
}

/** The editor layout the owning namespace selects. */
function layoutOf(ns: string): EditorLayout {
  if (ns === 'llm-deepseek') return 'deepseek'
  if (ns === 'llm-pi-ai') return 'pi-ai'
  return 'unknown'
}

/** The credential reference this profile resolves keys through. */
function refFor(
  schema: SettingsSchemaOperations,
  namespace: SettingsNamespaceView,
  path: readonly string[],
  provider: string,
): string {
  const profile = schema.getPath(namespace.value, path)
  const named = typeof profile === 'object' && profile !== null
    ? (profile as { apiKeyEnv?: unknown }).apiKeyEnv
    : undefined
  return typeof named === 'string' && named.length > 0 ? named : deriveKeyRef(provider)
}

/**
 * Render one provider's editing card.
 * @param props - the addressed profile plus wire faces and copy.
 * @returns the editor card.
 */
export function ProviderEditor(props: ProviderEditorProps): ReactNode {
  const { namespace, schema, settingsPath, api, t } = props
  const [draft, setDraft] = useState<Record<string, unknown>>(() => draftAt(schema, namespace, settingsPath))
  const [keyDraft, setKeyDraft] = useState('')
  const [keyState, setKeyState] = useState<CredentialView | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [wizardStep, setWizardStep] = useState<0 | 1 | 2>(0)
  const [preferredMethod, setPreferredMethod] = useState<'auto' | 'api-key' | 'oauth'>('auto')
  const [authorizedDuringEdit, setAuthorizedDuringEdit] = useState(false)
  const [probeBusy, setProbeBusy] = useState(false)
  const [probeFeedback, setProbeFeedback] = useState<string | undefined>()
  const [failure, setFailure] = useState<string | undefined>(undefined)
  // A settings success advances both retry baselines immediately. Keeping the
  // derived fields in the draft prevents a pushed namespace refresh from
  // turning them into deletions when the following credential write is retried.
  const [committedOriginal, setCommittedOriginal] = useState<unknown>(
    () => schema.getPath(namespace.user, settingsPath),
  )
  const [expectedRevision, setExpectedRevision] = useState(() => namespace.revision)
  // Bumped when a sign-in attempt ends authorized: the stored grant may change
  // what `credentials.describe` reports for this reference, so the hint re-asks.
  const [authRefresh, setAuthRefresh] = useState(0)
  const root = useMemo(() => schema.rehydrate(namespace.schema), [namespace.schema, schema])
  const node = useMemo(() => schema.nodeAtPath(root, settingsPath), [root, schema, settingsPath])
  const fallback = schema.getPath(namespace.value, settingsPath)
  const disabled = props.readOnly || busy
  const layout = layoutOf(namespace.ns)
  const isChatGptWeb = props.provider === CHATGPT_WEB_PROVIDER
  const keyRef = refFor(schema, namespace, settingsPath, props.provider)
  const oauth = props.oauth
  /** An account-only flow replaces the key field with its sign-in buttons. */
  const isCodex = props.provider === 'openai-codex'
  const isAntigravity = props.provider === 'google-antigravity' || props.provider === 'google-account'
  const openAiPaired = props.onSelectOpenAiRoute !== undefined
    && (props.provider === 'openai' || isCodex)
  const supportsAccount = isCodex || isAntigravity || oauth?.methods.some(method => method.id === 'oauth' || method.id === 'cli') === true
    || openAiPaired
  // A registered OAuth-only pi-ai provider (e.g. a CLI or account adapter)
  // must not get a fabricated API-key form. Dual-mode registrations can show both.
  const supportsApiKey = !isChatGptWeb && !isAntigravity && (!isCodex || openAiPaired)
    && (openAiPaired || oauth === undefined
      || oauth.methods.some(method => method.id === 'api-key'))
  const defaultMethod = isCodex || isAntigravity || (!openAiPaired && oauth?.methods.some(method => method.id === 'oauth' || method.id === 'cli') === true)
    ? 'oauth' : 'api-key'
  const selectedMethod = preferredMethod === 'auto' ? defaultMethod
    : preferredMethod === 'oauth' && supportsAccount ? 'oauth'
      : supportsApiKey ? 'api-key' : 'oauth'
  const oauthOnly = isCodex || isAntigravity || (props.guided === true && selectedMethod === 'oauth')
  const accountReady = oauth?.connected === true || authorizedDuringEdit
  const { attempt, answer, setAnswer, failure: authFailure, begin, submitAnswer, cancel } =
    useAuthorizationAttempt(api.authorization, () => {
      setAuthRefresh(current => current + 1)
      setAuthorizedDuringEdit(true)
      props.onAuthorized?.()
    })
  // The same schema read the create card makes, so the choices offered here
  // and there cannot drift apart: both come from the adapter's own `Config`.
  // Only the pi-ai layout has a per-route protocol for the read to find, and
  // it rehydrates the whole section schema, so the other layouts skip it.
  const protocols = useMemo(
    () => layout === 'pi-ai' ? protocolChoices(namespace, schema) : [],
    [layout, namespace, schema],
  )

  useEffect(() => {
    let stale = false
    if (isChatGptWeb) {
      setKeyState(undefined)
      return () => { stale = true }
    }
    setKeyState(undefined)
    // The key state is a placeholder hint, not a precondition for editing:
    // neither a business rejection nor a transport failure may reach the
    // browser as an unhandled rejection, so the card simply renders without
    // the "already configured" hint.
    void api.credentials.describe({ refs: [keyRef] }).then(
      (response) => {
        if (stale || !response.result.ok) return
        setKeyState(response.result.value.credentials[keyRef])
      },
      () => undefined,
    )
    return () => { stale = true }
  }, [api.credentials, isChatGptWeb, keyRef, authRefresh])

  const stringAt = (source: unknown, key: string): string | undefined => {
    const value = schema.getPath(source, [key])
    return typeof value === 'string' && value.trim().length > 0 ? value : undefined
  }
  const setField = (key: string, next: string | undefined): void => {
    // A value of nothing but whitespace is cleared, not stored: `stringAt`
    // already reports it as absent, so the field would otherwise render empty
    // while the draft still carried the spaces into `settings.yaml`, where
    // both adapters would accept that non-empty string as a real value.
    const value = next === undefined || next.trim().length === 0 ? undefined : next
    setDraft(current => value === undefined
      ? schema.deletePath(current, [key])
      : schema.setPath(current, [key], value))
  }

  // The model list is validated by the same per-row checker for both families,
  // so a bad row is named by its position rather than by a blanket message.
  const modelFailure = validateDeepSeekModels(schema.getPath(draft, ['models']))
  const keyFailure = props.guided === true && selectedMethod === 'oauth'
    ? undefined
    : apiKeyFailure(keyDraft)
  // What a probe or a write must carry: the typed key with paste whitespace
  // removed. A blank field yields an empty string, which both call sites read
  // as "no key supplied" rather than as a key — that is how a card whose
  // provider already has a stored key is edited without re-entering it.
  const keyValue = props.guided === true && selectedMethod === 'oauth' ? '' : keyDraft.trim()
  const credentialRequiredFailure = props.credentialRequired === true
    && keyDraft.length > 0 && keyValue.length === 0
    ? 'keyRequired' as const
    : undefined
  const shownKeyFailure = credentialRequiredFailure ?? keyFailure
  // What the form currently shows, which is what an interrogation must ask:
  // an edited-but-unsaved endpoint, and a key typed but not yet stored.
  const probeApi = stringAt(draft, 'api') ?? stringAt(fallback, 'api')
  const probeBaseURL = stringAt(draft, 'baseURL') ?? stringAt(fallback, 'baseURL')
  const probe = {
    settingsNs: namespace.ns,
    // Naming the route lets an adapter that already describes it answer from
    // its own registry — better metadata, no network call, no endpoint needed.
    provider: props.provider,
    ...probeBaseURL === undefined ? {} : { baseURL: probeBaseURL },
    ...probeApi === undefined ? {} : { api: probeApi },
    ...keyValue.length === 0 ? {} : { apiKey: keyValue },
  }
  /**
   * The write for this card, or a failure message. Every edit travels as
   * path ops against the STORED section: the draft comes from the redacted
   * descriptor, so a wholesale replace rebuilt from it could delete fields
   * outside the card. Ops name only the fields this card can see.
   */
  const applyOnce = async (): Promise<string | undefined> => {
    const ns = namespace.ns
    // A pi-ai profile names the conventional reference only when this page is
    // about to store a key. Otherwise the provider keeps its native auth path.
    // A verified account route no longer points to the old API-key reference.
    // The credential itself is not deleted: other profiles may still use it.
    const authDraft = props.guided === true && selectedMethod === 'oauth'
      && supportsAccount && accountReady && layout === 'pi-ai'
      ? schema.deletePath(draft, ['apiKeyEnv'])
      : draft
    const next = layout === 'pi-ai' && stringAt(authDraft, 'apiKeyEnv') === undefined
      && stringAt(fallback, 'apiKeyEnv') === undefined && keyValue.length > 0
      ? schema.setPath(authDraft, ['apiKeyEnv'], keyRef)
      : authDraft
    if (props.credentialOnly !== true) {
      // The same checker gates the submit button, so a card cannot reach this
      // with a bad row; it stays because the schema check below would refuse
      // the write with a message naming a path instead of the row, and because
      // nothing but this function decides what is written.
      const failure = validateDeepSeekModels(schema.getPath(next, ['models']))
      /* v8 ignore next 3 -- unreachable from the card: the same failure disables submit */
      if (failure !== undefined) {
        return `${t('model')} ${String(failure.index + 1)}: ${t(failure.key)}`
      }
    }
    /* v8 ignore next -- apply is only reachable from the rendered card, which required a resolved node */
    if (props.credentialOnly !== true && node !== undefined && settingsPath.length === 0) {
      const sectionError = schema.validate(node, next)
      if (sectionError !== undefined) return sectionError
    }
    const materializesNativeProfile = layout === 'pi-ai'
      && fallback === undefined
      && committedOriginal === undefined
      && Object.keys(next).length === 0
    const ops: SettingsPathOpView[] = props.credentialOnly === true
      ? []
      : materializesNativeProfile
        ? [{ op: 'set', path: [...settingsPath], value: {} }]
        : pathOps(settingsPath, committedOriginal, next)
    if (ops.length > 0) {
      const response = await api.settings.mutate({ ns, ops, expectedRevision })
      if (!response.result.ok) {
        return response.result.error.code === 'settings-conflict'
          ? t('conflict')
          : response.result.error.message
      }
      setCommittedOriginal(schema.getPath(response.result.value.user, settingsPath))
      setExpectedRevision(response.result.value.revision)
      setDraft(next)
    }
    if (keyValue.length > 0) {
      const stored = await api.credentials.set({ ref: keyRef, value: keyValue })
      if (!stored.result.ok) return stored.result.error.message
    }
    setKeyDraft('')
    return undefined
  }

  const checkConnection = async (): Promise<void> => {
    setProbeBusy(true)
    setProbeFeedback(undefined)
    try {
      const response = await api.llm.discoverModels(probe)
      setProbeFeedback(response.result.ok
        ? t('wizardTestOK').replace('{count}', String(response.result.value.models.length))
        : t('wizardTestFailed').replace('{error}', response.result.error.message))
    } catch (error) {
      setProbeFeedback(t('wizardTestFailed').replace('{error}', messageOf(error)))
    } finally {
      setProbeBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    setBusy(true)
    setFailure(undefined)
    try {
      const failure = await applyOnce()
      if (failure !== undefined) {
        setFailure(failure)
        return
      }
      props.onClose(true)
    } catch (error) {
      // A transport failure (disconnect, a request the host refuses) rejects
      // rather than answering; without this the card would stay busy forever
      // with no error shown.
      setFailure(messageOf(error))
    } finally {
      setBusy(false)
    }
  }

  if (node === undefined) {
    // A directory entry addressing a position its schema cannot resolve is a
    // host-side inconsistency; showing it beats a blank card.
    return <p className={styles['error']}>{`${props.provider}: unresolvable settings path`}</p>
  }

  const keyLocked = keyState?.writable === false

  /**
   * The catalog beneath the user layer: what the composition entry pinned, or
   * else the schema default that `resolve` would supply. The effective value
   * cannot answer this — it still carries the stored override until the unset
   * is applied, so reading it would echo that override straight back the
   * moment reset drops it, leaving the rows unchanged until a reload.
   */
  const inheritedModels = (): unknown => {
    const pinned = schema.getPath(namespace.base, [...settingsPath, 'models'])
    return pinned ?? schema.nodeAtPath(root, [...settingsPath, 'models'])?.meta.default
  }

  /**
   * The curated fields of one known adapter family. The family arrives
   * narrowed so the per-family branches below are total: an unknown namespace
   * renders the hint instead and never reaches this body.
   */
  const curatedFields = (family: 'deepseek' | 'pi-ai'): ReactNode => {
    // What a hand-declared route names for itself and nothing else can supply.
    // A whole-section `llm-deepseek` profile is a composition fact with no
    // per-route identity for its schema to carry, hence the family test.
    const ownsIdentity = family === 'pi-ai' && props.declared === true
    const customModels = schema.getPath(draft, ['models'])
    const modelsOverridden = schema.hasPath(draft, ['models'])
    const models = modelDrafts(modelsOverridden ? customModels : inheritedModels())
    const defaultContextWindow = schema.getPath(fallback, ['defaultContextWindow'])
    const defaultMaxTokens = schema.getPath(fallback, ['maxTokens'])
    const keyPlaceholder = keyLocked
      ? t('keyEnvLocked')
      : keyState?.configured === true && props.credentialRequired !== true
        ? t('keyStored')
        : family === 'pi-ai' ? t('keyPlaceholderNative') : t('keyPlaceholder')
    /** What both family editors take: the rows, whose layer owns them, and the two writes. */
    const catalogProps = {
      models,
      overridden: modelsOverridden,
      t,
      disabled,
      onChange: (next: Record<string, unknown>[]) => {
        setDraft(current => schema.setPath(current, ['models'], next))
      },
      onReset: () => { setDraft(current => schema.deletePath(current, ['models'])) },
    }
    const signInDisabled = disabled || attempt?.status === 'pending'
    return (
      <>
        {isChatGptWeb
          ? (
            <p role="status" className={styles['advancedHint']}>
              {t('chatgptWebTunnelHint').replace('{url}', probeBaseURL ?? CHATGPT_WEB_DEFAULT_BASE_URL)}
            </p>
          )
          : null}
        {/* The provider's account flow, when the deployment registers one:
            an inline sign-in that never routes an OAuth grant through the
            API-key input. An account-only flow (no api-key method) is the
            whole credential story, so the key field below steps aside. */}
        {props.guided === true && selectedMethod !== 'oauth' ? null : oauth === undefined ? (isCodex || isAntigravity ? (
          <p role="status" className={styles['advancedHint']}>{t('accountUnavailable')}</p>
        ) : null) : (
          <div className={styles['field']}>
            <span className={styles['fieldLabel']}>{t('accountSignIn')}</span>
            {oauth.connected && attempt?.status !== 'pending'
              ? <p role="status" className={styles['connectedChip']}>{t('accountSignedIn')}</p>
              : null}
            <div className={styles['authorizationActions']}>
              {oauth.methods.filter(method => method.id === 'oauth' || method.id === 'cli').map(method => (
                <button
                  key={method.id}
                  type="button"
                  className={styles['secondaryButton']}
                  disabled={signInDisabled}
                  onClick={() => { begin(oauth.key, method.id) }}
                >
                  {attempt?.status === 'pending'
                    ? t('signingIn')
                    : method.id === 'oauth' ? `${t('signInWith')} ${oauth.label}` : method.label}
                </button>
              ))}
            </div>
            <AuthorizationAttemptProgress
              attempt={attempt}
              answer={answer}
              setAnswer={setAnswer}
              submitAnswer={submitAnswer}
              cancel={cancel}
              t={t}
            />
            {authFailure === undefined ? null : <p className={styles['error']}>{authFailure}</p>}
          </div>
        )}
        {oauthOnly || isChatGptWeb ? null : (
          <div className={styles['field']}>
            <span className={styles['fieldLabel']}>{t('keyInput')}</span>
            <input
              className={styles['input']}
              type="password"
              autoComplete="off"
              value={keyDraft}
              placeholder={keyPlaceholder}
              aria-label={t('keyInput')}
              aria-invalid={shownKeyFailure !== undefined}
              required={props.credentialRequired === true}
              autoFocus={props.autoFocusCredential === true}
              disabled={disabled || keyLocked}
              onChange={(event) => { setKeyDraft(event.target.value) }}
            />
            {keyLocked && keyState.configured
              ? (
                // A reference the launch environment owns is not a dead end:
                // name it and say what a blank Apply does with it.
                <p className={styles['advancedHint']}>{t('keyEnvHint').replace('{ref}', keyRef)}</p>
              )
              : null}
            {shownKeyFailure === undefined ? null : <p className={styles['error']}>{t(shownKeyFailure)}</p>}
          </div>
        )}
        {props.credentialOnly === true || isAntigravity ? null : <details className={styles['customized']}>
          <summary className={styles['customizedSummary']}>{t('customized')}</summary>
          <div className={styles['customizedBody']}>
            {/* The name and the protocol are the create card's two remaining
                profile fields; a route the adapter ships defaults both from
                its catalog entry and neither belongs on its card. */}
            {ownsIdentity
              ? (
                <div className={styles['field']}>
                  <span className={styles['fieldLabel']}>{t('customDisplayName')}</span>
                  <input
                    className={styles['input']}
                    type="text"
                    value={stringAt(draft, 'displayName') ?? ''}
                    // What this route is called the moment the field is
                    // cleared, which is the layer beneath the one this field
                    // edits: a `cordis.yml` may pin a name for a route the
                    // catalog does not ship, and only when nothing does is
                    // the answer the route id. Reading the effective value
                    // instead would echo the stored override back as the
                    // thing clearing restores.
                    placeholder={stringAt(schema.getPath(namespace.base, settingsPath), 'displayName')
                      ?? props.provider}
                    aria-label={t('customDisplayName')}
                    disabled={disabled}
                    onChange={(event) => { setField('displayName', event.target.value) }}
                  />
                </div>
              )
              : null}
            <div className={styles['field']}>
              <span className={styles['fieldLabel']}>{t('baseUrl')}</span>
              <input
                className={styles['input']}
                type="text"
                value={stringAt(draft, 'baseURL') ?? ''}
                placeholder={family === 'deepseek'
                  ? DEEPSEEK_PUBLIC_BASE_URL
                  : stringAt(fallback, 'baseURL') ?? t('baseUrlDefault')}
                aria-label={t('baseUrl')}
                disabled={disabled}
                onChange={(event) => {
                  setField('baseURL', event.target.value === '' ? undefined : event.target.value)
                }}
              />
            </div>
            {/* The protocol sits beside the endpoint it describes, as it does
                on the create card. */}
            {ownsIdentity
              ? (
                <div className={styles['field']}>
                  <span className={styles['fieldLabel']}>{t('customApi')}</span>
                  <select
                    className={`${styles['input']} ${styles['selectInput']}`}
                    value={probeApi ?? ''}
                    aria-label={t('customApi')}
                    disabled={disabled}
                    onChange={(event) => { setField('api', event.target.value) }}
                  >
                    {/* A profile naming no protocol — hand-written into
                        settings.yaml with no model to need one — selects
                        nothing rather than reading as if it had picked the
                        first choice. The option is named because a screen
                        reader announces it either way, and an empty one is
                        announced as a choice with no identity. */}
                    {probeApi === undefined ? <option value="">{t('customApiUnset')}</option> : null}
                    {protocols.map(choice => <option key={choice} value={choice}>{choice}</option>)}
                  </select>
                </div>
              )
              : null}
            {/* Both families edit the same rows through the same contract; only
                the extras differ — DeepSeek's inherited capacities, pi-ai's
                endpoint interrogation. */}
            {family === 'deepseek'
              ? (
                <DeepSeekModelsEditor
                  {...catalogProps}
                  defaultContextWindow={typeof defaultContextWindow === 'number'
                    ? defaultContextWindow
                    : undefined}
                  defaultMaxTokens={typeof defaultMaxTokens === 'number' ? defaultMaxTokens : undefined}
                />
              )
              : <ModelListEditor {...catalogProps} probe={probe} probeBlocked={keyFailure} api={api} />}
          </div>
        </details>}
      </>
    )
  }

  return (
    <div className={props.credentialOnly === true ? styles['addBlock'] : styles['editor']}>
      {props.hideTitle === true
        ? null
        : (
          <div className={styles['editorHeader']}>
            <span className={styles['editorTitle']}>{props.displayName}</span>
            {props.provider !== props.displayName
              ? <span className={styles['editorRoute']}>{props.provider}</span>
              : null}
          </div>
        )}
      {props.guided === true && !isAntigravity ? (
        <>
          <ol className={styles['wizardSteps']} aria-label={t('wizardConnection')}>
            {(['wizardConnection', 'wizardOptions', 'wizardVerify'] as const).map((stepName, index) => (
              <li key={stepName} className={index === wizardStep ? styles['wizardStepActive'] : styles['wizardStep']}>
                <span className={styles['wizardStepNumber']}>{String(index + 1)}</span>
                {t(stepName)}
              </li>
            ))}
          </ol>
          {wizardStep === 0 ? (
            <fieldset className={styles['wizardMethods']}>
              <legend className={styles['wizardHeading']}>{t('wizardChooseMethod')}</legend>
              {supportsApiKey ? (
                <label className={styles['wizardMethodCard']}>
                  <input type="radio" name={`method-${props.provider}`} value="api-key"
                    checked={selectedMethod === 'api-key'}
                    disabled={disabled}
                    onChange={() => {
                      if (openAiPaired && isCodex) props.onSelectOpenAiRoute?.('openai')
                      else { setPreferredMethod('api-key'); setProbeFeedback(undefined) }
                    }} />
                  <span><strong>{t(openAiPaired ? 'wizardOpenAiApi' : 'wizardApi')}</strong>
                    <small>{t(openAiPaired ? 'wizardOpenAiApiDesc' : 'wizardApiDesc')}</small></span>
                </label>
              ) : null}
              {supportsAccount ? (
                <label className={styles['wizardMethodCard']}>
                  <input type="radio" name={`method-${props.provider}`} value="oauth"
                    checked={selectedMethod === 'oauth'}
                    disabled={disabled}
                    onChange={() => {
                      if (openAiPaired && !isCodex) props.onSelectOpenAiRoute?.('openai-codex')
                      else { setPreferredMethod('oauth'); setProbeFeedback(undefined) }
                    }} />
                  <span><strong>{t(openAiPaired ? 'wizardOpenAiAuth' : 'wizardAuth')}</strong>
                    <small>{t(openAiPaired ? 'wizardOpenAiAuthDesc' : 'wizardAuthDesc')}</small></span>
                </label>
              ) : null}
              {!supportsApiKey && !supportsAccount ? (
                <p className={styles['advancedHint']}>{t('wizardAutomatic')}</p>
              ) : null}
              {openAiPaired ? <p className={styles['advancedHint']}>{t('wizardOpenAiSeparateRoutes')}</p> : null}
            </fieldset>
          ) : null}
        </>
      ) : null}
      <div hidden={props.guided === true && !isAntigravity && wizardStep !== 1}>
        {layout === 'unknown'
          ? <p className={styles['advancedHint']}>{`${t('advancedHint')} (${namespace.ns})`}</p>
          : curatedFields(layout)}
      </div>
      {props.guided === true && !isAntigravity && wizardStep === 2 ? (
        <section className={styles['wizardReview']} aria-label={t('wizardVerify')}>
          <p className={styles['advancedHint']}>{t('wizardReviewHint')}</p>
          <div className={styles['wizardReviewSummary']}>
            <strong>{props.displayName}</strong>
            <span>{supportsAccount && selectedMethod === 'oauth' ? t('wizardAuth') : supportsApiKey ? t('wizardApi') : t('wizardAutomatic')}</span>
          </div>
          {supportsAccount && selectedMethod === 'oauth' && !accountReady
            ? <p role="alert" className={styles['error']}>{t('wizardRequiresSignIn')}</p>
            : null}
          <button type="button" className={styles['secondaryButton']} disabled={disabled || probeBusy}
            onClick={() => { void checkConnection() }}>
            {probeBusy ? t('wizardTesting') : t('wizardTest')}
          </button>
          {probeFeedback === undefined
            ? <p className={styles['advancedHint']}>{t('wizardCheckOptional')}</p>
            : <p role="status" className={styles['advancedHint']}>{probeFeedback}</p>}
        </section>
      ) : null}
      {failure !== undefined ? <p className={styles['error']}>{failure}</p> : null}
      {props.credentialOnly === true || modelFailure === undefined
        ? null
        : (
          <p className={styles['advancedHint']}>
            {`${t('model')} ${String(modelFailure.index + 1)}: ${t(modelFailure.key)}`}
          </p>
        )}
      {props.guided === true && !isAntigravity && wizardStep < 2 ? (
        <div className={styles['wizardNav']}>
          {wizardStep > 0 ? (
            <button type="button" className={styles['secondaryButton']}
              onClick={() => { setWizardStep(0) }}>{t('wizardBack')}</button>
          ) : null}
          <button type="button" className={styles['secondaryButton']}
            onClick={() => { setWizardStep(wizardStep === 0 ? 1 : 2) }}>{t('wizardNext')}</button>
          <button type="button" className={styles['secondaryButton']}
            onClick={() => { props.onClose(false) }}>{t('cancel')}</button>
        </div>
      ) : null}
      {props.guided === true && !isAntigravity && wizardStep === 2 ? (
        <button type="button" className={styles['secondaryButton']}
          disabled={busy} onClick={() => { setWizardStep(1) }}>{t('wizardBack')}</button>
      ) : null}
      <div hidden={props.guided === true && !isAntigravity && wizardStep !== 2}>
        <EditorFooter
          t={t}
          busy={busy}
          submitDisabled={disabled || (isAntigravity && (!accountReady || attempt?.status === 'pending')) || layout === 'unknown'
          || (props.credentialOnly !== true && modelFailure !== undefined)
          || shownKeyFailure !== undefined
          || (props.guided === true && !isAntigravity && supportsAccount && selectedMethod === 'oauth' && !accountReady)
          // An account-only flow has no key field to satisfy: the blank-key
          // apply (ambient authentication) is exactly the intended submit.
          || (props.credentialRequired === true && ! oauthOnly && keyValue.length === 0)}
          submitLabel={props.submitLabel ?? 'apply'}
          submitBusyLabel={props.submitBusyLabel ?? 'applying'}
          {...props.cancelLabel === undefined ? {} : { cancelLabel: props.cancelLabel }}
          onCancel={() => { if (isAntigravity && attempt?.status === 'pending') cancel(); props.onClose(false) }}
          onSubmit={() => { void apply() }}
        />
      </div>
    </div>
  )
}
