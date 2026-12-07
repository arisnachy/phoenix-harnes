// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { connectPrivateFinix } from '../src/client/input/finix-private-channel.ts'
import { PrivateFinixPane } from '../src/client/skeleton/PrivateFinixPane.tsx'

afterEach(cleanup)

const first = 'ad04dc5a-b434-459e-8e0b-736f1188f215'
const second = '77e87f4a-c014-4c19-bb41-8705911be7fd'
const empty = { rows: [], truncated: false }
const confirmName = 'Enviar al chat privado'
const openName = 'Abrir chat privado de Finix'

it('probes without reading a transcript until the owner opens the pane', async () => {
  const channel = { available: vi.fn(async () => true), feed: vi.fn(async () => empty), send: vi.fn() }
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  const launcher = await view.findByRole('button', { name: openName })
  expect(channel.feed).not.toHaveBeenCalled()
  fireEvent.click(launcher)
  await waitFor(() => expect(channel.feed).toHaveBeenCalledWith(first, expect.any(AbortSignal)))
  expect(channel.send).not.toHaveBeenCalled()
})

it('retries an uncertain receipt with the same attempt and never shares a draft across workspaces', async () => {
  const channel = {
    available: vi.fn(async () => true), feed: vi.fn(async () => empty),
    send: vi.fn().mockRejectedValueOnce(new Error('unknown receipt')).mockResolvedValueOnce('message-1'),
  }
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  fireEvent.click(await view.findByRole('button', { name: openName }))
  fireEvent.change(view.getByRole('textbox'), { target: { value: 'Revisa el artefacto' } })
  fireEvent.click(view.getByRole('button', { name: confirmName }))
  expect((await view.findByRole('alert')).textContent).toContain('borrador')
  fireEvent.click(view.getByRole('button', { name: confirmName }))
  expect(await view.findByText('Mensaje recibido. Esperando respuesta.')).toBeTruthy()
  const [one, two] = channel.send.mock.calls
  expect(one?.slice(0, 3)).toEqual([first, 'Revisa el artefacto', expect.stringMatching(/^[a-f0-9]{32}$/u)])
  expect(two?.slice(0, 3)).toEqual(one?.slice(0, 3))
  fireEvent.change(view.getByRole('textbox'), { target: { value: 'Borrador privado' } })
  view.rerender(<PrivateFinixPane channel={channel} workspaceId={second} visible />)
  expect(view.queryByRole('textbox')).toBeNull()
  fireEvent.click(await view.findByRole('button', { name: openName }))
  expect((view.getByRole('textbox') as HTMLTextAreaElement).value).toBe('')
})

it('keeps a definitively rejected draft editable while the Host already has a pending message', async () => {
  const busy = { ok: false, error: { code: 'agent-busy', message: 'Synthetic busy', details: { reason: 'finix-pending-turn' } } } as const
  const accepted = { ok: true, value: { accepted: true, messageId: 'message-2' } } as const
  const send = vi.fn(async (_body: unknown): Promise<typeof busy | typeof accepted> => accepted).mockResolvedValueOnce(busy)
  const call = vi.fn(async (_channel: string, endpoint: string, body: unknown) => {
    if (endpoint === 'availability') return { ok: true, value: { available: true } } as const
    if (endpoint === 'feed') return { ok: true, value: empty } as const
    if (endpoint === 'voice-availability') return { ok: true, value: { available: false } } as const
    return send(body)
  })
  const channel = connectPrivateFinix(() => ({ rpc: { call } }))
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  fireEvent.click(await view.findByRole('button', { name: openName }))
  const input = view.getByRole('textbox') as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: 'Original sintético' } })
  fireEvent.click(view.getByRole('button', { name: confirmName }))
  expect(await view.findByText(/tu borrador no se envió/iu)).toBeTruthy()
  expect(input.value).toBe('Original sintético')
  expect(input.readOnly).toBe(false)
  fireEvent.change(input, { target: { value: 'Borrador editado' } })
  fireEvent.click(view.getByRole('button', { name: confirmName }))
  expect(await view.findByText('Mensaje recibido. Esperando respuesta.')).toBeTruthy()
  const [firstCall, secondCall] = send.mock.calls
  expect(firstCall?.[0]).toMatchObject({ workspaceId: first, text: 'Original sintético' })
  expect(secondCall?.[0]).toMatchObject({ workspaceId: first, text: 'Borrador editado' })
  const attemptOf = (value: unknown): unknown =>
    typeof value === 'object' && value !== null && 'attempt' in value ? value.attempt : undefined
  expect(attemptOf(firstCall?.[0])).toMatch(/^[a-f0-9]{32}$/u)
  expect(attemptOf(secondCall?.[0])).toMatch(/^[a-f0-9]{32}$/u)
  expect(attemptOf(firstCall?.[0])).not.toBe(attemptOf(secondCall?.[0]))
})


it('plays only on click and sends the private receipt ID, never the answer, to the Host', async () => {
  const answer = 'Texto que no debe salir de la sesión privada'
  const began = Promise.withResolvers<AbortSignal>()
  const play = vi.fn(async (_body: unknown, signal?: AbortSignal) => {
    if (signal === undefined) throw new Error('Expected cancellation signal')
    began.resolve(signal)
    await new Promise<void>(resolve => { signal.addEventListener('abort', () => resolve(), { once: true }) })
    return { ok: true, value: { played: false } } as const
  })
  const call = vi.fn(async (_channel: string, endpoint: string, body: unknown, signal?: AbortSignal) => {
    if (endpoint === 'availability' || endpoint === 'voice-availability') return { ok: true, value: { available: true } } as const
    if (endpoint === 'feed') return { ok: true, value: { truncated: false, rows: [
      { id: 'message-1', text: 'Solicitud sintética', status: 'completed', answer },
      { id: 'message-2', text: 'En progreso', status: 'running', answer: 'No leer' },
    ] } } as const
    if (endpoint === 'speak') return play(body, signal)
    throw new Error('Unexpected operation in the voice fixture')
  })
  const channel = connectPrivateFinix(() => ({ rpc: { call } }))
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  fireEvent.click(await view.findByRole('button', { name: openName }))
  const speaker = await view.findByRole('button', { name: 'Escuchar respuesta con Kokoro' })
  expect(play).not.toHaveBeenCalled()
  fireEvent.click(speaker)
  const signal = await began.promise
  expect(play).toHaveBeenCalledExactlyOnceWith({ workspaceId: first, messageId: 'message-1' }, signal)
  expect(JSON.stringify(play.mock.calls[0]?.[0])).not.toContain(answer)
  expect(view.getByRole('button', { name: 'Detener voz de Finix' })).toBeTruthy()
  view.rerender(<PrivateFinixPane channel={channel} workspaceId={second} visible />)
  expect(signal.aborted).toBe(true)
  expect(view.queryByText(answer)).toBeNull()
})
