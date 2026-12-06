// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalOptimizationSection } from '../src/client/LocalOptimizationSection.tsx'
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
    const installed = await screen.findByRole('button', { name: /^Qwen3\.5-4B Q4_K_M(?:\s|$)/ })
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
    expect(await screen.findByText(localEn.ollamaExisting)).toBeTruthy()
    expect(screen.getByText(localEn.ollamaLiteMode)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: localEn.connectOllama }))
    await waitFor(() =>{  expect(local.calls.install).toHaveBeenCalledWith(qwenId) })
    fireEvent.click(await screen.findByRole('button', { name: localEn.disconnectOllama }))
    expect(screen.getByText(localEn.disconnectOllamaQuestion)).toBeTruthy()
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
  local.searchLibrary = vi.fn(async () => ({ fetchedAt: '2026-11-28T12:00:00Z', entries: [{name:'owner/model-GGUF', url:'https://huggingface.co/owner/model-GGUF', installId:'ollama:hf.co/owner/model-GGUF'}] }))
  render(<PhoenixLocalPanel client={local} t={t} />)
  await screen.findByText(localEn.title)
  fireEvent.click(screen.getByRole('button', {name:'Hugging Face'}))
  fireEvent.change(screen.getByLabelText(localEn.studioSearch), {target:{value:'model'}})
  fireEvent.click(screen.getByRole('button', {name:localEn.studioSearchAction}))
  await screen.findByText('owner/model-GGUF')
  expect(local.searchLibrary).toHaveBeenCalledWith({source:'huggingface',query:'model',sort:'popular'})
  expect(local.calls.install).not.toHaveBeenCalled()
  const library = screen.getByRole('region', {name:localEn.studioLibrary})
  fireEvent.click(within(library).getByRole('button', {name:localEn.install}))
  fireEvent.change(screen.getByLabelText(localEn.studioQuant), {target:{value:'Q4_K_M'}})
  fireEvent.click(screen.getByRole('button', {name:localEn.studioConfirm}))
  await waitFor(() => expect(local.calls.install).toHaveBeenCalledWith('ollama:hf.co/owner/model-GGUF:Q4_K_M'))
})


it('focuses the library confirmation instead of hiding it below the catalog', async () => {
  const local = client()
  local.searchLibrary = vi.fn(async () => ({ fetchedAt: '2026-11-28T12:00:00Z', entries: [{name:'gemma4:e2b', url:'https://ollama.com/library/gemma4:e2b', installId:'ollama:gemma4:e2b'}] }))
  render(<PhoenixLocalPanel client={local} t={t} />)
  await screen.findByText(localEn.title)
  fireEvent.click(screen.getByRole('button', {name:localEn.studioSearchAction}))
  const library = screen.getByRole('region', {name:localEn.studioLibrary})
  await within(library).findByText('gemma4:e2b')
  fireEvent.click(within(library).getByRole('button', {name:localEn.install}))
  const confirmation = within(library).getByRole('alertdialog', {name:localEn.studioConfirm})
  expect(document.activeElement).toBe(confirmation)
  expect(local.calls.install).not.toHaveBeenCalled()
  fireEvent.click(within(confirmation).getByRole('button', {name:localEn.studioConfirm}))
  await waitFor(() => expect(local.calls.install).toHaveBeenCalledWith('ollama:gemma4:e2b'))
})


it('shows real installation progress for the target in all studio tabs', async () => {
  const local = client(snapshot({ phase: 'installing', installation: { modelId: 'qwen3.5-4b-q4-k-m', stage: 'model-download' }, progress: { receivedBytes: 50, totalBytes: 100 } }))
  render(<div data-phoenix-settings-page="models-local"><PhoenixLocalPanel client={local} t={t} /></div>)
  await screen.findByText(localEn.installModelDownload)
  expect(screen.getByRole('progressbar', {name:localEn.progress}).getAttribute('value')).toBe('50')
  fireEvent.click(screen.getByRole('button', {name:localEn.studioTabExplore}))
  expect(screen.getByText(localEn.installModelDownload)).toBeTruthy()
  expect(screen.getByText('50%')).toBeTruthy()
})


