// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HardwarePanel } from '../src/client/HardwarePanel.tsx'
import type { TokenTelemetrySnapshot } from '@phoenix-ai/dsh-api-remotes/client'
import { buildPerformanceReport, performanceCsv, downloadPerformanceReport } from '../src/client/performance-export.ts'
import type { HardwareInventorySnapshot } from '../src/client/hardware-types.ts'
import type { PhoenixLocalModelSnapshot } from '../src/client/PhoenixLocalPanel.tsx'
import { localEn } from '../src/client/phoenix-local-locales.ts'

afterEach(cleanup)
const t = (key: keyof typeof localEn): string => localEn[key]
const GiB = 1024 ** 3
const hardware: HardwareInventorySnapshot = {
  observedAt: '2026-12-08T12:00:00Z', platform: 'win32', architecture: 'x64',
  cpuModel: 'Test Xeon', logicalCores: 16, availableParallelism: 16,
  totalRamBytes: 16 * GiB, freeRamBytes: 4 * GiB,
  ollamaDevicePolicy: 'cpu-only', gpuNames: ['Test GPU'], fixedDiskBytes: 512 * GiB, freeDiskBytes: 200 * GiB,
}
const runtime: PhoenixLocalModelSnapshot = {
  mode: 'on-demand', selectedModelId: 'fixture', phase: 'running', installedModelIds: ['fixture'],
  catalog: [{ id: 'fixture', displayName: 'Test model', backend: 'ollama', sizeBytes: GiB,
    estimatedRamBytes: 2 * GiB, contextWindow: 32768, residentContextWindow: 32768,
    residentBytes: 2 * GiB, residentVramBytes: GiB, maxTokens: 512, recommended: false }],
  lastNativePass: { observedAtMs: 1796731200000, firstVisibleMs: 1234, decodeTokensPerSecond: 42, cachedPromptTokens: 0 },
  contextCalibration: {
    nativeContext: 65536, maxAllocated: 32768, safeContext: 32768,
    checkedAt: '2026-12-08T12:00:00Z', stopReason: 'memory',
    samples: [{ context: 32768, bytes: 2 * GiB, vramBytes: GiB, freeRam: 4 * GiB }],
  },
}

const telemetry: TokenTelemetrySnapshot = {
  enabled: true,
  records: [{
    at: 1796731200000, provider: 'phoenix-local', model: 'bonsai-2:4b', reasoningEffort: '',
    systemChars: 100, schemaChars: 50, historyChars: 40, humanChars: 10, assistantChars: 15,
    toolResultChars: 0, runtimeContextChars: 15, otherHistoryChars: 0, messageCount: 2, toolCount: 1,
    approximateInputTokens: 50, turn: 2, step: 1, stepPreparationMs: 8, requestBuildMs: 12,
    firstTextMs: 1586, streamMs: 2711, inputTokens: 30, cacheReadTokens: 3409, streamOutcome: 'completed',
  }],
  nativeRequests: [{ at: 1796731200001, model: 'bonsai-2:4b',
    metrics: { prefillMs: 1554, loadMs: 5, cachedPromptTokens: 3409, inputTokens: 3439 } }],
}

