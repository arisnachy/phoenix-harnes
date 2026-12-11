import { describe, expect, it } from 'vitest'
import { createAssistantMessage, createUserMessage } from '@phoenix-ai/dsh-llm'
import { largestSectionSizes, tokenInputInventory } from '../src/token-audit.ts'

describe('privacy-safe token input audit', () => {
  it('ranks and bounds instruction contributors without storing their text', () => {
    const sections = Array.from({ length: 10 }, (_, i) => ({ name: 'tool:fixture-' + String(i), text: 'private'.repeat(i + 1) }))
    const sizes = largestSectionSizes([...sections, { name: 'invalid name', text: 'private'.repeat(100) }])
    expect(sizes.split(';')).toHaveLength(8)
    expect(sizes.split(';')[0]).toBe('tool:fixture-9=70')
    expect(sizes).not.toContain('private')
    expect(sizes).not.toContain('invalid')
  })
  it('separates model content from duplicated runtime snapshot provenance', () => {
    const text = 'Private observation '.repeat(1000)
    const snapshot = createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'plugin', plugin: '@phoenix-ai/dsh-system-prompt',
        form: 'snapshot', sections: [{ name: 'hardness:reality-context', text }] },
    })
    const inventory = tokenInputInventory('Full authored intelligence', [], [snapshot])
    expect(inventory.modelHistoryChars).toBe(JSON.stringify({ role: snapshot.role, content: snapshot.content }).length)
    expect(inventory.modelRuntimeContextChars).toBe(inventory.modelHistoryChars)
    expect(inventory.historyMetadataChars).toBeGreaterThanOrEqual(text.length)
    expect(inventory.approximateModelInputTokens).toBeLessThan(inventory.approximateInputTokens)
    expect(JSON.stringify(inventory)).not.toContain('Private observation')
  })

  it('attributes system, schemas, history and runtime memory without exposing private text', () => {
    const secret = 'private-clinical-token-example'
    const messages = [
      createUserMessage({ content: [{ type: 'text', text: secret }], source: { kind: 'user' } }),
      createAssistantMessage({
        content: [{ type: 'text', text: 'response' }],
        source: { provider: 'mock', model: 'mock' },
      }),
      createUserMessage({
        content: [{ type: 'text', text: 'previous validated memory' }],
        source: { kind: 'plugin', plugin: '@phoenix-ai/dsh-system-prompt' },
      }),
    ]
    const inventory = tokenInputInventory('system instruction', [
      { name: 'read', description: 'File read tool', parameters: {} },
    ], messages)
    expect(inventory.systemChars).toBe('system instruction'.length)
    expect(inventory.toolCount).toBe(1)
    expect(inventory.messageCount).toBe(3)
    expect(inventory.humanChars).toBeGreaterThan(0)
    expect(inventory.assistantChars).toBeGreaterThan(0)
    expect(inventory.runtimeContextChars).toBeGreaterThan(0)
    expect(inventory.historyChars).toBe(
      inventory.humanChars + inventory.assistantChars + inventory.toolResultChars
      + inventory.runtimeContextChars + inventory.otherHistoryChars,
    )
    expect(inventory.approximateInputTokens).toBeGreaterThan(0)
    expect(JSON.stringify(inventory)).not.toContain(secret)
  })
})
