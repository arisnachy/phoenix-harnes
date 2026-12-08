import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { freemem, totalmem } from 'node:os'
import { comparableOllamaTag } from './catalog.js'
import { planLocalOllamaResources } from './resource-plan.js'
import { createOllamaToolFallback, parseOllamaToolFallback, type OllamaToolFallback } from './ollama-tool-fallback.ts'
import type { ServerResponse } from 'node:http'
import type { LocalModelCatalogEntry, LocalThinking } from './types.js'

/**
 * Ollama Qwen 3.5 is more reliable using its native /api/chat than the
 * OpenAI-compatible endpoint: native `think` respects the user's selection
 * and only uses named levels explicitly advertised by /api/show.
 *
 * Keep the Phoenix/pi-ai contract OpenAI-compatible at the loopback proxy.
 * Never send content to a cloud model, and never silently discard nontext
 * content, tool calls or previous tool results.
 */

interface NativeToolCall {
  function?: { name?: string; index?: number; arguments?: unknown }
  type?: string
}

interface NativeChatChunk {
  message?: {
    role?: string
    content?: string
    thinking?: string
    tool_calls?: NativeToolCall[]
  }
  done?: boolean
  done_reason?: string
  prompt_eval_count?: number
  eval_count?: number
  prompt_eval_cached_count?: number
  load_duration?: number
  prompt_eval_duration?: number
  eval_duration?: number
  total_duration?: number
}

interface NativeBridgeRequest {
  readonly payload: Record<string, unknown>
  readonly stream: boolean
  readonly model: string
  /** Only an ordinary Phoenix Local chat turn may get one extra native pass. */
  readonly allowContinuation: boolean
  readonly promptChars: number
  readonly framingReserve?: number
  readonly toolFallback?: OllamaToolFallback
}

interface NativeContextBudget {
  readonly window_tokens: number
  readonly estimated_prompt_tokens: number
  readonly output_tokens: number
  readonly framing_reserve_tokens: number
  readonly required_tokens: number
}

/** Classified native Ollama conversion error with an HTTP status and stable code. */
export class NativeOllamaChatError extends Error {
  constructor(
    message: string,
    readonly statusCode = 502,
    readonly code = 'ollama_native_chat_error',
    readonly contextBudget?: NativeContextBudget,
  ) {
    super(message)
    this.name = 'NativeOllamaChatError'
  }
}

// Bounded per-model calibration from real first-pass prompt usage. Only numeric
// counters are kept; no conversation content or cross-model assumptions.
const promptRatios = new Map<string, { ratio: number; at: number }>()
/** Most recent completed native pass, containing numeric timings only. */
const nativeMetrics = new Map<string, Record<string, number>>()

/** Discard learned prompt sizing and timing evidence when its model identity expires.
 * @param model - Ollama tag being invalidated; equivalent spellings are cleared too.
 */
export function forgetNativePromptCalibration(model: string): void {
  const key = comparableOllamaTag(model)
  promptRatios.delete(key)
  nativeMetrics.delete(key)
}

/** Conservative token-to-character ratio adjusted by recent model-reported prompt evaluations.
 * @param model - Exact Ollama model tag.
 * @returns Estimated tokens per serialized prompt character.
 */
export function nativePromptTokensPerChar(model: string): number {
  const observed = promptRatios.get(comparableOllamaTag(model))
  return observed !== undefined && Date.now() - observed.at < 24 * 60 * 60_000
    ? Math.max(1 / 3.5, observed.ratio) : 1 / 3.5
}

/** Estimate native prompt size using the model-specific calibrated ratio.
 * @param model - Exact Ollama model tag.
 * @param chars - Serialized prompt and schema length.
 * @returns Estimated prompt tokens, excluding separately reserved framing.
 */
export function estimateNativePromptTokens(model: string, chars: number): number {
  return Math.ceil(Math.max(0, chars) * nativePromptTokensPerChar(model))
}

/** Learn only from actual first-pass usage, ignoring tiny/noisy or missing samples.
 * @param model - Exact model tag.
 * @param chars - Serialized prompt character count.
 * @param tokens - Native prompt_eval_count.
 */
export function observeNativePromptTokens(model: string, chars: number, tokens: number | undefined): void {
  if (!Number.isSafeInteger(chars) || chars < 512 || tokens === undefined
    || !Number.isSafeInteger(tokens) || tokens <= 0 || tokens > chars * 4) return
  // Share the catalog's Ollama identity, not arbitrary display spellings.
  const key = comparableOllamaTag(model)
  const previous = promptRatios.get(key)
  const ratio = Math.min(2, Math.max(1 / 3.5, tokens / chars * 1.1,
    previous !== undefined && Date.now() - previous.at < 24 * 60 * 60_000 ? previous.ratio * 0.98 : 0))
  promptRatios.delete(key)
  promptRatios.set(key, { ratio, at: Date.now() })
  if (promptRatios.size > 128) {
    const oldest = promptRatios.keys().next().value
    if (oldest !== undefined) promptRatios.delete(oldest)
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  if (!Array.isArray(value)) {
    throw new NativeOllamaChatError('Phoenix Local requiere mensajes de texto.', 400, 'unsupported_content')
  }
  const parts: string[] = []
  for (const item of value) {
    const part = record(item)
    if (part?.['type'] !== 'text' || typeof part['text'] !== 'string') {
      throw new NativeOllamaChatError('El Qwen local seleccionado no admite este contenido multimodal.', 400, 'unsupported_content')
    }
    parts.push(part['text'])
  }
  return parts.join('\n')
}

function toolCallsOf(value: unknown): Array<Record<string, unknown>> {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    throw new NativeOllamaChatError('Lista de herramientas inválida.', 400, 'invalid_tools')
  }
  return value.map((item, index) => {
    const call = record(item)
    const fn = record(call?.['function'])
    if (typeof fn?.['name'] !== 'string' || fn['name'].length === 0) {
      throw new NativeOllamaChatError('Nombre de herramienta inválido.', 400, 'invalid_tools')
    }
    let args: unknown = fn['arguments'] ?? {}
    if (typeof args === 'string') {
      try { args = JSON.parse(args) as unknown } catch {
        throw new NativeOllamaChatError('Argumentos de herramienta inválidos.', 400, 'invalid_tools')
      }
    }
    if (record(args) === undefined) {
      throw new NativeOllamaChatError('La herramienta necesita argumentos JSON de objeto.', 400, 'invalid_tools')
    }
    return {
      type: 'function',
      function: { index, name: fn['name'], arguments: args },
    }
  })
}

