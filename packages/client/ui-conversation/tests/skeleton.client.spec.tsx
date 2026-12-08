// @vitest-environment jsdom
// ConversationRoot skeleton behavior: the ONE resident composer across the
// hero (blank session) and active phases — same textarea DOM node, machine-
// owned draft, and the hero workspace picker (switching = retargetWorkspace).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { bindSnapshotSelector } from '@phoenix-ai/dsh-client-test-runtime'
import {
  createSnapshotStore, EMPTY_CHAT_SNAPSHOT, EMPTY_CONVERSATION_VIEWS,
} from '@phoenix-ai/dsh-client-runtime/client'
import type {
  ConversationSnapshot, SessionId, SessionListState, WorkspaceId, WorkspaceListState, WorkspaceView,
} from '@phoenix-ai/dsh-client-runtime/client'
import type { ConversationRootProps } from '../src/client/skeleton/ConversationRoot.tsx'
import type { ClientContext } from '@phoenix-ai/dsh-client-runtime/client'
import { makeTranslate } from '@phoenix-ai/dsh-client-test-runtime'
import { en as commonEn } from '@phoenix-ai/dsh-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@phoenix-ai/dsh-client-locale/src/locales/zh.ts'
import { createChatStore } from '../src/client/stores.ts'
import { SessionInputShell } from '../src/client/input/facade.ts'
import { en, zh } from '../src/client/locales.ts'
import { ConversationRoot } from '../src/client/skeleton/ConversationRoot.tsx'
import { ConversationSession, ConversationSessionHeader } from '../src/client/skeleton/ConversationSession.tsx'
import { HeroShell } from '../src/client/skeleton/EmptyHero.tsx'
import type { HeroShellProps } from '../src/client/skeleton/EmptyHero.tsx'
import { InputBar } from '../src/client/skeleton/InputBar.tsx'
import type { InputBarProps } from '../src/client/skeleton/InputBar.tsx'
import type {
  ComposerBarOwnerProps, ConversationHeaderLineageOwnerProps, ProactivityAttentionItem,
} from '../src/client/contract/slots.ts'
import type { ViewTab } from '../src/client/contract/views.ts'

/** Machine-backed wiring over a sink spy. */
function fakeWiring(holdSubmit = false) {
  const sink = vi.fn(() => holdSubmit
    ? new Promise<{ kind: 'success' }>(() => {})
    : Promise.resolve({ kind: 'success' as const }))
  const shell = new SessionInputShell({ actx: {} as ClientContext, defaultSink: sink, commandImages: { serialize: () => Promise.resolve([]), release: () => {}, unsupportedNotice: (token: string) => `${token.trim()} images-unsupported` } })
  return { wiring: shell, sink, shell }
}

/** jsdom has no ResizeObserver; the composer seat publishes its height through one. */
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(() => { callback(0) }, 16))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { window.clearTimeout(id) })
})

// Mirrors the real lookup chain (conversation namespace, then common).
const t: ConversationRootProps['t'] = makeTranslate(zh, commonZh)

const sid = (id: string) => id as SessionId
const wid = (id: string) => id as WorkspaceId
const SID = sid('s1')

