// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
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
