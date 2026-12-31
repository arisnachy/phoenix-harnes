import { describe, expect, it } from 'vitest'
import * as computerApi from '../src/computer.ts'
import {
  assertComputerActionAllowed,
  browserCommandForAction,
  computerActionNeedsApproval,
  computerModeForSandbox,
  desktopControlConnectionWasNeverEstablished,
  desktopPreviewCommandForAction,
  legacyDesktopObservationCommandForAction,
  parseDesktopBrowserControlDescriptor,
  residentComputerRequestForAction,
  runWindowsComputerAction,
  miniBrowserFallbackCommand,
  runMiniBrowserFallback,
  isMiniBrowserReceipt,
  desktopObservationDelay,
  shouldCaptureAfterAction,
  systemBrowserOpenInvocation,
  validateComputerArgs,
  validatedWindowsState,
  windowsComputerInvocation,
  computerVerificationTarget,
  computerActionWithPinnedTarget,
  desktopScreenshotLabel,
  nativeDesktopTurnActive,
  nativeDesktopFallbackDenied,
  normalizedDesktopTarget,
  attachmentWriter,
} from '../src/computer.ts'

describe('Computer Use permissions', () => {
  it('reads optional attachments via ctx.get rather than un-injected context getters', () => {
    const store = { saveImage: async () => ({ width: 4, height: 4 }) }
    const ctx = {
      get(name: string) { expect(name).toBe('attachments'); return store },
      get attachments() { throw new Error('cannot get property "attachments" without inject') },
    }
    expect(attachmentWriter(ctx as never)).toBe(store)
    expect(attachmentWriter({ get: () => undefined } as never)).toBeUndefined()
  })

  it('preserves the selected application across observations within one session', () => {
    expect(computerActionWithPinnedTarget({ action: 'screenshot' }, 'hwnd:0x420024')).toEqual({
      action: 'screenshot', target: 'hwnd:0x420024',
    })
    expect(computerActionWithPinnedTarget({ action: 'click', x: 10, y: 15 }, 'hwnd:0x420024')).toEqual({
      action: 'click', x: 10, y: 15, target: 'hwnd:0x420024',
    })
    expect(computerActionWithPinnedTarget({ action: 'screenshot', target: 'Notepad' }, 'hwnd:0x420024').target)
      .toBe('Notepad')
    expect(computerActionWithPinnedTarget({ action: 'windows' }, 'hwnd:0x420024')).toEqual({ action: 'windows' })
    expect(computerActionWithPinnedTarget({ action: 'focus', target: 'Notepad' }, 'hwnd:0x420024'))
      .toEqual({ action: 'focus', target: 'Notepad' })
  })

  it('pins screenshot verification to the acted-on HWND instead of whichever window gets focus later', () => {
    expect(computerVerificationTarget({ target: 'Paint' }, 'hwnd=0x123 active=true title=Paint')).toBe('Paint')
    expect(computerVerificationTarget({}, 'hwnd=0x420024 pid=9 active=true title=Paint')).toBe('hwnd:0x420024')
    expect(computerVerificationTarget({}, 'no real target')).toBeUndefined()
    expect(desktopScreenshotLabel('Desktop', undefined)).toBe('Desktop')
    expect(desktopScreenshotLabel('Desktop', 'hwnd:0x420024')).toContain('absolute screen coordinates')
    const selected = windowsComputerInvocation({ action: 'screenshot', target: 'hwnd:0x420024' })
    expect(selected.env.PHX_TARGET).toBe('hwnd:0x420024')
    expect(selected.stdin).toContain('[PhoenixDesktop]::SnapshotWindow($hwnd, $hdc)')
    expect(selected.stdin).toContain('selected window refused PrintWindow capture')
  })

  it('uses a normalized HWND for both resident control and Desktop Live preview', () => {
    expect(residentComputerRequestForAction({ action: 'focus', target: 'hwnd=0x420024 title=Paint' }).target).toBe('hwnd:0x420024')
    expect(desktopPreviewCommandForAction({ action: 'focus', target: 'hwnd=0x420024 title=Paint' }, 'session-1').target).toBe('hwnd:0x420024')
  })

  it('derives desktop authority from the existing sandbox permission', () => {
    expect(computerModeForSandbox(undefined)).toBe('off')
    expect(computerModeForSandbox('read-only')).toBe('observe')
    expect(computerModeForSandbox('workspace-write')).toBe('interact')
    expect(computerModeForSandbox('danger-full-access')).toBe('interact')
  })

  it('fails closed for desktop input outside interact mode while allowing observation', () => {
    expect(() =>{  assertComputerActionAllowed('off', 'screenshot') }).toThrow(/disabled/i)
    expect(() =>{  assertComputerActionAllowed('observe', 'click') }).toThrow(/interact/i)
    expect(() =>{  assertComputerActionAllowed('observe', 'focus') }).toThrow(/interact/i)
    expect(() =>{  assertComputerActionAllowed('observe', 'screenshot') }).not.toThrow()
    expect(() =>{  assertComputerActionAllowed('observe', 'windows') }).not.toThrow()
    expect(() =>{  assertComputerActionAllowed('interact', 'type') }).not.toThrow()
  })

  it('makes Full access true no-prompt desktop authority', () => {
    expect(computerActionNeedsApproval('danger-full-access', 'click')).toBe(false)
    expect(computerActionNeedsApproval('danger-full-access', 'browser_open')).toBe(false)
    expect(computerActionNeedsApproval('danger-full-access', 'browser_reload')).toBe(false)
    expect(computerActionNeedsApproval('workspace-write', 'click')).toBe(true)
    expect(computerActionNeedsApproval('workspace-write', 'browser_open')).toBe(true)
    expect(computerActionNeedsApproval('workspace-write', 'browser_inspect')).toBe(false)
    expect(computerActionNeedsApproval('workspace-write', 'browser_login')).toBe(true)
    expect(computerActionNeedsApproval('read-only', 'click')).toBe(false)
  })
})

