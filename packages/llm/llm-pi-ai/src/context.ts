/**
 * Harness request-history conversion into pi-ai's Context vocabulary.
 *
 * @module dsh-llm-pi-ai/context
 */

import { CallId, contentHasFile, contentHasImage, LlmError, offloadRequestImagesWithPolicy, requestImageHandleText } from '@phoenix-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, Message } from '@phoenix-ai/dsh-llm'
import type {
  AttachmentId,
  AttachmentStore,
  FileAttachmentRef,
  ImageAttachmentRef,
  ImageRequestPolicy,
  RequestImageAttachment,
  StoredFileAttachment,
  TextAttachmentPage,
} from '@phoenix-ai/dsh-attachment'
import {
  isTextFile, MAX_LOCAL_PAGED_FILE_BYTES, MAX_TEXT_ATTACHMENT_PAGE_BYTES, projectFileContent, readTextAttachmentPage,
} from '@phoenix-ai/dsh-attachment'
import type { Context as PiContext, ImageContent, Message as PiMessage, TextContent, Tool as PiTool } from '@earendil-works/pi-ai'
import { toPiAssistant } from './replay.ts'
import {
  DEFAULT_MAX_INLINE_FILE_BYTES,
  DEFAULT_REQUEST_IMAGE_MAX_BYTES,
  DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET,
} from './config.ts'

const ESTIMATED_CHARS_PER_TOKEN = 4
const ESTIMATED_IMAGE_CHARS = 4800
const PI_CONTEXT_SAFETY_TOKENS = 4096
const MAX_RESPONSE_RESERVE_TOKENS = 4096
const PRESSURE_TOOL_DESCRIPTION_MAX_CHARS = 160
const PRESSURE_SKILL_CATALOG_MAX_CHARS = 12_000
/** Bound optional conversation history in the text-only fallback. */
const LOCAL_LITE_HISTORY_BUDGET_TOKENS = 1_024
const SCHEMA_DECORATION_KEYS = new Set([
  'description',
  'title',
  '$comment',
  'examples',
  'example',
])

/** JSON stringify that cannot fail request budgeting on an exotic schema value. */
function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

/**
 * Tool definitions are immutable catalog values throughout a request
 * lifecycle. Cache serialized size by identity so every busy-turn admission
 * does not stringify the same large schemas repeatedly on the browser/host
 * critical path.
 */
const JSON_CHAR_LENGTH_CACHE = new WeakMap<object, number>()

function safeJsonCharLength(value: unknown): number {
  if (typeof value !== 'object' || value === null) return safeJsonStringify(value).length
  const cached = JSON_CHAR_LENGTH_CACHE.get(value)
  if (cached !== undefined) return cached
  const length = safeJsonStringify(value).length
  JSON_CHAR_LENGTH_CACHE.set(value, length)
  return length
}

function estimateToolsChars(tools: NonNullable<GenerateOptions['tools']>): number {
  let chars = 2
  for (const tool of tools) chars += safeJsonCharLength(tool) + 1
  return chars
}

const READ_ATTACHMENT_PAGE = 'read_attachment_page'
const LOCAL_FILE_SCAN_CONCURRENCY = 2

const CONTENT_BLOCKS_CHAR_CACHE = new WeakMap<object, number>()
const CAPPED_CONTENT_BLOCKS_CHAR_CACHE = new WeakMap<object, { cap: number; local: boolean; chars: number }>()

function usesBoundedTextPage(ref: FileAttachmentRef, cap: number | undefined): cap is number {
  return cap !== undefined && Number.isSafeInteger(cap) && cap >= 4
    && cap <= MAX_TEXT_ATTACHMENT_PAGE_BYTES && cap < ref.bytes && isTextFile(ref)
}

// Keep PDF, Office, and text on their established paths. Opaque .bin uploads
// use only the printable fallback, which can operate on a bounded prefix.
function usesBoundedBinaryPreview(ref: FileAttachmentRef, cap: number | undefined): cap is number {
  return cap !== undefined && Number.isSafeInteger(cap) && cap >= 4 && cap <= 4_096 && cap < ref.bytes
    && ref.mediaType.toLowerCase() === 'application/octet-stream' && /\.bin$/iu.test(ref.name ?? '')
}

function binaryPreviewNotice(cap: number, bytes: number): string {
  return `[binary preview: inspected bytes [0, ${cap}) of ${bytes}; remaining bytes not inspected]\n`
}

const NO_BINARY_PREVIEW_TEXT = 'No printable text extracted from this prefix.'

function estimateContentBlocksChars(
  blocks: readonly ContentBlock[], maxInlineFileBytes?: number, local = false,
): number {
  const capped = maxInlineFileBytes === undefined ? undefined : CAPPED_CONTENT_BLOCKS_CHAR_CACHE.get(blocks)
  const cached = maxInlineFileBytes === undefined
    ? CONTENT_BLOCKS_CHAR_CACHE.get(blocks)
    : capped?.cap === maxInlineFileBytes && capped.local === local ? capped.chars : undefined
  if (cached !== undefined) return cached
  let chars = 0
  for (const block of blocks) {
    switch (block.type) {
      case 'text':
      case 'reasoning':
        chars += block.text.length
        break
      case 'image':
        chars += ESTIMATED_IMAGE_CHARS
        break
      case 'file': {
        const ref = block.attachment
        if (usesBoundedTextPage(ref, maxInlineFileBytes)) {
          // UTF-8 decoded text cannot have more UTF-16 code units than source bytes.
          // Include the exact upper-bound wrapper and truncation receipt as well.
          chars += maxInlineFileBytes + filePreviewHeading(ref).length
            + `\n[file preview: ${filePreviewRange(maxInlineFileBytes, ref.bytes)}]\n`.length
        } else if (local && usesBoundedBinaryPreview(ref, maxInlineFileBytes)) {
          chars += filePreviewHeading(ref).length + binaryPreviewNotice(maxInlineFileBytes, ref.bytes).length
            + Math.max(maxInlineFileBytes, NO_BINARY_PREVIEW_TEXT.length) + 1
        } else {
          chars += Math.min(ref.bytes, DEFAULT_MAX_INLINE_FILE_BYTES)
        }
        break
      }
      case 'tool-call':
        chars += block.name.length + block.arguments.length
        break
      case 'tool-result':
        chars += estimateContentBlocksChars(block.content, maxInlineFileBytes, local)
        break
      default:
        break
    }
  }
  if (maxInlineFileBytes === undefined) CONTENT_BLOCKS_CHAR_CACHE.set(blocks, chars)
  else CAPPED_CONTENT_BLOCKS_CHAR_CACHE.set(blocks, { cap: maxInlineFileBytes, local, chars })
  return chars
}

/**
 * Reserve one share of the local input window for text previews, not one
 * share per attachment. Small uploads consume their actual bytes first.
 * @param messages - Request history before local fitting.
 * @param contextWindow - Currently admitted model context in tokens.
 * @param configuredCap - Provider's upper bound for one inline file.
 * @returns The shared per-file cap; preflight still evaluates wrappers and tool history.
 */
export function resolvePhoenixLocalFilePreviewCap(
  messages: readonly Message[], contextWindow: number, configuredCap: number,
): number {
  const budget = Math.min(4_096, Math.max(4, Math.floor(contextWindow / 8)))
  const maximum = Math.min(configuredCap, budget)
  const sizes: number[] = []
  for (const message of messages) {
    if (message.role !== 'user') continue
    for (const block of message.content) {
      if (block.type === 'file' && isTextFile(block.attachment)) sizes.push(block.attachment.bytes)
    }
  }
  if (sizes.length <= 1) return maximum
  sizes.sort((a, b) => a - b)
  let remaining = budget
  for (const [i, bytes] of sizes.entries()) {
    const share = Math.min(maximum, Math.max(4, Math.floor(remaining / (sizes.length - i))))
    // All later files are at least this large, so this cap spends the
    // remaining share evenly without letting one file use the whole window.
    if (bytes > share) return share
    remaining -= bytes
  }
  return maximum
}

/**
 * Conservative request-size estimate using the same 4-chars/token convention
 * pi-ai 0.82.x uses before it clamps maxTokens to remaining context.
 * @param options - fully assembled harness request before adapter conversion.
 * @param maxInlineFileBytes - Explicit local text page cap; omitted for default full-file accounting.
 * @returns estimated request-context tokens including system, messages, and tool schemas.
 */
