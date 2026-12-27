import { describe, expect, it, vi } from 'vitest'
import { buildFlow, addBrowserCards, releaseMiniBrowserSession, groupActiveBrowserFlow, isAtActivityTail, isBrowserPrompt, isEmbeddedNavigationTool, hasNavigatedWebPage, visibleResearchSourceUrl, isSecureAskDismissed, setSecureAskDismissed, isMediaPlaybackPrompt } from '../src/client/chat/ToolActivityFlow.tsx'

type BrowserFlowNode = { key: string; kind: string; data: unknown }
const user = (key: string, text: string): BrowserFlowNode => ({
  key, kind: 'user', data: { content: [{ type: 'text', text }] },
})
const assistant = (key: string): BrowserFlowNode => ({
  key, kind: 'assistant-step', data: {},
})
const flowNodes = (...keys: string[]) => keys.map(key => ({ kind: 'node' as const, key }))

describe('FastSD generated image delivery', () => {
  const id = '0123456789abcdef0123456789abcdef'
  const markdown = '![Imagen generada localmente](/local-images/' + id + '.jpg)'
  const receipt = { fileId: id, markdown, model: 'rupeshs/flux2-klein-4b-int4-ov' }
  const localTool = (value: unknown, isError = false, name = 'mcp__phoenix_fastsd__generate_image'): BrowserFlowNode => ({
    key: 'local-tool', kind: 'tool-call', data: { root: {
      kind: 'tool-result', callId: 'fastsd-1', call: { name, argsRaw: '{}' },
      content: [{ type: 'text', text: JSON.stringify(value) }], isError, subCalls: [],
    } },
  })
  const previews = (nodes: BrowserFlowNode[]) => buildFlow(nodes).filter(item => item.kind === 'local-image')

  it('shows the real successful local image even when the model returns only prose', () => {
    expect(previews([localTool(receipt)])).toMatchObject([{ markdown }])
  })

  it('does not duplicate the exact image already present in assistant Markdown', () => {
    expect(previews([localTool(receipt), {
      key: 'assistant', kind: 'assistant-step',
      data: { status: 'settled', blocks: [{ kind: 'text', text: 'Aquí está: ' + markdown }] },
    }])).toEqual([])
  })

  it('never presents failed, malformed or unrelated tool results as local images', () => {
    expect(previews([localTool(receipt, true)])).toEqual([])
    expect(previews([localTool({ ...receipt, markdown: '![x](/private.jpg)' })])).toEqual([])
    expect(previews([localTool({ ...receipt, fileId: '../private' })])).toEqual([])
    expect(previews([localTool(receipt, false, 'mcp__other__generate_image')])).toEqual([])
  })
})

