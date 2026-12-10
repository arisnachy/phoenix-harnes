// @vitest-environment jsdom
/**
 * AppFrame interaction spec under the four-share props form: real layout
 * store instance (createLayoutStore().create() — the test-sanctioned engine
 * path), a recording renderSlot stub, and a render-prop SessionProvider stub
 * (the real one is framework-wired to the renderer host; its own behavior is
 * ui-renderer's spec territory). Drag sequences (pointer capture + rAF flush),
 * concession response to viewport change, and details staying mounted at
 * zero width are the preserved behavior assertions. jsdom has no layout
 * engine, so the frame width comes from a mocked getBoundingClientRect and
 * resizes are driven through the ResizeObserver stub.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { AppFrame } from '@phoenix-ai/dsh-client-ui-layout/src/client/AppFrame.tsx'
import type { AppFrameProps } from '@phoenix-ai/dsh-client-ui-layout/src/client/AppFrame.tsx'
import { SIDEBAR_COLLAPSED, SIDEBAR_DEFAULT } from '@phoenix-ai/dsh-client-ui-layout/src/client/columns.ts'
import { createLayoutStore } from '@phoenix-ai/dsh-client-ui-layout/src/client/stores.ts'
import type {
  SessionId, SessionListState, WorkspaceListState,
} from '@phoenix-ai/dsh-client-runtime/client'

// Session selection controls for the SessionProvider and useSessions stubs.
const selectedSession = { current: 's-test' as SessionId | undefined }
const selectedSessionBlank = { current: false }
const baselinesReady = { current: true }

// Render-prop contract stub fed through the standard seat prop (the renderer
// injects the real one in production): session mode runs children(id), empty
// mode runs the empty branch — the frame must work against exactly this
// shape. Typed as the seat's own component type so the branded sessionId
// parameter stays contract-checked.
const SessionProviderStub: AppFrameProps['SessionProvider'] = ({ children, empty }) =>
  selectedSession.current === undefined ? <>{empty?.() ?? null}</> : <>{children(selectedSession.current)}</>


/** Observer stub: captures the callback so tests can fire resizes manually. */
let fireResize: (() => void) | null = null
class ResizeObserverStub {
  #cb: ResizeObserverCallback
  constructor(cb: ResizeObserverCallback) { this.#cb = cb }
  observe(): void { fireResize = () => { this.#cb([], this) } }
  unobserve(): void {}
  disconnect(): void { fireResize = null }
}

let frameWidth = 1920

/** Test-local selector hook over a framework-neutral store instance. */
function hookOf<T>(inst: { subscribe: (fn: () => void) => () => void; getSnapshot: () => T }) {
  return function useSelector<S>(sel: (s: T) => S): S { return sel(useSyncExternalStore(inst.subscribe, inst.getSnapshot)) }
}

function mountFrame() {
  window.innerWidth = frameWidth // first-render viewport source before the observer fires
  const instance = createLayoutStore().create()
  const slotCalls: { key: string; props: unknown }[] = []
  const renderSlot = ((key: string, owner: object) => {
    slotCalls.push({ key, props: owner })
    if (key === 'sidebar') return <div data-testid="sidebar-content" />
    if (key === 'conversation') return <div data-testid="center-content"><div data-adaptive-inline-host="" /></div>
    if (key === 'details') return <div data-testid="details-content" />
    if (key === 'conversation.empty') return <div data-testid="empty-content" />
    return <div data-testid="other-content" />
  }) as AppFrameProps['renderSlot']
  const useSessions = ((sel: (s: SessionListState) => unknown) => {
    const current = selectedSession.current
    const sessionState = {
      ids: current === undefined ? [] : [current],
      byId: current === undefined
        ? {}
        : { [current]: { id: current, displayTitle: 'Test', running: false, blank: selectedSessionBlank.current, updatedAt: 1 } },
      current,
      phase: 'ready',
    } as SessionListState
    return sel(sessionState)
  }) as never
  const workspaceState: WorkspaceListState = {
    items: [], archivedSessionIds: [], state: 'idle', phase: 'ready', error: null,
    baselinesReady: baselinesReady.current, recentWorkspaceId: undefined,
  }
  const element = () => (
    <AppFrame
      useStore={hookOf(instance)}
      actions={instance.actions}
      renderSlot={renderSlot}
      useSessions={useSessions}
      useWorkspaces={((sel: (s: WorkspaceListState) => unknown) => sel(workspaceState)) as never}
      SessionProvider={SessionProviderStub}
    />
  )
  const utils = render(element())
  const frame = utils.container.firstElementChild as HTMLElement
  return { instance, frame, slotCalls, rerenderFrame: () => { utils.rerender(element()) }, ...utils }
}

function tracks(frame: HTMLElement): number[] {
  const m = /^(\d+)px minmax\(0, 1fr\) (\d+)px$/.exec(frame.style.gridTemplateColumns)
  if (m === null) throw new Error(`unexpected template: ${frame.style.gridTemplateColumns}`)
  return [Number(m[1]), Number(m[2])]
}

function drag(handle: Element, fromX: number, toX: number): void {
  const down = new PointerEvent('pointerdown', { pointerId: 1, clientX: fromX, bubbles: true })
  const move = new PointerEvent('pointermove', { pointerId: 1, clientX: toX, bubbles: true })
  const up = new PointerEvent('pointerup', { pointerId: 1, clientX: toX, bubbles: true })
  act(() => { handle.dispatchEvent(down) })
  act(() => { handle.dispatchEvent(move); vi.advanceTimersByTime(20) })
  act(() => { handle.dispatchEvent(up) })
}

beforeEach(() => {
  frameWidth = 1920
  selectedSession.current = 's-test' as SessionId
  selectedSessionBlank.current = false
  baselinesReady.current = true
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => { cb(0) }, 16) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (h: number) => { clearTimeout(h) })
  window.innerWidth = frameWidth
  Element.prototype.getBoundingClientRect = function () {
    return { width: frameWidth, height: 1080, top: 0, left: 0, right: frameWidth, bottom: 1080, x: 0, y: 0, toJSON: () => ({}) }
  }
  // jsdom lacks pointer capture: emulate per-element so hasPointerCapture gates pass.
  const captured = new WeakSet<Element>()
  Element.prototype.setPointerCapture = function () { captured.add(this) }
  Element.prototype.releasePointerCapture = function () { captured.delete(this) }
  Element.prototype.hasPointerCapture = function () { return captured.has(this) }
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('AppFrame', () => {

  it('routes Biblioteca only to PHOENIX Space and leaves the original conversation accessible', () => {
    const view = mountFrame()
    expect(view.queryByRole('region', { name: 'PHOENIX Espacio' })).toBeNull()

    // The old session-library event belongs to WorkspaceBrowser, not PHOENIX Space.
    fireEvent(window, new Event('phoenix:open-workspace-library'))
    expect(view.queryByRole('region', { name: 'PHOENIX Espacio' })).toBeNull()

    fireEvent(window, new Event('phoenix:open-space'))
    expect(view.getByRole('region', { name: 'PHOENIX Espacio' })).toBeTruthy()
    expect(view.getByRole('button', { name: 'Volver al chat de PHOENIX' })).toBeTruthy()
    expect(view.getByTestId('center-content')).toBeTruthy()

    fireEvent.click(view.getByRole('button', { name: 'Volver al chat de PHOENIX' }))
    expect(view.queryByRole('region', { name: 'PHOENIX Espacio' })).toBeNull()
    expect(view.getByTestId('center-content')).toBeTruthy()

    fireEvent(window, new Event('phoenix:open-space'))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(view.queryByRole('region', { name: 'PHOENIX Espacio' })).toBeNull()

    fireEvent(window, new Event('phoenix:open-space'))
    fireEvent(window, new Event('phoenix:close-space'))
    expect(view.queryByRole('region', { name: 'PHOENIX Espacio' })).toBeNull()

    fireEvent(window, new Event('phoenix:open-space'))
    fireEvent(window, new CustomEvent('phoenix:adaptive-workspace', { detail: { app: 'general' } }))
    expect(view.queryByRole('region', { name: 'PHOENIX Espacio' })).toBeNull()
  })

  it('accepts an approved app card, persists it, and restores its context after remount', () => {
    localStorage.removeItem('phoenix.adaptive.apps.v1')
    localStorage.removeItem('phoenix.adaptive.apps.last-good.v1')
    try {
      const view = mountFrame()
      const acknowledgments: unknown[] = []
      const onAck = (event: Event) => acknowledgments.push((event as CustomEvent).detail)
      window.addEventListener('phoenix:adaptive-app-install-result', onAck)
      try {
        fireEvent(window, new CustomEvent('phoenix:adaptive-app-install', {
          detail: { requestId: 'test-install', title: 'Inventario clinico', sections: ['Inicio', 'Productos', 'Reportes'] },
        }))
        expect(acknowledgments).toEqual([{ requestId: 'test-install', ok: true }])
        expect(view.getByRole('region', { name: 'Aplicación adaptable: Inventario clinico' })).toBeTruthy()
        expect(view.getByTestId('center-content')).toBeTruthy()
        view.unmount()
        const restored = mountFrame()
        const published: unknown[] = []
        const onState = (event: Event) => { published.push((event as CustomEvent<unknown>).detail) }
        window.addEventListener('phoenix:adaptive-workspace-state', onState, { once: true })
        try {
          fireEvent(window, new Event('phoenix:adaptive-workspace-state-request'))
          expect(published).toMatchObject([{ app: 'general', apps: [
            { id: 'app-inventario-clinico', title: 'Inventario clinico' },
          ] }])
          fireEvent(window, new CustomEvent('phoenix:adaptive-workspace', { detail: { app: 'app-inventario-clinico' } }))
          expect(restored.getByRole('region', { name: 'Aplicación adaptable: Inventario clinico' })).toBeTruthy()
        } finally { window.removeEventListener('phoenix:adaptive-workspace-state', onState) }
      } finally {
        window.removeEventListener('phoenix:adaptive-app-install-result', onAck)
      }
    } finally {
      localStorage.removeItem('phoenix.adaptive.apps.v1')
      localStorage.removeItem('phoenix.adaptive.apps.last-good.v1')
    }
  })

  it('applies a user-approved AI form schema only to an installed generic app', () => {
    for (const key of [
      'phoenix.adaptive.apps.v1', 'phoenix.adaptive.apps.last-good.v1',
      'phoenix.adaptive.form-schemas.v1', 'phoenix.adaptive.form-schemas.last-good.v1',
    ]) localStorage.removeItem(key)
    try {
      const view = mountFrame()
      const app = { requestId: 'app-test', title: 'Inventario local', sections: ['Productos'] }
      fireEvent(window, new CustomEvent('phoenix:adaptive-app-install', { detail: app }))
      const responses: unknown[] = []
      const onResult = (event: Event) => { responses.push((event as CustomEvent).detail) }
      window.addEventListener('phoenix:adaptive-form-install-result', onResult)
      try {
        fireEvent(window, new CustomEvent('phoenix:adaptive-form-install', { detail: {
          requestId: 'form-test', appId: 'app-inventario-local', sectionId: 'productos',
          fields: [{ label: 'Existencias', kind: 'number', destination: 'local', output: 'table' }],
        } }))
        expect(responses).toEqual([{ requestId: 'form-test', ok: true }])
        expect(view.getAllByText('Existencias').length).toBeGreaterThan(0)
        fireEvent(window, new CustomEvent('phoenix:adaptive-form-install', { detail: {
          requestId: 'blocked', appId: 'healthia', sectionId: 'patients',
          fields: [{ label: 'Dato privado', kind: 'text', destination: 'api', output: 'chat' }],
        } }))
        expect(responses.at(-1)).toEqual({ requestId: 'blocked', ok: false })
      } finally { window.removeEventListener('phoenix:adaptive-form-install-result', onResult) }
    } finally {
      for (const key of [
        'phoenix.adaptive.apps.v1', 'phoenix.adaptive.apps.last-good.v1',
        'phoenix.adaptive.form-schemas.v1', 'phoenix.adaptive.form-schemas.last-good.v1',
      ]) localStorage.removeItem(key)
    }
  })

  it('checks and applies chat-controlled palette, menu and metadata search without touching General', () => {
    const keys = [
      'phoenix.adaptive.apps.v1','phoenix.adaptive.apps.last-good.v1',
      'phoenix.adaptive.theme.v1',
    ]
    keys.forEach(key => localStorage.removeItem(key))
    const responses: Array<{ requestId:string;phase:string;ok:boolean }> = []
    const onReply = (event:Event) => { responses.push((event as CustomEvent<(typeof responses)[number]>).detail) }
    window.addEventListener('phoenix:adaptive-control-result',onReply)
    try {
      const view = mountFrame()
      fireEvent(window,new CustomEvent('phoenix:adaptive-app-install',{ detail:{
        requestId:'created',title:'Mi inventario',sections:['Productos'],
      } }))
      expect(view.getByRole('region',{ name:'Aplicación adaptable: Mi inventario' })).toBeTruthy()
      const command = { appId:'app-mi-inventario',operation:'palette',palette:'ocean' }
      fireEvent(window,new CustomEvent('phoenix:adaptive-control-request',{ detail:{
        requestId:'check-color',phase:'preflight',command,
      } }))
      expect(responses.at(-1)).toMatchObject({ requestId:'check-color',phase:'preflight',ok:true })
      expect(view.container.querySelector('[data-app-palette="pearl"]')).toBeTruthy()
      fireEvent(window,new CustomEvent('phoenix:adaptive-control-request',{ detail:{
        requestId:'change-color',phase:'apply',command,
      } }))
      expect(responses.at(-1)).toMatchObject({ requestId:'change-color',phase:'apply',ok:true })
      expect(view.container.querySelector('[data-app-palette="ocean"]')).toBeTruthy()
      fireEvent(window,new CustomEvent('phoenix:adaptive-control-request',{ detail:{
        requestId:'add-menu',phase:'apply',command:{
          appId:'app-mi-inventario',operation:'add-section',label:'Proveedores',
        },
      } }))
      expect(responses.at(-1)).toMatchObject({ requestId:'add-menu',ok:true })
      expect(view.getByRole('button',{ name:'Proveedores' })).toBeTruthy()
      fireEvent(window,new CustomEvent('phoenix:adaptive-control-request',{ detail:{
        requestId:'search-menu',phase:'apply',command:{
          appId:'general',operation:'find',query:'Proveedores',
        },
      } }))
      expect(responses.at(-1)).toMatchObject({ requestId:'search-menu',ok:true })
      expect(view.getByLabelText('Búsqueda en aplicaciones')).toBeTruthy()
      fireEvent(window,new CustomEvent('phoenix:adaptive-control-request',{ detail:{
        requestId:'back-general',phase:'apply',command:{
          appId:'general',operation:'open',
        },
      } }))
      expect(responses.at(-1)).toMatchObject({ requestId:'back-general',ok:true })
      expect(view.queryByRole('region',{ name:'Aplicación adaptable: Mi inventario' })).toBeNull()
      expect(view.getByTestId('center-content')).toBeTruthy()
    } finally {
      window.removeEventListener('phoenix:adaptive-control-result',onReply)
      keys.forEach(key => localStorage.removeItem(key))
    }
  })

  it('shares only an allowlisted live capability inventory on a toolbar request', () => {
    const events: unknown[] = []
    const onInspect = (event: Event) => { events.push((event as CustomEvent).detail) }
    window.addEventListener('phoenix:adaptive-self-inspect',onInspect)
    try {
      const view = mountFrame()
      expect(events).toHaveLength(0)
      expect(view.getByTestId('center-content')).toBeTruthy()
      // The real toolbar emits this only after an explicit click (tested in
      // the conversation package); AppFrame owns the sanitized reply.
      fireEvent(window, new Event('phoenix:adaptive-self-inspect-request'))
      expect(events).toHaveLength(1)
      const payload = events[0] as {
        activeApp: string
        declared: { id: string }[]
        slots: unknown[]
      }
      expect(payload.activeApp).toBe('general')
      expect(payload.declared.map(x => x.id)).toContain('healthia')
      expect(payload.slots).toEqual([])
      expect(JSON.stringify(payload)).not.toMatch(/apiKey|password|patientName/u)
    } finally { window.removeEventListener('phoenix:adaptive-self-inspect',onInspect) }
  })

  it('renders three tracks from store state', () => {
    const { frame } = mountFrame()
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
  })

  it('renders the session pair with empty owner shares (sessionId is framework-standard)', () => {
    const { slotCalls, getByTestId } = mountFrame()
    expect(getByTestId('center-content')).toBeTruthy()
    expect(getByTestId('details-content')).toBeTruthy()
    const keys = slotCalls.map(c => c.key)
    expect(keys).toContain('conversation')
    expect(keys).toContain('details')
    expect(keys).not.toContain('conversation.empty')
    expect(slotCalls.find(c => c.key === 'conversation')!.props).toEqual({})
    expect(slotCalls.find(c => c.key === 'details')!.props).toEqual({})
  })

  it('keeps the conversation slot mounted while no session is current', () => {
    // No current session: the session-maybe conversation shell owns the New
    // Session view itself — the center column renders it unconditionally.
    selectedSession.current = undefined
    const { slotCalls, getByTestId } = mountFrame()
    expect(getByTestId('center-content')).toBeTruthy()
    expect(slotCalls.map(c => c.key)).toContain('conversation')
  })

  it('renders both column occupants before baselines settle (no loading gate)', () => {
    // No loading gate: a bare loading status reads worse than the shell's own
    // pending rendering — both occupants mount from first paint.
    baselinesReady.current = false
    const { slotCalls } = mountFrame()
    expect(slotCalls.map(c => c.key)).toContain('conversation')
    expect(slotCalls.map(c => c.key)).toContain('details')
  })

  it('ignores unselected states and closes only when the Session id changes', () => {
    const { frame, instance, rerenderFrame } = mountFrame()
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])

    act(() => { instance.actions.openDetails() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 360])

    selectedSession.current = 's-next' as SessionId
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])

    act(() => { instance.actions.openDetails() })
    selectedSession.current = 's-blank' as SessionId
    selectedSessionBlank.current = true
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
    expect(instance.getSnapshot().details).toBe(360)

    selectedSession.current = 's-next' as SessionId
    selectedSessionBlank.current = false
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 360])