export function estimateGenerateOptionsTokens(options: GenerateOptions, maxInlineFileBytes?: number): number {
  let chars = options.system?.length ?? 0
  for (const message of options.messages) {
    chars += estimateContentBlocksChars(message.content, maxInlineFileBytes, options.provider === 'phoenix-local')
  }
  if (maxInlineFileBytes !== undefined && options.provider === 'phoenix-local') {
    const active = options.messages.findLast(isLocalObjective)
    if (active?.role === 'user' && active.source.kind === 'user') {
      let fileIndex = 0
      for (const block of active.content) {
        if (block.type !== 'file') continue
        fileIndex++
        const ref = block.attachment
        // Admission may drop the tool menu before projection; reserve a
        // cursor only on uploads that could actually get one this turn.
        if (ref.bytes <= MAX_LOCAL_PAGED_FILE_BYTES && usesBoundedTextPage(ref, maxInlineFileBytes)) {
          chars += filePageHint(fileIndex, maxInlineFileBytes).length
        }
      }
    }
  }
  if (options.tools !== undefined && options.tools.length > 0) {
    chars += estimateToolsChars(options.tools)
  }
  return Math.ceil(chars / ESTIMATED_CHARS_PER_TOKEN)
}

const COMPACT_SCHEMA_CACHE = new WeakMap<object, unknown>()

function compactSchemaForPressure(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value
  const cached = COMPACT_SCHEMA_CACHE.get(value)
  if (cached !== undefined) return cached

  if (Array.isArray(value)) {
    const compacted = value.map(compactSchemaForPressure)
    COMPACT_SCHEMA_CACHE.set(value, compacted)
    return compacted
  }

  // Visit only schema positions. A property named "description", "title",
  // or "examples" is an argument, not annotation; enum/const/default values
  // can also be arbitrary objects and must remain lossless.
  const maps = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies'])
  const children = new Set(['items', 'additionalItems', 'additionalProperties', 'unevaluatedProperties', 'unevaluatedItems',
    'contains', 'not', 'if', 'then', 'else', 'propertyNames', 'allOf', 'anyOf', 'oneOf', 'prefixItems'])
  const compacted = Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
    if (SCHEMA_DECORATION_KEYS.has(key)) return []
    if (maps.has(key) && typeof child === 'object' && child !== null && !Array.isArray(child)) {
      return [[key, Object.fromEntries(Object.entries(child).map(([name, schema]) => [name, compactSchemaForPressure(schema)]))]]
    }
    return [[key, children.has(key) ? compactSchemaForPressure(child) : child]]
  }))
  COMPACT_SCHEMA_CACHE.set(value, compacted)
  return compacted
}

function boundedToolDescription(value: string): string {
  if (value.length <= PRESSURE_TOOL_DESCRIPTION_MAX_CHARS) return value
  return value.slice(0, PRESSURE_TOOL_DESCRIPTION_MAX_CHARS - 1).trimEnd() + '…'
}

type GenerateTool = NonNullable<GenerateOptions['tools']>[number]

interface CachedPressureTool {
  readonly description: string
  readonly parameters: unknown
  readonly compacted: GenerateTool
}

const COMPACT_TOOL_CACHE = new WeakMap<object, CachedPressureTool>()

function compactToolForPressure(tool: GenerateTool): GenerateTool {
  const cached = COMPACT_TOOL_CACHE.get(tool)
  if (cached !== undefined
    && cached.description === tool.description
    && cached.parameters === tool.parameters) {
    return cached.compacted
  }
  const compacted: GenerateTool = {
    name: tool.name,
    description: boundedToolDescription(tool.description),
    parameters: compactSchemaForPressure(tool.parameters) as Record<string, unknown>,
  }
  COMPACT_TOOL_CACHE.set(tool, {
    description: tool.description,
    parameters: tool.parameters,
    compacted,
  })
  return compacted
}

function compactToolsForPressure(
  tools: NonNullable<GenerateOptions['tools']>,
): NonNullable<GenerateOptions['tools']> {
  return tools.map(compactToolForPressure)
}

function compactSkillCatalogMessage(message: Message): Message {
  const source = message.source as unknown as { kind?: unknown; entries?: unknown }
  if (message.content[0]?.type === 'text' && message.content[0].text.startsWith('<system-reminder>Available task skills: ')) return message
  if (source.kind !== 'skill-catalog' || !Array.isArray(source.entries)) return message
  const names = source.entries.flatMap((entry): string[] => {
    if (typeof entry !== 'object' || entry === null) return []
    const name = (entry as { name?: unknown }).name
    return typeof name === 'string' && name.length > 0 ? [name] : []
  })
  if (names.length === 0) return message

  const lines: string[] = []
  let chars = 0
  for (const name of names) {
    const line = '- `' + name + '`'
    if (chars + line.length + 1 > PRESSURE_SKILL_CATALOG_MAX_CHARS) break
    lines.push(line)
    chars += line.length + 1
  }
  const omitted = names.length - lines.length
  const text = [
    '<system-reminder>',
    'Available skills (compact index used because this model has limited request context):',
    '<available_skills>',
    ...lines,
    '</available_skills>',
    ...(omitted > 0 ? [String(omitted) + ' additional skills are omitted from this compact index.'] : []),
    'Call the `skill` tool with an exact listed name when one clearly applies. Full skill instructions are loaded only on demand.',
    '</system-reminder>',
  ].join('\n')
  return { ...message, content: [{ type: 'text', text }] }
}

function compactAuxiliaryContextForPressure(options: GenerateOptions): GenerateOptions {
  return {
    ...options,
    messages: options.messages.map(compactSkillCatalogMessage),
    ...(options.tools === undefined ? {} : { tools: compactToolsForPressure(options.tools) }),
  }
}


const CORE_PRESSURE_TOOL = /(?:skill|read|write|edit|search|grep|bash|pwsh|shell|computer|browser|web|todo|subagent)/iu

function toolNamesUsedInMessages(messages: readonly Message[]): Set<string> {
  const names = new Set<string>()
  const visit = (blocks: readonly ContentBlock[]): void => {
    for (const block of blocks) {
      if (block.type === 'tool-call') names.add(block.name)
      else if (block.type === 'tool-result') visit(block.content)
    }
  }
  for (const message of messages) visit(message.content)
  return names
}

/** Recognize a human request or a host-issued scheduled objective, never a generic tool or plugin notice. */
function isLocalObjective(message: Message): boolean {
  if (message.role !== 'user') return false
  const source = message.source
  return source.kind === 'user' || (source.kind === 'plugin' && source.plugin === 'hardness-adapters'
    && source.form === 'notice' && /^(?:Scheduled task:|Condition met:)/u.test(source.summary))
}

/** Prioritize the latest successful discovery that selected at least one tool.
 * Empty or errored follow-up searches leave earlier selections eligible.
 * This only ranks schemas already admitted by the scoped registry.
 */
function recentlyDiscoveredTools(messages: readonly Message[]): Set<string> {
  const current = messages.findLastIndex(isLocalObjective)
  const active = messages.slice(Math.max(0, current))
  const calls = new Set<string>()
  for (const message of active) {
    for (const block of message.content) {
      if (block.type === 'tool-call' && block.name === 'tool_search') calls.add(block.id)
    }
  }
  for (const message of [...active].reverse()) {
    for (const block of [...message.content].reverse()) {
      if (block.type !== 'tool-result' || block.isError === true || !calls.has(block.toolCallId)) continue
      const raw = block.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('')
      if (raw.length > 12_000) continue
      try {
        const receipt: unknown = JSON.parse(raw)
        if (typeof receipt !== 'object' || receipt === null || !('tools' in receipt) || !Array.isArray(receipt.tools)) continue
        const names = receipt.tools.flatMap((entry: unknown): string[] => {
          if (typeof entry !== 'object' || entry === null || !('name' in entry) || typeof entry.name !== 'string') return []
          if ('requiresExact' in entry && entry.requiresExact === true) return []
          return [entry.name]
        })
        if (names.length > 0) return new Set(names)
      } catch { /* Non-JSON or failed discovery gives no ranking hint. */ }
    }
  }
  return new Set()
}

function latestUserText(messages: readonly Message[], local = false): string {
  const latest = messages.findLast(local ? isLocalObjective : message => message.role === 'user' && message.source.kind === 'user')
    ?? messages.findLast(message => message.role === 'user' && message.source.kind !== 'tool'
      && !(message.source.kind === 'plugin' && message.source.plugin === '@phoenix-ai/dsh-system-prompt')
      && !isAuxiliarySkillCatalog(message))
  return latest?.content.filter(block => block.type === 'text').map(block => block.text).join(' ').toLowerCase() ?? ''
}

