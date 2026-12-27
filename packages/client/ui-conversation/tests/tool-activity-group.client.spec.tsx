// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ConversationNode, ConversationSnapshot, RunningToolCall, SessionId, SessionListState,
  ToolResultNode, WorkspaceListState,
} from '@phoenix-ai/dsh-client-runtime/client'
import { AttachmentId } from '@phoenix-ai/dsh-attachment'
import { bindSnapshotSelector } from '@phoenix-ai/dsh-client-test-runtime'
import { createSnapshotStore, EMPTY_CONVERSATION_VIEWS } from '@phoenix-ai/dsh-client-runtime/client'
import type { ChatNodeOwnerProps, ChatViewSlotProps, RenderMessageImages } from '../src/client/contract/slots.ts'
import type { InputState } from '../src/client/input/contract.ts'
import { createChatStore } from '../src/client/stores.ts'
import { ChatView } from '../src/client/chat/ChatView.tsx'
import { activeVideoMascotPhase, buildFlow, GeneratedAudio, GeneratedVideo, VideoPendingReviewRow, VideoTiming, videoTimingElapsedMs } from '../src/client/chat/ToolActivityFlow.tsx'
import { LivingMascot, type FinixMediaPhase } from '../src/client/chat/LivingMascot.tsx'
import { chatSnapshotFixture } from './chat-snapshot-fixture.client.ts'

