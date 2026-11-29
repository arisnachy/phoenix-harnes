// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import { CliAccountsSection, type CliAccountsSectionProps } from '../src/client/CliAccountsSection.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
describe('live CLI accounts', () => {
  it('shows installation and saved authorization without a new install prompt', async () => {
    const list = vi.fn(async () => ({ result: { ok: true, value: { entries: [
      { key: 'llm-pi-ai/google-account', label: 'Antigravity', methods: [{ id: 'cli', label: 'Install and connect' }], stored: { kind: 'grant' }, cliRuntime: 'installed' },
    ] } } }))
    render(<CliAccountsSection api={{ list } as unknown as CliAccountsSectionProps['api']} t={key => en[key]} />)
    expect(await screen.findByText(en.cliInstalled)).toBeTruthy()
    expect(screen.getByText(en.cliStored)).toBeTruthy()
    expect(screen.queryByText('Install and connect')).toBeNull()
    expect(list).toHaveBeenCalledWith({ includeCliRuntime: true })
    fireEvent.click(screen.getByRole('button', { name: en.cliManageAccount }))
    expect(screen.getByRole('button', { name: en.cliReconnect })).toBeTruthy()
  })
  it('does not invent installation from a stored authorization', async () => {
    const list = vi.fn(async () => ({ result: { ok: true, value: { entries: [
      { key: 'subagent-codex/account', label: 'Codex', methods: [{ id: 'oauth', label: 'Sign in' }], stored: { kind: 'grant' }, cliRuntime: 'unknown' },
    ] } } }))
    render(<CliAccountsSection api={{ list } as unknown as CliAccountsSectionProps['api']} t={key => en[key]} />)
    expect(await screen.findByText(en.cliInstallUnknown)).toBeTruthy()
    expect(screen.getByText(en.cliStored)).toBeTruthy()
    expect(screen.queryByText(en.cliInstalled)).toBeNull()
    expect(screen.queryByText(en.cliNotInstalled)).toBeNull()
  })

  it('renders only registered CLI and native Codex account routes', async () => {
    const list = vi.fn(async () => ({ result: { ok: true, value: { entries: [
      { key: 'subagent-codex/account', label: 'Codex native', methods: [{ id: 'oauth', label: 'Sign in' }] },
      { key: 'llm-pi-ai/cli-provider', label: 'CLI provider', methods: [{ id: 'cli', label: 'Connect CLI' }] },
      { key: 'api-only', label: 'API only', methods: [{ id: 'api', label: 'API key' }] },
    ] } } }))
    render(<CliAccountsSection api={{ list } as unknown as CliAccountsSectionProps['api']} t={key => en[key]} />)
    expect(await screen.findByText('Codex native')).toBeTruthy()
    expect(screen.getByText('CLI provider')).toBeTruthy()
    expect(screen.queryByText('API only')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.cliRefresh }))
    expect(list).toHaveBeenCalledTimes(2)
  })
  it('reports catalog failure instead of inventing connected agents', async () => {
    const list = vi.fn(async () => ({ result: { ok: false } }))
    render(<CliAccountsSection api={{ list } as unknown as CliAccountsSectionProps['api']} t={key => en[key]} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en.cliError)
    expect(screen.queryByText('Codex native')).toBeNull()
  })
})