function selectToolsForPressureBudget(options: GenerateOptions, inputBudgetTokens: number, maxInlineFileBytes?: number): GenerateOptions {
  const tools = options.tools ?? []
  if (tools.length === 0) return options
  const withoutTools: GenerateOptions = { ...options, tools: [] }
  const baseTokens = estimateGenerateOptionsTokens(withoutTools, maxInlineFileBytes)
  const availableChars = Math.max(0, (inputBudgetTokens - baseTokens) * ESTIMATED_CHARS_PER_TOKEN)
  if (availableChars <= 2) return withoutTools

  const query = latestUserText(options.messages, options.provider === 'phoenix-local')
  const used = toolNamesUsedInMessages(options.messages)
  const recent = options.provider === 'phoenix-local' ? recentlyDiscoveredTools(options.messages) : new Set<string>()
  const words = new Set(query.match(/[\p{L}\p{N}_-]{3,}/gu) ?? [])
  const ranked = tools.map((tool, index) => {
    const name = tool.name.toLowerCase()
    const description = tool.description.toLowerCase()
    let score = used.has(tool.name) ? 10_000 : 0
    if (options.provider === 'phoenix-local') {
      if (tool.name === 'tool_search') score += 100_000
      else if (recent.has(tool.name)) score += 80_000
      else if (tool.name === 'skill_search') score += 60_000
      else if (tool.name === 'run_code') score += 50_000
    }
    if (query.includes(name)) score += 2_000
    if (CORE_PRESSURE_TOOL.test(tool.name)) score += 500
    for (const word of words) {
      if (name.includes(word)) score += 200
      else if (description.includes(word)) score += 20
    }
    return { tool, index, score, chars: safeJsonCharLength(tool) + 1 }
  }).sort((left, right) => right.score - left.score || left.index - right.index)

  const selected: { tool: NonNullable<GenerateOptions['tools']>[number]; index: number }[] = []
  let chars = 2
  for (const candidate of ranked) {
    if (chars + candidate.chars > availableChars) continue
    selected.push({ tool: candidate.tool, index: candidate.index })
    chars += candidate.chars
  }
  selected.sort((left, right) => left.index - right.index)
  return { ...options, tools: selected.map(entry => entry.tool) }
}

/** Result of fitting one request to a model's safe input budget. */
export interface ContextBudgetFit {
  /** Request representation to convert and send. */
  options: GenerateOptions
  /** Estimated input tokens after any request-only compaction. */
  estimatedTokens: number
  /** Maximum estimated input that still preserves pi-ai safety plus reply room. */
  inputBudgetTokens: number
  /** Smaller local reply ceiling when needed to admit a complete request. */
  localReducedOutputTokens?: number
  /** Whether request-only compaction was applied. */
  compacted: boolean
}

/**
 * Reserve useful answer room before pi-ai applies its own context clamp.
 *
 * This does not mutate durable conversation state. Under pressure it only
 * compacts model-facing skill-catalog prose and schema documentation; tool
 * names, argument structure, user messages, system instructions and history
 * remain intact.
 * @param options - fully assembled request before provider conversion.
 * @param contextWindow - model context capacity used by pi-ai for request clamping.
 * @param desiredMaxOutput - caller/model output budget before context-based clamping.
 * @returns the request representation to send plus its estimated safe-budget facts.
 */
export function fitGenerateOptionsToContext(
  options: GenerateOptions,
  contextWindow: number,
  desiredMaxOutput: number,
): ContextBudgetFit {
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) {
    return {
      options,
      estimatedTokens: estimateGenerateOptionsTokens(options),
      inputBudgetTokens: Number.POSITIVE_INFINITY,
      compacted: false,
    }
  }
  // A fixed 4096-token safety allowance completely starved 4096-token
  // local models: even "hola" was assigned a one-token input budget.
  // Scale safety/output reserves for small contexts while retaining the
  // existing 4096-token guard on large cloud models.
  const capacity = Math.floor(contextWindow)
  const safetyReserve = Math.min(PI_CONTEXT_SAFETY_TOKENS, Math.floor(capacity / 8))
  const responseReserve = Math.min(
    Math.max(0, Math.floor(desiredMaxOutput)),
    MAX_RESPONSE_RESERVE_TOKENS,
    Math.floor(capacity / 4),
  )
  const inputBudgetTokens = Math.max(
    1,
    capacity - safetyReserve - responseReserve,
  )
  const estimatedTokens = estimateGenerateOptionsTokens(options)
  if (estimatedTokens <= inputBudgetTokens) {
    return { options, estimatedTokens, inputBudgetTokens, compacted: false }
  }

  const compactedOptions = compactAuxiliaryContextForPressure(options)
  const compactedTokens = estimateGenerateOptionsTokens(compactedOptions)
  if (compactedTokens <= inputBudgetTokens) {
    return {
      options: compactedOptions,
      estimatedTokens: compactedTokens,
      inputBudgetTokens,
      compacted: true,
    }
  }

  const budgetedOptions = selectToolsForPressureBudget(compactedOptions, inputBudgetTokens)
  return {
    options: budgetedOptions,
    estimatedTokens: estimateGenerateOptionsTokens(budgetedOptions),
    inputBudgetTokens,
    compacted: true,
  }
}
/**
 * A 2B, 4K-window model cannot ingest the full agent harness transcript.
 * When an oversized request is a new, ordinary text turn, use a separate
 * explicitly TEXT-ONLY local conversation envelope. The model receives no
 * tools or old system/plugin instructions it cannot fully honor, and cannot
 * claim agentic operations. A current tool cycle or attachment must instead
 * use the normal fit/error path: never truncate a pending tool result or
 * the user's actual request.
 */
const LOCAL_LITE_SYSTEM = [
  'You are Phoenix Local, a brief offline conversational assistant.',
  'This turn uses a reduced view of recent conversation, not full agent memory.',
  'You have no tool, file, browser, or system access in this lightweight turn.',
  'Never claim to perform an action, see an unprovided file, or remember omitted details.',
  'If a task requires tools, full history or long context, explain that the user',
  'should use a lightweight agent preset or a larger/cloud model.',
  'Answer the latest user request concisely in its language.',
].join(' ')

function isAuxiliarySkillCatalog(message: Message): boolean {
  // Skill-catalog is a runtime-augmented source not yet in the core Source union.
  return (message.source as { kind?: unknown }).kind === 'skill-catalog'
}

function isPlainLocalTextMessage(message: Message): boolean {
  if (message.role !== 'user' && message.role !== 'assistant') return false
  if (isAuxiliarySkillCatalog(message) || message.source.kind === 'tool') return false
  return message.content.length > 0
    && message.content.every(block => block.type === 'text')
}

/**
 * Bound the response sent over the local wire using the selected model's window.
 * @param contextWindow - Effective context limit of the selected local model.
 * @param desiredMaxOutput - Response budget requested for the turn.
 * @returns The output tokens to reserve and allow on the local wire.
 */
export function resolvePhoenixLocalMaxOutput(contextWindow: number, desiredMaxOutput: number): number {
  return Math.max(1, Math.min(Math.floor(desiredMaxOutput), Math.floor(contextWindow / 4)))
}

/** Fit the local request before passing it to the OpenAI-compatible transport. */
function fitPhoenixLocalHeadroom(
  options: GenerateOptions,
  contextWindow: number,
  desiredMaxOutput: number,
  compacted: boolean,
  tokensPerChar = 1 / 3.5,
  maxInlineFileBytes?: number,
): ContextBudgetFit {
  const capacity = Math.max(1, Math.floor(contextWindow))
  const responseTokens = resolvePhoenixLocalMaxOutput(capacity, desiredMaxOutput)
  const safetyReserve = Math.min(PI_CONTEXT_SAFETY_TOKENS, Math.floor(capacity / 4))
  const framingReserve = Math.min(512, Math.floor(capacity / 8))
  return {
    options,
    estimatedTokens: Math.ceil(estimateGenerateOptionsTokens(options, maxInlineFileBytes) * ESTIMATED_CHARS_PER_TOKEN * tokensPerChar),
    inputBudgetTokens: Math.max(1, capacity - safetyReserve - framingReserve - responseTokens),
    compacted,
  }
}

/** Project large, named observational snapshots only. Security, approval, sandbox,
 * delegation, user messages and unknown contributors remain intact. Durable messages
 * are not changed; the full observation is available through its owning tool. */
function compactLocalObservation(message: Message, proactive = false): Message {
  if (message.source.kind !== 'plugin' || message.source.plugin !== '@phoenix-ai/dsh-system-prompt') return message
  const source = message.source as { form?: unknown; sections?: unknown }
  if (source.form !== 'snapshot' || !Array.isArray(source.sections)
    || !source.sections.every(section => section && typeof section.name === 'string' && typeof section.text === 'string')) return message
  const retrieval: Record<string, string> = {
    'hardness:humanos-self-model': 'phoenix_self_assess / system_runtime_inspect',
    'hardness:reality-context': 'phoenix_reality_now',
    'hardness:initiative-context': 'phoenix_task_list / phoenix_finix_status',
    'windows:free-capabilities': 'system_environment_inspect / phoenix_windows_inspect',
  }
  const block = message.content[0]
  if (message.content.length !== 1 || block?.type !== 'text') return message
  let projected = block.text
  for (const section of source.sections as { name: string; text: string }[]) {
    if (!Object.hasOwn(retrieval, section.name) || section.text.length <= (proactive ? 700 : 2400)
      || !projected.includes(section.text)) continue
    const note = '[Large observation ' + section.name + ' retained in durable history. For current facts, discover the relevant authorized tool by exact name with tool_search or use it directly: ' + retrieval[section.name] + '. Read only the necessary fields when supported; do not infer omitted facts.]'
    projected = projected.replace(section.text, () => note)
  }
  return projected === block.text ? message : { ...message, content: [{ type: 'text', text: projected }] }
}