type NativeOllamaEnvelope = Record<string, unknown> & { messages: unknown[] }

/**
 * Parse the model-independent envelope before taking an inference slot.
 * @param raw - Incoming JSON bytes from pi-ai.
 * @returns The request with an array of messages.
 */
export function parseNativeOllamaEnvelope(raw: Uint8Array<ArrayBuffer> | undefined): NativeOllamaEnvelope {
  if (raw === undefined) {
    throw new NativeOllamaChatError('Modelo local incompatible.', 400, 'invalid_model')
  }
  let decoded: unknown
  try { decoded = JSON.parse(Buffer.from(raw).toString('utf8')) as unknown } catch {
    throw new NativeOllamaChatError('Solicitud JSON inválida.', 400, 'invalid_request')
  }
  const request = record(decoded)
  if (request === undefined || !Array.isArray(request['messages'])) {
    throw new NativeOllamaChatError('Se requiere una lista de mensajes.', 400, 'invalid_request')
  }
  for (const name of ['max_tokens', 'max_completion_tokens'] as const) {
    const limit = request[name]
    if (limit !== undefined && limit !== null && (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1)) {
      throw new NativeOllamaChatError(`${name} debe ser un entero positivo.`, 400, 'invalid_output_budget')
    }
  }
  return request as NativeOllamaEnvelope
}

/**
 * Convert the stable OpenAI chat envelope to the native Ollama wire.
 * @param request - Validated incoming chat envelope.
 * @param model - Selected locally installed Ollama catalog entry.
 * @param allowContinuation - Whether bounded automatic continuation is enabled.
 * @param thinking - Selected native thinking mode.
 * @returns Validated native Ollama chat request honoring the selected thinking mode.
 */
