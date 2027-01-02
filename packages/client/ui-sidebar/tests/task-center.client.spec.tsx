// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TaskCenter, type TaskCenterConnection } from '../src/client/TaskCenter.tsx'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const scheduled = {
  id: 'task-123', title: 'Weekly class review', status: 'scheduled',
  nextRunAt: '2026-12-02T15:00:00.000Z', createdBy: 'user', delivery: 'work',
  recurrence: { kind: 'calendar', unit: 'week', every: 1, timezone: 'America/Santo_Domingo' },
  recentHistory: [],
}

describe('Scheduled Tasks Center', () => {
  it('creates durable tasks through the authenticated Phoenix endpoint', async () => {
    const calls: { endpoint: string; payload: unknown }[] = []
    const connection: TaskCenterConnection = {
      rpc: {
        async call(_channel, endpoint, payload) {
          calls.push({ endpoint, payload })
          return { ok: true, value: endpoint === 'list' ? [] : scheduled }
        },
      },
    }
    render(<TaskCenter connection={connection} onClose={vi.fn()} />)
    await screen.findByText('Aún no hay tareas. Puedes crear una aquí o pedirle a Kira que programe alguna por ti.')
    fireEvent.click(screen.getByRole('button', { name: '＋ Nueva tarea' }))
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Leer estudios' } })
    fireEvent.change(screen.getByLabelText('Qué debe hacer Kira'), { target: { value: 'Buscar evidencia nueva' } })
    fireEvent.change(screen.getByLabelText('Repetición'), { target: { value: 'weekly' } })
    fireEvent.click(screen.getByRole('button', { name: 'Crear tarea' }))
    await waitFor(() => {
      expect(calls.some(call => call.endpoint === 'create')).toBe(true)
    })
    const request = calls.find(call => call.endpoint === 'create')?.payload as Record<string, unknown>
    expect(request.title).toBe('Leer estudios')
    expect(request.delivery).toBe('work')
    expect(request.recurrence).toMatchObject({ kind: 'calendar', unit: 'week', every: 1 })
    expect(typeof request.runAt).toBe('string')
  })

  it('lists visible tasks and pauses them using their real task id', async () => {
    const endpoints: string[] = []
    const connection: TaskCenterConnection = {
      rpc: {
        async call(_channel, endpoint, payload) {
          endpoints.push(endpoint)
          if (endpoint === 'list') return { ok: true, value: [scheduled] }
          expect(payload).toEqual({ id: scheduled.id })
          return { ok: true, value: { ...scheduled, status: 'paused' } }
        },
      },
    }
    render(<TaskCenter connection={connection} onClose={vi.fn()} />)
    await screen.findByText('Weekly class review')
    expect(screen.getByText('Cada semana')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Pausar' }))
    await waitFor(() => {
      expect(endpoints).toContain('pause')
    })
  })

  it('shows stored execution history and filters tasks without creating anything', async () => {
    const call = vi.fn().mockResolvedValue({ ok: true, value: [{ ...scheduled, recentHistory: [
      { status: 'completed', summary: 'Verified report', finishedAt: '2026-12-02T13:00:00.000Z' },
    ] }] })
    render(<TaskCenter connection={{ rpc: { call } }} onClose={vi.fn()} />)
    await screen.findByText('Weekly class review')
    fireEvent.change(screen.getByLabelText('Buscar tareas'), { target: { value: 'not found' } })
    expect(screen.getByText('No hay tareas que coincidan con el filtro.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Historial' }))
    expect(screen.getByText('Verified report')).toBeTruthy()
    expect(call.mock.calls.every(args => args[1] === 'list')).toBe(true)
  })

  it('closes by Escape, and reports a missing scheduler instead of simulating success', async () => {
    const close = vi.fn()
    render(<TaskCenter connection={undefined} onClose={close} />)
    await screen.findByRole('alert')
    expect(screen.getByText('La conexión del programador no está disponible')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(close).toHaveBeenCalledOnce()
  })
  it('edits native reminders as literal text and never offers a backlog burst',async()=>{
    const reminder={ ...scheduled,title:'Recordatorio: Llevar informe',delivery:'chat',nativeReminder:true,
      editable:true,instruction:'Llevar informe',catchUp:'latest' }
    const calls: { endpoint:string;payload:unknown }[]=[]
    const connection:TaskCenterConnection={ rpc:{ async call(_channel,endpoint,payload){
      calls.push({ endpoint,payload })
      return { ok:true,value:endpoint==='list'?[reminder]:reminder }
    } } }
    render(<TaskCenter connection={connection} onClose={vi.fn()}/>)
    await screen.findByText(reminder.title)
    fireEvent.click(screen.getByRole('button',{ name:'Editar' }))
    const input=screen.getByLabelText('Texto del recordatorio')
    expect(input).toHaveProperty('value','Llevar informe')
    expect(screen.queryByRole('option',{ name:'Recuperar todas (por lotes)' })).toBeNull()
    fireEvent.change(input,{ target:{ value:'Llevar informe revisado' } })
    fireEvent.click(screen.getByRole('button',{ name:'Guardar cambios' }))
    await waitFor(()=>{expect(calls.find(call=>call.endpoint==='update')?.payload).toMatchObject({
      id:reminder.id,instruction:'Llevar informe revisado',catchUp:'latest' })})
  })

})


it('presents a clear next experiment in the same task card without permitting a scope edit', async () => {
  const goal = { ...scheduled, title: 'Evolución', executionPolicy: 'companion-local', initiative: true, editable: true,
    instruction: 'Do not render this raw instruction', nextExperiment: { title: 'Comparar inventario sintético',
      next: 'Comprobar la siguiente observación local.', state: 'pending', attempts: 1 } }
  const call = vi.fn().mockResolvedValue({ ok: true, value: [goal] })
  render(<TaskCenter connection={{ rpc: { call } }} onClose={vi.fn()} companion />)
  await screen.findByText('Comparar inventario sintético')
  expect(screen.getByText('Comprobar la siguiente observación local.')).toBeTruthy()
  expect(screen.getByText('Pendiente de prueba')).toBeTruthy()
  expect(screen.getByText('1 de 3 intentos')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Editar' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Ejecutar ahora' })).toBeNull()
  expect(screen.queryByText('Do not render this raw instruction')).toBeNull()
  expect(screen.getByRole('button', { name: 'Pausar' })).toBeTruthy()
  expect(call.mock.calls.every(args => args[1] === 'list')).toBe(true)
})