describe('performance diagnostics exports', () => {
  it('exports only allowed fields, separates native totals and does not invent missing values', () => {
    const enriched = {
      ...telemetry, records: [...telemetry.records.map(record => ({ ...record, prompt: 'PRIVATE' })),
        { ...telemetry.records[0]!, provider: 'cloud', model: 'cloud-private' }],
      nativeRequests: [{ ...telemetry.nativeRequests![0]!, metrics: {
        ...telemetry.nativeRequests![0]!.metrics, privateCounter: 42,
      } }],
    }
    const report = buildPerformanceReport(enriched, hardware, {
      ...runtime, error: { code: 'ERROR', message: 'PRIVATE' },
    }, { status: 'idle', current: 'a'.repeat(40) })
    expect(report.phoenixCommit).toBe('a'.repeat(40))
    expect(report.localRequests).toHaveLength(1)
    expect(report.localRequests[0]).toMatchObject({ inputTokens: 30, cacheReadTokens: 3409, firstTextMs: 1586 })
    expect(report.nativeRequests[0]).toMatchObject({ inputTokens: 3439, cachedPromptTokens: 3409, prefillMs: 1554 })
    expect(JSON.stringify(report)).not.toMatch(/PRIVATE|cloud-private|privateCounter/u)
    expect(performanceCsv(report)).toContain('"ollama-native"')
    expect(performanceCsv(report)).toContain('"agent"')
    expect(buildPerformanceReport(telemetry, undefined, undefined, { status: 'idle', current: 'not-a-sha' }).phoenixCommit).toBeUndefined()
    expect(performanceCsv(buildPerformanceReport({ enabled: false, records: [] })).split('\r\n')).toHaveLength(1)
  })

  it('creates JSON and CSV downloads locally and releases their object URLs', () => {
    const create = vi.fn((_blob: Blob) => 'blob:diagnostic')
    const revoke = vi.fn()
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    vi.stubGlobal('URL', class extends URL {
      static override createObjectURL = create
      static override revokeObjectURL = revoke
    })
    try {
      const report = buildPerformanceReport(telemetry)
      downloadPerformanceReport(report, 'json')
      downloadPerformanceReport(report, 'csv')
      expect(create.mock.calls.map(([blob]) => blob.type)).toEqual(['application/json', 'text/csv;charset=utf-8'])
      expect(click).toHaveBeenCalledTimes(2)
      expect(revoke).toHaveBeenCalledTimes(2)
    } finally {
      click.mockRestore()
      vi.unstubAllGlobals()
    }
  })
})