/**
 * Fit a local turn, using a request-only text projection under context pressure.
 * @param options - Fully assembled request including the latest user message.
 * @param contextWindow - Effective context limit of the selected local model.
 * @param desiredMaxOutput - Response budget requested for the turn.
 * @returns The fitted request and the safe input budget.
 */
/** The durable catalog is retained for the UI and future provider changes.
 * Only the local request receives a short discovery instruction, and only
 * when the actual scoped skill search gateway is available.
 */
function projectLocalSkillCatalog(message: Message): Message {
  if (!isAuxiliarySkillCatalog(message)) return message
  const source = message.source as { entries?: unknown }
  if (!Array.isArray(source.entries) || source.entries.length === 0) return message
  return { ...message, content: [{ type: 'text', text: '<system-reminder>Available task skills: ' + source.entries.length
    + '. Discover relevant skills with skill_search using a short task keyword or exact name; then discover the skill loader through tool_search if needed and call skill with the exact returned name before acting. Follow any explicitly loaded skill instructions. Do not assume a skill is available without discovery.</system-reminder>' }] }
}

/** Under severe local pressure, shrink previews of results already spilled by
 * the Host. Keep the complete retrieval notice and call identity; never clip
 * an unspilled result, human request, attachment, or error. This is only a
 * wire projection, so durable history and the original spill remain intact.
 */
function compactLocalSpillPreviews(options: GenerateOptions, previewChars: number): GenerateOptions {
  let changed = false
  const messages = options.messages.map((message) => {
    let messageChanged = false
    const content = message.content.map((block) => {
      if (block.type !== 'tool-result' || block.isError === true) return block
      let resultChanged = false
      const projectedContent = block.content.map((text) => {
        if (text.type !== 'text') return text
        const boundary = text.text.lastIndexOf('\n\n(Omitted ')
        if (boundary <= previewChars) return text
        const notice = text.text.slice(boundary + 2)
        if (!notice.includes('Full formatted result stored at: ') || !notice.endsWith(')')) return text
        const head = Math.floor(previewChars / 2)
        const tail = previewChars - head
        const preview = text.text.slice(0, boundary)
        const projected = preview.slice(0, head) + '\n[Additional preview omitted for local context; use the original spill retrieval hint below.]\n'
          + preview.slice(-tail) + '\n\n' + notice
        if (projected.length >= text.text.length) return text
        resultChanged = true
        return { ...text, text: projected }
      })
      if (!resultChanged) return block
      messageChanged = true
      return { ...block, content: projectedContent }
    })
    if (!messageChanged) return message
    changed = true
    return { ...message, content }
  })
  return changed ? { ...options, messages } : options
}

/** Recover relevant completed plain-text turns from the same durable session
 * when pressure forced the history projection to remove them. Preserve whole
 * pairs and original chronological order; never replay historical tool calls.
 * @param fit - Already admitted compact request.
 * @param prior - Earlier messages of this same conversation.
 * @param contextWindow - Effective model capacity.
 * @param desiredMaxOutput - Output reservation.
 * @returns A fitted request with only relevant, affordable historical pairs.
 */
