import { describe, expect, it } from 'vitest'
import { buildIsolationEnv, parseIsolatedWindowReceipt } from '../src/skydive-virtual-desktop.ts'
import { toActuatorFields } from '../src/skydive-native-input.ts'
import { parseEnvironmentSnapshot } from '../src/skydive-perception.ts'

describe('Skydive engine modules', () => {
  it('builds virtual desktop isolation env without focus activation', () => {
    const env = buildIsolationEnv('hwnd:0x1a2b', { desktopName: 'SkydiveDesk' })
    expect(env.PHX_TARGET).toBe('hwnd:0x1a2b')
    expect(env.PHX_NO_ACTIVATE).toBe('1')
    expect(env.PHX_VIRTUAL_DESKTOP).toBe('SkydiveDesk')
  })

  it('parses isolated window receipt', () => {
    const parsed = parseIsolatedWindowReceipt('hwnd:0x1a2b|virtual-desktop|SkydiveDesk')
    expect(parsed).toEqual({
      hwnd: 'hwnd:0x1a2b',
      mode: 'virtual-desktop',
      desktopName: 'SkydiveDesk',
      isolated: true,
    })
  })

  it('maps input actions to zero-focus actuator fields', () => {
    expect(toActuatorFields({ kind: 'click', x: 100, y: 200 })).toEqual({
      PHX_ACTION: 'click',
      PHX_X: '100',
      PHX_Y: '200',
      PHX_BUTTON: 'left',
      PHX_NO_ACTIVATE: '1',
    })
    expect(toActuatorFields({ kind: 'type', text: 'hola' })).toEqual({
      PHX_ACTION: 'type',
      PHX_TEXT: 'hola',
      PHX_NO_ACTIVATE: '1',
    })
  })

  it('parses UIA + WASAPI environment snapshot', () => {
    const snap = parseEnvironmentSnapshot(
      JSON.stringify({
        controls: [{ name: 'Play', controlType: 'Button', bounds: { x: 10, y: 20, width: 40, height: 20 }, enabled: true }],
        audio: { active: true, peakLevel: 0.72, sampleRate: 48_000, channels: 2 },
        capturedAt: 12345,
      }),
      'hwnd:0x1a2b',
    )
    expect(snap.hwnd).toBe('hwnd:0x1a2b')
    expect(snap.controls).toHaveLength(1)
    expect(snap.audio.active).toBe(true)
    expect(snap.audio.peakLevel).toBe(0.72)
  })
})
