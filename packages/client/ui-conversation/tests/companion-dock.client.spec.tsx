// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { CompanionDock } from '../src/client/skeleton/CompanionDock.tsx'
afterEach(cleanup)
describe('Finix output', () => {
  it('opens without reserving a layout row or task menu', () => {
    const toggle = vi.fn()
    const view = render(<CompanionDock open={false} onToggle={toggle} />)
    expect(view.queryByLabelText('Salida de Finix')).toBeNull()
    fireEvent.click(view.getByRole('button', { name: 'Abrir Finix' }))
    expect(toggle).toHaveBeenCalledOnce()
  })
  it('anchors the output outside the composer and uses the spare gutter', () => {
    const root = readFileSync(resolve(process.cwd(), 'packages/client/ui-conversation/src/client/skeleton/ConversationRoot.tsx'), 'utf8')
    const styles = readFileSync(resolve(process.cwd(), 'packages/client/ui-conversation/src/client/skeleton/CompanionDock.module.css'), 'utf8')
    expect(root.indexOf('<CompanionDock')).toBeGreaterThan(root.indexOf('{composerSeat}'))
    expect(styles).toContain('min-width: 1760px')
    expect(styles).toContain('flex-basis: clamp(260px, 28cqw, 340px)')
    expect(root).toContain("renderSlot('conversation.side.activity', {})")
    expect(styles).toContain('overscroll-behavior: contain')
  })
  it('retains the same live team element when Finix opens', () => {
    const team = <div data-kira-teams=""><button type="button">Agente activo</button></div>
    const view = render(<CompanionDock open={false} onToggle={vi.fn()} team={team} />)
    const agent = view.getByRole('button', { name: 'Agente activo' })
    expect(agent.closest('[data-shared-kira-seat]')).not.toBeNull()
    view.rerender(<CompanionDock open onToggle={vi.fn()} team={team} />)
    expect(view.getByRole('button', { name: 'Agente activo' })).toBe(agent)
    expect(view.getByLabelText('Salida de Finix').closest('[data-finix-dock]')).toBe(agent.closest('[data-finix-dock]'))
  })
  it('reads actual output and shows the shared-input instruction', async () => {
    const loadOutput = vi.fn(async () => [{ id:'1',title:'Hola',status:'completed',recentHistory:[{ status:'completed',summary:'Hola, soy Finix' }] }])
    const view = render(<CompanionDock open onToggle={vi.fn()} loadOutput={loadOutput} />)
    await waitFor(() => { expect(view.getByText('Hola, soy Finix')).toBeTruthy() })
    expect(view.getByText(/Selecciona un espacio y una conversación/)).toBeTruthy()
    expect(view.queryByText('Delegar y administrar tareas')).toBeNull()
  })
})

it('shows a dismissible speech bubble for a material initiative only when minimized', async () => {
  const loadOutput = vi.fn(async () => [{ id:'r',title:'Monitor',status:'scheduled',resident:true,initiative:'Detecté 3 tareas fallidas.',recentHistory:[] }])
  const view = render(<CompanionDock open={false} onToggle={vi.fn()} loadOutput={loadOutput} />)
  await waitFor(() => { expect(view.getByText('Detecté 3 tareas fallidas.')).toBeTruthy() })
  fireEvent.click(view.getByRole('button', { name: 'Descartar aviso de Finix' }))
  expect(view.queryByText('Detecté 3 tareas fallidas.')).toBeNull()
})

it('clears the conversation locally without removing the durable mission and shows a new result', async () => {
  window.localStorage.removeItem('phoenix.finix.feed-cleared.v1')
  let revision = '2026-11-29T12:00:00Z'
  let summary = 'Hallazgo anterior'
  const loadOutput = vi.fn(async () => [{ id:'mission-1',title:'Mejorar PHOENIX',status:'scheduled',recurring:true,revision,recentHistory:[{ status:'completed',summary }] }])
  const view = render(<CompanionDock open onToggle={vi.fn()} loadOutput={loadOutput} />)
  await waitFor(() => { expect(view.getByText('Hallazgo anterior')).toBeTruthy() })
  fireEvent.click(view.getByRole('button', { name:'Limpiar conversación de Finix' }))
  expect(view.queryByText('Hallazgo anterior')).toBeNull()
  expect(view.queryByText('Completado')).toBeNull()
  view.unmount()
  revision = '2026-11-29T13:00:00Z'; summary = 'Nuevo hallazgo'
  const next = render(<CompanionDock open onToggle={vi.fn()} loadOutput={loadOutput} />)
  await waitFor(() => { expect(next.getByText('Nuevo hallazgo')).toBeTruthy() })
  window.localStorage.removeItem('phoenix.finix.feed-cleared.v1')
})

