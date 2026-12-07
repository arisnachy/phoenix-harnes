// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenClawConversationSnapshot } from '@phoenix-ai/dsh-api-remotes/client'
import { OpenClawEnginePanel } from '../src/client/OpenClawEnginePanel.tsx'
import type { McpRegistryClient } from '../src/client/AuthorizationPanel.tsx'

const direct: OpenClawConversationSnapshot = {
  config: { mode: 'direct', agent: 'fixture-agent', port: 18789 },
  phase: 'idle', thread: 'fixture-thread', messages: [], partial: '',
}

function registry(openClawConversation = vi.fn<NonNullable<McpRegistryClient['openClawConversation']>>(async () => direct)) {
  return {
    search: vi.fn(), state: vi.fn(), install: vi.fn(),
    openClawConversation,
    configureOpenClawEngine: vi.fn<NonNullable<McpRegistryClient['configureOpenClawEngine']>>(),
    checkOpenClawEngine: vi.fn<NonNullable<McpRegistryClient['checkOpenClawEngine']>>(),
    sendOpenClawConversation: vi.fn<NonNullable<McpRegistryClient['sendOpenClawConversation']>>(),
    newOpenClawConversation: vi.fn<NonNullable<McpRegistryClient['newOpenClawConversation']>>(),
    cancelOpenClawConversation: vi.fn<NonNullable<McpRegistryClient['cancelOpenClawConversation']>>(),
  } satisfies McpRegistryClient
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const composer = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to OpenClaw' })
const settle = async () => { await act(async () => {}) }
const poll = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(1000) }) }

