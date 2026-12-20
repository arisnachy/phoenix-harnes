/**
 * Multimodal environment perception for Skydive:
 * - Windows UIAutomation (UIA) control tree
 * - WASAPI loopback system audio activity
 */
export interface UiaControlNode {
  name: string
  controlType: string
  automationId?: string
  bounds: { x: number; y: number; width: number; height: number }
  enabled: boolean
}

export interface WasapiAudioState {
  active: boolean
  peakLevel: number
  sampleRate: number
  channels: number
}

export interface SkydiveEnvironmentSnapshot {
  hwnd: string
  controls: UiaControlNode[]
  audio: WasapiAudioState
  capturedAt: number
}

export function parseEnvironmentSnapshot(rawJson: string, hwnd: string): SkydiveEnvironmentSnapshot {
  const parsed = JSON.parse(rawJson) as Partial<SkydiveEnvironmentSnapshot>
  return {
    hwnd,
    controls: Array.isArray(parsed.controls) ? parsed.controls : [],
    audio: parsed.audio ?? { active: false, peakLevel: 0, sampleRate: 48_000, channels: 2 },
    capturedAt: typeof parsed.capturedAt === 'number' ? parsed.capturedAt : Date.now(),
  }
}
