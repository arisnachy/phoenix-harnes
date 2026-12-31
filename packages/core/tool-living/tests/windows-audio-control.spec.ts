import { describe, expect, it, vi } from 'vitest'
import { WindowsAudioControl } from '../src/windows-audio-control.ts'

const speaker = '{0.0.0.00000000}.{fixture-speakers}'
const observed = { status: 'ok', endpoint: speaker, name: 'Realtek Speakers', muted: false, volume: 0.21,
  peak: 0.16, signalSamples: 8, sampleCount: 12 }

describe('native Windows audio control', () => {
  it('observes the default render endpoint without recording output or exposing its raw identity', async () => {
    const probe = vi.fn(async () => observed)
    const audio = new WindowsAudioControl(probe, 'win32')
    const result = await audio.status()
    expect(result).toMatchObject({ status: 'completed', playing: true, muted: false, volumePercent: 21 })
    expect(result.target).toMatch(/^[a-f0-9]{24}$/u)
    expect(JSON.stringify(result)).not.toContain(speaker)
    expect(probe).toHaveBeenCalledExactlyOnceWith({ action: 'inspect' })
  })

  it('sets an exact current endpoint only after approval, verifies mute and preserves volume', async () => {
    const probe = vi.fn(async (request: { action: string }) => request.action === 'inspect'
      ? observed : { ...observed, muted: true, volumeBefore: 0.21, applied: true, verified: true })
    const audio = new WindowsAudioControl(probe, 'win32')
    const status = await audio.status()
    const approve = vi.fn(async () => true)
    expect(await audio.setMute(status.target!, true, approve)).toMatchObject({ status: 'completed', muted: true, volumePercent: 21 })
    expect(approve).toHaveBeenCalledOnce()
    expect(probe.mock.calls.at(-1)?.[0]).toEqual({ action: 'mute', expectedEndpoint: speaker })
  })

  it('denies absent, stale or unapproved targets and never changes a new default after approval', async () => {
    const probe = vi.fn(async (request: { action: string }) =>
      request.action === 'inspect' ? observed : { status: 'target-changed' })
    const audio = new WindowsAudioControl(probe, 'win32')
    expect(await audio.setMute('wrong', true, async () => true)).toMatchObject({ status: 'denied' })
    const status = await audio.status()
    expect(await audio.setMute(status.target!, true, async () => false)).toMatchObject({ status: 'denied' })
    expect(probe.mock.calls.every(([request]) => request.action === 'inspect')).toBe(true)
    expect(await audio.setMute(status.target!, true, async () => true)).toMatchObject({ status: 'denied', reason: 'TARGET_CHANGED' })
    expect(probe.mock.calls.filter(([request]) => request.action !== 'inspect')).toHaveLength(1)
  })

  it('does not retry unknown outcomes or report success if endpoint or volume readback differs', async () => {
    const probe = vi.fn(async (request: { action: string }) => request.action === 'inspect'
      ? observed : { ...observed, muted: true, volume: 0.5, volumeBefore: 0.21, applied: true, verified: false })
    const audio = new WindowsAudioControl(probe, 'win32')
    const status = await audio.status()
    expect(await audio.setMute(status.target!, true, async () => true)).toMatchObject({ status: 'unknown-outcome' })
    expect(probe.mock.calls.filter(([request]) => request.action !== 'inspect')).toHaveLength(1)
  })

  it('keeps already-muted output muted without redundant writes and distinguishes silent signal', async () => {
    const probe = vi.fn(async () => ({ ...observed, muted: true }))
    const audio = new WindowsAudioControl(probe, 'win32')
    const result = await audio.status()
    expect(result).toMatchObject({ muted: true, playing: false, signalObserved: true })
    const approve = vi.fn(async () => true)
    expect(await audio.setMute(result.target!, true, approve)).toMatchObject({ status: 'completed', changed: false })
    expect(approve).not.toHaveBeenCalled()
  })

  it('does not use unavailable or malformed probes as evidence', async () => {
    const bad = vi.fn(async () => ({ ...observed, volume: 100, muted: 'false' }))
    expect(await new WindowsAudioControl(bad, 'win32').status()).toMatchObject({ status: 'unavailable' })
    expect(await new WindowsAudioControl(bad, 'linux').status()).toMatchObject({ status: 'unavailable' })
    expect(bad).toHaveBeenCalledOnce()
  })
})
