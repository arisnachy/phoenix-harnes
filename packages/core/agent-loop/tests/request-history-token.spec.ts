import { describe, expect, it } from 'vitest'
import { CallId, createAssistantMessage, createToolResultMessage, createUserMessage } from '@phoenix-ai/dsh-llm'
import { canPreserveLocalConversationHistory, projectRequestHistory } from '../src/request-history.ts'

const message = (text: string, plugin: string) => createUserMessage({
  content: [{ type: 'text', text }],
  source: { kind: 'plugin', plugin },
})

describe('lossless Phoenix control notice deduplication', () => {
  it('retains the latest duplicate internal notice but preserves intervening user evidence', () => {
    const prior = message('Continue current work', 'model-selection')
    const human = createUserMessage({
      content: [{ type: 'text', text: 'Keep verified findings' }],
      source: { kind: 'user' },
    })
    const newest = message('Continue current work', 'model-selection')
    const unique = message('Different stage', 'model-selection')
    const history = [prior, human, newest, unique]
    const projected = projectRequestHistory(history, undefined)
    expect(projected).toEqual([human, newest, unique])
    expect(history).toHaveLength(4)
  })

  it('never removes external plugin updates or distinct Phoenix instructions', () => {
    const external = message('Same text', 'external-plugin')
    const repeat = message('Same text', 'external-plugin')
    const prior = message('Review one strategy', 'model-selection')
    const next = message('Continue implementation', 'model-selection')
    expect(projectRequestHistory([external, repeat, prior, next], undefined))
      .toEqual([external, repeat, prior, next])
  })

  it('preserves the existing short social projection and avoids reviving tools', () => {
    const human = createUserMessage({
      content: [{ type: 'text', text: 'hola' }],
      source: { kind: 'user' },
    })
    const internal = message('Continue work', 'model-selection')
    expect(projectRequestHistory([internal, human], {
      kind: 'conversational-tail',
      maxMessages: 8,
      maxChars: 12_000,
    })).toEqual([human])
  })
})

describe('resident local conversation history', () => {
  it('keeps more than eight ordinary turns without shifting their prefix', () => {
    const history = Array.from({ length: 12 }, (_, i) => createUserMessage({
      content: [{ type: 'text', text: `Human turn ${i}` }], source: { kind: 'user' },
    }))
    expect(canPreserveLocalConversationHistory(history, 'phoenix-local', 12_000)).toBe(true)
    expect(projectRequestHistory(history, undefined)).toEqual(history)
    expect(canPreserveLocalConversationHistory(history, 'openai', 12_000)).toBe(false)
    expect(canPreserveLocalConversationHistory(history, undefined, 12_000)).toBe(false)
  })

  it('preserves an attributed runtime snapshot without dropping the conversation prefix', () => {
    const snapshot = createUserMessage({
      content: [{ type: 'text', text: 'Authorized runtime profile' }],
      source: { kind: 'plugin', plugin: '@phoenix-ai/dsh-system-prompt', form: 'snapshot',
        sections: [{ name: 'profile', text: 'Authorized runtime profile' }] },
    })
    expect(canPreserveLocalConversationHistory([snapshot], 'phoenix-local', 12_000)).toBe(true)
    expect(canPreserveLocalConversationHistory([snapshot], 'phoenix-local', 1)).toBe(false)
    const external = createUserMessage({
      content: snapshot.content,
      source: { kind: 'plugin', plugin: 'external-plugin', form: 'snapshot',
        sections: [{ name: 'profile', text: 'Authorized runtime profile' }] },
    })
    expect(canPreserveLocalConversationHistory([external], 'phoenix-local', 12_000)).toBe(false)
  })

  it('retains bounded projection for large transcripts and internal notices', () => {
    const long = createUserMessage({
      content: [{ type: 'text', text: 'x'.repeat(12_001) }], source: { kind: 'user' },
    })
    expect(canPreserveLocalConversationHistory([long], 'phoenix-local', 12_000)).toBe(false)
    expect(canPreserveLocalConversationHistory([message('Continue work', 'model-selection')], 'phoenix-local', 12_000)).toBe(false)
  })
})

describe('resident local completed tool history', () => {
  const callId = CallId('inventory-call')
  const call = createAssistantMessage({
    source: { provider: 'phoenix-local', model: 'phoenix-local' },
    content: [{ type: 'tool-call', id: callId, name: 'inventory', arguments: '{"box":"orange"}' }],
  })
  const result = createToolResultMessage({
    callId, content: [{ type: 'text', text: '417 pieces' }], isError: false,
  })
  const answer = createAssistantMessage({
    source: { provider: 'phoenix-local', model: 'phoenix-local' },
    content: [{ type: 'text', text: '417 pieces' }],
  })
  const next = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hola' }] })

  it('retains the original completed tool round and its evidence on local followups', () => {
    const history = [call, result, answer, next]
    expect(canPreserveLocalConversationHistory(history, 'phoenix-local', 12_000)).toBe(true)
    expect(projectRequestHistory(history, undefined)).toEqual(history)
    expect(canPreserveLocalConversationHistory(history, 'openai', 12_000)).toBe(false)
  })

  it('rejects incomplete, mismatched, duplicate, failed and oversized tool traces', () => {
    const wrong = createToolResultMessage({
      callId: CallId('other'), content: [{ type: 'text', text: 'wrong' }], isError: false,
    })
    const failed = createToolResultMessage({
      callId, content: [{ type: 'text', text: 'failed' }], isError: true,
    })
    for (const history of [[call], [result], [call, next], [call, wrong], [call, failed],
      [call, result, result], [call, result, call, result]]) {
      expect(canPreserveLocalConversationHistory(history, 'phoenix-local', 12_000)).toBe(false)
    }
    expect(canPreserveLocalConversationHistory([call, result, answer, next], 'phoenix-local', 10)).toBe(false)
  })
})
