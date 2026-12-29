import { describe, expect, it } from 'vitest'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import { CONTEXT_WINDOW_EXCEEDED_CODE } from '@phoenix-ai/dsh-llm'
import { mapStopReason } from '../src/stream.ts'

const earlyLength = {
  role: 'assistant',
  provider: 'phoenix-local',
  model: 'phoenix-local',
  api: 'openai-completions',
  stopReason: 'length',
  content: [{ type: 'text', text: 'Hola' }],
  usage: { input: 43, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 44 },
} as unknown as AssistantMessage

describe('Phoenix Local short output completion', () => {
  const exhausted = {
    ...earlyLength,
    content: [{ type: 'thinking', thinking: 'unfinished analysis' }],
    usage: { input: 120700, output: 364, cacheRead: 10000, cacheWrite: 0, totalTokens: 131064 },
  } as unknown as AssistantMessage

  it('recovers a local reasoning-only early length stop at the actual context boundary', () => {
    expect(mapStopReason(exhausted, 131072, 4096, true, false, true)).toMatchObject({
      kind: 'error', failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE },
    })
  })

  it('does not reclassify deliberate output limits, visible content, or remote routes', () => {
    expect(mapStopReason(exhausted, 131072, 364, true, false, true)).toEqual({ kind: 'max-tokens' })
    expect(mapStopReason({ ...exhausted, content: earlyLength.content }, 131072, 4096, true, false, true)).toEqual({ kind: 'max-tokens' })
    expect(mapStopReason(exhausted, 131072, 4096, true, false)).toEqual({ kind: 'max-tokens' })
    expect(mapStopReason(exhausted, 262144, 4096, true, false, true)).toEqual({ kind: 'max-tokens' })
    const called = { ...exhausted, content: [{ type: 'toolCall', id: 'call-1', name: 'read', arguments: {} }] } as AssistantMessage
    expect(mapStopReason(called, 131072, 4096, true, false, true)).toEqual({ kind: 'max-tokens' })
  })
  it('does not infer context overflow solely from an early length stop', () => {
    expect(mapStopReason(earlyLength, 4096, 256, true)).toEqual({ kind: 'max-tokens' })
  })

  it('retains compact-and-retry semantics for hosted models', () => {
    expect(mapStopReason(earlyLength, 4096, 256, false)).toMatchObject({
      kind: 'error',
      failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE },
    })
  })
})