function workspace(id = 'w1'): WorkspaceView {
  return {
    workspaceId: wid(id), path: `/projects/${id}`, title: id, sessionIds: [],
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

const workspaceState = (items: readonly WorkspaceView[]): WorkspaceListState => ({
  items, archivedSessionIds: [], state: 'idle', phase: 'ready', error: null,
  baselinesReady: true, recentWorkspaceId: undefined,
})

function conversationSnapshot(overrides: Partial<ConversationSnapshot> = {}): ConversationSnapshot {
  return {
    sessionId: SID, views: EMPTY_CONVERSATION_VIEWS, chat: EMPTY_CHAT_SNAPSHOT,
    nodes: [], turnTimings: new Map(), turnEnds: new Map(), partial: null, runningCalls: [],
    pending: [], queue: [], running: false, composerPhase: 'active', removed: false,
    openState: 'open', openError: null, hasMore: false, loadingOlder: false,
    promptError: null, blank: false, subagent: null, lastAgentError: null,
    ...overrides,
  }
}

function mount(
  snapshot: ConversationSnapshot,
  workspaceRows: WorkspaceView[] = [{ ...workspace('one'), sessionIds: [SID] }],
  retargetWorkspace = vi.fn(async (_workspaceId: WorkspaceId) => {}),
  options: {
    /** When true, mimic overlay:true chain siblings (hidden fallback + takeover). */
    overlayTakeover?: boolean
    /** The session list summary's `blank` flag — independent of the snapshot's. */
    summaryBlank?: boolean
    /** Drop the session's summary row entirely (a session the list has not caught up with). */
    omitSummaryRow?: boolean
    /** Classify the selected child as a subagent instead of an ordinary fork. */
    summaryOrigin?: 'subagent'
    /** Insert a first-level subagent between the root and selected child. */
    nestedSubagent?: boolean
    /** A composer block another plugin raised for this session. */
    composerBlock?: { reason: string }
    /** Durable preferred name mirrored from the private user profile. */
    preferredName?: string
    /** Mutable view ledger used by registration-order regressions. */
    viewTabs?: ViewTab[]
    /** Keep the local submit receipt visible until the test explicitly unmounts. */
    holdSubmit?: boolean
    privateFinix?: ConversationRootProps['privateFinix']
  } = {},
) {
  const root = sid('root')
  const parent = sid('parent')
  const rootRow = { id: root, displayTitle: 'Root', running: false, blank: false, updatedAt: 1 }
  const parentRow = {
    id: parent, displayTitle: 'Parent', parentId: root, origin: 'subagent' as const,
    running: false, blank: false, updatedAt: 2,
  }
  const childRow = {
    id: SID, displayTitle: 'Child', parentId: options.nestedSubagent === true ? parent : root,
    cwd: '/projects/one', running: false, blank: options.summaryBlank ?? false, updatedAt: 3,
    ...(options.summaryOrigin === undefined ? {} : { origin: options.summaryOrigin }),
  }
  const listed = options.omitSummaryRow !== true
  const sessions = createSnapshotStore<SessionListState>({
    ids: listed
      ? [root, ...options.nestedSubagent === true ? [parent] : [], SID]
      : [root],
    byId: {
      [root]: rootRow,
      ...listed && options.nestedSubagent === true && { [parent]: parentRow },
      ...listed && { [SID]: childRow },
    },
    current: SID,
    phase: 'ready', subagentsByParent: {}, jobsBySession: {}, currentAddress: undefined,
  })
  const workspaces = createSnapshotStore<WorkspaceListState>(workspaceState(workspaceRows))
  const session = createSnapshotStore<ConversationSnapshot>(snapshot)
  const userProfile = createSnapshotStore<{ preferredName?: string }>(
    options.preferredName === undefined ? {} : { preferredName: options.preferredName },
  )
  const proactivityAttention = createSnapshotStore<readonly ProactivityAttentionItem[]>([])
  const useSession = bindSnapshotSelector(session)
  const chat = createChatStore().create()
  chat.actions.setDraft('ordinary draft')
  const { wiring, sink } = fakeWiring(options.holdSubmit === true)
  const useInput = bindSnapshotSelector(wiring.state)
  const inputActions = wiring.actions
  const stop = vi.fn()
  const open = vi.fn()
  const slotCalls: string[] = []
  const lineageOwners: ConversationHeaderLineageOwnerProps[] = []
  const viewTabs = options.viewTabs ?? [
    { id: 'chat', label: 'Chat' },
    { id: 'trajectory', label: 'Trajectory' },
  ]
  const viewListeners = new Set<() => void>()
  const views = {
    list: () => viewTabs,
    subscribe: (listener: () => void) => { viewListeners.add(listener); return () => { viewListeners.delete(listener) } },
    version: () => viewTabs.map(view => view.id).join('|').length,
  }
  /** Owner share handed to the two composer tool-row seats, per render. */
  const seatOwners: { key: string; owner: unknown }[] = []
  let pickerOwner: unknown
  const renderSlot = ((key: string, owner: object, opts?: { only?: string; fallback?: ReactNode }) => {
    slotCalls.push(key)
    if (key === 'conversation.input.model' || key === 'conversation.input.plan') {
      seatOwners.push({ key, owner })
    }
    if (key === 'conversation.hero.workspace') { pickerOwner = owner; return null }
    if (key === 'conversation.session.header.lineage') {
      lineageOwners.push(owner as ConversationHeaderLineageOwnerProps)
      return opts?.fallback ?? null
    }
    if (key === 'conversation.session.header') {
      return (
        <ConversationSessionHeader
          sessionId={SID}
          SessionProvider={({ children }) => children(SID)}
          useSession={useSession}
          useSessions={props.useSessions}
          useWorkspaces={props.useWorkspaces}
          useProjection={(() => undefined)}
          useInput={useInput}
          inputActions={inputActions}
          useStore={bindSnapshotSelector(chat)}
          actions={chat.actions}
          renderSlot={renderSlot as never}
          views={views}
          open={open}
          t={t}
        />
      )
    }
    if (key === 'conversation.session') {
      return (
        <ConversationSession
          sessionId={SID}
          SessionProvider={({ children }) => children(SID)}
          useSession={useSession}
          useSessions={props.useSessions}
          useWorkspaces={props.useWorkspaces}
          useProjection={(() => undefined)}
          useInput={useInput}
          inputActions={inputActions}
          useStore={bindSnapshotSelector(chat)}
          actions={chat.actions}
          renderSlot={renderSlot as never}
          views={views}
          releaseSessionImages={vi.fn()}
          bindDraftMirror={write => wiring.bindMirror(write)}
        />
      )
    }
    if (key === 'conversation.composer.bar') {
      // The real entry, mounted the way the outlet composes it: standard kit
      // (shared with the root's props below) + this entry's inject + owner.
      const bar = owner as ComposerBarOwnerProps
      return (
        <InputBar
          sessionId={SID}
          SessionProvider={({ children }) => children(SID)}
          useSession={useSession}
          useSessions={props.useSessions}
          useWorkspaces={props.useWorkspaces}
          useProjection={(() => undefined)}
          useInput={useInput}
          inputActions={inputActions}
          keyboard={wiring}
          addImages={() => null}
          removeImage={() => {}}
          draftImages={() => []}
          resolveSubmitMode={() => 'queue'}
          toggleCommandMenu={vi.fn()}
          useNotices={bindSnapshotSelector(wiring.notices)}
          useLexicon={bindSnapshotSelector(wiring.lexicon)}
          useMenuLauncher={bindSnapshotSelector(createSnapshotStore<string | null>(null))}
          stop={stop}
          command={() => Promise.resolve(true)}
          t={t}
          renderSlot={((key: string, seatOwner: object) => {
            // The bar's own seats: recorded so a case can assert what share
            // each tool-row control received.
            seatOwners.push({ key, owner: seatOwner })
            slotCalls.push(key)
            return null
          }) as InputBarProps['renderSlot']}
          {...bar}
        />
      )
    }
    return <div data-testid={`view-${opts?.only ?? key}`} />
  }) as ConversationRootProps['renderSlot']
  const renderSlotChain = ((_key, _owner, opts) => (
    options.overlayTakeover === true
      ? (
        <>
          <div data-chain-overlay-fallback="conversation.composer" style={{ display: 'none' }}>
            {opts?.fallback ?? null}
          </div>
          <div data-testid="composer-takeover">TAKEOVER</div>
        </>
      )
      : (opts?.fallback ?? null)
  )) as ConversationRootProps['renderSlotChain']
  const focusSidebar = vi.fn()
  const props: ConversationRootProps = {
    sessionId: SID,
    SessionProvider: ({ children }) => children(SID),
    useSession,
    useSessions: bindSnapshotSelector(sessions),
    useWorkspaces: bindSnapshotSelector(workspaces),
    useProjection: (() => undefined),
    useComposerBlock: select => select(options.composerBlock),
    useUserProfile: bindSnapshotSelector(userProfile),
    useProactivityAttention: bindSnapshotSelector(proactivityAttention),
    recordAttention: async () => {},
    ...(options.privateFinix === undefined ? {} : { privateFinix: options.privateFinix }),
    setSidebarFocus: focusSidebar,
    useInput,
    inputActions,
    renderSlot,
    renderSlotChain,
    selectWorkspace: retargetWorkspace,
    t,
  }
  const view = render(<ConversationRoot {...props} />)
  return {
    view, chat, sink, wiring, retargetWorkspace, session, workspaces, slotCalls, lineageOwners, seatOwners, open, focusSidebar,
    pickerOwner: () => pickerOwner,
    rerender: () => { act(() => { for (const listener of viewListeners) listener() }); view.rerender(<ConversationRoot {...props} />) },
  }
}

it('opens the opt-in private Finix pane only for an attached workspace and preserves the main composer', async () => {
  const selectedId = '13db67e1-bccf-4adb-9125-c87c8ba34832'
  const authorized = { ...workspace(selectedId), sessionIds: [SID] }
  const unselected = workspace('1c1759be-4961-438e-940f-ba192669e14d')
  const privateFinix = {
    available: vi.fn(async (id: string) => id === selectedId),
    feed: vi.fn(async () => ({ rows: [], truncated: false })),
    send: vi.fn(async () => 'private-receipt'),
  }
  const { view, sink, workspaces } = mount(conversationSnapshot(), [unselected], undefined, { privateFinix })
  const privateButton = 'Abrir chat privado de Finix'
  const original = view.container.querySelector('[data-composer-seat] textarea') ?? view.container.querySelector('textarea')
  expect(original).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: 'Abrir Finix' }))
  expect(privateFinix.available).not.toHaveBeenCalled()
  expect(view.queryByRole('button', { name: privateButton })).toBeNull()

  act(() => workspaces.set(workspaceState([authorized, unselected])))
  fireEvent.click(await view.findByRole('button', { name: privateButton }))
  const chat = within(view.getByRole('region', { name: 'Chat privado de Finix' }))
  fireEvent.change(chat.getByRole('textbox'), { target: { value: 'Un borrador privado' } })
  fireEvent.click(view.getByRole('button', { name: 'Cerrar salida de Finix' }))
  fireEvent.click(view.getByRole('button', { name: 'Abrir Finix' }))
  const reopened = await view.findByRole('textbox', { name: 'Mensaje privado para Finix' })
  expect((reopened as HTMLTextAreaElement).value).toBe('Un borrador privado')
  expect(original?.isConnected).toBe(true)
  expect(sink).not.toHaveBeenCalled()

  act(() => workspaces.set(workspaceState([unselected])))
  expect(view.queryByRole('region', { name: 'Chat privado de Finix' })).toBeNull()
  expect(privateFinix.available.mock.calls.every(([id]) => id === selectedId)).toBe(true)
})

