// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PhoenixLocalPanel } from '../src/client/PhoenixLocalPanel.tsx'
import type { PhoenixLocalModelClient, PhoenixLocalModelSnapshot } from '../src/client/PhoenixLocalPanel.tsx'
import { localEn } from '../src/client/phoenix-local-locales.ts'

afterEach(cleanup)

const t = (key: keyof typeof localEn): string => localEn[key]

function snapshot(overrides: Partial<PhoenixLocalModelSnapshot> = {}): PhoenixLocalModelSnapshot {
  return {
    mode: 'on-demand',
    selectedModelId: 'gemma-4-e2b-it-q4-0',
    installedModelIds: [],
    phase: 'not-installed',
    catalog: [{
      id: 'gemma-4-e2b-it-q4-0',
      displayName: 'Gemma 4 E2B-it Q4_0',
      sizeBytes: 2_841_481_184,
      estimatedRamBytes: 6_000_000_000,
      contextWindow: 131072,
      maxTokens: 2048,
      recommended: true,
    }, {
      id: 'qwen3.5-4b-q4-k-m',
      displayName: 'Qwen3.5-4B Q4_K_M',
      sizeBytes: 3_013_027_808,
      estimatedRamBytes: 8_500_000_000,
      contextWindow: 262144,
      maxTokens: 2048,
      recommended: false,
    }],
    ...overrides,
  }
}

function client(initial = snapshot()): PhoenixLocalModelClient & { calls: Record<string, ReturnType<typeof vi.fn>> } {
  let current = initial
  const calls = {
    state: vi.fn(async () => current),
    install: vi.fn(async (modelId: string) => {
      current = snapshot({ ...current, selectedModelId: modelId, installedModelIds: [modelId], phase: 'ready' })
      return current
    }),
    start: vi.fn(async () => {
      current = snapshot({ ...current, installedModelIds: [current.selectedModelId], phase: 'running' })
      return current
    }),
    stop: vi.fn(async () => {
      current = snapshot({ ...current, installedModelIds: [current.selectedModelId], phase: 'ready' })
      return current
    }),
    uninstall: vi.fn(async (modelId: string) => {
      const remaining = current.installedModelIds.filter(id => id !== modelId)
      current = snapshot({ ...current, installedModelIds: remaining, phase: remaining.includes(current.selectedModelId) ? 'ready' : 'not-installed' })
      return current
    }),
    setThinking: vi.fn(async (thinking: boolean | string | null) => {
      current = snapshot({ ...current, thinking })
      return current
    }),
    setMode: vi.fn(async (mode: PhoenixLocalModelSnapshot['mode']) => {
      current = snapshot({ ...current, mode })
      return current
    }),
    setDefaultModel: vi.fn(async (modelId: string) => {
      current = snapshot({ ...current, selectedModelId: modelId })
      return current
    }),
  }
  return { ...calls, calls }
}

