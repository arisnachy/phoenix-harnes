import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { speakFinixPreview } from '../voice.ts'
import { readCompanionName, saveCompanionName } from './companion-name.ts'
import { FinixFeedUnavailableError, type FinixOutput } from '../input/finix-channel.ts'
import type { ProactivityAttentionItem } from '../contract/slots.ts'
import { MarkdownText } from '@phoenix-ai/dsh-client-ui-primitives'
import { LivingMascot, type MascotPose } from '../chat/LivingMascot.tsx'
import { PrivateFinixPane } from './PrivateFinixPane.tsx'
import type { ComponentProps } from 'react'
import css from './CompanionDock.module.css'
interface Props {
  readonly open: boolean
  readonly hero?: boolean
  readonly available?: boolean
  readonly team?: ReactNode
  readonly privateChat?: Omit<ComponentProps<typeof PrivateFinixPane>, 'visible'>
  readonly onToggle: () => void
  readonly composerSession?: string
  readonly submitMessage?: (instruction: string, signal: AbortSignal, attemptId: string) => Promise<void | 'cancelled'>
  readonly loadOutput?: (signal: AbortSignal) => Promise<readonly FinixOutput[]>
}
export function companionPose(items: readonly ProactivityAttentionItem[]): MascotPose {
  if (items.some(item => item.kind === 'failure')) return 'tools'
  if (items.some(item => item.kind === 'result')) return 'settled'
  if (items.some(item => item.kind === 'upcoming')) return 'plan'
  return 'ready'
}
const statusText: Record<string, string> = { scheduled: 'En espera de ejecución', running: 'Trabajando', completed: 'Completado', failed: 'Necesita atención', paused: 'Pausado', cancelled: 'Cancelado' }
function liveStatus(row: FinixOutput): string {
  if (row.recurring && row.status === 'scheduled' && row.recentHistory.length > 0) {
    return 'Próxima ejecución pendiente'
  }
  return Object.hasOwn(statusText, row.status) ? statusText[row.status] ?? row.status : row.status
}
const scheduledTime = new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeStyle: 'short' })
const EMPTY_FINIX_OUTPUT: readonly FinixOutput[] = []
const CLEAR_KEY = 'phoenix.finix.feed-cleared.v1'
function readCleared(): Map<string, string> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(CLEAR_KEY) ?? '[]')
    return new Map(Array.isArray(value) ? value.filter((entry): entry is [string, string] => Array.isArray(entry) && entry.length === 2 && entry.every(v => typeof v === 'string')).slice(-500) : [])
  } catch { return new Map() }
}
function outputRevision(row: FinixOutput): string { return row.revision ?? row.status }
export function CompanionDock({
  open, hero = false, available = true, team, onToggle, loadOutput, composerSession, submitMessage, privateChat,
}: Props) {
  const id = useId()
  const launcher = useRef<HTMLButtonElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const requestedFocus = useRef<'panel' | 'launcher'>()
  const toggleFromDock = (): void => {
    requestedFocus.current = open ? 'launcher' : 'panel'
    onToggle()
  }
  useEffect(() => {
    // Opening from a Host action must not interrupt typing in the main chat.
    const target = requestedFocus.current
    if (!available) {
      requestedFocus.current = undefined
      return
    }
    if (target === undefined || open !== (target === 'panel')) return
    requestedFocus.current = undefined
    const button = target === 'panel' ? close.current : launcher.current
    button?.focus({ preventScroll: true })
  }, [available, open])
  const feed = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useLayoutEffect(() => {
    // Reading older messages affects only the currently open conversation.
    if (open) follow.current = true
  }, [composerSession, open])
  const [name, setName] = useState(readCompanionName)
  const [editingName, setEditingName] = useState(false)
  const [draftName, setDraftName] = useState(name)
  type ScopedFeed = { session: string | undefined; rows: readonly FinixOutput[]; error?: string; loaded: boolean }
  const [output, setOutput] = useState<ScopedFeed>()
  const canLoad = available && loadOutput !== undefined
  useLayoutEffect(() => {
    // An app can suspend the feed without unmounting the dock. A later return
    // needs a fresh Host observation; the cached live status is no longer valid.
    if (!canLoad) setOutput(undefined)
  }, [canLoad])
  const currentOutput = canLoad && output?.session === composerSession ? output : undefined
  const rows = currentOutput?.rows ?? EMPTY_FINIX_OUTPUT
  const error = currentOutput?.error
  const loaded = currentOutput?.loaded === true
  const [cleared, setCleared] = useState(readCleared)
  const isCleared = (row: FinixOutput): boolean => {
    const saved = cleared.get(row.id)
    return saved === outputRevision(row) || (row.legacyRevision !== undefined && saved === row.legacyRevision)
  }
  // Clearing past output does not hide queued work or the live run of a mission.
  const visibleRows = rows.filter(row => row.resident
    ? !isCleared(row) && row.initiative !== undefined
    : !isCleared(row) || (error === undefined && (row.status === 'running' || row.status === 'scheduled')))
  useEffect(() => {
    if (open && follow.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight
  }, [open, rows])
  const [drafts, setDrafts] = useState(() => new Map<string, string>())
  const attemptIds = useRef(new Map<string, string>())
  const [sendingSessions, setSendingSessions] = useState<ReadonlySet<string>>(() => new Set())
  const sendingRef = useRef(new Set<string>())
  const sending = composerSession !== undefined && sendingSessions.has(composerSession)
  type Receipt = { text: string; failed: boolean }
  const [receipts, setReceipts] = useState(() => new Map<string, Receipt>())
  const receipt = composerSession === undefined ? undefined : receipts.get(composerSession)
  const setReceipt = (session: string, nextReceipt?: Receipt): void => {
    setReceipts((previous) => {
      if (nextReceipt === undefined && !previous.has(session)) return previous
      const next = new Map(previous)
      next.delete(session)
      if (nextReceipt !== undefined) {
        next.set(session, nextReceipt)
        if (next.size > 100) {
          const oldest = next.keys().next().value
          if (oldest !== undefined) next.delete(oldest)
        }
      }
      return next
    })
  }
  const [refreshRevision, setRefreshRevision] = useState(0)
  const activeFeedSession = useRef<string>()
  useLayoutEffect(() => {
    activeFeedSession.current = composerSession
    return () => { activeFeedSession.current = undefined }
  }, [composerSession])
  const [playingPreview, setPlayingPreview] = useState<string>()
  const [previewFailed, setPreviewFailed] = useState<string>()
  const activePreview = useRef<{ controller: AbortController; id: string; revision: string; text: string }>()
  const previewAvailable = available && canLoad && error === undefined
  useLayoutEffect(() => {
    setPlayingPreview(undefined)
    setPreviewFailed(undefined)
    return () => {
      const preview = activePreview.current
      activePreview.current = undefined
      preview?.controller.abort()
    }
  }, [previewAvailable, composerSession, open])
  useLayoutEffect(() => {
    const preview = activePreview.current
    if (preview === undefined) return
    const row = rows.find(item => item.id === preview.id && item.resident !== true)
    const latest = row?.recentHistory.at(-1)
    if (row !== undefined && outputRevision(row) === preview.revision
      && latest?.status === 'completed' && latest.summary === preview.text) return
    activePreview.current = undefined
    preview.controller.abort()
    setPlayingPreview(undefined)
    setPreviewFailed(undefined)
  }, [rows])
  const playPreview = async (row: FinixOutput, text: string): Promise<void> => {
    if (!open || !previewAvailable || activePreview.current !== undefined) return
    const controller = new AbortController()
    const preview = { controller, id: row.id, revision: outputRevision(row), text }
    activePreview.current = preview
    setPlayingPreview(row.id)
    setPreviewFailed(undefined)
    try {
      const played = await speakFinixPreview(text, controller.signal)
      if (!played && !controller.signal.aborted) setPreviewFailed(row.id)
    } finally {
      if (activePreview.current === preview) {
        activePreview.current = undefined
        setPlayingPreview(undefined)
      }
    }
  }
  const clearConversation = (): void => {
    // Clearing the local view also stops speech tied to the removed result.
    const preview = activePreview.current
    activePreview.current = undefined
    preview?.controller.abort()
    setPlayingPreview(undefined)
    setPreviewFailed(undefined)
    const next = new Map(cleared)
    for (const row of rows) { next.delete(row.id); next.set(row.id, outputRevision(row)) }
    const bounded = new Map([...next].slice(-500))
    setCleared(bounded)
    try { window.localStorage.setItem(CLEAR_KEY, JSON.stringify([...bounded])) } catch { /* Current view still clears. */ }
  }
  const draft = composerSession === undefined ? '' : drafts.get(composerSession) ?? ''
  const setDraft = (value: string): void => {
    if (composerSession === undefined) return
    setDrafts(previous => new Map(previous).set(composerSession, value))
    setReceipt(composerSession)
  }
  const sendMessage = async (): Promise<void> => {
    if (composerSession === undefined || submitMessage === undefined || sendingRef.current.has(composerSession) || !draft.trim()) return
    const session = composerSession
    const instruction = draft.trim()
    // Editing a draft does not prove the Host failed to accept an earlier send.
    // Retain uncertain IDs by conversation and exact normalized instruction.
    const attemptKey = JSON.stringify([session, instruction])
    sendingRef.current.add(session)
    setSendingSessions(new Set(sendingRef.current))
    setReceipt(session)
    try {
      const attemptId = attemptIds.current.get(attemptKey)
        ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
      attemptIds.current.delete(attemptKey)
      attemptIds.current.set(attemptKey, attemptId)
      if (attemptIds.current.size > 100) {
        const oldest = attemptIds.current.keys().next().value
        if (oldest !== undefined) attemptIds.current.delete(oldest)
      }
      const result = await submitMessage(instruction, new AbortController().signal, attemptId)
      attemptIds.current.delete(attemptKey)
      if (result === 'cancelled') {
        setReceipt(session, { text: 'Esa solicitud ya estaba cancelada. No se creó otra. Puedes volver a enviar el borrador si quieres iniciar una nueva.', failed: true })
        return
      }
      setDrafts((previous) => {
        const next = new Map(previous)
        if (next.get(session)?.trim() === instruction) next.delete(session)
        return next
      })
      setReceipt(session, { text: 'Solicitud aceptada por el Host.', failed: false })
      // Recording a receipt for another conversation must not interrupt the
      // active feed's request or force its scroll position to the bottom.
      if (activeFeedSession.current === session) {
        follow.current = true
        setRefreshRevision(value => value + 1)
      }
    } catch (cause) {
      setReceipt(session, { text: cause instanceof Error ? cause.message : String(cause), failed: true })
    } finally {
      sendingRef.current.delete(session)
      setSendingSessions(new Set(sendingRef.current))
    }
  }
  useEffect(() => {
    if (!canLoad) return
    const controller = new AbortController()
    const isCancelled = (): boolean => controller.signal.aborted
    let pending = false
    const refresh = async (): Promise<void> => {
      if (pending || isCancelled() || document.hidden) return
      pending = true
      try {
        const value = await loadOutput(controller.signal)
        if (!isCancelled()) setOutput({ session: composerSession, rows: value, loaded: true })
      } catch (cause) {
        if (!isCancelled()) {
          const error = cause instanceof Error ? cause.message : String(cause)
          setOutput(previous => !(cause instanceof FinixFeedUnavailableError)
            && previous !== undefined && previous.session === composerSession
            ? { ...previous, error }
            : { session: composerSession, rows: EMPTY_FINIX_OUTPUT, loaded: false, error })
        }
      } finally { pending = false }
    }
    const onVisibilityChange = (): void => { void refresh() }
    document.addEventListener('visibilitychange', onVisibilityChange)
    void refresh()
    const timer = window.setInterval(() => { void refresh() }, open ? 2000 : 15000)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [canLoad, composerSession, loadOutput, open, refreshRevision])
  const running = !error && rows.some(row => row.status === 'running')
  const pose: MascotPose = running ? 'plan' : !error && rows.some(row => row.status === 'failed') ? 'tools' : 'ready'
  const notice = !error ? visibleRows.find(row => row.resident && row.initiative !== undefined)?.initiative : undefined
  const [acknowledged, setAcknowledged] = useState<string | undefined>()
  useEffect(() => {
    if (error !== undefined || !loaded) return
    // A confirmed healthy read rearms a dismissed alert; a disconnect does not.
    if (notice === undefined || open) setAcknowledged(notice)
  }, [error, loaded, notice, open])
  const showNotice = !open && notice !== undefined && notice !== acknowledged
  return <aside className={css.dock} data-finix-dock="" data-open={open ? 'true' : 'false'} data-hero={hero ? 'true' : 'false'} data-available={available ? 'true' : 'false'} aria-label="Centro de actividad de Finix y Kira">
    <div className={css.team} data-shared-kira-seat="">{team}</div>
    {(open || privateChat !== undefined) && <section hidden={!open} id={id} className={css.panel} aria-label="Salida de Finix" onKeyDown={(event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      toggleFromDock()
    }}>
      {open && <div className={css.heading}>
        <span className={css.avatar}><LivingMascot pose={pose} /></span>
        <div className={css.identity}><strong>{name}</strong><small>{running ? 'Trabajando localmente' : !error && rows.some(row => row.resident && row.status === 'scheduled') ? 'Supervisión residente programada' : 'Tu compañero autónomo'}</small></div>
        <button type="button" className={css.rename} aria-label="Limpiar conversación de Finix" title="Limpiar solo la vista, sin cancelar misiones" onClick={clearConversation}>⌫</button>
        <button type="button" className={css.rename} aria-label="Personalizar nombre de Finix" onClick={() => { setDraftName(name); setEditingName(value => !value) }}>✎</button>
        <button type="button" ref={close} className={css.close} aria-label="Cerrar salida de Finix" onClick={toggleFromDock}>×</button>
      </div>}
      {privateChat !== undefined && <PrivateFinixPane {...privateChat} visible={open && available} />}
      {open && <div className={css.legacyContent}>
        {editingName && <form className={css.nameForm} onSubmit={(event) => {
          event.preventDefault(); setName(saveCompanionName(draftName)); setEditingName(false)
        }}><label>Nombre<input aria-label="Nombre de tu compañero" value={draftName} maxLength={24} onChange={(event) => { setDraftName(event.currentTarget.value) }} /></label><button type="submit">Guardar</button></form>}
        <div className={css.items} ref={feed} role="log" aria-label="Conversación de Finix" onScroll={(event) => {
          const el = event.currentTarget
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
        }}>
          {error && <p role="status">{error}. {visibleRows.length > 0 ? 'Se muestran los últimos resultados disponibles.' : 'Todavía no hay resultados disponibles.'}</p>}
          {!loaded && !error && <p>{canLoad ? 'Consultando el Host…' : 'La salida de Finix no está disponible en esta vista.'}</p>}
          {loaded && visibleRows.length === 0 && <p>Tu conversación está limpia. Las misiones continúan activas.</p>}
          {[...visibleRows].reverse().map(row => <article className={row.resident ? css.resident : css.thread} key={row.id}>
            {!row.resident && <div className={css.request}>{row.recurring ? 'Misión · ' : ''}{row.requestText ?? row.title}</div>}
            <div className={css.byline}><span className={css.miniAvatar}><LivingMascot pose={row.status === 'running' && !error ? 'plan' : row.status === 'failed' ? 'tools' : 'ready'} /></span><strong>{name}</strong><span>· {row.resident ? 'Iniciativa propia' : 'Respuesta'}</span></div>
            {row.resident && row.initiative && <div className={css.result}>{row.initiative}</div>}
            {!row.resident && !isCleared(row) && row.recentHistory.slice(-1)
              .filter(item => item.summary !== undefined || item.error !== undefined)
              .map((item, i) =>
                <div className={css.result} key={i}>
                  <MarkdownText text={item.summary ?? item.error ?? ''} />
                  {error === undefined && item.status === 'completed' && item.summary?.trim() && <button type="button"
                    className={css.rename} disabled={playingPreview !== undefined}
                    onClick={() => { void playPreview(row, item.summary ?? '') }}>
                    {playingPreview === row.id ? 'Reproduciendo…' : 'Escuchar extracto con Kokoro'}
                  </button>}
                  {error === undefined && previewFailed === row.id && <p role="status">Kokoro no pudo reproducir el extracto.</p>}
                </div>)}
            {(error || !row.resident || row.status === 'running' || row.status === 'failed' || row.status === 'paused'
              || row.status === 'cancelled') &&
              <span className={css.state}>{error ? 'Estado anterior · sin conexión actual' : liveStatus(row)}</span>}
            {error === undefined && row.recurring && row.status === 'scheduled' && row.nextRunAt !== undefined &&
              <span className={css.state}>
                {'Programada para '}<time dateTime={row.nextRunAt}>{scheduledTime.format(new Date(row.nextRunAt))}</time>
              </span>}
          </article>)}
        </div>
        <form className={css.composer} aria-label="Enviar mensaje directo a Finix" onSubmit={(event) => { event.preventDefault(); void sendMessage() }}>
          {receipt !== undefined && <p className={css.composerReceipt} role={receipt.failed ? 'alert' : 'status'}>{receipt.text}</p>}
          <div className={css.composerRow}>
            <textarea aria-label={'Mensaje para ' + name} placeholder={composerSession === undefined ? 'Abre una conversación…' : 'Habla con ' + name + '…'} rows={1} maxLength={6000} value={draft}
              disabled={submitMessage === undefined || composerSession === undefined || sending}
              onChange={(event) => { setDraft(event.currentTarget.value) }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
                event.preventDefault()
                void sendMessage()
              }} />
            <button type="submit" aria-label="Enviar a Finix" title="Enviar a Finix" disabled={sending || submitMessage === undefined || composerSession === undefined || !draft.trim()}>
              {sending ? '…' : '↑'}
            </button>
          </div>
          <button type="button" className={`${css.rename} ${css.missions}`}
            onClick={() => { window.dispatchEvent(new CustomEvent('phoenix:open-task-center', { detail: 'companion' })) }}>
            Misiones de Finix
          </button>
          <p className={css.hint}>{composerSession === undefined ? 'Selecciona un espacio y una conversación.' : 'También desde el input principal con @finix-local · misión: objetivo'}</p>
        </form>
      </div>}
    </section>}
    {showNotice && <div className={css.speech} role="status" data-finix-initiative-bubble=""><button type="button" className={css.speechText} onClick={toggleFromDock}><strong>{name}</strong><span>{notice}</span></button><button type="button" className={css.speechClose} aria-label="Descartar aviso de Finix" onClick={() => { setAcknowledged(notice) }}>×</button></div>}
    <button type="button" ref={launcher} className={css.launcher} aria-label={open ? 'Ocultar Finix' : 'Abrir Finix'}
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={toggleFromDock} title={name}>
      <LivingMascot pose={pose} />{(running || showNotice) && <span className={css.dot} aria-label={running ? 'Trabajando' : 'Aviso pendiente'} />}
    </button>
  </aside>
}