it('labels paused work correctly and ignores malformed experiment metadata without hiding other tasks', async () => {
  const paused = { ...scheduled, id: 'qa-paused', title: 'Pausada QA', status: 'paused', initiative: true,
    nextExperiment: { title: 'Pending synthetic check', next: 'Check the next synthetic fixture.', state: 'pending', attempts: 2 } }
  const malformed = { ...scheduled, id: 'qa-invalid', title: 'Otros datos QA', initiative: true,
    nextExperiment: { title: 'Invalid experiment', next: 'Untrusted attempt', state: 'observed', attempts: 9999 } }
  const call = vi.fn().mockResolvedValue({ ok: true, value: [paused, malformed] })
  render(<TaskCenter connection={{ rpc: { call } }} onClose={vi.fn()} companion />)
  await screen.findByText('Pending synthetic check')
  expect(screen.getByText('Sin ejecución hasta reanudar')).toBeTruthy()
  expect(screen.getByText('Otros datos QA')).toBeTruthy()
  expect(screen.queryByText('Invalid experiment')).toBeNull()
  expect(screen.getByRole('button', { name: 'Reanudar' })).toBeTruthy()
  expect(call.mock.calls.every(args => args[1] === 'list')).toBe(true)
})


it('distinguishes a recorded observation from a blocked task and never presents either as installed', async () => {
  const observed = { ...scheduled, id: 'qa-observed', title: 'Observación QA', initiative: true,
    nextExperiment: { title: 'Inventory observed', next: 'Previous check synthetic fixture.', state: 'observed', attempts: 1 } }
  const blocked = { ...scheduled, id: 'qa-blocked', title: 'Bloqueo QA', initiative: true, status: 'failed',
    nextExperiment: { title: 'Inventory blocked', next: 'Previous check synthetic fixture.', state: 'blocked', attempts: 3 } }
  const call = vi.fn().mockResolvedValue({ ok: true, value: [observed, blocked] })
  render(<TaskCenter connection={{ rpc: { call } }} onClose={vi.fn()} companion />)
  await screen.findByText('Inventory observed')
  expect(screen.getByText('Experimento observado')).toBeTruthy()
  expect(screen.getByText('Observación registrada; no confirma una mejora instalada.')).toBeTruthy()
  expect(screen.getByText('Prueba bloqueada')).toBeTruthy()
  expect(screen.getByText('Sin ejecución programada; revisa el bloqueo')).toBeTruthy()
  expect(screen.queryByText('Previous check synthetic fixture.')).toBeNull()
  expect(call.mock.calls.every(args => args[1] === 'list')).toBe(true)
})