describe('Computer Use desktop broker recovery', () => {
  it('replays only failures that prove the named pipe was never connected', () => {
    expect(desktopControlConnectionWasNeverEstablished(Object.assign(new Error('missing pipe'), { code: 'ENOENT' }))).toBe(true)
    expect(desktopControlConnectionWasNeverEstablished(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }))).toBe(true)
    expect(desktopControlConnectionWasNeverEstablished(Object.assign(new Error('lost after write'), { code: 'EPIPE' }))).toBe(false)
    expect(desktopControlConnectionWasNeverEstablished(new Error('timed out'))).toBe(false)
  })

  it('opens fallback browser URLs without putting user input on the PowerShell command line', () => {
    const invocation = systemBrowserOpenInvocation('https://example.com/game?q=phoenix')
    expect(invocation.file).toBe('powershell.exe')
    expect(invocation.argv.join(' ')).not.toContain('example.com')
    expect(invocation.env.PHX_URL).toBe('https://example.com/game?q=phoenix')
    expect((invocation as unknown as { stdin?: string }).stdin).toContain('Start-Process')
    expect(() => systemBrowserOpenInvocation('file:///C:/secret.txt')).toThrow(/HTTP\(S\)/i)
  })
})

describe('Integrated browser without Phoenix Desktop', () => {
  it('routes only safe actions through a scoped MiniBrowser and never downgrades credentials', () => {
    const owner = 'session-1'
    expect(miniBrowserFallbackCommand({ action: 'browser_open', url: 'https://example.org' }, owner))
      .toEqual({ type: 'open', sessionId: owner, url: 'https://example.org' })
    expect(miniBrowserFallbackCommand({ action: 'browser_back' }, owner)).toEqual({ type: 'back', sessionId: owner })
    expect(miniBrowserFallbackCommand({ action: 'browser_forward' }, owner)).toEqual({ type: 'forward', sessionId: owner })
    expect(miniBrowserFallbackCommand({ action: 'browser_reload' }, owner)).toEqual({ type: 'reload', sessionId: owner })
    expect(miniBrowserFallbackCommand({ action: 'browser_focus' }, owner)).toEqual({ type: 'start', sessionId: owner })
    expect(miniBrowserFallbackCommand({ action: 'browser_inspect' }, owner)).toEqual({ type: 'inspect', sessionId: owner })
    expect(miniBrowserFallbackCommand({
      action: 'browser_fill_form', origin: 'https://example.org',
      fields: [{ field: 1, value: 'secret' }],
    }, owner)).toBeUndefined()
    expect(miniBrowserFallbackCommand({ action: 'browser_click_text', origin: 'https://example.org', text: 'Pay' }, owner)).toBeUndefined()
    expect(miniBrowserFallbackCommand({ action: 'browser_login', origin: 'https://example.org' }, owner)).toBeUndefined()
    expect(() => miniBrowserFallbackCommand({ action: 'browser_inspect' }, '../other-session')).toThrow(/valid owning conversation/)
  })

  it('uses loopback-only scoped navigation and never reports content verified before inspection', async () => {
    const calls: Array<{ url: string; body: string }> = []
    const send = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: String(init?.body ?? '') })
      return new Response(JSON.stringify({ available: true, tabId: 'tab-1', url: 'about:blank', title: '' }), { status: 200 })
    }) as typeof fetch
    const received = await runMiniBrowserFallback({ action: 'browser_open', url: 'https://example.org' }, 'session-1', undefined, send)
    expect(JSON.parse(received)).toMatchObject({
      browser: 'phoenix-mini-browser', status: 'navigation-started; inspect to verify content', tabId: 'tab-1',
    })
    expect(isMiniBrowserReceipt(received)).toBe(true)
    expect(isMiniBrowserReceipt('hwnd=0x420024 active=true')).toBe(false)
    expect(calls[0]?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/phoenix-mini-browser\/action$/u)
    expect(JSON.parse(calls[0]!.body!)).toEqual({ type: 'open', sessionId: 'session-1', url: 'https://example.org' })
    expect(JSON.stringify(calls)).not.toContain('secret')
  })

  it('fails explicitly when Chrome or the web controller is unavailable', async () => {
    const send = (async () => new Response(JSON.stringify({ error: 'No Chrome' }), { status: 503 })) as typeof fetch
    await expect(runMiniBrowserFallback(
      { action: 'browser_inspect' }, 'session-1', undefined, send,
    )).rejects.toThrow(/MiniBrowser unavailable/)
    await expect(runMiniBrowserFallback(
      { action: 'browser_login', origin: 'https://example.org' }, 'session-1', undefined, send,
    )).rejects.toThrow(/Never send vault credentials/)
  })
})

