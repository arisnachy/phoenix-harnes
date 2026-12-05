// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ClawHubCatalogSnapshot, ClawHubState } from '@phoenix-ai/dsh-api-remotes/client'
import type { McpRegistryClient } from '../src/client/AuthorizationPanel.tsx'
import { ClawHubConnectorStore } from '../src/client/ClawHubConnectorStore.tsx'
import type { ConnectorKey } from '../src/client/connectors-locales.ts'

afterEach(cleanup)

const t = (key: ConnectorKey): string => key
const runtime: ClawHubState = {
  cli: 'managed', cliStatus: 'ready', openclaw: 'available',
  skillsDirectory: '/synthetic/skills', pluginExecution: 'openclaw-runtime',
}

function result(name: string): ClawHubCatalogSnapshot {
  return {
    source: 'clawhub', family: 'code-plugin',
    items: [{ name, displayName: name, description: 'Synthetic fixture', version: '1.0.0',
      family: 'code-plugin', official: false, installed: false }],
  }
}

function registry(catalog: NonNullable<McpRegistryClient['clawHubCatalog']>): McpRegistryClient {
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected host action') }
  return { search: unexpected, state: unexpected, install: unexpected,
    clawHubState: async () => runtime, clawHubCatalog: catalog }
}

it('drops prior catalog and runtime readiness after losing the Host bridge', async () => {
  const client = registry(async () => result('fixture-plugin'))
  const view = render(<ClawHubConnectorStore registry={client} t={t} connectedIds={[]} />)
  expect(await screen.findByText('fixture-plugin', { selector: 'strong' })).toBeTruthy()
  expect(await screen.findByText('storeCliReady')).toBeTruthy()

  view.rerender(<ClawHubConnectorStore t={t} connectedIds={[]} />)
  expect(screen.getByRole('alert').textContent).toBe('storeUnavailable')
  expect(screen.queryByText('fixture-plugin', { selector: 'strong' })).toBeNull()
  expect(screen.queryByText('storeCliReady')).toBeNull()
})

it('uses the trimmed search and ignores a stale response arriving afterward', async () => {
  let finishInitial: (value: ClawHubCatalogSnapshot) => void = () => {}
  const initial = new Promise<ClawHubCatalogSnapshot>((resolve) => { finishInitial = resolve })
  const catalog = vi.fn<NonNullable<McpRegistryClient['clawHubCatalog']>>()
    .mockReturnValueOnce(initial).mockResolvedValueOnce(result('new-listing'))
  render(<ClawHubConnectorStore registry={registry(catalog)} t={t} connectedIds={[]} />)

  expect(screen.getByText('storeLoading')).toBeTruthy()
  fireEvent.change(screen.getByRole('searchbox', { name: 'storeSearch' }), { target: { value: '  new  ' } })
  fireEvent.click(screen.getByRole('button', { name: 'storeSearchAction' }))
  expect(await screen.findByText('new-listing', { selector: 'strong' })).toBeTruthy()
  expect(catalog).toHaveBeenLastCalledWith({ family: 'code-plugin', query: 'new', officialOnly: false, limit: 24 })
  await act(async () => { finishInitial(result('old-listing')); await initial })
  expect(screen.queryByText('old-listing', { selector: 'strong' })).toBeNull()
})