describe('HardwarePanel', () => {
  it('keeps per-request measurements in the hardware diagnostics submenu', async () => {
    const readTelemetry = vi.fn(async () => telemetry)
    render(<HardwarePanel readHardware={async () => hardware} readRuntime={async () => runtime}
      readTelemetry={readTelemetry} readUpdate={async () => ({ status: 'idle', current: 'a'.repeat(40) })} t={t} />)
    expect(await screen.findByText(localEn.diagnosticTitle)).toBeTruthy()
    await waitFor(() => expect(screen.getByRole('button', { name: localEn.diagnosticJson }).hasAttribute('disabled')).toBe(false))
    expect(screen.getByText(localEn.diagnosticRecent)).toBeTruthy()
    expect(screen.getByText('completed')).toBeTruthy()
    expect(readTelemetry).toHaveBeenCalledTimes(1)
  })

  it('shows an independent telemetry failure without hiding hardware', async () => {
    render(<HardwarePanel readHardware={async () => hardware} readRuntime={async () => runtime}
      readTelemetry={async () => { throw new Error('offline') }} t={t} />)
    expect(await screen.findByText(localEn.diagnosticReadError)).toBeTruthy()
    expect(screen.getByText('Test Xeon')).toBeTruthy()
    expect(screen.getByRole('button', { name: localEn.diagnosticCsv }).hasAttribute('disabled')).toBe(true)
  })

  it('explains collection disabled and missing measurements without fabricated metrics', async () => {
    render(<HardwarePanel readHardware={async () => hardware} readRuntime={async () => runtime}
      readTelemetry={async () => ({ enabled: false, records: [] })} t={t} />)
    expect(await screen.findByText(localEn.diagnosticDisabled)).toBeTruthy()
    expect(screen.getByText(localEn.diagnosticEmpty)).toBeTruthy()
  })

  it('displays observed measurements and preserves explicit zero cache hits', async () => {
    const readHardware = vi.fn(async () => hardware)
    const readRuntime = vi.fn(async () => runtime)
    render(<HardwarePanel readHardware={readHardware} readRuntime={readRuntime} t={t} />)
    expect(await screen.findByText('Test Xeon')).toBeTruthy()
    expect(screen.getByText('Test GPU')).toBeTruthy()
    expect(screen.getByText(localEn.hardwareCpuOnly)).toBeTruthy()
    expect(screen.getByText(localEn.hardwareGpuResident)).toBeTruthy()
    expect(screen.getByText('42 tok/s')).toBeTruthy()
    expect(screen.getByText('0 tokens')).toBeTruthy()
    expect(screen.getByText(/Calibration samples/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: localEn.hardwareRefresh }))
    await waitFor(() => { expect(readHardware).toHaveBeenCalledTimes(2) })
    expect(readRuntime).toHaveBeenCalledTimes(2)
  })

  it('shows the Intelligence Center and distinguishes linked models from certification', async () => {
    render(<HardwarePanel readHardware={async () => hardware} readRuntime={async () => runtime} t={t} />)
    expect(await screen.findByText('Test Xeon')).toBeTruthy()
    expect(screen.getByRole('heading', { name: localEn.hardwareNav })).toBeTruthy()
    expect(screen.getByText('Ollama · ' + localEn.intelLinked).nextElementSibling?.textContent).toBe('1')
    expect(screen.getByText('Strata · ' + localEn.intelLinked).nextElementSibling?.textContent).toBe('0')
    expect(screen.getByText(localEn.intelGate).nextElementSibling?.textContent).toBe(localEn.hardwareUnknown)
    const listener = vi.fn()
    window.addEventListener('phoenix:open-settings-section', listener)
    try {
      fireEvent.click(screen.getByRole('button', { name: localEn.intelTelemetry }))
      expect(listener).toHaveBeenCalledWith(expect.objectContaining({ detail: 'telemetry' }))
    } finally {
      window.removeEventListener('phoenix:open-settings-section', listener)
    }
  })

  it('renders accessible free-capacity meters from the observed byte counts', async () => {
    render(<HardwarePanel readHardware={async () => hardware} readRuntime={async () => runtime} t={t} />)
    await screen.findByText('Test Xeon')
    const ram = screen.getByLabelText(localEn.hardwareRam)
    const disk = screen.getByLabelText(localEn.hardwareDisk)
    expect(ram.getAttribute('value')).toBe(String(4 * GiB))
    expect(ram.getAttribute('max')).toBe(String(16 * GiB))
    expect(disk.getAttribute('value')).toBe(String(200 * GiB))
    expect(disk.getAttribute('max')).toBe(String(512 * GiB))
  })

  it('does not invent capacity readings for missing or invalid data', async () => {
    const incomplete = { ...hardware, fixedDiskBytes: null, freeDiskBytes: null, freeRamBytes: 20 * GiB }
    render(<HardwarePanel readHardware={async () => incomplete} readRuntime={async () => runtime} t={t} />)
    await screen.findByText('Test Xeon')
    expect(screen.queryByLabelText(localEn.hardwareDisk)).toBeNull()
    expect(screen.queryByLabelText(localEn.hardwareRam)).toBeNull()
    expect(screen.getByText('42 tok/s')).toBeTruthy()
  })

  it('keeps hardware available when runtime evidence fails', async () => {
    render(<HardwarePanel readHardware={async () => hardware} readRuntime={async () => {
      throw new Error('offline')
    }} t={t} />)
    expect(await screen.findByText('Test Xeon')).toBeTruthy()
    expect(screen.getByText(localEn.hardwareFailure)).toBeTruthy()
    expect(screen.queryByText('42 tok/s')).toBeNull()
  })

  it('keeps runtime available when the hardware probe fails', async () => {
    render(<HardwarePanel readHardware={async () => {
      throw new Error('unavailable')
    }} readRuntime={async () => runtime} t={t} />)
    expect(await screen.findByText('Test model')).toBeTruthy()
    expect(screen.getByText(localEn.hardwareFailure)).toBeTruthy()
    expect(screen.getByText('42 tok/s')).toBeTruthy()
  })
})