describe('OpenClaw engine panel', () => {
  it('shows no engine before a Host snapshot and exposes only reported capabilities', async () => {
    const { rerender } = render(<OpenClawEnginePanel />)
    expect(screen.queryByRole('region')).toBeNull()
    const load = vi.fn<NonNullable<McpRegistryClient['openClawConversation']>>()
      .mockRejectedValueOnce(new Error('private diagnostic'))
      .mockResolvedValueOnce(direct)
    const bare = { search: vi.fn(), state: vi.fn(), install: vi.fn(), openClawConversation: load }
    rerender(<OpenClawEnginePanel registry={{ search: bare.search, state: bare.state, install: bare.install }} />)
    expect(screen.queryByRole('region')).toBeNull()
    rerender(<OpenClawEnginePanel registry={bare} />)
    await settle()
    expect(screen.queryByRole('region')).toBeNull()
    await poll()
    expect(screen.getByRole('status').textContent).toBe('OpenClaw connection state unavailable')
    fireEvent.change(composer(), { target: { value: 'Test' } })
    expect(button('Send to OpenClaw').disabled).toBe(true)
    expect(button('Verify connection').disabled).toBe(true)
    expect(button('New thread').disabled).toBe(true)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'native' } })
    expect(button('Save engine').disabled).toBe(true)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('persists explicit settings changes and verifies the connection through the configured bridge', async () => {
    const native = { ...direct, config: { ...direct.config, mode: 'native' } } as const
    const hybrid = { ...direct, config: { mode: 'hybrid', agent: 'other-agent', port: 18800 } } as const
    const client = registry(vi.fn(async () => native))
    client.configureOpenClawEngine.mockResolvedValue(hybrid)
    client.checkOpenClawEngine.mockResolvedValueOnce({ available: true }).mockResolvedValueOnce({ available: false })
      .mockRejectedValueOnce(new Error('private Gateway response'))
    render(<OpenClawEnginePanel registry={client} />)
    await settle()
    expect(button('Verify connection').disabled).toBe(true)
    expect(button('Save engine').disabled).toBe(true)
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'hybrid' } })
    fireEvent.change(screen.getByLabelText('Dedicated OpenClaw agent ID'), { target: { value: 'other-agent' } })
    fireEvent.change(screen.getByLabelText('Local Gateway / SSH tunnel port'), { target: { value: '18800' } })
    fireEvent.click(button('Save engine'))
    await settle()
    expect(client.configureOpenClawEngine).toHaveBeenCalledExactlyOnceWith(hybrid.config)
    expect(button('Save engine').disabled).toBe(true)
    expect(screen.getByText(/Restart PHOENIX to register/u)).toBeDefined()
    for (const message of ['Agent verified by Gateway', 'Agent unavailable', 'Gateway verification failed']) {
      fireEvent.click(button('Verify connection'))
      await settle()
      expect(screen.getByRole('status').textContent).toBe(message)
    }
  })

  it('uses the latest overlapping status, displays running output and exposes cancel only when running', async () => {
    const older = Promise.withResolvers<OpenClawConversationSnapshot>()
    const client = registry()
    const running = { ...direct, phase: 'running', messages: [
      { role: 'user', text: 'Pregunta de prueba' }, { role: 'assistant', text: 'Respuesta de prueba' },
    ], partial: '' } as const
    client.openClawConversation.mockReturnValueOnce(older.promise)
      .mockResolvedValueOnce(running).mockResolvedValueOnce({ ...running, partial: 'En progreso' })
    client.cancelOpenClawConversation.mockResolvedValue({ ...direct, phase: 'failed' })
    render(<OpenClawEnginePanel registry={client} />)
    await settle()
    await poll()
    expect(screen.getByText('Running…')).toBeDefined()
    expect(screen.getByText('Pregunta de prueba')).toBeDefined()
    expect(screen.getByText('Respuesta de prueba')).toBeDefined()
    expect(composer().disabled).toBe(true)
    await act(async () => { older.resolve(direct) })
    expect(button('Cancel').disabled).toBe(false)
    await poll()
    expect(screen.getByText('En progreso')).toBeDefined()
    fireEvent.click(button('Cancel'))
    await settle()
    expect(client.cancelOpenClawConversation).toHaveBeenCalledOnce()
    expect(screen.getByRole('alert').textContent).toContain('before submission')
  })

  it('coalesces double clicks and pauses polling until the action settles', async () => {
    const pending = Promise.withResolvers<OpenClawConversationSnapshot>()
    const client = registry()
    client.newOpenClawConversation.mockReturnValueOnce(pending.promise)
    render(<OpenClawEnginePanel registry={client} />)
    await settle()
    const start = button('New thread')
    act(() => { start.click(); start.click() })
    expect(start.disabled).toBe(true)
    await poll()
    expect(client.openClawConversation).toHaveBeenCalledOnce()
    expect(client.newOpenClawConversation).toHaveBeenCalledOnce()
    await act(async () => { pending.reject(new Error('private Gateway response')) })
    expect(start.disabled).toBe(false)
    expect(screen.getByRole('status').textContent).toMatch(/not confirmed/u)
    expect(screen.queryByText('private Gateway response')).toBeNull()
    await poll()
    expect(client.openClawConversation).toHaveBeenCalledTimes(2)
  })

  it('keeps an unconfirmed send blocked even when an older status read returns afterwards', async () => {
    const old = Promise.withResolvers<OpenClawConversationSnapshot>()
    const client = registry()
    client.openClawConversation.mockResolvedValueOnce(direct).mockReturnValueOnce(old.promise)
    client.sendOpenClawConversation.mockResolvedValueOnce({ ...direct, phase: 'unconfirmed' })
    render(<OpenClawEnginePanel registry={client} />)
    await settle()
    await poll()
    fireEvent.change(composer(), { target: { value: 'Read the fixture status' } })
    fireEvent.click(button('Send to OpenClaw'))
    await settle()
    expect(screen.getByRole('alert').textContent).toContain('Previous run not confirmed')
    expect(client.sendOpenClawConversation).toHaveBeenCalledExactlyOnceWith({
      thread: direct.thread, text: 'Read the fixture status',
    })
    await act(async () => { old.resolve(direct) })
    expect(screen.getByRole('alert').textContent).toContain('Previous run not confirmed')
    expect(composer().disabled).toBe(true)
    expect(button('Send to OpenClaw').disabled).toBe(true)
  })
})