    selectedSession.current = undefined
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
    selectedSession.current = 's-test' as SessionId
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
  })

  it('keeps details closed when the first Session materializes', () => {
    selectedSession.current = undefined
    const { frame, instance, rerenderFrame } = mountFrame()
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
    expect(instance.getSnapshot().details).toBe(0)

    selectedSession.current = 's-first' as SessionId
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
  })

  it('sidebar slot receives live concession output as owner props', () => {
    const { slotCalls } = mountFrame()
    expect(slotCalls.find(c => c.key === 'sidebar')!.props).toMatchObject({ collapsed: false, width: SIDEBAR_DEFAULT, livingPresence: { compacted: false } })
  })

  it('publishes a paint-only chat-axis counter-offset from the live sidebar width', () => {
    const { frame, instance } = mountFrame()
    expect(frame.style.getPropertyValue('--dsh-overlay-stable-chat-axis-offset')).toBe(`${(SIDEBAR_DEFAULT - SIDEBAR_COLLAPSED) / 2}px`)

    act(() => { instance.actions.setSidebar(360) })
    expect(frame.style.getPropertyValue('--dsh-overlay-stable-chat-axis-offset')).toBe(`${(360 - SIDEBAR_COLLAPSED) / 2}px`)

    act(() => { instance.actions.toggleSidebar() })
    expect(frame.style.getPropertyValue('--dsh-overlay-stable-chat-axis-offset')).toBe('0px')
  })

  it('sidebar drag widens through rAF-batched pointer moves', () => {
    const { frame } = mountFrame()
    const handles = frame.querySelectorAll('[class*="handle"]')
    drag(handles[0]!, 320, 350)
    expect(tracks(frame)[0]).toBe(350)
  })

  it('details drag widens leftward (negative dx grows the panel)', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.openDetails() })
    const handles = frame.querySelectorAll('[class*="handle"]')
    drag(handles[1]!, 1560, 1500)
    expect(tracks(frame)[1]).toBe(420)
  })

  it('drag base is the rendered (concession-clamped) width, not the preference', () => {
    frameWidth = 1290 // step-2 squeeze: details renders 330 while preference is 360
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.openDetails() })
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 360])
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 330])
    const handles = frame.querySelectorAll('[class*="handle"]')
    drag(handles[1]!, 920, 930) // shrink by 10 from the rendered width
    expect(instance.getSnapshot().details).toBe(320)
  })

  it('details column stays mounted at zero width', () => {
    const { frame, getByTestId } = mountFrame()
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
    expect(getByTestId('details-content')).toBeTruthy()
    expect(frame.hasAttribute('data-details-collapsed')).toBe(true)
  })

  it('closed sidebar keeps its compact rail with mounted slot content and collapsed owner props', () => {
    const { frame, instance, slotCalls, getByTestId } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
    expect(getByTestId('sidebar-content')).toBeTruthy()
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
    const lastSidebarCall = slotCalls.filter(c => c.key === 'sidebar').at(-1)!
    expect(lastSidebarCall.props).toMatchObject({ collapsed: true, width: SIDEBAR_COLLAPSED, livingPresence: { compacted: false } })
  })

  it('snaps collapse/expand immediately while preserving the details-only transition', () => {
    const { frame, instance, rerenderFrame } = mountFrame()
    expect(frame.hasAttribute('data-sidebar-switching')).toBe(false)
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.hasAttribute('data-sidebar-switching')).toBe(true)
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
    act(() => { rerenderFrame() })
    expect(frame.hasAttribute('data-sidebar-switching')).toBe(false)
    act(() => { instance.actions.openDetails() })
    expect(frame.hasAttribute('data-sidebar-switching')).toBe(false)
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.hasAttribute('data-sidebar-switching')).toBe(true)
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 360])
  })

  it('snaps viewport resize geometry without changing manual panel preferences', () => {
    const { frame, instance, rerenderFrame } = mountFrame()
    const before = instance.getSnapshot().sidebar
    frameWidth = 1600
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(frame.hasAttribute('data-viewport-resizing')).toBe(true)
    expect(instance.getSnapshot().sidebar).toBe(before)
    act(() => { rerenderFrame() })
    expect(frame.hasAttribute('data-viewport-resizing')).toBe(false)
  })

  it('viewport shrink triggers the concession chain via ResizeObserver', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.openDetails() })
    frameWidth = 1290
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 360])
    expect(instance.getSnapshot().sidebar).toBe(SIDEBAR_DEFAULT)
    frameWidth = 1920
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 360])
  })

  it('drag handles disappear for collapsed columns', () => {
    const { frame, instance } = mountFrame()
    expect(frame.querySelectorAll('[class*="handle"]')).toHaveLength(1)
    act(() => { instance.actions.openDetails() })
    expect(frame.querySelectorAll('[class*="handle"]')).toHaveLength(2)
    act(() => { instance.actions.closeDetails() })
    expect(frame.querySelectorAll('[class*="handle"]')).toHaveLength(1)
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.querySelectorAll('[class*="handle"]')).toHaveLength(0)
  })
})