describe('Hero chrome', () => {
  it('renders the durable profile name and the cute mascot without a hero emblem', () => {
    const renderSlot = vi.fn<HeroShellProps['renderSlot']>(() => null)
    const view = render(
      <HeroShell t={makeTranslate(en, commonEn)} renderSlot={renderSlot} preferredName="Profile User" />,
    )
    expect(view.getByText('Profile User')).toBeTruthy()
    expect(renderSlot).not.toHaveBeenCalled()
    expect(view.getByRole('button', { name: 'Abrir actividad de Fénix' }).querySelector('[data-mascot-pose]')).not.toBeNull()
    expect(view.container.querySelector('[data-welcome-subtitle]')?.textContent).toBeTruthy()
  })
})

describe('Approved welcome chrome', () => {
  it('launches App Studio and asks for capability inspection only after toolbar clicks', () => {
    const b = mount(conversationSnapshot())
    const intents: unknown[] = []
    const onMission = (event: Event) => { intents.push((event as CustomEvent<unknown>).detail) }
    const onInspect = vi.fn()
    window.addEventListener('phoenix:adaptive-app-mission', onMission)
    window.addEventListener('phoenix:adaptive-self-inspect-request', onInspect)
    try {
      expect(intents).toEqual([])
      expect(onInspect).not.toHaveBeenCalled()
      const launch = b.view.getByRole('button', { name: 'Aplicaciones PHOENIX' })
      fireEvent.click(launch)
      const dialog = () => b.view.getByRole('dialog', { name: 'Espacios de trabajo PHOENIX' })
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Crear aplicación con Kira' }))
      expect(intents).toEqual([{ intent: 'new-app' }])
      expect(b.view.queryByRole('dialog', { name: 'Espacios de trabajo PHOENIX' })).toBeNull()
      expect(b.view.queryByRole('textbox', { name: 'Nombre de nueva aplicación' })).toBeNull()
      expect(b.view.getByRole('textbox')).toBeTruthy()
      fireEvent.click(launch)
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Inspeccionar capacidades con Kira' }))
      expect(onInspect).toHaveBeenCalledOnce()
    } finally {
      window.removeEventListener('phoenix:adaptive-app-mission', onMission)
      window.removeEventListener('phoenix:adaptive-self-inspect-request', onInspect)
    }
  })

  it('keeps global tools without duplicating the composer model selector', () => {
    const b = mount(conversationSnapshot({ composerPhase: 'blank', blank: true }))
    expect(b.view.getByRole('button', { name: 'Buscar sesiones' })).toBeTruthy()
    expect(b.view.getByRole('button', { name: 'Abrir perfil' })).toBeTruthy()
    expect(b.slotCalls).not.toContain('conversation.hero.model')
    expect(b.slotCalls).toContain('conversation.input.model')
    const unified = b.view.container.querySelector('[aria-label="Barra superior de la conversación"]')
    expect(unified?.contains(b.view.getByRole('button', { name: 'Buscar sesiones' }))).toBe(true)
    const sections: string[] = []
    const onSettings = (event: Event) => { sections.push((event as CustomEvent<string>).detail) }
    window.addEventListener('phoenix:open-settings-section', onSettings)
    try {
      fireEvent.click(b.view.getByRole('button', { name: 'Abrir perfil' }))
      fireEvent.click(b.view.getByRole('button', { name: 'Aplicaciones PHOENIX' }))
      const applications = b.view.getByRole('dialog', { name: 'Espacios de trabajo PHOENIX' })
      fireEvent.click(within(applications).getByRole('button', { name: 'Conectores y extensiones' }))
      expect(b.view.queryByRole('dialog', { name: 'Espacios de trabajo PHOENIX' })).toBeNull()
      expect(sections).toEqual(['profile', 'plugins'])
    } finally {
      window.removeEventListener('phoenix:open-settings-section', onSettings)
    }
  })
})

