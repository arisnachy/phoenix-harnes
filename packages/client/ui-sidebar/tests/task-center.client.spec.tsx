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