describe('AppFrame — narrow-viewport auto-collapse', () => {
  it('mounts collapsed below the breakpoint with no sidebar handle', () => {
    frameWidth = 980
    const { frame, slotCalls } = mountFrame()
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
    expect(slotCalls.filter(c => c.key === 'sidebar').at(-1)!.props).toMatchObject({ collapsed: true, width: SIDEBAR_COLLAPSED, livingPresence: { compacted: false } })
    expect(frame.querySelectorAll('[class*="handle"]')).toHaveLength(0)
  })

  it('narrow toggle re-expands over the squeezed center and back', () => {
    frameWidth = 980
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(false)
    expect(frame.querySelectorAll('[class*="handle"]')).toHaveLength(1)
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
  })

  it('a wide-closed preference re-expands at the contract default while narrow', () => {
    frameWidth = 1920
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.toggleSidebar() }) // close while wide: preference 0
    frameWidth = 980
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
    expect(instance.getSnapshot().sidebar).toBe(0) // preference untouched
  })

  it('shrinking across the breakpoint auto-collapses; re-widening restores the drag width', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.setSidebar(400) })
    frameWidth = 980
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
    frameWidth = 1920
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(tracks(frame)).toEqual([400, 0])
  })
})

describe('AppFrame — guard branches', () => {
  it('pointer moves without capture are ignored (no width write)', () => {
    const { frame, instance } = mountFrame()
    const handle = frame.querySelectorAll('[class*="handle"]')[0]!
    const before = instance.getSnapshot().sidebar
    // Move + up without a preceding pointerdown: hasPointerCapture is false.
    act(() => {
      handle.dispatchEvent(new PointerEvent('pointermove', { pointerId: 9, clientX: 500, bubbles: true }))
      vi.advanceTimersByTime(20)
      handle.dispatchEvent(new PointerEvent('pointerup', { pointerId: 9, clientX: 500, bubbles: true }))
    })
    expect(instance.getSnapshot().sidebar).toBe(before)
  })

  it('two moves inside one frame coalesce through the pending rAF', () => {
    const { frame, instance } = mountFrame()
    const handle = frame.querySelectorAll('[class*="handle"]')[0]!
    act(() => { handle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 320, bubbles: true })) })
    act(() => {
      // Two moves before the frame flushes: the second must ride the pending
      // rAF (frame.current ??= guard), and the flush sees the latest x.
      handle.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 320, bubbles: true }))
      handle.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 340, bubbles: true }))
      vi.advanceTimersByTime(20)
    })
    act(() => { handle.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 340, bubbles: true })) })
    expect(instance.getSnapshot().sidebar).toBe(340)
  })

  it('pointerup with a pending rAF cancels it and commits the final position', () => {
    const { frame, instance } = mountFrame()
    const handle = frame.querySelectorAll('[class*="handle"]')[0]!
    act(() => { handle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 320, bubbles: true })) })
    act(() => {
      handle.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 360, bubbles: true }))
      // No timer advance: the rAF is still pending when pointerup arrives.
      handle.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 360, bubbles: true }))
    })
    expect(instance.getSnapshot().sidebar).toBe(360)
  })

  it('zero-width resize reports are ignored (display:none window)', () => {
    const { frame } = mountFrame()
    frameWidth = 0
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    // Track template still reflects the last non-zero viewport.
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
  })
})

