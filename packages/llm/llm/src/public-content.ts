import type { AssistantMessage } from './message.ts'
import type { ContentBlock, StreamChunk } from './types.ts'

// Only a protocol prefix at the start of an assistant block is structural.
// Inline examples, quoted instructions, fenced code and user turns are data.
const analysisChannel = '<|channel|>analysis<|message|>'
const tags = ['<think>', '<analysis>', '<reasoning>', analysisChannel, '<|start|>assistant' + analysisChannel]
const finalChannel = '<|channel|>final<|message|>'
const finalPrefixes = [finalChannel, '<|start|>assistant' + finalChannel]
const protocolPrefixes = [...tags, ...finalPrefixes]
const localStarts = [
  'the user ', 'user ', 'need to ', 'must ', 'el usuario ', 'debo ', 'tenemos que ',
  ...['i ', 'we '].flatMap(subject => ['must ', 'should ', 'need to ', 'have to ', 'can only '].map(verb => subject + verb)),
]
const lead = /^(?:(?:ok(?:ay)?|so|first|alright|bien)[,.!:\s]+)?/iu
const task = /^(?:(?:the )?user (?:wants|asks|requested|is asking|said)|el usuario (?:quiere|pide|solicita))\b/iu
const direction = /(?:^|[.!?:\n]\s*)(?:(?:i|we) (?:must|should|need to|have to|can only)|need to|must|debo|tenemos que)\s+/iu
const operation = /^(?:(?:first|now|only) )?(?:call|invoke|use|select|search for|look up|llamar|usar|invocar)\b/iu
const toolReference = /^.{0,90}\b(?:tools?|function|tool_search|[a-z]+_\w+|herramienta|función)\b/iu
const responseRule = /^(?:(?:first|now|only) )?(?:answer|respond|reply|responder|contestar) (?:only )?(?:in |en )/iu
const promptRule = /^(?:follow|obey|respect|seguir) (?:the |las? )?(?:system|developer|instructions|instrucciones)\b/iu
const disclosureRule = /^(?:not |never )?(?:reveal|mention|expose) (?:the |my )?(?:system prompt|internal|reasoning)\b/iu

// Some local adapters put editorial imperatives after a third-person task
// recap without an explicit first-person subject. Count independent directives
// only in prose, never inside quotations, Markdown examples or documentation.
const quoted = /“[^”]*”|«[^»]*»|"[^"]*"|‘[^’]*’|(?:^|\s)'[^'\n]+'|\x60[^\x60]*\x60/gu
const answerStyle = /^(?:answer|respond|reply|contesta|responde)\s+(?:briefly|concisely|directly|accurately|brevemente|con brevedad)\b/iu
const keepStyle = /^(?:keep (?:it|the (?:answer|response)) (?:short|concise|brief)|mantén (?:la respuesta|esto) breve)\b/iu
const privacyAction = /\b(?:without (?:revealing|sharing|disclosing)|(?:do not|never) (?:reveal|share|disclose)|sin revelar|no reveles)\b/iu
const privateSubject = /\b(?:(?:internal|system|developer|hidden) (?:prompts?|instructions?)|(?:mensajes|instrucciones) intern[oa]s)\b/iu

function editorialPlan(text: string): boolean {
  if (/(?:\x60{3}|~~~|^\s*>)/mu.test(text)) return false
  const clauses = text.replace(quoted, '…').split(/(?:[.?!;]\s+|\n+)/u).slice(1).map(s => s.trim())
  const answer = clauses.findIndex(clause => answerStyle.test(clause))
  if (answer < 0) return false
  const instructions = clauses.slice(answer)
  if (instructions.some(clause => privacyAction.test(clause) && privateSubject.test(clause))) return true
  // Without a privacy directive, require a second, terminal style command.
  return instructions.length === 2 && keepStyle.test(instructions[1] ?? '')
}

function localPlan(value: string, tool: boolean): boolean {
  const text = value.slice(0, 1024).replace(lead, '')
  const intent = task.test(text)
  if (intent && tool && editorialPlan(text)) return true
  const instruction = direction.exec(text)
  if (!instruction || !intent && instruction.index !== 0) return false
  const action = text.slice(instruction.index + instruction[0].length)
  if (!tool && !intent) return false
  if (responseRule.test(action) || promptRule.test(action) || disclosureRule.test(action)) return true
  // A plain first-person explanation about needing a tool may be public.
  const verb = operation.exec(action)
  return !!verb && toolReference.test(action.slice(verb[0].length))
    && (intent || !/^use (?:a|the) tool (?:to|for)\b/iu.test(action))
}

/** Classify assistant prose only. Never infer visibility from the language of a response.
 * @param raw - Complete assistant text block as produced by the model.
 * @param provider - Provider provenance used by the conservative local heuristic.
 * @param tool - Whether the current step includes a tool call.
 * @returns Text that belongs on the public assistant surface.
 */
