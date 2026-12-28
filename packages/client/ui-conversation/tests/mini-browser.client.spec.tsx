// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MiniBrowser } from '../src/client/chat/MiniBrowser.tsx'

const originalCreateObjectUrl = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
const originalRevokeObjectUrl = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
const originalMediaDevices = Object.getOwnPropertyDescriptor(window.navigator, 'mediaDevices')
const originalDocumentHidden = Object.getOwnPropertyDescriptor(document, 'hidden')
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  if (originalCreateObjectUrl) Object.defineProperty(URL, 'createObjectURL', originalCreateObjectUrl)
  else Reflect.deleteProperty(URL, 'createObjectURL')
  if (originalRevokeObjectUrl) Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectUrl)
  else Reflect.deleteProperty(URL, 'revokeObjectURL')
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  if (originalMediaDevices) Object.defineProperty(window.navigator, 'mediaDevices', originalMediaDevices)
  else Reflect.deleteProperty(window.navigator, 'mediaDevices')
  if (originalDocumentHidden) Object.defineProperty(document, 'hidden', originalDocumentHidden)
  else Reflect.deleteProperty(document, 'hidden')
})

const state = {
  available: true,
  tabId: 'shared-tab',
  url: 'https://www.youtube.com/',
  title: 'YouTube',
  tabs: [{ id: 'shared-tab', title: 'YouTube', url: 'https://www.youtube.com/' }],
}
function installBrowserMock(current: typeof state = state) {
  const calls: Array<{ type: string; url?: string }> = []
  vi.stubGlobal('fetch', vi.fn(async (input: string, options?: { body?: string }) => {
    if (input.startsWith('/phoenix-mini-browser/frame')) {
      return new Response(new Uint8Array([255, 216, 255, 217]), {
        status: 200, headers: { 'content-type': 'image/jpeg' },
      })
    }
    if (input.startsWith('/phoenix-mini-browser/action') && options?.body) {
      calls.push(JSON.parse(options.body) as { type: string; url?: string })
    }
    return new Response(JSON.stringify(current), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }))
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true, value: vi.fn(() => 'blob:phoenix-browser-test'),
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true, value: vi.fn(),
  })
  return calls
}