describe('Living native presentation controls', () => {
  it('focuses the chat and expands both panels via verified model control receipts', () => {
    const { frame } = mountFrame()
    const send = (action: string, revision?: string) => {
      const reply = vi.fn()
      act(() => { window.dispatchEvent(new CustomEvent('phoenix:agent-ui-control', {
        detail: { key: 's-test', action, revision, expiresAt: Date.now() + 10_000, reply },
      })) })
      return reply
    }
    const inspect = () => JSON.parse(send('ui-inspect').mock.calls[0]![0].reason).revision
    const expand = send('ui-expand-panels', inspect())
    act(() => { vi.advanceTimersByTime(40) })
    expect(expand.mock.calls[0]![0].accepted).toBe(true)
    expect(frame.dataset.sidebarCollapsed).toBeUndefined()
    expect(frame.dataset.detailsCollapsed).toBeUndefined()
    const focus = send('ui-focus-chat', inspect())
    act(() => { vi.advanceTimersByTime(40) })
    expect(focus.mock.calls[0]![0].accepted).toBe(true)
    expect(frame.dataset.sidebarCollapsed).toBe('true')
    expect(frame.dataset.detailsCollapsed).toBe('true')
    const open = send('ui-open-details', inspect())
    act(() => { vi.advanceTimersByTime(40) })
    expect(open.mock.calls[0]![0].accepted).toBe(true)
    expect(frame.dataset.detailsCollapsed).toBeUndefined()
    const close = send('ui-close-details', inspect())
    act(() => { vi.advanceTimersByTime(40) })
    expect(close.mock.calls[0]![0].accepted).toBe(true)
    expect(frame.dataset.detailsCollapsed).toBe('true')
  })

  it('inspects the foreground session and highlights only a real target with a fresh revision', () => {
    const { frame } = mountFrame()
    const send = (action: string, revision?: string, key = 's-test') => {
      const reply = vi.fn()
      act(() => { window.dispatchEvent(new CustomEvent('phoenix:agent-ui-control', {
        detail: { key, action, revision, expiresAt: Date.now() + 10_000, reply },
      })) })
      return reply
    }
    const inspected = send('ui-inspect')
    expect(inspected).toHaveBeenCalledTimes(1)
    const result = inspected.mock.calls[0]![0]
    expect(result.accepted).toBe(true)
    const revision = JSON.parse(result.reason).revision
    expect(send('ui-highlight-sidebar', 'stale').mock.calls[0]![0].accepted).toBe(false)
    expect(send('ui-highlight-sidebar', revision, 'other-session')).not.toHaveBeenCalled()
    expect(send('ui-highlight-sidebar', revision).mock.calls[0]![0].accepted).toBe(true)
    expect(frame.dataset.livingHighlight).toBe('sidebar')
    act(() => { vi.advanceTimersByTime(12_001) })
    expect(frame.dataset.livingHighlight).toBeUndefined()
  })
})

describe('AppFrame — unmount with an in-flight resize frame', () => {
  it('cancels the pending rAF on unmount (no post-unmount setState)', () => {
    const { unmount } = mountFrame()
    frameWidth = 800
    act(() => { fireResize?.() }) // rAF scheduled, NOT flushed
    unmount()
    // Flushing after unmount must be a no-op (the frame was cancelled).
    expect(() => { vi.advanceTimersByTime(20) }).not.toThrow()
  })

  it('double resize inside one frame rides the pending rAF (??= guard)', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.openDetails() })
    frameWidth = 1290
    act(() => {
      fireResize?.()
      frameWidth = 980
      fireResize?.()
      vi.advanceTimersByTime(20)
    })
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
    expect(instance.getSnapshot().details).toBe(360)
  })
})