function recoverLocalTextHistory(
  fit: ContextBudgetFit, prior: readonly Message[], contextWindow: number, desiredMaxOutput: number, tokensPerChar: number,
  maxInlineFileBytes: number | undefined,
  inputCeiling = fit.inputBudgetTokens,
): ContextBudgetFit {
  if (fit.estimatedTokens >= fit.inputBudgetTokens || prior.length < 2) return fit
  const query = latestUserText(fit.options.messages, true)
  const words = (text: string): Set<string> => new Set(
    text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().match(/[\p{L}\p{N}_-]{5,}/gu) ?? [],
  )
  // Exact numbered work references can be useful even in a two-word follow-up.
  // Do not elevate bare dates or allow a partial match against a longer ID.
  const references = (text: string): Set<string> => new Set(
    [...text.matchAll(/(?<![\p{L}\p{N}_])(?:#|(?:pr|issue|ticket)\s+#?)(\d{2,8})(?![\p{L}\p{N}_])/giu)]
      .flatMap(match => match[1] === undefined ? [] : [match[1]]),
  )
  const terms = words(query)
  const requestedRefs = references(query)
  if (terms.size < 2 && requestedRefs.size === 0) return fit
  const present = new Set(fit.options.messages.map(message => message.id))
  const candidates: { index: number; messages: [Message, Message]; score: number }[] = []
  const budget = Math.min(inputCeiling, fit.inputBudgetTokens, fit.estimatedTokens + Math.floor(fit.inputBudgetTokens / 4))
  const maxPairChars = Math.max(0, (budget - fit.estimatedTokens) / tokensPerChar)
  // Within the scan budget, consider every prior turn. For longer transcripts
  // preserve recent history plus windows around the beginning and quartiles.
  // This remains relevance recovery, not evidence of full transcript review.
  const length = prior.length
  const rangeAround = (fraction: number, radius: number): [number, number] => {
    const center = Math.floor(length * fraction)
    return [center - radius, center + radius]
  }
  const ranges = length <= 1_024
    ? [[0, length]]
    : [[0, 64], rangeAround(0.25, 16), rangeAround(0.5, 32), rangeAround(0.75, 16), [length - 256, length]]
  const scanned = new Set<number>()
  for (const [start = 0, end = 0] of ranges) {
    for (let index = Math.max(0, start); index < end && index + 1 < prior.length; index++) scanned.add(index)
  }
  for (const index of scanned) {
    const user = prior[index]
    const answer = prior[index + 1]
    if (user === undefined || answer === undefined || present.has(user.id) || present.has(answer.id)
      || user.role !== 'user' || user.source.kind !== 'user' || answer.role !== 'assistant'
      || answer.source.kind !== 'model' || ![user, answer].every(message => message.content.length > 0
        && message.content.every(block => block.type === 'text'))) continue
    if (estimateContentBlocksChars(user.content) + estimateContentBlocksChars(answer.content) > maxPairChars) continue
    const text = [user, answer].flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : [])).join(' ')
    const found = words(text)
    const wordScore = [...terms].filter(term => found.has(term)).length
    const historicalRefs = requestedRefs.size === 0 ? undefined : references(text)
    const referenceScore = [...requestedRefs].filter(id => historicalRefs?.has(id)).length
    if (requestedRefs.size > 0 ? referenceScore > 0 : wordScore >= 2) {
      candidates.push({ index, messages: [user, answer], score: 2 * referenceScore + wordScore })
    }
  }
  candidates.sort((a, b) => b.score - a.score || b.index - a.index)
  const retained: typeof candidates = []
  const originalOrder = new Map(prior.map((message, index) => [message.id, index]))
  let result = fit
  for (const candidate of candidates.slice(0, 16)) {
    const selected = [...retained, candidate]
    const recovered = selected.flatMap(item => item.messages)
    const messages = [...fit.options.messages, ...recovered].sort((a, b) =>
      (originalOrder.get(a.id) ?? prior.length + fit.options.messages.indexOf(a))
      - (originalOrder.get(b.id) ?? prior.length + fit.options.messages.indexOf(b)))
    const evaluated = fitPhoenixLocalHeadroom(
      { ...fit.options, messages }, contextWindow, desiredMaxOutput, true, tokensPerChar, maxInlineFileBytes,
    )
    if (evaluated.estimatedTokens > budget) continue
    retained.push(candidate)
    result = evaluated
    if (retained.length >= 2) break
  }
  return result
}

/**
 * Fit a local turn without clipping the user's request. Try the normal
 * response budget first; under pressure trade at most half of it for input.
 * @param options - Complete assembled request.
 * @param contextWindow - Selected model's effective context capacity.
 * @param desiredMaxOutput - Upper bound on generated tokens.
 * @param promptTokensPerChar - Optional calibrated density for prompt admission.
 * @param maxInlineFileBytes - Explicit bound used by the downstream local attachment packer.
 * @returns The admitted request or its unchanged over-budget diagnostic.
 */
export function fitPhoenixLocalTextTurn(
  options: GenerateOptions,
  contextWindow: number,
  desiredMaxOutput: number,
  promptTokensPerChar = 1 / 3.5,
  maxInlineFileBytes?: number,
): ContextBudgetFit {
  const regular = fitPhoenixLocalTextTurnAtBudget(options, contextWindow, desiredMaxOutput, promptTokensPerChar, maxInlineFileBytes)
  if (regular.estimatedTokens <= regular.inputBudgetTokens) return regular
  const output = resolvePhoenixLocalMaxOutput(contextWindow, desiredMaxOutput)
  const minimum = Math.max(256, Math.ceil(output / 2))
  if (minimum >= output) return regular
  // One bounded retry. Keep the same safety and framing reserves, and do not
  // claim success if the unchanged source still does not fit at that floor.
  const reduced = fitPhoenixLocalTextTurnAtBudget(options, contextWindow, minimum, promptTokensPerChar, maxInlineFileBytes)
  if (reduced.estimatedTokens > reduced.inputBudgetTokens) return regular
  const ceiling = Math.min(output - 1, minimum + reduced.inputBudgetTokens - reduced.estimatedTokens)
  return {
    ...reduced,
    inputBudgetTokens: reduced.inputBudgetTokens - (ceiling - minimum),
    localReducedOutputTokens: ceiling,
  }
}

function fitPhoenixLocalTextTurnAtBudget(
  options: GenerateOptions,
  contextWindow: number,
  desiredMaxOutput: number,
  promptTokensPerChar = 1 / 3.5,
  maxInlineFileBytes?: number,
): ContextBudgetFit {
  const tokensPerChar = Number.isFinite(promptTokensPerChar)
    ? Math.min(2, Math.max(1 / 3.5, promptTokensPerChar)) : 1 / 3.5
  const fitHeadroom = (request: GenerateOptions, window: number, output: number, compacted: boolean): ContextBudgetFit =>
    fitPhoenixLocalHeadroom(request, window, output, compacted, tokensPerChar, maxInlineFileBytes)
  const schemaBudget = (tokens: number): number => Math.max(1, Math.floor(tokens / (tokensPerChar * ESTIMATED_CHARS_PER_TOKEN)))
  // Preserve complete observations and skill catalogs on roomy models when
  // the original request fits. Small windows keep their eager compression.
  if (contextWindow >= 32_768 && Number.isFinite(contextWindow)) {
    const intact = fitHeadroom(options, contextWindow, desiredMaxOutput, false)
    if (intact.estimatedTokens <= intact.inputBudgetTokens) return intact
  }
  // Budget against the actual local reserve before selecting schemas. The generic
  // fitter uses a different safety margin and can discard the gateway too early.
  const gateway = options.tools?.find(tool => tool.name === 'tool_search')
    ?? options.tools?.find(tool => tool.name === 'run_code')
  const nativeDiscovery = gateway?.name === 'tool_search'
  const skillDiscovery = nativeDiscovery && options.tools?.some(tool => tool.name === 'skill_search') === true
  // Budget observations before ordinary admission, rather than waiting for
  // a context overflow. Preserve every unknown policy and human message.
  const initialMessages = nativeDiscovery ? options.messages.map((message) => {
    const observation = compactLocalObservation(message, true)
    return skillDiscovery ? projectLocalSkillCatalog(observation) : observation
  }) : options.messages
  const changed = initialMessages.some((message, index) => message !== options.messages[index])
  const initial = changed ? { ...options, messages: initialMessages } : options
  const localRegular = fitHeadroom(initial, contextWindow, desiredMaxOutput, changed)
  if (localRegular.estimatedTokens <= localRegular.inputBudgetTokens) return localRegular

  const runtimeProjected: GenerateOptions = { ...initial, messages: initial.messages.map(message => compactLocalObservation(message)) }
  const runtimeFit = fitHeadroom(compactAuxiliaryContextForPressure(runtimeProjected), contextWindow, desiredMaxOutput, true)
  if (runtimeFit.estimatedTokens <= runtimeFit.inputBudgetTokens) return runtimeFit
  // First narrow the wire catalog while preserving full conversation history.
  // Tool-search can discover any still-authorized definition again on demand.
  const runtimeSelected = selectToolsForPressureBudget(runtimeFit.options,
    schemaBudget(runtimeFit.inputBudgetTokens), maxInlineFileBytes)
  const runtimeSelectedFit = fitHeadroom(runtimeSelected, contextWindow, desiredMaxOutput, true)
  const hasGateway = (fit: ContextBudgetFit): boolean => gateway !== undefined
    && fit.options.tools?.some(tool => tool.name === gateway.name) === true
  if (hasGateway(runtimeSelectedFit) && runtimeSelectedFit.estimatedTokens <= runtimeSelectedFit.inputBudgetTokens) {
    return runtimeSelectedFit
  }

  // Preserve the active mission and every current tool call/result pair. Drop
  // only older history from the request projection, never from durable state.
  // Do not degrade a tool-capable agent into the conversational fallback.
  const current = runtimeProjected.messages.findLastIndex(isLocalObjective)
  // A scheduled report can run with no tools offered, including after a
  // previous step collected evidence. Keep that objective and its policy
  // rather than looking back to the last human turn in the lite fallback.
  const scheduled = current >= 0 && runtimeProjected.messages[current]?.source.kind === 'plugin'
  // A tool-bearing turn can close its menu before the final synthesis. Keep
  // the active exchange and drop stale history without re-offering any tools.
  const currentExchange = current < 0 ? [] : runtimeProjected.messages.slice(current + 1)
  const hasActiveToolEvidence = currentExchange.some(message => message.source.kind === 'tool'
    || message.content.some(block => block.type === 'tool-call' || block.type === 'tool-result'))
  const objective = current < 0 ? undefined : runtimeProjected.messages[current]
  // Tool-free chat can also keep its real policy and relevant prior evidence.
  // Try the same history projection before using the text-only lite fallback.
  const canProjectTextChat = objective !== undefined && isPlainLocalTextMessage(objective)
  if (scheduled || hasActiveToolEvidence || gateway !== undefined || (options.tools?.length ?? 0) > 0 || canProjectTextChat) {
    if (current < 0 && gateway !== undefined) return runtimeFit
    const retained = current < 0 ? runtimeProjected.messages : runtimeProjected.messages.slice(current)
    const prior = current < 0 ? [] : runtimeProjected.messages.slice(0, current)
    const runtime = prior.findLast(message => message.source.kind === 'plugin'
      && message.source.plugin === '@phoenix-ai/dsh-system-prompt')
    const suffixHasRuntime = retained.some(message => message.source.kind === 'plugin'
      && message.source.plugin === '@phoenix-ai/dsh-system-prompt')
    // Keep instruction and compaction checkpoints, and retain the newest skill
    // catalog unless the current suffix has its replacement.
    const catalog = retained.some(isAuxiliarySkillCatalog) ? undefined : prior.findLast(isAuxiliarySkillCatalog)
    // A new complete workspace baseline explicitly supersedes earlier
    // workspace instructions. Do not replay obsolete baselines or deltas
    // on a small model. Preserve all changes after the newest baseline and
    // all unrelated instruction producers. A later baseline in the active
    // suffix supersedes the prior workspace prefix as well.
    const isWorkspaceBaseline = (message: Message): boolean => {
      const source = message.source as { kind: string; baseline?: boolean }
      return source.kind === 'agent-instructions' && source.baseline === true
    }
    const latestBaseline = retained.some(isWorkspaceBaseline)
      ? prior.length : prior.findLastIndex(isWorkspaceBaseline)
    // A skill freshly loaded during this turn replaces the older copy too.
    const latestSkills = new Map<string, Message>()
    for (const message of runtimeProjected.messages) {
      const source = message.source as { kind: string; name?: string }
      if (source.kind === 'skill-invocation' && source.name !== undefined) latestSkills.set(source.name, message)
    }
    const prefix = prior.filter((message, index) => {
      if (message.source.kind === 'plugin' && message.source.plugin === '@phoenix-ai/dsh-system-prompt') {
        return message === runtime && !suffixHasRuntime
      }
      if (isAuxiliarySkillCatalog(message)) return message === catalog
      const source = message.source as { kind: string; form?: string; plugin?: string; name?: string }
      if (source.kind === 'agent-instructions' && latestBaseline >= 0 && index < latestBaseline) return false
      if (source.kind === 'skill-invocation' && source.name !== undefined && latestSkills.get(source.name) !== message) return false
      return message.role === 'system' || source.form === 'instructions' || (source.kind === 'plugin' && source.plugin === 'compact')
    })
    const messages = [...prefix, ...retained]
    const projected = compactAuxiliaryContextForPressure({ ...runtimeProjected, messages })
    const projectedFit = fitHeadroom(projected, contextWindow, desiredMaxOutput, true)
    if (projectedFit.estimatedTokens <= projectedFit.inputBudgetTokens) {
      return recoverLocalTextHistory(projectedFit, prior, contextWindow, desiredMaxOutput, tokensPerChar, maxInlineFileBytes)
    }
    const selected = selectToolsForPressureBudget(projected,
      Math.max(1, schemaBudget(projectedFit.inputBudgetTokens)), maxInlineFileBytes)
    const fitted = fitHeadroom(selected, contextWindow, desiredMaxOutput, true)
    const used = toolNamesUsedInMessages(messages)
    const selectedNames = new Set(fitted.options.tools?.map(tool => tool.name))
    // Completed calls remain replayable by their recorded IDs and names even
    // after discovery evicts their schema. Requiring every past schema makes
    // long local tool chains impossible. The gateway remains available for
    // rediscovery; execution permissions stay in the tool runtime.
    const activeToolsRetained = [...used].every(name => selectedNames.has(name))
    if (gateway !== undefined && selectedNames.has(gateway.name) && fitted.estimatedTokens <= fitted.inputBudgetTokens) {
      return recoverLocalTextHistory(fitted, prior, contextWindow, desiredMaxOutput, tokensPerChar, maxInlineFileBytes)
    }
    if (gateway === undefined && selectedNames.size > 0 && activeToolsRetained && fitted.estimatedTokens <= fitted.inputBudgetTokens) {
      return fitted
    }
    // A long chain of individually bounded browser/tool results can still
    // overflow the aggregate window. Reduce only retrievable spill previews,
    // and reselect schemas against the actual remaining budget.
    if (gateway !== undefined || selectedNames.has('read')) {
      for (const previewChars of [512, 128]) {
        const compacted = compactLocalSpillPreviews(projected, previewChars)
        if (compacted === projected) continue
        const candidate = fitHeadroom(
          selectToolsForPressureBudget(compacted, Math.max(1, schemaBudget(projectedFit.inputBudgetTokens)), maxInlineFileBytes),
          contextWindow, desiredMaxOutput, true,
        )
        const names = new Set(candidate.options.tools?.map(tool => tool.name))
        if (candidate.estimatedTokens <= candidate.inputBudgetTokens
          && (gateway !== undefined ? names.has(gateway.name) : names.has('read') && [...used].every(name => names.has(name)))) return candidate
      }
    }
    if (scheduled || hasActiveToolEvidence || gateway !== undefined || used.size > 0) return projectedFit
    // Only an ordinary text turn without active tools can use the existing lite fallback.
  }

  // Keep the full instructions, real tool signatures and user history whenever
  // a more conservative, request-only projection can still fit the model window.
  const condensed = compactAuxiliaryContextForPressure(runtimeProjected)
  // A live tool cycle must retain its known tool names, schemas and results.
  // Under pressure fail with a clear context error rather than silently
  // stripping a tool the assistant has already called in this turn.
  const inFlightToolCycle = options.messages.some(message =>
    message.source.kind === 'tool'
    || message.content.some(block => block.type === 'tool-call' || block.type === 'tool-result'))
  const selected = inFlightToolCycle
    ? condensed
    : selectToolsForPressureBudget(
      condensed,
      Math.max(1, schemaBudget(localRegular.inputBudgetTokens)),
      maxInlineFileBytes,
    )
  const localCompacted = fitHeadroom(selected, contextWindow, desiredMaxOutput, true)
  if (localCompacted.estimatedTokens <= localCompacted.inputBudgetTokens) return localCompacted

  const messages = options.messages
  const findCurrentUser = (requireHuman: boolean): number => {
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]
      if (message?.role !== 'user') continue
      if (message.source.kind === 'tool' || isAuxiliarySkillCatalog(message)) continue
      if (requireHuman && message.source.kind !== 'user') continue
      return index
    }
    return -1
  }
  const currentUserIndex = (() => {
    const human = findCurrentUser(true)
    return human >= 0 ? human : findCurrentUser(false)
  })()
  if (currentUserIndex < 0) return localCompacted
  const currentUser = messages[currentUserIndex]
  // The latest human request must be plain text; never silently substitute an
  // earlier greeting for a newer image, file, or tool-bearing request.
  if (currentUser === undefined || !isPlainLocalTextMessage(currentUser)) return localCompacted

  // Never drop an in-flight tool call/result, even when these are encoded as
  // user/assistant messages. Skill catalogs are auxiliary and may be omitted.
  if (messages.slice(currentUserIndex + 1).some(message =>
    message.content.some(block => block.type === 'tool-call' || block.type === 'tool-result')
    || message.source.kind === 'tool'
    || message.role === 'assistant'
    || (message.role === 'user' && !isAuxiliarySkillCatalog(message)),
  )) return localCompacted

  const reduced: GenerateOptions = {
    ...options,
    system: LOCAL_LITE_SYSTEM,
    messages: [currentUser],
    tools: [],
  }
  let fit = fitHeadroom(reduced, contextWindow, desiredMaxOutput, true)
  // The current human message is never clipped; if it cannot fit alone,
  // return the original oversized error instead.
  if (fit.estimatedTokens > fit.inputBudgetTokens) return localCompacted

  // Keep recent chat only. Plugin notices can use a user/assistant role, but
  // they are not conversation turns and may depend on instructions omitted here.
  // Neither durable history nor the selected local model changes.
  const recent: Message[] = []
  for (let index = currentUserIndex - 1; index >= 0 && recent.length < 4; index--) {
    const previous = messages[index]
    if (previous === undefined || !isPlainLocalTextMessage(previous)) continue
    if (!(previous.role === 'user' && previous.source.kind === 'user')
      && !(previous.role === 'assistant' && previous.source.kind === 'model')) continue
    const candidate: GenerateOptions = {
      ...reduced,
      messages: [previous, ...recent, currentUser],
    }
    const evaluated = fitHeadroom(candidate, contextWindow, desiredMaxOutput, true)
    if (evaluated.estimatedTokens > Math.min(evaluated.inputBudgetTokens, LOCAL_LITE_HISTORY_BUDGET_TOKENS)) break
    recent.unshift(previous)
    fit = evaluated
  }
  return recoverLocalTextHistory(fit, messages.slice(0, currentUserIndex),
    contextWindow, desiredMaxOutput, tokensPerChar, maxInlineFileBytes, LOCAL_LITE_HISTORY_BUDGET_TOKENS)
}

