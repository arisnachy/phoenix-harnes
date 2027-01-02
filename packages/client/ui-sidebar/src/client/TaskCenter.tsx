import { presentFinixResidentObservation, type FinixResidentPresentation } from '@phoenix-ai/dsh-client-runtime/client'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { PhoenixUiIcon } from '@phoenix-ai/dsh-client-ui-primitives'
import css from './TaskCenter.module.css'

type RpcResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: { readonly message: string } }

/** Browser connection used by Phoenix's existing durable proactivity RPC. */
export interface TaskCenterConnection {
  readonly rpc: {
    call(channel: string, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<RpcResult>
  }
}

type TaskStatus = 'scheduled' | 'running' | 'completed' | 'failed' | 'paused' | 'cancelled'
type Recurrence =
  | { kind: 'once' }
  | { kind: 'interval'; everyMs: number }
  | { kind: 'calendar'; unit: 'week' | 'month'; every: number; timezone?: string }
  | { kind: 'yearly'; everyYears: number; timezone?: string }

interface NextExperiment {
  readonly title: string
  readonly next: string
  readonly state: 'pending' | 'observed' | 'blocked'
  readonly attempts: number
}

interface Task {
  readonly id: string
  readonly title: string
  readonly editable?: boolean
  readonly nativeReminder?: true
  readonly initiative?: true
  readonly discovery?: true
  readonly nextExperiment?: NextExperiment
  readonly experimentUnknown?: true
  readonly instruction?: string
  readonly catchUp?: 'latest' | 'all' | 'skip'
  readonly status: TaskStatus
  readonly nextRunAt: string
  readonly createdBy: 'user' | 'harness' | 'system'
  readonly delivery: 'chat' | 'work' | 'email'
  readonly executionPolicy?: 'companion-local' | 'companion-resident'
  readonly recurrence: Recurrence
  readonly recentHistory: readonly {
    readonly status: string
    readonly summary?: string
    readonly error?: string
    readonly finishedAt: string
    readonly residentObservation?: FinixResidentPresentation
  }[]
}

interface Props {
  readonly connection: TaskCenterConnection | undefined
  readonly onClose: () => void
  readonly companion?: boolean
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function decodeExperiment(value: unknown): NextExperiment | undefined {
  if (!object(value)) return undefined
  const { title, next, state, attempts } = value
  if (typeof title !== 'string' || title.length < 5 || title.length > 100 || title !== title.trim()
    || typeof next !== 'string' || next.length < 15 || next.length > 450 || next !== next.trim()
    || /[\p{Cf}\x00-\x1f\x7f]/u.test(title + next)
    || (state !== 'pending' && state !== 'observed' && state !== 'blocked')
    || typeof attempts !== 'number' || !Number.isInteger(attempts) || attempts < 0 || attempts > 3
    || (state === 'pending' ? attempts >= 3 : attempts === 0)) return undefined
  return { title, next, state, attempts }
}

function decodeTasks(value: unknown): Task[] {
  if (!Array.isArray(value)) throw new Error('La respuesta del servidor no contiene una lista de tareas')
  return value.map((raw: unknown): Task => {
    if (!object(raw) || !object(raw.recurrence)
      || typeof raw.id !== 'string' || typeof raw.title !== 'string'
      || typeof raw.status !== 'string' || typeof raw.nextRunAt !== 'string'
      || (raw.createdBy !== 'user' && raw.createdBy !== 'harness' && raw.createdBy !== 'system')
      || (raw.delivery !== 'chat' && raw.delivery !== 'work' && raw.delivery !== 'email')
      || !['scheduled', 'running', 'completed', 'failed', 'paused', 'cancelled'].includes(raw.status)) {
      throw new Error('PHOENIX devolvió una tarea inválida')
    }
    const recurrence = raw.recurrence
    if (recurrence.kind !== 'once' && recurrence.kind !== 'interval'
      && recurrence.kind !== 'calendar' && recurrence.kind !== 'yearly') {
      throw new Error('PHOENIX devolvió una recurrencia desconocida')
    }
    const history: Task['recentHistory'] = Array.isArray(raw.recentHistory)
      ? raw.recentHistory.filter((entry: unknown): entry is Task['recentHistory'][number] =>
        object(entry) && typeof entry.status === 'string' && typeof entry.finishedAt === 'string'
        && (entry.summary === undefined || typeof entry.summary === 'string')
        && (entry.error === undefined || typeof entry.error === 'string'))
        .map(entry => ({ status: entry.status, finishedAt: entry.finishedAt,
          ...(entry.summary === undefined ? {} : { summary: entry.summary }),
          ...(entry.error === undefined ? {} : { error: entry.error }) }))
      : []
    const safeHistory = raw.executionPolicy === 'companion-resident' ? history.map((entry) => {
      const residentObservation = entry.status !== 'completed' || entry.error !== undefined || entry.summary === undefined ? undefined : presentFinixResidentObservation(entry.summary)
      return { status: entry.status, finishedAt: entry.finishedAt,
        ...(residentObservation === undefined ? {} : { residentObservation, summary: residentObservation.summary }),
        ...(entry.error === undefined ? {} : { error: 'La observación residente no concluyó.' }) }
    }) : history
    const initiative = raw.initiative === true
    const experiment = initiative && raw.status !== 'cancelled' && raw.status !== 'completed'
      ? decodeExperiment(raw.nextExperiment) : undefined
    return {
      id: raw.id, title: raw.title, status: raw.status as TaskStatus,
      nextRunAt: raw.nextRunAt,
      createdBy: raw.createdBy, delivery: raw.delivery,
      ...((raw.executionPolicy === 'companion-local' || raw.executionPolicy === 'companion-resident') ? { executionPolicy: raw.executionPolicy } : {}),
      recurrence: recurrence as Recurrence,
      ...(!initiative && raw.editable === true && typeof raw.instruction === 'string' ? { editable: true, instruction: raw.instruction } : {}),
      ...(initiative ? { initiative: true as const } : {}),
      ...(initiative && raw.discovery === true && raw.createdBy === 'user' && raw.executionPolicy === 'companion-local'
        && raw.delivery === 'work' ? { discovery: true as const } : {}),
      ...(experiment === undefined ? {} : { nextExperiment: experiment }),
      ...(initiative && raw.nextExperiment !== undefined && experiment === undefined
        && raw.status !== 'cancelled' && raw.status !== 'completed' ? { experimentUnknown: true as const } : {}),
      ...(raw.nativeReminder===true?{ nativeReminder:true as const }:{}),
      ...(raw.catchUp === 'latest' || raw.catchUp === 'all' || raw.catchUp === 'skip' ? { catchUp: raw.catchUp } : {}),
      recentHistory: safeHistory,
    }
  })
}

function localStart(): string {
  const date = new Date(Date.now() + 60 * 60 * 1000)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function dateLabel(value: string): string {
  const date = new Date(value)
  return Number.isFinite(date.getTime())
    ? date.toLocaleString('es-DO', { dateStyle: 'medium', timeStyle: 'short' })
    : value
}

function recurrenceLabel(rec: Recurrence): string {
  if (rec.kind === 'once') return 'Una vez'
  if (rec.kind === 'yearly') return rec.everyYears === 1 ? 'Cada año' : `Cada ${rec.everyYears} años`
  if (rec.kind === 'calendar') return rec.unit === 'week'
    ? (rec.every === 1 ? 'Cada semana' : `Cada ${rec.every} semanas`)
    : (rec.every === 1 ? 'Cada mes' : `Cada ${rec.every} meses`)
  const minutes = rec.everyMs / 60_000
  if (minutes % 1440 === 0) return `Cada ${minutes / 1440} día(s)`
  if (minutes % 60 === 0) return `Cada ${minutes / 60} hora(s)`
  return `Cada ${minutes} minutos`
}

const LABELS: Record<TaskStatus, string> = {
  scheduled: 'Programada', running: 'Ejecutándose', completed: 'Completada',
  failed: 'Fallida', paused: 'Pausada', cancelled: 'Cancelada',
}

function isResident(task: Task): boolean { return task.executionPolicy === 'companion-resident' }
function isActive(task: Task): boolean { return task.status === 'scheduled' || task.status === 'running' }
function isMission(task: Task): boolean {
  return !isResident(task) && (!task.discovery || task.nextExperiment !== undefined)
}
function residentHistoryLabel(entry: Task['recentHistory'][number]): string {
  if (entry.status === 'failed') return 'Supervisión fallida'
  if (entry.status !== 'completed') return 'Estado de supervisión no confirmado'
  return entry.residentObservation === undefined ? 'Supervisión sin resultado verificable' : 'Supervisión, no ejecutó una misión'
}
function controlStatus(tasks: readonly Task[], kind: 'supervisor' | 'discovery', confirmed: boolean): string {
  if (!confirmed) return kind === 'supervisor' ? 'Supervisor no confirmado' : 'Exploración no confirmada'
  const matching = tasks.filter(task => kind === 'supervisor' ? isResident(task) : task.discovery === true)
  const current = matching.filter(task => isActive(task) || task.status === 'paused' || task.status === 'failed')
  if (current.length > 1) return kind === 'supervisor' ? 'Supervisor no confirmado' : 'Exploración no confirmada'
  const task = current[0]
  if (task === undefined) {
    if (kind === 'supervisor') return matching.length === 0 ? 'Supervisor no registrado' : 'Supervisor inactivo'
    return matching.length === 0 ? 'Exploración no activada' : 'Exploración inactiva'
  }
  if (kind === 'supervisor') {
    switch (task.status) {
      case 'scheduled': return 'Supervisor programado'
      case 'running': return 'Supervisor en ejecución'
      case 'paused': return 'Supervisor pausado'
      case 'failed': return 'Supervisor fallido'
      default: return 'Supervisor no confirmado'
    }
  }
  if (task.experimentUnknown === true) return 'Exploración no confirmada'
  if (task.status === 'paused') return 'Exploración pausada'
  if (task.status === 'failed' || task.nextExperiment?.state === 'blocked') return 'Exploración bloqueada'
  return 'Exploración activa'
}

function scheduleRecurrence(frequency: string, minutes: number, timezone: string): Recurrence {
  switch (frequency) {
    case 'daily': return { kind: 'interval', everyMs: 86_400_000 }
    case 'weekly': return { kind: 'calendar', unit: 'week', every: 1, timezone }
    case 'monthly': return { kind: 'calendar', unit: 'month', every: 1, timezone }
    case 'yearly': return { kind: 'yearly', everyYears: 1, timezone }
    case 'minutes': {
      if (!Number.isSafeInteger(minutes) || minutes < 5 || minutes > 525_600) {
        throw new Error('El intervalo debe estar entre 5 y 525600 minutos')
      }
      return { kind: 'interval', everyMs: minutes * 60_000 }
    }
    default: return { kind: 'once' }
  }
}

/**
 * Global task-management workspace. Reads and mutates the same durable ledger as Kira.
 * @param props - Loopback RPC and close action.
 * @returns User-editable task form, execution history and task controls.
 */
export function TaskCenter({ connection, onClose, companion = false }: Props) {
  const [tasks, setTasks] = useState<readonly Task[]>([])
  const [view, setView] = useState<'explore' | 'tasks' | 'history'>('tasks')
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Task | null>(null)
  const [catchUp, setCatchUp] = useState<'latest' | 'all' | 'skip'>('latest')
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [sidebarEdge, setSidebarEdge] = useState(0)
  const surface = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const sidebar = surface.current?.parentElement
    if (!sidebar || sidebar.dataset.phoenixTaskSidebar !== 'true') return
    const measure = (): void => {
      const edge = sidebar.getBoundingClientRect().right
      // A mobile drawer or a standalone mount must never squeeze the task workspace.
      setSidebarEdge(window.innerWidth > 760 && edge < window.innerWidth - 400 ? Math.max(0, edge) : 0)
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(sidebar)
    window.addEventListener('resize', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [companion])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [actingId, setActingId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [instruction, setInstruction] = useState('')
  const [runAt, setRunAt] = useState(localStart)
  const [frequency, setFrequency] = useState('once')
  const [minutes, setMinutes] = useState(60)
  const [delivery, setDelivery] = useState<'chat' | 'work' | 'email'>('work')
  const [recipient, setRecipient] = useState('')

  const refresh = useCallback(async (signal?: AbortSignal): Promise<void> => {
    if (connection === undefined) {
      setError('La conexión del programador no está disponible')
      setLoading(false)
      return
    }
    try {
      const response = await connection.rpc.call('/phoenix-tasks', 'list', {}, signal)
      if (!response.ok) throw new Error(response.error.message)
      if (signal?.aborted === true) return
      const decoded = decodeTasks(response.value)
      setTasks(companion ? decoded.filter(task => task.initiative === true || task.executionPolicy === 'companion-local'
        || task.executionPolicy === 'companion-resident') : decoded)
      setError('')
    } catch (cause: unknown) {
      if (signal?.aborted === true) return
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (signal?.aborted !== true) setLoading(false)
    }
  }, [connection, companion])

  useEffect(() => {
    const controller = new AbortController()
    void refresh(controller.signal)
    const timer = window.setInterval(() => { void refresh(controller.signal) }, 15_000)
    return () => { window.clearInterval(timer); controller.abort() }
  }, [refresh])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        if (creating) { setCreating(false); setEditing(null) }
        else onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [creating, onClose])

  const create = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (connection === undefined || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (editing !== null) {
        const response = await connection.rpc.call('/phoenix-tasks', 'update', {
          id: editing.id, title: title.trim(), instruction: instruction.trim(), catchUp,
          ...(runAt === '' ? {} : { runAt: new Date(runAt).toISOString() }),
        })
        if (!response.ok) throw new Error(response.error.message)
        setCreating(false); setEditing(null); setNotice('Cambios guardados en PHOENIX.')
        await refresh()
        return
      }
      const date = new Date(runAt)
      if (!Number.isFinite(date.getTime()) || date.getTime() < Date.now()) {
        throw new Error('Selecciona una fecha y hora futuras')
      }
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      const recurrence = scheduleRecurrence(frequency, minutes, timezone)
      const response = await connection.rpc.call('/phoenix-tasks', 'create', {
        title: title.trim(), instruction: instruction.trim(),
        runAt: date.toISOString(), recurrence, catchUp, delivery: companion ? 'work' : delivery,
        ...(companion ? { executionPolicy: 'companion-local' } : {}),
        ...(!companion && delivery === 'email' ? { recipient: recipient.trim() } : {}),
      })
      if (!response.ok) throw new Error(response.error.message)
      setTitle('')
      setInstruction('')
      setCreating(false)
      setView('tasks')
      setNotice('Tarea guardada en el programador de PHOENIX.')
      await refresh()
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const changeStatus = async (id: string, action: 'pause' | 'resume' | 'cancel' | 'run-now'): Promise<void> => {
    if (connection === undefined || actingId !== null) return
    setActingId(id)
    setError('')
    setNotice('')
    try {
      const response = await connection.rpc.call('/phoenix-tasks', action, { id })
      if (!response.ok) throw new Error(response.error.message)
      setNotice(action === 'pause' ? 'Se pausaron las próximas ejecuciones.'
        : action === 'resume' ? 'Tarea reanudada.' : action === 'run-now' ? 'Ejecución solicitada; revisa el historial para confirmar el resultado.' : 'Tarea cancelada.')
      await refresh()
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setActingId(null)
    }
  }

  const ordered = [...tasks].sort((left, right) => {
    const active = (task: Task) => task.status === 'scheduled' || task.status === 'running' ? 0
      : task.status === 'paused' || task.status === 'failed' ? 1 : 2
    return active(left) - active(right) || Date.parse(left.nextRunAt) - Date.parse(right.nextRunAt)
  })
  const missions = companion ? tasks.filter(isMission) : tasks
  const activeCount = missions.filter(task => isActive(task) && (!companion
    || (task.discovery ? task.nextExperiment?.state === 'pending' : task.nextExperiment?.state !== 'blocked'))).length
  const ledgerConfirmed = !loading && error === ''
  const supervisorStatus = controlStatus(tasks, 'supervisor', ledgerConfirmed)
  const discoveryStatus = controlStatus(tasks, 'discovery', ledgerConfirmed)

  const visible = ordered.filter((task) => {
    const active = task.status === 'scheduled' || task.status === 'running'
    return (filter === 'all' || (filter === 'active' ? active : task.status === filter))
      && task.title.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())
  })
  const history = tasks.flatMap(task => task.recentHistory.map(entry => ({ task, entry })))
    .sort((left, right) => Date.parse(right.entry.finishedAt) - Date.parse(left.entry.finishedAt))
  const ideas = [
    { icon: '⌘', title: 'Supervisar mis proyectos', instruction: 'Revisa mis repositorios y resume los cambios y errores importantes.', frequency: 'daily' },
    { icon: '◎', title: 'Vigilar precios y ofertas', instruction: 'Busca ofertas de los productos que especifique y avísame de las relevantes.', frequency: 'daily' },
    { icon: '▤', title: 'Resumen de noticias', instruction: 'Prepara un resumen de novedades sobre los temas que indique.', frequency: 'daily' },
    { icon: '◇', title: 'Investigación científica', instruction: 'Encuentra estudios recientes sobre el tema que indique y verifica las fuentes.', frequency: 'weekly' },
    { icon: '▧', title: 'Cuidar mi computadora', instruction: 'Revisa el estado de los recursos locales y comunica problemas sin cambiar la configuración.', frequency: 'daily' },
    { icon: '✧', title: 'Aprender y evolucionar', instruction: 'Investiga mejoras para PHOENIX y presenta propuestas verificables.', frequency: 'weekly' },
  ]
  const startCreate = (): void => { setEditing(null); setCatchUp('latest'); setRunAt(localStart()); setCreating(true); setNotice('') }
  const startEdit = (task: Task): void => {
    setEditing(task); setTitle(task.title); setInstruction(task.instruction ?? '')
    setRunAt(''); setCatchUp(task.catchUp ?? 'latest'); setCreating(true); setNotice('')
  }
  const openSettings = (): void => {
    onClose()
    window.dispatchEvent(new CustomEvent('phoenix:open-settings-section', { detail: 'tasks' }))
  }

  return (
    <div ref={surface} className={css.overlay} data-companion={companion} style={{ insetInlineStart: sidebarEdge }}>
      <section className={css.dialog} aria-labelledby="phoenix-tasks-title">
        <header className={css.header}>
          <div>
            <h2 id="phoenix-tasks-title">{companion ? 'Misiones de Fénix' : 'Tareas'}</h2>
            <p>{companion ? 'Supervisión, exploración y resultados comprobables' : 'Delega trabajos y recupera tu tiempo.'}</p>
          </div>
          <div className={css.headerActions}>
            {!companion && <button type="button" className={css.refresh} onClick={openSettings}>⚙ Configuración</button>}
            <button type="button" className={css.primary} onClick={startCreate}>{companion ? '＋ Delegar tarea' : '＋ Nueva tarea'}</button>
            <button type="button" aria-label="Volver al chat" className={css.close} onClick={onClose}>×</button>
          </div>
        </header>
        <nav className={css.tabs} aria-label="Vistas de tareas">
          <button type="button" aria-pressed={view === 'explore'} onClick={() => { setView('explore') }}>
            {companion && <PhoenixUiIcon name="sparkles" size={18} tone="neutral" />}Explorar</button>
          <button type="button" aria-pressed={view === 'tasks'} onClick={() => { setView('tasks') }}>
            {companion && <PhoenixUiIcon name="target" size={18} tone="neutral" />}{companion ? 'Misiones' : 'Mis tareas'} ({companion && !ledgerConfirmed ? '—' : missions.length})</button>
          <button type="button" aria-pressed={view === 'history'} onClick={() => { setView('history') }}>
            {companion && <PhoenixUiIcon name="clock" size={18} tone="neutral" />}Historial</button>
        </nav>
        <div className={css.body}>
          {error && <p className={css.error} role="alert">{error}</p>}
          {notice && <p className={css.notice} role="status">{notice}</p>}
          {creating && <div className={css.createPanel}>
            <form className={css.form} onSubmit={(event) => { void create(event) }}>
              <div className={css.taskHeading}>
                <h3>{editing !== null ? 'Editar tarea' : companion ? 'Delegar a Fénix' : 'Nueva tarea'}</h3>
                <button type="button" className={css.refresh} disabled={busy} onClick={() => { setCreating(false); setEditing(null) }}>Cerrar</button>
              </div>
              {companion && <p>
                Modelo local de PHOENIX · investigación y preparación.
                Las acciones externas y modelos superiores requieren una revisión separada.
              </p>}
              <label>Título
                <input required maxLength={120} value={title}
                  onChange={(event) => { setTitle(event.target.value) }}
                  placeholder="Ej. Revisar avances de mi proyecto" />
              </label>
              <label>{editing?.nativeReminder===true?'Texto del recordatorio':companion ? 'Qué debe hacer Fénix' : 'Qué debe hacer Kira'}
                <textarea required maxLength={editing?.nativeReminder===true?512:6000} rows={4} value={instruction}
                  onChange={(event) => { setInstruction(event.target.value) }}
                  placeholder={editing?.nativeReminder===true?'Lo que quieres recordar.':'Describe el trabajo, sus fuentes y qué resultado esperas.'} />
              </label>
              {editing !== null && <label>Nueva fecha (opcional; vacía conserva la actual)
                <input type="datetime-local" value={runAt} onChange={(event) => { setRunAt(event.target.value) }} />
              </label>}
              {editing === null && <>
                <div className={css.twoColumns}>
                  <label>Primera ejecución
                    <input type="datetime-local" required value={runAt} onChange={(event) => { setRunAt(event.target.value) }} />
                  </label>
                  <label>Repetición
                    <select value={frequency} onChange={(event) => { setFrequency(event.target.value) }}>
                      <option value="once">Una sola vez</option><option value="daily">Diaria</option>
                      <option value="weekly">Semanal</option><option value="monthly">Mensual</option>
                      <option value="yearly">Anual</option><option value="minutes">Intervalo personalizado</option>
                    </select>
                  </label>
                </div>
                {frequency === 'minutes' && <label>Intervalo en minutos (mínimo 5)
                  <input type="number" min={5} max={525600} step={1} value={minutes}
                    onChange={(event) => { setMinutes(Number(event.target.value)) }} />
                </label>}
                <label>Entrega
                  <select disabled={companion} value={companion ? 'work' : delivery} onChange={(event) => { setDelivery(event.target.value as 'chat' | 'work' | 'email') }}>
                    <option value="work">Trabajo autónomo · resultados en Inicio</option>
                    <option value="chat">Responder en una conversación de Kira</option>
                    <option value="email">Enviar por correo (requiere conexión autorizada)</option>
                  </select>
                </label>
                {!companion && delivery === 'email' && <label>Correo del destinatario
                  <input type="email" required maxLength={320} value={recipient}
                    onChange={(event) => { setRecipient(event.target.value) }}
                    placeholder="destinatario@ejemplo.com" />
                </label>}
              </>}
              <label>Si PHOENIX estuvo apagado
                <select value={catchUp} onChange={(event) => { setCatchUp(event.target.value as typeof catchUp) }}>
                  <option value="latest">Recuperar la última ejecución</option>
                  {editing?.nativeReminder!==true&&<option value="all">Recuperar todas (por lotes)</option>}
                  <option value="skip">Omitir ejecuciones antiguas</option>
                </select>
              </label>
              <button type="submit" className={css.primary} disabled={busy || connection === undefined}>
                {busy ? 'Guardando…' : editing !== null ? 'Guardar cambios' : 'Crear tarea'}
              </button>
              <p className={css.hint}>{'Las tareas se guardan de forma persistente. Si PHOENIX está cerrado, recuperará '
                +'las pendientes al reiniciarse; para ejecutarlas puntualmente debe permanecer activo o contar con un servicio externo.'}</p>
            </form>
          </div>}
          {(view === 'explore' || (view === 'tasks' && !companion && !loading && tasks.length === 0)) && <div className={css.explore}>
            {companion ? <div className={css.discoveryOverview}>
              <div className={css.discoveryIcon}><PhoenixUiIcon name="sparkles" size={27} tone="neutral" /></div>
              <div>
                <h3>Exploración por iniciativa propia</h3>
                <p>Al autorizar la exploración, Fénix puede detectar oportunidades, elegir objetivos y probar ideas
                  dentro del alcance aprobado. La supervisión por sí sola no inicia esos trabajos.</p>
                <p className={css.discoveryHint}>{discoveryStatus}</p>
                {!ledgerConfirmed || discoveryStatus === 'Exploración no confirmada'
                  ? <p className={css.discoveryHint}>Actualiza el estado para comprobar si existe una autorización.</p>
                  : tasks.some(task => task.discovery && ['scheduled', 'running', 'paused', 'failed'].includes(task.status))
                    ? <button type="button" className={css.refresh} onClick={() => { setView('tasks'); setFilter('all'); setSearch('') }}>
                      Ver el estado de la exploración</button>
                    : <><p className={css.discoveryHint}>En el chat, pide «Activa la exploración autónoma de Fénix».
                      Se mostrará una revisión única del alcance antes de iniciar.</p>
                    <button type="button" className={css.refresh} onClick={onClose}>Volver al chat para activar</button></>}
                <button type="button" className={css.refresh} onClick={startCreate}>Delegar una tarea concreta</button>
              </div>
            </div> : <>
              <div className={css.hero}>
                <svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="5" width="18" height="16" rx="4" /><path d="M8 3v4m8-4v4M3 10h18m-13 5 3 3 5-6" />
                </svg>
                <h3>¿Qué quieres automatizar?</h3>
                <p>PHOENIX puede ayudarte con trabajos recurrentes y seguimientos.</p>
                <button type="button" className={css.refresh} onClick={startCreate}>＋ Crear mi propia tarea</button>
              </div>
              <div className={css.ideas}>{ideas.map(idea => <button type="button" key={idea.title} onClick={() => {
                setTitle(idea.title); setInstruction(idea.instruction); setFrequency(idea.frequency); startCreate()
              }}><span aria-hidden="true">{idea.icon}</span><div><strong>{idea.title}</strong><p>{idea.instruction}</p></div></button>)}</div>
            </>}
          </div>}
          {view === 'history' && <div className={css.tasks}>
            <div className={css.taskHeading}><h3>Historial de ejecuciones</h3><button type="button" className={css.refresh} onClick={() => { void refresh() }}>Actualizar</button></div>
            {loading ? <p className={css.empty}>Cargando tareas…</p>
              : history.length === 0 ? <p className={css.empty}>Todavía no hay ejecuciones registradas.</p> : <ul className={css.list}>
                {history.map(({ task, entry }, index) => <li key={`${task.id}:${entry.finishedAt}:${index}`} className={css.task}>
                  <div className={css.taskTop}><strong>{task.title}</strong>
                    <span>{isResident(task) ? residentHistoryLabel(entry) : entry.status}</span>
                  </div>
                  <p className={css.next}>{dateLabel(entry.finishedAt)}</p>
                  <p className={css.history}>{entry.summary ?? entry.error ?? (isResident(task) ? 'Sin evidencia de una misión ejecutada.' : entry.status)}</p>
                </li>)}
              </ul>}
          </div>}
          {view === 'tasks' && <div className={css.tasks}>
            <div className={css.taskHeading}>
              <div><h3>{companion ? 'Misiones y actividad' : 'Mis automatizaciones'}</h3><span>{companion && !ledgerConfirmed
                ? 'Estado de misiones no confirmado' : `${activeCount} activas · ${missions.length} en total`}</span></div>
              <button type="button" className={css.refresh} onClick={() => { void refresh() }}>Actualizar</button>
            </div>
            {companion && <section className={css.autonomyOverview} aria-label="Estado de la autonomía">
              <div>
                <span>Supervisor</span><strong>{supervisorStatus}</strong>
                <p>Revisa el sistema en ciclos; no equivale a ejecutar misiones.</p>
              </div>
              <div>
                <span>Exploración autónoma</span><strong>{discoveryStatus}</strong>
                <p>La elección de objetivos necesita un alcance autorizado.</p>
                {ledgerConfirmed && discoveryStatus !== 'Exploración no confirmada'
                  && <button type="button" className={css.refresh} onClick={() => { setView('explore') }}>Explorar autonomía</button>}
              </div>
            </section>}
            {companion && ledgerConfirmed && missions.length === 0 && tasks.length > 0
              && <p className={css.empty}>No hay misiones registradas; la supervisión no se cuenta como una misión.</p>}
            {tasks.length > 0 && <div className={css.filters}>
              <input aria-label="Buscar tareas" placeholder="Buscar tareas…" value={search} onChange={(event) => { setSearch(event.target.value) }} />
              <select aria-label="Filtrar tareas" value={filter} onChange={(event) => { setFilter(event.target.value) }}>
                <option value="all">Todas</option><option value="active">Activas</option><option value="paused">En pausa</option>
                <option value="failed">Fallidas</option><option value="completed">Completadas</option><option value="cancelled">Canceladas</option>
              </select>
            </div>}
            {loading ? <p className={css.empty}>Cargando tareas…</p>
              : companion && !ledgerConfirmed ? <p className={css.empty}>No se puede confirmar el estado de las misiones.</p>
                : ordered.length === 0 ? <p className={css.empty}>
                  {companion ? 'Aún no hay misiones de Fénix.' : 'Aún no hay tareas. Puedes crear una aquí o pedirle a Kira que programe alguna por ti.'}
                </p>
                  : visible.length === 0 ? <p className={css.empty}>No hay tareas que coincidan con el filtro.</p>
                    : (companion ? [
                      { name: 'Misiones registradas', items: visible.filter(isMission) },
                      { name: 'Exploración y control', items: visible.filter(task => !isResident(task) && !isMission(task)) },
                      { name: 'Supervisión del sistema', items: visible.filter(isResident) },
                    ] : [{ name: '', items: visible }]).filter(group => group.items.length > 0).map(group =>
                      <section key={group.name} className={css.taskGroup}>
                        {group.name !== '' && <h4>{group.name}</h4>}
                        <ul className={css.list} data-initiative-grid={group.items.every(task => task.initiative === true)}>
                          {group.items.map((task) => {
                            const latest = task.recentHistory[task.recentHistory.length - 1]
                            return <li key={task.id} className={css.task}>
                              <div className={css.taskTop}>
                                <strong>{task.title}{task.executionPolicy === 'companion-local' ? ' · Fénix local' : task.executionPolicy === 'companion-resident' ? ' · Residente' : ''}</strong>
                                <span className={css.status} data-status={task.status}>{LABELS[task.status]}</span>
                              </div>
                              <div className={css.meta}>
                                <span>{task.discovery ? 'Exploración autorizada por ti' : task.createdBy === 'user' ? 'Creada por ti'
                                  : task.createdBy === 'harness' ? 'Creada por Kira' : 'Sistema'}</span>
                                {task.discovery && task.nextExperiment !== undefined
                                  && <span className={css.discoveryBadge}>Objetivos elegidos por Fénix</span>}
                                <span>{recurrenceLabel(task.recurrence)}</span>
                                <span>{task.delivery === 'work' ? 'Trabajo' : task.delivery === 'chat' ? 'Chat' : 'Correo'}</span>
                              </div>
                              <p className={css.next}>{(task.initiative || isResident(task)) && task.status === 'paused' ? 'Sin ejecución hasta reanudar'
                                : (task.initiative || isResident(task)) && (task.status === 'cancelled' || task.status === 'completed') ? 'Sin próximas ejecuciones'
                                  : (task.initiative || isResident(task)) && task.status === 'failed' ? 'Sin ejecución programada; revisa el bloqueo'
                                    : `Próxima ejecución: ${dateLabel(task.nextRunAt)}`}</p>
                              {task.initiative && <div className={css.experiment} data-state={task.nextExperiment?.state ?? 'none'}>
                                <div className={css.experimentTop}>
                                  <span>{task.nextExperiment?.state === 'pending' ? 'Pendiente de prueba'
                                    : task.nextExperiment?.state === 'observed' ? 'Experimento observado'
                                      : task.nextExperiment?.state === 'blocked' ? 'Prueba bloqueada'
                                        : task.discovery && task.experimentUnknown === true ? 'Estado de misión no confirmado'
                                          : task.discovery ? 'Aún no ha elegido una misión' : 'Sin próxima prueba registrada'}</span>
                                  {task.nextExperiment && <span>{task.nextExperiment.attempts} de 3 intentos</span>}
                                </div>
                                {task.nextExperiment && <strong>{task.nextExperiment.title}</strong>}
                                {task.nextExperiment?.state === 'pending' && <p>{task.nextExperiment.next}</p>}
                                {task.nextExperiment?.state === 'observed' && <p>Observación registrada; no confirma una mejora instalada.</p>}
                              </div>}
                              {task.executionPolicy === 'companion-resident' && latest?.residentObservation ? <div className={css.residentObservation} data-state={latest.residentObservation.inventoryState}>
                                <div className={css.residentHeader}>
                                  <strong>{latest.residentObservation.title}</strong>
                                  <time dateTime={latest.finishedAt}>Última revisión: {dateLabel(latest.finishedAt)}</time>
                                </div>
                                <div className={css.residentMetrics}>
                                  <span><b>{latest.residentObservation.tools}</b>Herramientas</span>
                                  <span><b>{latest.residentObservation.capabilities}</b>Capacidades</span>
                                </div>
                                <p>{latest.residentObservation.detail}</p>
                              </div> : latest && <p className={css.history} title={latest.summary ?? latest.error ?? ''}>
                                {isResident(task) ? residentHistoryLabel(latest) : 'Último resultado: ' + (latest.summary ?? latest.error ?? latest.status)}
                              </p>}
                              <div className={css.actions}>
                                {task.editable && <button type="button" disabled={busy || actingId !== null} onClick={() => { startEdit(task) }}>Editar</button>}
                                {task.editable && task.status === 'scheduled' && <button type="button" disabled={actingId !== null} onClick={() => {
                                  if (window.confirm('Ejecutar la próxima ocurrencia ahora y recalcular la recurrencia desde este momento?')) void changeStatus(task.id, 'run-now')
                                }}>Ejecutar ahora</button>}
                                {(task.status === 'scheduled' || task.status === 'running')
                          && <button type="button" disabled={actingId !== null}
                            onClick={() => { void changeStatus(task.id, 'pause') }}>Pausar</button>}
                                {(task.status === 'paused' || task.status === 'failed')
                          && <button type="button" disabled={actingId !== null}
                            onClick={() => { void changeStatus(task.id, 'resume') }}>Reanudar</button>}
                                {task.status !== 'cancelled' && task.status !== 'completed'
                          && <button type="button" disabled={actingId !== null}
                            onClick={() => { void changeStatus(task.id, 'cancel') }}>Cancelar</button>}
                              </div>
                            </li>
                          })}
                        </ul>
                      </section>)}
          </div>}
        </div>
      </section>
    </div>
  )
}