describe('Computer Use native observation routing', () => {
  it('routes only side-effect-free observations over the legacy desktop pipe', () => {
    expect(legacyDesktopObservationCommandForAction('windows')).toEqual({ type: 'phoenix.desktop.windows' })
    expect(legacyDesktopObservationCommandForAction('screenshot')).toEqual({ type: 'phoenix.desktop.screenshot' })
    expect(legacyDesktopObservationCommandForAction('click')).toBeUndefined()
    expect(legacyDesktopObservationCommandForAction('type')).toBeUndefined()
  })
})

describe('Computer Use argument contract', () => {
  it('requires action-specific coordinates and payloads', () => {
    expect(() =>{  validateComputerArgs({ action: 'click' }) }).toThrow(/x/i)
    expect(() =>{  validateComputerArgs({ action: 'drag', x: 1, y: 2, x2: 3 }) }).toThrow(/y2/i)
    expect(() =>{  validateComputerArgs({ action: 'type', text: '' }) }).toThrow(/non-empty/i)
    expect(() =>{  validateComputerArgs({ action: 'key', keys: 'CTRL+L' }) }).not.toThrow()
    expect(() =>{  validateComputerArgs({ action: 'scroll', delta: -120 }) }).not.toThrow()
    expect(() =>{  validateComputerArgs({ action: 'windows' }) }).not.toThrow()
    expect(() =>{  validateComputerArgs({ action: 'focus' }) }).toThrow(/target/i)
    expect(() =>{  validateComputerArgs({ action: 'focus', target: '7-Zip' }) }).not.toThrow()
    expect(() =>{  validateComputerArgs({ action: 'browser_open', url: 'https://example.com' }) }).not.toThrow()
    expect(() =>{  validateComputerArgs({ action: 'browser_open', url: '' }) }).toThrow(/url/i)
    expect(() =>{  validateComputerArgs({ action: 'browser_back' }) }).not.toThrow()
    expect(() =>{  validateComputerArgs({ action: 'browser_forward' }) }).not.toThrow()
    expect(() =>{  validateComputerArgs({ action: 'browser_reload' }) }).not.toThrow()
    expect(() =>{  validateComputerArgs({ action: 'browser_close' }) }).not.toThrow()
    expect(() =>{  validateComputerArgs({ action: 'browser_focus' }) }).not.toThrow()
    expect(() =>{  validateComputerArgs({ action: 'browser_inspect' }) }).not.toThrow()
    expect(() =>{  validateComputerArgs({ action: 'browser_fill_form', origin: 'https://example.com', fields: [{ field: 0, value: 'synthetic' }] }) }).not.toThrow()
    expect(() =>{  validateComputerArgs({ action: 'browser_fill_form', origin: 'https://example.com' }) }).toThrow(/field/i)
    expect(() =>{  validateComputerArgs({ action: 'browser_click_text', origin: 'https://example.com', text: 'Continue' }) }).not.toThrow()
    expect(() =>{  validateComputerArgs({ action: 'browser_login', origin: 'https://example.com/login' }) }).not.toThrow()
    expect(() =>{  validateComputerArgs({ action: 'browser_login', origin: 'http://example.com/login' }) }).toThrow(/HTTPS/i)
  })

  it('keeps model text and window selectors out of the PowerShell command line', () => {
    const hostile = "hello'; Remove-Item C:\\\\ -Recurse #"
    const invocation = windowsComputerInvocation({ action: 'type', text: hostile, target: '7-Zip Installer' })
    expect(invocation.file).toBe('powershell.exe')
    expect(invocation.argv.join(' ')).not.toContain(hostile)
    expect(invocation.argv.join(' ')).not.toContain('7-Zip Installer')
    expect(invocation.env.PHX_TEXT).toBe(hostile)
    expect(invocation.env.PHX_TARGET).toBe('7-Zip Installer')
    expect(invocation.env.PHX_ACTION).toBe('type')
  })

  it('streams the fixed desktop driver over stdin instead of embedding it in argv', () => {
    const invocation = windowsComputerInvocation({ action: 'windows' })
    expect(invocation.argv).toContain('-STA')
    expect(invocation.argv).toContain('-Command')
    expect(invocation.argv.at(-1)).toContain('[scriptblock]::Create([Console]::In.ReadToEnd())')
    expect(invocation.argv.join(' ').length).toBeLessThan(256)
    expect(invocation.argv.join(' ')).not.toContain('Invoke-Expression')
    const driver = (invocation as unknown as { stdin?: string }).stdin
    expect(driver).toBeDefined()
    expect(driver).toContain('[FieldOffset(0)] public MOUSEINPUT mi;')
    expect(driver).toContain('[FieldOffset(0)] public KEYBDINPUT ki;')
    expect(driver).toContain('[FieldOffset(0)] public HARDWAREINPUT hi;')
    expect(driver).toContain('Marshal.SizeOf(typeof(INPUT))')
    expect(driver).toContain('EnumWindows')
    expect(driver).toContain('SetForegroundWindow')
    expect(driver).toContain('GetForegroundWindow')
    expect(driver).toContain('AttachThreadInput')
    expect(driver).toContain('[DllImport("kernel32.dll", ExactSpelling = true)]')
    expect(driver).not.toMatch(/\[DllImport\("user32\.dll"\)\]\s*private static extern uint GetCurrentThreadId/u)
  })

  it('forces a fresh observation after state-changing desktop actions', () => {
    expect(shouldCaptureAfterAction('click')).toBe(true)
    expect(shouldCaptureAfterAction('double_click')).toBe(true)
    expect(shouldCaptureAfterAction('drag')).toBe(true)
    expect(shouldCaptureAfterAction('type')).toBe(true)
    expect(shouldCaptureAfterAction('key')).toBe(true)
    expect(shouldCaptureAfterAction('scroll')).toBe(true)
    expect(shouldCaptureAfterAction('focus')).toBe(true)
    expect(shouldCaptureAfterAction('browser_open')).toBe(true)
    expect(shouldCaptureAfterAction('browser_back')).toBe(true)
    expect(shouldCaptureAfterAction('browser_forward')).toBe(true)
    expect(shouldCaptureAfterAction('browser_reload')).toBe(true)
    expect(shouldCaptureAfterAction('browser_close')).toBe(true)
    expect(shouldCaptureAfterAction('browser_focus')).toBe(true)
    expect(shouldCaptureAfterAction('browser_inspect')).toBe(false)
    expect(shouldCaptureAfterAction('browser_fill_form')).toBe(true)
    expect(shouldCaptureAfterAction('browser_click_text')).toBe(true)
    expect(shouldCaptureAfterAction('browser_login')).toBe(true)
    expect(shouldCaptureAfterAction('move')).toBe(false)
    expect(shouldCaptureAfterAction('windows')).toBe(false)
  })

  it('routes browser actions to the native embedded-browser protocol, never the keyboard driver', () => {
    expect(browserCommandForAction({ action: 'browser_open', url: 'https://example.com/path?q=phoenix' }))
      .toEqual({ type: 'phoenix.browser.open', url: 'https://example.com/path?q=phoenix' })
    expect(browserCommandForAction({ action: 'browser_back' })).toEqual({ type: 'phoenix.browser.back' })
    expect(browserCommandForAction({ action: 'browser_forward' })).toEqual({ type: 'phoenix.browser.forward' })
    expect(browserCommandForAction({ action: 'browser_reload' })).toEqual({ type: 'phoenix.browser.reload' })
    expect(browserCommandForAction({ action: 'browser_close' })).toEqual({ type: 'phoenix.browser.close' })
    expect(browserCommandForAction({ action: 'browser_focus' })).toEqual({ type: 'phoenix.browser.focus' })
    expect(browserCommandForAction({ action: 'browser_inspect' })).toEqual({ type: 'phoenix.browser.inspect' })
    expect(browserCommandForAction({
      action: 'browser_fill_form',
      origin: 'https://Example.com/form',
      fields: [{ field: 2, value: 'synthetic' }],
      submit: true,
    })).toEqual({
      type: 'phoenix.browser.fill-form',
      origin: 'https://example.com',
      fields: [{ field: 2, value: 'synthetic' }],
      submit: true,
    })
    expect(browserCommandForAction({
      action: 'browser_click_text',
      origin: 'https://example.com/path',
      text: 'Continue',
    })).toEqual({
      type: 'phoenix.browser.click-text',
      origin: 'https://example.com',
      text: 'Continue',
    })
    expect(browserCommandForAction({
      action: 'browser_login',
      origin: 'https://example.com/sign-in',
    })).toEqual({
      type: 'phoenix.browser.login',
      origin: 'https://example.com',
      submit: true,
    })
    expect(() => windowsComputerInvocation({ action: 'browser_open', url: 'https://example.com' }))
      .toThrow(/desktop control channel/i)
  })

  it('accepts schema 1 and schema 2 desktop control descriptors during rolling upgrades', () => {
    expect(parseDesktopBrowserControlDescriptor('{"schema":1,"pipeName":"PhoenixDesktop.Browser.abc-123"}'))
      .toEqual({ schema: 1, pipeName: 'PhoenixDesktop.Browser.abc-123' })
    expect(parseDesktopBrowserControlDescriptor('{"schema":2,"pipeName":"PhoenixDesktop.Browser.abc"}'))
      .toEqual({ schema: 2, pipeName: 'PhoenixDesktop.Browser.abc' })
    expect(() => parseDesktopBrowserControlDescriptor('{"schema":3,"pipeName":"PhoenixDesktop.Browser.abc"}'))
      .toThrow(/schema/i)
    expect(() => parseDesktopBrowserControlDescriptor('{"schema":1,"pipeName":"..\\\\evil"}'))
      .toThrow(/pipe/i)
  })

  it('builds schema 2 resident requests for the full Computer action vocabulary', () => {
    expect(residentComputerRequestForAction(
      { action: 'click', target: 'Phoenix', x: 100, y: 200, button: 'right' },
      '00000000-0000-4000-8000-000000000001',
    )).toEqual({
      schema: 2,
      requestId: '00000000-0000-4000-8000-000000000001',
      type: 'click',
      target: 'Phoenix',
      x: 100,
      y: 200,
      button: 'right',
    })
    expect(residentComputerRequestForAction(
      { action: 'browser_inspect' },
      '00000000-0000-4000-8000-000000000002',
    )).toEqual({
      schema: 2,
      requestId: '00000000-0000-4000-8000-000000000002',
      type: 'browser_inspect',
    })
    const login = residentComputerRequestForAction(
      { action: 'browser_login', origin: 'https://Example.com/sign-in' },
      '00000000-0000-4000-8000-000000000003',
    )
    expect(login).toEqual({
      schema: 2,
      requestId: '00000000-0000-4000-8000-000000000003',
      type: 'browser_login',
      origin: 'https://example.com',
    })
    expect(JSON.stringify(login)).not.toMatch(/account|secret|password/i)
  })

  it('rejects key strings outside the closed combo grammar', () => {
    expect(() =>{  validateComputerArgs({ action: 'key', keys: 'CTRL+L;calc.exe' }) }).toThrow(/unsupported/i)
  })
})