/** Join the text blocks of a harness message. */
function flattenText(message: Message): string {
  return message.content
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('')
}


/** Flatten text recursively inside one tool result. */
function toolResultText(blocks: readonly ContentBlock[]): string {
  return blocks.map(block => block.type === 'text'
    ? block.text
    : block.type === 'tool-result' ? toolResultText(block.content) : '').join('')
}

/** Reject image roles that pi-ai cannot replay before request-size offloading can replace them. */
function assertSupportedImageRoles(messages: readonly Message[]): void {
  for (const message of messages) {
    if (message.role !== 'user' && (contentHasImage(message.content) || contentHasFile(message.content))) {
      throw new LlmError(
        `pi-ai cannot represent attachment content in an in-history ${message.role} message`,
        'UNSUPPORTED_CONTENT',
      )
    }
  }
}

type PreparedRequestFile =
  | { readonly kind: 'full'; readonly stored: StoredFileAttachment }
  | { readonly kind: 'text-page'; readonly page: TextAttachmentPage }

function textPageContent(
  ref: FileAttachmentRef, page: TextAttachmentPage, fileIndex: number, localPaging: boolean,
): TextContent {
  const pageHint = localPaging && page.nextByte !== null && page.totalBytes <= MAX_LOCAL_PAGED_FILE_BYTES
    ? filePageHint(fileIndex, page.nextByte) : ''
  const text = page.text.replace(/^\uFEFF/u, '')
  const notice = page.nextByte === null ? '' : `\n[file preview: ${filePreviewRange(page.endByte, page.totalBytes)}]`
  return { type: 'text', text: filePreviewHeading(ref) + text + notice + '\n' + pageHint }
}

function invalidPreparedFile(ref: FileAttachmentRef): LlmError {
  return new LlmError(`pi-ai request file ${ref.attachmentId} was not prepared.`, 'INVALID_REQUEST')
}

function validateTextPreview(ref: FileAttachmentRef, page: TextAttachmentPage, cap: number): void {
  if (!usesBoundedTextPage(ref, cap) || page.startByte !== 0 || page.totalBytes !== ref.bytes
    || !Number.isSafeInteger(page.endByte) || page.endByte < 1 || page.endByte > cap
    || page.nextByte !== page.endByte || page.text.length > cap
    || new TextEncoder().encode(page.text).byteLength !== page.endByte) throw invalidPreparedFile(ref)
}