describe('LocalOptimizationSection', () => {
  it('runs the manual local test only on explicit action for the selected running model', async () => {
    const local = client(snapshot({ phase: 'running' }))
    const benchmark = vi.fn(async (modelId: string) => ({ modelId, status: 'completed' as const, elapsedMs: 250, outputTokens: 12 }))
    local.benchmark = benchmark
    render(<LocalOptimizationSection localModel={local} localT={t} />)
    await waitFor(() => { expect((screen.getByRole('button', { name: localEn.optimizationRunBenchmark }) as HTMLButtonElement).disabled).toBe(false) })
    expect(benchmark).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: localEn.optimizationRunBenchmark }))
    await screen.findByText(/Test completed/)
    expect(benchmark).toHaveBeenCalledWith('gemma-4-e2b-it-q4-0')
    expect(local.calls.start).not.toHaveBeenCalled()
  })

  it('shows advisory cold CPU capacity without starting or installing models', async () => {
    const local = client(snapshot({ optimizationDiagnostics: {
      observedAtMs: 1_800_000_000_000, cpuThreads: 8, totalRamBytes: 32 * 1024 ** 3, freeRamBytes: 12 * 1024 ** 3,
      gpuDevices: [{ index: 0, totalVramBytes: 12 * 1024 ** 3, freeVramBytes: 8 * 1024 ** 3 }],
      managedCpuEstimates: [
        { modelId: 'gemma-4-e2b-it-q4-0', contextTokens: 4096, requiredBytes: 14 * 1024 ** 3, fits: false },
        { modelId: 'qwen3.5-4b-q4-k-m', contextTokens: 8192, requiredBytes: 8 * 1024 ** 3, fits: true },
      ],
    } }))
    render(<LocalOptimizationSection localModel={local} localT={t} />)
    await screen.findByText(/Insufficient estimated free RAM/)
    expect(screen.getByText('GPU 0: 8.0 GiB / 12.0 GiB')).toBeTruthy()
    expect(screen.getByText(/Fits estimated RAM budget/)).toBeTruthy()
    expect(local.calls.start).not.toHaveBeenCalled()
    expect(local.calls.install).not.toHaveBeenCalled()
  })

  it('shows observed host resources and native latency without launching a benchmark', async () => {
    const local = client(snapshot({ optimizationDiagnostics: {
      observedAtMs: 1_800_000_000_000, cpuThreads: 8, totalRamBytes: 32 * 1024 ** 3, freeRamBytes: 12 * 1024 ** 3,
      lastNativePass: { observedAtMs: 1_800_000_000_000, ttftMs: 1250, firstGeneratedMs: 800, decodeTokensPerSecond: 45 },
    } }))
    render(<LocalOptimizationSection localModel={local} localT={t} />)
    await screen.findByText('12.0 GiB / 32.0 GiB')
    expect(screen.getByText('1250.0 ms')).toBeTruthy()
    expect(screen.getByText('800.0 ms')).toBeTruthy()
    expect(screen.getByText('45.0 tok/s')).toBeTruthy()
    expect(local.calls.start).not.toHaveBeenCalled()
    expect(local.calls.install).not.toHaveBeenCalled()
  })

  it('discovers the three catalogs without installing or starting models', async () => {
    const local = client(snapshot({ catalog: snapshot().catalog.map(model => ({ ...model, backend: 'ollama', parameterSize: '4B', quantization: 'Q4' })) }))
    const search = vi.fn(async (request: { source: string }) => ({
      fetchedAt: '2026-12-06T00:00:00Z',
      entries: [{ name: request.source + '-example', url: 'https://example.com' }],
      stale: request.source === 'strata',
    }))
    local.searchLibrary = search
    render(<LocalOptimizationSection localModel={local} localT={t} />)
    await screen.findByText(/ollama-example/)
    expect(screen.getByText(/huggingface-example/)).toBeTruthy()
    expect(screen.getByText(/strata-example/)).toBeTruthy()
    expect(screen.getByText(localEn.optimizationStale)).toBeTruthy()
    expect(search).toHaveBeenCalledTimes(3)
    expect(local.calls.install).not.toHaveBeenCalled()
    expect(local.calls.start).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: localEn.studioRefresh }))
    await waitFor(() => { expect(search).toHaveBeenCalledTimes(6) })
    fireEvent.click(screen.getByRole('checkbox', { name: localEn.optimizationAuto }))
    await waitFor(() => { expect(search).toHaveBeenCalledTimes(9) })
  })

  it('reports missing discovery and Host failures without claiming compatibility', async () => {
    const local = client()
    local.state = vi.fn(async () => { throw new Error('Host unavailable') })
    render(<LocalOptimizationSection localModel={local} localT={t} />)
    await waitFor(() => { expect(screen.getAllByText(localEn.optimizationUnavailable)).toHaveLength(4) })
    expect(local.calls.install).not.toHaveBeenCalled()
  })

  it('retains prior discovery results when refresh fails', async () => {
    const local = client()
    let fail = false
    local.searchLibrary = async (request) => {
      if (fail) throw new Error('offline')
      return { fetchedAt: '2026-12-06T00:00:00Z', entries: [{ name: request.source + '-cached', url: 'https://example.com' }] }
    }
    render(<LocalOptimizationSection localModel={local} localT={t} />)
    await screen.findByText(/ollama-cached/)
    fail = true
    fireEvent.click(screen.getByRole('button', { name: localEn.studioRefresh }))
    await waitFor(() => { expect(screen.getAllByText(localEn.optimizationStale)).toHaveLength(3) })
    expect(screen.getByText(/ollama-cached/)).toBeTruthy()
  })

  it('handles an unavailable injected façade or dictionary', () => {
    const view = render(<LocalOptimizationSection />)
    expect(view.container.textContent).toBe('')
    view.rerender(<LocalOptimizationSection localModel={client()} />)
    expect(view.container.textContent).toBe('')
    view.unmount()
  })
})