describe('MiniBrowser chronological conversation cards', () => {
  it('follows fresh streamed activity until the reader scrolls more than 48px away', () => {
    expect(isAtActivityTail(0, 0, 500)).toBe(true)
    expect(isAtActivityTail(900, 1400, 500)).toBe(true)
    expect(isAtActivityTail(851, 1400, 500)).toBe(false)
    expect(isAtActivityTail(852, 1400, 500)).toBe(true)
    expect(isAtActivityTail(120, 400, 200)).toBe(false)
  })

  it('recognizes real navigation prompts but not ordinary conversation', () => {
    expect(isBrowserPrompt('Abre Listín Diario en el navegador')).toBe(true)
    expect(isBrowserPrompt('Por favor, navega a youtube.com')).toBe(true)
    expect(isBrowserPrompt('puedes entras a la pagina listindiario')).toBe(true)
    expect(isBrowserPrompt('¿Puedes entrar a la página de Listín Diario?')).toBe(true)
    expect(isBrowserPrompt('puedes ingresar al sitio listindiario.com')).toBe(true)
    expect(isBrowserPrompt('Abre YouTube')).toBe(true)
    expect(isBrowserPrompt('Play this YouTube video')).toBe(true)
    expect(isBrowserPrompt('Abre la carpeta del proyecto')).toBe(false)
    expect(isBrowserPrompt('No abras el navegador')).toBe(false)
    expect(isBrowserPrompt('Hola, ¿cómo va todo?')).toBe(false)
    expect(isBrowserPrompt('entra a paint y haz un trazo')).toBe(false)
    expect(isBrowserPrompt('entra en paint y crea una carita')).toBe(false)
    expect(isBrowserPrompt('Abre Microsoft Paint, dibuja una casa y muéstrame Desktop Live')).toBe(false)
    expect(isBrowserPrompt('Abre el Bloc de notas')).toBe(false)
    expect(isBrowserPrompt('Abre la calculadora de Windows')).toBe(false)
    expect(isBrowserPrompt('Analiza este tutorial de Godot en YouTube')).toBe(true)
  })

  it('retains only an explicitly requested YouTube video, not the homepage or search', () => {
    expect(isMediaPlaybackPrompt('Reproduce este video de YouTube')).toBe(true)
    expect(isMediaPlaybackPrompt('Pon https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(true)
    expect(isMediaPlaybackPrompt('Abre YouTube')).toBe(false)
    expect(isMediaPlaybackPrompt('Busca videos en YouTube')).toBe(false)
    expect(isMediaPlaybackPrompt('Abre https://www.youtube.com/')).toBe(false)
  })

  it('keeps the chat full-width for pending/blank Chromium, and recognizes a real page', () => {
    expect(hasNavigatedWebPage(null)).toBe(false)
    expect(hasNavigatedWebPage({ url: 'about:blank' })).toBe(false)
    expect(hasNavigatedWebPage({ url: 'chrome://newtab/' })).toBe(false)
    expect(hasNavigatedWebPage({ url: 'https://' })).toBe(false)
    expect(hasNavigatedWebPage({ url: 'https://example.org/patient-info' })).toBe(true)
    expect(hasNavigatedWebPage({ url: 'http://localhost:3000/' })).toBe(true)
  })

  it('exposes actual Chromium navigation even when the user requested research rather than opening a browser', () => {
    expect(isEmbeddedNavigationTool('mcp__browser__navigate')).toBe(true)
    expect(isEmbeddedNavigationTool('mcp__chrome__youtube_video_inspect')).toBe(true)
    expect(isEmbeddedNavigationTool('mcp__browser__youtube_search')).toBe(true)
    expect(isEmbeddedNavigationTool('web_search')).toBe(false)
    expect(isEmbeddedNavigationTool('mcp__browser__read_page')).toBe(true)
    const nodes = [
      user('user-1', 'Investiga las técnicas usadas por este autor'),
      { key: 'tool-1', kind: 'tool-call', data: { root: { call: { name: 'mcp__browser__navigate' } } } },
    ]
    const output = addBrowserCards(flowNodes('user-1', 'tool-1'), nodes)
    expect(output.map(item => item.key)).toEqual(['user-1', 'browser:user-1', 'tool-1'])
    expect(output[1]).toMatchObject({ toolBacked: true })
  })

  it('mirrors a public research fetch as a distinct real Chromium navigation', () => {
    const source = 'https://hai.stanford.edu/ai-index/2025-ai-index-report'
    const nodes = [
      user('research', 'Investiga el estado de la inteligencia artificial'),
      { key: 'fetch', kind: 'tool-call', data: { root: {
        call: { name: 'mcp__fetch__fetch', argsRaw: JSON.stringify({ url: source }) },
      } } },
    ]
    const cards = addBrowserCards(flowNodes('research', 'fetch'), nodes)
    expect(cards.map(item => item.key)).toEqual(['research', 'browser:research', 'fetch'])
    expect(cards[1]).toMatchObject({ sourceUrl: source })
    expect(cards[1]).not.toHaveProperty('toolBacked')
    const live = groupActiveBrowserFlow(cards, 'research', nodes)
    expect(live[1]).toMatchObject({ kind: 'browser-workspace', sourceUrl: source })
  })

  it('follows nested fetch calls but gives genuine Chrome activity priority', () => {
    const source = 'https://pubmed.ncbi.nlm.nih.gov/123456/'
    const nodes: BrowserFlowNode[] = [
      user('research', 'Investiga estudios recientes'),
      { key: 'code', kind: 'tool-call', data: { root: {
        call: { name: 'Code', argsRaw: '{}' },
        subCalls: [{ call: { name: 'web_fetch', argsRaw: JSON.stringify({ url: source }) }, subCalls: [] }],
      } } },
    ]
    expect(addBrowserCards(flowNodes('research', 'code'), nodes)[1]).toMatchObject({ sourceUrl: source })
    nodes.push({ key: 'chrome', kind: 'tool-call', data: { root: {
      call: { name: 'mcp__browser__navigate', argsRaw: JSON.stringify({ url: 'https://example.org' }) },
    } } })
    const active = addBrowserCards(flowNodes('research', 'code', 'chrome'), nodes)
    expect(active[1]?.kind).toBe('browser')
    expect('sourceUrl' in (active[1] ?? {})).toBe(false)
  })

  it('never mirrors private endpoints, untrusted schemes or credentials', () => {
    expect(visibleResearchSourceUrl('https://hai.stanford.edu/page#section')).toBe('https://hai.stanford.edu/page')
    for (const value of [
      'http://example.org/', 'https://127.0.0.1:3000/', 'https://localhost/',
      'https://192.168.1.1/', 'https://intranet.local/', 'https://service.internal/',
      'https://user:pass@example.org/', 'javascript:alert(1)',
      'https://example.org/?token=private',
    ]) {
      expect(visibleResearchSourceUrl(value)).toBeUndefined()
    }
    const nodes = [
      user('research', 'Explica este documento'),
      { key: 'fetch', kind: 'tool-call', data: { root: {
        call: { name: 'mcp__fetch__fetch', argsRaw: '{"url":"http://localhost:3000/"}' },
      } } },
    ]
    expect(addBrowserCards(flowNodes('research', 'fetch'), nodes).map(item => item.key))
      .toEqual(['research', 'fetch'])
  })

  it('does not launch a MiniBrowser for a native Paint request, even when a browser tool was called', () => {
    const nodes = [
      user('user-paint', 'entra a paint y haz un trazo'),
      { key: 'tool-1', kind: 'tool-call', data: { root: { call: { name: 'mcp__browser__navigate' } } } },
    ]
    const cards = addBrowserCards(flowNodes('user-paint', 'tool-1'), nodes)
    expect(cards.map(item => item.key)).toEqual(['user-paint', 'tool-1'])
    const optimistic = addBrowserCards([{ kind: 'optimistic', key: 'optimistic-paint', text: 'abre Paint' }], [])
    expect(optimistic.map(item => item.key)).toEqual(['optimistic-paint'])
  })

  it('refuses MiniBrowser for Paint even after an incidental Chrome inspection', () => {
    const nodes = [
      user('paint', 'entra en paint y crea una carita'),
      { key: 'inspect', kind: 'tool-call', data: { root: { call: { name: 'mcp__chrome__inspect_page' } } } },
    ]
    expect(addBrowserCards(flowNodes('paint', 'inspect'), nodes).map(item => item.key))
      .toEqual(['paint', 'inspect'])
  })

  it('opens the browser for nested Chrome calls emitted by a Code parent', () => {
    const nodes = [
      user('user-1', 'Investiga las técnicas usadas por este autor'),
      {
        key: 'tool-1',
        kind: 'tool-call',
        data: {
          root: {
            call: { name: 'Code' },
            subCalls: [
              { name: 'mcp__chrome__read_page', subCalls: [] },
              { name: 'mcp__chrome__screenshot', subCalls: [] },
            ],
          },
        },
      },
    ]
    const output = addBrowserCards(flowNodes('user-1', 'tool-1'), nodes)
    expect(output.map(item => item.key)).toEqual(['user-1', 'browser:user-1', 'tool-1'])
  })

  it('uses the latest explicit tab from nested Chrome calls for the preview', () => {
    const nodes = [
      user('user-1', 'Completa el formulario en Chrome'),
      {
        key: 'tool-1',
        kind: 'tool-call',
        data: {
          root: {
            call: { name: 'Code', argsRaw: '{}' },
            subCalls: [
              { call: { name: 'mcp__chrome__read_page', argsRaw: '{"tabId":"first-tab"}' }, subCalls: [] },
              { call: { name: 'mcp__chrome__complete_form', argsRaw: '{"tabId":"latest-tab"}' }, subCalls: [] },
            ],
          },
        },
      },
    ]
    const output = addBrowserCards(flowNodes('user-1', 'tool-1'), nodes)
    const browser = output.find(item => item.kind === 'browser')
    expect(browser).toMatchObject({ tabId: 'latest-tab' })
  })

  it('keeps the older browser immediately after its request and its answer below', () => {
    const nodes = [
      user('user-1', 'Abre YouTube'), assistant('assistant-1'),
      user('user-2', 'Abre Listín Diario'), assistant('assistant-2'),
      user('user-3', 'Muchas gracias'), assistant('assistant-3'),
    ]
    const output = addBrowserCards(flowNodes(...nodes.map(n => n.key)), nodes)
    expect(output.map(item => item.key)).toEqual([
      'user-1', 'browser:user-1', 'assistant-1',
      'user-2', 'browser:user-2', 'assistant-2',
      'user-3', 'assistant-3',
    ])
    expect(output.filter(item => item.kind === 'browser')).toHaveLength(2)
  })

  it('a fresh request produces a distinct keyed card even after the prior card is closed', () => {
    const nodes = [user('one', 'Abre youtube.com'), assistant('response-one'), user('two', 'Abre ejemplo.com')]
    const result = addBrowserCards(flowNodes(...nodes.map(node => node.key)), nodes)
    expect(result.filter(item => item.kind === 'browser').map(item => item.key))
      .toEqual(['browser:one', 'browser:two'])
  })

  it('reserves a browser card during optimistic message admission', () => {
    const result = addBrowserCards([
      { kind: 'optimistic', key: 'optimistic-user:43', text: 'Abre una página nueva' },
    ], [])
    expect(result.map(item => item.key)).toEqual(['optimistic-user:43', 'browser:optimistic-user:43'])
    expect(result[1]).not.toHaveProperty('toolBacked')
  })

  it('puts real running messages beside the newest browser without cloning them', () => {
    const nodes = [user('user-1', 'Abre Listín Diario'), assistant('assistant-1')]
    const ordered = addBrowserCards(flowNodes(...nodes.map(node => node.key)), nodes)
    const active = groupActiveBrowserFlow(ordered, 'user-1', nodes)
    expect(active.map(item => item.kind)).toEqual(['node', 'browser-workspace'])
    const workspace = active[1]
    expect(workspace?.kind === 'browser-workspace' ? workspace.items.map(item => item.key) : [])
      .toEqual(['assistant-1'])
    expect(ordered.map(item => item.key)).toEqual(['user-1', 'browser:user-1', 'assistant-1'])
  })

  it('never relights a previous browser for a later unrelated user turn', () => {
    const nodes = [user('user-1', 'Abre Listín Diario'), assistant('assistant-1'),
      user('user-2', 'Gracias'), assistant('assistant-2')]
    const ordered = addBrowserCards(flowNodes(...nodes.map(node => node.key)), nodes)
    expect(groupActiveBrowserFlow(ordered, 'user-1', nodes)).toEqual(ordered)
  })
})
describe('Secure Ask dismissal persists per conversation and website', () => {
  it('suppresses automatic prompts until the user explicitly reopens them', () => {
    const session = 'secure-dismiss-' + String(Date.now())
    const origin = 'https://example.org'
    expect(isSecureAskDismissed(session, origin)).toBe(false)
    setSecureAskDismissed(session, origin, true)
    expect(isSecureAskDismissed(session, origin)).toBe(true)
    expect(isSecureAskDismissed(session, 'https://other.example')).toBe(false)
    expect(isSecureAskDismissed(session + '-other', origin)).toBe(false)
    setSecureAskDismissed(session, origin, false)
    expect(isSecureAskDismissed(session, origin)).toBe(false)
  })
})

describe('Smart Browser lifecycle and cleanup',()=>{
  it('ends only the specified conversation-owned Chromium session after completion',async()=>{
    const calls:Array<{ url:string;type:string;sessionId:string }>=[]
    const original=globalThis.fetch
    try{
      vi.stubGlobal('fetch',vi.fn(async(input:string,init?:RequestInit)=>{
        const body=JSON.parse(String(init?.body)) as { type:string;sessionId:string }
        calls.push({ url:String(input),...body })
        return new Response(JSON.stringify({ available:false,tabs:[] }),{ status:200 })
      }))
      expect(await releaseMiniBrowserSession('conversation-1')).toBe(true)
      expect(calls).toEqual([{ url:'/phoenix-mini-browser/action',type:'release-session',sessionId:'conversation-1' }])
      expect(await releaseMiniBrowserSession('../../../foreign')).toBe(false)
      expect(calls).toHaveLength(1)
    }finally{vi.stubGlobal('fetch',original);vi.unstubAllGlobals()}
  })
})

describe('MiniMax H3 native playback', () => {
  const attachment = { attachmentId: 'video-fixture', mediaType: 'video/mp4', bytes: 3200, name: 'clip.mp4' }
  const node = (name: string, isError = false, mediaType = 'video/mp4'): BrowserFlowNode => ({
    key: 'video', kind: 'tool-call', data: { root: {
      kind: 'tool-result', callId: 'video-1', call: { name, argsRaw: '{}' },
      content: [{ type: 'file', attachment: { ...attachment, mediaType } }], isError, subCalls: [],
    } },
  })
  it('plays only a real MP4 file from a successful native video tool', () => {
    expect(buildFlow([node('local_video_generation')]).filter(item => item.kind === 'local-video'))
      .toMatchObject([{ attachment }])
    expect(buildFlow([node('other_tool'), node('local_video_generation', true), node('local_video_generation', false, 'text/html')])
      .filter(item => item.kind === 'local-video')).toEqual([])
  })
})

describe('MiniMax continuation presentation', () => {
  const mediaStatus: BrowserFlowNode = {
    key: 'video-status', kind: 'tool-call',
    data: { root: { kind: 'tool-result', callId: 'status-1', call: { name: 'local_video_status' },
      content: [{ type: 'text', text: 'Tomas listas: 0/2.' }], isError: false, subCalls: [] } },
  }
  const prose = (status: 'running' | 'settled', name?: string): BrowserFlowNode => ({
    key: 'continuation', kind: 'assistant-step',
    data: { status, blocks: [{ kind: 'text', text: "The state has not changed. I'll retry." },
      ...(name === undefined ? [] : [{ kind: 'tool-call', name }])] },
  })

  it('shows native tool activity instead of free-form commentary in a video retry', () => {
    for (const continuation of [prose('running'), prose('settled', 'local_video_generation')]) {
      const flow = buildFlow([user('start', 'Genera el video'), mediaStatus, continuation])
      expect(flow.some(item => item.key === 'continuation')).toBe(false)
      expect(flow.some(item => item.kind === 'activity')).toBe(true)
    }
  })

  it('keeps the final reply, unrelated tool prose, and a later user turn', () => {
    expect(buildFlow([mediaStatus, prose('settled')]).some(item => item.key === 'continuation')).toBe(true)
    expect(buildFlow([mediaStatus, prose('settled', 'web_search')]).some(item => item.key === 'continuation')).toBe(true)
    expect(buildFlow([mediaStatus, user('new', 'Otra pregunta'), prose('running')])
      .some(item => item.key === 'continuation')).toBe(true)
  })
})

it('keeps local video inspection in the conversation without opening an empty browser',()=>{
  for(const name of ['mcp__phoenix_browser__video_media_inspect','mcp__chrome__video_media_inspect']){
    expect(isEmbeddedNavigationTool(name)).toBe(false)
    const nodes=[user('review','Revisa el video que generaste'),{
      key:'inspect',kind:'tool-call',data:{ root:{ call:{ name,argsRaw:JSON.stringify({ path:'generated.mp4' }) } } },
    }]
    expect(addBrowserCards(flowNodes('review','inspect'),nodes).map(item=>item.key)).toEqual(['review','inspect'])
  }
  expect(isEmbeddedNavigationTool('mcp__phoenix_browser__youtube_video_inspect')).toBe(true)
})

describe('Local ACE-Step music playback', () => {
  const attachment = { attachmentId: 'music-fixture', mediaType: 'audio/wav', bytes: 23_000_000, name: 'musica-original.wav' }
  const node = (key: string, name: string, isError = false, mediaType = 'audio/wav', bytes = attachment.bytes): BrowserFlowNode => ({
    key, kind: 'tool-call', data: { root: {
      kind: 'tool-result', callId: key, call: { name, argsRaw: '{}' },
      content: [{ type: 'file', attachment: { ...attachment, mediaType, bytes } }], isError, subCalls: [],
    } },
  })
  it('shows the exact successful WAV once, not failed, empty or unrelated files', () => {
    expect(buildFlow([node('music-1', 'local_music_generation'), node('music-2', 'local_music_generation')])
      .filter(item => item.kind === 'local-audio')).toMatchObject([{ attachment }])
    expect(buildFlow([node('a','other_tool'), node('b','local_music_generation',true),
      node('c','local_music_generation',false,'text/html'), node('d','local_music_generation',false,'audio/wav',0)])
      .filter(item => item.kind === 'local-audio')).toEqual([])
  })
})