describe('PhoenixLocalPanel', () => {
  it('lets a discovered RustingStrata model be unlinked without selecting or deleting it', async () => {
    const id = 'rustingstrata:gguf-example'
    const base = snapshot()
    const local = client(snapshot({ phase: 'ready', rustingStrataInstalledModelIds: [id],
      catalog: [...base.catalog, { ...base.catalog[0]!, id, backend: 'rustingstrata', displayName: 'Shared GGUF' }],
    }))
    render(<PhoenixLocalPanel client={local} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Unlink Shared GGUF' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Shared GGUF' })
    expect(dialog.textContent).toContain('No model files will be deleted.')
    expect(local.calls['uninstall']).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Unlink' }))
    await waitFor(() => { expect(local.calls['uninstall']).toHaveBeenCalledWith(id) })
    expect(local.calls['setDefaultModel']).not.toHaveBeenCalled()
  })


  it('shows RustingStrata runtime readings without inventing missing telemetry', async () => {
    const id = 'rustingstrata:qwen'
    const local = client(snapshot({
      selectedModelId: id, installedModelIds: [id], rustingStrataInstalledModelIds: [id], phase: 'running',
      catalog: [{ id, backend: 'rustingstrata', displayName: 'Qwen RustingStrata', runtimeVersion: '1.8.5', sizeBytes: 1,
        estimatedRamBytes: 0, contextWindow: 200000, maxTokens: 1024, recommended: false }],
      rustingStrataTelemetry: { backend: 'cuda', contextWindow: 200000, vramUsedBytes: 2 ** 30,
        ramCapBytes: 2 ** 31, expertHits: 95, expertMisses: 5, lastRates: { decode: 82 } },
    }))
    render(<div data-phoenix-settings-page="models-local"><PhoenixLocalPanel client={local} t={t} /></div>)
    fireEvent.click(await screen.findByRole('button', { name: localEn.studioTabRuntime }))
    expect(await screen.findByText('CUDA · Context:')).toBeTruthy()
    expect(screen.getByText('GPU VRAM:')).toBeTruthy()
    expect(screen.getByText('RAM max:')).toBeTruthy()
    expect(screen.getByText('Expert cache (hits / misses):').parentElement?.textContent).toContain('95 / 5')
    expect(screen.getByText('Decode:').parentElement?.textContent).toContain('82 tok/s')
    expect(screen.queryByText('Prefill:')).toBeNull()
  })

  it('uninstalls the exact row without changing the active model or deleting before confirmation', async () => {
    const local = client(snapshot({ installedModelIds: ['gemma-4-e2b-it-q4-0', 'qwen3.5-4b-q4-k-m'], phase: 'running' }))
    render(<div data-phoenix-settings-page="models-local"><PhoenixLocalPanel client={local} t={t} /></div>)
    fireEvent.click(await screen.findByRole('button', { name: localEn.studioUninstallModel.replace('{model}', 'Qwen3.5-4B Q4_K_M') }))
    expect(local.calls.uninstall).not.toHaveBeenCalled()
    const confirmation = screen.getByRole('alertdialog', { name: 'Qwen3.5-4B Q4_K_M' })
    fireEvent.click(within(confirmation).getByRole('button', { name: localEn.uninstallConfirm }))
    await waitFor(() => { expect(local.calls.uninstall).toHaveBeenCalledWith('qwen3.5-4b-q4-k-m') })
    expect(local.calls.setDefaultModel).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /^Gemma 4 E2B-it Q4_0/ }).getAttribute('aria-pressed')).toBe('true')
  })
  it('distinguishes Ollama deletion from unlinking and allows confirmed removal while running', async () => {
    const id = 'ollama:gemma4:e2b'
    const initial = snapshot({ selectedModelId: id, phase: 'running', installedModelIds: [id], ollamaInstalledModelIds: [id],
      catalog: [{ id, backend: 'ollama', displayName: 'Gemma Ollama', sizeBytes: 2000, estimatedRamBytes: 5000, contextWindow: 8192, maxTokens: 1024, recommended: true }] })
    const local = client(initial)
    const remove = vi.fn(async () => snapshot())
    local.removeFromOllama = remove
    render(<div data-phoenix-settings-page="models-local"><PhoenixLocalPanel client={local} t={t} /></div>)
    const deleteButton = await screen.findByRole<HTMLButtonElement>('button', { name: localEn.studioDeleteModel.replace('{model}', 'Gemma Ollama') })
    expect(deleteButton.disabled).toBe(false)
    expect(local.calls.stop).not.toHaveBeenCalled()
    fireEvent.click(deleteButton)
    expect(remove).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Gemma Ollama' })).getByRole('button', { name: localEn.ollamaDeleteConfirm }))
    await waitFor(() => { expect(remove).toHaveBeenCalledWith(id) })
    expect(local.calls.uninstall).not.toHaveBeenCalled()
  })

  it('selects an actually installed model and switches the real studio views', async () => {
    const local = client(snapshot({ installedModelIds: ['qwen3.5-4b-q4-k-m'], phase: 'ready' }))
    render(<div data-phoenix-settings-page="models-local"><PhoenixLocalPanel client={local} t={t} /></div>)
    const installed = await screen.findByRole('button', { name: 'Select and configure Qwen3.5-4B Q4_K_M' })
    fireEvent.click(installed)
    await waitFor(() => { expect(local.calls.setDefaultModel).toHaveBeenCalledWith('qwen3.5-4b-q4-k-m') })
    const runtime = screen.getByRole('button', { name: localEn.studioTabRuntime })
    fireEvent.click(runtime)
    expect(runtime.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByLabelText(localEn.mode).closest('[data-studio-hidden]')?.getAttribute('data-studio-hidden')).toBe('false')
    const explore = screen.getByRole('button', { name: localEn.studioTabExplore })
    fireEvent.click(explore)
    expect(explore.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByLabelText(localEn.mode).closest('[data-studio-hidden]')?.getAttribute('data-studio-hidden')).toBe('true')
  })

  it('loads the recommended local model and exposes lifecycle controls without a cloud key', async () => {
    const local = client()
    render(<PhoenixLocalPanel client={local} t={t} />)

    expect(await screen.findByText(localEn.title)).toBeTruthy()
    expect(screen.getByLabelText<HTMLSelectElement>(localEn.model).value).toBe('gemma-4-e2b-it-q4-0')
    expect(screen.getAllByRole('option').map(option => option.textContent)).toContain('Qwen3.5-4B Q4_K_M')
    expect(screen.getByRole('button', { name: localEn.install })).toBeTruthy()
    expect(screen.getByText(localEn.noInstalled)).toBeTruthy()
  })

  it('connects an existing Ollama Qwen model and warns that unlinking will not delete it', async () => {
    const qwenId = 'qwen3.5-2b-ollama-q4-k-m'
    const local = client(snapshot({
      selectedModelId: qwenId,
      ollamaInstalledModelIds: [qwenId],
      catalog: [{
        id: qwenId,
        displayName: 'Qwen 3.5 2B Q4_K_M · Ollama',
        backend: 'ollama',
        sizeBytes: 2_000_000_000,
        estimatedRamBytes: 3_500_000_000,
        contextWindow: 4096,
        maxTokens: 256,
        recommended: true,
      }],
    }))
    render(<PhoenixLocalPanel client={local} t={t} />)
    expect((await screen.findAllByText(localEn.ollamaExisting)).length).toBeGreaterThan(0)
    expect(screen.getByText(localEn.ollamaLiteMode)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: localEn.connectOllama }))
    await waitFor(() =>{  expect(local.calls.install).toHaveBeenCalledWith(qwenId) })
    fireEvent.click(await screen.findByRole('button', { name: localEn.disconnectOllama }))
    expect(screen.getByText(localEn.disconnectOllamaQuestion)).toBeTruthy()
  })

  it('offers native maximum and explicit context sizes for the selected Ollama model', async () => {
    const id = 'ollama:example'
    const initial = snapshot({ selectedModelId: id, installedModelIds: [id], phase: 'ready',
      catalog: [{ id, backend: 'ollama', displayName: 'Example', sizeBytes: 2000, estimatedRamBytes: 5000,
        contextWindow: 8192, nativeContextWindow: 32768, maxTokens: 1024, recommended: true }] })
    const local = client(initial)
    const change = vi.fn(async (modelId: string, preference: 'auto' | 'max' | number) => snapshot({
      ...initial, contextPreferences: { [modelId]: preference },
    }))
    local.setContextPreference = change
    render(<PhoenixLocalPanel client={local} t={t} />)
    const select = await screen.findByLabelText<HTMLSelectElement>(localEn.contextPreference)
    expect(select.value).toBe('max')
    expect(select.querySelector('option[value="65536"]')).toBeNull()
    expect(select.querySelector('option[value="32768"]')).toBeTruthy()
    fireEvent.change(select, { target: { value: 'max' } })
    await waitFor(() => { expect(change).toHaveBeenCalledWith(id, 'max') })
    expect(screen.getByLabelText<HTMLSelectElement>(localEn.contextPreference).value).toBe('max')
    fireEvent.change(screen.getByLabelText(localEn.contextPreference), { target: { value: '16384' } })
    await waitFor(() => { expect(change).toHaveBeenCalledWith(id, 16384) })
  })

  it('shows only Ollama-supported thinking controls and persists the selection', async () => {
    const id = 'qwen3.5-2b-ollama-q4-k-m'
    const local = client(snapshot({
      selectedModelId: id,
      thinking: false,
      thinkingCapabilities: { values: [false, true, 'high'], default: true },
      catalog: [{ id, backend: 'ollama', displayName: 'Qwen 3.5 2B',
        sizeBytes: 2_000_000_000, estimatedRamBytes: 3_500_000_000,
        contextWindow: 16_384, nativeContextWindow: 262_144, maxTokens: 768, recommended: true }],
    }))
    render(<PhoenixLocalPanel client={local} t={t} />)
    expect(await screen.findByLabelText<HTMLSelectElement>(localEn.thinking)).toBeTruthy()
    const dropdown = screen.getByLabelText<HTMLSelectElement>(localEn.thinking)
    expect(dropdown.querySelector('option[value="level:low"]')).toBeNull()
    expect(dropdown.querySelector('option[value="level:high"]')).toBeTruthy()
    fireEvent.change(dropdown, { target: { value: 'level:high' } })
    await waitFor(() => { expect(local.calls.setThinking).toHaveBeenCalledWith('high') })
    fireEvent.change(screen.getByLabelText(localEn.thinking), { target: { value: 'boolean:false' } })
    await waitFor(() => { expect(local.calls.setThinking).toHaveBeenCalledWith(false) })
  })

  it('persists mode changes through the Host client', async () => {
    const local = client()
    render(<PhoenixLocalPanel client={local} t={t} />)
    await screen.findByText(localEn.title)

    fireEvent.change(screen.getByLabelText(localEn.mode), { target: { value: 'always-on' } })
    await waitFor(() =>{  expect(local.calls.setMode).toHaveBeenCalledWith('always-on') })
  })

  it('installs, starts, stops, and requires confirmation before uninstalling', async () => {
    const local = client()
    render(<PhoenixLocalPanel client={local} t={t} />)
    await screen.findByText(localEn.title)

    fireEvent.click(screen.getByRole('button', { name: localEn.install }))
    await waitFor(() =>{  expect(local.calls.install).toHaveBeenCalledWith('gemma-4-e2b-it-q4-0') })
    expect(await screen.findByRole('button', { name: localEn.start })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: localEn.start }))
    await waitFor(() =>{  expect(local.calls.start).toHaveBeenCalledTimes(1) })
    expect(await screen.findByRole('button', { name: localEn.stop })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: localEn.stop }))
    await waitFor(() =>{  expect(local.calls.stop).toHaveBeenCalledTimes(1) })

    fireEvent.click(await screen.findByRole('button', { name: localEn.uninstall }))
    expect(local.calls.uninstall).not.toHaveBeenCalled()
    expect(screen.getByText(localEn.uninstallQuestion)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: localEn.uninstallConfirm }))
    await waitFor(() =>{  expect(local.calls.uninstall).toHaveBeenCalledWith('gemma-4-e2b-it-q4-0') })
  })

  it('shows separate input/output allocations and supports explicit Ollama downloads', async () => {
    const local = client()
    render(<PhoenixLocalPanel client={local} t={t} />)
    await screen.findByText(localEn.title)
    expect(screen.getByText(`${localEn.inputBudget}:`)).toBeTruthy()
    expect(screen.getByText(`${localEn.outputBudget}:`)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(localEn.ollamaTag), { target: { value: 'gemma4:e2b' } })
    fireEvent.click(screen.getByRole('button', { name: localEn.ollamaPull }))
    await waitFor(() => { expect(local.calls.install).toHaveBeenCalledWith('ollama:gemma4:e2b') })
  })

  it('offers searchable official Ollama choices and installs without a command line', async () => {
    const local = client()
    render(<PhoenixLocalPanel client={local} t={t} />)
    await screen.findByText(localEn.title)
    expect(screen.getByRole('link', { name: localEn.ollamaAllModels })
      .getAttribute('href')).toBe('https://ollama.com/library')
    fireEvent.change(screen.getByLabelText(localEn.ollamaSearch), {
      target: { value: 'gemma4:e2b' },
    })
    expect(screen.queryByText('Qwen 3.5 9B')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: `${localEn.ollamaPull} · gemma4:e2b` }))
    await waitFor(() => { expect(local.calls.install).toHaveBeenCalledWith('ollama:gemma4:e2b') })
  })

  it('requires confirmation before physical deletion and never equates unlinking with removal', async () => {
    const id = 'ollama:gemma4:e2b'
    const local = client(snapshot({
      selectedModelId: id,
      installedModelIds: [id],
      ollamaInstalledModelIds: [id],
      phase: 'ready',
      catalog: [{ id, displayName: 'gemma4:e2b · Ollama', backend: 'ollama',
        sizeBytes: 2_000, estimatedRamBytes: 5_000, contextWindow: 8_192,
        nativeContextWindow: 131_072, maxTokens: 1_024, recommended: true }],
    }))
    const removeFromOllama = vi.fn(async () => snapshot())
    local.removeFromOllama = removeFromOllama
    render(<PhoenixLocalPanel client={local} t={t} />)
    await screen.findByText(localEn.title)
    fireEvent.click(screen.getByRole('button', { name: localEn.ollamaDelete }))
    expect(removeFromOllama).not.toHaveBeenCalled()
    expect(screen.getByText(localEn.ollamaDeleteQuestion.replace('{model}', 'gemma4:e2b · Ollama'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: localEn.ollamaDeleteConfirm }))
    await waitFor(() => { expect(removeFromOllama).toHaveBeenCalledWith(id) })
    expect(local.calls.uninstall).not.toHaveBeenCalled()
  })
})