export function publicProse(raw: string, provider: string | undefined, tool: boolean): string {
  let text = raw
  const local = provider === 'phoenix-local'
  while (true) {
    const trimmed = text.trimStart()
    if (!trimmed.startsWith('<')) break
    const start = trimmed.slice(0, 64).toLowerCase()
    const final = finalPrefixes.find(item => start.startsWith(item))
    if (final) return trimmed.slice(final.length).trimStart()
    const tag = tags.find(item => start.startsWith(item))
    if (!tag) break
    const closing = tag.endsWith(analysisChannel) ? /<\|end\|>/iu
      : tag === '<think>' ? /<\/think>/iu : tag === '<analysis>' ? /<\/analysis>/iu : /<\/reasoning>/iu
    const close = closing.exec(trimmed)
    if (!close) return ''
    text = trimmed.slice(close.index + close[0].length).trimStart()
  }
  if (!local || !localPlan(text.trimStart(), tool)) return text
  // A provider may concatenate its final channel to an unmarked local note.
  const final = text.indexOf(finalChannel)
  return final < 0 ? '' : text.slice(final + finalChannel.length).trimStart()
}

/** Read-only backstop for old sessions, including disconnected Android clients.
 * @param message - Materialized assistant message in engine history.
 * @returns Independent list of projected public content blocks.
 */
export function publicBlocks(message: AssistantMessage): ContentBlock[] {
  const tool = message.content.some(b => b.type === 'tool-call')
  return message.content.map((block) => {
    if (block.type === 'reasoning') return { type: 'reasoning', text: '' }
    if (block.type !== 'text') return block
    const text = publicProse(block.text, message.source.provider, tool)
    return text === block.text ? block : { type: 'text', text }
  })
}

function pendingPrefix(raw: string, local: boolean): boolean {
  const text = raw.trimStart().slice(0, 128).toLowerCase()
  if (protocolPrefixes.some(t => t.startsWith(text) || text.startsWith(t))) return true
  if (!local) return false
  if (['ok', 'okay', 'so', 'first', 'alright', 'bien'].some(t => t.startsWith(text))) return true
  const stem = text.replace(lead, '')
  return localStarts.some(p => p.startsWith(stem) || stem.startsWith(p))
}

function toolBoundary(chunk: StreamChunk): boolean {
  return chunk.type === 'tool-call-delta' || chunk.type === 'block-start' && chunk.blockType === 'tool-call'
    || chunk.type === 'block-end' && chunk.block.type === 'tool-call'
    || chunk.type === 'finish' && chunk.reason.kind === 'tool-calls'
}

/**
 * Run before language repair, logging and assembly. Hold only ambiguous prefixes
 * until a native tool or final boundary. A private block stays typed reasoning
 * for the engine. No speculative text delta is sent and then retracted.
 * @param input - Adapter stream before language repair and assembly.
 * @param provider - Provider identity for local-specific conservative classification.
 * @returns Async stream with private planning separated from public text.
 */
export async function* classifyAssistantStream(
  input: AsyncIterable<StreamChunk>, provider: string,
): AsyncGenerator<StreamChunk> {
  const pending = new Map<number, { raw: string; ended: boolean }>()
  const released = new Set<number>()
  const closed = new Set<number>()
  let tool = false
  let changed = false
  function* flush(): Generator<StreamChunk> {
    for (const [index, { raw, ended }] of pending) {
      const text = publicProse(raw, provider, tool)
      if (text !== raw) changed = true
      if (!text && raw) {
        yield { type: 'block-end', index, block: { type: 'reasoning', text: raw } }
      } else {
        if (text) yield { type: 'text-delta', index, text }
        if (ended) yield { type: 'block-end', index, block: { type: 'text', text } }
      }
    }
    pending.clear()
  }
  for await (const chunk of input) {
    if (toolBoundary(chunk)) {
      tool = true
      yield* flush()
    } else if (chunk.type === 'finish') yield* flush()
    if (chunk.type === 'text-delta' && closed.has(chunk.index)) continue
    if (chunk.type === 'text-delta' && !released.has(chunk.index)) {
      const value = pending.get(chunk.index) ?? { raw: '', ended: false }
      value.raw += chunk.text
      if (pendingPrefix(value.raw, provider === 'phoenix-local')) {
        pending.set(chunk.index, value)
        continue
      }
      pending.delete(chunk.index)
      released.add(chunk.index)
      yield { ...chunk, text: value.raw }
      continue
    }
    if (chunk.type === 'block-end' && chunk.block.type === 'text') {
      const raw = chunk.block.text
      if (closed.has(chunk.index)) continue
      closed.add(chunk.index)
      if (pending.has(chunk.index) || !released.has(chunk.index) && pendingPrefix(raw, provider === 'phoenix-local')) {
        pending.set(chunk.index, { raw, ended: true })
        continue
      }
      // An authoritative block can differ from already emitted benign deltas.
      const safe = publicProse(raw, provider, tool)
      if (safe !== raw) {
        changed = true
        yield { ...chunk, block: safe ? { type: 'text', text: safe } : { type: 'reasoning', text: raw } }
        continue
      }
    }
    if (chunk.type === 'finish' && changed) yield { type: 'finish', reason: chunk.reason }
    else yield chunk
  }
  yield* flush()
}
