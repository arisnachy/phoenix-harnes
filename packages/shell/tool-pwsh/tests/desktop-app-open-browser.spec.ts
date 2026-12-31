import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import * as computer from '../src/computer.ts'

describe('Browser-hosted installed-app driver', () => {
  it('uses identical generated native sources for the installed-app service', () => {
    const root = fileURLToPath(new URL('../../../../', import.meta.url))
    expect(() => execFileSync(process.execPath, ['scripts/gen-desktop-app-open-source.mjs', '--verify'], { cwd: root })).not.toThrow()
  })

  it('uses a fixed driver with model text only in environment data, not as shell or source', () => {
    expect(typeof computer.windowsAppOpenInvocation).toBe('function')
    const action = { action: 'app_open', app_name: 'Calculadora' } as const
    const inv = computer.windowsAppOpenInvocation(action, 'C:\\Users\\QA\\AppData\\Local\\Phoenix\\desktop-control.json')
    expect(inv.env.PHX_APP_NAME).toBe('Calculadora')
    expect(inv.stdin).not.toContain('Calculadora')
    expect(inv.stdin).toContain('DesktopAppOpenService')
    expect(inv.stdin).toContain('PHX_APP_DESCRIPTOR')
    expect(inv.stdin).toContain('Get-Process -Name Phoenix')
    expect(inv.argv).toContain('-STA')
    expect(() => computer.windowsAppOpenInvocation({ action: 'app_open', app_name: '../secret' }, 'descriptor')).toThrow()
  })

  it('never treats an existing or incompatible native broker as a browser-only host', () => {
    expect(typeof computer.browserHostedAppOpenAllowed).toBe('function')
    expect(computer.browserHostedAppOpenAllowed(undefined, true)).toBe(true)
    expect(computer.browserHostedAppOpenAllowed(undefined, false)).toBe(false)
    expect(computer.browserHostedAppOpenAllowed({ schema: 1, pipeName: 'PhoenixDesktop.Browser.qa' }, true)).toBe(false)
    expect(computer.browserHostedAppOpenAllowed({ schema: 2, pipeName: 'PhoenixDesktop.Browser.qa' }, true)).toBe(false)
  })
})