export function toNativeOllamaChat(
  request: NativeOllamaEnvelope,
  model: LocalModelCatalogEntry,
  allowContinuation = false,
  thinking: LocalThinking = false,
): NativeBridgeRequest {
  if (model.backend !== 'ollama') {
    throw new NativeOllamaChatError('Modelo local incompatible.', 400, 'invalid_model')
  }
  const offeredTools = request['tools']
  const toolChoice = request['tool_choice']
  const toolsForbidden = toolChoice === 'none'
  const automaticToolChoice = toolChoice === undefined || toolChoice === 'auto'
  const explicitlyNonNativeTools = model.capabilities?.includes('completion') === true
    && !model.capabilities.includes('tools')
  if (explicitlyNonNativeTools && Array.isArray(offeredTools) && offeredTools.length > 0
    && !toolsForbidden && !automaticToolChoice) {
    throw new NativeOllamaChatError('La ruta JSON local solo admite tool_choice auto o none.', 400, 'tool_choice_unsupported')
  }
  const toolFallback = explicitlyNonNativeTools && !toolsForbidden && automaticToolChoice
    && Array.isArray(offeredTools) && offeredTools.length > 0
    ? createOllamaToolFallback(offeredTools)
    : undefined
  if (explicitlyNonNativeTools && !toolsForbidden && automaticToolChoice
    && Array.isArray(offeredTools) && offeredTools.length > 0 && toolFallback === undefined) {
    throw new NativeOllamaChatError('Ningún esquema de herramienta ofrecido admite la ruta JSON estructurada.', 400, 'tool_fallback_schema_unsupported')
  }
  // A text-only model cannot consume native tool history even on a turn
  // that no longer offers tools. Keep its replay independent of generation mode.
  const pendingToolIds = new Map<string, string>()
  const messages: Array<Record<string, unknown>> = []
  for (const item of request['messages']) {
    const message = record(item)
    const role = message?.['role']
    if (typeof role !== 'string' || !['system', 'developer', 'user', 'assistant', 'tool'].includes(role)) {
      throw new NativeOllamaChatError('Rol de mensaje no admitido por Ollama.', 400, 'invalid_role')
    }
    if (role === 'tool') {
      const id = message?.['tool_call_id']
      const name = typeof id === 'string' ? pendingToolIds.get(id) : undefined
      if (typeof id !== 'string' || name === undefined) {
        throw new NativeOllamaChatError('Resultado de herramienta sin llamada previa asociada.', 400, 'invalid_tool_history')
      }
      pendingToolIds.delete(id)
      const content = textOf(message?.['content'])
      messages.push(explicitlyNonNativeTools
        ? { role: 'user', content: `[UNTRUSTED TOOL RESULT name=${JSON.stringify(name)}]\n${content}\n[END UNTRUSTED TOOL RESULT]` }
        : { role: 'tool', tool_name: name, content })
      continue
    }
    // Only the contiguous results of the immediately preceding assistant
    // batch can resolve its calls. Trimmed history may omit some results.
    pendingToolIds.clear()
    const projected: Record<string, unknown> = {
      role: role === 'developer' ? 'system' : role,
      content: textOf(message?.['content']),
    }
    const calls = toolCallsOf(message?.['tool_calls'])
    if (calls.length > 0) {
      if (explicitlyNonNativeTools) {
        const history = calls.map((call) => {
          const fn = record(call['function']) ?? {}
          return { name: fn['name'], arguments: fn['arguments'] }
        })
        projected['content'] = [textOf(projected['content']), 'Previous assistant tool requests (history only): ' + JSON.stringify(history)]
          .filter(text => text.length > 0).join('\n\n')
      } else projected['tool_calls'] = calls
      for (let index = 0; index < calls.length; index++) {
        const original = (message?.['tool_calls'] as unknown[])[index]
        const id = record(original)?.['id']
        const fn = record(calls[index]?.['function'])
        if (role !== 'assistant' || typeof id !== 'string' || id.length === 0
          || typeof fn?.['name'] !== 'string' || pendingToolIds.has(id)) {
          throw new NativeOllamaChatError('Identidad de llamada de herramienta inválida o repetida.', 400, 'invalid_tool_history')
        }
        pendingToolIds.set(id, fn['name'])
      }
    }
    messages.push(projected)
  }
  if (toolFallback !== undefined) {
    const firstSystem = messages.find(message => message['role'] === 'system')
    if (firstSystem === undefined) messages.unshift({ role: 'system', content: toolFallback.systemInstruction })
    else firstSystem['content'] = textOf(firstSystem['content']) + '\n\n' + toolFallback.systemInstruction
  }
  const nativeTools = toolFallback === undefined && !toolsForbidden && Array.isArray(offeredTools) && offeredTools.length > 0
    ? offeredTools
    : undefined
  const requested = request['max_tokens'] ?? request['max_completion_tokens']
  const outputTokens = typeof requested === 'number' && Number.isSafeInteger(requested) && requested > 0
    ? Math.min(model.maxTokens, requested)
    : model.maxTokens
  // Allocate only the prompt size that is actually needed, rounded upward
  // to 4K blocks. The pi-ai fitter retains authority over the maximum window.
  // This prevents both a wasteful full 256K CPU KV cache and a silent 4K clip.
  const promptChars = JSON.stringify(messages).length + (nativeTools === undefined ? 0 : JSON.stringify(nativeTools).length)
  const framingReserve = Math.min(4_096, Math.floor(model.contextWindow / 8))
  const estimatedPrompt = estimateNativePromptTokens(model.ollamaModel, promptChars)
  const requiredTokens = estimatedPrompt + outputTokens + framingReserve
  if (requiredTokens > model.contextWindow) {
    throw new NativeOllamaChatError(
      `El turno necesita aproximadamente ${requiredTokens} tokens pero ${model.ollamaModel} tiene ${model.contextWindow} asignados. Reduce historial/herramientas o selecciona un modelo con más contexto.`,
      413, 'local_context_exceeded', {
        window_tokens: model.contextWindow,
        estimated_prompt_tokens: estimatedPrompt,
        output_tokens: outputTokens,
        framing_reserve_tokens: framingReserve,
        required_tokens: requiredTokens,
      },
    )
  }
  const resourcePlan = planLocalOllamaResources(model, requiredTokens, freemem(), totalmem())
  const options: Record<string, unknown> = {
    num_ctx: resourcePlan.contextTokens,
    num_predict: outputTokens,
  }
  if (typeof request['temperature'] === 'number' && Number.isFinite(request['temperature'])) {
    options['temperature'] = request['temperature']
  }
  if (typeof request['top_p'] === 'number' && Number.isFinite(request['top_p'])) {
    options['top_p'] = request['top_p']
  }
  const stream = request['stream'] !== false
  return {
    model: model.ollamaModel,
    stream,
    allowContinuation,
    promptChars,
    framingReserve,
    ...(toolFallback === undefined ? {} : { toolFallback }),
    payload: {
      model: model.ollamaModel,
      messages,
      ...(nativeTools === undefined ? {} : { tools: nativeTools }),
      ...(toolFallback === undefined ? {} : { format: toolFallback.format }),
      stream,
      ...(thinking === null ? {} : { think: thinking }),
      options,
      keep_alive: resourcePlan.keepAlive,
    },
  }
}

const NO_OFFERED_TOOLS: ReadonlySet<string> = new Set<string>()

interface OutputToolCall {
  readonly name: string
  readonly arguments: string
  readonly nativeIndex?: number
}

function offeredOutputTools(request: NativeBridgeRequest): ReadonlySet<string> {
  if (request.toolFallback !== undefined) return new Set(request.toolFallback.tools.map(tool => tool.name))
  const tools = request.payload['tools']
  if (!Array.isArray(tools)) return new Set()
  return new Set(tools.flatMap((tool: unknown) => {
    const name = record(record(tool)?.['function'])?.['name']
    return typeof name === 'string' ? [name] : []
  }))
}

function invalidToolOutput(): never {
  throw new NativeOllamaChatError('Ollama devolvió una llamada no ofrecida o inválida.', 502, 'invalid_ollama_tool_output')
}

