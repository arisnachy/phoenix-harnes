// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { connectPrivateFinix, FinixWorkspaceUnavailableError } from '../src/client/input/finix-private-channel.ts'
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
  await waitFor(() => { expect(channel.feed).toHaveBeenCalledWith(first, expect.any(AbortSignal)) })
  expect(channel.send).not.toHaveBeenCalled()
})

it('pauses private reads in a background tab and refreshes both feeds on return', async () => {
  let hidden = true
  const visibility = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  const deferred = Promise.withResolvers<{ rows: { id: string; text: string; status: 'completed' }[]; truncated: boolean }>()
  const feed = vi.fn((_workspace: string, _signal: AbortSignal) => deferred.promise).mockResolvedValueOnce(empty)
  const handoffs = vi.fn(async () => [])
  const channel = { available: vi.fn(async () => true), feed, handoffs, send: vi.fn() }
  const show = async (value: boolean): Promise<void> => {
    await act(async () => {
      hidden = !value
      document.dispatchEvent(new Event('visibilitychange'))
    })
  }
  try {
    const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
    fireEvent.click(await view.findByRole('button', { name: openName }))
    expect(feed).not.toHaveBeenCalled()
    expect(handoffs).not.toHaveBeenCalled()
    await show(true)
    expect(await view.findByText('Aún no hay mensajes privados.')).toBeTruthy()
    expect(feed).toHaveBeenCalledTimes(1)
    expect(handoffs).toHaveBeenCalledTimes(1)
    await show(false)
    await show(true)
    expect(feed).toHaveBeenCalledTimes(2)
    expect(handoffs).toHaveBeenCalledTimes(2)
    const inFlight = feed.mock.calls[1]?.[1]
    await show(false)
    expect(inFlight?.aborted).toBe(true)
    await act(async () => {
      deferred.resolve({ rows: [{ id: 'old', text: 'Lectura anterior', status: 'completed' }], truncated: false })
    })
    expect(view.queryByText('Lectura anterior')).toBeNull()
    expect(channel.send).not.toHaveBeenCalled()
  } finally {
    visibility.mockRestore()
  }
})

