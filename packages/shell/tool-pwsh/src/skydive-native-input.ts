import { warmDesktopBatch } from './warm-desktop.ts'

/**
 * High-speed Skydive input actuator.
 * Dispatches mouse, keyboard, and scroll bursts with zero-focus activation.
 */
export type SkydiveInputAction =
  | { kind: 'move'; x: number; y: number }
  | { kind: 'click'; x: number; y: number; button?: 'left' | 'right' | 'middle' }
  | { kind: 'type'; text: string }
  | { kind: 'key'; key: string }
  | { kind: 'scroll'; deltaY: number }

export function toActuatorFields(action: SkydiveInputAction): Record<string, string> {
  switch (action.kind) {
    case 'move':
      return { PHX_ACTION: 'move', PHX_X: String(action.x), PHX_Y: String(action.y), PHX_NO_ACTIVATE: '1' }
    case 'click':
      return {
        PHX_ACTION: 'click',
        PHX_X: String(action.x),
        PHX_Y: String(action.y),
        PHX_BUTTON: action.button ?? 'left',
        PHX_NO_ACTIVATE: '1',
      }
    case 'type':
      return { PHX_ACTION: 'type', PHX_TEXT: action.text, PHX_NO_ACTIVATE: '1' }
    case 'key':
      return { PHX_ACTION: 'key', PHX_KEY: action.key, PHX_NO_ACTIVATE: '1' }
    case 'scroll':
      return { PHX_ACTION: 'scroll', PHX_DELTA_Y: String(action.deltaY), PHX_NO_ACTIVATE: '1' }
  }
}

export async function dispatchSkydiveBurst(
  driver: string,
  owner: string,
  actions: ReadonlyArray<SkydiveInputAction>,
  perActionTimeout = 5000,
  signal?: AbortSignal,
): Promise<string[]> {
  if (actions.length === 0) return []
  return warmDesktopBatch(
    driver,
    owner,
    actions.map(toActuatorFields),
    perActionTimeout,
    signal,
  )
}