const windowsIt = process.platform === 'win32' ? it : it.skip

describe('Computer Use native Windows driver', () => {
  windowsIt('compiles the embedded driver and enumerates the interactive desktop', async () => {
    const output = await runWindowsComputerAction({ action: 'windows' })
    expect(typeof output).toBe('string')
  }, 60_000)
})

describe('Desktop Live side-pane preflight', () => {
  it('carries the conversation owner and target without shell text', () => {
    expect(desktopPreviewCommandForAction({ action: 'focus', target: 'Paint' }, 'session-4')).toEqual({
      type: 'phoenix.desktop.preview', target: 'Paint', sessionId: 'session-4', observe: false,
    })
    expect(desktopPreviewCommandForAction({ action: 'screenshot' }, 'session-4').observe).toBe(true)
    expect(() => desktopPreviewCommandForAction({ action: 'click', x: 4, y: 8 }, '../../unsafe')).toThrow(/session id/i)
  })
})

describe('native Windows Paint task ownership', () => {
  const human = (text: string) => ({
    type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
  })
  it('restricts browser actions for a Paint prompt, not across the whole conversation', () => {
    expect(nativeDesktopTurnActive([human('entra en paint y crea una carita')])).toBe(true)
    expect(nativeDesktopTurnActive([human('abre Paint y haz un trazo')])).toBe(true)
    expect(nativeDesktopTurnActive([human('abre Paint'), {
      type: 'user/message', data: { source: { kind: 'plugin' }, content: [{ type: 'text', text: 'browser inspect' }] },
    }])).toBe(true)
    expect(nativeDesktopTurnActive([human('abre Paint'), human('ahora abre YouTube en Chrome')])).toBe(false)
    expect(nativeDesktopTurnActive([human('busca un tutorial de Paint en Chrome')])).toBe(false)
  })
  it('uses verified window handles instead of title guessing', () => {
    expect(normalizedDesktopTarget('hwnd=0x420024 title=Sin título - Paint')).toBe('hwnd:0x420024')
    expect(normalizedDesktopTarget('hwnd:0x420024')).toBe('hwnd:0x420024')
    expect(normalizedDesktopTarget('pid=1234 title=Paint')).toBe('pid:1234')
    expect(normalizedDesktopTarget('Sin título - Paint')).toBe('Sin título - Paint')
    expect(windowsComputerInvocation({ action: 'focus', target: 'hwnd=0x420024' }).env.PHX_TARGET).toBe('hwnd:0x420024')
  })
  it('honors background focus mode before a minimized window can be restored or activated', () => {
    const driver = windowsComputerInvocation({ action: 'focus', target: 'Paint' }).stdin
    const focus = driver.slice(driver.indexOf('public static string FocusWindow'), driver.indexOf('private static void GuardTarget'))
    const suppress = focus.indexOf('Environment.GetEnvironmentVariable("PHX_NO_ACTIVATE") == "1"')
    expect(suppress).toBeGreaterThan(focus.indexOf('IntPtr hWnd = ResolveWindow(selector);'))
    expect(suppress).toBeLessThan(focus.indexOf('ShowWindowAsync(hWnd, SW_RESTORE);'))
    expect(focus).toContain('return DescribeWindow(hWnd) + " restored=false activation=skipped";')
    expect(windowsComputerInvocation({ action: 'focus', target: 'Paint' }).env.PHX_NO_ACTIVATE).toBeUndefined()
  })

  it('separates deliberate bounded focus retry from guarded clicks', () => {
    const driver = windowsComputerInvocation({ action: 'focus', target: 'Paint' }).stdin
    expect(driver).toContain('for (int attempt = 0; attempt < 3')
    expect(driver).toContain('target lost foreground')
    expect(driver).not.toContain('if (!String.IsNullOrWhiteSpace(selector)) FocusWindow(selector, false)')
  })
})

