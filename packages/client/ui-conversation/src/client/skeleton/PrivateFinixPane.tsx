/** Independent Finix text pane. The regular conversation and mission pane stay separate. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { FinixPendingSendError, FinixWorkspaceUnavailableError, type connectPrivateFinix } from '../input/finix-private-channel.ts'
import { getVoiceAssistantSnapshot } from '../voice.ts'
import css from './PrivateFinixPane.module.css'

const FINIX_SEND_ACK_DEADLINE_MS = 30_000
const FINIX_PRIVATE_READ_DEADLINE_MS = 12_000

async function readPrivateWithDeadline<T>(read: (signal: AbortSignal) => Promise<T>, lifetime: AbortSignal): Promise<T> {
  lifetime.throwIfAborted()
  const controller = new AbortController()
  const cancel = (): void => { controller.abort(lifetime.reason) }
  const cancelled = Promise.withResolvers<never>()
  const reject = (): void => { cancelled.reject(controller.signal.reason) }
  lifetime.addEventListener('abort', cancel, { once: true })
  controller.signal.addEventListener('abort', reject, { once: true })
  const timer = setTimeout(() => { controller.abort(new Error('Finix private read timed out')) }, FINIX_PRIVATE_READ_DEADLINE_MS)
  try {
    return await Promise.race([Promise.resolve().then(() => {
      controller.signal.throwIfAborted()
      return read(controller.signal)
    }), cancelled.promise])
  } finally {
    clearTimeout(timer)
    lifetime.removeEventListener('abort', cancel)
    controller.signal.removeEventListener('abort', reject)
  }
}

type Channel = ReturnType<typeof connectPrivateFinix>
type Feed = Awaited<ReturnType<Channel['feed']>>
type HandoffRows = Awaited<ReturnType<NonNullable<Channel['handoffs']>>>
const handoffTime = new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeStyle: 'short' })
const handoffStatusText = {
  scheduled: 'En cola', running: 'Trabajando', completed: 'Completado',
  failed: 'No se completó', paused: 'En pausa', cancelled: 'Cancelado',
} as const
interface Props {
  readonly channel: Channel
  readonly workspaceId: string
  readonly visible: boolean
}

const statusText = {
  queued: 'En cola', running: 'Trabajando', completed: 'Completado',
  unanswered: 'Sin respuesta confirmada', partial: 'Respuesta parcial', failed: 'No se completó',
} as const

function HandoffResult({ read, workspaceId, id, finishedAt, onAccessDenied }: {
  readonly read: NonNullable<Channel['handoffResult']>
  readonly workspaceId: string
  readonly id: string
  readonly finishedAt: string
  readonly onAccessDenied: () => void
}) {
  const [view, setView] = useState<Awaited<ReturnType<typeof read>> | 'loading' | 'unavailable'>()
  const pending = useRef<AbortController>()
  useLayoutEffect(() => () => { pending.current?.abort() }, [])
  const open = async (): Promise<void> => {
    if (pending.current !== undefined) return
    const controller = new AbortController()
    pending.current = controller
    setView('loading')
    try {
      const result = await readPrivateWithDeadline(signal => read(workspaceId, id, finishedAt, signal), controller.signal)
      if (!controller.signal.aborted) setView(result ?? 'unavailable')
    } catch (error: unknown) {
      if (!controller.signal.aborted) {
        if (error instanceof FinixWorkspaceUnavailableError) onAccessDenied()
        else setView('unavailable')
      }
    } finally {
      if (pending.current === controller) pending.current = undefined
    }
  }
  const result = typeof view === 'string' ? undefined : view
  return <>
    {result !== undefined && <>
      <p><strong>Último resultado verificado:</strong> {result.text}</p>
      {result.truncated && <small>Resultado abreviado.</small>}
    </>}
    <button type="button" aria-expanded={result !== undefined}
      aria-disabled={view === 'loading'} onClick={() => {
        if (result !== undefined) setView(undefined)
        else void open()
      }}>
      {result !== undefined ? 'Ocultar resultado' : 'Ver último resultado verificado'}
    </button>
    {view === 'loading' && <small role="status">Verificando el resultado del encargo…</small>}
    {view === 'unavailable' && <small role="status">No se pudo verificar el resultado de este encargo.</small>}
  </>
}

function HandoffDisclosure({ rows, read, workspaceId, onAccessDenied }: {
  readonly rows: NonNullable<HandoffRows>
  readonly read: Channel['handoffResult']
  readonly workspaceId: string
  readonly onAccessDenied: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  return <details className={css.handoffs} onToggle={(event) => { setExpanded(event.currentTarget.open) }}>
    <summary>Encargos de Kira ({rows.length})</summary>
    {expanded && <ul aria-label="Encargos de Kira">{rows.map(row => <li key={row.id}>
      {row.title}: {handoffStatusText[row.status]}
      {row.status === 'scheduled' && <small>
        {'Programado para '}<time dateTime={row.nextRunAt}>{handoffTime.format(new Date(row.nextRunAt))}</time>
      </small>}
      {read !== undefined && row.resultAt !== undefined && <HandoffResult key={row.resultAt}
        read={read} workspaceId={workspaceId} id={row.id} finishedAt={row.resultAt} onAccessDenied={onAccessDenied} />}
    </li>)}</ul>}
  </details>
}

function subscribeDocumentVisibility(update: () => void): () => void {
  document.addEventListener('visibilitychange', update)
  return () => { document.removeEventListener('visibilitychange', update) }
}

const documentIsVisible = (): boolean => !document.hidden
const noVisibleDocument = (): boolean => false

function WorkspacePane({ channel, workspaceId, visible }: Props) {
  const tabVisible = useSyncExternalStore(subscribeDocumentVisibility, documentIsVisible, noVisibleDocument)
  const [available, setAvailable] = useState(false)
  const [accessDenied, setAccessDenied] = useState(false)
  const [accessCheck, setAccessCheck] = useState(0)
  const accessDeniedRef = useRef(false)
  const [open, setOpen] = useState(false)
  const launcherButton = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const nextFocus = useRef<'close' | 'launcher'>()
  useLayoutEffect(() => {
    const target = nextFocus.current
    nextFocus.current = undefined
    if (!visible || !available || accessDenied || target === undefined) return
    const button = target === 'close' ? closeButton.current : launcherButton.current
    button?.focus({ preventScroll: true })
  }, [accessDenied, available, open, visible])
  const closePane = (): void => {
    nextFocus.current = 'launcher'
    setOpen(false)
  }
  const [feed, setFeed] = useState<Feed>()
  const [feedFailed, setFeedFailed] = useState(false)
  const [handoffs, setHandoffs] = useState<HandoffRows>()
  const [handoffsFailed, setHandoffsFailed] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [connectionEpoch, setConnectionEpoch] = useState(0)
  const latestEpoch = useRef(0)
  const previousChannel = useRef(channel)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [receipt, setReceipt] = useState<{ readonly id?: string; readonly failed?: true; readonly busy?: true }>()
  const pending = useRef<{ readonly text: string; readonly id: string }>()
  const activeSend = useRef<AbortController>()
  const [voiceAvailable, setVoiceAvailable] = useState(false)
  const [audio, setAudio] = useState<{ id: string; answer: string; playing: boolean }>()
  const activeAudio = useRef<AbortController>()
  const interruptSend = useCallback((): void => {
    // No acknowledgement after interruption proves either acceptance or rejection.
    // Preserve the draft and attempt identity for a deliberate retry.
    const sending = activeSend.current
    if (sending === undefined) return
    activeSend.current = undefined
    sending.abort()
    setSending(false)
    setReceipt({ failed: true })
  }, [])
  const revokeAccess = useCallback((): void => {
    accessDeniedRef.current = true
    interruptSend()
    setAccessDenied(true)
    setAvailable(false)
    setFeed(undefined)
    setHandoffs(undefined)
    setFeedFailed(false)
    setHandoffsFailed(false)
  }, [interruptSend])
  useLayoutEffect(() => {
    const reset = (): void => {
      interruptSend()
      activeAudio.current?.abort()
      activeAudio.current = undefined
      setAvailable(false)
      setFeed(undefined)
      setHandoffs(undefined)
      setHandoffsFailed(false)
      setFeedFailed(false)
      setConnectionEpoch(++latestEpoch.current)
    }
    if (previousChannel.current !== channel) {
      previousChannel.current = channel
      reset()
    }
    const unsubscribe = channel.subscribeReset?.(reset)
    return () => {
      unsubscribe?.()
      activeSend.current?.abort()
    }
  }, [channel, interruptSend])
  useLayoutEffect(() => {
    if (!visible) setAvailable(false)
    if (visible && open) return
    // A hidden panel may be reopened after its previous access went stale.
    // Keep drafts and receipts, but do not reuse previously projected content.
    setFeed(undefined)
    setFeedFailed(false)
    setHandoffs(undefined)
    setHandoffsFailed(false)
  }, [visible, open])
  const canPlay = visible && open && available && !feedFailed
  useLayoutEffect(() => {
    setAudio(undefined)
    setVoiceAvailable(false)
    return () => {
      const playing = activeAudio.current
      activeAudio.current = undefined
      playing?.abort()
    }
  }, [channel, connectionEpoch, workspaceId, canPlay])
  useEffect(() => {
    if (!canPlay || channel.voiceAvailable === undefined || channel.play === undefined) return
    const controller = new AbortController()
    void channel.voiceAvailable(workspaceId, controller.signal).then((supported) => {
      if (!controller.signal.aborted && latestEpoch.current === connectionEpoch) setVoiceAvailable(supported)
    }, (error: unknown) => {
      if (!controller.signal.aborted && latestEpoch.current === connectionEpoch
        && error instanceof FinixWorkspaceUnavailableError) revokeAccess()
    })
    return () => { controller.abort() }
  }, [canPlay, channel, connectionEpoch, revokeAccess, workspaceId])
  const playReply = async (id: string, answer: string | undefined): Promise<void> => {
    if (latestEpoch.current !== connectionEpoch || accessDeniedRef.current || !canPlay || !voiceAvailable
      || answer === undefined || channel.play === undefined || activeAudio.current !== undefined) return
    const controller = new AbortController()
    activeAudio.current = controller
    setAudio({ id, answer, playing: true })
    try {
      const played = !getVoiceAssistantSnapshot().active && await channel.play(workspaceId, id, controller.signal)
      if (!controller.signal.aborted) setAudio(played ? undefined : { id, answer, playing: false })
    } catch (error: unknown) {
      if (!controller.signal.aborted) {
        if (error instanceof FinixWorkspaceUnavailableError) revokeAccess()
        else setAudio({ id, answer, playing: false })
      }
    } finally {
      if (activeAudio.current === controller) activeAudio.current = undefined
    }
  }
  const stopAudio = useCallback((): void => {
    activeAudio.current?.abort()
    activeAudio.current = undefined
    setAudio(undefined)
  }, [])
  useLayoutEffect(() => {
    if (audio !== undefined && !feed?.rows.some(row =>
      row.id === audio.id && row.status === 'completed' && row.answer === audio.answer)) stopAudio()
  }, [audio, feed, stopAudio])

  useLayoutEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    void channel.available(workspaceId, controller.signal).then((granted) => {
      if (controller.signal.aborted || latestEpoch.current !== connectionEpoch) return
      if (granted) {
        accessDeniedRef.current = false
        setAccessDenied(false)
      }
      setAvailable(granted)
    }, () => {
      if (!controller.signal.aborted && latestEpoch.current === connectionEpoch) setAvailable(false)
    })
    return () => { controller.abort() }
  }, [accessCheck, channel, connectionEpoch, visible, workspaceId])

  useLayoutEffect(() => {
    if (!visible || !available || !open || !tabVisible) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const isCurrent = (): boolean => documentIsVisible() && !controller.signal.aborted
      && !accessDeniedRef.current && latestEpoch.current === connectionEpoch
    const poll = async (): Promise<void> => {
      if (!isCurrent()) return
      try {
        const next = await readPrivateWithDeadline(signal => channel.feed(workspaceId, signal), controller.signal)
        if (isCurrent()) {
          setFeed(next)
          setFeedFailed(false)
        }
      } catch (error: unknown) {
        if (isCurrent()) {
          if (error instanceof FinixWorkspaceUnavailableError) revokeAccess()
          else setFeedFailed(true)
        }
      } finally {
        // A slow read never overlaps the next polling request.
        if (isCurrent()) timer = setTimeout(() => { void poll() }, 4000)
      }
    }
    void poll()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [available, channel, connectionEpoch, open, refresh, revokeAccess, tabVisible, visible, workspaceId])

  useLayoutEffect(() => {
    if (!visible || !available || !open || !tabVisible || channel.handoffs === undefined) return
    const load = channel.handoffs
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const current = (): boolean => documentIsVisible() && !controller.signal.aborted
      && !accessDeniedRef.current && latestEpoch.current === connectionEpoch
    const poll = async (): Promise<void> => {
      if (!current()) return
      try {
        const rows = await readPrivateWithDeadline(signal => load(workspaceId, signal), controller.signal)
        if (current()) {
          setHandoffs(rows)
          setHandoffsFailed(false)
        }
      } catch (error: unknown) {
        // Do not display potentially revoked handoffs on an uncertain read.
        if (current()) {
          if (error instanceof FinixWorkspaceUnavailableError) revokeAccess()
          else {
            setHandoffs(undefined)
            setHandoffsFailed(true)
          }
        }
      } finally {
        if (current()) timer = setTimeout(() => { void poll() }, 6000)
      }
    }
    void poll()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [available, channel, connectionEpoch, open, revokeAccess, tabVisible, visible, workspaceId])

  const send = async (): Promise<void> => {
    const text = draft.trim()
    if (latestEpoch.current !== connectionEpoch || accessDeniedRef.current || !visible || !available || !open || text === '' || activeSend.current !== undefined) return
    const previous = pending.current
    const attempt = previous?.text === text ? previous.id
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
    pending.current = { text, id: attempt }
    const controller = new AbortController()
    activeSend.current = controller
    setSending(true)
    setReceipt(undefined)
    // This bounds the persistence acknowledgement, not model inference.
    // Keep the attempt ID on uncertainty and never retry without a click.
    const ackTimer = setTimeout(() => {
      if (activeSend.current === controller) interruptSend()
    }, FINIX_SEND_ACK_DEADLINE_MS)
    const clearAckTimer = (): void => { clearTimeout(ackTimer) }
    controller.signal.addEventListener('abort', clearAckTimer, { once: true })
    try {
      const id = await channel.send(workspaceId, text, attempt, controller.signal)
      if (controller.signal.aborted) return
      pending.current = undefined
      setDraft('')
      setReceipt({ id })
      setRefresh(value => value + 1)
    } catch (error: unknown) {
      if (controller.signal.aborted) return
      if (error instanceof FinixWorkspaceUnavailableError) {
        revokeAccess()
        setReceipt({ failed: true })
      } else if (error instanceof FinixPendingSendError) {
        pending.current = undefined
        setReceipt({ busy: true })
      } else {
        setReceipt({ failed: true })
      }
    } finally {
      clearAckTimer()
      controller.signal.removeEventListener('abort', clearAckTimer)
      if (activeSend.current === controller) activeSend.current = undefined
      if (!controller.signal.aborted) setSending(false)
    }
  }

  const receiptId = receipt?.id
  const inFeed = receiptId !== undefined && feed?.rows.some(row => row.id === receiptId)
  useLayoutEffect(() => {
    if (!inFeed) return
    // The verified feed now owns this message's status. Do not resurrect an
    // old waiting badge after a close, reconnect or bounded-history refresh.
    setReceipt(current => current?.id === receiptId ? undefined : current)
  }, [inFeed, receiptId])

  if (!visible) return null
  if (accessDenied) return <section className={css.pane} aria-label="Chat privado de Finix">
    <p role="status">El espacio privado de Finix no está disponible.</p>
    <button type="button" onClick={() => { setAccessCheck(value => value + 1) }}>Comprobar acceso a Finix</button>
  </section>
  if (!available) return null
  if (!open) return <button ref={launcherButton} className={css.toggle} type="button" onClick={(event) => {
    if (event.currentTarget.ownerDocument.activeElement === event.currentTarget) nextFocus.current = 'close'
    setOpen(true)
  }}>Abrir chat privado de Finix</button>
  return <section className={css.pane} data-finix-private-open="" aria-label="Chat privado de Finix" onKeyDown={(event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    closePane()
  }}>
    <header><strong>Chat privado de Finix</strong><button ref={closeButton} type="button" onClick={closePane}>Cerrar chat privado</button></header>
    <p>Solo modelo local. Este chat no cambia el destinatario de Kira.</p>
    <div className={css.feed} role="log" aria-label="Mensajes privados de Finix">
      {handoffs !== undefined && handoffs.length > 0
        && <HandoffDisclosure rows={handoffs} read={channel.handoffResult} workspaceId={workspaceId}
          onAccessDenied={revokeAccess} />}
      {handoffsFailed && <p role="status">No se pudieron verificar los encargos de Kira.</p>}
      {feedFailed && <p role="status">No se pudo actualizar el historial. Los mensajes visibles pueden estar desactualizados.</p>}
      {!feedFailed && feed === undefined && <p>Consultando historial…</p>}
      {feed?.rows.length === 0 && !feedFailed && <p>Aún no hay mensajes privados.</p>}
      {feed?.truncated && <p>Mostrando solo los mensajes recientes.</p>}
      {feed?.rows.map(row => <article key={row.id}>
        <p>{row.text}</p>
        {row.answer !== undefined && <p>{row.answer}</p>}
        <small>{statusText[row.status]}</small>
        {voiceAvailable && row.status === 'completed' && row.answer !== undefined && (
          audio?.id === row.id && audio.playing
            ? <button type="button" onClick={stopAudio}>Detener voz de Finix</button>
            : <button type="button" disabled={audio?.playing === true} onClick={() => { void playReply(row.id, row.answer) }}>
              Escuchar respuesta con Kokoro
            </button>
        )}
        {audio?.id === row.id && !audio.playing && <p role="status">Kokoro no pudo reproducir esta respuesta.</p>}
      </article>)}
    </div>
    <form onSubmit={(event) => { event.preventDefault(); void send() }}>
      {sending && <p role="status">Enviando a Finix…</p>}
      {receipt?.failed && <p role="alert">Finix no confirmó el envío. Conservé tu borrador; puedes reintentar.</p>}
      {receipt?.busy && <p role="status">Finix tiene un mensaje en cola. Tu borrador no se envió; puedes editarlo y reintentar.</p>}
      {receipt?.id !== undefined && !inFeed && <p role="status">Mensaje recibido. Esperando respuesta.</p>}
      <textarea aria-label="Mensaje privado para Finix" maxLength={6000} rows={2} disabled={sending} readOnly={receipt?.failed === true}
        value={draft} onChange={(event) => { setDraft(event.currentTarget.value) }} />
      <button type="submit" disabled={sending || !draft.trim()}>Enviar al chat privado</button>
    </form>
  </section>
}

/** Render an independent, opt-in pane that forgets view state on workspace changes.
 * @param props - Explicit workspace, stable carrier and dock visibility.
 * @returns Rendered pane when the selected Host authorizes the workspace.
 */
export function PrivateFinixPane(props: Props) {
  return <WorkspacePane key={props.workspaceId} {...props} />
}