it('recovers private history after a stalled read and ignores its late result', async () => {
  const stalled = Promise.withResolvers<{ rows: { id: string; text: string; status: 'completed' }[]; truncated: boolean }>()
  const feed = vi.fn((_workspace: string, _signal: AbortSignal) => stalled.promise)
    .mockResolvedValueOnce(empty)
    .mockReturnValueOnce(stalled.promise)
    .mockResolvedValueOnce({ rows: [{ id: 'new', text: 'Lectura comprobada', status: 'completed' }], truncated: false })
  const channel = { available: vi.fn(async () => true), feed, send: vi.fn() }
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  const launcher = await view.findByRole('button', { name: openName })
  vi.useFakeTimers()
  try {
    await act(async () => { fireEvent.click(launcher) })
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(feed).toHaveBeenCalledTimes(2)
    const stale = feed.mock.calls[1]?.[1]
    await act(async () => { await vi.advanceTimersByTimeAsync(12000) })
    expect(stale?.aborted).toBe(true)
    expect(view.getByText(/No se pudo actualizar el historial/)).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(view.getByText('Lectura comprobada')).toBeTruthy()
    await act(async () => {
      stalled.resolve({ rows: [{ id: 'old', text: 'Lectura vencida', status: 'completed' }], truncated: false })
    })
    expect(view.queryByText('Lectura vencida')).toBeNull()
    expect(channel.send).not.toHaveBeenCalled()
  } finally {
    view.unmount()
    vi.useRealTimers()
  }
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

it('lets the owner retry a silent send with the same draft and ignores its late receipt', async () => {
  const delayed = Promise.withResolvers<string>()
  const send = vi.fn(async (_workspace: string, _text: string, _attempt: string, _signal: AbortSignal) => 'verified-retry')
    .mockImplementationOnce(() => delayed.promise)
  const channel = { available: vi.fn(async () => true), feed: vi.fn(async () => empty), send }
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  fireEvent.click(await view.findByRole('button', { name: openName }))
  vi.useFakeTimers()
  try {
    const draft = 'Revisa el recibo sintético'
    const input = view.getByRole<HTMLTextAreaElement>('textbox')
    fireEvent.change(input, { target: { value: draft } })
    const submit = view.getByRole<HTMLButtonElement>('button', { name: confirmName })
    fireEvent.click(submit)
    expect(submit.disabled).toBe(true)
    expect(view.getByText('Enviando a Finix…')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]?.[3].aborted).toBe(true)
    expect(input.value).toBe(draft)
    expect(submit.disabled).toBe(false)
    expect(view.getByRole('alert').textContent).toContain('borrador')
    await act(async () => { delayed.resolve('late-unverified') })
    expect(view.queryByText('Mensaje recibido. Esperando respuesta.')).toBeNull()
    expect(input.value).toBe(draft)
    await act(async () => { fireEvent.click(submit) })
    expect(send.mock.calls[1]?.slice(0, 3)).toEqual(send.mock.calls[0]?.slice(0, 3))
  } finally {
    vi.useRealTimers()
  }
})

it('does not resurrect a waiting receipt once its result leaves the visible history', async () => {
  const channel = {
    available: vi.fn(async () => true),
    feed: vi.fn(async (): Promise<Awaited<ReturnType<ReturnType<typeof connectPrivateFinix>['feed']>>> => ({
      rows: [{ id: 'newer', text: 'Mensaje reciente', status: 'queued' }], truncated: true,
    })).mockResolvedValueOnce(empty).mockResolvedValueOnce({
      rows: [{ id: 'sent', text: 'Consulta sintética', answer: 'Entrega verificada', status: 'completed' }], truncated: false,
    }),
    send: vi.fn(async () => 'sent'),
  }
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  fireEvent.click(await view.findByRole('button', { name: openName }))
  await view.findByText('Aún no hay mensajes privados.')
  fireEvent.change(view.getByRole('textbox'), { target: { value: 'Consulta sintética' } })
  fireEvent.click(view.getByRole('button', { name: confirmName }))
  expect(await view.findByText('Entrega verificada')).toBeTruthy()
  expect(view.queryByText('Mensaje recibido. Esperando respuesta.')).toBeNull()

  fireEvent.click(view.getByRole('button', { name: 'Cerrar chat privado' }))
  fireEvent.click(await view.findByRole('button', { name: openName }))
  expect(await view.findByText('Mensaje reciente')).toBeTruthy()
  expect(view.queryByText('Mensaje recibido. Esperando respuesta.')).toBeNull()
  expect(channel.send).toHaveBeenCalledTimes(1)
})

it('keeps a definitively rejected draft editable while the Host already has a pending message', async () => {
  const busy = { ok: false, error: { code: 'agent-busy', message: 'Synthetic busy', details: { reason: 'finix-pending-turn' } } } as const
  const accepted = { ok: true, value: { accepted: true, messageId: 'message-2' } } as const
  const send = vi.fn(async (_body: unknown): Promise<typeof busy | typeof accepted> => accepted).mockResolvedValueOnce(busy)
  const call = vi.fn(async (_channel: string, endpoint: string, body: unknown) => {
    if (endpoint === 'availability') return { ok: true, value: { available: true } } as const
    if (endpoint === 'feed') return { ok: true, value: empty } as const
    if (endpoint === 'voice-availability') return { ok: true, value: { available: false } } as const
    if (endpoint === 'handoffs') return { ok: true, value: null } as const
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
    await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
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


it.each(['removed', 'replaced'] as const)('stops private voice when its verified answer is %s', async (change) => {
  const oldRow = { id: 'a', text: 'Encargo de ejemplo', status: 'completed' as const, answer: 'Respuesta anterior' }
  const began = Promise.withResolvers<AbortSignal>()
  const play = vi.fn(async (_workspace: string, _id: string, signal: AbortSignal) => {
    began.resolve(signal)
    await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    return false
  })
  const channel = {
    available: vi.fn(async () => true),
    voiceAvailable: vi.fn(async () => true),
    feed: vi.fn(async () => ({ rows: change === 'removed' ? [] : [{ ...oldRow, answer: 'Respuesta nueva' }], truncated: false }))
      .mockResolvedValueOnce({ rows: [oldRow], truncated: false }),
    send: vi.fn(async () => 'new-receipt'),
    play,
  }
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  fireEvent.click(await view.findByRole('button', { name: openName }))
  fireEvent.click(await view.findByRole('button', { name: 'Escuchar respuesta con Kokoro' }))
  const signal = await began.promise
  expect(signal.aborted).toBe(false)
  fireEvent.change(view.getByRole('textbox', { name: 'Mensaje privado para Finix' }), { target: { value: 'Prueba del historial' } })
  fireEvent.click(view.getByRole('button', { name: confirmName }))
  await waitFor(() => { expect(view.queryByText(oldRow.answer)).toBeNull() })
  expect(signal.aborted).toBe(true)
  expect(view.queryByRole('button', { name: 'Detener voz de Finix' })).toBeNull()
  expect(play).toHaveBeenCalledOnce()
})

it('rechecks a reset connection and retries an interrupted send with the original receipt identity', async () => {
  const stale = Promise.withResolvers<string>()
  let reset: (() => void) | undefined
  const send = vi.fn((_workspace: string, _text: string, _attempt: string, _signal: AbortSignal) => Promise.resolve('fresh-id'))
    .mockReturnValueOnce(stale.promise)
  const available = vi.fn(async () => true)
  const feed = vi.fn(async () => empty)
  const channel = { available, feed, send, subscribeReset: (listener: () => void) => {
    reset = listener
    return () => { reset = undefined }
  } }
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  fireEvent.click(await view.findByRole('button', { name: openName }))
  fireEvent.change(view.getByRole('textbox'), { target: { value: 'Dato sintético pendiente' } })
  fireEvent.click(view.getByRole('button', { name: confirmName }))
  const original = send.mock.calls[0]
  expect(original).toBeDefined()
  await act(async () => { reset?.() })
  expect(original?.[3].aborted).toBe(true)
  expect(available).toHaveBeenCalledTimes(2)
  expect((await view.findByRole('alert')).textContent).toContain('borrador')
  const input = view.getByRole('textbox') as HTMLTextAreaElement
  expect(input.value).toBe('Dato sintético pendiente')
  expect(input.disabled).toBe(false)
  expect(input.readOnly).toBe(true)
  await act(async () => { stale.resolve('stale-id') })
  expect(input.value).toBe('Dato sintético pendiente')
  expect(send).toHaveBeenCalledOnce()
  fireEvent.click(view.getByRole('button', { name: confirmName }))
  expect(await view.findByText('Mensaje recibido. Esperando respuesta.')).toBeTruthy()
  expect(send.mock.calls[1]?.slice(0, 3)).toEqual(original?.slice(0, 3))
  view.unmount()
  expect(reset).toBeUndefined()
})

it('offers the private pane after a reset if the first connection was unavailable', async () => {
  let reset: (() => void) | undefined
  const available = vi.fn(async () => true).mockResolvedValueOnce(false)
  const channel = { available, feed: vi.fn(async () => empty), send: vi.fn(), subscribeReset: (listener: () => void) => {
    reset = listener
    return () => { reset = undefined }
  } }
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  await waitFor(() => { expect(available).toHaveBeenCalledOnce() })
  expect(view.queryByRole('button', { name: openName })).toBeNull()
  await act(async () => { reset?.() })
  expect(await view.findByRole('button', { name: openName })).toBeTruthy()
  expect(channel.feed).not.toHaveBeenCalled()
})

it('discards a feed from the previous connection, even if it resolves at reset', async () => {
  const old = Promise.withResolvers<unknown>()
  let reset: (() => void) | undefined
  const call = vi.fn(async (_path: string, endpoint: string) => {
    if (endpoint === 'availability') return { ok: true, value: { available: true } } as const
    if (endpoint === 'voice-availability') return { ok: true, value: { available: false } } as const
    if (endpoint === 'feed') return { ok: true, value: empty } as const
    throw new Error('Unexpected endpoint')
  })
  const oldCall = vi.fn(async (_path: string, endpoint: string) => {
    if (endpoint === 'feed') return { ok: true, value: await old.promise } as const
    return call(_path, endpoint)
  })
  let current = oldCall as typeof oldCall | typeof call
  const channel = connectPrivateFinix(() => ({ rpc: { call: current } }), (listener) => {
    reset = listener
    return () => { reset = undefined }
  })
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  fireEvent.click(await view.findByRole('button', { name: openName }))
  await waitFor(() => { expect(oldCall.mock.calls.some(([, endpoint]) => endpoint === 'feed')).toBe(true) })
  await act(async () => {
    current = call
    reset?.()
    old.resolve({ rows: [{ id: 'stale', text: 'Antiguo', status: 'completed', answer: 'Resultado antiguo' }], truncated: false })
  })
  expect(await view.findByText('Aún no hay mensajes privados.')).toBeTruthy()
  expect(view.queryByText('Resultado antiguo')).toBeNull()
})

it('shows verified Kira status only after the private pane opens and clears it on workspace switch', async () => {
  const finishedAt = '2026-12-07T20:40:00.000Z'
  const call = vi.fn(async (_path: string, endpoint: string, payload: unknown) => {
    if (endpoint === 'availability') return { ok: true, value: { available: true } } as const
    if (endpoint === 'voice-availability') return { ok: true, value: { available: false } } as const
    if (endpoint === 'feed') return { ok: true, value: empty } as const
    if (endpoint === 'handoffs') {
      const rows = (payload as { workspaceId: string }).workspaceId === first ? [
        { id: 'synthetic-1', title: 'Revisar notas sintéticas', status: 'running', nextRunAt: '2026-12-08T00:00:00.000Z', resultAt: finishedAt },
      ] : []
      return { ok: true, value: { rows } } as const
    }
    if (endpoint === 'handoff-result') return { ok: true, value: { text: 'Entrega sintética', truncated: false } } as const
    throw new Error('Unexpected endpoint')
  })
  const channel = connectPrivateFinix(() => ({ rpc: { call } }))
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  const launch = await view.findByRole('button', { name: openName })
  expect(call.mock.calls.some(([, endpoint]) => endpoint === 'handoffs')).toBe(false)
  fireEvent.click(launch)
  fireEvent.click(await view.findByText('Encargos de Kira (1)'))
  expect(await view.findByText('Revisar notas sintéticas: Trabajando')).toBeTruthy()
  expect(view.queryByText('Programado para')).toBeNull()
  expect(call.mock.calls.find(([, endpoint]) => endpoint === 'handoffs')?.[2]).toEqual({ workspaceId: first })
  expect(call.mock.calls.some(([, endpoint]) => endpoint === 'handoff-result')).toBe(false)
  const resultToggle = view.getByRole('button', { name: 'Ver último resultado verificado' })
  resultToggle.focus()
  fireEvent.click(resultToggle)
  expect(await view.findByText('Entrega sintética')).toBeTruthy()
  expect(view.getByRole('button', { name: 'Ocultar resultado' })).toBe(resultToggle)
  expect(document.activeElement).toBe(resultToggle)
  expect(resultToggle.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(resultToggle)
  expect(view.getByRole('button', { name: 'Ver último resultado verificado' })).toBe(resultToggle)
  expect(document.activeElement).toBe(resultToggle)
  expect(resultToggle.getAttribute('aria-expanded')).toBe('false')
  expect(view.queryByText('Entrega sintética')).toBeNull()
  fireEvent.click(resultToggle)
  expect(await view.findByText('Entrega sintética')).toBeTruthy()
  expect(call.mock.calls.find(([, endpoint]) => endpoint === 'handoff-result')?.[2]).toEqual({
    workspaceId: first, taskId: 'synthetic-1', finishedAt,
  })
  view.rerender(<PrivateFinixPane channel={channel} workspaceId={second} visible />)
  expect(view.queryByText('Revisar notas sintéticas: Trabajando')).toBeNull()
  expect(view.queryByText('Entrega sintética')).toBeNull()
})

it('drops unverifiable Kira handoff status and resumes polling after a stalled read', async () => {
  const baseline: { id: string; title: string; status: 'running' | 'completed' }[] = [
    { id: 'initial', title: 'Encargo inicial', status: 'running' },
  ]
  const stalled = Promise.withResolvers<typeof baseline>()
  const handoffs = vi.fn((_workspace: string, _signal: AbortSignal) => stalled.promise)
    .mockResolvedValueOnce(baseline)
    .mockReturnValueOnce(stalled.promise)
    .mockResolvedValueOnce([{ id: 'new', title: 'Estado verificado', status: 'completed' }])
  const channel = { available: vi.fn(async () => true), feed: vi.fn(async () => empty), handoffs, send: vi.fn() }
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  const launcher = await view.findByRole('button', { name: openName })
  vi.useFakeTimers()
  try {
    await act(async () => { fireEvent.click(launcher) })
    fireEvent.click(view.getByText('Encargos de Kira (1)'))
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(view.getByText('Encargo inicial: Trabajando')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(handoffs).toHaveBeenCalledTimes(2)
    const stale = handoffs.mock.calls[1]?.[1]
    await act(async () => { await vi.advanceTimersByTimeAsync(12000) })
    expect(stale?.aborted).toBe(true)
    expect(view.queryByText('Encargo inicial: Trabajando')).toBeNull()
    expect(view.getByText('No se pudieron verificar los encargos de Kira.')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    fireEvent.click(view.getByText('Encargos de Kira (1)'))
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(view.getByText('Estado verificado: Completado')).toBeTruthy()
    await act(async () => { stalled.resolve(baseline) })
    expect(view.queryByText('Encargo inicial: Trabajando')).toBeNull()
    expect(channel.send).not.toHaveBeenCalled()
  } finally {
    view.unmount()
    vi.useRealTimers()
  }
})

it.each(['close', 'hide'] as const)('does not show unverified cached messages or handoffs after %s', async (action) => {
  const oldFeed = { rows: [{ id: 'old', text: 'Mensaje anterior', status: 'queued' as const }], truncated: false }
  const oldHandoffs = [{
    id: 'handoff', title: 'Encargo anterior', status: 'scheduled' as const, nextRunAt: '2026-12-08T00:00:00.000Z',
  }]
  const nextFeed = Promise.withResolvers<typeof oldFeed>()
  const nextHandoffs = Promise.withResolvers<typeof oldHandoffs>()
  const channel = {
    available: vi.fn(async () => true),
    feed: vi.fn(() => nextFeed.promise).mockResolvedValueOnce(oldFeed),
    handoffs: vi.fn(() => nextHandoffs.promise).mockResolvedValueOnce(oldHandoffs),
    send: vi.fn(),
  }
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  fireEvent.click(await view.findByRole('button', { name: openName }))
  expect(await view.findByText('Mensaje anterior')).toBeTruthy()
  fireEvent.click(await view.findByText('Encargos de Kira (1)'))
  expect(await view.findByText('Encargo anterior: En cola')).toBeTruthy()
  const nextRun = view.getByText('Programado para').querySelector('time')
  expect(nextRun?.dateTime).toBe(oldHandoffs[0]?.nextRunAt)
  if (action === 'close') {
    fireEvent.click(view.getByRole('button', { name: 'Cerrar chat privado' }))
    fireEvent.click(view.getByRole('button', { name: openName }))
  } else {
    view.rerender(<PrivateFinixPane channel={channel} workspaceId={first} visible={false} />)
    view.rerender(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  }
  await waitFor(() => { expect(channel.handoffs).toHaveBeenCalledTimes(2) })
  expect(view.queryByText('Mensaje anterior')).toBeNull()
  expect(view.queryByText('Encargo anterior: En cola')).toBeNull()
  await act(async () => {
    nextFeed.resolve(empty)
    nextHandoffs.reject(new Error('Private scheduler diagnostics'))
  })
  expect(await view.findByText('No se pudieron verificar los encargos de Kira.')).toBeTruthy()
  expect(await view.findByText('Aún no hay mensajes privados.')).toBeTruthy()
  expect(view.queryByText('Private scheduler diagnostics')).toBeNull()
})

it('discards a previous handoff result when its disclosure is closed', async () => {
  const resultAt = '2026-12-07T20:40:00.000Z'
  const response = Promise.withResolvers<{ text: string; truncated: boolean }>()
  const handoffResult = vi.fn((_workspace: string, _task: string, _revision: string, _signal: AbortSignal) => response.promise)
    .mockResolvedValueOnce({ text: 'Entrega privada anterior', truncated: false })
  const channel = {
    available: vi.fn(async () => true), feed: vi.fn(async () => empty), send: vi.fn(), handoffResult,
    handoffs: vi.fn(async () => [{
      id: 'legacy', title: 'Revisión de ejemplo', status: 'completed' as const, nextRunAt: resultAt, resultAt,
    }]),
  }
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  fireEvent.click(await view.findByRole('button', { name: openName }))
  const summary = await view.findByText('Encargos de Kira (1)')
  fireEvent.click(summary)
  const buttonName = 'Ver último resultado verificado'
  fireEvent.click(await view.findByRole('button', { name: buttonName }))
  expect(await view.findByText('Entrega privada anterior')).toBeTruthy()
  fireEvent.click(summary)
  await waitFor(() => { expect(view.queryByText('Entrega privada anterior')).toBeNull() })
  fireEvent.click(summary)
  fireEvent.click(await view.findByRole('button', { name: buttonName }))
  const pendingButton = view.getByRole('button', { name: buttonName })
  expect(pendingButton.getAttribute('aria-disabled')).toBe('true')
  expect(view.getByText('Verificando el resultado del encargo…').getAttribute('role')).toBe('status')
  await act(async () => { fireEvent.click(pendingButton) })
  expect(handoffResult).toHaveBeenCalledTimes(2)
  const signal = handoffResult.mock.calls[1]?.[3]
  if (signal === undefined) throw new Error('Missing private result signal')
  fireEvent.click(summary)
  await waitFor(() => { expect(signal.aborted).toBe(true) })
  await act(async () => { response.resolve({ text: 'Entrega tardía', truncated: false }) })
  expect(view.queryByText('Entrega tardía')).toBeNull()
  expect(view.queryByText('Verificando el resultado del encargo…')).toBeNull()
})

it('allows a deliberate retry after a stalled private handoff result', async () => {
  const resultAt = '2026-12-07T20:40:00.000Z'
  const late = Promise.withResolvers<{ text: string; truncated: boolean }>()
  const handoffResult = vi.fn((_workspace: string, _id: string, _at: string, _signal: AbortSignal) => late.promise)
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ text: 'Entrega confirmada', truncated: false })
  const channel = {
    available: vi.fn(async () => true), feed: vi.fn(async () => empty), send: vi.fn(), handoffResult,
    handoffs: vi.fn(async () => [{ id: 'example', title: 'Ejemplo', status: 'completed' as const, resultAt }]),
  }
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  fireEvent.click(await view.findByRole('button', { name: openName }))
  fireEvent.click(await view.findByText('Encargos de Kira (1)'))
  const read = await view.findByRole('button', { name: 'Ver último resultado verificado' })
  vi.useFakeTimers()
  try {
    await act(async () => { fireEvent.click(read) })
    const firstRead = handoffResult.mock.calls[0]
    expect(firstRead?.slice(0, 3)).toEqual([first, 'example', resultAt])
    await act(async () => { await vi.advanceTimersByTimeAsync(12000) })
    expect(firstRead?.[3].aborted).toBe(true)
    expect(view.getByText('No se pudo verificar el resultado de este encargo.')).toBeTruthy()
    expect(handoffResult).toHaveBeenCalledTimes(1)
    await act(async () => { fireEvent.click(read) })
    expect(handoffResult.mock.calls[1]?.slice(0, 3)).toEqual([first, 'example', resultAt])
    expect(view.getByText('Entrega confirmada')).toBeTruthy()
    await act(async () => { late.resolve({ text: 'Entrega vencida', truncated: false }) })
    expect(view.queryByText('Entrega vencida')).toBeNull()
    expect(channel.send).not.toHaveBeenCalled()
  } finally {
    view.unmount()
    vi.useRealTimers()
  }
})

it('hides private projections on explicit workspace denial and rechecks before reopening', async () => {
  const denied = { ok: false, error: { code: 'workspace-not-found', message: 'Synthetic denial', details: { workspaceId: first } } } as const
  const nextRead = Promise.withResolvers<typeof denied>()
  let reads = 0
  const call = vi.fn(async (_channel: string, endpoint: string) => {
    if (endpoint === 'availability') return { ok: true, value: { available: true } } as const
    if (endpoint === 'voice-availability') return { ok: true, value: { available: false } } as const
    if (endpoint === 'handoffs') return { ok: true, value: null } as const
    if (endpoint === 'send') return { ok: true, value: { accepted: true, messageId: 'new' } } as const
    if (endpoint === 'feed') {
      reads += 1
      if (reads === 2) return nextRead.promise
      return { ok: true, value: reads === 1 ? { truncated: false, rows: [
        { id: 'old', text: 'Solicitud anterior', status: 'completed', answer: 'Respuesta privada anterior' },
      ] } : empty } as const
    }
    throw new Error('Unexpected endpoint')
  })
  const channel = connectPrivateFinix(() => ({ rpc: { call } }))
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  fireEvent.click(await view.findByRole('button', { name: openName }))
  expect(await view.findByText('Respuesta privada anterior')).toBeTruthy()
  fireEvent.change(view.getByRole('textbox'), { target: { value: 'Turno nuevo' } })
  fireEvent.click(view.getByRole('button', { name: confirmName }))
  await view.findByText('Mensaje recibido. Esperando respuesta.')
  fireEvent.change(view.getByRole('textbox'), { target: { value: 'Borrador en curso' } })
  await act(async () => { nextRead.resolve(denied); await nextRead.promise })
  expect(view.queryByText('Respuesta privada anterior')).toBeNull()
  expect(view.queryByRole('textbox')).toBeNull()
  fireEvent.click(await view.findByRole('button', { name: 'Comprobar acceso a Finix' }))
  expect(await view.findByText('Aún no hay mensajes privados.')).toBeTruthy()
  expect(view.queryByText('Respuesta privada anterior')).toBeNull()
  expect((view.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Borrador en curso')
  expect(call.mock.calls.filter(([, endpoint]) => endpoint === 'send')).toHaveLength(1)
})

it.each(['handoff-result', 'send', 'speak'] as const)('hides the private pane when a direct %s action loses access', async (action) => {
  const resultAt = '2026-12-07T20:40:00.000Z'
  const call = vi.fn(async (_channel: string, endpoint: string) => {
    if (endpoint === action) {
      return { ok: false, error: { code: 'workspace-not-found', message: 'Synthetic denial', details: { workspaceId: first } } } as const
    }
    if (endpoint === 'availability' || endpoint === 'voice-availability') {
      return { ok: true, value: { available: true } } as const
    }
    if (endpoint === 'feed') return { ok: true, value: { truncated: false, rows: [
      { id: 'old', text: 'Solicitud anterior', status: 'completed', answer: 'Respuesta previa visible' },
    ] } } as const
    if (endpoint === 'handoffs') return { ok: true, value: { rows: [
      { id: 'job', title: 'Encargo ficticio', status: 'completed', nextRunAt: resultAt, resultAt },
    ] } } as const
    throw new Error('Unexpected endpoint')
  })
  const channel = connectPrivateFinix(() => ({ rpc: { call } }))
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  fireEvent.click(await view.findByRole('button', { name: openName }))
  expect(await view.findByText('Respuesta previa visible')).toBeTruthy()
  if (action === 'handoff-result') {
    fireEvent.click(await view.findByText('Encargos de Kira (1)'))
    fireEvent.click(await view.findByRole('button', { name: 'Ver último resultado verificado' }))
  } else if (action === 'speak') {
    fireEvent.click(await view.findByRole('button', { name: 'Escuchar respuesta con Kokoro' }))
  } else {
    fireEvent.change(view.getByRole('textbox'), { target: { value: 'Borrador sintético' } })
    fireEvent.click(view.getByRole('button', { name: confirmName }))
  }
  expect(await view.findByRole('button', { name: 'Comprobar acceso a Finix' })).toBeTruthy()
  expect(view.queryByText('Respuesta previa visible')).toBeNull()
  expect(view.queryByText('Encargo ficticio: Completado')).toBeNull()
  expect(view.queryByRole('textbox')).toBeNull()
  expect(call.mock.calls.filter(([, endpoint]) => endpoint === action)).toHaveLength(1)
})

it('clears private history when the delayed Kokoro availability check reports workspace denial', async () => {
  const denied = { ok: false, error: { code: 'workspace-not-found', message: 'Synthetic denial', details: { workspaceId: first } } } as const
  const voice = Promise.withResolvers<typeof denied>()
  const call = vi.fn(async (_channel: string, endpoint: string) => {
    if (endpoint === 'availability') return { ok: true, value: { available: true } } as const
    if (endpoint === 'voice-availability') return voice.promise
    if (endpoint === 'feed') return { ok: true, value: { truncated: false, rows: [
      { id: 'private', text: 'Encargo sintético', status: 'completed', answer: 'Respuesta anterior al cambio de acceso' },
    ] } } as const
    if (endpoint === 'handoffs') return { ok: true, value: null } as const
    throw new Error('Unexpected endpoint')
  })
  const channel = connectPrivateFinix(() => ({ rpc: { call } }))
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  fireEvent.click(await view.findByRole('button', { name: openName }))
  expect(await view.findByText('Respuesta anterior al cambio de acceso')).toBeTruthy()
  await act(async () => { voice.resolve(denied) })
  expect(view.getByRole('button', { name: 'Comprobar acceso a Finix' })).toBeTruthy()
  expect(view.queryByText('Respuesta anterior al cambio de acceso')).toBeNull()
  expect(view.queryByRole('textbox')).toBeNull()
  expect(call.mock.calls.some(([, endpoint]) => endpoint === 'speak' || endpoint === 'send')).toBe(false)
})

it('ignores an interrupted acknowledgement after access is denied and keeps the same retry attempt', async () => {
  const feed = Promise.withResolvers<typeof empty>()
  const obsolete = Promise.withResolvers<string>()
  const send = vi.fn(async (_workspace: string, _text: string, _attempt: string, _signal: AbortSignal) => 'confirmed')
    .mockImplementationOnce(() => obsolete.promise)
  const channel = {
    available: vi.fn(async () => true),
    feed: vi.fn(async () => empty).mockImplementationOnce(() => feed.promise),
    send,
  }
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  fireEvent.click(await view.findByRole('button', { name: openName }))
  fireEvent.change(view.getByRole('textbox'), { target: { value: 'Encargo sintético pendiente' } })
  fireEvent.click(view.getByRole('button', { name: confirmName }))
  const original = send.mock.calls[0]
  expect(original).toBeDefined()
  expect(view.getByText('Enviando a Finix…').getAttribute('role')).toBe('status')
  expect(view.queryByText('Mensaje recibido. Esperando respuesta.')).toBeNull()
  await act(async () => { feed.reject(new FinixWorkspaceUnavailableError()) })
  const recheck = await view.findByRole('button', { name: 'Comprobar acceso a Finix' })
  expect(original?.[3].aborted).toBe(true)
  await act(async () => { obsolete.resolve('acuse-obsoleto') })
  fireEvent.click(recheck)
  expect((await view.findByRole('alert')).textContent).toContain('Conservé tu borrador')
  expect((view.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Encargo sintético pendiente')
  fireEvent.click(view.getByRole('button', { name: confirmName }))
  expect(await view.findByText('Mensaje recibido. Esperando respuesta.')).toBeTruthy()
  expect(view.queryByText('Enviando a Finix…')).toBeNull()
  expect(send.mock.calls[1]?.slice(0, 3)).toEqual(original?.slice(0, 3))
})

it('keeps keyboard focus in the private pane and returns it on Escape', async () => {
  const channel = { available: vi.fn(async () => true), feed: vi.fn(async () => empty), send: vi.fn() }
  const view = render(<PrivateFinixPane channel={channel} workspaceId={first} visible />)
  const launcher = await view.findByRole('button', { name: openName })
  launcher.focus()
  fireEvent.click(launcher)
  const close = view.getByRole('button', { name: 'Cerrar chat privado' })
  expect(document.activeElement).toBe(close)
  const input = view.getByRole('textbox') as HTMLTextAreaElement
  input.focus()
  fireEvent.change(input, { target: { value: 'Borrador sintético' } })
  fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
  expect(document.activeElement).toBe(input)
  fireEvent.keyDown(input, { key: 'Escape' })
  const reopenedLauncher = view.getByRole('button', { name: openName })
  expect(document.activeElement).toBe(reopenedLauncher)
  fireEvent.click(reopenedLauncher)
  expect((view.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Borrador sintético')
  expect(channel.send).not.toHaveBeenCalled()
})
