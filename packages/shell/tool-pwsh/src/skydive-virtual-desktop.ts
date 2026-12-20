/**
 * Windows Virtual Desktop & off-screen isolation for Skydive.
 * Keeps automated windows out of Phoenix's foreground plane while remaining capturable.
 */
export interface VirtualDesktopOptions {
  desktopName?: string
  offscreenFallback?: boolean
}

export interface IsolatedWindowHandle {
  hwnd: string
  desktopName: string
  isolated: boolean
  mode: 'virtual-desktop' | 'offscreen-no-activate'
}

export function buildIsolationEnv(hwnd: string, options: VirtualDesktopOptions = {}): Record<string, string> {
  return {
    PHX_TARGET: hwnd,
    PHX_NO_ACTIVATE: '1',
    PHX_VIRTUAL_DESKTOP: options.desktopName ?? 'PhoenixSkydiveDesktop',
    PHX_OFFSCREEN_FALLBACK: options.offscreenFallback === false ? '0' : '1',
  }
}

export function parseIsolatedWindowReceipt(raw: string, fallbackDesktop = 'PhoenixSkydiveDesktop'): IsolatedWindowHandle {
  const parts = raw.trim().split('|')
  const hwnd = parts[0] || ''
  const mode = parts[1] === 'virtual-desktop' ? 'virtual-desktop' : 'offscreen-no-activate'
  const desktopName = parts[2] || fallbackDesktop
  return {
    hwnd,
    desktopName,
    isolated: /^hwnd:0x[1-9a-f][0-9a-f]{0,15}$/iu.test(hwnd),
    mode,
  }
}
