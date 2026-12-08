// @vitest-environment jsdom
import { useState } from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { loadFinixOutput, parseFinixOutput, type FinixOutput } from '../src/client/input/finix-channel.ts'
import { CompanionDock } from '../src/client/skeleton/CompanionDock.tsx'
import { configureVoiceAssistantRemote } from '../src/client/voice.ts'
afterEach(cleanup)
describe('Finix output', () => {
  it('opens without reserving a layout row or task menu', () => {
    const toggle = vi.fn()
    const view = render(<CompanionDock open={false} onToggle={toggle} />)
    expect(view.queryByLabelText('Salida de Finix')).toBeNull()
    fireEvent.click(view.getByRole('button', { name: 'Abrir Finix' }))
    expect(toggle).toHaveBeenCalledOnce()
  })
  it('can enter and close Finix with the keyboard without losing its draft or focus', () => {
    function Harness() {
      const [open, setOpen] = useState(false)
      return <CompanionDock open={open} onToggle={() => { setOpen(value => !value) }}
        composerSession="keyboard-session" submitMessage={vi.fn(async () => {})} />
    }
    const view = render(<Harness />)
    const launcher = view.getByRole('button', { name: 'Abrir Finix' })
    launcher.focus()
    fireEvent.click(launcher)
    expect(document.activeElement).toBe(view.getByRole('button', { name: 'Cerrar salida de Finix' }))
    const input = view.getByRole('textbox', { name: 'Mensaje para Finix' }) as HTMLTextAreaElement
    input.focus()
    fireEvent.change(input, { target: { value: 'Mi borrador' } })
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
    expect(view.getByRole('region', { name: 'Salida de Finix' })).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(view.queryByRole('region', { name: 'Salida de Finix' })).toBeNull()
    expect(document.activeElement).toBe(launcher)
    fireEvent.click(launcher)
    expect((view.getByRole('textbox', { name: 'Mensaje para Finix' }) as HTMLTextAreaElement).value).toBe('Mi borrador')
  })

  it('does not steal focus from the main composer when Finix opens programmatically', () => {
    const toggle = vi.fn()
    const view = render(<><input aria-label="Compositor principal" /><CompanionDock open={false} onToggle={toggle} /></>)
    const composer = view.getByRole('textbox', { name: 'Compositor principal' })
    composer.focus()
    view.rerender(<><input aria-label="Compositor principal" /><CompanionDock open onToggle={toggle} /></>)
    expect(document.activeElement).toBe(composer)
    fireEvent.keyDown(composer, { key: 'Escape' })
    expect(toggle).not.toHaveBeenCalled()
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
  it('distinguishes a queued request from one that completed without text', async () => {
    const loadOutput = vi.fn(async () => [
      { id: 'queued', title: 'Solicitud en cola', status: 'scheduled', recentHistory: [] },
      { id: 'done', title: 'Solicitud sin texto', status: 'completed', recentHistory: [] },
    ])
    const view = render(<CompanionDock open onToggle={vi.fn()} loadOutput={loadOutput} />)
    const queued = (await view.findByText('Solicitud en cola')).closest('article')
    const done = view.getByText('Solicitud sin texto').closest('article')
    expect(queued?.textContent).toContain('En espera de ejecución')
    expect(done?.textContent).toContain('Completado')
    expect(done?.textContent).not.toContain('En espera de ejecución')
  })
  it('labels the next run separately from a recurring mission’s previous result', async () => {
    const loadOutput = vi.fn(async () => [{
      id: 'weekly', title: 'Revisión semanal', status: 'scheduled', recurring: true,
      nextRunAt: '2026-12-12T16:30:00.000Z',
      recentHistory: [{ status: 'completed', summary: 'Resultado anterior' }],
    }])
    const view = render(<CompanionDock open onToggle={vi.fn()} loadOutput={loadOutput} />)
    expect(await view.findByText('Resultado anterior')).toBeTruthy()
    expect(view.getByText('Próxima ejecución pendiente')).toBeTruthy()
    expect(view.getByText('Resultado anterior').closest('article')?.querySelector('time')?.getAttribute('datetime')).toBe('2026-12-12T16:30:00.000Z')
    const unavailable = vi.fn(async () => { throw new Error('Host desconectado') })
    view.rerender(<CompanionDock open onToggle={vi.fn()} loadOutput={unavailable} />)
    expect(await view.findByText('Estado anterior · sin conexión actual')).toBeTruthy()
    expect(view.getByText('Resultado anterior')).toBeTruthy()
    expect(view.queryByText('Próxima ejecución pendiente')).toBeNull()
    expect(view.getByText('Resultado anterior').closest('article')?.querySelector('time')).toBeNull()
  })
  it('opens Finix missions without sending a chat message', () => {
    const listener = vi.fn<(event: Event) => void>()
    const submitMessage = vi.fn(async () => {})
    window.addEventListener('phoenix:open-task-center', listener)
    try {
      const view = render(<CompanionDock open onToggle={vi.fn()} composerSession="finix-missions" submitMessage={submitMessage} />)
      fireEvent.click(view.getByRole('button', { name: 'Misiones de Finix' }))
      expect(listener).toHaveBeenCalledOnce()
      expect(listener.mock.calls[0]?.[0]).toMatchObject({ detail: 'companion' })
      expect(submitMessage).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('phoenix:open-task-center', listener)
    }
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

it('does not present stale live status when returning from an app that suspended Finix', async () => {
  const toggle = vi.fn()
  const next = Promise.withResolvers<readonly FinixOutput[]>()
  const pending: FinixOutput = { id: 'suspended', title: 'Encargo anterior', status: 'running', recentHistory: [] }
  const view = render(<CompanionDock open onToggle={toggle} composerSession="same-chat" loadOutput={async () => [pending]} />)
  expect(await view.findByText('Trabajando localmente')).toBeTruthy()
  view.rerender(<CompanionDock open={false} available={false} onToggle={toggle} composerSession="same-chat" />)
  view.rerender(<CompanionDock open onToggle={toggle} composerSession="same-chat" loadOutput={() => next.promise} />)
  expect(view.queryByText('Trabajando localmente')).toBeNull()
  expect(view.getByText('Consultando el Host…')).toBeTruthy()
  await act(async () => { next.resolve([{ ...pending, status: 'completed' }]) })
  expect(view.getByText('Completado')).toBeTruthy()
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

it('shows a new run without bringing back a cleared result', async () => {
  const key = 'phoenix.finix.feed-cleared.v1'
  window.localStorage.removeItem(key)
  const prior: FinixOutput = {
    id: 'clear-recurring', title: 'Revisión diaria', status: 'scheduled', recurring: true,
    revision: '2026-11-29T12:00:00Z', recentHistory: [{ status: 'completed', summary: 'Resultado ya leído' }],
  }
  const toggle = vi.fn()
  const view = render(<CompanionDock open onToggle={toggle} loadOutput={async () => [prior]} />)
  expect(await view.findByText('Resultado ya leído')).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: 'Limpiar conversación de Finix' }))
  expect(view.queryByText('Resultado ya leído')).toBeNull()
  view.rerender(<CompanionDock open onToggle={toggle} loadOutput={async () => [{ ...prior, status: 'running' }]} />)
  expect(await view.findByText('Trabajando')).toBeTruthy()
  expect(view.queryByText('Resultado ya leído')).toBeNull()
  view.rerender(<CompanionDock open onToggle={toggle} loadOutput={async () => [{
    ...prior, revision: '2026-11-30T12:00:00Z',
    recentHistory: [{ status: 'completed', summary: 'Resultado nuevo' }],
  }]} />)
  expect(await view.findByText('Resultado nuevo')).toBeTruthy()
  expect(view.queryByText('Resultado ya leído')).toBeNull()
  window.localStorage.removeItem(key)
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
  expect(submitMessage).toHaveBeenCalledWith('misión: revisar sistema', expect.any(AbortSignal), expect.any(String))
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

it('does not present an older failure as the result of a later successful run', async () => {
  const loadOutput = vi.fn(async () => [{
    id: 'retry', title: 'Misión recuperada', status: 'completed',
    recentHistory: [{ status: 'failed', error: 'Falló el primer intento' }, { status: 'completed' }],
  }])
  const view = render(<CompanionDock open onToggle={vi.fn()} loadOutput={loadOutput} />)
  expect(await view.findByText('Completado')).toBeTruthy()
  expect(view.queryByText('Falló el primer intento')).toBeNull()
})

it('does not claim saved results on a first connection failure', async () => {
  const loadOutput = vi.fn(async () => { throw new Error('Host desconectado') })
  const view = render(<CompanionDock open onToggle={vi.fn()} loadOutput={loadOutput} />)
  const notice = await view.findByRole('status')
  expect(notice.textContent).toBe('Host desconectado. Todavía no hay resultados disponibles.')
})

it('shows a repeated material alert only after Finix observed that the issue cleared', async () => {
  const row = { id: 'resident-cycle', title: 'Monitor', status: 'scheduled', resident: true,
    initiative: 'Detecté presión de memoria.', recentHistory: [] }
  const toggle = vi.fn()
  const load = vi.fn(async () => [row])
  const view = render(<CompanionDock open={false} onToggle={toggle} loadOutput={load} />)
  expect(await view.findByText(row.initiative)).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: 'Descartar aviso de Finix' }))

  const offline = async () => { throw new Error('Host desconectado') }
  await act(async () => { view.rerender(<CompanionDock open={false} onToggle={toggle} loadOutput={offline} />) })
  const reconnect = async () => [row]
  await act(async () => { view.rerender(<CompanionDock open={false} onToggle={toggle} loadOutput={reconnect} />) })
  expect(view.queryByText(row.initiative)).toBeNull()

  const healthy = async () => [{ id: row.id, title: row.title, status: row.status, resident: true, recentHistory: [] }]
  await act(async () => { view.rerender(<CompanionDock open={false} onToggle={toggle} loadOutput={healthy} />) })
  await act(async () => { view.rerender(<CompanionDock open={false} onToggle={toggle} loadOutput={load} />) })
  expect(view.getByText(row.initiative)).toBeTruthy()
})

it('does not poll an invisible tab and refreshes immediately on return', async () => {
  let hidden = true
  const visibility = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  const loadOutput = vi.fn(async () => [])
  try {
    render(<CompanionDock open onToggle={vi.fn()} loadOutput={loadOutput} />)
    expect(loadOutput).not.toHaveBeenCalled()

    hidden = false
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(loadOutput).toHaveBeenCalledOnce()
  } finally {
    visibility.mockRestore()
  }
})

it('reads a Finix preview only after an explicit click and only through Host Kokoro', async () => {
  const speak = vi.fn(async (_input: { key: string; text: string; final?: boolean }) => ({ ok: true as const, value: { accepted: true, provider: 'kokoro' } }))
  const dispose = configureVoiceAssistantRemote({
    conversationStatus: vi.fn(async () => ({ ok: true as const, value: { enabled: true, natural: true, finixKokoro: true as const } })),
    conversationSpeak: speak,
    conversationCancel: vi.fn(async () => ({ ok: true as const, value: { cancelled: 0 } })),
  })
  const loadOutput = vi.fn(async () => [{
    id: 'fixture', title: 'Misión', status: 'completed',
    recentHistory: [{ status: 'completed', summary: 'El informe está listo.' }],
  }, {
    id: 'error', title: 'Otra misión', status: 'failed',
    recentHistory: [{ status: 'failed', error: 'Error de prueba' }],
  }])
  try {
    const view = render(<CompanionDock open onToggle={vi.fn()} loadOutput={loadOutput} />)
    expect(await view.findByText('El informe está listo.')).toBeTruthy()
    expect(speak).not.toHaveBeenCalled()
    const play = view.getByRole('button', { name: 'Escuchar extracto con Kokoro' })
    fireEvent.click(play)
    await waitFor(() => { expect(speak).toHaveBeenCalledOnce() })
    const [preview] = speak.mock.calls[0] ?? []
    expect(preview).toMatchObject({ text: 'El informe está listo.', final: true })
    expect(preview?.key).toMatch(/^phoenix:finix-kokoro:/u)
  } finally {
    dispose()
  }
})

it('never sends the text of a Finix preview to a Host without Kokoro-only support', async () => {
  const speak = vi.fn(async () => ({ ok: true as const, value: { accepted: true, provider: 'phoenix-natural' } }))
  const dispose = configureVoiceAssistantRemote({
    conversationStatus: vi.fn(async () => ({ ok: true as const, value: { enabled: true, natural: true } })),
    conversationSpeak: speak,
    conversationCancel: vi.fn(async () => ({ ok: true as const, value: { cancelled: 0 } })),
  })
  try {
    const loadOutput = async () => [{
      id: 'old-host', title: 'Validación', status: 'completed',
      recentHistory: [{ status: 'completed', summary: 'Resultado local.' }],
    }]
    const view = render(<CompanionDock open onToggle={vi.fn()} loadOutput={loadOutput} />)
    fireEvent.click(await view.findByRole('button', { name: 'Escuchar extracto con Kokoro' }))
    expect(await view.findByText('Kokoro no pudo reproducir el extracto.')).toBeTruthy()
    expect(speak).not.toHaveBeenCalled()
  } finally {
    dispose()
  }
})

it('retains each conversation receipt when sending from another conversation', async () => {
  const submitMessage = vi.fn(async (text: string) => {
    if (text === 'Primer encargo') throw new Error('No se recibió el primer encargo')
  })
  const toggle = vi.fn()
  const panel = (session: string) => <CompanionDock open onToggle={toggle} composerSession={session} submitMessage={submitMessage} />
  const view = render(panel('session-a'))
  const send = (text: string): void => {
    fireEvent.change(view.getByRole('textbox', { name: 'Mensaje para Finix' }), { target: { value: text } })
    fireEvent.click(view.getByRole('button', { name: 'Enviar a Finix' }))
  }
  send('Primer encargo')
  await waitFor(() => { expect(view.getByRole('alert').textContent).toBe('No se recibió el primer encargo') })
  view.rerender(panel('session-b'))
  expect(view.queryByRole('alert')).toBeNull()
  send('Segundo encargo')
  await waitFor(() => { expect(view.getByText('Solicitud aceptada por el Host.')).toBeTruthy() })
  view.rerender(panel('session-a'))
  expect(view.queryByText('Solicitud aceptada por el Host.')).toBeNull()
  expect(view.getByRole('alert').textContent).toBe('No se recibió el primer encargo')
  expect((view.getByRole('textbox', { name: 'Mensaje para Finix' }) as HTMLTextAreaElement).value).toBe('Primer encargo')
})

it('keeps another Finix conversation usable while one Host receipt is pending', async () => {
  const pending = Promise.withResolvers<undefined>()
  const submitA = vi.fn(async (_text: string, _signal: AbortSignal, _attemptId: string) => { await pending.promise })
  const submitB = vi.fn(async (_text: string, _signal: AbortSignal, _attemptId: string) => {})
  const toggle = vi.fn()
  const a = <CompanionDock open onToggle={toggle} composerSession="pending-a" submitMessage={submitA} />
  const b = <CompanionDock open onToggle={toggle} composerSession="pending-b" submitMessage={submitB} />
  const view = render(a)
  const input = (): HTMLTextAreaElement => {
    const element = view.getByRole('textbox', { name: 'Mensaje para Finix' })
    if (!(element instanceof HTMLTextAreaElement)) throw new Error('Expected a Finix textarea')
    return element
  }
  const send = (value: string): void => {
    fireEvent.change(input(), { target: { value } })
    fireEvent.click(view.getByRole('button', { name: 'Enviar a Finix' }))
  }
  send('Encargo A')
  expect(input().disabled).toBe(true)
  view.rerender(b)
  expect(input().disabled).toBe(false)
  send('Encargo B')
  await view.findByText('Solicitud aceptada por el Host.')
  expect(submitB).toHaveBeenCalledExactlyOnceWith('Encargo B', expect.any(AbortSignal), expect.any(String))

  view.rerender(a)
  expect(input().value).toBe('Encargo A')
  expect(input().disabled).toBe(true)
  expect(view.queryByText('Solicitud aceptada por el Host.')).toBeNull()
  fireEvent.submit(view.getByRole('form', { name: 'Enviar mensaje directo a Finix' }))
  expect(submitA).toHaveBeenCalledTimes(1)
  await act(async () => { pending.resolve(undefined) })
  await view.findByText('Solicitud aceptada por el Host.')
  expect(input().disabled).toBe(false)
  expect(input().value).toBe('')
})

it('starts a different conversation at the latest result without moving readers during same-chat refreshes', async () => {
  const toggle = vi.fn()
  const loader = (title: string) => async (): Promise<readonly FinixOutput[]> => [{
    id: title, title, status: 'completed', recentHistory: [{ status: 'completed', summary: title + ' summary' }],
  }]
  const view = render(<CompanionDock open onToggle={toggle} composerSession="feed-a" loadOutput={loader('First A')} />)
  await view.findByText('First A summary')
  const log = view.getByRole('log')
  Object.defineProperties(log, { scrollHeight: { value: 600 }, clientHeight: { value: 120 } })
  log.scrollTop = 30
  fireEvent.scroll(log)
  view.rerender(<CompanionDock open onToggle={toggle} composerSession="feed-a" loadOutput={loader('Second A')} />)
  await view.findByText('Second A summary')
  expect(log.scrollTop).toBe(30)

  view.rerender(<CompanionDock open onToggle={toggle} composerSession="feed-b" loadOutput={loader('First B')} />)
  await view.findByText('First B summary')
  expect(view.queryByText('Second A summary')).toBeNull()
  expect(log.scrollTop).toBe(600)
})

it('does not interrupt the active Finix feed when another conversation receives a receipt', async () => {
  const receiptA = Promise.withResolvers<undefined>()
  const feedB = Promise.withResolvers<readonly FinixOutput[]>()
  const submitA = vi.fn(async () => { await receiptA.promise })
  const loadB = vi.fn((_signal: AbortSignal) => feedB.promise)
  const toggle = vi.fn()
  const a = <CompanionDock open onToggle={toggle} composerSession="receipt-a" submitMessage={submitA} />
  const b = <CompanionDock open onToggle={toggle} composerSession="receipt-b" loadOutput={loadB} />
  const view = render(a)
  fireEvent.change(view.getByRole('textbox', { name: 'Mensaje para Finix' }), { target: { value: 'Encargo A' } })
  fireEvent.click(view.getByRole('button', { name: 'Enviar a Finix' }))
  expect(submitA).toHaveBeenCalledOnce()
  view.rerender(b)
  const signal = loadB.mock.calls[0]?.[0]
  expect(signal?.aborted).toBe(false)

  await act(async () => { receiptA.resolve(undefined) })
  expect(signal?.aborted).toBe(false)
  expect(loadB).toHaveBeenCalledOnce()
  expect(view.queryByText('Solicitud aceptada por el Host.')).toBeNull()
  await act(async () => {
    feedB.resolve([{ id: 'retained-b', title: 'Vista B', status: 'completed',
      recentHistory: [{ status: 'completed', summary: 'Resultado independiente de B' }] }])
  })
  expect(await view.findByText('Resultado independiente de B')).toBeTruthy()
  view.rerender(a)
  expect(await view.findByText('Solicitud aceptada por el Host.')).toBeTruthy()
})

it('never presents another conversation’s last good Finix result during or after a failed switch', async () => {
  const toggle = vi.fn()
  const loadA = async () => [{
    id: 'separate-a', title: 'Solicitud de A', status: 'completed',
    recentHistory: [{ status: 'completed', summary: 'Resultado exclusivo de A' }],
  }]
  const loadB = async () => { throw new Error('Host no disponible en B') }
  const view = render(<CompanionDock open onToggle={toggle} composerSession="scope-a" loadOutput={loadA} />)
  await view.findByText('Resultado exclusivo de A')
  view.rerender(<CompanionDock open onToggle={toggle} composerSession="scope-b" loadOutput={loadB} />)
  expect(view.queryByText('Resultado exclusivo de A')).toBeNull()
  await view.findByText(/Host no disponible en B/)
  expect(view.queryByText('Resultado exclusivo de A')).toBeNull()
  view.rerender(<CompanionDock open onToggle={toggle} composerSession="scope-a" loadOutput={loadA} />)
  expect(await view.findByText('Resultado exclusivo de A')).toBeTruthy()
})

it('shows the full direct user message instead of the scheduler’s truncated title', async () => {
  const requestText = 'Primera línea\n\n' + 'detalle de prueba '.repeat(10) + '<b>Final literal</b>'
  const view = render(<CompanionDock open onToggle={vi.fn()} composerSession="full-chat"
    loadOutput={async () => [{ id: 'full-chat-1', title: 'Título recortado', status: 'completed',
      requestText, recentHistory: [{ status: 'completed', summary: 'Resultado de prueba' }] }]} />)
  const result = await view.findByText('Resultado de prueba')
  const article = result.closest('article')
  expect(article?.textContent).toContain(requestText)
  expect(article?.textContent).not.toContain('Título recortado')
  expect(article?.querySelector('b')).toBeNull()
})

it('does not send a preview after switching Finix conversations during the Kokoro check', async () => {
  type Status = { ok: true; value: { enabled: true; natural: true; finixKokoro: true } }
  let finishStatus: (status: Status) => void = () => {}
  const status = vi.fn(() => new Promise<Status>((resolveStatus) => { finishStatus = resolveStatus }))
  const speak = vi.fn(async () => ({ ok: true as const, value: { accepted: true, provider: 'kokoro' } }))
  const dispose = configureVoiceAssistantRemote({
    conversationStatus: status, conversationSpeak: speak,
    conversationCancel: vi.fn(async () => ({ ok: true as const, value: { cancelled: 0 } })),
  })
  const first = async () => [{ id: 'a', title: 'Primero', status: 'completed',
    recentHistory: [{ status: 'completed', summary: 'Solamente visible en la conversación A.' }] }]
  const second = async () => [{ id: 'b', title: 'Segundo', status: 'completed',
    recentHistory: [{ status: 'completed', summary: 'Resultado de la conversación B.' }] }]
  try {
    const view = render(<CompanionDock open composerSession="a" onToggle={() => {}} loadOutput={first} />)
    const button = await view.findByRole('button', { name: 'Escuchar extracto con Kokoro' })
    const beforePlay = status.mock.calls.length
    fireEvent.click(button)
    expect(status).toHaveBeenCalledTimes(beforePlay + 1)
    view.rerender(<CompanionDock open composerSession="b" onToggle={() => {}} loadOutput={second} />)
    expect(await view.findByText('Resultado de la conversación B.')).toBeTruthy()
    await act(async () => { finishStatus({ ok: true, value: { enabled: true, natural: true, finixKokoro: true } }) })
    expect(speak).not.toHaveBeenCalled()
  } finally {
    dispose()
  }
})

it.each(['close', 'clear'] as const)('cancels only the exact Finix playback key on %s', async (action) => {
  type Reply = { ok: true; value: { accepted: true; provider: 'kokoro' } }
  let finishSpeech: (reply: Reply) => void = () => {}
  const speak = vi.fn((_request: { key: string }) => new Promise<Reply>((resolveSpeech) => { finishSpeech = resolveSpeech }))
  const cancel = vi.fn(async () => ({ ok: true as const, value: { cancelled: 1 } }))
  window.localStorage.removeItem('phoenix.finix.feed-cleared.v1')
  const dispose = configureVoiceAssistantRemote({
    conversationStatus: vi.fn(async () => ({ ok: true as const, value: { enabled: true, natural: true, finixKokoro: true as const } })),
    conversationSpeak: speak, conversationCancel: cancel,
  })
  const loadOutput = async () => [{ id: 'a', title: 'Primero', status: 'completed',
    recentHistory: [{ status: 'completed', summary: 'Extracto local.' }] }]
  try {
    const view = render(<CompanionDock open composerSession="a" onToggle={() => {}} loadOutput={loadOutput} />)
    fireEvent.click(await view.findByRole('button', { name: 'Escuchar extracto con Kokoro' }))
    await waitFor(() => { expect(speak).toHaveBeenCalledOnce() })
    const key = speak.mock.calls[0]?.[0].key
    expect(key).toMatch(/^phoenix:finix-kokoro:/u)
    if (action === 'clear') {
      fireEvent.click(view.getByRole('button', { name: 'Limpiar conversación de Finix' }))
      expect(view.queryByText('Extracto local.')).toBeNull()
    } else {
      view.rerender(<CompanionDock open={false} composerSession="a" onToggle={() => {}} loadOutput={loadOutput} />)
    }
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ key })
    await act(async () => { finishSpeech({ ok: true, value: { accepted: true, provider: 'kokoro' } }) })
    expect(view.queryByText('Kokoro no pudo reproducir el extracto.')).toBeNull()
  } finally {
    window.localStorage.removeItem('phoenix.finix.feed-cleared.v1')
    dispose()
  }
})

it('keeps the same retry identity on an uncertain receipt and rotates it after success', async () => {
  const submitMessage = vi.fn(async (_text: string, _signal: AbortSignal, _attemptId: string) => {})
    .mockRejectedValueOnce(new Error('Receipt lost'))
  const view = render(<CompanionDock open onToggle={vi.fn()} composerSession="retry-session" submitMessage={submitMessage} />)
  const input = view.getByRole('textbox', { name: 'Mensaje para Finix' })
  const send = view.getByRole('button', { name: 'Enviar a Finix' })
  fireEvent.change(input, { target: { value: 'Resumir nota' } })
  fireEvent.click(send)
  await waitFor(() => { expect(view.getByRole('alert').textContent).toBe('Receipt lost') })
  const first = submitMessage.mock.calls[0]?.[2]
  expect(first).toMatch(/^[a-f0-9]{32}$/u)
  fireEvent.click(send)
  await waitFor(() => { expect((input as HTMLTextAreaElement).value).toBe('') })
  expect(submitMessage.mock.calls[1]?.[2]).toBe(first)
  fireEvent.change(input, { target: { value: 'Resumir nota' } })
  fireEvent.click(send)
  await waitFor(() => { expect(submitMessage).toHaveBeenCalledTimes(3) })
  expect(submitMessage.mock.calls[2]?.[2]).not.toBe(first)
})

it('reuses an uncertain receipt identity after editing and restoring the instruction', async () => {
  const submitMessage = vi.fn(async (_text: string, _signal: AbortSignal, _id: string) => {})
    .mockRejectedValueOnce(new Error('Receipt lost'))
    .mockRejectedValueOnce(new Error('Second receipt lost'))
  const view = render(<CompanionDock open onToggle={vi.fn()} composerSession="uncertain-edits" submitMessage={submitMessage} />)
  const input = view.getByRole('textbox', { name: 'Mensaje para Finix' }) as HTMLTextAreaElement
  const send = view.getByRole('button', { name: 'Enviar a Finix' })
  fireEvent.change(input, { target: { value: 'Revisar nota A' } })
  fireEvent.click(send)
  await view.findByText('Receipt lost')
  fireEvent.change(input, { target: { value: 'Revisar nota B' } })
  fireEvent.click(send)
  await view.findByText('Second receipt lost')
  fireEvent.change(input, { target: { value: '  Revisar nota A  ' } })
  fireEvent.click(send)
  await waitFor(() => { expect(input.value).toBe('') })
  expect(submitMessage.mock.calls[1]?.[2]).not.toBe(submitMessage.mock.calls[0]?.[2])
  expect(submitMessage.mock.calls[2]?.[2]).toBe(submitMessage.mock.calls[0]?.[2])
})

it('keeps the draft when an old attempt is cancelled and waits for an explicit new send', async () => {
  const submitMessage = vi.fn(async (_text: string, _signal: AbortSignal, _id: string): Promise<undefined | 'cancelled'> => undefined)
    .mockResolvedValueOnce('cancelled')
  const view = render(<CompanionDock open onToggle={vi.fn()} composerSession="cancelled-session" submitMessage={submitMessage} />)
  const input = view.getByRole('textbox', { name: 'Mensaje para Finix' }) as HTMLTextAreaElement
  const send = view.getByRole('button', { name: 'Enviar a Finix' })
  fireEvent.change(input, { target: { value: 'Revisar nota' } })
  fireEvent.click(send)
  expect((await view.findByRole('alert')).textContent).toContain('No se creó otra.')
  expect(input.value).toBe('Revisar nota')
  expect(view.queryByText('Solicitud aceptada por el Host.')).toBeNull()
  expect(submitMessage).toHaveBeenCalledOnce()
  fireEvent.click(send)
  await waitFor(() => { expect(input.value).toBe('') })
  expect(submitMessage.mock.calls[1]?.[2]).not.toBe(submitMessage.mock.calls[0]?.[2])
})

it('keeps queued work and future runs visible after clearing old Finix output', async () => {
  const key = 'phoenix.finix.feed-cleared.v1'
  window.localStorage.removeItem(key)
  const view = render(<CompanionDock open onToggle={vi.fn()} loadOutput={async () => [
    { id: 'queued-during-clear', title: 'Solicitud nueva', status: 'scheduled', recentHistory: [] },
    { id: 'recurrence-during-clear', title: 'Revisión semanal', status: 'scheduled', recurring: true,
      revision: '2026-11-29T12:00:00Z', recentHistory: [{ status: 'completed', summary: 'Resultado ya leído' }] },
  ]} />)
  try {
    expect(await view.findByText('Resultado ya leído')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Limpiar conversación de Finix' }))
    expect(view.queryByText('Resultado ya leído')).toBeNull()
    expect(view.getByText('En espera de ejecución')).toBeTruthy()
    expect(view.getByText('Próxima ejecución pendiente')).toBeTruthy()
  } finally {
    window.localStorage.removeItem(key)
  }
})

it('does not send a pending Kokoro preview when the Finix feed loses its Host', async () => {
  type Status = { ok: true; value: { enabled: true; natural: true; finixKokoro: true } }
  const checked = Promise.withResolvers<Status>()
  const speak = vi.fn(async () => ({ ok: true as const, value: { accepted: true, provider: 'kokoro' } }))
  const dispose = configureVoiceAssistantRemote({
    conversationStatus: vi.fn(() => checked.promise), conversationSpeak: speak,
    conversationCancel: vi.fn(async () => ({ ok: true as const, value: { cancelled: 0 } })),
  })
  const loaded = async () => [{ id: 'voice-loss', title: 'Nota', status: 'completed',
    recentHistory: [{ status: 'completed', summary: 'Resultado sintético para voz.' }] }]
  const offline = async (): Promise<never> => { throw new Error('Host no disponible') }
  const toggle = vi.fn()
  try {
    const view = render(<CompanionDock open composerSession="same-host-loss" onToggle={toggle} loadOutput={loaded} />)
    fireEvent.click(await view.findByRole('button', { name: 'Escuchar extracto con Kokoro' }))
    expect(view.getByRole('button', { name: 'Reproduciendo…' })).toBeTruthy()
    view.rerender(<CompanionDock open composerSession="same-host-loss" onToggle={toggle} loadOutput={offline} />)
    expect(await view.findByText('Estado anterior · sin conexión actual')).toBeTruthy()
    await act(async () => { checked.resolve({ ok: true, value: { enabled: true, natural: true, finixKokoro: true } }) })
    expect(speak).not.toHaveBeenCalled()
    view.rerender(<CompanionDock open composerSession="same-host-loss" onToggle={toggle} loadOutput={loaded} />)
    fireEvent.click(await view.findByRole('button', { name: 'Escuchar extracto con Kokoro' }))
    await waitFor(() => { expect(speak).toHaveBeenCalledOnce() })
  } finally {
    dispose()
  }
})

it.each([
  { code: 'session-not-found', message: 'Conversation unavailable', hide: true },
  { code: 'internal', message: 'Finix conversation not found', hide: true },
  { code: 'internal', message: 'Host temporarily unavailable', hide: false },
] as const)('shows no cached output after an explicit Host denial ($message)', async ({ code, message, hide }) => {
  const show = async () => [{ id: 'revoked-output', title: 'Nota', status: 'completed',
    recentHistory: [{ status: 'completed', summary: 'Resultado sintético anterior.' }] }]
  const call = vi.fn(async () => ({ ok: false, error: { code, message } }))
  const connection = { rpc: { call } } as unknown as Parameters<typeof loadFinixOutput>[0]
  const denied = (signal: AbortSignal) => loadFinixOutput(connection, signal, 'revoked-session')
  const toggle = vi.fn()
  const view = render(<CompanionDock open composerSession="revoked-session" onToggle={toggle} loadOutput={show} />)
  expect(await view.findByText('Resultado sintético anterior.')).toBeTruthy()
  view.rerender(<CompanionDock open composerSession="revoked-session" onToggle={toggle} loadOutput={denied} />)
  expect(await view.findByRole('status')).toBeTruthy()
  expect(view.queryByText('Resultado sintético anterior.') === null).toBe(hide)
  expect(view.queryByRole('button', { name: 'Escuchar extracto con Kokoro' })).toBeNull()
})

it('shows a distinct delivered occurrence even when both runs share a finish timestamp', async () => {
  const key = 'phoenix.finix.feed-cleared.v1'
  window.localStorage.removeItem(key)
  const first = '2026-12-06T14:00:00.000Z'
  const second = '2026-12-06T15:00:00.000Z'
  const finishedAt = '2026-12-06T15:01:00.000Z'
  const outcome = (scheduledFor: string, summary: string) => ({
    scheduledFor, finishedAt, phase: 'deliver', status: 'completed', summary,
  })
  const load = (...recentHistory: unknown[]) => async () => parseFinixOutput([{
    id: 'fast-catch-up', title: 'Misión recurrente', status: 'scheduled',
    executionPolicy: 'companion-local', recurrence: { kind: 'interval', everyMs: 3_600_000 },
    recentHistory,
  }])
  const previous = outcome(first, 'Resultado previo')
  const toggle = vi.fn()
  const view = render(<CompanionDock open onToggle={toggle} loadOutput={load(previous)} />)
  try {
    expect(await view.findByText('Resultado previo')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Limpiar conversación de Finix' }))
    expect(view.queryByText('Resultado previo')).toBeNull()
    view.rerender(<CompanionDock open onToggle={toggle} loadOutput={load(previous, outcome(second, 'Nuevo resultado'))} />)
    expect(await view.findByText('Nuevo resultado')).toBeTruthy()
    expect(view.queryByText('Resultado previo')).toBeNull()
  } finally {
    window.localStorage.removeItem(key)
  }
})

it('does not send a stale Kokoro preview when the same mission has a newer result', async () => {
  type Status = { ok: true; value: { enabled: true; natural: true; finixKokoro: true } }
  const ready = Promise.withResolvers<Status>()
  const speak = vi.fn(async (_input: { text: string }) => ({ ok: true as const, value: { accepted: true, provider: 'kokoro' } }))
  const dispose = configureVoiceAssistantRemote({
    conversationStatus: vi.fn(() => ready.promise), conversationSpeak: speak,
    conversationCancel: vi.fn(async () => ({ ok: true as const, value: { cancelled: 0 } })),
  })
  const result = (revision: string, summary: string) => [{ id: 'recurring-preview', title: 'Misión', status: 'scheduled',
    recurring: true, revision, recentHistory: [{ status: 'completed', summary }] }]
  const old = async () => result('r1', 'Resultado anterior de la misión.')
  const fresh = async () => result('r2', 'Resultado nuevo de la misión.')
  const toggle = vi.fn()
  try {
    const view = render(<CompanionDock open composerSession="same-preview" onToggle={toggle} loadOutput={old} />)
    fireEvent.click(await view.findByRole('button', { name: 'Escuchar extracto con Kokoro' }))
    expect(view.getByRole('button', { name: 'Reproduciendo…' })).toBeTruthy()
    view.rerender(<CompanionDock open composerSession="same-preview" onToggle={toggle} loadOutput={fresh} />)
    expect(await view.findByText('Resultado nuevo de la misión.')).toBeTruthy()
    await act(async () => { ready.resolve({ ok: true, value: { enabled: true, natural: true, finixKokoro: true } }) })
    expect(speak).not.toHaveBeenCalled()
    fireEvent.click(await view.findByRole('button', { name: 'Escuchar extracto con Kokoro' }))
    await waitFor(() => { expect(speak).toHaveBeenCalledOnce() })
    expect(speak.mock.calls[0]?.[0].text).toBe('Resultado nuevo de la misión.')
  } finally {
    dispose()
  }
})