it('discovers a public GGUF repository and installs only after explicit confirmation', async () => {
  const local = client()
  local.searchLibrary = vi.fn(async () => ({ fetchedAt: '2026-11-28T12:00:00Z', entries: [{ name:'owner/model-GGUF', url:'https://huggingface.co/owner/model-GGUF', installId:'ollama:hf.co/owner/model-GGUF' }] }))
  render(<PhoenixLocalPanel client={local} t={t} />)
  await screen.findByText(localEn.title)
  fireEvent.click(screen.getByRole('button', { name:'Hugging Face' }))
  fireEvent.change(screen.getByLabelText(localEn.studioSearch), { target:{ value:'model' } })
  fireEvent.click(screen.getByRole('button', { name:localEn.studioSearchAction }))
  await screen.findByText('owner/model-GGUF')
  expect(local.searchLibrary).toHaveBeenCalledWith({ source:'huggingface',query:'model',sort:'popular' })
  expect(local.calls.install).not.toHaveBeenCalled()
  const library = screen.getByRole('region', { name:localEn.studioLibrary })
  fireEvent.click(within(library).getByRole('button', { name:localEn.install }))
  fireEvent.change(screen.getByLabelText(localEn.studioQuant), { target:{ value:'Q4_K_M' } })
  fireEvent.click(screen.getByRole('button', { name:localEn.studioConfirm }))
  await waitFor(() => { expect(local.calls.install).toHaveBeenCalledWith('ollama:hf.co/owner/model-GGUF:Q4_K_M') })
})


