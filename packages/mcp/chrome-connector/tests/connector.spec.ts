import { describe, expect, it, vi } from 'vitest'
import { buildDedicatedBrowserArgs, chooseActionTab, chooseTab, loadTabSnapshot, resolveTabSelection, normalizeBrowserKey, youtubeSearchUrl } from '../src/server.ts'
import { fullSiteForEmbeddedPage } from '../src/site-shell.ts'

describe('Chrome/Edge MCP connector entry', () => {
  it('imports without starting the stdio server', async () => {
    const connector = await import('../src/index.ts')
    expect(connector.startChromeConnector).toBeTypeOf('function')
  })

  it('launches the dedicated browser with an isolated Chrome 136+ CDP profile', () => {
    const profileDir = 'C:\\Temp\\phoenix-browser-test'
    const args = buildDedicatedBrowserArgs(profileDir)
    expect(args).toContain('--remote-debugging-port=0')
    expect(args).toContain('--remote-debugging-address=127.0.0.1')
    expect(args).toContain(`--user-data-dir=${profileDir}`)
    expect(args).not.toContain('--headless=new')
    expect(args).toContain('--window-size=1280,820')
    expect(args).toContain('--force-device-scale-factor=1')
  })

  it('creates a direct YouTube results URL without separate open, type and submit operations', () => {
    expect(youtubeSearchUrl('  Bob Esponja  ')).toBe('https://www.youtube.com/results?search_query=Bob+Esponja')
    expect(youtubeSearchUrl('niños & música')).toBe('https://www.youtube.com/results?search_query=ni%C3%B1os+%26+m%C3%BAsica')
    expect(() => youtubeSearchUrl('  ')).toThrow(/1 y 256/)
    expect(() => youtubeSearchUrl('x'.repeat(257))).toThrow(/1 y 256/)
  })

  it('keeps headless mode explicit instead of forcing it on visual verification', () => {
    expect(buildDedicatedBrowserArgs('/tmp/phoenix-browser-test', true)).toContain('--headless=new')
    expect(buildDedicatedBrowserArgs('/tmp/phoenix-browser-test', true)).toContain('--mute-audio')
  })

  it('accepts common navigation keys and browser shortcuts with several modifier encodings', () => {
    expect(normalizeBrowserKey('PageDown')).toMatchObject({
      key: 'PageDown', virtualKeyCode: 34, modifiers: 0,
    })
    expect(normalizeBrowserKey('PgDn').key).toBe('PageDown')
    expect(normalizeBrowserKey('Shift+Tab')).toMatchObject({ key: 'Tab', modifiers: 8 })
    expect(normalizeBrowserKey('CTRL+F')).toMatchObject({ key: 'F', modifiers: 2, code: 'KeyF' })
    expect(normalizeBrowserKey('End', ['Control', 'Shift'])).toMatchObject({
      key: 'End', modifiers: 10,
    })
    expect(normalizeBrowserKey('Space')).toMatchObject({
      key: ' ', code: 'Space', text: ' ',
    })
    expect(normalizeBrowserKey('F5').virtualKeyCode).toBe(116)
    expect(normalizeBrowserKey('ArrowDown').virtualKeyCode).toBe(40)
    expect(normalizeBrowserKey('CTRL+END', 8).modifiers).toBe(10)
  })

  it('rejects invalid keyboard representations without dispatching arbitrary text', () => {
    expect(() => normalizeBrowserKey('Ctrl+unknown')).toThrow()
    expect(() => normalizeBrowserKey('Alt+bad+End')).toThrow()
    expect(() => normalizeBrowserKey('Enter', 'NotARealModifier')).toThrow()
    expect(() => normalizeBrowserKey('End', 16)).toThrow()
    expect(() => normalizeBrowserKey('')).toThrow()
  })

  it('does not fall back to another tab when an explicit id is missing', () => {
    const first = { id: 'first', title: 'First', url: 'https://example.com', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/first' }
    expect(() => chooseTab([first], 'missing')).toThrow('No existe la pestaña missing')
  })

  it('requires an exact mutation tab and never substitutes a stale or ambiguous preference', () => {
    const first = { id: 'first', title: 'First', url: 'https://example.test' }
    const second = { id: 'second', title: 'Second', url: 'https://other.test' }
    expect(chooseActionTab([first], undefined, undefined)).toBe(first)
    expect(chooseActionTab([first, second], undefined, 'second')).toBe(second)
    expect(chooseActionTab([first, second], 'first', 'stale')).toBe(first)
    expect(() => chooseActionTab([first], undefined, 'closed')).toThrow('ACTION_TAB_STALE_OR_AMBIGUOUS')
    expect(() => chooseActionTab([first], 'closed', 'first')).toThrow('ACTION_TAB_STALE_OR_AMBIGUOUS')
    expect(() => chooseActionTab([first, second])).toThrow('ACTION_TAB_REQUIRED')
    expect(() => chooseActionTab([])).toThrow('ACTION_TAB_REQUIRED')
    expect(() => chooseActionTab([first, first], 'first')).toThrow('ACTION_TAB_STALE_OR_AMBIGUOUS')
    // Legacy read/navigation choice remains unchanged.
    expect(chooseTab([first, second], undefined, 'closed')).toBe(first)
  })
  it('does not turn an implicit read fallback into a new action target', () => {
    const first = { id: 'first', title: 'First', url: 'https://example.test' }
    const second = { id: 'second', title: 'Second', url: 'https://other.test' }
    let preferred: string | undefined = first.id
    const read = resolveTabSelection([second], undefined, preferred, 'read')
    expect(read).toEqual({ tab: { ...second, actionTargetSelection: 'explicit_required' }, remember: false })
    if (read.remember) preferred = read.tab.id
    expect(preferred).toBe(first.id)
    expect(() => resolveTabSelection([second], undefined, preferred, 'action')).toThrow('ACTION_TAB_STALE_OR_AMBIGUOUS')
    const explicit = resolveTabSelection([second], second.id, preferred, 'read')
    expect(explicit).toEqual({ tab: second, remember: true })
    if (explicit.remember) preferred = explicit.tab.id
    expect(resolveTabSelection([second], undefined, preferred, 'action')).toEqual({ tab: second, remember: true })
    expect(resolveTabSelection([first, second])).toEqual({
      tab: { ...first, actionTargetSelection: 'explicit_required' }, remember: false,
    })
    expect(resolveTabSelection([first])).toEqual({ tab: first, remember: true })
    expect(resolveTabSelection([first, first], first.id).remember).toBe(false)
    expect(resolveTabSelection([second], undefined, first.id, 'navigation')).toEqual({ tab: second, remember: true })
  })
  it('resolves the endpoint once when loading a tab snapshot', async () => {
    const tab = { id: 'selected', title: 'Selected', url: 'https://example.com',
      webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/selected', type: 'page' }
    const resolveEndpoint = vi.fn(async () => 'http://127.0.0.1:9222')
    const readJson = vi.fn(async () => [tab]) as unknown as <T>(url: string) => Promise<T>
    const snapshot = await loadTabSnapshot('conversation-1', resolveEndpoint, readJson)
    expect(resolveEndpoint).toHaveBeenCalledOnce()
    expect(readJson).toHaveBeenCalledWith('http://127.0.0.1:9222/json/list')
    expect(snapshot).toEqual({ endpoint: 'http://127.0.0.1:9222', tabs: [tab] })
  })
})

describe('Full-site shell recovery in Chrome MCP', () => {
  it('resolves the publisher website but not unrelated or impersonated domains', () => {
    expect(fullSiteForEmbeddedPage('https://deportes.juancitosport.com.do/BOSSWagering/Sportsbook/InternetBetTaker20'))
      .toBe('https://www.juancitosport.com.do/deportes/')
    expect(fullSiteForEmbeddedPage('https://www.juancitosport.com.do/deportes/')).toBeUndefined()
    expect(fullSiteForEmbeddedPage('https://bad.juancitosport.com.do/BOSSWagering/Sportsbook/')).toBeUndefined()
  })
})
