import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { readCompanionName, saveCompanionName } from './companion-name.ts'
import type { FinixOutput } from '../input/finix-channel.ts'
import type { ProactivityAttentionItem } from '../contract/slots.ts'
import { MarkdownText } from '@phoenix-ai/dsh-client-ui-primitives'
import { LivingMascot, type MascotPose } from '../chat/LivingMascot.tsx'
import css from './CompanionDock.module.css'
interface Props {
  readonly open: boolean
  readonly hero?: boolean
  readonly available?: boolean
  readonly team?: ReactNode
  readonly onToggle: () => void
  readonly loadOutput?: (signal: AbortSignal) => Promise<readonly FinixOutput[]>
}
export function companionPose(items: readonly ProactivityAttentionItem[]): MascotPose {
  if (items.some(item => item.kind === 'failure')) return 'tools'
  if (items.some(item => item.kind === 'result')) return 'settled'
  if (items.some(item => item.kind === 'upcoming')) return 'plan'
  return 'ready'
}
const statusText: Record<string, string> = { scheduled: 'En espera de ejecución', running: 'Trabajando', completed: 'Completado', failed: 'Necesita atención', paused: 'Pausado', cancelled: 'Cancelado' }
const CLEAR_KEY = 'phoenix.finix.feed-cleared.v1'
function readCleared(): Map<string, string> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(CLEAR_KEY) ?? '[]')
    return new Map(Array.isArray(value) ? value.filter((entry): entry is [string, string] => Array.isArray(entry) && entry.length === 2 && entry.every(v => typeof v === 'string')).slice(-500) : [])
  } catch { return new Map() }
}
function outputRevision(row: FinixOutput): string { return row.revision ?? row.status }
export function CompanionDock({ open, hero = false, available = true, team, onToggle, loadOutput }: Props) {
  const id = useId()
  const feed = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useEffect(() => {
    if (open) follow.current = true
  }, [open])
  const [name, setName] = useState(readCompanionName)
  const [editingName, setEditingName] = useState(false)
  const [draftName, setDraftName] = useState(name)
  const [rows, setRows] = useState<readonly FinixOutput[]>([])
  const [cleared, setCleared] = useState(readCleared)
  const visibleRows = rows.filter(row => cleared.get(row.id) !== outputRevision(row) && (!row.resident || row.initiative !== undefined))
  const clearConversation = (): void => {
    const next = new Map(cleared)
    for (const row of rows) { next.delete(row.id); next.set(row.id, outputRevision(row)) }
    const bounded = new Map([...next].slice(-500))
    setCleared(bounded)
    try { window.localStorage.setItem(CLEAR_KEY, JSON.stringify([...bounded])) } catch { /* Current view still clears. */ }
  }
  useEffect(() => {
    if (open && follow.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight
  }, [open, rows])
  const [error, setError] = useState<string>()
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    if (!loadOutput) return
    const controller = new AbortController()
    let pending = false
    const refresh = async (): Promise<void> => {
      if (pending || controller.signal.aborted) return
      pending = true
      try {
        const value = await loadOutput(controller.signal)
        if (!controller.signal.aborted) { setRows(value); setError(undefined); setLoaded(true) }
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))
      } finally { pending = false }
    }
    void refresh()
    const timer = window.setInterval(() => { void refresh() }, open ? 2000 : 15000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [loadOutput, open])
  const running = !error && rows.some(row => row.status === 'running')
  const pose: MascotPose = running ? 'plan' : !error && rows.some(row => row.status === 'failed') ? 'tools' : 'ready'
  const alias = name.toLowerCase().replace(/ /g, '-')
  const notice = !error ? visibleRows.find(row => row.resident && row.initiative !== undefined)?.initiative : undefined
  const [acknowledged, setAcknowledged] = useState<string | undefined>()
  useEffect(() => { if (open && notice !== undefined) setAcknowledged(notice) }, [open, notice])
  const showNotice = !open && notice !== undefined && notice !== acknowledged
  return <aside className={css.dock} data-finix-dock="" data-open={open ? 'true' : 'false'} data-hero={hero ? 'true' : 'false'} data-available={available ? 'true' : 'false'} aria-label="Centro de actividad de Finix y Kira">
    <div className={css.team} data-shared-kira-seat="">{team}</div>
    {open && <section id={id} className={css.panel} aria-label="Salida de Finix">
      <div className={css.heading}>
        <span className={css.avatar}><LivingMascot pose={pose} /></span>
        <div className={css.identity}><strong>{name}</strong><small>{running ? 'Trabajando localmente' : !error && rows.some(row => row.resident && row.status === 'scheduled') ? 'Supervisión residente programada' : 'Tu compañero autónomo'}</small></div>
        <button type="button" className={css.rename} aria-label="Limpiar conversación de Finix" title="Limpiar solo la vista, sin cancelar misiones" onClick={clearConversation}>⌫</button>
        <button type="button" className={css.rename} aria-label="Personalizar nombre de Finix" onClick={() => { setDraftName(name); setEditingName(value => !value) }}>✎</button>
        <button type="button" className={css.close} aria-label="Cerrar salida de Finix" onClick={onToggle}>×</button>
      </div>
      {editingName && <form className={css.nameForm} onSubmit={event => {
        event.preventDefault(); setName(saveCompanionName(draftName)); setEditingName(false)
      }}><label>Nombre<input aria-label="Nombre de tu compañero" value={draftName} maxLength={24} onChange={event => setDraftName(event.currentTarget.value)} /></label><button type="submit">Guardar</button></form>}
      <div className={css.items} ref={feed} role="log" aria-label="Conversación de Finix" onScroll={event => {
        const el = event.currentTarget
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
      }}>
        {error && <p role="status">{error}. Se muestran los últimos resultados disponibles.</p>}
        {!loaded && !error && <p>Consultando el Host…</p>}
        {loaded && visibleRows.length === 0 && <p>Tu conversación está limpia. Las misiones continúan activas.</p>}
        {[...visibleRows].reverse().map(row => <article className={row.resident ? css.resident : css.thread} key={row.id}>
          {!row.resident && <div className={css.request}>{row.recurring ? 'Misión · ' : ''}{row.title}</div>}
          <div className={css.byline}><span className={css.miniAvatar}><LivingMascot pose={row.status === 'running' && !error ? 'plan' : row.status === 'failed' ? 'tools' : 'ready'} /></span><strong>{name}</strong><span>· {row.resident ? 'Iniciativa propia' : 'Respuesta'}</span></div>
          {row.resident && row.initiative && <div className={css.result}>{row.initiative}</div>}
          {!row.resident && row.recentHistory.filter(item => item.summary !== undefined || item.error !== undefined).slice(-1).map((item, i) =>
            <div className={css.result} key={i}><MarkdownText text={item.summary ?? item.error ?? ''} /></div>)}
          {(error || row.status === 'running' || row.status === 'failed' || row.status === 'paused' || row.status === 'cancelled') && <span className={css.state}>{error ? 'Estado anterior · sin conexión actual' : statusText[row.status] ?? row.status}</span>}
        </article>)}
      </div>
      <p className={css.hint}>Elige @finix{alias !== 'finix' && <> o @{alias}</>} una vez; luego continúa desde el input principal. Usa «misión: objetivo» para una revisión cada hora.</p>
    </section>}
    {showNotice && <div className={css.speech} role="status" data-finix-initiative-bubble=""><button type="button" className={css.speechText} onClick={onToggle}><strong>{name}</strong><span>{notice}</span></button><button type="button" className={css.speechClose} aria-label="Descartar aviso de Finix" onClick={() => setAcknowledged(notice)}>×</button></div>}
    <button type="button" className={css.launcher} aria-label={open ? 'Ocultar Finix' : 'Abrir Finix'} aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle} title={name}>
      <LivingMascot pose={pose} />{(running || showNotice) && <span className={css.dot} aria-label={running ? 'Trabajando' : 'Aviso pendiente'} />}
    </button>
  </aside>
}