async function userContent(
  blocks: readonly ContentBlock[],
  requestImages: ReadonlyMap<AttachmentId, RequestImageAttachment>,
  requestFiles: ReadonlyMap<AttachmentId, PreparedRequestFile>,
  maxInlineFileBytes: number,
  localPaging = false,
  localBinaryPreview = false,
): Promise<string | (TextContent | ImageContent)[]> {
  const content: (TextContent | ImageContent)[] = []
  let fileIndex = 0
  for (const block of blocks) {
    switch (block.type) {
      case 'text':
        if (block.text.length > 0) content.push({ type: 'text', text: block.text })
        break
      case 'image': {
        const version = requestImages.get(block.attachment.attachmentId) as RequestImageAttachment
        content.push({ type: 'text', text: requestImageHandleText(version) })
        content.push({
          type: 'image',
          data: Buffer.from(version.data).toString('base64'),
          mimeType: version.mediaType,
        })
        break
      }
      case 'file': {
        fileIndex++
        const ref = block.attachment
        const file = requestFiles.get(ref.attachmentId)
        if (file?.kind === 'text-page') {
          validateTextPreview(ref, file.page, maxInlineFileBytes)
          content.push(textPageContent(ref, file.page, fileIndex, localPaging))
          break
        }
        const stored = file?.stored
        if (stored === undefined || stored.ref.attachmentId !== ref.attachmentId
          || stored.ref.bytes !== stored.data.byteLength || stored.ref.bytes !== ref.bytes) {
          throw invalidPreparedFile(ref)
        }
        if (localBinaryPreview && usesBoundedBinaryPreview(ref, maxInlineFileBytes)) {
          // Keep the store's full digest/length verification. Only the bounded
          // prefix is searched for printable text or sent as model content.
          const extracted = projectFileContent(ref, stored.data.subarray(0, maxInlineFileBytes), maxInlineFileBytes)?.text
          content.push({
            type: 'text',
            text: filePreviewHeading(ref) + (extracted ?? NO_BINARY_PREVIEW_TEXT) + '\n'
              + binaryPreviewNotice(maxInlineFileBytes, stored.data.byteLength),
          })
          break
        }
        const name = safeFileName(ref)
        let projection
        try {
          if (usesBoundedTextPage(ref, maxInlineFileBytes)) {
            const page = readTextAttachmentPage(ref, stored.data, 0, maxInlineFileBytes)
            content.push(textPageContent(ref, page, fileIndex, localPaging))
            break
          }
          projection = projectFileContent(ref, stored.data, maxInlineFileBytes)
        } catch (error: unknown) {
          throw new LlmError(`pi-ai request file "${name}" is not valid UTF-8 text.`, 'UNSUPPORTED_CONTENT', { cause: error })
        }
        if (projection === undefined) {
          content.push({ type: 'text', text: `Attached binary file "${name}" (${ref.mediaType}, ${ref.bytes} bytes).\n` })
          break
        }
        content.push({
          type: 'text',
          text: filePreviewHeading(ref)
            + projection.text + (projection.truncated ? `\n[file preview: truncated at ${maxInlineFileBytes}-byte limit]` : '') + '\n',
        })
        break
      }
      case 'tool-result':
        {
          const nested = await userContent(block.content, requestImages, requestFiles, maxInlineFileBytes, false, localBinaryPreview)
          if (typeof nested === 'string') {
            if (nested.length > 0) content.push({ type: 'text', text: nested })
          } else {
            content.push(...nested)
          }
        }
        break
      default:
        // Other merge-extensible blocks are not user-input vocabulary for pi-ai.
        break
    }
  }
  if (content.every(block => block.type === 'text')) return content.map(block => block.text).join('')
  return content
}

/** Strip control characters from a model-visible attachment name. */
function safeFileName(ref: FileAttachmentRef): string {
  const name = ref.name?.replace(/[\u0000-\u001f\u007f]/gu, '').trim()
  return name === undefined || name.length === 0
    ? `attachment-${String(ref.attachmentId).slice(-8)}`
    : name.slice(0, 255)
}

function filePreviewHeading(ref: FileAttachmentRef): string {
  return `Attached file "${safeFileName(ref)}" (${ref.mediaType}, ${ref.bytes} bytes):\n`
}

function filePageHint(fileIndex: number, offset: number): string {
  return `[For the rest of this upload, call ${READ_ATTACHMENT_PAGE}(${JSON.stringify({ fileIndex, offset })}); count only the ranges actually returned.]\n`
}

function filePreviewRange(endByte: number, totalBytes: number): string {
  return `bytes [0, ${endByte}) of ${totalBytes}; remaining bytes not included`
}

function collectImageRefs(
  blocks: readonly ContentBlock[],
  refs: Map<AttachmentId, ImageAttachmentRef>,
): void {
  for (const block of blocks) {
    if (block.type === 'image') refs.set(block.attachment.attachmentId, block.attachment)
    else if (block.type === 'tool-result') collectImageRefs(block.content, refs)
  }
}

async function prepareRequestImages(
  messages: readonly Message[],
  attachments: AttachmentStore,
  policy: ImageRequestPolicy,
  signal?: AbortSignal,
): Promise<Map<AttachmentId, RequestImageAttachment>> {
  const refs = new Map<AttachmentId, ImageAttachmentRef>()
  for (const message of messages) collectImageRefs(message.content, refs)
  const orderedRefs = [...refs.values()]
  const prepared = await Promise.all(orderedRefs.map(
    ref => attachments.readImageRequest(ref, policy, signal),
  ))
  const versions = new Map<AttachmentId, RequestImageAttachment>()
  for (const [index, ref] of orderedRefs.entries()) {
    versions.set(ref.attachmentId, prepared[index] as RequestImageAttachment)
  }
  return versions
}

/** Visit durable file references in request and nested tool-result order. */
function visitFileRefs(blocks: readonly ContentBlock[], visit: (ref: FileAttachmentRef) => void): void {
  for (const block of blocks) {
    if (block.type === 'file') visit(block.attachment)
    else if (block.type === 'tool-result') visitFileRefs(block.content, visit)
  }
}

/** Prepare the exact projection needed for each authorized file, once per object. */
async function prepareRequestFiles(
  messages: readonly Message[],
  attachments: AttachmentStore,
  localPreviewCap: number | undefined,
  signal?: AbortSignal,
): Promise<Map<AttachmentId, PreparedRequestFile>> {
  const refs = new Map<AttachmentId, FileAttachmentRef>()
  const requiresFull = new Set<AttachmentId>()
  for (const message of messages) visitFileRefs(message.content, (ref) => {
    // Identical bytes can appear under several names or MIME types. If any
    // occurrence needs another projection (PDF/binary/whole text), retain the
    // verified bytes so no alias is accidentally rendered as a streamed page.
    if (!usesBoundedTextPage(ref, localPreviewCap)) requiresFull.add(ref.attachmentId)
    refs.set(ref.attachmentId, ref)
  })
  type Entry = readonly [AttachmentId, PreparedRequestFile]
  const prepare = async (ref: FileAttachmentRef, signal?: AbortSignal): Promise<Entry> => {
    if (!requiresFull.has(ref.attachmentId) && usesBoundedTextPage(ref, localPreviewCap)) {
      try {
        const page = await attachments.readFileTextPage(ref, 0, localPreviewCap, signal)
        signal?.throwIfAborted()
        return [ref.attachmentId, { kind: 'text-page', page }]
      } catch (error: unknown) {
        signal?.throwIfAborted()
        if (!(error instanceof TypeError)) throw error
        throw new LlmError(`pi-ai request file "${safeFileName(ref)}" is not valid UTF-8 text.`, 'UNSUPPORTED_CONTENT', { cause: error })
      }
    }
    return [ref.attachmentId, { kind: 'full', stored: await attachments.readFile(ref, signal) }]
  }
  const ordered = [...refs.values()]
  if (localPreviewCap === undefined || ordered.length <= 1) {
    return new Map(await Promise.all(ordered.map(ref => prepare(ref, signal))))
  }

  // A verified preview scans the whole object, even when it retains only a
  // tiny window. Bound simultaneous local scans and release sibling work on
  // failure; do not change the cloud conversion lane.
  const batch = new AbortController()
  const readSignal = signal === undefined ? batch.signal : AbortSignal.any([signal, batch.signal])
  const pending = ordered.entries()
  const entries = new Array<Entry>(ordered.length)
  const scan = async (): Promise<void> => {
    try {
      for (const [index, ref] of pending) {
        readSignal.throwIfAborted()
        entries[index] = await prepare(ref, readSignal)
        readSignal.throwIfAborted()
      }
    } catch (error: unknown) {
      if (!readSignal.aborted) batch.abort(error)
      readSignal.throwIfAborted()
      throw error
    }
  }
  await Promise.all(Array.from({ length: Math.min(LOCAL_FILE_SCAN_CONCURRENCY, ordered.length) }, scan))
  return new Map(entries)
}

function toolsOf(options: GenerateOptions): PiTool[] | undefined {
  return options.tools?.map(tool => ({
    name: tool.name,
    description: tool.description,
    // ToolSchema.parameters is a JSON Schema object; pi-ai's TSchema
    // (TypeBox) is structurally JSON Schema, so it assigns directly.
    parameters: tool.parameters,
  }))
}