describe('MiniBrowser in Phoenix conversation', () => {
  it('draws the action pointer at the matching captured frame and removes it when inactive', async () => {
    const site = { ...state, url: 'https://example.test/form', title: 'Fixture', tabs: [] }
    installBrowserMock(site)
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.startsWith('/phoenix-mini-browser/frame')
      ? new Response(new Uint8Array([255, 216, 255, 217]), {
        headers: { 'content-type': 'image/jpeg', 'x-phoenix-action-pointer': '0.25000,0.50000,field' },
      })
      : new Response(JSON.stringify(site), { headers: { 'content-type': 'application/json' } })))
    const view = render(<MiniBrowser sessionId="pointer-fixture" requested />)
    const frame = await screen.findByAltText('Página actual: Fixture')
    Object.defineProperties(frame, { naturalWidth: { value: 1280 }, naturalHeight: { value: 800 } })
    fireEvent.load(frame)
    const cursor = view.container.querySelector('svg[viewBox="0 0 160 100"]')
    expect(cursor?.querySelector('g')?.getAttribute('transform')).toBe('translate(40 50)')
    view.rerender(<MiniBrowser sessionId="pointer-fixture" requested active={false} />)
    expect(view.container.querySelector('svg[viewBox="0 0 160 100"]')).toBeNull()
  })

  it('marks only an unconfirmed compact viewport as pending, without disabling expand or pin', async () => {
    installBrowserMock({ ...state, url: 'about:blank', title: '', tabs: [] })
    const pin = vi.fn()
    const pending = render(<MiniBrowser sessionId="blank-layout" requested compact onPinChange={pin} />)
    const region = await screen.findByRole('region', { name: 'Navegador de Kira' })
    expect(region.getAttribute('data-browser-pending')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Fijar' }))
    expect(pin).toHaveBeenCalledWith(true)
    fireEvent.click(screen.getByRole('button', { name: 'Ampliar' }))
    expect(screen.getByRole('region', { name: 'Navegador de Kira' }).hasAttribute('data-browser-pending')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Reducir' }))
    expect(screen.getByRole('region', { name: 'Navegador de Kira' }).getAttribute('data-browser-pending')).toBe('true')
    pending.unmount()
    installBrowserMock()
    render(<MiniBrowser sessionId="confirmed-layout" requested compact />)
    await screen.findByAltText('Página actual: YouTube')
    expect(screen.getByRole('region', { name: 'Navegador de Kira' }).hasAttribute('data-browser-pending')).toBe(false)
  })
  it('keeps the adaptive dock minimal until the person opens advanced tools', async () => {
    installBrowserMock()
    const pin=vi.fn(),close=vi.fn()
    render(<MiniBrowser sessionId="compact-session" requested compact
      onPinChange={pin} onClose={close}/>)
    await waitFor(()=>expect(screen.getByRole('region',{ name:'Navegador de Kira' })).toBeTruthy())
    expect(screen.queryByRole('textbox',{ name:'Dirección web' })).toBeNull()
    fireEvent.click(screen.getByRole('button',{ name:'Más herramientas del navegador' }))
    expect(screen.getByRole('textbox',{ name:'Dirección web' })).toBeTruthy()
    expect(pin).toHaveBeenCalledWith(true)
    fireEvent.click(screen.getByRole('button',{ name:'Cerrar navegador y volver al chat' }))
    expect(close).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('region',{ name:'Navegador de Kira' })).toBeNull()
  })

  it('opens a real public research source after Chrome is available, once per URL', async () => {
    const blank = { ...state, url: 'about:blank', title: '',
      tabs: [{ id: 'shared-tab', title: '', url: 'about:blank' }] }
    const calls = installBrowserMock(blank)
    const view = render(<MiniBrowser sessionId="research-fetch-1" requested
      sourceUrl="https://hai.stanford.edu/ai-index" />)
    await waitFor(() => expect(calls.filter(call => call.type === 'open'))
      .toHaveLength(1))
    expect(calls.filter(call => call.type === 'open')[0]).toMatchObject({
      type: 'open', url: 'https://hai.stanford.edu/ai-index',
    })
    view.rerender(<MiniBrowser sessionId="research-fetch-1" requested
      sourceUrl="https://hai.stanford.edu/ai-index" />)
    await act(async () => { await Promise.resolve() })
    expect(calls.filter(call => call.type === 'open')).toHaveLength(1)
    view.rerender(<MiniBrowser sessionId="research-fetch-1" requested
      sourceUrl="https://pubmed.ncbi.nlm.nih.gov/" />)
    await waitFor(() => expect(calls.filter(call => call.type === 'open'))
      .toHaveLength(2))
    expect(calls.filter(call => call.type === 'open')[1]?.url)
      .toBe('https://pubmed.ncbi.nlm.nih.gov/')
  })

  it('keeps the saved-credential login attempt alive when its parent callback changes', async () => {
    const site = { ...state, url: 'https://example.org/login',
      tabs: [{ id: 'shared-tab', title: 'Acceso', url: 'https://example.org/login' }] }
    let resolveUse: ((value: Response) => void) | undefined
    let used = 0
    const pending = new Promise<Response>((resolve) => { resolveUse = resolve })
    vi.stubGlobal('fetch', vi.fn(async (raw: string) => {
      const url = String(raw)
      if (url.startsWith('/phoenix-secure-login/status')) return new Response(
        JSON.stringify({ saved: true, automatic: true }), { status: 200 })
      if (url.startsWith('/phoenix-secure-login/detect')) return new Response(
        JSON.stringify({ required: true, formVisible: true }), { status: 200 })
      if (url.startsWith('/phoenix-secure-login/use')) {
        used++
        return pending
      }
      if (url.startsWith('/phoenix-mini-browser/frame')) return new Response(
        new Uint8Array([255, 216, 255, 217]), { status: 200,
          headers: { 'content-type': 'image/jpeg' } })
      return new Response(JSON.stringify(site), { status: 200,
        headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true, value: vi.fn(() => 'blob:pending-credential-login'),
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true, value: vi.fn(),
    })
    const initial = vi.fn()
    const updated = vi.fn()
    const view = render(<MiniBrowser sessionId="saved-pending" requested onSecureLoginRequest={initial} />)
    await waitFor(() => expect(used).toBe(1))
    view.rerender(<MiniBrowser sessionId="saved-pending" requested onSecureLoginRequest={updated} />)
    await act(async () => {
      resolveUse?.(new Response(JSON.stringify({ status: 'login-form-not-found' }), { status: 200 }))
      await pending
    })
    await waitFor(() => expect(updated).toHaveBeenCalledWith(expect.objectContaining({
      saved: true, diagnostic: expect.stringContaining('No se completó el inicio automático'),
    })))
    expect(used).toBe(1)
  })

  it('offers the saved-access card for a saved login even if Chrome CDP is unavailable', async () => {
    const request = vi.fn()
    const onSite = { ...state, url: 'https://example.org/login', title: 'Iniciar sesión',
      tabs: [{ id: 'shared-tab', title: 'Iniciar sesión', url: 'https://example.org/login' }] }
    vi.stubGlobal('fetch', vi.fn(async (raw: string) => {
      const input = String(raw)
      if (input.startsWith('/phoenix-secure-login/status')) return new Response(
        JSON.stringify({ saved: true, automatic: false }), { status: 200 })
      if (input.startsWith('/phoenix-secure-login/detect')) return new Response(
        JSON.stringify({ error: 'CDP unavailable' }), { status: 503 })
      if (input.startsWith('/phoenix-mini-browser/frame')) return new Response(
        new Uint8Array([255, 216, 255, 217]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
      return new Response(JSON.stringify(onSite), { status: 200,
        headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:secure-ask-test') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="test-chat" requested onSecureLoginRequest={request} />)
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith(expect.objectContaining({
        origin: 'https://example.org', tabId: 'shared-tab', saved: true,
        diagnostic: expect.stringContaining('No fue posible comprobar el acceso'),
      }))
    })
  })

  it('does not display an empty Secure Ask form during an authorized automatic login', async () => {
    const request = vi.fn()
    let uses = 0
    const onSite = { ...state, url: 'https://example.org/deportes/', title: 'Sports',
      tabs: [{ id: 'shared-tab', title: 'Sports', url: 'https://example.org/deportes/' }] }
    vi.stubGlobal('fetch', vi.fn(async (raw: string) => {
      const input = String(raw)
      if (input.startsWith('/phoenix-secure-login/status')) return new Response(
        JSON.stringify({ saved: true, automatic: true }), { status: 200 })
      if (input.startsWith('/phoenix-secure-login/detect')) return new Response(
        JSON.stringify({ required: true, formVisible: true, fields: [] }), { status: 200 })
      if (input.startsWith('/phoenix-secure-login/use')) {
        uses++
        return new Response(JSON.stringify({ status: 'submitted' }), { status: 200 })
      }
      if (input.startsWith('/phoenix-mini-browser/frame')) return new Response(
        new Uint8Array([255, 216, 255, 217]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
      return new Response(JSON.stringify(onSite), { status: 200,
        headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:auto-login-test') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="test-chat" requested onSecureLoginRequest={request} />)
    await waitFor(() => expect(uses).toBe(1))
    expect(request).not.toHaveBeenCalledWith(expect.objectContaining({
      origin: 'https://example.org', saved: true,
    }))
  })

  it('opens the in-page login dialog before asking for site-specific credentials', async () => {
    const request = vi.fn()
    let opened = 0
    const onSite = { ...state, url: 'https://example.org/sports', title: 'Sports',
      tabs: [{ id: 'shared-tab', title: 'Sports', url: 'https://example.org/sports' }] }
    vi.stubGlobal('fetch', vi.fn(async (raw: string) => {
      const url = String(raw)
      if (url.startsWith('/phoenix-secure-login/status')) return new Response(
        JSON.stringify({ saved: false, automatic: false }), { status: 200 })
      if (url.startsWith('/phoenix-secure-login/detect')) return new Response(
        JSON.stringify({ required: true, formVisible: false, canOpenInPlace: true }), { status: 200 })
      if (url.startsWith('/phoenix-secure-login/open')) {
        opened++
        return new Response(JSON.stringify({ required: true }), { status: 200 })
      }
      if (url.startsWith('/phoenix-mini-browser/frame')) return new Response(
        new Uint8Array([255, 216, 255, 217]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
      return new Response(JSON.stringify(onSite), { status: 200,
        headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:open-login') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="test-chat" requested onSecureLoginRequest={request} />)
    await waitFor(() => expect(opened).toBe(1))
    expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ saved: false, origin: 'https://example.org' }))
  })

  it('provides a manual Secure Ask fallback in the browser toolbar', async () => {
    const request = vi.fn()
    const onSite = { ...state, url: 'https://example.org/login', title: 'Acceso',
      tabs: [{ id: 'shared-tab', title: 'Acceso', url: 'https://example.org/login' }] }
    vi.stubGlobal('fetch', vi.fn(async (raw: string) => {
      const input = String(raw)
      if (input.startsWith('/phoenix-secure-login/status')) return new Response(
        JSON.stringify({ saved: false, automatic: false }), { status: 200 })
      if (input.startsWith('/phoenix-secure-login/detect')) return new Response(
        JSON.stringify({ required: true, formVisible: true, fields: [
          { key: 'account', role: 'account', label: 'Número de afiliado', placeholder: 'Afiliación', inputType: 'text', required: true },
          { key: 'secret', role: 'secret', label: 'PIN de acceso', placeholder: 'PIN', inputType: 'password', required: true },
          { key: 'company', role: 'extra', label: 'Código de empresa', placeholder: 'Empresa', inputType: 'text', required: false },
        ] }), { status: 200 })
      if (input.startsWith('/phoenix-mini-browser/frame')) return new Response(
        new Uint8Array([255, 216, 255, 217]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
      return new Response(JSON.stringify(onSite), { status: 200,
        headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:secure-toolbar-test') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="test-chat" requested onSecureLoginRequest={request} />)
    const button = await screen.findByRole('button', { name: 'Abrir acceso seguro' })
    fireEvent.click(button)
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith(expect.objectContaining({
        origin: 'https://example.org', tabId: 'shared-tab', formObserved: true,
        fields: expect.arrayContaining([
          expect.objectContaining({ label: 'Número de afiliado', inputType: 'text' }),
          expect.objectContaining({ label: 'PIN de acceso', inputType: 'password' }),
          expect.objectContaining({ label: 'Código de empresa', role: 'extra' }),
        ]),
      }))
    })
  })

  it('does not offer invented credential fields when manual detection observes no form', async () => {
    const request = vi.fn()
    let detections = 0
    const onSite = { ...state, url: 'https://example.org/home', title: 'Inicio',
      tabs: [{ id: 'shared-tab', title: 'Inicio', url: 'https://example.org/home' }] }
    vi.stubGlobal('fetch', vi.fn(async (raw: string) => {
      const input = String(raw)
      if (input.startsWith('/phoenix-secure-login/status')) return new Response(
        JSON.stringify({ saved: false, automatic: false }), { status: 200 })
      if (input.startsWith('/phoenix-secure-login/detect')) {
        detections++
        return new Response(JSON.stringify({ required: true, formVisible: false, fields: [] }), { status: 200 })
      }
      if (input.startsWith('/phoenix-mini-browser/frame')) return new Response(
        new Uint8Array([255, 216, 255, 217]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
      return new Response(JSON.stringify(onSite), { status: 200,
        headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:secure-unobserved') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="test-chat" requested onSecureLoginRequest={request} />)
    const button = await screen.findByRole('button', { name: 'Abrir acceso seguro' })
    await waitFor(() => expect(detections).toBeGreaterThan(0))
    expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ saved: false }))
    fireEvent.click(button)
    await waitFor(() => expect(request).toHaveBeenCalledWith(expect.objectContaining({
      origin: 'https://example.org', tabId: 'shared-tab', formObserved: false,
    })))
  })
  it('cancels the state request when the browser card is deactivated', async () => {
    let stateSignal: AbortSignal | undefined
    const pending = new Promise<Response>(() => {})
    vi.stubGlobal('fetch', vi.fn((input: string, options?: RequestInit) => {
      if (input.startsWith('/phoenix-mini-browser/state')) {
        stateSignal = options?.signal ?? undefined
        return pending
      }
      return Promise.resolve(new Response(JSON.stringify(state), {
        status: 200, headers: { 'content-type': 'application/json' },
      }))
    }))
    const view = render(<MiniBrowser sessionId="test-chat" requested />)
    await waitFor(() => { expect(stateSignal).toBeInstanceOf(AbortSignal) })
    view.rerender(<MiniBrowser sessionId="test-chat" requested active={false} />)
    await waitFor(() => { expect(stateSignal?.aborted).toBe(true) })
  })

  it('cancels an action and a frame request when the card is deactivated', async () => {
    let actionSignal: AbortSignal | undefined
    let frameSignal: AbortSignal | undefined
    let actionPending = true
    const pendingAction = new Promise<Response>(() => {})
    vi.stubGlobal('fetch', vi.fn((input: string, options?: RequestInit) => {
      if (input.startsWith('/phoenix-mini-browser/state')) {
        return Promise.resolve(new Response(JSON.stringify(state), {
          status: 200, headers: { 'content-type': 'application/json' },
        }))
      }
      if (input.startsWith('/phoenix-mini-browser/frame')) {
        frameSignal = options?.signal ?? undefined
        return Promise.resolve(new Response(new Uint8Array([255, 216, 255, 217]), {
          status: 200, headers: { 'content-type': 'image/jpeg' },
        }))
      }
      if (input.startsWith('/phoenix-mini-browser/action') && actionPending) {
        actionPending = false
        actionSignal = options?.signal ?? undefined
        return pendingAction
      }
      return Promise.resolve(new Response(JSON.stringify(state), {
        status: 200, headers: { 'content-type': 'application/json' },
      }))
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:cancel-test') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    const view = render(<MiniBrowser sessionId="test-chat" />)
    const address = await screen.findByRole('textbox', { name: 'Dirección web' })
    await waitFor(() => { expect(frameSignal).toBeInstanceOf(AbortSignal) })
    fireEvent.change(address, { target: { value: 'http://localhost:3000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ir' }))
    await waitFor(() => { expect(actionSignal).toBeInstanceOf(AbortSignal) })
    view.rerender(<MiniBrowser sessionId="test-chat" active={false} />)
    await waitFor(() => {
      expect(actionSignal?.aborted).toBe(true)
      expect(frameSignal?.aborted).toBe(true)
    })
  })

  it('queues rapid page gestures in order instead of dropping the second one', async () => {
    const actions: Array<{ type: string; key?: string; tabId?: string }> = []
    let releaseFirst: (response: Response) => void = () => undefined
    const firstAction = new Promise<Response>((resolve) => { releaseFirst = resolve })
    vi.stubGlobal('fetch', vi.fn((input: string, options?: RequestInit) => {
      if (input.startsWith('/phoenix-mini-browser/action')) {
        if (typeof options?.body !== 'string') throw new Error('Expected JSON action body')
        const body = JSON.parse(options.body) as { type: string; key?: string; tabId?: string }
        actions.push(body)
        if (actions.length === 1) return firstAction
        return Promise.resolve(new Response(JSON.stringify(state), {
          status: 200, headers: { 'content-type': 'application/json' },
        }))
      }
      if (input.startsWith('/phoenix-mini-browser/frame')) {
        return Promise.resolve(new Response(new Uint8Array([255, 216, 255, 217]), {
          status: 200, headers: { 'content-type': 'image/jpeg' },
        }))
      }
      return Promise.resolve(new Response(JSON.stringify(state), {
        status: 200, headers: { 'content-type': 'application/json' },
      }))
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:queue-test') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="test-chat" />)
    const image = await screen.findByRole('button', { name: 'Controlar página con el ratón y el teclado' })
    fireEvent.keyDown(image, { key: 'a' })
    fireEvent.keyDown(image, { key: 'b' })
    await waitFor(() => { expect(actions).toHaveLength(1) })
    expect(actions[0]).toMatchObject({ type: 'key', key: 'a', tabId: 'shared-tab' })
    await act(async () => {
      releaseFirst(new Response(JSON.stringify(state), {
        status: 200, headers: { 'content-type': 'application/json' },
      }))
      await Promise.resolve()
    })
    await waitFor(() => { expect(actions).toHaveLength(2) })
    expect(actions[1]).toMatchObject({ type: 'key', key: 'b', tabId: 'shared-tab' })
  })

  it('releases an action single-flight after its deadline', async () => {
    let actionCount = 0
    vi.stubGlobal('fetch', vi.fn((input: string) => {
      if (input.startsWith('/phoenix-mini-browser/action')) {
        actionCount += 1
        if (actionCount === 1) return new Promise<Response>(() => {})
      }
      if (input.startsWith('/phoenix-mini-browser/frame')) {
        return Promise.resolve(new Response(new Uint8Array([255, 216, 255, 217]), {
          status: 200, headers: { 'content-type': 'image/jpeg' },
        }))
      }
      return Promise.resolve(new Response(JSON.stringify(state), {
        status: 200, headers: { 'content-type': 'application/json' },
      }))
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:deadline-test') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="test-chat" />)
    const address = await screen.findByRole('textbox', { name: 'Dirección web' })
    vi.useFakeTimers()
    fireEvent.change(address, { target: { value: 'http://localhost:3000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ir' }))
    await act(async () => { await Promise.resolve() })
    expect(actionCount).toBe(1)
    // This gesture is queued behind the ambiguous first mutation and must be
    // discarded when the first request times out rather than replayed.
    fireEvent.click(screen.getByRole('button', { name: 'Ir' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(26_000) })
    expect(screen.getByRole('alert').textContent).toContain('tardó demasiado')
    expect(actionCount).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: 'Ir' }))
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(actionCount).toBe(2)
  })

  it('pauses frame polling while hidden and refreshes immediately when visible', async () => {
    let frameCount = 0
    vi.stubGlobal('fetch', vi.fn((input: string) => {
      if (input.startsWith('/phoenix-mini-browser/frame')) frameCount += 1
      return Promise.resolve(input.startsWith('/phoenix-mini-browser/frame')
        ? new Response(new Uint8Array([255, 216, 255, 217]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
        : new Response(JSON.stringify(state), { status: 200, headers: { 'content-type': 'application/json' } }))
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:visibility-test') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="test-chat" />)
    await waitFor(() => { expect(frameCount).toBeGreaterThan(0) })
    vi.useFakeTimers()
    const beforeHidden = frameCount
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
    act(() => { vi.advanceTimersByTime(8_000) })
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
    expect(frameCount).toBe(beforeHidden)
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(frameCount).toBeGreaterThan(beforeHidden)
  })

  it('refreshes the visible frame immediately after a completed action', async () => {
    let frameCount = 0
    let actionCount = 0
    vi.stubGlobal('fetch', vi.fn((input: string) => {
      if (input.startsWith('/phoenix-mini-browser/frame')) {
        frameCount += 1
        return Promise.resolve(new Response(new Uint8Array([255, 216, 255, 217]), {
          status: 200, headers: { 'content-type': 'image/jpeg' },
        }))
      }
      if (input.startsWith('/phoenix-mini-browser/action')) actionCount += 1
      return Promise.resolve(new Response(JSON.stringify(state), {
        status: 200, headers: { 'content-type': 'application/json' },
      }))
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:action-refresh-test') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="test-chat" />)
    const address = await screen.findByRole('textbox', { name: 'Dirección web' })
    await waitFor(() => { expect(frameCount).toBeGreaterThan(0) })
    const beforeAction = frameCount
    fireEvent.change(address, { target: { value: 'http://localhost:3000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ir' }))
    await waitFor(() => { expect(actionCount).toBe(1) })
    await waitFor(() => { expect(frameCount).toBeGreaterThan(beforeAction) })
  })

  it('keeps the last valid frame visible when a later capture times out', async () => {
    let frameCount = 0
    vi.stubGlobal('fetch', vi.fn((input: string) => {
      if (input.startsWith('/phoenix-mini-browser/frame')) {
        frameCount += 1
        if (frameCount > 1) return new Promise<Response>(() => {})
        return Promise.resolve(new Response(new Uint8Array([255, 216, 255, 217]), {
          status: 200, headers: { 'content-type': 'image/jpeg' },
        }))
      }
      return Promise.resolve(new Response(JSON.stringify(state), {
        status: 200, headers: { 'content-type': 'application/json' },
      }))
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:last-valid-frame') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="test-chat" />)
    const address = await screen.findByRole('textbox', { name: 'Dirección web' })
    await waitFor(() => { expect(frameCount).toBe(1) })
    const image = screen.getByRole('button', { name: 'Controlar página con el ratón y el teclado' })
    vi.useFakeTimers()
    fireEvent.change(address, { target: { value: 'http://localhost:3000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ir' }))
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
    act(() => { vi.advanceTimersByTime(3_000) })
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
    expect(frameCount).toBeGreaterThan(1)
    expect(image.getAttribute('src')).toBe('blob:last-valid-frame')
  })

  it('keeps a queued frame refresh when an older capture is aborted during a view change', async () => {
    let actionCount = 0
    let frameCount = 0
    const frameResolvers: Array<(response: Response) => void> = []
    const imageResponse = () => new Response(new Uint8Array([255, 216, 255, 217]), {
      status: 200, headers: { 'content-type': 'image/jpeg' },
    })
    vi.stubGlobal('fetch', vi.fn((input: string) => {
      if (input.startsWith('/phoenix-mini-browser/frame')) {
        frameCount += 1
        return new Promise<Response>((resolve) => { frameResolvers.push(resolve) })
      }
      if (input.startsWith('/phoenix-mini-browser/action')) {
        actionCount += 1
        return Promise.resolve(new Response(JSON.stringify(state), {
          status: 200, headers: { 'content-type': 'application/json' },
        }))
      }
      return Promise.resolve(new Response(JSON.stringify(state), {
        status: 200, headers: { 'content-type': 'application/json' },
      }))
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:frame-race') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="test-chat" />)
    await screen.findByRole('textbox', { name: 'Dirección web' })
    await waitFor(() => { expect(frameCount).toBe(1) })
    const address = screen.getByRole('textbox', { name: 'Dirección web' })
    fireEvent.change(address, { target: { value: 'http://localhost:3000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ir' }))
    await waitFor(() => { expect(actionCount).toBe(1) })
    fireEvent.click(screen.getByTitle('Ampliar navegador'))
    await waitFor(() => { expect(frameCount).toBe(2) })
    await act(async () => {
      const resolveSecondFrame = frameResolvers[1]
      if (resolveSecondFrame === undefined) throw new Error('Second frame request was not registered')
      resolveSecondFrame(imageResponse())
      await Promise.resolve()
    })
    await waitFor(() => { expect(frameCount).toBe(3) })
  })

  it('does not show a global Abrir navegador button in an unrelated chat', async () => {
    const calls = installBrowserMock({ ...state, available: false, url: 'about:blank', tabs: [] })
    render(<MiniBrowser sessionId="test-chat" />)
    await waitFor(() => { expect(vi.mocked(fetch)).toHaveBeenCalled() })
    expect(screen.queryByText(/Abrir navegador/)).toBeNull()
    expect(screen.queryByRole('region', { name: 'Navegador de Kira' })).toBeNull()
    expect(calls).toHaveLength(0)
  })

  it('scrolls a requested MiniBrowser into the visible chat when it opens', async () => {
    const focus = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: focus })
    installBrowserMock()
    render(<MiniBrowser sessionId="test-chat" requested autoScroll />)
    await waitFor(() => { expect(focus).toHaveBeenCalled() })
  })

  it('automatically starts embedded Chromium for a requested page without opening desktop Chrome', async () => {
    const requests: string[] = []
    const absent = { available: false, tabs: [] }
    vi.stubGlobal('fetch', vi.fn(async (input: string, options?: { body?: string }) => {
      if (input.startsWith('/phoenix-mini-browser/action') && options?.body) {
        const request = JSON.parse(options.body) as { type: string }
        requests.push(request.type)
        return new Response(JSON.stringify(state), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (input.startsWith('/phoenix-mini-browser/frame')) {
        return new Response(new Uint8Array([255, 216, 255, 217]), {
          status: 200, headers: { 'content-type': 'image/jpeg' },
        })
      }
      return new Response(JSON.stringify(absent), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:phoenix-browser-test') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="test-chat" requested />)
    await waitFor(() => { expect(requests).toContain('start') })
    await screen.findByRole('tab', { name: 'YouTube' })
    expect(requests).not.toContain('open-external')
  })

  it('follows the global tab for a new card and scopes state after reactivation', async () => {
    const stateUrls: string[] = []
    const frameUrls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string, options?: RequestInit) => {
      if (input.startsWith('/phoenix-mini-browser/state')) stateUrls.push(input)
      if (input.startsWith('/phoenix-mini-browser/frame')) frameUrls.push(input)
      if (input.startsWith('/phoenix-mini-browser/action') && options?.body) {
        return new Response(JSON.stringify(state), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (input.startsWith('/phoenix-mini-browser/frame')) {
        return new Response(new Uint8Array([255, 216, 255, 217]), {
          status: 200, headers: { 'content-type': 'image/jpeg' },
        })
      }
      return new Response(JSON.stringify(state), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:scope-test') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    const view = render(<MiniBrowser sessionId="test-chat" requested />)
    await waitFor(() => { expect(stateUrls.length).toBeGreaterThan(0) })
    expect(stateUrls[0]).toBe('/phoenix-mini-browser/state?sessionId=test-chat')
    await waitFor(() => { expect(frameUrls.length).toBeGreaterThan(0) })
    expect(frameUrls[0]).toContain('?sessionId=test-chat&tabId=shared-tab')
    view.rerender(<MiniBrowser sessionId="test-chat" requested active={false} />)
    view.rerender(<MiniBrowser sessionId="test-chat" requested active />)
    await waitFor(() => {
      expect(stateUrls).toContain('/phoenix-mini-browser/state?sessionId=test-chat&tabId=shared-tab')
    })
  })

  it('lets a late explicit child target override the inferred global tab', async () => {
    const stateUrls: string[] = []
    const childState = { ...state, tabId: 'child-tab', url: 'https://example.org/', title: 'Child page', tabs: [{ id: 'child-tab', title: 'Child page', url: 'https://example.org/' }] }
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (input.startsWith('/phoenix-mini-browser/state')) {
        stateUrls.push(input)
        const scoped = input.includes('?sessionId=test-chat&tabId=child-tab')
        return new Response(JSON.stringify(scoped ? childState : state), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (input.startsWith('/phoenix-mini-browser/frame')) {
        return new Response(new Uint8Array([255, 216, 255, 217]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
      }
      return new Response(JSON.stringify(state), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:late-target') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    const view = render(<MiniBrowser sessionId="test-chat" requested />)
    await screen.findByRole('tab', { name: 'YouTube' })
    view.rerender(<MiniBrowser sessionId="test-chat" requested initialTabId="child-tab" />)
    await waitFor(() => { expect(stateUrls).toContain('/phoenix-mini-browser/state?sessionId=test-chat&tabId=child-tab') })
    expect(await screen.findByRole('tab', { name: 'Child page' })).toBeTruthy()
  })

  it('does not start or fall back when an explicit child target is missing', async () => {
    const actions: string[] = []
    const stateUrls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string, options?: RequestInit) => {
      if (input.startsWith('/phoenix-mini-browser/state')) {
        stateUrls.push(input)
        if (input.includes('?sessionId=test-chat&tabId=missing-child')) return new Response(JSON.stringify({ error: 'Pestaña no encontrada.' }), { status: 404 })
      }
      if (input.startsWith('/phoenix-mini-browser/action') && typeof options?.body === 'string') {
        actions.push((JSON.parse(options.body) as { type: string }).type)
      }
      return new Response(JSON.stringify(state), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    render(<MiniBrowser sessionId="test-chat" requested initialTabId="missing-child" />)
    await waitFor(() => { expect(screen.getByRole('status').textContent).toContain('Conexión del navegador') })
    expect(stateUrls[0]).toBe('/phoenix-mini-browser/state?sessionId=test-chat&tabId=missing-child')
    expect(actions).not.toContain('start')
    expect(screen.queryByRole('tab', { name: 'YouTube' })).toBeNull()
  })

  it('preserves a manual tab selection when a bound card is reactivated', async () => {
    const stateUrls: string[] = []
    const actions: string[] = []
    let selected = 'child-tab'
    const tabs = [
      { id: 'child-tab', title: 'Child page', url: 'https://example.org/' },
      { id: 'manual-tab', title: 'Manual page', url: 'https://example.net/' },
    ]
    const stateFor = (tabId: string) => ({
      available: true, tabId, url: tabs.find(tab => tab.id === tabId)?.url,
      title: tabs.find(tab => tab.id === tabId)?.title, tabs,
    })
    vi.stubGlobal('fetch', vi.fn(async (input: string, options?: RequestInit) => {
      if (input.startsWith('/phoenix-mini-browser/state')) stateUrls.push(input)
      if (input.startsWith('/phoenix-mini-browser/action') && typeof options?.body === 'string') {
        const request = JSON.parse(options.body) as { type: string; tabId?: string }
        actions.push(request.type)
        if (request.type === 'select-tab' && request.tabId !== undefined) selected = request.tabId
        return new Response(JSON.stringify(stateFor(selected)), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (input.startsWith('/phoenix-mini-browser/frame')) {
        return new Response(new Uint8Array([255, 216, 255, 217]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
      }
      return new Response(JSON.stringify(stateFor(selected)), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:manual-selection') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    const view = render(<MiniBrowser sessionId="test-chat" requested initialTabId="child-tab" />)
    await screen.findByRole('tab', { name: 'Child page' })
    fireEvent.click(screen.getByRole('tab', { name: 'Manual page' }))
    await waitFor(() => { expect(actions).toContain('select-tab') })
    view.rerender(<MiniBrowser sessionId="test-chat" requested initialTabId="child-tab" active={false} />)
    view.rerender(<MiniBrowser sessionId="test-chat" requested initialTabId="child-tab" active />)
    await waitFor(() => { expect(stateUrls).toContain('/phoenix-mini-browser/state?sessionId=test-chat&tabId=manual-tab') })
    expect(screen.getByRole('tab', { name: 'Manual page' }).getAttribute('aria-selected')).toBe('true')
  })

  it('only opens desktop Chrome when the user presses the footer button', async () => {
    const calls = installBrowserMock()
    render(<MiniBrowser sessionId="test-chat" />)
    await screen.findByRole('region', { name: 'Navegador de Kira' })
    expect(calls).toHaveLength(0)
    expect(screen.queryByText('◉ Abrir navegador')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Abrir navegador completo/ }))
    await waitFor(() => {
      expect(calls).toContainEqual({ type: 'open-external', tabId: 'shared-tab', sessionId: 'test-chat' })
    })
  })

  it('shows a browser card for a browsing request even when the host screenshot service is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: 'El host todavía no pudo conectar con Chromium.',
    }), { status: 503, headers: { 'content-type': 'application/json' } })))
    render(<MiniBrowser sessionId="test-chat" requested />)
    expect(screen.getByRole('region', { name: 'Navegador de Kira' })).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Conexión del navegador')
    })
    expect(screen.getByRole('button', { name: 'Conectar navegador' })).toBeTruthy()
  })

  it('closing one card does not prevent a later browser card from opening', async () => {
    installBrowserMock()
    const view = render(<><MiniBrowser sessionId="test-chat" key="previous" requested active={false} /></>)
    expect(screen.getByRole('region', { name: 'Navegador de Kira' })).toBeTruthy()
    fireEvent.click(screen.getByTitle('Ocultar microventana'))
    expect(screen.queryByRole('region', { name: 'Navegador de Kira' })).toBeNull()
    view.rerender(<>
      <MiniBrowser sessionId="test-chat" key="previous" requested active={false} />
      <MiniBrowser sessionId="test-chat" key="new-request" requested active />
    </>)
    expect(screen.getAllByRole('region', { name: 'Navegador de Kira' })).toHaveLength(1)
    expect(await screen.findByRole('button', { name: /Abrir navegador completo/ })).toBeTruthy()
  })

  it('keeps a previous MiniBrowser card visible alongside a new request', async () => {
    installBrowserMock()
    const view = render(<>
      <MiniBrowser sessionId="test-chat" key="first-request" requested active={false} />
      <MiniBrowser sessionId="test-chat" key="second-request" requested active />
    </>)
    expect(screen.getAllByRole('region', { name: 'Navegador de Kira' })).toHaveLength(2)
    expect(screen.getByRole('button', { name: /Reactivar/ })).toBeTruthy()
    view.unmount()
  })

  it('shows the actual CDP tab and expands without reopening the browser', async () => {
    const calls = installBrowserMock()
    render(<MiniBrowser sessionId="test-chat" />)
    expect(await screen.findByRole('region', { name: 'Navegador de Kira' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'YouTube' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Ampliar/ }))
    const expanded = screen.getByRole('region', { name: 'Navegador de Kira' })
    expect(expanded.getAttribute('data-expanded')).toBe('true')
    expect(screen.getByRole('tab', { name: 'YouTube' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Volver al chat/ }))
    expect(screen.getByRole('region', { name: 'Navegador de Kira' }).getAttribute('data-expanded')).toBeNull()
    // Expansion is presentation-only; it must never reset Chromium or create another tab.
    expect(calls).toEqual([])
  })
  it('sends human URL navigation through the local browser action route', async () => {
    const calls = installBrowserMock()
    render(<MiniBrowser sessionId="test-chat" />)
    const address = await screen.findByRole('textbox', { name: 'Dirección web' })
    fireEvent.change(address, { target: { value: 'https://example.org' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ir' }))
    await waitFor(() => {
      expect(calls).toContainEqual({ type: 'open', url: 'https://example.org', tabId: 'shared-tab', sessionId: 'test-chat' })
    })
  })
  it('plays a YouTube watch URL with sound without replacing Kira\'s CDP tab', async () => {
    installBrowserMock({
      ...state,
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    })
    const view = render(<MiniBrowser sessionId="test-chat" />)
    await screen.findByRole('region', { name: 'Navegador de Kira' })
    expect(screen.getByTitle('Reproductor YouTube').getAttribute('src'))
      .toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=0&playsinline=1')
    fireEvent.click(screen.getByRole('button', { name: /Reproducir con audio/ }))
    expect(screen.getByTitle('Reproductor YouTube').getAttribute('src'))
      .toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&playsinline=1')
    const player = screen.getByTitle('Reproductor YouTube')
    view.rerender(<MiniBrowser sessionId="test-chat" active={false} />)
    expect(screen.getByTitle('Reproductor YouTube')).toBe(player)
    expect(player.getAttribute('src')).toContain('autoplay=1')
    fireEvent.click(screen.getByRole('button', { name: /Ver navegador de Kira/ }))
    expect(screen.queryByTitle('Reproductor YouTube')).toBeNull()
  })
  it('requires a new playback gesture when a different tab has the same YouTube URL', async () => {
    const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    const current = {
      ...state,
      url,
      tabs: [
        { id: state.tabId, title: 'First video tab', url },
        { id: 'other-tab', title: 'Second video tab', url },
      ],
    }
    installBrowserMock(current)
    render(<MiniBrowser sessionId="test-chat" />)
    fireEvent.click(await screen.findByRole('button', { name: /Reproducir con audio/ }))
    expect(screen.getByTitle('Reproductor YouTube').getAttribute('src')).toContain('autoplay=1')

    current.tabId = 'other-tab'
    const next = screen.getByRole('tab', { name: 'Second video tab' })
    fireEvent.click(next)
    await waitFor(() => {
      expect(next.getAttribute('aria-selected')).toBe('true')
    })
    expect(screen.getByTitle('Reproductor YouTube').getAttribute('src')).toContain('autoplay=0')
  })

  it('keeps authorized tab capture visible when YouTube has no recognized playable watch URL', async () => {
    installBrowserMock({ ...state, url: 'https://www.youtube.com/', title: 'YouTube (error del reproductor)' })
    render(<MiniBrowser sessionId="test-chat" requested />)
    expect(await screen.findByRole('button', { name: 'Compartir pestaña para Kira' })).toBeTruthy()
    expect(screen.queryByTitle('Reproductor YouTube')).toBeNull()
  })

  it('does not start tab recording automatically and requires an explicit user gesture', async () => {
    installBrowserMock({ ...state, available: false, url: 'about:blank', tabs: [] })
    const chooser = vi.fn(async () => { throw new Error('Permission denied by user') })
    vi.stubGlobal('MediaRecorder', class MockMediaRecorder {
      state = 'inactive'
      static isTypeSupported() { return false }
    })
    Object.defineProperty(window.navigator, 'mediaDevices', {
      configurable: true, value: { getDisplayMedia: chooser },
    })
    render(<MiniBrowser sessionId="test-chat" requested />)
    const button = screen.getByRole('button', { name: 'Compartir pestaña para Kira' })
    expect(chooser).not.toHaveBeenCalled()
    fireEvent.click(button)
    await waitFor(() => { expect(chooser).toHaveBeenCalledTimes(1) })
    await waitFor(() => { expect(screen.getByRole('status').textContent).toContain('Permission denied by user') })
  })

  it('does not embed external websites in an iframe', async () => {
    installBrowserMock()
    const view = render(<MiniBrowser sessionId="test-chat" />)
    await screen.findByRole('region', { name: 'Navegador de Kira' })
    expect(view.container.querySelector('iframe')).toBeNull()
  })
  it('always sends the owner conversation for independent browser state, frames and gestures', async () => {
    const actions = installBrowserMock()
    render(<>
      <MiniBrowser sessionId="chat-a" requested />
      <MiniBrowser sessionId="chat-b" requested />
    </>)
    await waitFor(() => {
      const calls = vi.mocked(fetch).mock.calls.map(call => String(call[0]))
      expect(calls).toContain('/phoenix-mini-browser/state?sessionId=chat-a')
      expect(calls).toContain('/phoenix-mini-browser/state?sessionId=chat-b')
      expect(calls.some(url => url.startsWith('/phoenix-mini-browser/frame?sessionId=chat-a&tabId='))).toBe(true)
      expect(calls.some(url => url.startsWith('/phoenix-mini-browser/frame?sessionId=chat-b&tabId='))).toBe(true)
    })
    const newTabs = screen.getAllByTitle('Nueva pestaña')
    fireEvent.click(newTabs[0]!)
    fireEvent.click(newTabs[1]!)
    await waitFor(() => { expect(actions.filter(item => item.type === 'new-tab')).toHaveLength(2) })
    const bodies = vi.mocked(fetch).mock.calls
      .filter(([url]) => String(url).startsWith('/phoenix-mini-browser/action'))
      .map(([, options]) => JSON.parse(String((options as RequestInit).body)) as { type: string; sessionId: string })
    expect(bodies).toContainEqual(expect.objectContaining({ type: 'new-tab', sessionId: 'chat-a' }))
    expect(bodies).toContainEqual(expect.objectContaining({ type: 'new-tab', sessionId: 'chat-b' }))
  })

  it('renders a distinct MiniBrowser and URL for every Phoenix conversation', async () => {
    vi.stubGlobal('fetch', vi.fn(async (raw: string) => {
      const url = String(raw)
      if (url.startsWith('/phoenix-mini-browser/frame')) {
        return new Response(new Uint8Array([255, 216, 255, 217]), { status: 200 })
      }
      const chat = url.includes('sessionId=chat-b') ? 'B' : 'A'
      const page = { available: true, tabId: 'own-' + chat, url: 'https://example.org/' + chat,
        title: 'Portal ' + chat, tabs: [{ id: 'own-' + chat, title: 'Portal ' + chat, url: 'https://example.org/' + chat }] }
      return new Response(JSON.stringify(page), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:per-chat') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<><MiniBrowser sessionId="chat-a" requested /><MiniBrowser sessionId="chat-b" requested /></>)
    await waitFor(() => {
      const views = screen.getAllByRole('region', { name: 'Navegador de Kira' })
      expect(views).toHaveLength(2)
      expect(views[0]?.querySelector<HTMLInputElement>('[data-mini-address]')?.value).toBe('https://example.org/A')
      expect(views[1]?.querySelector<HTMLInputElement>('[data-mini-address]')?.value).toBe('https://example.org/B')
    })
  })

  it('never labels a blank second-chat MiniBrowser as an opened live page', async () => {
    installBrowserMock({ ...state, url: 'about:blank', title: '',
      tabs: [{ id: 'shared-tab', title: '', url: 'about:blank' }] })
    render(<MiniBrowser sessionId="chat-b" requested />)
    await screen.findByText(/Todavía no se ha comprobado ninguna página/)
    expect(screen.getByText('Chrome · Preparando página')).toBeTruthy()
    expect(screen.queryByText('Chrome · Página activa')).toBeNull()
  })


  it('announces saved auto-login without asking for its password again', async () => {
    const request = vi.fn(), notice = vi.fn()
    const onSite = { ...state, url: 'https://example.org/login',
      tabs: [{ id: 'shared-tab', title: 'Acceso', url: 'https://example.org/login' }] }
    let submitted = 0
    vi.stubGlobal('fetch', vi.fn(async (raw: string) => {
      const url = String(raw)
      if (url.startsWith('/phoenix-secure-login/status')) return new Response(
        JSON.stringify({ saved: true, automatic: true }), { status: 200 })
      if (url.startsWith('/phoenix-secure-login/detect')) return new Response(
        JSON.stringify({ required: true, formVisible: true }), { status: 200 })
      if (url.startsWith('/phoenix-secure-login/use')) {
        submitted += 1
        return new Response(JSON.stringify({ status: 'submitted' }), { status: 200 })
      }
      if (url.startsWith('/phoenix-mini-browser/frame')) return new Response(
        new Uint8Array([255, 216, 255, 217]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
      return new Response(JSON.stringify(onSite), { status: 200,
        headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:saved-auto') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="saved-auto" requested onSecureLoginRequest={request} onSavedAccessNotice={notice} />)
    await waitFor(() => expect(submitted).toBe(1))
    expect(notice).toHaveBeenCalledWith({ origin: 'https://example.org', phase: 'using' })
    expect(request.mock.calls.flat().every(value => value === null)).toBe(true)
  })

  it('shows saved manual-only access without silently using credentials', async () => {
    const request = vi.fn(), notice = vi.fn()
    let submitted = 0
    const onSite = { ...state, url: 'https://example.org/login',
      tabs: [{ id: 'shared-tab', title: 'Acceso', url: 'https://example.org/login' }] }
    vi.stubGlobal('fetch', vi.fn(async (raw: string) => {
      const url = String(raw)
      if (url.startsWith('/phoenix-secure-login/status')) return new Response(
        JSON.stringify({ saved: true, automatic: false }), { status: 200 })
      if (url.startsWith('/phoenix-secure-login/detect')) return new Response(
        JSON.stringify({ required: true, formVisible: true }), { status: 200 })
      if (url.startsWith('/phoenix-secure-login/use')) submitted += 1
      if (url.startsWith('/phoenix-mini-browser/frame')) return new Response(
        new Uint8Array([255, 216, 255, 217]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
      return new Response(JSON.stringify(onSite), { status: 200,
        headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:saved-manual') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="saved-manual" requested onSecureLoginRequest={request} onSavedAccessNotice={notice} />)
    await waitFor(() => expect(notice).toHaveBeenCalledWith({
      origin: 'https://example.org', phase: 'available',
    }))
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ saved: true, automatic: false }))
    expect(submitted).toBe(0)
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir acceso seguro' }))
    await waitFor(() => expect(request).toHaveBeenCalledWith(expect.objectContaining({
      saved: true, explicit: true,
    })))
  })

  it('ignores a manual Secure Ask response after its parent invalidates the request', async () => {
    const request = vi.fn()
    const onSite = { ...state, url: 'https://example.org/login', title: 'Acceso',
      tabs: [{ id: 'shared-tab', title: 'Acceso', url: 'https://example.org/login' }] }
    let detectCalls = 0
    let resolveManualDetect: ((value: Response) => void) | undefined
    const manualDetect = new Promise<Response>((resolve) => { resolveManualDetect = resolve })
    vi.stubGlobal('fetch', vi.fn(async (raw: string) => {
      const url = String(raw)
      if (url.startsWith('/phoenix-secure-login/status')) return new Response(
        JSON.stringify({ saved: false, automatic: false }), { status: 200 })
      if (url.startsWith('/phoenix-secure-login/detect')) {
        detectCalls += 1
        if (detectCalls === 1) return new Response(JSON.stringify({
          required: true, formVisible: true,
          fields: [{ key: 'account', role: 'account', label: 'Usuario', placeholder: 'Usuario', inputType: 'text', required: true }],
        }), { status: 200 })
        return manualDetect
      }
      if (url.startsWith('/phoenix-mini-browser/frame')) return new Response(
        new Uint8Array([255, 216, 255, 217]), { status: 200,
          headers: { 'content-type': 'image/jpeg' } })
      return new Response(JSON.stringify(onSite), { status: 200,
        headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:manual-cancelled') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    const view = render(<MiniBrowser sessionId="manual-cancelled" requested
      secureLoginRequestEpoch={0} onSecureLoginRequest={request} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Abrir acceso seguro' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Abrir acceso seguro' }))
    await waitFor(() => expect(detectCalls).toBe(2))
    view.rerender(<MiniBrowser sessionId="manual-cancelled" requested
      secureLoginRequestEpoch={1} onSecureLoginRequest={request} />)
    await act(async () => {
      resolveManualDetect?.(new Response(JSON.stringify({
        required: true, formVisible: true,
        fields: [{ key: 'account', role: 'account', label: 'Usuario', placeholder: 'Usuario', inputType: 'text', required: true }],
      }), { status: 200 }))
      await manualDetect
    })
    expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ explicit: true }))
  })

  it('only honors the latest manual Secure Ask request for the current page', async () => {
    const request = vi.fn()
    const onSite = { ...state, url: 'https://example.org/login', title: 'Acceso',
      tabs: [{ id: 'shared-tab', title: 'Acceso', url: 'https://example.org/login' }] }
    let detectCalls = 0
    let resolveFirst: ((value: Response) => void) | undefined
    let resolveSecond: ((value: Response) => void) | undefined
    const firstManual = new Promise<Response>((resolve) => { resolveFirst = resolve })
    const secondManual = new Promise<Response>((resolve) => { resolveSecond = resolve })
    const fields = [{ key: 'account', role: 'account', label: 'Usuario', placeholder: 'Usuario', inputType: 'text', required: true }]
    vi.stubGlobal('fetch', vi.fn(async (raw: string) => {
      const url = String(raw)
      if (url.startsWith('/phoenix-secure-login/status')) return new Response(
        JSON.stringify({ saved: false, automatic: false }), { status: 200 })
      if (url.startsWith('/phoenix-secure-login/detect')) {
        detectCalls += 1
        if (detectCalls === 1) return new Response(JSON.stringify({ required: true, formVisible: true, fields }), { status: 200 })
        return detectCalls === 2 ? firstManual : secondManual
      }
      if (url.startsWith('/phoenix-mini-browser/frame')) return new Response(
        new Uint8Array([255, 216, 255, 217]), { status: 200,
          headers: { 'content-type': 'image/jpeg' } })
      return new Response(JSON.stringify(onSite), { status: 200,
        headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:manual-latest') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="manual-latest" requested onSecureLoginRequest={request} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Abrir acceso seguro' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Abrir acceso seguro' }))
    await waitFor(() => expect(detectCalls).toBe(2))
    fireEvent.click(screen.getByRole('button', { name: 'Abrir acceso seguro' }))
    await waitFor(() => expect(detectCalls).toBe(3))
    await act(async () => {
      resolveFirst?.(new Response(JSON.stringify({ required: true, formVisible: true, fields }), { status: 200 }))
      await firstManual
    })
    expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ explicit: true }))
    await act(async () => {
      resolveSecond?.(new Response(JSON.stringify({ required: true, formVisible: true, fields }), { status: 200 }))
      await secondManual
    })
    await waitFor(() => expect(request).toHaveBeenCalledWith(expect.objectContaining({ explicit: true })))
  })


  it('does not ask for new credentials when Vault is temporarily unreachable', async () => {
    const request = vi.fn(), notice = vi.fn()
    const site = { ...state, url: 'https://example.org/login',
      tabs: [{ id: 'shared-tab', title: 'Acceso', url: 'https://example.org/login' }] }
    vi.stubGlobal('fetch', vi.fn(async (raw: string) => {
      const url = String(raw)
      if (url.startsWith('/phoenix-secure-login/status')) return new Response(
        JSON.stringify({ error: 'vault offline' }), { status: 503 })
      if (url.startsWith('/phoenix-secure-login/detect')) return new Response(
        JSON.stringify({ required: true, formVisible: true }), { status: 200 })
      if (url.startsWith('/phoenix-mini-browser/frame')) return new Response(
        new Uint8Array([255, 216, 255, 217]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
      return new Response(JSON.stringify(site), { status: 200,
        headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:vault-unavailable') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="vault-down" requested onSecureLoginRequest={request} onSavedAccessNotice={notice} />)
    await waitFor(() => expect(notice).toHaveBeenCalledWith({
      origin: 'https://example.org', phase: 'vault-unavailable',
    }))
    expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ saved: false }))
  })

  it('does not show a second menu window or intervention button', async () => {
    const embedded = { ...state, url: 'https://www.juancitosport.com.do/deportes/',
      tabs: [{ id: 'shared-tab', title: 'Deportes', url: 'https://www.juancitosport.com.do/deportes/' }] }
    vi.stubGlobal('fetch', vi.fn(async (raw: string) => {
      if (String(raw).startsWith('/phoenix-mini-browser/frame')) return new Response(
        new Uint8Array([255, 216, 255, 217]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
      return new Response(JSON.stringify(embedded), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:publisher-shell') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    render(<MiniBrowser sessionId="test-chat" requested />)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Deportes' })).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Ver sitio completo y menú' })).toBeNull()
  })
})