describe('ConversationRoot resident composer', () => {
  it('does not open Finix in this conversation for another conversation’s late acknowledgement', () => {
    const b = mount(conversationSnapshot({ composerPhase: 'blank', blank: true }))
    expect(b.view.getByRole('button', { name: 'Abrir Finix' })).toBeTruthy()
    act(() => {
      window.dispatchEvent(new CustomEvent('phoenix:open-companion', { detail: { sessionId: 'different-session' } }))
    })
    expect(b.view.getByRole('button', { name: 'Abrir Finix' })).toBeTruthy()
    act(() => {
      window.dispatchEvent(new CustomEvent('phoenix:open-companion', { detail: { sessionId: String(SID) } }))
    })
    expect(b.view.getByRole('button', { name: 'Ocultar Finix' })).toBeTruthy()
  })

  it('still opens Finix from the local welcome control', () => {
    const b = mount(conversationSnapshot({ composerPhase: 'blank', blank: true }))
    fireEvent.click(b.view.getByRole('button', { name: 'Abrir actividad de Fénix' }))
    expect(b.view.getByRole('button', { name: 'Ocultar Finix' })).toBeTruthy()
  })

  it('keeps the original composer and universal Kira mission starters', () => {
    const b = mount(conversationSnapshot({ composerPhase: 'blank', blank: true }))
    expect(b.view.getByRole('textbox')).toBeTruthy()
    expect(b.view.container.querySelector('[data-welcome-subtitle]')?.textContent).toBeTruthy()
    expect(b.view.queryByRole('button', { name: 'Crear' })).toBeNull()
    expect(b.view.queryByRole('button', { name: 'Analizar' })).toBeNull()
    expect(b.view.queryByRole('button', { name: 'Programar' })).toBeNull()
    expect(b.view.queryByRole('button', { name: 'Dame una gráfica de datos ficticios' })).toBeNull()
    expect(b.slotCalls).toContain('conversation.hero.workspace')
    expect(b.slotCalls).toContain('conversation.hero.agentPreset')
    expect(b.slotCalls).toContain('conversation.input.model')
    expect(b.sink).not.toHaveBeenCalled()
    const textarea = b.view.getByRole('textbox') as HTMLTextAreaElement
    // The restored draft wins over shortcuts. They must never overwrite user input.
    expect(b.view.queryByRole('button', { name: 'Continuar misión' })).toBeNull()
    fireEvent.change(textarea, { target: { value: '' } })
    expect(b.view.getByRole('button', { name: 'Continuar misión' })).toBeTruthy()
    expect(b.view.getByRole('button', { name: 'Investigar' })).toBeTruthy()
    expect(b.view.getByRole('button', { name: 'Construir' })).toBeTruthy()
    fireEvent.click(b.view.getByRole('button', { name: 'Continuar misión' }))
    expect(textarea.value).toContain('estado verificado de la misión activa')
    expect(b.sink).not.toHaveBeenCalled()
    expect(b.view.queryByRole('button', { name: 'Continuar misión' })).toBeNull()
  })

  it('renders the composer inert with the blocker\u2019s own reason', () => {
    const b = mount(conversationSnapshot(), undefined, undefined, {
      composerBlock: { reason: 'select a model first' },
    })
    const box = b.view.getByRole('textbox') as HTMLTextAreaElement
    // One disabled textarea with the blocker's placeholder, never a second
    // tree: the DOM survives the block being raised and cleared.
    expect(box.disabled).toBe(true)
    expect(box.placeholder).toBe('select a model first')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(b.sink).not.toHaveBeenCalled()

    // The model seat stays live. Locking it too would leave the composer
    // asking for the one thing it prevents — every block this contract has is
    // cleared by choosing a model.
    const seat = (key: string) => b.seatOwners.filter(call => call.key === key).at(-1)?.owner
    expect(seat('conversation.input.model')).toEqual({ locked: false })
    expect(seat('conversation.input.plan')).toEqual({ locked: true })
  })

  it('lets the no-workspace posture win over a block', () => {
    // Picking a workspace is the earlier prerequisite; naming a model first
    // would send the user somewhere they cannot act yet.
    const b = mount(conversationSnapshot({ composerPhase: 'blank' }), [], undefined, {
      summaryBlank: true,
      composerBlock: { reason: 'select a model first' },
    })
    const box = b.view.getByRole('textbox') as HTMLTextAreaElement
    expect(box.disabled).toBe(false)
    expect(box.readOnly).toBe(true)
    expect(box.getAttribute('aria-haspopup')).toBe('menu')
    expect(box.placeholder).not.toBe('select a model first')
    const modelSeat = b.seatOwners.filter(call => call.key === 'conversation.input.model').at(-1)?.owner
    expect(modelSeat).toEqual({ locked: true })
  })

  it('keeps composer text in the machine, mirrors to the chat store, and submits through the sink', () => {
    const b = mount(conversationSnapshot())
    const box = b.view.getByRole('textbox')
    expect((box as HTMLTextAreaElement).value).toBe('ordinary draft')
    fireEvent.change(box, { target: { value: 'ordinary revised' } })
    expect(b.chat.store.getSnapshot().draft).toBe('ordinary revised')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(b.sink).toHaveBeenCalledWith('ordinary revised', [], 'queue', expect.any(AbortSignal))
    expect((b.view.getByRole('button', { name: 'Child' }) as HTMLButtonElement).disabled).toBe(true)
    expect(b.view.queryByText('Root')).toBeNull()
  })

  it('keeps composer keystrokes out of the heavy session render lane', () => {
    const b = mount(conversationSnapshot())
    const box = b.view.getByRole('textbox')
    b.slotCalls.length = 0

    fireEvent.change(box, { target: { value: 'fast typing path' } })

    expect(b.chat.store.getSnapshot().draft).toBe('fast typing path')
    expect(b.slotCalls).toContain('conversation.composer.bar')
    expect(b.slotCalls).not.toContain('conversation.session')
    expect(b.slotCalls).not.toContain('conversation.session.header')
    expect(b.slotCalls).not.toContain('conversation.view')
  })

  it('shows hierarchy only for subagents and opens their ordinary owner', () => {
    const b = mount(conversationSnapshot(), undefined, undefined, { summaryOrigin: 'subagent' })
    const root = b.view.getByRole('button', { name: 'Root' })
    expect((b.view.getByRole('button', { name: 'Child' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(root)
    expect(b.open).toHaveBeenCalledWith(sid('root'))
  })

  it('keeps intermediate subagent breadcrumbs at the compact title size', () => {
    const b = mount(conversationSnapshot(), undefined, undefined, {
      summaryOrigin: 'subagent',
      nestedSubagent: true,
    })
    expect(b.view.getByRole('button', { name: 'Root' }).className).not.toContain('crumbSubagent')
    expect(b.view.getByRole('button', { name: 'Parent' }).className).toContain('crumbSubagent')
    expect(b.view.getByRole('button', { name: 'Child' }).className).toContain('crumbSubagent')
    expect(b.lineageOwners.slice(-2).map(owner => owner.lineageSessionId)).toEqual([
      sid('parent'),
      SID,
    ])
    expect(b.lineageOwners.at(-2)?.openTitle).toEqual(expect.any(Function))
    expect(b.lineageOwners.at(-1)?.openTitle).toBeUndefined()
  })

  it('active phase: fixed header outside the scrollport; sticky composer seat inside it', () => {
    const b = mount(conversationSnapshot())
    const host = b.view.container.querySelector('[data-conversation-scroll]')
    const seat = b.view.container.querySelector('[data-composer-seat]')
    const header = b.view.container.querySelector('header')
    const textarea = b.view.container.querySelector('textarea')
    expect(host).not.toBeNull()
    expect(seat).not.toBeNull()
    expect(header).not.toBeNull()
    // Header is column chrome above the scrollport; the seat sticks inside it.
    expect(host?.contains(header)).toBe(false)
    expect(host?.contains(seat)).toBe(true)
    expect(seat?.contains(textarea)).toBe(true)
    expect(b.slotCalls).toContain('conversation.session.header.lineage')
    expect(b.slotCalls).toContain('conversation.session.header.actions')
    expect(b.slotCalls).toContain('conversation.session.header.utilities')
    const unified = b.view.container.querySelector('[aria-label="Barra superior de la conversación"]')
    expect(unified?.contains(header)).toBe(true)
    expect(unified?.contains(b.view.getByRole('button', { name: 'Buscar sesiones' }))).toBe(true)
    expect(b.view.getByRole('tab', { name: 'Chat' })).toBeTruthy()
    expect(b.view.getByRole('tab', { name: 'Trajectory' })).toBeTruthy()
    expect(b.slotCalls).not.toContain('conversation.hero.model')
  })

  it('sticky composer seat wraps the whole overlay chain, not only the fallback stack', () => {
    const b = mount(conversationSnapshot(), undefined, undefined, { overlayTakeover: true })
    const seat = b.view.container.querySelector('[data-composer-seat]')
    const takeover = b.view.getByTestId('composer-takeover')
    const fallback = b.view.container.querySelector('[data-chain-overlay-fallback="conversation.composer"]')
    expect(seat?.contains(takeover)).toBe(true)
    expect(seat?.contains(fallback)).toBe(true)
  })

  it('hero phase: same textarea, hero chrome, no header, picker switches the workspace', () => {
    const b = mount(
      conversationSnapshot({ composerPhase: 'blank', blank: true }),
      [
        { ...workspace('one'), sessionIds: [SID] },
        { ...workspace('second'), title: 'Selected Folder' },
      ],
      undefined, { summaryBlank: true },
    )
    // Hero chrome present, view ring absent; scroll host already wraps the
    // resident composer so the blank → active flip does not remount it.
    const host = b.view.container.querySelector('[data-conversation-scroll]')
    const header = b.view.container.querySelector('header')
    expect(host).not.toBeNull()
    expect(header?.getAttribute('aria-hidden')).toBe('true')
    expect(b.view.getByRole('heading', { level: 1 })).toBeTruthy()
    expect(b.view.container.querySelector('[data-welcome-subtitle]')?.textContent).toBeTruthy()
    expect(b.view.queryByTestId('view-chat')).toBeNull()
    // The same machine-backed textarea is live in the hero, and the
    // persistence mirror stays bound (ConversationSession mounts chrome-hidden
    // for blank sessions): hero typing reaches the chat store.
    const box = b.view.getByRole('textbox')
    expect(host?.contains(box)).toBe(true)
    fireEvent.change(box, { target: { value: 'draft in hero' } })
    expect(b.chat.store.getSnapshot().draft).toBe('draft in hero')
    // Picker: open through the chip; a pick switches to the other
    // workspace's blank session (draft carry is apply-layer wiring).
    fireEvent.click(b.view.getByRole('button', { name: '选择工作区' }))
    const owner = b.pickerOwner() as { open: boolean; onPick(id: WorkspaceId): void }
    expect(owner.open).toBe(true)
    act(() => { owner.onPick(wid('second')) })
    expect(b.retargetWorkspace).toHaveBeenCalledWith(wid('second'))
    expect(b.view.getByText('Selected Folder')).toBeTruthy()
  })

  it('settling phase: a summary that does not prove the session blank hides the composer while it opens', () => {
    const b = mount(conversationSnapshot({ composerPhase: 'blank', blank: true, openState: 'loading' }))
    const root = b.view.container.querySelector('[data-phase]')
    expect(root?.getAttribute('data-phase')).toBe('settling')
    expect(b.view.queryByText('PHOENIX')).toBeNull()
  })

  it('settling phase: a session the list has no row for settles conservatively', () => {
    const b = mount(
      conversationSnapshot({ composerPhase: 'blank', blank: true, openState: 'loading' }),
      undefined,
      undefined,
      { omitSummaryRow: true },
    )
    const root = b.view.container.querySelector('[data-phase]')
    expect(root?.getAttribute('data-phase')).toBe('settling')
  })

  it('startup auto-selection: a summary-proven blank session opens straight into the hero', () => {
    const b = mount(
      conversationSnapshot({ composerPhase: 'blank', blank: true, openState: 'loading' }),
      undefined,
      undefined,
      { summaryBlank: true },
    )
    // The summary already proves the outcome, so the settling hide would only
    // blank the column for the history round-trip.
    const root = b.view.container.querySelector('[data-phase]')
    expect(root?.getAttribute('data-phase')).toBe('hero')
    expect(b.view.getByRole('heading', { level: 1 })).toBeTruthy()
    expect(b.view.getByRole('textbox')).toBeTruthy()
  })

  it('same textarea DOM node survives the hero → active flip into the sticky scrollport', () => {
    const b = mount(conversationSnapshot({ composerPhase: 'blank', blank: true }))
    const before = b.view.getByRole('textbox')
    fireEvent.change(before, { target: { value: 'kept across flip' } })
    // First message landed: content exists, phase leaves blank. Composer
    // already sat in the resident scrollport during hero, so the textarea
    // node and InputHub draft both survive.
    b.session.set(conversationSnapshot({ composerPhase: 'active', blank: false }))
    b.rerender()
    const after = b.view.getByRole('textbox') as HTMLTextAreaElement
    expect(after).toBe(before)
    expect(after.value).toBe('kept across flip')
    expect(b.chat.store.getSnapshot().draft).toBe('kept across flip')
    expect(b.view.container.querySelector('[data-conversation-scroll]')?.contains(after)).toBe(true)
    expect(b.view.queryByText('PHOENIX')).toBeNull()
    expect(b.view.getByTestId('view-chat')).toBeTruthy()
  })

  it('keeps pending takeover interaction accessible outside the Chat view', () => {
    const b = mount(conversationSnapshot({ pending: [{} as never] }))
    act(() => { b.chat.actions.setView('trajectory') })
    expect(b.view.getByTestId('view-trajectory')).toBeTruthy()
    expect(b.view.getByRole('textbox')).toBeTruthy()
  })

  it('keeps the Chat fallback selected by id when a view is inserted before it', () => {
    const viewTabs: ViewTab[] = [
      { id: 'chat', label: 'Chat' },
      { id: 'trajectory', label: 'Trajectory' },
    ]
    const b = mount(conversationSnapshot(), undefined, undefined, { viewTabs })
    // A removed dynamic view leaves its persisted id behind. The visible
    // fallback is Chat and must stay Chat when another lower-order view lands.
    act(() => { b.chat.actions.setView('removed-view') })
    expect(b.view.getByTestId('view-chat')).toBeTruthy()

    viewTabs.unshift({ id: 'new-view', label: 'New view' })
    b.rerender()

    expect(b.view.getByTestId('view-chat')).toBeTruthy()
    expect(b.view.queryByTestId('view-new-view')).toBeNull()
    expect(b.view.getByRole('tab', { name: 'Chat' }).getAttribute('aria-selected')).toBe('true')
    expect(b.view.getByRole('tab', { name: 'New view' }).getAttribute('aria-selected')).toBe('false')
  })

  it('rolls the pending workspace label back when switching fails', async () => {
    const selectWorkspace = vi.fn(async () => { throw new Error('connect failed') })
    const b = mount(
      conversationSnapshot({ composerPhase: 'blank', blank: true }),
      [
        { ...workspace('one'), sessionIds: [SID] },
        { ...workspace('second'), title: 'Selected Folder' },
      ],
      selectWorkspace,
    )
    fireEvent.click(b.view.getByRole('button', { name: '选择工作区' }))
    const owner = b.pickerOwner() as { onPick(id: WorkspaceId): void }
    await act(async () => { owner.onPick(wid('second')); await Promise.resolve() })
    expect(selectWorkspace).toHaveBeenCalledWith(wid('second'))
    expect(b.view.queryByText('Selected Folder')).toBeNull()
    expect(b.view.getByText('one')).toBeTruthy()
  })

  it('blank session keeps the interactive picker chip (workspace switchable until the first message)', () => {
    const b = mount(conversationSnapshot({ composerPhase: 'blank', blank: true }))
    const chip = b.view.getByRole('button', { name: '选择工作区' })
    expect((chip as HTMLButtonElement).disabled).toBe(false)
    expect(b.slotCalls).toContain('conversation.hero.workspace')
    // The agent-preset chip sits in the same row, for the same reason: both
    // choices are only open before the first message.
    expect(b.slotCalls).toContain('conversation.hero.agentPreset')
  })

  it('prompt failure renders the promptError strip (ordinary failure, no transaction UI)', () => {
    const b = mount(conversationSnapshot({
      promptError: { op: 'send', error: { code: 'offline', message: 'Message send failed' } as never },
    }))
    expect(b.view.getByRole('alert').textContent).toContain('Message send failed (offline)')
    expect(b.view.queryByRole('button', { name: 'Retry' })).toBeNull()
  })
})

describe('Contextual focus chrome', () => {
  it('collapses after the first sent bubble in an existing conversation, not during typing or newlines', async () => {
    const b = mount(conversationSnapshot(), undefined, undefined, { holdSubmit: true })
    const textarea = b.view.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'Escribiendo en Phoenix' } })
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true })
    expect(b.focusSidebar).toHaveBeenLastCalledWith(false)
    fireEvent.keyDown(textarea, { key: 'Enter' })
    await act(async () => { await Promise.resolve() })
    const scroll = b.view.container.querySelector('[data-conversation-scroll]')
    if (scroll === null) throw new Error('conversation scroll surface is required')
    const flow = document.createElement('div')
    flow.setAttribute('data-chat-flow', '')
    flow.innerHTML = '<div data-pending-steering="true">Sent in existing chat</div>'
    act(() => { scroll.prepend(flow) })
    await act(async () => { await new Promise(resolve => window.setTimeout(resolve, 110)) })
    expect(b.focusSidebar).toHaveBeenLastCalledWith(true)
  })

  it.each(['enter', 'button'] as const)(
    'waits for first-user-bubble paint after %s before collapsing the sidebar', async (method) => {
      vi.useFakeTimers()
      vi.stubGlobal('requestAnimationFrame',
        (callback: FrameRequestCallback) => window.setTimeout(() => { callback(0) }, 16))
      vi.stubGlobal('cancelAnimationFrame', (id: number) => { window.clearTimeout(id) })
      try {
        const b = mount(
          conversationSnapshot({ composerPhase: 'blank', blank: true }),
          undefined, undefined, { summaryBlank: true, holdSubmit: true },
        )
        const textarea = b.view.getByRole('textbox')
        fireEvent.change(textarea, { target: { value: 'Primer mensaje' } })
        expect(b.focusSidebar).toHaveBeenLastCalledWith(false)
        if (method === 'enter') {
          fireEvent.keyDown(textarea, { key: 'Enter' })
        } else {
          fireEvent.click(b.view.getByRole('button', { name: '发送消息' }))
        }
        await act(async () => { await Promise.resolve(); await Promise.resolve() })
        expect(b.focusSidebar).toHaveBeenLastCalledWith(false)
        const scroll = b.view.container.querySelector('[data-conversation-scroll]')
        if (scroll === null) throw new Error('conversation scroll surface is required')
        const flow = document.createElement('div')
        flow.setAttribute('data-chat-flow', '')
        const bubble = document.createElement('div')
        bubble.setAttribute('data-pending-steering', 'true')
        bubble.textContent = 'Primer mensaje'
        // The blank hero remains expanded while admission is pending.
        act(() => { scroll.prepend(flow) })
        await act(async () => { await vi.advanceTimersByTimeAsync(250) })
        expect(b.focusSidebar).toHaveBeenLastCalledWith(false)
        act(() => { flow.append(bubble) })
        await act(async () => { await Promise.resolve() })
        await act(async () => { await vi.advanceTimersByTimeAsync(16) })
        expect(b.focusSidebar).toHaveBeenLastCalledWith(false)
        await act(async () => { await vi.advanceTimersByTimeAsync(71) })
        expect(b.focusSidebar).toHaveBeenLastCalledWith(false)
        await act(async () => { await vi.advanceTimersByTimeAsync(1) })
        expect(b.focusSidebar).toHaveBeenLastCalledWith(true)
      } finally {
        cleanup()
        vi.useRealTimers()
      }
    },
  )

  it('paints the first draft before expanding chrome and cancels stale expansion on clear', async () => {
    let nextFrame: FrameRequestCallback | undefined
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { nextFrame = callback; return 1 })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    try {
      const b = mount(conversationSnapshot())
      const root = b.view.container.querySelector('[data-phase="active"]')
      const textarea = b.view.getByRole('textbox')
      if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('composer textarea is required')
      if (root === null) throw new Error('conversation shell is required')
      fireEvent.change(textarea, { target: { value: 'p' } })
      expect(textarea.value).toBe('p')
      expect(b.view.container.querySelector('[data-input-backdrop]')?.textContent).toContain('p')
      expect(root.getAttribute('data-header-compact')).toBe('true')
      act(() => { nextFrame?.(0) })
      expect(root.getAttribute('data-header-compact')).toBe('true')
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(root.hasAttribute('data-header-compact')).toBe(false)
      fireEvent.change(textarea, { target: { value: '' } })
      fireEvent.change(textarea, { target: { value: 'q' } })
      act(() => { nextFrame?.(0) })
      fireEvent.change(textarea, { target: { value: '' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(root.getAttribute('data-header-compact')).toBe('true')
      expect(textarea.value).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts with a right-side compact header; hover does not cause a width jump, typing expands it', async () => {
    const b = mount(conversationSnapshot())
    const root = b.view.container.querySelector('[data-phase="active"]')
    const header = b.view.container.querySelector('[aria-label="Barra superior de la conversación"]')
    if (root === null || header === null) throw new Error('header is required')
    expect(root.getAttribute('data-header-compact')).toBe('true')
    fireEvent.mouseEnter(header)
    expect(root.getAttribute('data-header-compact')).toBe('true')
    fireEvent.mouseLeave(header)
    const search = b.view.getByRole('button', { name: 'Buscar sesiones' })
    fireEvent.focus(search)
    expect(root.getAttribute('data-header-compact')).toBe('true')
    const textarea = b.view.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'Quiero crear un juego' } })
    expect(root.getAttribute('data-header-compact')).toBe('true')
    await waitFor(() => { expect(root.hasAttribute('data-header-compact')).toBe(false) })
    fireEvent.change(textarea, { target: { value: '' } })
    expect(root.getAttribute('data-header-compact')).toBe('true')
  })

  it('opens the home screen compact, expands on draft, and collapses for a game/visual presentation', async () => {
    const b = mount(
      conversationSnapshot({ composerPhase: 'blank', blank: true }),
      undefined, undefined, { summaryBlank: true },
    )
    const root = b.view.container.querySelector('[data-phase="hero"]')
    const scroll = b.view.container.querySelector('[data-conversation-scroll]')
    if (root === null || scroll === null) throw new Error('hero shell is required')
    expect(root.getAttribute('data-header-compact')).toBe('true')
    expect(b.view.getByRole('button', { name: 'Expandir barra superior' })).toBeTruthy()
    const textarea = b.view.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'Juego con animaciones y sonido' } })
    await waitFor(() => { expect(root.hasAttribute('data-header-compact')).toBe(false) })
    const game = document.createElement('div')
    game.setAttribute('data-universal-artifact', 'game')
    act(() => { scroll.append(game) })
    await waitFor(() => { expect(root.getAttribute('data-header-compact')).toBe('true') })
    act(() => { game.remove() })
    await waitFor(() => { expect(root.hasAttribute('data-header-compact')).toBe(false) })
    fireEvent.change(textarea, { target: { value: '' } })
    expect(root.getAttribute('data-header-compact')).toBe('true')
  })

  it('keeps a manually pinned header expanded after visual focus ends', async () => {
    const b = mount(conversationSnapshot())
    act(() => { b.wiring.actions.setDraft('') })
    const root = b.view.container.querySelector('[data-phase="active"]')
    const scroll = b.view.container.querySelector('[data-conversation-scroll]')
    if (root === null || scroll === null) throw new Error('conversation shell is required')
    expect(root.getAttribute('data-header-compact')).toBe('true')
    const visual = document.createElement('div')
    visual.setAttribute('data-phoenix-visual-qa', 'pass')
    act(() => { scroll.append(visual) })
    await waitFor(() => { expect(b.focusSidebar).toHaveBeenLastCalledWith(true) })
    fireEvent.click(b.view.getByRole('button', { name: 'Expandir barra superior' }))
    expect(root.hasAttribute('data-header-compact')).toBe(false)
    expect(b.view.getByRole('button', { name: 'Activar colapso automático' }).getAttribute('aria-pressed')).toBe('true')
    act(() => { visual.remove() })
    await waitFor(() => { expect(b.focusSidebar).toHaveBeenLastCalledWith(false) })
    expect(root.hasAttribute('data-header-compact')).toBe(false)
    fireEvent.click(b.view.getByRole('button', { name: 'Activar colapso automático' }))
    expect(root.getAttribute('data-header-compact')).toBe('true')
  })

  it('keeps browser focus without locking the header expanded', async () => {
    const b = mount(conversationSnapshot())
    act(() => { b.wiring.actions.setDraft('') })
    const root = b.view.container.querySelector('[data-phase="active"]')
    const scroll = b.view.container.querySelector('[data-conversation-scroll]')
    if (root === null || scroll === null) throw new Error('conversation shell is required')
    const browser = document.createElement('span')
    browser.hidden = true
    browser.setAttribute('data-mini-browser-focus', 'true')
    act(() => { scroll.append(browser) })
    await waitFor(() => { expect(b.focusSidebar).toHaveBeenLastCalledWith(true) })
    expect(root.getAttribute('data-header-compact')).toBe('true')
    act(() => { browser.remove() })
    await waitFor(() => { expect(b.focusSidebar).toHaveBeenLastCalledWith(false) })
    expect(root.getAttribute('data-header-compact')).toBe('true')
  })
})