describe('monotonic native Windows turn browser/image fallback guard', () => {
  const user = (text: string) => [{
    type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
  }]
  const paint = user('entra en Paint y crea una carita')
  it('rejects Chrome, browser, and generated images for native Paint requests', () => {
    expect(nativeDesktopFallbackDenied('mcp__chrome__inspect_page', {}, paint)).toMatch(/native Windows/u)
    expect(nativeDesktopFallbackDenied('mcp__browser__navigate', {}, paint)).toMatch(/native Windows/u)
    expect(nativeDesktopFallbackDenied('computer', { action: 'browser_inspect' }, paint)).toMatch(/native Windows/u)
    expect(nativeDesktopFallbackDenied('image_generation', {}, paint)).toMatch(/native Windows/u)
    expect(nativeDesktopFallbackDenied('phoenix_3d', {}, paint)).toMatch(/native Windows/u)
  })
  it('permits native Computer and shell, and does not leak the lock across turns', () => {
    expect(nativeDesktopFallbackDenied('computer', { action: 'focus', target: 'hwnd:0x420024' }, paint)).toBeUndefined()
    expect(nativeDesktopFallbackDenied('computer', { action: 'screenshot' }, paint)).toBeUndefined()
    expect(nativeDesktopFallbackDenied('pwsh', { script: 'mspaint' }, paint)).toBeUndefined()
    expect(nativeDesktopFallbackDenied('mcp__chrome__inspect_page', {}, user('abre Chrome'))).toBeUndefined()
    expect(nativeDesktopFallbackDenied('image_generation', {}, user('genera una carita'))).toBeUndefined()
  })
})