it('renders a resident observation in cards and history without raw JSON', async () => {
  const summary = JSON.stringify({ identity: 'finix', tools: 253, capabilities: 406, degraded: 0, failed: 0,
    repeated: 0, due: 0, running: 0, memory: 'normal', next: 'verify',
    inventory: { state: 'reduced', baselineTools: 802, baselineCapabilities: 955, consecutive: 2,
      since: '2027-01-01T05:24:43.133Z', review: true }, unexpectedPrivateField: 'DO_NOT_RENDER' })
  const resident = { ...scheduled, id: 'resident-qa', createdBy: 'system', title: 'Finix vigilancia residente',
    executionPolicy: 'companion-resident', recurrence: { kind: 'interval', everyMs: 1800000 },
    recentHistory: [{ status: 'completed', finishedAt: '2027-01-01T05:54:48.375Z', summary }] }
  const call = vi.fn().mockResolvedValue({ ok: true, value: [resident] })
  render(<TaskCenter connection={{ rpc: { call } }} onClose={vi.fn()} />)
  await screen.findByText(/Finix vigilancia residente/)
  expect(screen.getByText(/Inventario reducido/)).toBeTruthy()
  expect(screen.queryByText(/DO_NOT_RENDER/)).toBeNull()
  expect(screen.queryByText(/"identity":/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Historial' }))
  expect(screen.getByText(/herramientas.*802.*253/i)).toBeTruthy()
  expect(screen.queryByText(/DO_NOT_RENDER/)).toBeNull()
})


it('does not treat arbitrary history fields of an ordinary task as a resident card', async () => {
  const history = [{ status: 'completed', finishedAt: '2027-01-01T05:54:48.375Z', summary: 'Resultado normal',
    residentObservation: { title: 'FAKE RESIDENT', tools: 999, capabilities: 999, detail: 'UNVERIFIED' } }]
  const call = vi.fn().mockResolvedValue({ ok: true, value: [{ ...scheduled, recentHistory: history }] })
  render(<TaskCenter connection={{ rpc: { call } }} onClose={vi.fn()} />)
  await screen.findByText('Weekly class review')
  expect(screen.queryByText('FAKE RESIDENT')).toBeNull()
  expect(screen.getByText(/Resultado normal/)).toBeTruthy()
})
it('distinguishes model-selected missions from owner-assigned objectives', async () => {
  const discovery = { ...scheduled, id: 'qa-discovery', title: 'Fénix · exploración autónoma',
    executionPolicy: 'companion-local', initiative: true, discovery: true,
    nextExperiment: { title: 'Optimizar pruebas de inventario', next: 'Comparar tres casos sintéticos distintos.', state: 'pending', attempts: 0 } }
  const ordinary = { ...scheduled, id: 'qa-fixed', title: 'Misión del usuario', executionPolicy: 'companion-local', initiative: true }
  const call = vi.fn().mockResolvedValue({ ok: true, value: [discovery, ordinary] })
  render(<TaskCenter connection={{ rpc: { call } }} onClose={vi.fn()} companion />)
  await screen.findByText('Optimizar pruebas de inventario')
  expect(screen.getByText('Objetivos elegidos por Fénix')).toBeTruthy()
  expect(screen.getByText('Exploración autorizada por ti')).toBeTruthy()
  expect(screen.getByText('Creada por ti')).toBeTruthy()
  expect(call.mock.calls.every(args => args[1] === 'list')).toBe(true)
})
it('presents a focused Fénix missions workspace and does not preconfigure goals when exploring', async () => {
  const kira = { ...scheduled, id: 'kira-ordinary', title: 'Tarea de Kira' }
  const resident = { ...scheduled, id: 'finix-resident', title: 'Observación residente', createdBy: 'system',
    executionPolicy: 'companion-resident', recurrence: { kind: 'interval', everyMs: 1800000 } }
  const call = vi.fn().mockResolvedValue({ ok: true, value: [kira, resident] })
  const view = render(<TaskCenter connection={{ rpc: { call } }} onClose={vi.fn()} companion />)
  await screen.findByText('Observación residente · Residente')
  expect(screen.queryByText('Tarea de Kira')).toBeNull()
  expect(screen.getByText('Supervisión, exploración y resultados comprobables')).toBeTruthy()
  expect((view.container.querySelector('[data-companion="true"]') as HTMLElement).style.insetInlineStart).toBe('0px')
  fireEvent.click(screen.getByRole('button', { name: 'Explorar' }))
  expect(screen.getByText('Exploración por iniciativa propia')).toBeTruthy()
  expect(screen.queryByText('Vigilar precios y ofertas')).toBeNull()
  expect(call.mock.calls.every(args => args[1] === 'list')).toBe(true)
})

const supervisorReceipt = JSON.stringify({ identity: 'finix', tools: 802, capabilities: 955, degraded: 0,
  failed: 0, repeated: 0, due: 0, running: 0, memory: 'normal', next: 'observe' })
const supervisorTask = { ...scheduled, id: 'supervisor', title: 'Finix vigilancia residente', createdBy: 'system',
  executionPolicy: 'companion-resident', recurrence: { kind: 'interval', everyMs: 1800000 },
  recentHistory: [{ status: 'completed', summary: supervisorReceipt, finishedAt: '2027-01-01T05:54:48.375Z' }] }
const discoveryTask = { ...scheduled, id: 'discovery', title: 'Exploración de Fénix', executionPolicy: 'companion-local',
  initiative: true, discovery: true }

it('separates observation-only supervision from unactivated discovery and real missions', async () => {
  const call = vi.fn().mockResolvedValue({ ok: true, value: [supervisorTask] })
  const close = vi.fn()
  render(<TaskCenter connection={{ rpc: { call } }} onClose={close} companion />)
  await screen.findByText('Supervisor programado')
  expect(screen.getByText('Exploración no activada')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Misiones (0)' })).toBeTruthy()
  expect(screen.getByText('0 activas · 0 en total')).toBeTruthy()
  expect(screen.getByText(/No hay una misión propuesta/)).toBeTruthy()
  expect(screen.queryByText(/Próxima iniciativa propuesta/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Explorar autonomía' }))
  expect(screen.getByRole('button', { name: 'Volver al chat para activar' })).toBeTruthy()
  expect(close).not.toHaveBeenCalled()
  expect(call.mock.calls.every(args => args[1] === 'list')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Historial' }))
  expect(screen.getByText('Supervisión, no ejecutó una misión')).toBeTruthy()
})

it.each([
  ['scheduled', 'Exploración activa'],
  ['paused', 'Exploración pausada'],
  ['failed', 'Exploración bloqueada'],
] as const)('reports exploration state %s without counting its unchosen mission', async (status, label) => {
  const call = vi.fn().mockResolvedValue({ ok: true, value: [{ ...discoveryTask, status }, supervisorTask] })
  render(<TaskCenter connection={{ rpc: { call } }} onClose={vi.fn()} companion />)
  await screen.findByText(label)
  expect(screen.getByRole('button', { name: 'Misiones (0)' })).toBeTruthy()
  expect(screen.getByText('Aún no ha elegido una misión')).toBeTruthy()
  expect(screen.queryByText('Objetivos elegidos por Fénix')).toBeNull()
})

it('counts a real owner mission and selected autonomous experiment, not the supervisor', async () => {
  const call = vi.fn().mockResolvedValue({ ok: true, value: [supervisorTask,
    { ...scheduled, title: 'Tarea delegada', executionPolicy: 'companion-local' },
    { ...discoveryTask, nextExperiment: { title: 'Prueba de inventario', next: 'Comparar fixtures del inventario.', state: 'pending', attempts: 0 } }] })
  render(<TaskCenter connection={{ rpc: { call } }} onClose={vi.fn()} companion />)
  await screen.findByText('2 activas · 2 en total')
  expect(screen.getByRole('button', { name: 'Misiones (2)' })).toBeTruthy()
})

it('never interprets a failed or invalid supervisor history as completed work', async () => {
  const call = vi.fn().mockResolvedValue({ ok: true, value: [{ ...supervisorTask, status: 'failed', recentHistory: [
    { status: 'completed', summary: '{INVALID_JSON}', finishedAt: '2027-01-01T05:00:00.000Z' },
    { status: 'failed', summary: supervisorReceipt, error: 'private error', finishedAt: '2027-01-01T05:54:48.375Z' },
  ] }] })
  render(<TaskCenter connection={{ rpc: { call } }} onClose={vi.fn()} companion />)
  await screen.findByText('Supervisor fallido')
  fireEvent.click(screen.getByRole('button', { name: 'Historial' }))
  expect(screen.getByText('Supervisión fallida')).toBeTruthy()
  expect(screen.getByText('Supervisión sin resultado verificable')).toBeTruthy()
  expect(screen.queryByText(/private error|INVALID_JSON|no ejecutó una misión/)).toBeNull()
})

it('shows unknown states and never offers activation on an unverified ledger', async () => {
  const call = vi.fn().mockResolvedValue({ ok: false, error: { message: 'Connection error' } })
  render(<TaskCenter connection={{ rpc: { call } }} onClose={vi.fn()} companion />)
  await screen.findByRole('alert')
  expect(screen.getByText('Supervisor no confirmado')).toBeTruthy()
  expect(screen.getByText('Exploración no confirmada')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Explorar autonomía' })).toBeNull()
})

it.each([['running', 'Supervisor en ejecución'], ['paused', 'Supervisor pausado']] as const)('keeps supervisor %s separate from mission counts', async (status, label) => {
  const call = vi.fn().mockResolvedValue({ ok: true, value: [{ ...supervisorTask, status }] })
  render(<TaskCenter connection={{ rpc: { call } }} onClose={vi.fn()} companion />)
  await screen.findByText(label)
  expect(screen.getByRole('button', { name: 'Misiones (0)' })).toBeTruthy()
})

it('does not infer an objective from invalid metadata or activate duplicate discovery runners', async () => {
  const broken = { ...discoveryTask, nextExperiment: { title: 'Fake', next: 'Invalid', state: 'pending', attempts: 99 } }
  const call = vi.fn().mockResolvedValue({ ok: true, value: [broken, supervisorTask] })
  render(<TaskCenter connection={{ rpc: { call } }} onClose={vi.fn()} companion />)
  await screen.findByText('Exploración no confirmada')
  expect(screen.getByText('Estado de misión no confirmado')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Explorar autonomía' })).toBeNull()
  expect(screen.queryByText('Objetivos elegidos por Fénix')).toBeNull()
  call.mockResolvedValue({ ok: true, value: [discoveryTask, { ...discoveryTask, id: 'duplicate', status: 'running' }] })
  fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }))
  await waitFor(() => { expect(screen.queryByText('Estado de misión no confirmado')).toBeNull() })
  expect(screen.getByText('Exploración no confirmada')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Explorar autonomía' })).toBeNull()
})

it('keeps a recorded discovery observation in history without treating it as an active mission', async () => {
  const call = vi.fn().mockResolvedValue({ ok: true, value: [supervisorTask,
    { ...discoveryTask, nextExperiment: { title: 'Prueba observada', next: 'Comparar fixtures del inventario.', state: 'observed', attempts: 1 } }] })
  render(<TaskCenter connection={{ rpc: { call } }} onClose={vi.fn()} companion />)
  await screen.findByText('Exploración activa')
  expect(screen.getByRole('button', { name: 'Misiones (1)' })).toBeTruthy()
  expect(screen.getByText('0 activas · 1 en total')).toBeTruthy()
  expect(screen.getByText('Experimento observado')).toBeTruthy()
})