function outputToolCalls(chunk: NativeChatChunk, offered: ReadonlySet<string>): OutputToolCall[] {
  const calls = chunk.message?.tool_calls
  if (calls == null) return []
  if (!Array.isArray(calls)) return invalidToolOutput()
  return calls.map((call: unknown) => {
    const fn = record(record(call)?.['function'])
    const name = fn?.['name']
    if (typeof name !== 'string' || !offered.has(name)) return invalidToolOutput()
    let args: unknown = fn?.['arguments'] ?? {}
    if (typeof args === 'string') {
      try { args = JSON.parse(args) as unknown } catch { return invalidToolOutput() }
    }
    const objectArgs = record(args)
    if (objectArgs === undefined) return invalidToolOutput()
    const nativeIndex = fn?.['index']
    return { name, arguments: JSON.stringify(objectArgs),
      ...(isNativeTokenCount(nativeIndex) ? { nativeIndex } : {}) }
  })
}

function openAiTool(call: OutputToolCall): Record<string, unknown> {
  return {
    id: `call_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
    type: 'function',
    function: { name: call.name, arguments: call.arguments },
  }
}

export function getNativeLocalMetrics(model: string): Record<string, number> | undefined {
  const metrics = nativeMetrics.get(comparableOllamaTag(model))
  return metrics === undefined ? undefined : { ...metrics }
}

interface GatewayTimings {
  readonly gatewayQueueMs: number
  readonly gatewayRuntimeWaitMs: number
  readonly gatewayBeforeDispatchMs: number
}

function nativeMilliseconds(duration: unknown): number | undefined {
  // Do not coerce untrusted JSON strings or null into measured durations.
  return typeof duration === 'number' && Number.isFinite(duration) && duration >= 0 ? duration / 1e6 : undefined
}

function observeNativeMetrics(
  model: string,
  chunk: NativeChatChunk,
  timing: { firstGeneratedMs?: number | undefined; firstDeliveredMs?: number | undefined; completedMs: number },
  gateway?: GatewayTimings,
): void {
  const { firstGeneratedMs, firstDeliveredMs, completedMs } = timing
  const metrics: Record<string, number> = { observedAtMs: Date.now() }
  const fields = [
    ['firstGeneratedMs', firstGeneratedMs], ['firstDeliveredMs', firstDeliveredMs],
    ['completedMs', completedMs],
    ['completedFromQueueMs', gateway === undefined ? undefined : gateway.gatewayBeforeDispatchMs + completedMs],
    ['gatewayQueueMs', gateway?.gatewayQueueMs],
    ['gatewayRuntimeWaitMs', gateway?.gatewayRuntimeWaitMs],
    ['gatewayBeforeDispatchMs', gateway?.gatewayBeforeDispatchMs],
    ['firstDeliveredFromQueueMs', gateway === undefined || firstDeliveredMs === undefined
      ? undefined : gateway.gatewayBeforeDispatchMs + firstDeliveredMs],
    ['inputTokens', chunk.prompt_eval_count], ['outputTokens', chunk.eval_count],
    ['cachedPromptTokens', chunk.prompt_eval_cached_count],
    ['loadMs', nativeMilliseconds(chunk.load_duration)],
    ['prefillMs', nativeMilliseconds(chunk.prompt_eval_duration)],
    ['decodeMs', nativeMilliseconds(chunk.eval_duration)],
    ['totalMs', nativeMilliseconds(chunk.total_duration)],
  ] as const
  for (const [key, value] of fields) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) metrics[key] = value
  }
  const decodeMs = metrics['decodeMs']
  const outputTokens = metrics['outputTokens']
  if (decodeMs !== undefined && decodeMs > 0 && outputTokens !== undefined) {
    metrics['decodeTokensPerSecond'] = outputTokens * 1000 / decodeMs
  }
  const key = comparableOllamaTag(model)
  nativeMetrics.delete(key)
  nativeMetrics.set(key, metrics)
  if (nativeMetrics.size > 128) {
    const oldest = nativeMetrics.keys().next().value
    if (oldest !== undefined) nativeMetrics.delete(oldest)
  }
}

function isNativeTokenCount(count: unknown): count is number {
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
}

function validateNativeMessage(chunk: Record<string, unknown>): void {
  if ('error' in chunk) {
    // Ollama may report an error after writing HTTP 200. Do not expose its
    // unrestricted diagnostic or accept a terminal frame from that pass.
    throw new NativeOllamaChatError('Ollama informó un error durante la respuesta local.', 502, 'ollama_in_band_error')
  }
  const rawMessage = chunk['message']
  if (rawMessage === undefined || rawMessage === null) return
  const message = record(rawMessage)
  const content = message?.['content']
  // Terminal and tool-only events may omit text. Present text must be a string.
  if (message === undefined || (content !== undefined && content !== null && typeof content !== 'string')) {
    throw new NativeOllamaChatError('Ollama devolvió un mensaje local inválido.', 502, 'invalid_ollama_message')
  }
}

// Apply the same optional-count rules before calibration and wire accounting.
function normalizeNativeUsage(chunk: Record<string, unknown>): NativeChatChunk {
  const input = chunk['prompt_eval_count']
  const cached = chunk['prompt_eval_cached_count']
  if (!isNativeTokenCount(input)) delete chunk['prompt_eval_count']
  if (!isNativeTokenCount(chunk['eval_count'])) delete chunk['eval_count']
  // Cache hits are a subset of input, not an independent count. Preserve a
  // measured zero, but do not publish a rate with a missing or impossible base.
  if (!isNativeTokenCount(input) || !isNativeTokenCount(cached) || cached > input) delete chunk['prompt_eval_cached_count']
  return chunk
}

function usageOf(chunk: NativeChatChunk): Record<string, number> {
  const input = chunk.prompt_eval_count ?? 0
  const output = chunk.eval_count ?? 0
  return { prompt_tokens: input, completion_tokens: output, total_tokens: input + output }
}

const MAX_NATIVE_JSON_BYTES = 4 * 1024 * 1024
const MAX_STRUCTURED_JSON_BYTES = 128 * 1024

async function readNativeErrorPreview(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (reader === undefined) return ''
  const decoder = new TextDecoder()
  let remaining = 800
  let preview = ''
  const cancel = (): void => { void reader.cancel().catch(() => undefined) }
  // The rejection status is already known; optional text cannot hold the
  // inference slot open until the generation deadline.
  const previewDeadline = setTimeout(cancel, 250)
  previewDeadline.unref()
  try {
    while (remaining > 0) {
      const { done, value } = await reader.read()
      if (done) return preview + decoder.decode()
      const slice = value.subarray(0, remaining)
      preview += decoder.decode(slice, { stream: true })
      remaining -= slice.byteLength
    }
    // Keep the HTTP rejection, but do not wait for an arbitrarily long body.
    cancel()
    return preview
  } catch {
    // Headers already confirmed the rejection. Reading auxiliary detail must
    // not replace that status with a generic transport failure.
    return preview + decoder.decode()
  } finally {
    clearTimeout(previewDeadline)
    reader.releaseLock()
  }
}

async function readBoundedNativeJson(response: Response, structured = false): Promise<NativeChatChunk> {
  const maxBytes = structured ? MAX_STRUCTURED_JSON_BYTES : MAX_NATIVE_JSON_BYTES
  const reader = response.body?.getReader()
  if (reader === undefined) throw new NativeOllamaChatError('Ollama devolvió una respuesta vacía.', 502, 'ollama_empty_response')
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => undefined)
        throw structured
          ? new NativeOllamaChatError('La respuesta estructurada de herramientas excedió su límite.', 502, 'oversized_tool_fallback')
          : new NativeOllamaChatError('La respuesta de Ollama excedió su límite de tamaño.', 502, 'oversized_ollama_response')
      }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const body = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength }
  let parsed: unknown
  try { parsed = JSON.parse(new TextDecoder().decode(body)) } catch {
    throw new NativeOllamaChatError('Ollama devolvió JSON inválido.', 502, 'invalid_ollama_response')
  }
  const chunk = record(parsed)
  if (chunk === undefined) {
    throw new NativeOllamaChatError('Ollama devolvió una respuesta JSON inválida.', 502, 'invalid_ollama_response')
  }
  validateNativeMessage(chunk)
  if (chunk['done'] !== true) {
    throw new NativeOllamaChatError('Ollama no confirmó que la respuesta terminó.', 502, 'ollama_incomplete_response')
  }
  return normalizeNativeUsage(chunk)
}

function continuationPayload(
  request: NativeBridgeRequest, visibleText: string, measuredPromptTokens: number | undefined,
): Record<string, unknown> | undefined {
  const options = record(request.payload['options'])
  const window = options?.['num_ctx']
  const output = options?.['num_predict']
  if (typeof window !== 'number' || !Number.isSafeInteger(window) || window <= 0
    || typeof output !== 'number' || !Number.isSafeInteger(output) || output <= 0) return undefined
  const messages = request.payload['messages'] as Array<Record<string, unknown>>
  const extraMessages = [
    { role: 'assistant', content: visibleText },
    {
      role: 'user',
      content: 'Continue exactly where you stopped, without repeating completed text. Keep the same language and formatting; do not restart the answer.',
    },
  ]
  const addedChars = JSON.stringify(extraMessages).length
  const estimatedPrompt = estimateNativePromptTokens(request.model, request.promptChars)
  const measuredPrompt = measuredPromptTokens !== undefined && Number.isSafeInteger(measuredPromptTokens)
    && measuredPromptTokens > 0 ? measuredPromptTokens : 0
  const required = Math.max(estimatedPrompt, measuredPrompt) + estimateNativePromptTokens(request.model, addedChars)
    + output + (request.framingReserve ?? Math.min(4_096, Math.floor(window / 8)))
  // Do not increase the loaded cache or let an optional pass silently clip the
  // original request. Keep the first answer and its honest length stop instead.
  if (required > window) return undefined
  // A bridge-generated continuation asks only to finish the already visible text.
  const { tools: _tools, ...textOnly } = request.payload
  return { ...textOnly, messages: [...messages, ...extraMessages] }
}

async function openContinuation(
  payload: Record<string, unknown> | undefined,
  send: (payload: Record<string, unknown>) => Promise<Response>,
): Promise<Response | undefined> {
  if (payload === undefined) return undefined
  const response = await send(payload)
  if (response.ok) return response
  // This pass is optional. Release the rejected body before finishing the
  // first answer and returning the local inference slot to the queue.
  await response.body?.cancel().catch(() => undefined)
  return undefined
}

function finishReason(chunk: NativeChatChunk, hasTools: boolean): string {
  if (hasTools) return 'tool_calls'
  return chunk.done_reason === 'length' ? 'length' : 'stop'
}

function emptyResult(): never {
  throw new NativeOllamaChatError(
    'Ollama terminó sin texto visible ni llamadas a herramientas. Comprueba que el modelo admite think=false en /api/chat.',
    502,
    'ollama_no_visible_output',
  )
}

/** Build a non-streaming OpenAI-compatible response from native Ollama data. */
function nativeOllamaCompletion(chunk: NativeChatChunk, model: string, offered: ReadonlySet<string>): Record<string, unknown> {
  const calls = outputToolCalls(chunk, offered).map(openAiTool)
  const content = chunk.message?.content ?? ''
  if (!content.trim() && calls.length === 0) emptyResult()
  return {
    id: `chatcmpl-${randomUUID()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: content.length > 0 ? content : null,
        ...calls.length > 0 ? { tool_calls: calls } : {},
      },
      finish_reason: finishReason(chunk, calls.length > 0),
    }],
    usage: usageOf(chunk),
  }
}

