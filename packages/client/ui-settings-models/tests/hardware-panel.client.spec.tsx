// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HardwarePanel } from '../src/client/HardwarePanel.tsx'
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

describe('HardwarePanel', () => {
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