it('focuses the library confirmation instead of hiding it below the catalog', async () => {
  const local = client()
  local.searchLibrary = vi.fn(async () => ({ fetchedAt: '2026-11-28T12:00:00Z', entries: [{ name:'gemma4:e2b', url:'https://ollama.com/library/gemma4:e2b', installId:'ollama:gemma4:e2b' }] }))
  render(<PhoenixLocalPanel client={local} t={t} />)
  await screen.findByText(localEn.title)
  fireEvent.click(screen.getByRole('button', { name:localEn.studioSearchAction }))
  const library = screen.getByRole('region', { name:localEn.studioLibrary })
  await within(library).findByText('gemma4:e2b')
  fireEvent.click(within(library).getByRole('button', { name:localEn.install }))
  const confirmation = within(library).getByRole('alertdialog', { name:localEn.studioConfirm })
  expect(document.activeElement).toBe(confirmation)
  expect(local.calls.install).not.toHaveBeenCalled()
  fireEvent.click(within(confirmation).getByRole('button', { name:localEn.studioConfirm }))
  await waitFor(() => { expect(local.calls.install).toHaveBeenCalledWith('ollama:gemma4:e2b') })
})


it('shows real installation progress for the target in all studio tabs', async () => {
  const local = client(snapshot({ phase: 'installing', installation: { modelId: 'qwen3.5-4b-q4-k-m', stage: 'model-download' }, progress: { receivedBytes: 50, totalBytes: 100 } }))
  render(<div data-phoenix-settings-page="models-local"><PhoenixLocalPanel client={local} t={t} /></div>)
  await screen.findByText(localEn.installModelDownload)
  expect(screen.getByRole('progressbar', { name:localEn.progress }).getAttribute('value')).toBe('50')
  fireEvent.click(screen.getByRole('button', { name:localEn.studioTabExplore }))
  expect(screen.getByText(localEn.installModelDownload)).toBeTruthy()
  expect(screen.getByText('50%')).toBeTruthy()
})