describe('Windows semantic UI Automation', () => {
  it('requires exact window and fresh semantic element identifiers', () => {
    expect(() => validateComputerArgs({ action: 'uia_inspect', target: 'Notepad' })).toThrow(/exact hwnd/)
    expect(() => validateComputerArgs({ action: 'uia_invoke', target: 'hwnd:0x123' })).toThrow(/runtime ID/)
    expect(() => validateComputerArgs({ action: 'uia_invoke', target: 'hwnd:0x123', element: '1;exit' })).toThrow(/runtime ID/)
    expect(() => validateComputerArgs({ action: 'uia_set_value', target: 'hwnd:0x123', element: '42,7' })).toThrow(/requires text/)
    expect(() => validateComputerArgs({ action: 'uia_invoke', target: 'hwnd:0x123', element: '42,-7,9' })).not.toThrow()
  })
  it('does not widen existing observation or interaction authority', () => {
    expect(() => assertComputerActionAllowed('observe', 'uia_inspect')).not.toThrow()
    expect(() => assertComputerActionAllowed('observe', 'uia_invoke')).toThrow(/interact/)
    expect(() => assertComputerActionAllowed('off', 'uia_inspect')).toThrow(/disabled/)
    expect(computerActionNeedsApproval('workspace-write', 'uia_inspect')).toBe(false)
    expect(computerActionNeedsApproval('workspace-write', 'uia_invoke')).toBe(true)
    expect(desktopPreviewCommandForAction({ action: 'uia_inspect', target: 'hwnd:0x123' }, 's-test').observe).toBe(true)
    expect(desktopPreviewCommandForAction({ action: 'uia_invoke', target: 'hwnd:0x123', element: '42,7' }, 's-test').observe).toBe(false)
  })
  it('uses fixed driver source, scoped environment, bounded traversal and semantic receipts', () => {
    const text = 'not executable: ; $env:secret'
    const invocation = windowsComputerInvocation({ action: 'uia_set_value', target: 'hwnd:0x123', element: '42,7', uiaIdentity: '123:456', text })
    expect(invocation.env).toMatchObject({ PHX_UIA_ELEMENT: '42,7', PHX_UIA_IDENTITY: '123:456', PHX_TEXT: text })
    expect(invocation.stdin).not.toContain(text)
    expect(invocation.stdin).toContain('UIAutomationClient')
    expect(invocation.stdin).toContain('IsPassword')
    expect(invocation.stdin).toContain('GetRuntimeId()')
    expect(invocation.stdin).toContain('visited -lt 400')
    expect(invocation.stdin).toContain('applicationGoalVerified=$false')
    expect(invocation.timeoutMs).toBe(12_000)
    expect(shouldCaptureAfterAction('uia_invoke')).toBe(false)
  })
})

