// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IApiClient } from '@phoenix-ai/dsh-api-remotes/client'
import { CodexAuthRecovery, isCodexAuthFailure } from '../src/client/chat/CodexAuthRecovery.tsx'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('Codex missing credential recovery', () => {
  it('recognizes the exact native Codex failure, not unrelated provider failures', () => {
    expect(isCodexAuthFailure('MISSING_CREDENTIAL',
      'Codex did not expose a usable ChatGPT session token. Run "codex login" again.')).toBe(true)
    expect(isCodexAuthFailure('MISSING_CREDENTIAL', 'Another provider needs a key')).toBe(false)
    expect(isCodexAuthFailure('RATE_LIMIT', 'Codex upstream failed')).toBe(false)
  })

  it.each(['header', 'body'])('opens native ChatGPT authorization only after an explicit user click; %s closes it', async (which) => {
    const begin = vi.fn(async () => ({
      rpcId: 'codex-1',
      result: { ok: true as const, value: { attemptId: 'native-1', status: 'pending' as const } },
    }))
    const status = vi.fn(() => new Promise<never>(() => undefined))
    const cancel = vi.fn(async () => ({
      rpcId: 'codex-2',
      result: { ok: true as const, value: { cancelled: true } },
    }))
    const onClose = vi.fn()
    const api = { begin, status, cancel } as unknown as IApiClient['authorization']
    render(<CodexAuthRecovery api={api} open onClose={onClose} />)

    expect(screen.getByRole('dialog', { name: 'Conectar ChatGPT con Codex' })).toBeDefined()
    expect(begin).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión con ChatGPT' }))
    await waitFor(() => {
      expect(begin).toHaveBeenCalledWith({ key: 'subagent-codex/account', method: 'oauth' })
    })
    await waitFor(() => {
      expect(screen.getByText('Preparando el enlace seguro de ChatGPT…')).toBeDefined()
    })
    const closers = screen.getAllByRole('button', { name: 'Cerrar' })
    expect(closers).toHaveLength(2)
    const closer = closers.find(button => (which === 'body') === (button.textContent === 'Cerrar'))
    expect(closer).toBeDefined()
    fireEvent.click(closer!)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(cancel).toHaveBeenCalledWith({ attemptId: 'native-1' })
  })

  it('cancels a late authorization attempt when closed while the Host is preparing it', async () => {
    let resolveBegin!: (response: { rpcId: string; result: { ok: true; value: { attemptId: string; status: 'pending' } } }) => void
    const begin = vi.fn(() => new Promise<Parameters<typeof resolveBegin>[0]>((resolve) => { resolveBegin = resolve }))
    const status = vi.fn(() => new Promise<never>(() => undefined))
    const cancel = vi.fn(async () => ({
      rpcId: 'cancel',
      result: { ok: true as const, value: { cancelled: true } },
    }))
    const onClose = vi.fn()
    const api = { begin, status, cancel } as unknown as IApiClient['authorization']
    const view = render(<CodexAuthRecovery api={api} open onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión con ChatGPT' }))
    expect(begin).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText('Cerrar', { selector: 'button' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    view.rerender(<CodexAuthRecovery api={api} open={false} onClose={onClose} />)
    resolveBegin({ rpcId: 'late', result: { ok: true, value: { attemptId: 'late-1', status: 'pending' } } })
    await waitFor(() => expect(cancel).toHaveBeenCalledWith({ attemptId: 'late-1' }))
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(status).not.toHaveBeenCalled()
    view.rerender(<CodexAuthRecovery api={api} open onClose={onClose} />)
    expect((screen.getByRole('button', { name: 'Iniciar sesión con ChatGPT' }) as HTMLButtonElement).disabled).toBe(false)
    expect(begin).toHaveBeenCalledTimes(1)
  })
})