it('sends a direct message once, then refreshes the shared output', async () => {
  const submitMessage = vi.fn(async (_text: string, _signal: AbortSignal) => {})
  const loadOutput = vi.fn(async () => [])
  const view = render(<CompanionDock open onToggle={vi.fn()} composerSession="session-a" submitMessage={submitMessage} loadOutput={loadOutput} />)
  const input = view.getByRole('textbox', { name: 'Mensaje para Finix' }) as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: '  misión: revisar sistema  ' } })
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
  expect(submitMessage).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Enter' })
  fireEvent.click(view.getByRole('button', { name: 'Enviar a Finix' }))
  await waitFor(() => { expect(input.value).toBe('') })
  expect(submitMessage).toHaveBeenCalledTimes(1)
  expect(submitMessage).toHaveBeenCalledWith('misión: revisar sistema', expect.any(AbortSignal))
  await waitFor(() => { expect(loadOutput.mock.calls.length).toBeGreaterThan(1) })
})

it('preserves an unsent draft on failure and isolates drafts by session', async () => {
  const submitMessage = vi.fn(async () => { throw new Error('Host desconectado') })
  const toggle = vi.fn()
  const view = render(<CompanionDock open onToggle={toggle} composerSession="session-a" submitMessage={submitMessage} />)
  const input = view.getByRole('textbox', { name: 'Mensaje para Finix' }) as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: 'Conservar mensaje' } })
  fireEvent.click(view.getByRole('button', { name: 'Enviar a Finix' }))
  await waitFor(() => { expect(view.getByRole('alert').textContent).toContain('Host desconectado') })
  expect(input.value).toBe('Conservar mensaje')
  view.rerender(<CompanionDock open onToggle={toggle} composerSession="session-b" submitMessage={submitMessage} />)
  expect(input.value).toBe('')
  view.rerender(<CompanionDock open={false} onToggle={toggle} composerSession="session-a" submitMessage={submitMessage} />)
  view.rerender(<CompanionDock open onToggle={toggle} composerSession="session-a" submitMessage={submitMessage} />)
  expect((view.getByRole('textbox', { name: 'Mensaje para Finix' }) as HTMLTextAreaElement).value).toBe('Conservar mensaje')
})

it('surfaces a failed resident task without waiting for an initiative summary', async () => {
  const loadOutput = async () => [{ id: 'r', title: 'Monitor', status: 'failed', resident: true, recentHistory: [] }]
  const view = render(<CompanionDock open={false} onToggle={vi.fn()} loadOutput={loadOutput} />)
  await waitFor(() => { expect(view.getByText('Necesita atención · Monitor')).toBeTruthy() })
})

it('prepares a scoped question without sending or replacing a draft', () => {
  const submitMessage = vi.fn(async () => {})
  const view = render(<CompanionDock open onToggle={vi.fn()} composerSession="session-a" submitMessage={submitMessage} />)
  fireEvent.click(view.getByRole('button', { name: 'Pendientes' }))
  const field = view.getByRole('textbox', { name: 'Mensaje para Finix' }) as HTMLTextAreaElement
  expect(field.value).toContain('No las modifiques')
  expect(document.activeElement).toBe(field)
  expect(view.queryByRole('group', { name: 'Consultas rápidas' })).toBeNull()
  expect(submitMessage).not.toHaveBeenCalled()
})

it('silences and re-enables initiative bubbles without clearing activity', async () => {
  const loadOutput = async () => [{ id: 'r', title: 'Monitor', status: 'failed', resident: true, recentHistory: [] }]
  const props = { loadOutput, onToggle: vi.fn() }
  const view = render(<CompanionDock open={false} {...props} />)
  await waitFor(() => { expect(view.getByText('Necesita atención · Monitor')).toBeTruthy() })
  view.rerender(<CompanionDock open {...props} />)
  fireEvent.click(view.getByRole('button', { name: 'Silenciar avisos 1 h' }))
  view.rerender(<CompanionDock open={false} {...props} />)
  expect(view.queryByText('Necesita atención · Monitor')).toBeNull()
  view.rerender(<CompanionDock open {...props} />)
  fireEvent.click(view.getByRole('button', { name: 'Reactivar avisos' }))
  const next = async () => [{ id: 'new', title: 'Informe', status: 'failed', resident: true, recentHistory: [] }]
  view.rerender(<CompanionDock open={false} {...props} loadOutput={next} />)
  await waitFor(() => { expect(view.getByText('Necesita atención · Informe')).toBeTruthy() })
  expect(view.queryByText('Necesita atención · Monitor')).toBeNull()
})
it('opens the mission center directly without submitting a chat or creating a mission', () => {
  const submitMessage = vi.fn(async () => {})
  const opened = vi.fn()
  window.addEventListener('phoenix:open-task-center', opened)
  try {
    const view = render(<CompanionDock open onToggle={vi.fn()} composerSession="session-a" submitMessage={submitMessage} />)
    fireEvent.click(view.getByRole('button', { name: 'Ver misiones de Fénix' }))
    expect(opened).toHaveBeenCalledOnce()
    expect((opened.mock.calls[0]?.[0] as CustomEvent).detail).toBe('companion')
    expect(submitMessage).not.toHaveBeenCalled()
  } finally { window.removeEventListener('phoenix:open-task-center', opened) }
})