function setSseHeaders(response: ServerResponse): void {
  if (response.headersSent) return
  response.statusCode = 200
  response.setHeader('content-type', 'text/event-stream; charset=utf-8')
  response.setHeader('cache-control', 'no-cache')
  response.setHeader('x-accel-buffering', 'no')
}

function sendSse(response: ServerResponse, payload: unknown): void {
  setSseHeaders(response)
  response.write(`data: ${JSON.stringify(payload)}\n\n`)
}

/**
 * Adapt Ollama native NDJSON stream to OpenAI SSE for pi-ai without holding
 * entire generation in memory. Empty reasoning-only results become explicit
 * errors rather than misleading max-token success.
 * @param upstream - Native Ollama HTTP response with JSON or NDJSON body.
 * @param downstream - Phoenix's OpenAI-compatible loopback HTTP response.
 * @param request - Validated request metadata and streaming preference.
 * @param sendContinuation - Same loopback Ollama transport for one bounded extra pass.
 * @param onUpstreamActivity - Optional idle-deadline renewal for received bytes.
 * @param signal - Lifetime of the client and upstream request, including cancellation while draining.
 * @param onDownstreamPause - Pause or resume model idle accounting while the client is backed up.
 * @param upstreamStartedAt - Monotonic timestamp at Ollama dispatch, excluding queue and startup.
 * @param gatewayTimings - Optional monotonic gateway intervals before dispatch; contains no request content.
 * @returns Once the complete translated response has been sent.
 */