it('keeps the registry receiver when retrying after an unavailable catalog', async () => {
  const catalog = vi.fn<NonNullable<McpRegistryClient['clawHubCatalog']>>()
    .mockRejectedValueOnce(new Error('Synthetic catalog outage')).mockResolvedValueOnce(result('recovered-listing'))
  const client = registry(async function (this: McpRegistryClient, request) {
    if (this !== client) throw new Error('Lost the Host registry receiver')
    return catalog(request)
  })
  render(<ClawHubConnectorStore registry={client} t={t} connectedIds={[]} />)
  expect((await screen.findByRole('alert')).textContent).toBe('storeUnavailable')
  expect(catalog).toHaveBeenCalledOnce()

  fireEvent.click(screen.getByRole('button', { name: 'storeReload' }))
  expect(await screen.findByText('recovered-listing', { selector: 'strong' })).toBeTruthy()
  expect(catalog).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('does not dispatch an installation when the local runtime reports unavailable', async () => {
  const client = registry(async () => result('fixture-plugin'))
  client.clawHubState = async () => ({ ...runtime, openclaw: 'missing', pluginExecution: 'not-configured' })
  const install = vi.fn(async (): Promise<never> => { throw new Error('Unexpected installation') })
  client.clawHubInstallPackage = install
  render(<ClawHubConnectorStore registry={client} t={t} connectedIds={[]} />)
  const button = await screen.findByRole<HTMLButtonElement>('button', { name: 'storeNativeInstall' })
  expect(button.disabled).toBe(true)
  fireEvent.click(button)
  expect(install).not.toHaveBeenCalled()
})

it('sends the selected family and official filter to the Host without keeping the previous query', async () => {
  const catalog = vi.fn<NonNullable<McpRegistryClient['clawHubCatalog']>>(async ({ family }) => ({
    source: 'clawhub', family, items: [],
  }))
  render(<ClawHubConnectorStore registry={registry(catalog)} t={t} connectedIds={[]} />)
  expect(await screen.findByText('storeEmpty')).toBeTruthy()
  const search = screen.getByRole<HTMLInputElement>('searchbox', { name: 'storeSearch' })
  fireEvent.change(search, { target: { value: 'previous query' } })
  fireEvent.click(screen.getByRole('button', { name: 'storeSearchAction' }))
  fireEvent.click(screen.getByRole('button', { name: 'storeSkills' }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'storeOfficial' }))
  await screen.findByText('storeEmpty')
  expect(search.value).toBe('')
  expect(catalog).toHaveBeenLastCalledWith({ family: 'skill', query: '', officialOnly: true, limit: 24 })
})

it('does not request a permission for a tool the Host has not imported', async () => {
  const client = registry(async () => result('fixture-plugin'))
  client.openClawPluginTools = async () => ({
    inspectionAvailable: true,
    gatewayCredentialConfigured: false,
    plugins: [{ id: 'fixture-plugin', enabled: true, loaded: false, status: 'enabled' }],
    tools: [{ pluginId: 'fixture-plugin', name: 'fixture_read', imported: false, enabled: true, approved: false }],
  })
  const approve = vi.fn(async (): Promise<never> => { throw new Error('Unexpected routing permission') })
  client.setOpenClawPluginTool = approve
  render(<ClawHubConnectorStore registry={client} t={t} connectedIds={[]} />)
  const button = await screen.findByRole<HTMLButtonElement>('button', { name: 'storeRoutingAllow' })
  expect(button.disabled).toBe(true)
  fireEvent.click(button)
  expect(approve).not.toHaveBeenCalled()
  expect(screen.getByText('storeRoutingMissingToken')).toBeTruthy()
  expect(screen.getByText('storePluginNeedsRuntime')).toBeTruthy()
})

it('shows installed native-duplicate resources without offering another installation', async () => {
  const standard = result('fixture-plugin')
  const alreadyInstalled = {
    ...standard.items[0]!,
    name: 'fixture-owner/google-workspace', displayName: 'Installed workspace fixture', installed: true,
  }
  const client = registry(async () => ({
    ...standard,
    items: [...standard.items, alreadyInstalled,
      { ...alreadyInstalled, name: 'new-owner/google-workspace', displayName: 'Uninstalled workspace fixture', installed: false }],
  }))
  const install = vi.fn(async (): Promise<never> => { throw new Error('Unexpected installation') })
  client.clawHubInstallPackage = install
  render(<ClawHubConnectorStore registry={client} t={t} connectedIds={[]} />)
  const item = await screen.findByText('Installed workspace fixture', { selector: 'strong' })
  expect(item.closest('article')?.querySelector('button')?.disabled).toBe(true)
  expect(screen.queryByText('Uninstalled workspace fixture')).toBeNull()
  expect((await screen.findByRole('button', { name: 'storeNativeInstalledStatus' })).hasAttribute('disabled')).toBe(true)
  expect(install).not.toHaveBeenCalled()
})

it('increases the requested page only to the catalog cap', async () => {
  const standard = result('fixture-plugin')
  const catalog = vi.fn<NonNullable<McpRegistryClient['clawHubCatalog']>>(async ({ limit = 0 }) => ({
    ...standard,
    items: Array.from({ length: limit }, (_, index) => ({
      ...standard.items[0]!, name: `fixture-${index}`, displayName: `Fixture ${index}`,
    })),
  }))
  render(<ClawHubConnectorStore registry={registry(catalog)} t={t} connectedIds={[]} />)
  fireEvent.click(await screen.findByRole('button', { name: 'storeShowMore' }))
  await screen.findByText('Fixture 47', { selector: 'strong' })
  fireEvent.click(screen.getByRole('button', { name: 'storeShowMore' }))
  await screen.findByText('Fixture 59', { selector: 'strong' })
  expect(screen.queryByRole('button', { name: 'storeShowMore' })).toBeNull()
  expect(catalog.mock.calls.map(([params]) => params.limit)).toEqual([24, 48, 60])
})

it.each([false, true])('reports the simulated skill install outcome (success: %s)', async (success) => {
  const base = result('fixture-skill')
  const client = registry(async ({ family }) => ({
    ...base, family,
    items: family === 'skill' ? [{ ...base.items[0]!, family }] : [],
  }))
  const install: NonNullable<McpRegistryClient['clawHubInstallSkill']> = async (request) => {
    if (!success) throw new Error('Synthetic installation failure')
    return { ...request, status: 'installed-skill', detail: 'Synthetic receipt' }
  }
  const installSkill = vi.fn(install)
  client.clawHubInstallSkill = installSkill
  render(<ClawHubConnectorStore registry={client} t={t} connectedIds={[]} />)
  fireEvent.click(screen.getByRole('button', { name: 'storeSkills' }))
  fireEvent.click(await screen.findByRole('button', { name: 'storeInstall' }))
  expect(await screen.findByText(success ? 'storeInstalled' : 'storeInstallFailed')).toBeTruthy()
  expect(installSkill).toHaveBeenCalledExactlyOnceWith({ name: 'fixture-skill', family: 'skill' })
})

it.each([false, true])('reports the simulated local CLI preparation outcome (success: %s)', async (success) => {
  const client = registry(async () => result('fixture-plugin'))
  const prepare: NonNullable<McpRegistryClient['prepareClawHubCli']> = async () => {
    if (!success) throw new Error('Synthetic CLI failure')
    return runtime
  }
  const prepareCli = vi.fn(prepare)
  client.prepareClawHubCli = prepareCli
  render(<ClawHubConnectorStore registry={client} t={t} connectedIds={[]} />)
  fireEvent.click(screen.getByRole('button', { name: 'storeCliRepair' }))
  expect(await screen.findByText(success ? 'storeCliRepairSuccess' : 'storeCliRepairError')).toBeTruthy()
  expect(prepareCli).toHaveBeenCalledOnce()
})
