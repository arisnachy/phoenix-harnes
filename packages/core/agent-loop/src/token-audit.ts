/** Privacy-safe request size inventory. No prompt text, arguments or secrets are logged. */
import type { Message } from '@phoenix-ai/dsh-llm'

/** Name/size attribution only, bounded to the eight largest registered sections.
 * @param sections - Rendered named contributions, never persisted as text.
 * @returns Compact numeric inventory suitable for local telemetry.
 */
export function largestSectionSizes(sections: readonly { name: string; text: string }[]): string {
  return sections.filter(section => /^[A-Za-z0-9_.:/-]{1,64}$/u.test(section.name) && section.text.length > 0)
    .map(section => ({ name: section.name, chars: section.text.length }))
    .sort((a, b) => b.chars - a.chars)
    .slice(0, 8)
    .map(section => section.name + '=' + String(section.chars)).join(';')
}

export interface TokenInputInventory {
  readonly systemChars: number
  readonly schemaChars: number
  readonly historyChars: number
  /** Serialized role and content only; excludes duplicated provenance metadata. */
  readonly modelHistoryChars: number
  readonly modelRuntimeContextChars: number
  readonly historyMetadataChars: number
  readonly approximateModelInputTokens: number
  readonly humanChars: number
  readonly assistantChars: number
  readonly toolResultChars: number
  readonly runtimeContextChars: number
  readonly otherHistoryChars: number
  readonly messageCount: number
  readonly toolCount: number
  /** Rough size comparison, NOT a provider token count or billing measurement. */
  readonly approximateInputTokens: number
}

/**
 * Count request component sizes without retaining any model-visible content.
 * @param system - Fully rendered system prompt.
 * @param tools - Complete wire tool schemas for this model step.
 * @param messages - Model-visible conversation history after projection.
 * @returns Size breakdown and rough, non-billing token estimate.
 */
export function tokenInputInventory(
  system: string,
  tools: readonly unknown[],
  messages: readonly Message[],
): TokenInputInventory {
  let humanChars = 0
  let assistantChars = 0
  let toolResultChars = 0
  let runtimeContextChars = 0
  let otherHistoryChars = 0
  let modelHistoryChars = 0
  let modelRuntimeContextChars = 0
  for (const message of messages) {
    const size = JSON.stringify(message).length
    const modelSize = JSON.stringify({ role: message.role, content: message.content }).length
    modelHistoryChars += modelSize
    if (message.content.some(block => block.type === 'tool-result')) toolResultChars += size
    else if (message.source.kind === 'user') humanChars += size
    else if (message.source.kind === 'model') assistantChars += size
    else if (message.source.kind === 'plugin'
      && message.source.plugin === '@phoenix-ai/dsh-system-prompt') {
      runtimeContextChars += size
      modelRuntimeContextChars += modelSize
    }
    else otherHistoryChars += size
  }
  const schemaChars = tools.reduce<number>((sum, schema) => sum + JSON.stringify(schema).length, 0)
  const historyChars = humanChars + assistantChars + toolResultChars + runtimeContextChars + otherHistoryChars
  return {
    systemChars: system.length,
    schemaChars,
    historyChars,
    modelHistoryChars,
    modelRuntimeContextChars,
    historyMetadataChars: Math.max(0, historyChars - modelHistoryChars),
    approximateModelInputTokens: Math.ceil((system.length + schemaChars + modelHistoryChars) / 4),
    humanChars,
    assistantChars,
    toolResultChars,
    runtimeContextChars,
    otherHistoryChars,
    messageCount: messages.length,
    toolCount: tools.length,
    approximateInputTokens: Math.ceil((system.length + schemaChars + historyChars) / 4),
  }
}