/** Assemble the request-level pi-ai context envelope shared by both conversion paths. */
function piContext(options: GenerateOptions, messages: PiMessage[]): PiContext {
  const tools = toolsOf(options)
  return {
    ...options.system !== undefined ? { systemPrompt: options.system } : {},
    messages,
    ...tools !== undefined && tools.length > 0 ? { tools } : {},
  }
}

function textOnlyContext(options: GenerateOptions, onReplayDegrade?: (reason: string) => void): PiContext {
  const toolNames = new Map<CallId, string>()
  const messages: PiMessage[] = []
  for (const message of options.messages) {
    if (contentHasImage(message.content) || contentHasFile(message.content)) {
      throw new LlmError('pi-ai attachment conversion requires the durable attachment service', 'UNSUPPORTED_CONTENT')
    }
    if (message.role === 'system') {
      messages.push({ role: 'user', content: flattenText(message), timestamp: 0 })
      continue
    }
    if (message.role === 'assistant') {
      const assistant = toPiAssistant(message, onReplayDegrade)
      for (const block of assistant.content) if (block.type === 'toolCall') toolNames.set(CallId(block.id), block.name)
      messages.push(assistant)
      continue
    }
    const text = flattenText(message)
    const results = message.content.filter(block => block.type === 'tool-result')
    if (text.length > 0 || results.length === 0) messages.push({ role: 'user', content: text, timestamp: 0 })
    for (const result of results) {
      messages.push({
        role: 'toolResult',
        toolCallId: result.toolCallId,
        toolName: toolNames.get(result.toolCallId) ?? 'unknown',
        content: [{
          type: 'text',
          text: toolResultText(result.content) || '(no output)',
        }],
        isError: result.isError ?? false,
        timestamp: 0,
      })
    }
  }
  return piContext(options, messages)
}

/**
 * Convert text-only harness history to a synchronous pi-ai Context. Tool
 * result names are recovered from preceding assistant tool calls.
 * @param options - the harness request; `options.system` maps to pi-ai's single `systemPrompt` slot.
 * @param attachments - absent; selects the synchronous conversion.
 * @param onReplayDegrade - forwarded to {@link toPiAssistant} for each assistant message.
 * @returns the pi-ai context; `tools` is omitted when the request declares none.
 */
export function toPiContext(
  options: GenerateOptions,
  attachments?: undefined,
  onReplayDegrade?: (reason: string) => void,
): PiContext
/**
 * Convert harness history to a pi-ai Context while resolving durable images.
 * Tool result names are recovered from preceding assistant tool calls. When
 * the accumulated base64 image payload exceeds `maxRequestImageBytes`, the
 * oldest images are replaced by text placeholders until the request fits, so
 * an image-heavy session keeps clearing gateway request-size caps.
 * @param options - the harness request; `options.system` maps to pi-ai's single `systemPrompt` slot.
 * @param attachments - durable byte resolver for image references.
 * @param onReplayDegrade - forwarded to {@link toPiAssistant} for each assistant message.
 * @param maxRequestImageBytes - request-level bound on base64-encoded image payload; omission leaves every image in place.
 * @param requestImagePolicy - route pixel and raw encoded-byte budgets.
 * @param maxInlineFileBytes - request-level bound for decoded text file attachments.
 * @returns the asynchronously resolved pi-ai context.
 */
export function toPiContext(
  options: GenerateOptions,
  attachments: AttachmentStore,
  onReplayDegrade?: (reason: string) => void,
  maxRequestImageBytes?: number,
  requestImagePolicy?: ImageRequestPolicy,
  maxInlineFileBytes?: number,
): Promise<PiContext>
export function toPiContext(
  options: GenerateOptions,
  attachments?: AttachmentStore,
  onReplayDegrade?: (reason: string) => void,
  maxRequestImageBytes?: number,
  requestImagePolicy?: ImageRequestPolicy,
  maxInlineFileBytes?: number,
): PiContext | Promise<PiContext> {
  return attachments === undefined
    ? textOnlyContext(options, onReplayDegrade)
    : toPiContextWithImages(options, attachments, onReplayDegrade, maxRequestImageBytes, requestImagePolicy, maxInlineFileBytes)
}

/** Keep a human's newest visual evidence intact across request-byte compaction. */
function assertLatestHumanImagesRetained(
  original: readonly Message[],
  projected: readonly Message[],
): void {
  const index = original.findLastIndex(message => message.role === 'user' && message.source.kind === 'user')
  const latestHuman = original[index]
  if (latestHuman === undefined) return
  const expected = latestHuman.content.filter(block => block.type === 'image')
    .map(block => String(block.attachment.attachmentId))
  if (expected.length === 0) return
  const actual = projected[index]?.content.filter(block => block.type === 'image')
    .map(block => String(block.attachment.attachmentId)) ?? []
  if (expected.length !== actual.length || expected.some((id, offset) => id !== actual[offset])) {
    throw new LlmError(
      'The current image upload exceeds the selected model request image budget. '
      + 'No image analysis was performed: send fewer images or choose a vision route with a larger image budget.',
      'UNSUPPORTED_CONTENT',
    )
  }
}

async function toPiContextWithImages(
  options: GenerateOptions,
  attachments: AttachmentStore,
  onReplayDegrade?: (reason: string) => void,
  maxRequestImageBytes?: number,
  requestImagePolicy: ImageRequestPolicy = {
    maxPixels: DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET,
    maxBytes: DEFAULT_REQUEST_IMAGE_MAX_BYTES,
  },
  maxInlineFileBytes = DEFAULT_MAX_INLINE_FILE_BYTES,
): Promise<PiContext> {
  assertSupportedImageRoles(options.messages)
  const requestMessages = offloadRequestImagesWithPolicy(options.messages, {
    representation: 'base64',
    ...maxRequestImageBytes === undefined ? {} : { maxBytes: maxRequestImageBytes },
    byteQuantum: 1,
    byteLength: ref => Math.min(ref.bytes, requestImagePolicy.maxBytes),
  })
  assertLatestHumanImagesRetained(options.messages, requestMessages)
  const requestImages = await prepareRequestImages(requestMessages, attachments, requestImagePolicy, options.signal)
  const requestFiles = await prepareRequestFiles(
    requestMessages, attachments, options.provider === 'phoenix-local' ? maxInlineFileBytes : undefined, options.signal,
  )
  const exactMessages = offloadRequestImagesWithPolicy(requestMessages, {
    representation: 'base64',
    ...maxRequestImageBytes === undefined ? {} : { maxBytes: maxRequestImageBytes },
    byteQuantum: 1,
    byteLength: ref => (requestImages.get(ref.attachmentId) as RequestImageAttachment).bytes,
  })
  assertLatestHumanImagesRetained(options.messages, exactMessages)
  const toolNames = new Map<CallId, string>()
  const messages: PiMessage[] = []

  const latestObjective = exactMessages.findLast(isLocalObjective)
  const offersLocalPaging = options.provider === 'phoenix-local'
    && options.tools?.some(tool => tool.name === READ_ATTACHMENT_PAGE) === true

  for (const message of exactMessages) {
    if (message.role === 'system') {
      // pi-ai has a single systemPrompt slot; in-history system messages are
      // folded into user messages to preserve order (rare in practice — the
      // harness sends the system prompt via options.system).
      messages.push({ role: 'user', content: flattenText(message), timestamp: 0 })
      continue
    }
    if (message.role === 'assistant') {
      const assistant = toPiAssistant(message, onReplayDegrade)
      for (const block of assistant.content) {
        if (block.type === 'toolCall') toolNames.set(CallId(block.id), block.name)
      }
      messages.push(assistant)
      continue
    }
    // user role: text + tool results (each result becomes its own message).
    const regular = message.content.filter(block => block.type !== 'tool-result')
    const content = await userContent(regular, requestImages, requestFiles, maxInlineFileBytes,
      offersLocalPaging && message === latestObjective && message.source.kind === 'user', options.provider === 'phoenix-local')
    const results = message.content.filter((block): block is Extract<ContentBlock, { type: 'tool-result' }> => (
      block.type === 'tool-result'
    ))
    if (content.length > 0 || results.length === 0) {
      messages.push({ role: 'user', content, timestamp: 0 })
    }
    for (const result of results) {
      const resultContent = await userContent(result.content, requestImages, requestFiles, maxInlineFileBytes, false, options.provider === 'phoenix-local')
      messages.push({
        role: 'toolResult',
        toolCallId: result.toolCallId,
        toolName: toolNames.get(result.toolCallId) ?? 'unknown',
        content: typeof resultContent === 'string'
          ? [{ type: 'text', text: resultContent || '(no output)' }]
          : resultContent,
        isError: result.isError ?? false,
        timestamp: 0,
      })
    }
  }

  return piContext(options, messages)
}