it('warns about short native context without preventing selection and filters only when requested', async () => {
  const short = 'ollama:hf.co/prism-ml/Ternary-Bonsai-1.7B-gguf:latest'
  const wide = 'ollama:bonsai-2:4b'
  const local = client(snapshot({ selectedModelId: short, installedModelIds: [short, wide], phase: 'ready',
    lastRequiredContext: 71421,
    catalog: [
      { id: short, displayName: 'Ternary 1.7B', backend: 'ollama', sizeBytes: 500_000_000, estimatedRamBytes: 2_000_000_000,
        contextWindow: 32768, nativeContextWindow: 32768, maxTokens: 1024, recommended: false },
      { id: wide, displayName: 'Bonsai 2 4B', backend: 'ollama', sizeBytes: 1_600_000_000, estimatedRamBytes: 5_000_000_000,
        contextWindow: 77824, nativeContextWindow: 262144, maxTokens: 2048, recommended: false, capabilities: ['tools'] },
    ] }))
  render(<div data-phoenix-settings-page="models-local"><PhoenixLocalPanel client={local} t={t} /></div>)
  const shortRow = await screen.findByRole('button', { name: 'Ternary 1.7B' })
  expect(within(shortRow).getByText(localEn.intelNativeShort)).toBeTruthy()
  fireEvent.change(screen.getByRole('combobox', { name: localEn.intelContextFilter }), { target: { value: '65536' } })
  expect(screen.queryByRole('button', { name: 'Ternary 1.7B' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Bonsai 2 4B' })).toBeTruthy()
  expect(local.calls.setDefaultModel).not.toHaveBeenCalled()
  fireEvent.change(screen.getByRole('combobox', { name: localEn.intelContextFilter }), { target: { value: '0' } })
  expect(screen.getByRole('button', { name: 'Ternary 1.7B' }).getAttribute('aria-pressed')).toBe('true')
})

it('shows unlinked installed Strata profiles and groups only identical weights', async () => {
  const ids = ['strata:compact','strata:alt','strata:alesha']
  const local = client(snapshot({ phase:'ready', selectedModelId:ids[0]!, installedModelIds:[ids[0]!],
    strataInstalledModelIds:ids,
    catalog:ids.map(id => ({ ...snapshot().catalog[0]!, backend:'strata', id, displayName:id,
      weightGroup:id === 'strata:alesha' ? 'b' : 'a' })),
  }))
  render(<PhoenixLocalPanel client={local} t={t} />)
  expect(await screen.findByRole('button', { name:'strata:alesha' })).toBeTruthy()
  expect(screen.getByRole('option', { name:'alt' })).toBeTruthy()
})
