import { describe, expect, it } from 'vitest'
import type {
  ChatConversationViewNode, ConversationTimelineSnapshot, RunningToolCall, ToolCallBlock,
} from '@phoenix-ai/dsh-client-runtime/client'
import { taskIntent, isImageGenerationTool, nativeBrowserAction, toolActivity, turnProgress } from '../src/client/chat/turn-progress.ts'

function openTimeline(turn: number): ConversationTimelineSnapshot {
  return {
    turnOrder: [turn],
    turns: new Map([[
      turn,
      { turn, start: undefined, end: undefined, status: 'open', steps: [], data: { get: () => undefined } },
    ]]),
  } as unknown as ConversationTimelineSnapshot
}

function closedTimeline(turn: number): ConversationTimelineSnapshot {
  return {
    turnOrder: [turn],
    turns: new Map([[
      turn,
      { turn, start: undefined, end: undefined, status: 'closed', steps: [], data: { get: () => undefined } },
    ]]),
  } as unknown as ConversationTimelineSnapshot
}

function runningBlock(name: string, time = 1_000, subCalls: readonly ToolCallBlock[] = []): RunningToolCall {
  return {
    callId: `call-${name}-${time}`,
    name,
    argsRaw: '{}',
    turn: 4,
    step: 1,
    time,
    callView: null,
    subCalls,
  }
}

function toolNode(
  turn: number,
  { running, name = 'tool', subCalls = [] }: {
    running: boolean
    name?: string
    subCalls?: readonly ToolCallBlock[]
  },
): ChatConversationViewNode {
  const root: ToolCallBlock = running
    ? { ...runningBlock(name, 1_000, subCalls), turn }
    : {
      kind: 'tool-result',
      seq: 10,
      time: 2_000,
      callId: `call-${turn}`,
      call: { name, argsRaw: '{}' },
      callTime: 1_000,
      content: [],
      isError: false,
      callView: null,
      resultView: null,
      subCalls,
    }
  return {
    key: `tool-${turn}-${name}`,
    kind: 'tool-call',
    id: `tool-${turn}-${name}`,
    target: 'chat',
    anchorSeq: 10,
    visibility: 'visible',
    location: {
      kind: 'step',
      turn: { turn, start: undefined, end: undefined, status: 'open', steps: [], data: { get: () => undefined } },
      step: { turn, step: 1, start: undefined, end: undefined, status: 'open', data: { get: () => undefined } },
    },
    data: { root },
  }
}

function assistantNode(turn: number, status: 'running' | 'settled', blockKind: 'reasoning' | 'text'): ChatConversationViewNode {
  return {
    key: `assistant-${turn}`,
    kind: 'assistant-step',
    id: `assistant-${turn}`,
    target: 'chat',
    anchorSeq: 11,
    visibility: 'visible',
    location: {
      kind: 'step',
      turn: { turn, start: undefined, end: undefined, status: 'open', steps: [], data: { get: () => undefined } },
      step: { turn, step: 1, start: undefined, end: undefined, status: 'open', data: { get: () => undefined } },
    },
    data: {
      status,
      turn,
      step: 1,
      blocks: blockKind === 'reasoning'
        ? [{ kind: 'reasoning', text: 'inspect runtime' }]
        : [{ kind: 'text', text: 'answer' }],
      time: 1_100,
    },
  }
}

describe('turnProgress', () => {
  it('returns preparing when the open turn has no tool node', () => {
    expect(turnProgress(openTimeline(4), [])).toEqual({ phase: 'preparing', activity: 'preparing' })
  })

  it.each([
    ['web_search', 'searching', 'running-tools'],
    ['browser_open', 'browsing', 'running-tools'],
    ['read_file', 'reading', 'running-tools'],
    ['Glob', 'searching', 'running-tools'],
    ['update_file', 'writing', 'running-tools'],
    ['bash', 'executing', 'running-tools'],
    ['vitest', 'verifying', 'verifying'],
    ['image_generation', 'generating-image', 'running-tools'],
    ['image_gen.text2im', 'generating-image', 'running-tools'],
    ['mcp__Magnific__generate_image', 'generating-image', 'running-tools'],
    ['image_query', 'running-tools', 'running-tools'],
  ] as const)('derives %s activity from the real running tool name', (name, activity, phase) => {
    expect(turnProgress(openTimeline(4), [toolNode(4, { running: true, name })])).toEqual({
      phase,
      activity,
      detail: name,
      startedAt: 1_000,
    })
  })

  it('uses the newest running nested tool instead of a generic dispatch parent', () => {
    const child = runningBlock('read_file', 2_000)
    expect(turnProgress(openTimeline(4), [toolNode(4, {
      running: true,
      name: 'code_dispatch',
      subCalls: [child],
    })])).toEqual({
      phase: 'running-tools',
      activity: 'reading',
      detail: 'read_file',
      startedAt: 2_000,
    })
  })

  it('returns thinking when the latest running assistant block is reasoning', () => {
    expect(turnProgress(openTimeline(4), [assistantNode(4, 'running', 'reasoning')]))
      .toEqual({ phase: 'thinking', activity: 'thinking' })
  })

  it('hides technical progress while visible assistant text owns the turn tail', () => {
    expect(turnProgress(openTimeline(4), [assistantNode(4, 'settled', 'reasoning')]))
      .toEqual({ phase: 'preparing', activity: 'preparing' })
    expect(turnProgress(openTimeline(4), [assistantNode(4, 'running', 'text')])).toBeNull()
    expect(turnProgress(openTimeline(4), [assistantNode(4, 'settled', 'text')])).toBeNull()
  })

  it('returns verifying after a settled tool until later visible assistant output arrives', () => {
    const tool = toolNode(4, { running: false })
    const answer = assistantNode(4, 'settled', 'text')
    expect(turnProgress(openTimeline(4), [answer, tool]))
      .toEqual({ phase: 'verifying', activity: 'verifying' })
    expect(turnProgress(openTimeline(4), [tool, answer])).toBeNull()
  })

  it('ignores tools belonging to older turns', () => {
    expect(turnProgress(openTimeline(4), [toolNode(3, { running: true, name: 'web_search' })]))
      .toEqual({ phase: 'preparing', activity: 'preparing' })
  })

  it('ignores a stale older open turn once the newest turn is closed', () => {
    const timeline = {
      turnOrder: [3, 4],
      turns: new Map([
        [3, { turn: 3, start: undefined, end: undefined, status: 'open', steps: [], data: { get: () => undefined } }],
        [4, { turn: 4, start: undefined, end: undefined, status: 'closed', steps: [], data: { get: () => undefined } }],
      ]),
    } as unknown as ConversationTimelineSnapshot

    expect(turnProgress(timeline, [assistantNode(4, 'settled', 'text')])).toBeNull()
  })

  it('returns null when there is no open turn', () => {
    expect(turnProgress(closedTimeline(4), [])).toBeNull()
  })
})