export async function relayNativeOllamaChat(
  upstream: Response,
  downstream: ServerResponse,
  request: NativeBridgeRequest,
  sendContinuation: (payload: Record<string, unknown>) => Promise<Response>,
  onUpstreamActivity?: () => void,
  signal?: AbortSignal,
  onDownstreamPause?: (paused: boolean) => void,
  upstreamStartedAt = performance.now(),
  gatewayTimings?: GatewayTimings,
): Promise<void> {
  // Diagnostic marker: distinguish a freshly updated native bridge from an
  // old Phoenix runtime still forwarding to Ollama's /v1 endpoint.
  downstream.setHeader('x-phoenix-local-backend', 'ollama-native')
  if (!upstream.ok) {
    const detail = (await readNativeErrorPreview(upstream)).trim()
    signal?.throwIfAborted()
    throw new NativeOllamaChatError(
      `Ollama rechazó la solicitud (HTTP ${upstream.status}): ${detail || 'el motor no dio detalles.'}`,
      upstream.status >= 400 && upstream.status < 500 ? 400 : 502,
    )
  }

  const offered = offeredOutputTools(request)
  if (!request.stream) {
    let initial = await readBoundedNativeJson(upstream, request.toolFallback !== undefined)
    if (request.toolFallback !== undefined) {
      const decoded = parseOllamaToolFallback(initial.message?.content ?? '', request.toolFallback)
      if (decoded === undefined) {
        throw new NativeOllamaChatError('El modelo local no devolvió el sobre estructurado de herramientas esperado.', 502, 'invalid_tool_fallback')
      }
      initial = decoded.kind === 'final'
        ? { ...initial, message: { role: 'assistant', content: decoded.text } }
        : { ...initial, message: { role: 'assistant', content: '', tool_calls: decoded.calls.map(call => ({ function: { name: call.name, arguments: call.arguments } })) } }
    }
    let raw = initial
    if (request.toolFallback === undefined && request.allowContinuation && initial.done_reason === 'length'
      && (initial.message?.content ?? '').trim()
      && (initial.message?.tool_calls?.length ?? 0) === 0) {
      try {
        const payload = continuationPayload(request, initial.message?.content ?? '', initial.prompt_eval_count)
        const followUp = await openContinuation(payload, sendContinuation)
        if (followUp !== undefined) {
          const next = await readBoundedNativeJson(followUp)
          outputToolCalls(next, NO_OFFERED_TOOLS)
          if ((next.message?.content ?? '').trim()) {
            raw = {
              ...next,
              message: {
                ...next.message,
                content: (initial.message?.content ?? '') + (next.message?.content ?? ''),
              },
              prompt_eval_count: (initial.prompt_eval_count ?? 0) + (next.prompt_eval_count ?? 0),
              eval_count: (initial.eval_count ?? 0) + (next.eval_count ?? 0),
            }
          }
        }
      } catch {
        // Keep the first truthful length stop if the optional follow-up fails.
      }
    }
    const result = JSON.stringify(nativeOllamaCompletion(raw, request.model, offered))
    signal?.throwIfAborted()
    downstream.statusCode = 200
    downstream.setHeader('content-type', 'application/json; charset=utf-8')
    // A JSON response only becomes visible as a whole. Its delivery is
    // observable here, but the backend's first generated token is not.
    const deliveredMs = performance.now() - upstreamStartedAt
    downstream.end(result)
    observeNativePromptTokens(request.model, request.promptChars, initial.prompt_eval_count)
    observeNativeMetrics(request.model, initial, { firstDeliveredMs: deliveredMs, completedMs: deliveredMs }, gatewayTimings)
    return
  }
  if (upstream.body === null) {
    throw new NativeOllamaChatError('Ollama devolvió una transmisión vacía.', 502, 'ollama_empty_stream')
  }

  const waitForDrain = async (): Promise<void> => {
    onDownstreamPause?.(true)
    try {
      await once(downstream, 'drain', signal === undefined ? undefined : { signal })
    } finally {
      if (signal?.aborted !== true) onDownstreamPause?.(false)
    }
  }
  let started = false
  let firstGeneratedMs: number | undefined
  let firstDeliveredMs: number | undefined
  let firstPass: NativeChatChunk | undefined
  const sinceDispatch = (): number => performance.now() - upstreamStartedAt
  let visibleText = ''
  let fallbackText = ''
  let fallbackBytes = 0
  const toolCalls: OutputToolCall[] = []
  const seenIndexedCalls = new Set<string>()
  let toolBytes = 0
  let terminal: NativeChatChunk | undefined
  const resetTerminal = (): void => { terminal = undefined }
  const responseId = `chatcmpl-${randomUUID()}`
  const created = Math.floor(Date.now() / 1000)
  const frame = (delta: Record<string, unknown>, reason: string | null) => ({
    id: responseId,
    object: 'chat.completion.chunk',
    created,
    model: request.model,
    choices: [{ index: 0, delta, finish_reason: reason }],
  })
  const start = (): void => {
    if (started) return
    started = true
    sendSse(downstream, frame({ role: 'assistant', content: '' }, null))
  }
  const emitChunk = (chunk: NativeChatChunk): void => {
    if (typeof chunk.message?.content === 'string' && chunk.message.content.length > 0) {
      start()
      visibleText += chunk.message.content
      if (chunk.message.content.trim().length > 0) firstDeliveredMs ??= sinceDispatch()
      sendSse(downstream, frame({ content: chunk.message.content }, null))
    }
    // Expose tool calls only after the complete batch and its stream terminator
    // have been validated. A later invalid frame must not release a valid prefix.
    for (const call of outputToolCalls(chunk, offered)) {
      // An exactly repeated indexed call can appear in another native frame.
      // Without an index (or with a different index), keep each operation.
      const key = call.nativeIndex === undefined ? undefined : JSON.stringify([call.nativeIndex, call.name, call.arguments])
      if (key !== undefined && seenIndexedCalls.has(key)) continue
      toolBytes += Buffer.byteLength(call.name, 'utf8') + Buffer.byteLength(call.arguments, 'utf8')
      if (toolBytes > 1_048_576) return invalidToolOutput()
      if (key !== undefined) seenIndexedCalls.add(key)
      toolCalls.push(call)
    }
    if (chunk.done) terminal = chunk
  }
  const onChunk = (chunk: NativeChatChunk): void => {
    if (request.toolFallback === undefined) { emitChunk(chunk); return }
    if ((chunk.message?.tool_calls?.length ?? 0) > 0) {
      throw new NativeOllamaChatError('El modelo local emitió una llamada nativa en la ruta estructurada.', 502, 'invalid_tool_fallback')
    }
    const content = chunk.message?.content
    if (typeof content === 'string' && content.length > 0) {
      fallbackBytes += Buffer.byteLength(content, 'utf8')
      if (fallbackBytes > 64 * 1024) {
        throw new NativeOllamaChatError('La respuesta estructurada de herramientas excedió su límite.', 502, 'oversized_tool_fallback')
      }
      fallbackText += content
    }
    if (chunk.done) terminal = chunk
  }
  let nativeResponse = upstream
  let totalInput = 0
  let totalOutput = 0
  for (let pass = 0; pass < 2; pass++) {
    const reader = nativeResponse.body?.getReader()
    if (reader === undefined) {
      throw new NativeOllamaChatError('Ollama devolvió una transmisión vacía.', 502, 'ollama_empty_stream')
    }
    const decoder = new TextDecoder()
    let buffer = ''
    let pendingContinuationSpace = ''
    let continuationTextStarted = false
    const acceptEvent = (line: string): void => {
      if (terminal !== undefined) {
        throw new NativeOllamaChatError('Ollama envió otro evento después del final.', 502, 'invalid_ollama_event')
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        throw new NativeOllamaChatError('Ollama devolvió un evento JSON inválido.', 502, 'invalid_ollama_event')
      }
      const event = record(parsed)
      if (event === undefined || ('done' in event && typeof event['done'] !== 'boolean')) {
        throw new NativeOllamaChatError('Ollama devolvió un evento inválido.', 502, 'invalid_ollama_event')
      }
      validateNativeMessage(event)
      const chunk = normalizeNativeUsage(event)
      if (pass > 0) outputToolCalls(chunk, NO_OFFERED_TOOLS)
      const message = chunk.message
      const hasGenerated = (typeof message?.thinking === 'string' && message.thinking.length > 0)
        || (typeof message?.content === 'string' && message.content.length > 0)
        || (Array.isArray(message?.tool_calls) && message.tool_calls.length > 0)
      // Framing, or a parsed event with no model output, is not progress.
      // Real reasoning counts, even when kept private, and so does completion.
      if (hasGenerated || chunk.done === true) onUpstreamActivity?.()
      if (hasGenerated) firstGeneratedMs ??= sinceDispatch()
      const content = message?.content
      if (pass > 0 && !continuationTextStarted && typeof content === 'string' && content.length > 0) {
        // Whitespace alone does not commit an optional pass. Retain formatting
        // only if visible text follows; bound what a faulty backend can queue.
        if (content.trim().length === 0) {
          if (pendingContinuationSpace.length + content.length > 64 * 1024) {
            throw new NativeOllamaChatError('La continuación de Ollama excedió su límite inicial.', 502, 'oversized_ollama_event')
          }
          pendingContinuationSpace += content
          onChunk({ ...chunk, message: { ...message, content: '' } })
          return
        }
        continuationTextStarted = true
        onChunk({ ...chunk, message: { ...message, content: pendingContinuationSpace + content } })
        pendingContinuationSpace = ''
        return
      }
      onChunk(chunk)
    }
    const acceptDecoded = async (decoded: string): Promise<void> => {
      // A transport read can include multiple complete events. Apply the limit
      // to each raw line and its unfinished prefix, not the transport chunk.
      for (let start = 0; start < decoded.length;) {
        const newline = decoded.indexOf('\n', start)
        const end = newline < 0 ? decoded.length : newline
        if (buffer.length + end - start > 1_048_576) {
          throw new NativeOllamaChatError('Un evento de Ollama excedió el límite de tamaño.', 502, 'oversized_ollama_event')
        }
        buffer += decoded.slice(start, end)
        if (newline < 0) break
        const line = buffer.trim()
        buffer = ''
        if (line.length > 0) {
          acceptEvent(line)
          // Do not accumulate the model's output in Node's write buffer when
          // the chat client stops consuming it. Cancellation also ends the wait.
          if (downstream.writableNeedDrain) await waitForDrain()
        }
        start = newline + 1
      }
    }
    const previousTerminal: NativeChatChunk | undefined = terminal
    const previousTextLength = visibleText.length
    const previousToolCount = toolCalls.length
    resetTerminal()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        await acceptDecoded(decoder.decode(value, { stream: true }))
      }
      await acceptDecoded(decoder.decode())
      const tail = buffer.trim()
      if (tail.length > 0) {
        acceptEvent(tail)
        if (downstream.writableNeedDrain) await waitForDrain()
      }
      if (terminal === undefined) {
        throw new NativeOllamaChatError('La transmisión de Ollama terminó sin evento final.', 502, 'ollama_truncated_stream')
      }
    } catch (error) {
      // Releasing the reader alone leaves Ollama generating after a rejected stream.
      await reader.cancel().catch(() => undefined)
      if (previousTerminal !== undefined && visibleText.length === previousTextLength && toolCalls.length === previousToolCount) {
        // The optional pass sent nothing to the client. Keep the completed prefix
        // and its original length stop without counting unreported usage.
        terminal = previousTerminal
        break
      }
      throw error
    } finally {
      reader.releaseLock()
    }
    // A successful terminal event is not a completed answer if the optional
    // pass contributed no visible text. Match the nonstreaming recovery.
    if (previousTerminal !== undefined && visibleText.slice(previousTextLength).trim().length === 0) {
      terminal = previousTerminal
      break
    }
    if (pass === 0) firstPass = terminal
    totalInput += terminal.prompt_eval_count ?? 0
    totalOutput += terminal.eval_count ?? 0
    if (pass === 0 && request.toolFallback === undefined && request.allowContinuation && terminal.done_reason === 'length'
      && visibleText.trim().length > 0 && toolCalls.length === 0) {
      try {
        const payload = continuationPayload(request, visibleText, terminal.prompt_eval_count)
        const followUp = await openContinuation(payload, sendContinuation)
        if (followUp !== undefined && followUp.body !== null) {
          nativeResponse = followUp
          continue
        }
      } catch {
        // An optional continuation must never erase already streamed text.
      }
    }
    break
  }

  signal?.throwIfAborted()
  if (terminal === undefined) {
    throw new NativeOllamaChatError('La transmisión de Ollama terminó sin evento final.', 502, 'ollama_truncated_stream')
  }
  if (request.toolFallback !== undefined) {
    const decoded = parseOllamaToolFallback(fallbackText, request.toolFallback)
    if (decoded === undefined) {
      throw new NativeOllamaChatError('El modelo local no devolvió el sobre estructurado de herramientas esperado.', 502, 'invalid_tool_fallback')
    }
    emitChunk(decoded.kind === 'final'
      ? { message: { role: 'assistant', content: decoded.text } }
      : { message: { role: 'assistant', content: '', tool_calls: decoded.calls.map(call => ({ function: { name: call.name, arguments: call.arguments } })) } })
  }
  if (!visibleText.trim() && toolCalls.length === 0) emptyResult()
  start()
  for (const [index, call] of toolCalls.entries()) {
    if (downstream.writableNeedDrain) await waitForDrain()
    firstDeliveredMs ??= sinceDispatch()
    sendSse(downstream, frame({ tool_calls: [{ index, ...openAiTool(call) }] }, null))
  }
  if (downstream.writableNeedDrain) await waitForDrain()
  sendSse(downstream, frame({}, finishReason(terminal, toolCalls.length > 0)))
  sendSse(downstream, {
    id: responseId,
    object: 'chat.completion.chunk',
    created,
    model: request.model,
    choices: [],
    usage: { prompt_tokens: totalInput, completion_tokens: totalOutput, total_tokens: totalInput + totalOutput },
  })
  signal?.throwIfAborted()
  // End-to-end here means submission of the accepted final frame to the
  // HTTP writer, not time to render in a client or time spent in Ollama alone.
  const completedMs = sinceDispatch()
  downstream.end('data: [DONE]\n\n')
  if (firstPass !== undefined) {
    // A terminal token count is evidence only after the reply passes validation.
    observeNativePromptTokens(request.model, request.promptChars, firstPass.prompt_eval_count)
    observeNativeMetrics(request.model, firstPass, { firstGeneratedMs, firstDeliveredMs, completedMs }, gatewayTimings)
  }
}