describe('Resident Windows state', () => {
  const receipt = {
    schema:'phoenix.windows-state.v1', observedAt:123456,
    events:{ status:'active',revision:4,lastEventAt:123450,foregroundChanges:1,visibilityChanges:1,geometryChanges:1,minimizeChanges:1 },
    foreground:{ processName:'EXCEL',minimized:false },
    power:{ line:'Online',batteryPresent:true,batteryPercent:80 },
    historyStored:false,contentCaptured:false,permissionsGranted:false,
  }
  it('reads through the existing native observation gate without opening a viewer', () => {
    expect(legacyDesktopObservationCommandForAction('windows_state')).toEqual({ type:'phoenix.desktop.windows-state' })
    expect(() => assertComputerActionAllowed('observe','windows_state')).not.toThrow()
    expect(() => assertComputerActionAllowed('off','windows_state')).toThrow()
    expect(computerActionNeedsApproval('workspace-write','windows_state')).toBe(false)
    expect(shouldCaptureAfterAction('windows_state')).toBe(false)
    expect(computerActionWithPinnedTarget({ action:'windows_state' },'hwnd:0x42')).toEqual({ action:'windows_state' })
    expect(() => windowsComputerInvocation({ action:'windows_state' })).toThrow(/native desktop broker/)
  })
  it('validates native evidence without leaking unrelated data or trusting malformed state', () => {
    const result: unknown = JSON.parse(validatedWindowsState(JSON.stringify({ ...receipt, windowTitle:'private document' })))
    expect(result).toEqual(receipt)
    expect(() => validatedWindowsState(JSON.stringify({ ...receipt, permissionsGranted:true }))).toThrow()
    expect(() => validatedWindowsState(JSON.stringify({ ...receipt,power:{ ...receipt.power,batteryPercent:101 } }))).toThrow()
    expect(() => validatedWindowsState('{}')).toThrow()
  })
})

it('keeps observations and retains the transition allowance for submissions and shortcuts', () => {
  const target = 'hwnd:0x123'
  const details = 'hwnd=0x123 pid=42 active=true title=Editor'
  expect(desktopObservationDelay({ action: 'click', target }, 'hwnd=0x234')).toBe(250)
  expect(desktopObservationDelay({ action: 'type' }, details)).toBe(250)
  for (const action of ['type', 'scroll', 'click', 'key'] as const) {
    expect(desktopObservationDelay({ action, target, keys: 'LEFT' }, details)).toBeLessThan(150)
    expect(shouldCaptureAfterAction(action)).toBe(true)
  }
  expect(desktopObservationDelay({ action: 'move' }, details)).toBe(0)
  for (const keys of ['ENTER', 'ALT+TAB', 'CTRL+S', 'F5']) {
    expect(desktopObservationDelay({ action: 'key', target, keys }, details)).toBe(250)
  }
  for (const action of ['double_click', 'drag', 'focus', 'browser_open'] as const) {
    expect(desktopObservationDelay({ action, target }, details)).toBe(250)
  }
})

