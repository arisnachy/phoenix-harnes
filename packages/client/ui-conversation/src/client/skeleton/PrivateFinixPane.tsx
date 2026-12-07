/** Independent Finix text pane. The regular conversation and mission pane stay separate. */
import { useEffect, useRef, useState } from 'react'
import { FinixPendingSendError, type connectPrivateFinix } from '../input/finix-private-channel.ts'
import css from './PrivateFinixPane.module.css'

type Channel = ReturnType<typeof connectPrivateFinix>
type Feed = Awaited<ReturnType<Channel['feed']>>
interface Props {
  readonly channel: Channel
  readonly workspaceId: string
  readonly visible: boolean
}

const statusText = {
  queued: 'En cola', running: 'Trabajando', completed: 'Completado',
  unanswered: 'Sin respuesta confirmada', partial: 'Respuesta parcial', failed: 'No se completó',
} as const

function WorkspacePane({ channel, workspaceId, visible }: Props) {
  const [available, setAvailable] = useState(false)
  const [open, setOpen] = useState(false)
  const [feed, setFeed] = useState<Feed>()
  const [feedFailed, setFeedFailed] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [receipt, setReceipt] = useState<{ readonly id?: string; readonly failed?: true; readonly busy?: true }>()
  const pending = useRef<{ readonly text: string; readonly id: string }>()
  const activeSend = useRef<AbortController>()

  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    void channel.available(workspaceId, controller.signal).then((granted) => {
      if (!controller.signal.aborted) setAvailable(granted)
    }, () => {
      if (!controller.signal.aborted) setAvailable(false)
    })
    return () => controller.abort()
  }, [channel, visible, workspaceId])

  useEffect(() => {
    if (!visible || !available || !open) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async (): Promise<void> => {
      try {
        const next = await channel.feed(workspaceId, controller.signal)
        if (!controller.signal.aborted) {
          setFeed(next)
          setFeedFailed(false)
        }
      } catch {
        if (!controller.signal.aborted) setFeedFailed(true)
      } finally {
        // A slow read never overlaps the next polling request.
        if (!controller.signal.aborted) timer = setTimeout(() => { void poll() }, 4000)
      }
    }
    void poll()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [available, channel, open, refresh, visible, workspaceId])

  useEffect(() => () => activeSend.current?.abort(), [channel, workspaceId])

  const send = async (): Promise<void> => {
    const text = draft.trim()
    if (!visible || !available || !open || text === '' || activeSend.current !== undefined) return
    const previous = pending.current
    const attempt = previous?.text === text ? previous.id
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
    pending.current = { text, id: attempt }
    const controller = new AbortController()
    activeSend.current = controller
    setSending(true)
    setReceipt(undefined)
    try {
      const id = await channel.send(workspaceId, text, attempt, controller.signal)
      if (controller.signal.aborted) return
      pending.current = undefined
      setDraft('')
      setReceipt({ id })
      setRefresh(value => value + 1)
    } catch (error: unknown) {
      if (controller.signal.aborted) return
      if (error instanceof FinixPendingSendError) {
        pending.current = undefined
        setReceipt({ busy: true })
      } else {
        setReceipt({ failed: true })
      }
    } finally {
      if (activeSend.current === controller) activeSend.current = undefined
      if (!controller.signal.aborted) setSending(false)
    }
  }

  if (!available || !visible) return null
  if (!open) return <button className={css.toggle} type="button" onClick={() => setOpen(true)}>Abrir chat privado de Finix</button>
  const inFeed = receipt?.id !== undefined && feed?.rows.some(row => row.id === receipt.id)
  return <section className={css.pane} data-finix-private-open="" aria-label="Chat privado de Finix">
    <header><strong>Chat privado de Finix</strong><button type="button" onClick={() => setOpen(false)}>Cerrar chat privado</button></header>
    <p>Solo modelo local. Este chat no cambia el destinatario de Kira.</p>
    <div className={css.feed} role="log" aria-label="Mensajes privados de Finix">
      {feedFailed && <p role="status">No se pudo actualizar el historial. Los mensajes visibles pueden estar desactualizados.</p>}
      {!feedFailed && feed === undefined && <p>Consultando historial…</p>}
      {feed?.rows.length === 0 && !feedFailed && <p>Aún no hay mensajes privados.</p>}
      {feed?.truncated && <p>Mostrando solo los mensajes recientes.</p>}
      {feed?.rows.map(row => <article key={row.id}>
        <p>{row.text}</p>
        {row.answer !== undefined && <p>{row.answer}</p>}
        <small>{statusText[row.status]}</small>
      </article>)}
    </div>
    <form onSubmit={event => { event.preventDefault(); void send() }}>
      {receipt?.failed && <p role="alert">Finix no confirmó el envío. Conservé tu borrador; puedes reintentar.</p>}
      {receipt?.busy && <p role="status">Finix tiene un mensaje en cola. Tu borrador no se envió; puedes editarlo y reintentar.</p>}
      {receipt?.id !== undefined && !inFeed && <p role="status">Mensaje recibido. Esperando respuesta.</p>}
      <textarea aria-label="Mensaje privado para Finix" maxLength={6000} rows={2} disabled={sending} readOnly={receipt?.failed === true}
        value={draft} onChange={event => setDraft(event.currentTarget.value)} />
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
