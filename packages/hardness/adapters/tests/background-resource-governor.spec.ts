import { describe, expect, it, vi } from 'vitest'
import { BackgroundResourceGovernor } from '../src/background-resource-governor.ts'

const sample = (temperatureC: number | null, utilizationPercent = 1, freeFraction = 0.35, expectedNvidia = true) => ({
  gpus: temperatureC === null ? [] : [{ temperatureC, utilizationPercent }], freeFraction, expectedNvidia,
})

describe('background resource governor', () => {
  it('admits cool idle hardware and conserves the warm resident model without modifying clocks', async () => {
    const read = vi.fn(async () => sample(52.4))
    const governor = new BackgroundResourceGovernor(read)
    expect(await governor.admit()).toMatchObject({ allowed: true, state: 'ready' })
    expect(read).toHaveBeenCalledOnce()
  })
  it('delays new cycles at 70, pauses at 75, and resumes only at 65 or lower', async () => {
    let temp = 69
    const governor = new BackgroundResourceGovernor(async () => sample(temp))
    expect((await governor.admit()).allowed).toBe(true)
    temp = 70
    expect(await governor.admit()).toMatchObject({ allowed: false, reason: 'GPU_WARM' })
    temp = 76
    expect(await governor.admit()).toMatchObject({ allowed: false, reason: 'GPU_HOT' })
    temp = 68
    expect(await governor.admit()).toMatchObject({ allowed: false, reason: 'GPU_COOLING' })
    temp = 65
    expect((await governor.admit()).allowed).toBe(true)
  })
  it('defers on RAM pressure, pre-existing GPU load, or missing required telemetry', async () => {
    let current = sample(52, 1, 0.07)
    const governor = new BackgroundResourceGovernor(async () => current)
    expect(await governor.admit()).toMatchObject({ allowed: false, reason: 'MEMORY_PRESSURE' })
    current = sample(52, 60)
    expect(await governor.admit()).toMatchObject({ allowed: false, reason: 'GPU_ALREADY_BUSY' })
    current = sample(null)
    expect(await governor.admit()).toMatchObject({ allowed: false, reason: 'GPU_TELEMETRY_UNAVAILABLE' })
    current = sample(52)
    expect((await governor.admit()).allowed).toBe(true)
    current = sample(null, 1, 0.35, false)
    expect(await governor.admit()).toMatchObject({ allowed: false, reason: 'GPU_TELEMETRY_UNAVAILABLE' })
  })
  it('permits a confirmed non-NVIDIA host under RAM and normal cycle bounds without claiming thermal measurement', async () => {
    const governor = new BackgroundResourceGovernor(async () => sample(null, 0, 0.35, false))
    expect(await governor.admit()).toMatchObject({ allowed: true, state: 'unmonitored' })
  })
  it('enforces a real 30-second background rest between cycles without unloading the model', async () => {
    vi.useFakeTimers()
    try {
      const governor = new BackgroundResourceGovernor(async () => sample(52), 1000)
      expect((await governor.admit()).allowed).toBe(true)
      const stop = governor.watch(() => {})
      stop()
      expect(await governor.admit()).toMatchObject({ allowed: false, reason: 'BACKGROUND_REST' })
      await vi.advanceTimersByTimeAsync(30_000)
      expect((await governor.admit()).allowed).toBe(true)
    } finally { vi.useRealTimers() }
  })
  it('monitors active work, does not confuse own utilization with another job, interrupts hot GPU and stops polling', async () => {
    vi.useFakeTimers()
    try {
      let current = sample(52)
      const reader = vi.fn(async () => current)
      const governor = new BackgroundResourceGovernor(reader, 1000)
      const interrupt = vi.fn()
      expect((await governor.admit()).allowed).toBe(true)
      const stop = governor.watch(interrupt)
      current = sample(71, 98)
      await vi.advanceTimersByTimeAsync(1000)
      expect(interrupt).not.toHaveBeenCalled()
      current = sample(75, 98)
      await vi.advanceTimersByTimeAsync(1000)
      expect(interrupt).toHaveBeenCalledExactlyOnceWith('GPU_HOT')
      const calls = reader.mock.calls.length
      stop()
      await vi.advanceTimersByTimeAsync(5000)
      expect(reader).toHaveBeenCalledTimes(calls)
    } finally { vi.useRealTimers() }
  })
})