vi.mock('../src/client/chat/MiniBrowser.tsx', async importOriginal => ({
  ...await importOriginal<typeof import('../src/client/chat/MiniBrowser.tsx')>(),
  MiniBrowser: ({ onClose, onPageChange, onSecureLoginRequest }: {
    onClose: () => void
    onPageChange: (page: { title: string; url: string }) => void
    onSecureLoginRequest: (target: import('../src/client/chat/MiniBrowser.tsx').SecureLoginTarget) => void
  }) => <section aria-label="Navegador de Kira">
    <button type="button" onClick={() => { onPageChange({ title: 'Página de prueba', url: 'https://example.org/' }) }}>Mostrar página</button>
    <button type="button" onClick={() => {
      onPageChange({ title: 'Video de prueba', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' })
    }}>Mostrar video de prueba</button>
    <iframe title="Reproductor de prueba" src="about:blank" />
    <button type="button" onClick={onClose}>Cerrar navegador</button>
    <button type="button" onClick={() => {
      onSecureLoginRequest({
        origin: 'https://example.org', tabId: 'test-tab', automatic: false, saved: false, formObserved: true,
        fields: [
          { key: 'account', role: 'account', label: 'Usuario del sitio', placeholder: '', inputType: 'text', required: true },
          { key: 'secret', role: 'secret', label: 'Contraseña del sitio', placeholder: '', inputType: 'password', required: true },
        ],
      })
    }}>Solicitar acceso de prueba</button>
  </section>,
}))

const SID = 'tool-activity' as SessionId

function snapshot(
  nodes: readonly ConversationNode[],
  runningCalls: readonly RunningToolCall[] = [],
): ConversationSnapshot {
  const base: ConversationSnapshot = {
    sessionId: SID,
    views: EMPTY_CONVERSATION_VIEWS,
    chat: chatSnapshotFixture(),
    nodes: [...nodes],
    turnTimings: new Map(),
    turnEnds: new Map(),
    partial: null,
    runningCalls: [...runningCalls],
    pending: [],
    queue: [],
    running: runningCalls.length > 0,
    composerPhase: 'active',
    removed: false,
    openState: 'open',
    openError: null,
    hasMore: false,
    loadingOlder: false,
    promptError: null,
    blank: false,
    subagent: null,
    lastAgentError: null,
  }
  return { ...base, chat: chatSnapshotFixture(base) }
}

function context(seq: number, label: string): ConversationNode {
  return {
    kind: 'context',
    seq,
    time: seq * 1_000,
    content: [{ type: 'text', text: label }],
    source: null,
    provenance: { role: 'inject', label },
    form: null,
  }
}

function user(seq: number, text: string): ConversationNode {
  return {
    kind: 'user',
    seq,
    time: seq * 1_000,
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }
}

function assistantWithReasoning(seq: number, visible = true): ConversationNode {
  return {
    kind: 'assistant',
    seq,
    time: seq * 1_000,
    turn: 1,
    step: 1,
    blocks: [
      { kind: 'reasoning', text: 'inspect the runtime first' },
      ...(visible ? [{ kind: 'text' as const, text: 'Visible answer' }] : []),
    ],
  }
}

function runningTool(callId = 'search-1'): RunningToolCall {
  return {
    callId,
    name: 'web_search',
    argsRaw: '{"query":"cognitiveRuntime"}',
    turn: 1,
    step: 1,
    time: 1_000,
    callView: null,
    subCalls: [],
  }
}

function settledTool(callId = 'search-1'): ToolResultNode {
  return {
    kind: 'tool-result',
    seq: 2,
    time: 2_000,
    callId,
    call: { name: 'web_search', argsRaw: '{"query":"cognitiveRuntime"}' },
    callTime: 1_000,
    content: [],
    isError: false,
    callView: null,
    resultView: null,
    subCalls: [],
  }
}

const generatedAttachment = {
  attachmentId: AttachmentId(`sha256:${'b'.repeat(64)}`),
  mediaType: 'image/png' as const,
  bytes: 4,
  width: 640,
  height: 360,
  name: 'generated.png',
}

function generatedImageTool(): ToolResultNode {
  return {
    ...settledTool('image-1'),
    call: { name: 'image_generation', argsRaw: '{"prompt":"a photorealistic moon"}' },
    content: [{ type: 'image', attachment: generatedAttachment }],
  }
}

function nestedChromeTool(): ToolResultNode {
  return {
    ...settledTool('code-1'),
    call: { name: 'Code', argsRaw: '{}' },
    subCalls: [{
      ...settledTool('chrome-1'),
      call: { name: 'mcp__chrome__complete_form', argsRaw: '{}' },
    }],
  }
}
function emptySessions() {
  return bindSnapshotSelector(createSnapshotStore<SessionListState>({
    ids: [], byId: {}, current: undefined, phase: 'ready', subagentsByParent: {}, jobsBySession: {}, currentAddress: undefined,
  }))
}

function emptyWorkspaces() {
  return bindSnapshotSelector(createSnapshotStore<WorkspaceListState>({
    items: [], archivedSessionIds: [], state: 'idle', phase: 'ready', error: null,
    baselinesReady: true, recentWorkspaceId: undefined,
  }))
}

function renderChat(
  nodes: readonly ConversationNode[],
  runningCalls: readonly RunningToolCall[] = [],
  renderMessageImages: RenderMessageImages = () => null,
) {
  const source = createSnapshotStore(snapshot(nodes, runningCalls))
  const input = createSnapshotStore<InputState>({
    draft: '', imageIds: [], draftRev: 0, phase: 'plain', occurrences: [], queue: [],
  })
  const chat = createChatStore().create()
  const t = ((key: string, values?: { count?: number; action?: string }) => {
    if (key === 'context.tools') return 'Tools'
    if (key === 'activity.latest') return `${values?.count} operations recorded · latest: ${values?.action}`
    if (key === 'activity.latestOne') return `1 operation recorded · latest: ${values?.action}`
    if (key === 'activity.searching') return 'search'
    if (key === 'activity.executing') return 'command execution'
    if (key === 'activity.failed') return 'reported an error'
    return key
  }) as ChatViewSlotProps['t']
  const renderSlot = ((key: string, owner: object, opts?: { fallback?: React.ReactNode }) => {
    if (key === 'conversation.message.images') return renderMessageImages(owner as never)
    if (key !== 'conversation.chat.node') return opts?.fallback ?? null
    const node = (owner as ChatNodeOwnerProps & { node: { kind: string } }).node
    return <div data-testid={`node-${node.kind}`}>{node.kind}</div>
  }) as unknown as ChatViewSlotProps['renderSlot']
  const inputActions = {
    setDraft: vi.fn(), addImages: () => true, removeImage: () => {}, pruneImages: () => {}, submit: vi.fn(),
  }
  const props = {
    sessionId: SID,
    useSession: bindSnapshotSelector(source),
    useSessions: emptySessions(),
    useWorkspaces: emptyWorkspaces(),
    useProjection: (() => undefined),
    useInput: bindSnapshotSelector(input),
    inputActions,
    useStore: bindSnapshotSelector(chat),
    actions: chat.actions,
    renderSlot,
    SessionProvider: (({ children }: { children: (id: SessionId) => React.ReactNode }) => <>{children(SID)}</>),
    openDetails: () => {},
    openFile: async () => {},
    loadOlder: () => {},
    loadImage: async () => { throw new Error('unused') },
    inspectCall: () => {},
    chatScroll: { save: () => {}, read: () => null },
    forkAt: () => {},
    fileMentions: () => undefined,
    t,
  } as unknown as ChatViewSlotProps
  return { ...render(<ChatView {...props} />), source, inputActions }
}

function expectBefore(first: HTMLElement, second: HTMLElement): void {
  expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
}

afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

describe('trading and sports isolation', () => {
  const dashboard={
    mode:'paper',phase:'running',enabled:true,
    settings:{ symbols:['BTCUSDT'],interval:'15m',pollMs:60_000 },
    account:{ equityUsdt:13,cashUsdt:13,totalPnlUsdt:0,totalReturnPct:0,
      maxDrawdownPct:0,tradeCount:0,positions:[] },
    signals:[],recentTrades:[],lastDecision:'hold',rationale:'No entry',
  }
  const nestedBinance=():ToolResultNode=>({
    ...settledTool('sports-code'),
    seq:3,time:3000,
    call:{ name:'Code',argsRaw:'{}' },
    subCalls:[{ ...settledTool('binance-paper'),call:{ name:'binance_paper_dashboard',argsRaw:'{}' },
      content:[{ type:'text',text:JSON.stringify({ uiBlock:{
        component:'trading_dashboard',version:1,props:dashboard } }) }] }],
  })
  it('does not insert Binance PAPER card from incidental sports research',()=>{
    renderChat([user(1,'Investiga cuotas de la NBA y predice el ganador'),nestedBinance()])
    expect(screen.queryByRole('region',{ name:'Visor de trading Binance PAPER' })).toBeNull()
    expect(screen.queryByText('PHOENIX / TRADING INTELLIGENCE')).toBeNull()
  })
  it('retains the dashboard for a specifically requested Binance PAPER session',()=>{
    renderChat([user(1,'Muestra el panel de trading Binance PAPER'),nestedBinance()])
    expect(screen.getByRole('region',{ name:'Visor de trading Binance PAPER' })).toBeTruthy()
  })
})

describe('chat tool activity grouping', () => {
  it('splits only for a visible browser and restores replies when it closes during a turn', () => {
    const { container } = renderChat(
      [user(1, 'Abre una página en Chrome'), nestedChromeTool(), assistantWithReasoning(3)],
      [runningTool()],
    )

    expect(screen.getByRole('region', { name: 'Navegador de Kira' })).toBeTruthy()
    expect(container.querySelector('[data-browser-workspace]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar página' }))
    const dock = container.querySelector('[data-browser-workspace]')
    expect(dock?.contains(screen.getByTestId('node-assistant-step'))).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar navegador' }))
    expect(container.querySelector('[data-browser-workspace]')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Navegador de Kira' })).toBeNull()
    expect(screen.getByTestId('node-assistant-step')).toBeTruthy()
  })

  it('places the secure Ask in the chat flow outside the temporary browser split', () => {
    const { container } = renderChat(
      [user(1, 'Abre una página en Chrome'), nestedChromeTool(), assistantWithReasoning(3)],
      [runningTool()],
    )

    fireEvent.click(screen.getByRole('button', { name: 'Mostrar página' }))
    fireEvent.click(screen.getByRole('button', { name: 'Solicitar acceso de prueba' }))
    const input = screen.getByLabelText('Contraseña del sitio')
    expect(input.getAttribute('type')).toBe('password')
    expect(input.closest('[data-chat-flow]')).not.toBeNull()
    expect(container.querySelector('[data-browser-workspace]')?.contains(input)).toBe(false)
  })

  it('keeps the video iframe mounted after the browser turn and closes only the temporary split', () => {
    const browserNodes = [
      user(1, 'Reproduce este video de YouTube'),
      nestedChromeTool(),
      assistantWithReasoning(3),
    ]
    const { container, source } = renderChat(browserNodes, [runningTool()])
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar video de prueba' }))
    const player = screen.getByTitle('Reproductor de prueba')
    expect(container.querySelector('[data-browser-workspace]')?.contains(player)).toBe(true)

    act(() => { source.set(snapshot(browserNodes)) })
    expect(container.querySelector('[data-browser-workspace]')).toBeNull()
    expect(screen.getByTitle('Reproductor de prueba')).toBe(player)

    act(() => { source.set(snapshot([...browserNodes, user(4, 'Gracias')], [runningTool()])) })
    expect(screen.getByTitle('Reproductor de prueba')).toBe(player)

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar navegador' }))
    expect(screen.queryByTitle('Reproductor de prueba')).toBeNull()
  })

  it('collapses consecutive context activity behind one Tools disclosure', () => {
    renderChat([context(1, 'system'), context(2, 'skill-catalog')])

    const disclosure = screen.getByRole('button', { name: 'Tools' })
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByTestId('node-context')).toBeNull()

    fireEvent.click(disclosure)
    expect(disclosure.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByTestId('node-context')).toHaveLength(2)

    fireEvent.click(disclosure)
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByTestId('node-context')).toBeNull()
  })

  it('labels assistant reasoning as analysis while leaving visible assistant prose outside', () => {
    const { container } = renderChat([assistantWithReasoning(1)])

    const disclosure = screen.getByRole('button', { name: 'context.analysis' })
    const assistant = screen.getByTestId('node-assistant-step')
    expect(assistant).toBeTruthy()
    expectBefore(assistant, disclosure)
    expect(screen.queryByText('reasoning.title')).toBeNull()

    fireEvent.click(disclosure)
    expect(screen.getByText('reasoning.title')).toBeTruthy()
    expect(container.querySelector('[data-variant="think"][data-state="ok"]')).not.toBeNull()
    expect(screen.queryByText('inspect the runtime first')).toBeNull()
  })

  it('keeps a reasoning-only assistant inside the analysis disclosure', () => {
    renderChat([assistantWithReasoning(1, false)])

    const disclosure = screen.getByRole('button', { name: 'context.analysis' })
    expect(screen.queryByTestId('node-assistant-step')).toBeNull()
    fireEvent.click(disclosure)
    expect(screen.getByText('reasoning.title')).toBeTruthy()
  })

  it('starts a new Tools disclosure after an ordinary user message', () => {
    renderChat([context(1, 'before'), user(2, 'hello'), context(3, 'after')])

    expect(screen.getAllByRole('button', { name: 'Tools' })).toHaveLength(2)
    expect(screen.getByTestId('node-user')).toBeTruthy()
  })

  it('shows one human status line before a live tool and keeps technical identity in the tooltip', () => {
    renderChat([context(1, 'system')], [runningTool()])

    const status = screen.getByRole('status')
    expect(status.dataset.phase).toBe('running-tools')
    expect(status.dataset.activity).toBe('searching')
    expect(status.textContent).toContain('status.searching')
    expect(status.textContent).not.toContain('web_search')
    expect(status.title).toContain('web_search')
    const live = screen.getByTestId('live-tool-activity')
    expectBefore(status, live)
    expect(live.querySelector('[data-testid="node-tool-call"]')).toBeTruthy()
    const disclosure = screen.getByRole('button', { name: 'Tools' })
    expectBefore(live, disclosure)
    expect(disclosure.querySelector('svg[data-tool-activity-chevron]')).toBeTruthy()

    fireEvent.click(disclosure)
    expect(screen.getAllByTestId('node-tool-call')).toHaveLength(1)
    expect(screen.getByTestId('node-context')).toBeTruthy()
  })

  it.each([
    ['local_video_generation', 'status.generatingVideo'],
    ['local_video_status', 'status.checkingVideo'],
  ])('uses a localized status for %s', (name, statusKey) => {
    renderChat([context(1, 'system')], [{ ...runningTool(), name }])
    expect(screen.getByRole('status').textContent).toContain(statusKey)
  })

  it('shows a progress canvas only when a real image generator is running', () => {
    renderChat([context(1, 'system')], [{ ...runningTool(), name: 'image_gen.text2im' }])

    const status = screen.getByRole('status')
    expect(status.dataset.activity).toBe('generating-image')
    expect(status.getAttribute('data-chat-flow-kind')).toBe('image-generation-progress')
    expect(status.textContent).toContain('status.generatingImage')
    expect(status.textContent).toContain('image.progressUnknown')
    expect(status.textContent).not.toContain('text2im')
    const progress = screen.getByRole('progressbar')
    expect(progress.getAttribute('aria-valuenow')).toBeNull()
    expect(progress.getAttribute('aria-valuetext')).toBe('image.progressInFlight')
    expect(screen.getByTestId('live-tool-activity')).toBeTruthy()
  })

  it('moves a finished tool out of the live row and into Tools history', () => {
    renderChat([context(1, 'system'), settledTool()])

    expect(screen.queryByTestId('live-tool-activity')).toBeNull()
    expect(screen.queryByTestId('node-tool-call')).toBeNull()

    const disclosure = screen.getByRole('button', { name: 'Tools' })
    fireEvent.click(disclosure)
    expect(screen.getByTestId('node-tool-call')).toBeTruthy()
  })

  it('exposes observed completed-tool milestones without expanding private history', () => {
    renderChat([context(1, 'system'), settledTool('first-search'), {
      ...settledTool('then-shell'),
      seq: 3,
      time: 3_000,
      call: { name: 'bash', argsRaw: '{"command":"private"}' },
    }])

    const receipt = screen.getByTestId('tool-activity-receipt')
    expect(receipt.textContent).toBe('2 operations recorded · latest: command execution')
    expect(receipt.textContent).not.toContain('private')
    expect(screen.queryByTestId('node-tool-call')).toBeNull()
    expect(screen.getByRole('button', { name: 'Tools' }).getAttribute('aria-expanded')).toBe('false')
  })

  it.each([
    ['browser_open', 'activity.browsing'],
    ['read_file', 'activity.reading'],
    ['update_file', 'activity.writing'],
    ['vitest', 'activity.verifying'],
    ['image_generation', 'activity.generatingImage'],
  ])('classifies a completed %s call from tool identity alone', (name, label) => {
    renderChat([context(1, 'system'), {
      ...settledTool(),
      call: { name, argsRaw: '{"secret":"never display"}' },
    }])

    const receipt = screen.getByTestId('tool-activity-receipt')
    expect(receipt.textContent).toContain(label)
    expect(receipt.textContent).not.toContain('secret')
  })

  it('keeps a settled tool without call metadata safe and generic', () => {
    renderChat([context(1, 'system'), { ...settledTool(), call: null }])
    const receipt = screen.getByTestId('tool-activity-receipt')
    expect(receipt.textContent).toContain('activity.other')
    expect(screen.queryByTestId('node-tool-call')).toBeNull()
  })

  it('keeps an ambiguous result visible after a subsequent successful read', () => {
    renderChat([{ ...settledTool('send'), isError: true, error: { name: 'Error', code: 'TOOL_OUTCOME_UNKNOWN' } },
      { ...settledTool('read'), seq: 3, time: 3000 }])
    expect(screen.getByTestId('tool-activity-receipt').textContent).toContain('activity.priorUnknown')
  })

  it('reports acceptance only for a structured Gmail receipt and keeps the identifier private', () => {
    renderChat([{ ...settledTool(), call: { name: 'gmail_send', argsRaw: '{}' },
      content: [{ type: 'text', text: JSON.stringify({ ok: true, status: 200, truncated: false, data: { id: 'secret' } }) }] }])
    const text = screen.getByTestId('tool-activity-receipt').textContent
    expect(text).toContain('activity.mailAccepted')
    expect(text).not.toContain('secret')
  })

  it('reports a failed observed tool without implying successful task completion', () => {
    renderChat([context(1, 'system'), { ...settledTool(), isError: true }])
    expect(screen.getByTestId('tool-activity-receipt').textContent)
      .toBe('1 operation recorded · latest: search · reported an error')
  })

  it('shows a compact clickable connector receipt from the tool identity alone', () => {
    renderChat([context(1,'system'),{ ...settledTool(),call:{ name:'mcp__magnific__show_creations',argsRaw:'{"secret":"private"}' } }])
    const disclosure=screen.getByRole('button',{ name:'Tools' })
    const receipt=screen.getByTestId('tool-activity-receipt')
    expect(disclosure.contains(receipt)).toBe(true)
    expect(receipt.textContent).toBe('Magnific · show creations')
    expect(receipt.textContent).not.toContain('private')
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(disclosure)
    expect(screen.getByTestId('node-tool-call')).toBeTruthy()
  })

  it('does not manufacture a completed milestone from context or a running tool', () => {
    renderChat([context(1, 'system')], [runningTool()])
    expect(screen.queryByTestId('tool-activity-receipt')).toBeNull()
  })

  it('automatically shows a game next to settled Kira prose when the model omits generative-ui',()=>{
    const card={ component:'sports_game_card',version:1,props:{
      title:'Rays @ Brewers',when:'8:00 p. m. Santo Domingo',venue:'Estadio confirmado',
      home:{ label:'Brewers' },away:{ label:'Rays' },source:'ESPN Site API',
    } }
    const tool={ ...settledTool('sports-1'),seq:3,time:3000,
      call:{ name:'sports_chat_games',argsRaw:'{"sport":"baseball","league":"mlb"}' },
      content:[{ type:'text' as const,text:JSON.stringify({ uiBlocks:[card] }) }] }
    renderChat([user(1,'Kira, muestra los juegos de hoy'),tool,assistantWithReasoning(4)])
    const sports=screen.getByRole('region',{ name:'Panel deportivo de Kira' })
    expect(sports.getAttribute('data-chat-flow-kind')).toBe('sports-evidence')
    expect(sports.querySelector('[data-generative-ui="sports_game_card"]')).toBeTruthy()
    expect(sports.textContent).toContain('Rays @ Brewers')
    expect(screen.getAllByRole('button',{ name:'Tools' })).toHaveLength(1)
  })
  it.each([5,6])('shows the actual %i-leg researched ticket even when Kira only says it is in a card',(count)=>{
    const ticket={ component:'sports_ticket_card',version:1,props:{
      title:'PHOENIX · Ticket deportivo',source:'ESPN Site API',
      requestedLegs:count,combinedOdds:'No disponible',
      legs:Array.from({ length:count },(_,i)=>({
        event:`Visitante ${i} vs Local ${i}`,selection:`Local ${i}`,
        bookmaker:'Sin casa confirmada',price:'Por verificar',
        homeTeam:`Local ${i}`,awayTeam:`Visitante ${i}`,
        homeLogo:`https://a.espncdn.com/home${i}.png`,
        rationale:`Tres enfrentamientos históricos distintos verificados ${i}`,
      })),
      note:'No hay cuotas reales verificadas ni garantías de resultados.',
    } }
    const node={ ...settledTool(`ticket-auto-${count}`),seq:3,time:3000,
      call:{ name:'sports_chat_ticket_research_auto',argsRaw:JSON.stringify({ count }) },
      content:[{ type:'text' as const,text:JSON.stringify({ uiBlock:ticket }) }] }
    const gameCards=Array.from({ length:13 },(_,i)=>({ component:'sports_game_card',version:1,props:{
      title:`Cruce ${i}`,when:'8:00 p. m.',home:{ label:`Local ${i}` },
      away:{ label:`Visitante ${i}` },source:'ESPN Site API',
    } }))
    const lookup={ ...settledTool(`ticket-follow-up-${count}`),seq:4,time:4000,
      call:{ name:'sports_chat_games',argsRaw:'{}' },
      content:[{ type:'text' as const,text:JSON.stringify({ uiBlocks:gameCards }) }] }
    const nodes:ConversationNode[]=[user(1,`Dame un ticket de ${count} pronósticos`),node,lookup]
    if(count===5)nodes.push(assistantWithReasoning(5))
    renderChat(nodes)
    const sports=screen.getByRole('region',{ name:'Panel deportivo de Kira' })
    expect(sports.querySelector('[data-generative-ui="sports_ticket_card"]')).toBeTruthy()
    expect(sports.textContent).toContain(`${count} / ${count}`)
    expect(sports.textContent).toContain(`Visitante ${count - 1}`)
    expect(sports.querySelectorAll('[data-generative-ui="sports_ticket_card"] article')).toHaveLength(count)
    expect(sports.querySelectorAll('img').length).toBeGreaterThanOrEqual(count)
    expect(screen.getAllByText('Ver fundamento')).toHaveLength(count)
    expect(screen.getByRole('button',{ name:'Tools' }).getAttribute('aria-expanded')).toBe('false')
  })
  it('keeps only the final investigated matchup card after exploring two candidates',()=>{
    const card=(title:string)=>({ component:'sports_espn_dashboard',version:1,props:{
      view:'event',title,subtitle:'NHL · Investigación',source:'ESPN',
      checkedAt:'2026-11-02T16:01:00Z',note:'Datos verificados',
      sections:[{ heading:'Forma reciente',kind:'metrics',items:[{ label:'Local',value:'5V · 5D' }] }],
    } })
    const first={ ...settledTool('research-1'),seq:2,time:2000,
      call:{ name:'sports_chat_matchup_factors',argsRaw:'{}' },
      content:[{ type:'text' as const,text:JSON.stringify({ uiBlock:card('Candidato NBA') }) }] }
    const second={ ...settledTool('research-2'),seq:4,time:4000,
      call:{ name:'sports_chat_predict',argsRaw:'{}' },
      content:[{ type:'text' as const,text:JSON.stringify({ uiBlock:card('Final NHL') }) }] }
    renderChat([user(1,'Investiga y dame una sola ficha deportiva final'),
      first,assistantWithReasoning(3),second,assistantWithReasoning(5)])
    const panel=screen.getByRole('region',{ name:'Panel deportivo de Kira' })
    expect(panel.textContent).toContain('Final NHL')
    expect(panel.textContent).not.toContain('Candidato NBA')
  })
  it('does not replace a requested research ticket with automatic NO BET when bookmaker prices are missing',()=>{
    const tool={ ...settledTool('odds-1'),seq:3,time:3000,
      call:{ name:'sports_chat_odds',argsRaw:'{"sportKey":"baseball_mlb"}' },
      content:[{ type:'text' as const,text:JSON.stringify({ total:0,outcomes:[] }) }] }
    renderChat([user(1,'Kira, arma un ticket con cuotas reales'),tool,assistantWithReasoning(4)])
    expect(screen.queryByRole('region',{ name:'Panel deportivo de Kira' })).toBeNull()
  })
  it('shows research ticket following an empty odds lookup in the regular chat flow',()=>{
    const odds={ ...settledTool('odds-1'),seq:2,time:2000,
      call:{ name:'sports_chat_odds',argsRaw:'{"sportKey":"soccer_mexico_ligamx"}' },
      content:[{ type:'text' as const,text:JSON.stringify({ total:0,outcomes:[] }) }] }
    const ticket={ component:'sports_ticket_card',version:1,props:{
      title:'PHOENIX · Ticket de pronósticos',source:'ESPN Site API',combinedOdds:'No disponible',
      legs:[{ event:'Puebla vs Atlas',selection:'Atlas',price:'Por verificar',bookmaker:'Sin casa confirmada',
        sport:'Fútbol',league:'Liga MX',market:'1X2 · Pronóstico',rationale:'Hipótesis basada en análisis' }],
      note:'SIN APUESTA REAL. No son cuotas de una casa verificada.',
    } }
    const researched={ ...settledTool('ticket-1'),seq:3,time:3000,
      call:{ name:'sports_chat_ticket_research',argsRaw:'{}' },
      content:[{ type:'text' as const,text:JSON.stringify({ uiBlock:ticket }) }] }
    renderChat([user(1,'Kira, arma ticket de soccer'),odds,researched,assistantWithReasoning(4)])
    const sports=screen.getByRole('region',{ name:'Panel deportivo de Kira' })
    expect(sports.querySelector('[data-generative-ui="sports_ticket_card"]')).toBeTruthy()
    expect(sports.textContent).toContain('Puebla vs Atlas')
    expect(sports.textContent).not.toContain('NO BET')
  })

  it.each(['sports_chat_mlb_investigate','sports_chat_soccer_investigate',
    'sports_chat_nba_intelligence','sports_chat_wnba_intelligence',
    'sports_chat_nhl_investigate','sports_chat_nfl_investigate',
    'sports_chat_tennis_investigate','sports_chat_ncaa_investigate'])
  ('keeps %s rich UI visible outside collapsed Tools when Kira says the card is live',(name)=>{
    const uiBlock={ component:'sports_espn_dashboard',version:1,props:{
      view:'event',title:'EN VIVO · Encuentro comprobado',
      subtitle:'ESPN · ficha de investigación',source:'ESPN Site',
      checkedAt:'2026-11-02T19:00:00Z',
      note:'Evidencias observadas; cuotas y resultados se verifican por separado.',
      sections:Array.from({ length:10 },(_,i)=>({
        heading:`Área de investigación ${i + 1}`,kind:'list',
        items:[{ label:`Dato de la fuente ${i}`,value:`Verificado ${i}` }] })),
    } }
    const toolNode={ ...settledTool('sports-card-'+name),seq:3,time:3000,
      call:{ name,argsRaw:'{}' },
      content:[{ type:'text' as const,text:JSON.stringify({ uiBlock }) }] }
    const assistant={ ...assistantWithReasoning(4),
      blocks:[{ kind:'text' as const,
        text:'Te dejé la tarjeta en vivo en el chat; ESPN la irá actualizando.' }] }
    renderChat([user(1,'Kira, muéstrame la tarjeta deportiva en vivo'),toolNode,assistant])
    const panel=screen.getByRole('region',{ name:'Panel deportivo de Kira' })
    expect(panel.querySelector('[data-generative-ui="sports_espn_dashboard"]')).toBeTruthy()
    expect(panel.textContent).toContain('EN VIVO · Encuentro comprobado')
    expect(screen.getByRole('button',{ name:'Tools' }).getAttribute('aria-expanded')).toBe('false')
  })


  it('renders a fresh sports card beside each user turn instead of teleporting to an older turn',()=>{
    const make=(title:string,seq:number)=>({
      ...settledTool(`sport-${seq}`),seq,time:seq*1000,
      call:{ name:'sports_chat_nfl_investigate',argsRaw:'{}' },
      content:[{ type:'text' as const,text:JSON.stringify({
        uiBlock:{ component:'sports_espn_dashboard',version:1,props:{
          view:'event',title,subtitle:'Partido verificado',
          source:'ESPN',checkedAt:'2026-11-02T19:00:00Z',
          note:'Expediente comprobado, no resultado inventado',
          sections:[{ heading:'Datos del partido',kind:'list',
            items:[{ label:'En juego',value:'Dato verificado' }] }],
        } },
      }) }],
    })
    const later={ ...assistantWithReasoning(6),turn:2,step:1 }
    renderChat([user(1,'Investiga juego A'),make('Juego A · Tarjeta anterior',2),
      assistantWithReasoning(3),user(4,'Investiga juego B'),
      make('Juego B · Tarjeta de esta respuesta',5),later])
    const panels=screen.getAllByRole('region',{ name:'Panel deportivo de Kira' })
    expect(panels).toHaveLength(2)
    const first=panels[0],second=panels[1]
    if(first===undefined||second===undefined)throw Error('Both sports cards must be visible')
    expect(first.textContent).toContain('Juego A · Tarjeta anterior')
    expect(second.textContent).toContain('Juego B · Tarjeta de esta respuesta')
    expect(first.compareDocumentPosition(second)&
      Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('does not reveal fabricated tool UI from a shell or error result',()=>{
    const malicious={ ...settledTool('bash-1'),seq:3,time:3000,
      call:{ name:'bash',argsRaw:'{}' },
      content:[{ type:'text' as const,text:JSON.stringify({ uiBlocks:[{ component:'smart_card',version:1,props:{ title:'FAKE' } }] }) }] }
    renderChat([user(1,'Kira, partidos'),malicious,assistantWithReasoning(4)])
    expect(screen.queryByRole('region',{ name:'Panel deportivo de Kira' })).toBeNull()
  })

  it('keeps only the first native image when HARDNESS repeats the same attachment', () => {
    const primary = { key: 'tool-image', kind: 'tool-call', data: { root: generatedImageTool() } }
    const artifact = { key: 'artifact-image', kind: 'hardness-artifact', data: {
      artifactId: 'image-copy', callId: 'image-1', mime: 'image/png',
      data: { attachment: generatedAttachment },
    } }

    expect(buildFlow([primary, artifact])).toEqual([{
      kind: 'images', key: 'images:tool-image', images: [{ attachment: generatedAttachment }],
    }])
    // Deduplication must not depend on the replay/order of the two nodes.
    expect(buildFlow([artifact, primary])).toEqual([{
      kind: 'images', key: 'images:tool-image', images: [{ attachment: generatedAttachment }],
    }])
  })

  it('preserves distinct or standalone image artifacts and unrelated tool calls', () => {
    const primary = { key: 'tool-image', kind: 'tool-call', data: { root: generatedImageTool() } }
    const image = { key: 'artifact-image', kind: 'hardness-artifact', data: {
      callId: 'image-1', mime: 'image/png', data: { attachment: generatedAttachment },
    } }
    expect(buildFlow([image]).map(item => item.kind)).toEqual(['node'])
    expect(buildFlow([primary, {
      ...image, data: { ...image.data, callId: 'other-call' },
    }]).map(item => item.kind)).toEqual(['images', 'node'])
    expect(buildFlow([primary, {
      ...image, data: { ...image.data,
        data: { attachment: { ...generatedAttachment, attachmentId: AttachmentId(`sha256:${'c'.repeat(64)}`) } },
      },
    }]).map(item => item.kind)).toEqual(['images', 'node'])
  })

  it('renders a generated image result inline without opening Tools', () => {
    const renderMessageImages = vi.fn(() => <div data-testid="generated-image" />)

    renderChat([generatedImageTool()], [], renderMessageImages)

    expect(screen.getByTestId('generated-image')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Tools' })).toBeNull()
    expect(renderMessageImages).toHaveBeenCalledWith(expect.objectContaining({
      images: [{ attachment: generatedAttachment }],
      align: 'start',
    }))
  })
})

it('preserves ORÁCULO labels and submits only an explicit submit action', () => {
  const node: ToolResultNode = {
    ...settledTool('oracle-evidence'),
    call: { name: 'oracle_publish_research', argsRaw: '{}' },
    content: [{ type: 'text', text: JSON.stringify({ uiBlock: {
      component: 'ui_canvas', version: 1, props: {
        title: 'Evidencia sintética',
        children: [
          { type: 'button', label: 'Preparar consulta', prompt: 'Verifica la fuente', action: 'draft' },
          { type: 'button', label: 'Enviar consulta', prompt: 'Compara la fuente', action: 'submit' },
        ],
      },
    } }) }],
  }
  const { inputActions } = renderChat([user(1, 'Abre ORÁCULO'), node])
  expect(screen.getByRole('region', { name: 'ORÁCULO · Investigación y pronóstico científico' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Preparar consulta' }))
  expect(inputActions.setDraft).toHaveBeenCalledWith('Verifica la fuente')
  expect(inputActions.submit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Enviar consulta' }))
  expect(inputActions.setDraft).toHaveBeenLastCalledWith('Compara la fuente')
  expect(inputActions.submit).toHaveBeenCalledOnce()
})

describe('HealthIA transcript cards are independent of model prose',()=>{
  it('displays an explicitly requested patient workspace as an interactive clinical surface',()=>{
    const node={
      ...settledTool('healthia-workspace-1'),
      call:{ name:'health_patient_workspace',argsRaw:'{}' },
      content:[{ type:'text' as const,text:JSON.stringify({
        workspace:'patient_management',patients:[],
      }) }],
    }
    renderChat([user(1,'Abre gestión de pacientes de HealthIA'),node])
    expect(screen.getByText('HealthIA · Pacientes')).toBeTruthy()
    expect(screen.getByRole('region',{ name:'Tarjeta clínica de HealthIA' })).toBeTruthy()
    expect(screen.getByRole('button',{ name:'Preparar registro' })).toBeTruthy()
    // A collapsed technical disclosure does not conceal the native card.
    expect(screen.getByRole('button',{ name:'Tools' }).getAttribute('aria-expanded')).toBe('false')
  })
  it('does not turn background HealthIA activation into a patient management card',()=>{
    renderChat([user(1,'Activa HealthIA para una prueba'),{
      ...settledTool('healthia-activation-1'),
      call:{ name:'healthia_activate',argsRaw:'{}' },
      content:[{ type:'text' as const,text:JSON.stringify({
        active:true,alreadyActive:false,patients:[],
      }) }],
    }])
    expect(screen.queryByText('HealthIA · Pacientes')).toBeNull()
    expect(screen.queryByRole('region',{ name:'Tarjeta clínica de HealthIA' })).toBeNull()
  })

  it('does not manufacture a saved patient card from an unverified assistant claim',()=>{
    renderChat([user(1,'Crear paciente'),{
      ...settledTool('healthia-failed'),
      call:{ name:'health_patient_create',argsRaw:'{}' },
      isError:true,
      content:[{ type:'text',text:JSON.stringify({
        patient:{ id:'patient_7cd697bd-2bcd-4f20-a739-51a71eb95f8b',displayName:'Falso' },
      }) }],
    }])
    expect(screen.queryByText('HealthIA · Perfil creado')).toBeNull()
  })
})

it('shows trusted reference and accepted take while the tool itself is still running', () => {
  const ref={ key:'preview-ref',kind:'media-preview',data:{ previewId:'ref',kind:'reference',ordinal:0,total:2,
    content:{ type:'image',attachment:generatedAttachment } } }
  const take={ key:'preview-take',kind:'media-preview',data:{ previewId:'take',kind:'accepted',ordinal:1,total:2,
    content:{ type:'file',attachment:{ attachmentId:AttachmentId('sha256:'+'d'.repeat(64)),bytes:1024,mediaType:'video/mp4' } } } }
  const assembly={ key:'assembly',kind:'media-preview',data:{ previewId:'assembly',kind:'assembly',ordinal:2,total:2 } }
  const items=buildFlow([ref,take,assembly])
  expect(items.map(item=>item.kind)).toEqual(['images','local-video','media-status'])
  expect(items[0]).toMatchObject({ previewLabel:'Imagen de referencia generada' })
  expect(items[1]).toMatchObject({ preview:{ shot:'1/2',status:'accepted' } })
})

it('upgrades a preliminar shot in place and retains a distinct failed candidate', () => {
  const make=(clipId:string,kind:string,ordinal:number,content:boolean)=>({ key:clipId+kind,kind:'media-preview',
    data:{ previewId:clipId+kind,clipId,kind,ordinal,total:2,...(content?{ content:{ type:'file',
      attachment:{ attachmentId:AttachmentId('sha256:'+clipId.repeat(64)),bytes:1024,mediaType:'video/mp4' } } }:{}) } })
  const first=make('a','candidate',1,true),second=make('b','candidate',2,true)
  const prelim=buildFlow([first,second])
  expect(prelim).toMatchObject([{ preview:{ shot:'1/2',status:'candidate' } },{ preview:{ shot:'2/2',status:'candidate' } }])
  const settled=buildFlow([first,make('a','accepted',1,false),second,make('b','rejected',2,false)])
  expect(settled).toMatchObject([{ key:'preview:a',preview:{ shot:'1/2',status:'accepted' } },
    { key:'preview:b',preview:{ shot:'2/2',status:'rejected' } }])
})

it('keeps the latest measured video phase without replacing the candidate card', () => {
  const progress=(phase:string,phaseAt:number)=>({ key:phase,kind:'media-preview',
    data:{ callId:'native',previewId:phase,kind:'progress',ordinal:1,total:2,
      progress:{ phase,startedAt:1000,phaseAt,scope:'turn' } } })
  const clip={ key:'clip',kind:'media-preview',data:{ callId:'native',previewId:'take',kind:'candidate',ordinal:1,total:2,
    content:{ type:'file',attachment:{ attachmentId:AttachmentId('sha256:'+'d'.repeat(64)),bytes:1024,mediaType:'video/mp4' } } } }
  const items=buildFlow([progress('rendering',2000),clip,progress('review',3000)])
  expect(items.map(item=>item.kind)).toEqual(['local-video','media-timing'])
  expect(items[1]).toMatchObject({ preview:{ progress:{ phase:'review',startedAt:1000,phaseAt:3000 } },live:false })
})

it.each(['success','failure','cancelled'] as const)('stops the video clock on the owning %s timestamp, not QA start', (mode) => {
  const row={ phase:'review' as const,startedAt:10_000,phaseAt:79_000,scope:'turn' as const }
  const phase={ key:'preview',kind:'media-preview',data:{ callId:'niko',previewId:'review',kind:'progress',
    ordinal:2,total:3,progress:row } }
  const sibling={ key:'other',kind:'tool-call',data:{ root:{ ...settledTool('other'),time:99_000 } } }
  const live={ key:'own',kind:'tool-call',data:{ root:runningTool('niko') } }
  const during=buildFlow([live,sibling,phase]).find(item=>item.kind==='media-timing')
  expect(during).toMatchObject({ live:true,terminalAt:undefined })
  expect(videoTimingElapsedMs(row,true,120_000)).toBe(110_000)
  const root={ ...settledTool('niko'),time:310_000,isError:mode!=='success',
    ...(mode==='cancelled'?{ error:{ name:'Interrupted',code:'interrupted' } }:{}) }
  const after=buildFlow([{ ...live,data:{ root } },sibling,phase]).find(item=>item.kind==='media-timing')
  expect(after).toMatchObject({ live:false,terminalAt:310_000,preview:{ progress:{ phase:'review' } } })
  expect(videoTimingElapsedMs(row,false,999_000,after?.terminalAt)).toBe(300_000)
  expect(videoTimingElapsedMs(row,false,999_000)).toBeUndefined()
  expect(videoTimingElapsedMs({ ...row,phase:'done' },false,999_000)).toBe(69_000)
})

it('keeps video phase and numbers in a compact accessible status, with ETA only while rendering', () => {
  const now=Date.now()
  const labelValues:Record<string,string>={ 'video.timing.rendering':'Renderizando toma {shot}',
    'video.timing.review':'Revisando toma {shot}', 'video.timing.lastPhase':'Última fase:',
    'video.timing.elapsed':'Tiempo transcurrido', 'video.timing.eta':'Tiempo aproximado de render restante',
    'video.timing.elapsedShort':'Transcurrido', 'video.timing.remainingShort':'Render restante','video.timing.step':'paso {step}/{steps}' }
  const t=((key:string,value?:{ minutes:number;seconds:string })=>labelValues[key]
    ?? (value?.minutes ? value.minutes+'m '+value.seconds+'s' : value?.seconds+'s')) as ChatViewSlotProps['t']
  const preview={ callId:'niko' as never,previewId:'p',kind:'progress' as const,ordinal:1,total:3,
    progress:{ phase:'rendering' as const,startedAt:now-15_000,phaseAt:now-5000,scope:'turn' as const,
      estimate:{ activeSeconds:30,renderSeconds:90,samples:2 } } }
  const view=render(<VideoTiming preview={preview} live t={t} />)
  expect(screen.getByRole('status').textContent).toBe('Renderizando toma 1/3')
  view.rerender(<VideoTiming preview={{ ...preview,ordinal:2,progress:{ ...preview.progress,step:4,steps:8 } }} live t={t}/>)
  expect(screen.getByRole('status').textContent).toBe('Renderizando toma 2/3 · paso 4/8')
  expect(screen.getByRole('timer',{ name:'Tiempo transcurrido' }).textContent).toBe('Transcurrido15s')
  expect(screen.getByRole('note',{ name:'Tiempo aproximado de render restante' }).textContent).toMatch(/Render restante≈ 1m /u)
  view.rerender(<VideoTiming preview={{ ...preview,progress:{ ...preview.progress,phase:'review' } }}
    live={false} terminalAt={now+60_000} t={t} />)
  expect(screen.getByRole('status').textContent).toBe('Última fase: Revisando toma 1/3')
  expect(screen.queryByRole('note')).toBeNull()
  expect(screen.getByRole('timer').textContent).toBe('Transcurrido1m 15s')
})

it('shows only recovered, evidenced MiniMax adjustments as neutral in the same turn', () => {
  const location=(turn:number)=>({ kind:'turn' as const,turn:{ turn } }) as unknown as
    import('@phoenix-ai/dsh-client-runtime/client').ConversationLocation
  const good={ imagePrompt:'Ana at the railway',videoPrompt:'Watch the train pull away',durationSeconds:6,
    scenes:['Ana looks at the clock. [speaker: Ana]'] }
  const settled=(id:string,turn:number,message:string,params:unknown,tool='local_video_generation')=>({
    key:id,kind:'tool-call',location:location(turn),data:{ root:{ ...settledTool(id),isError:true,
      call:{ name:tool,argsRaw:JSON.stringify(params) },content:[{ type:'text',text:message }] } },
  })
  const successor={ key:'retry',kind:'tool-call',location:location(3),data:{
    root:{ ...runningTool('retry'),time:3000,name:'local_video_generation',argsRaw:JSON.stringify(good) },
  } }
  const progress={ key:'video-phase',kind:'media-preview',data:{ callId:'retry',kind:'progress',
    previewId:'rendering',ordinal:1,total:1,progress:{ phase:'rendering',phaseAt:1000,startedAt:900 } } }
  const action=settled('action',3,'Cada toma necesita una acción literal y distinta.',{ ...good,scenes:[' '] })
  const brief=settled('brief',3,'El guion y la imagen de referencia deben tener entre 3 y 2500 caracteres.',{ ...good,videoPrompt:'' })
  const speaker=settled('speaker',3,'No se pudo localizar el hablante en la referencia grupal. Uncertain.',good)
  const foreign=settled('foreign',2,'No se pudo localizar el hablante en la referencia grupal.',good)
  const unknown=settled('unknown',3,'Falla definitiva de GPU.',good)
  const other=settled('other',3,'Cada toma necesita una acción literal y distinta.',good,'web_search')
  const receipts=(nodes:Parameters<typeof buildFlow>[0])=>buildFlow(nodes).flatMap(item=>item.kind==='activity'
    ? item.items.flatMap(entry=>entry.kind==='node'&&entry.receipt?[[entry.key,entry.receipt]]:[]):[])
  const old={ ...good,scenes:['Ana speaks.','[cut] Ana looks.'],dialogue:['[speaker: Ana] Hola','[speaker: Ana] Adiós'] }
  const fixed={ ...good,scenes:['[cast: Ana] Ana speaks. [speaker: Ana]','[cut] [cast: Ana] [anchor: Ana stands still.] Ana looks. [speaker: Ana]'],dialogue:['Hola','Adiós'] }
  const tagged=settled('tagged',3,'Replanifica antes de generar. Toma 1 dialogue: conserva solo las palabras pronunciadas, sin etiquetas de dirección.',old)
  const missing=settled('cast-missing',3,'Antes de renderizar, indica [cast: nombres visibles] en cada toma y [anchor: estado inmóvil inicial] en cada [cut].',{ ...old,dialogue:fixed.dialogue })
  const repaired={ ...successor,data:{ root:{ ...successor.data.root,argsRaw:JSON.stringify(fixed) } } }
  const validated=Object.fromEntries(receipts([tagged,missing,repaired,progress]))
  expect(validated.tagged).toMatchObject({ failed:false,recovery:{ category:'dialogue',resolved:true } })
  expect(validated['cast-missing']).toMatchObject({ failed:false,recovery:{ category:'cast',resolved:true } })
  const changed={ ...repaired,data:{ root:{ ...repaired.data.root,argsRaw:JSON.stringify({ ...fixed,dialogue:['Alterado','Adiós'] }) } } }
  expect(Object.fromEntries(receipts([tagged,changed,progress])).tagged).toMatchObject({ failed:true })
  const rows=Object.fromEntries(receipts([foreign,action,brief,speaker,unknown,other,successor,progress]))
  expect(rows.action).toMatchObject({ failed:false,recovery:{ category:'action',resolved:true } })
  expect(rows.brief).toMatchObject({ failed:false,recovery:{ category:'brief',resolved:true } })
  const precise=settled('precise',3,'Guion de video (videoPrompt): está vacío.',{ ...good,videoPrompt:'' })
  const derived={ ...successor,data:{ root:{ ...successor.data.root,argsRaw:JSON.stringify({ ...good,videoPrompt:undefined }) } } }
  expect(Object.fromEntries(receipts([precise,derived,progress])).precise)
    .toMatchObject({ failed:false,recovery:{ category:'brief',resolved:true } })
  const invalid={ ...successor,data:{ root:{ ...successor.data.root,argsRaw:JSON.stringify({ ...good,videoPrompt:' ' }) } } }
  expect(Object.fromEntries(receipts([precise,invalid,progress])).precise).toMatchObject({ failed:true })
  const preciseImage=settled('precise-image',3,'Imagen de referencia (imagePrompt): falta el campo obligatorio.',{ ...good,imagePrompt:undefined })
  expect(Object.fromEntries(receipts([preciseImage,successor,progress]))['precise-image'])
    .toMatchObject({ failed:false,recovery:{ category:'brief',resolved:true } })
  expect(rows.speaker).toMatchObject({ failed:false,recovery:{ category:'speaker',speaker:'Ana',resolved:true } })
  for (const key of ['foreign','unknown','other']) expect(rows[key]).toMatchObject({ failed:true })
  expect(Object.fromEntries(receipts([action,successor])).action)
    .toMatchObject({ failed:false,recovery:{ category:'action',resolved:false } })
  expect(Object.fromEntries(receipts([speaker,successor])).speaker).toMatchObject({ failed:true })
  const concurrent={ ...successor,data:{ root:{ ...successor.data.root,time:1000 } } }
  expect(Object.fromEntries(receipts([action,concurrent,progress])).action).toMatchObject({ failed:true })
  const partial={ ...progress,data:{ ...progress.data,total:3 } }
  expect(Object.fromEntries(receipts([speaker,successor,partial])).speaker).toMatchObject({ failed:true })
  const unrelated={ ...successor,data:{ root:{ ...successor.data.root,argsRaw:JSON.stringify({ ...good,durationSeconds:12 }) } } }
  expect(Object.fromEntries(receipts([speaker,unrelated,progress])).speaker).toMatchObject({ failed:true })
})

it('shows a single localized video header and changes the badge without changing the player', async () => {
  const labels:Record<string,string>={ 'video.card.shot':'Toma {shot}', 'video.card.engine':'MiniMax H3 · Local',
    'video.card.player':'Reproductor MiniMax', 'video.card.candidate':'Preliminar',
    'video.card.accepted':'Verificada', 'video.card.rejected':'Rechazada' }
  const t=((key:string)=>labels[key]??key) as ChatViewSlotProps['t']
  const load=vi.fn(async()=> 'blob:verified-test')
  const attachment={ attachmentId:AttachmentId('sha256:'+'a'.repeat(64)),mediaType:'video/mp4' as const,bytes:42,name:'toma.mp4' }
  const ui=render(<GeneratedVideo attachment={attachment} load={load} t={t} preview={{ shot:'1/1',status:'candidate' }} />)
  const video=await screen.findByLabelText('Reproductor MiniMax') as HTMLVideoElement
  expect(video.controls).toBe(true)
  expect(video.preload).toBe('metadata')
  expect(screen.getAllByText('Toma 1/1')).toHaveLength(1)
  expect(screen.getAllByText('MiniMax H3 · Local')).toHaveLength(1)
  expect(screen.getByText('Preliminar').dataset.status).toBe('candidate')
  expect(screen.queryByText('Verificada')).toBeNull()
  ui.rerender(<GeneratedVideo attachment={attachment} load={load} t={t} preview={{ shot:'1/1',status:'accepted' }} />)
  expect(screen.getByText('Verificada').dataset.status).toBe('accepted')
  expect(screen.getByLabelText('Reproductor MiniMax')).toBe(video)
  expect(load).toHaveBeenCalledOnce()
})

it('treats a retained inconclusive MiniMax shot as review pending, not as a successful or failed QA verdict', () => {
  const pending='Error: Toma 1: se conservó el candidato. No se pudo confirmar comprobación visual, verificación del diálogo, '
    +'margen de audio antes del corte. Audio no concluyente. Esto no implica que la toma esté mal. No iniciar otro plan; informar al usuario.'
  const confirmed='Toma 1: defecto confirmado tras el único reintento. Se conservaron ambos candidatos. '
    +'No iniciar otro plan; informar al usuario.'
  const record=(key:string,text:string,name='local_video_generation',code='PHOENIX_H3_QA_TERMINAL')=>({
    key,kind:'tool-call',data:{ root:{ ...settledTool(key),isError:true,
      call:{ name,argsRaw:'{}' },content:[{ type:'text',text }],error:{ name:'HarnessError',code } } },
  })
  const rows=buildFlow([record('pending',pending),record('defect',confirmed),record('backend','GPU driver disconnected'),
    record('other',pending,'web_search'),record('wrong-code',pending,'local_video_generation','BACKEND_CRASH')])
    .flatMap(item=>item.kind==='activity'?item.items:[])
  const receipt=rows.find(item=>item.kind==='node'&&item.key==='pending')
  expect(receipt).toMatchObject({ receipt:{ failed:false,pendingReview:{ shot:1,checks:['picture','speech','margin'],evidence:pending } } })
  for (const key of ['defect','backend','other','wrong-code']) {
    expect(rows.find(item=>item.kind==='node'&&item.key===key)).toMatchObject({ receipt:{ failed:true } })
  }
  if(receipt?.kind!=='node'||!receipt.receipt?.pendingReview)throw Error('Expected retained candidate')
  const values:Record<string,string>={ 'video.reviewPending.label':'Encontré un área de mejora',
    'video.reviewPending.shot':'Se conservó la toma {shot}', 'video.reviewPending.findings':'Falta confirmar',
    'video.reviewPending.picture':'revisión visual', 'video.reviewPending.speech':'diálogo',
    'video.reviewPending.margin':'margen de audio antes del corte', 'video.recovery.details':'Detalles técnicos' }
  const t=((key:string)=>values[key]??key) as ChatViewSlotProps['t']
  const view=render(<VideoPendingReviewRow review={receipt.receipt.pendingReview} nodeKey="pending" t={t} />)
  expect(screen.getByText('Encontré un área de mejora')).toBeTruthy()
  expect(screen.getByText('Se conservó la toma 1')).toBeTruthy()
  expect(screen.queryByText('Resuelto')).toBeNull()
  const detail=view.container.querySelector('details')
  expect(detail?.open).toBe(false)
  expect(detail?.firstElementChild?.tagName).toBe('SUMMARY')
  expect(detail?.firstElementChild?.querySelector('[data-tool-activity-chevron]')).not.toBeNull()
  expect(detail?.textContent).toContain(pending.slice('Error: '.length))
  expect(detail?.textContent).not.toContain('Error:')
})

it('uses Finix film props only for the current observed local media phase, without replacing its body', () => {
  const running={ key:'owner',kind:'tool-call',data:{ root:{ ...runningTool('niko'),name:'local_video_generation' } } }
  const row=(phase:FinixMediaPhase|'done')=>({ key:'phase',kind:'media-preview',data:{
    kind:'progress',callId:'niko',previewId:phase,ordinal:1,total:1,
    progress:{ phase,startedAt:1000,phaseAt:2000 },
  } })
  const ui=render(<LivingMascot pose="tools" mediaPhase="references" />)
  const body=ui.container.querySelector('[data-observed-pose]')
  expect(body).not.toBeNull()
  expect(body?.querySelector('[data-finix-media-prop="references"]')).not.toBeNull()
  const phases:readonly FinixMediaPhase[]=['references','rendering','review','assembly']
  for(const phase of phases){
    const observed=activeVideoMascotPhase(buildFlow([running,row(phase)]))
    expect(observed).toBe(phase)
    ui.rerender(<LivingMascot pose="tools" mediaPhase={observed} />)
    expect(ui.container.querySelector('[data-observed-pose]')).toBe(body)
    expect(body?.querySelector('[data-finix-media-prop="'+phase+'"]')).not.toBeNull()
  }
  expect(activeVideoMascotPhase(buildFlow([running,row('done')]))).toBeUndefined()
  expect(activeVideoMascotPhase(buildFlow([row('review')]))).toBeUndefined()
  ui.rerender(<LivingMascot pose="tools" mediaPhase="video" />)
  expect(body?.querySelector('[data-finix-media-prop="video"]')).not.toBeNull()
  ui.rerender(<LivingMascot pose="tools" />)
  expect(body?.querySelector('[data-finix-media-prop]')).toBeNull()
})

it('plays and downloads the exact session WAV without autoplay', async () => {
  const labels:Record<string,string>={ 'audio.card.player':'Music player','audio.card.download':'Download WAV' }
  const t=((key:string)=>labels[key]??key) as ChatViewSlotProps['t']
  const attachment={ attachmentId:AttachmentId('sha256:'+'b'.repeat(64)),mediaType:'audio/wav' as const,bytes:23_000_000,name:'musica-original.wav' }
  const load=vi.fn(async()=> 'blob:verified-wav')
  render(<GeneratedAudio attachment={attachment} load={load} t={t} />)
  const player=await screen.findByLabelText('Music player') as HTMLAudioElement
  expect(player.controls).toBe(true)
  expect(player.autoplay).toBe(false)
  expect(player.preload).toBe('metadata')
  expect(player.getAttribute('src')).toBe('blob:verified-wav')
  const link=screen.getByRole('link',{ name:'Download WAV' })
  expect(link.getAttribute('href')).toBe('blob:verified-wav')
  expect(link.getAttribute('download')).toBe('musica-original.wav')
  expect(load).toHaveBeenCalledWith(attachment)
})