describe('Application opening through the native permission broker', () => {
  it('admits one literal installed-app name without inheriting a prior window', () => {
    const requested = { action: 'app_open', app_name: 'Calculadora' } as const
    expect(() => { validateComputerArgs(requested) }).not.toThrow()
    expect(computerActionWithPinnedTarget(requested, 'hwnd:0x420024')).toEqual(requested)
  })

  it('rejects app names with a path, command, URI, wildcard, or extra execution fields', () => {
    for (const name of ['C:\\Windows\\notepad.exe', 'https://localhost', 'Calc;whoami', '*', 'a\ncalc', ' Calculadora ']) {
      expect(() => { validateComputerArgs({ action: 'app_open', app_name: name }) }).toThrow()
    }
    expect(() => { validateComputerArgs({ action: 'app_open', app_name: 'Calculadora', target: 'hwnd:0x42' }) }).toThrow()
    expect(() => { validateComputerArgs({ action: 'app_open', app_name: 'Calculadora', text: 'args' }) }).toThrow()
  })

  it('requires an owning interactive session and explicit one-time approval', () => {
    expect(() => { assertComputerActionAllowed('observe', 'app_open') }).toThrow()
    expect(() => { assertComputerActionAllowed('off', 'app_open') }).toThrow()
    expect(computerActionNeedsApproval('workspace-write', 'app_open')).toBe(true)
    expect(computerActionNeedsApproval('danger-full-access', 'app_open')).toBe(true)
  })

  it('never falls back to a generic PowerShell actuator or a global screenshot', () => {
    expect(() => windowsComputerInvocation({ action: 'app_open', app_name: 'Calculadora' } as const))
      .toThrow(/native.*broker/iu)
    expect(shouldCaptureAfterAction('app_open')).toBe(false)
  })
})
describe('Native application opening protocol', () => {
  it('does not downgrade an app request to the old resident protocol', () => {
    expect(() => residentComputerRequestForAction({ action: 'app_open', app_name: 'Calculadora' }, 'aaaa0000-0000-4000-8000-000000000000')).toThrow(/unsupported|native.*broker/iu)
  })

  it('sends only the literal app name and owning session to the native broker', () => {
    expect(typeof computerApi.desktopAppOpenCommand).toBe('function')
    expect(computerApi.desktopAppOpenCommand({ action: 'app_open', app_name: 'Calculadora' }, 'session-qa')).toEqual({
      type: 'phoenix.desktop.app-open', appName: 'Calculadora', sessionId: 'session-qa',
    })
    expect(() => computerApi.desktopAppOpenCommand({ action: 'app_open', app_name: 'Calculadora' }, '')).toThrow()
  })

  it('never treats dispatch or mismatched identities as a verified window', () => {
    expect(typeof computerApi.validateAppOpenReceipt).toBe('function')
    const good = { schema: 'phoenix.app-open.v1', appName: 'Calculadora', status: 'opened_verified', hwnd: '0x123' }
    expect(computerApi.validateAppOpenReceipt(JSON.stringify(good), 'Calculadora')).toEqual(good)
    expect(computerApi.validateAppOpenReceipt(JSON.stringify({ ...good, status: 'existing_verified' }), 'Calculadora').hwnd).toBe('0x123')
    expect(() => computerApi.validateAppOpenReceipt(JSON.stringify({ ...good, appName: 'Otra app' }), 'Calculadora')).toThrow()
    expect(() => computerApi.validateAppOpenReceipt(JSON.stringify({ ...good, hwnd: '0x0' }), 'Calculadora')).toThrow()
    expect(() => computerApi.validateAppOpenReceipt(JSON.stringify({ ...good, status: 'active_unverified' }), 'Calculadora')).toThrow()
    expect(computerApi.validateAppOpenReceipt(JSON.stringify({
      schema: 'phoenix.app-open.v1', appName: 'Calculadora', status: 'active_unverified',
    }), 'Calculadora').status).toBe('active_unverified')
  })
})
it('only advertises app opening on a native launcher that explicitly supports it', () => {
  const pipeName = 'PhoenixDesktop.Browser.qa'
  expect(parseDesktopBrowserControlDescriptor(JSON.stringify({ schema: 1, pipeName, appOpen: true })))
    .toEqual({ schema: 1, pipeName, appOpen: true })
  expect(parseDesktopBrowserControlDescriptor(JSON.stringify({ schema: 1, pipeName }))).toEqual({ schema: 1, pipeName })
  expect(parseDesktopBrowserControlDescriptor(JSON.stringify({ schema: 2, pipeName, appOpen: true }))).toEqual({ schema: 2, pipeName })
  expect(parseDesktopBrowserControlDescriptor(JSON.stringify({ schema: 1, pipeName, appOpen: 'true' }))).toEqual({ schema: 1, pipeName })
})