describe('image generation progress', () => {
  it('detects creation, never retrieval or reading', () => {
    for (const name of ['image_gen.text2im', 'generate_image', 'mcp__Magnific__edit_image', 'img2img']) {
      expect(isImageGenerationTool(name)).toBe(true)
    }
    for (const name of ['image_query', 'image_search', 'read_image', 'create_file']) {
      expect(isImageGenerationTool(name)).toBe(false)
    }
  })


})


it('recognizes the native computer browser action without exposing its arguments', () => {
  const child = { ...runningBlock('computer', 2000), argsRaw: JSON.stringify({ action: 'browser_open', url: 'https://youtube.com/watch?v=private', password: 'private' }) }
  expect(turnProgress(openTimeline(4), [toolNode(4, { running: true, name: 'code_dispatch', subCalls: [child] })])).toEqual({
    phase: 'running-tools', activity: 'browsing', detail: 'browser_open', startedAt: 2000,
  })
  expect(toolActivity('computer', '{"action":"browser_inspect"}')).toBe('browsing')
  expect(toolActivity('computer', '{"action":"click","text":"browser_open"}')).toBe('running-tools')
  expect(toolActivity('computer', '{')).toBe('running-tools')
  expect(nativeBrowserAction('shell', '{"action":"browser_open"}')).toBeUndefined()
})

it('keeps task intent out of greetings', () => {
  expect(taskIntent('Restricciones: devuelve JSON')).toBe('status.compareRules')
  expect(taskIntent('investiga las noticias')).toBe('status.researchPlan')
  expect(taskIntent('hola')).toBeUndefined()
})

it('retains the last public section through active tools without impersonating current reasoning', () => {
  const thought = assistantNode(4, 'running', 'reasoning')
  const section = { title: 'Revisando los recuentos', paragraph: 'Contrasta la definicion usada por las dos fuentes.' }
  const assistant = { ...thought, data: { ...(thought.data as object), publicReasoningSummary: section } }
  expect(turnProgress(openTimeline(4), [assistant])).toEqual({ phase: 'thinking', activity: 'thinking', publicReasoningSummary: section })
  expect(turnProgress(openTimeline(4), [assistant, toolNode(4, { running: true, name: 'web_search' })])).toMatchObject({ phase: 'running-tools', publicReasoningSummary: section, summaryIsLast: true })
  const settled = { ...assistant, data: { ...(assistant.data as object), status: 'settled' } }
  expect(turnProgress(openTimeline(4), [settled, toolNode(4, { running: false })])).toMatchObject({ phase: 'verifying', publicReasoningSummary: section, summaryIsLast: true })
  expect(turnProgress(openTimeline(4), [settled, toolNode(4, { running: false }), assistantNode(4, 'running', 'reasoning')])).toMatchObject({ phase: 'thinking', publicReasoningSummary: section, summaryIsLast: true })
  expect(turnProgress(openTimeline(5), [settled])?.publicReasoningSummary).toBeUndefined()
  expect(turnProgress(closedTimeline(4), [assistant])).toBeNull()
})

it('reports local video decoding as verification, not browser navigation',()=>{
  const name='mcp__phoenix_browser__video_media_inspect'
  expect(toolActivity(name)).toBe('verifying')
  expect(turnProgress(openTimeline(4),[toolNode(4,{ running:true,name })])).toMatchObject({
    phase:'verifying',activity:'verifying',detail:name,
  })
  expect(toolActivity('mcp__phoenix_browser__youtube_video_inspect')).toBe('browsing')
})

it('does not announce online research when the user explicitly prohibits it', () => {
  expect(taskIntent('Resuelve el problema. Puedes calcular, pero no buscar el problema ni su solución en internet.')).toBeUndefined()
  expect(taskIntent('Solve the problem, do not search the internet for answers.')).toBeUndefined()
  expect(taskIntent('Investiga las noticias, sin buscar en internet.')).toBeUndefined()
})

it('reports observed reasoning activity independently of any public summary', () => {
  const thought = assistantNode(4, 'running', 'reasoning')
  const assistant = { ...thought, data: { ...(thought.data as object), reasoningActivityAt: 10000 } }
  expect(turnProgress(openTimeline(4), [assistant])).toMatchObject({ phase:'thinking', activity:'thinking', reasoningActivityAt:10000 })
  expect(turnProgress(closedTimeline(4), [assistant])).toBeNull()
})
