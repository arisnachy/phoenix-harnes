import { randomUUID } from 'node:crypto'
import { freemem, totalmem } from 'node:os'
import { mappedOllamaRunnerOptions, planLocalOllamaResources, ollamaHardwareOptions } from './resource-plan.js'
import { createOllamaToolFallback, parseOllamaToolFallback, type OllamaToolFallback } from './ollama-tool-fallback.ts'
import type { ServerResponse } from 'node:http'
import type { EventEmitter } from 'node:events'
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
  /** Native serialized prompt and output reservation, excluding optional preference. */
  readonly requiredContext: number
  readonly toolFallback?: OllamaToolFallback
}

/** Classified native Ollama conversion error with an HTTP status and stable code. */
export class NativeOllamaChatError extends Error {
  constructor(
    message: string,
    readonly statusCode = 502,
    readonly code = 'ollama_native_chat_error',
    readonly requiredContext?: number,
  ) {
    super(message)
    this.name = 'NativeOllamaChatError'
  }
}

// Bounded per-model calibration from real first-pass prompt usage. Only numeric
// counters are kept; no conversation content or cross-model assumptions.
const promptRatios = new Map<string, { ratio: number; at: number }>()

/** Conservative token-to-character ratio adjusted by recent model-reported prompt evaluations.
 * @param model - Exact Ollama model tag.
 * @returns Estimated tokens per serialized prompt character.
 */
export function nativePromptTokensPerChar(model: string): number {
  const observed = promptRatios.get(model)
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
  const previous = promptRatios.get(model)
  const ratio = Math.min(2, Math.max(1 / 3.5, tokens / chars * 1.1,
    previous !== undefined && Date.now() - previous.at < 24 * 60 * 60_000 ? previous.ratio * 0.98 : 0))
  promptRatios.delete(model)
  promptRatios.set(model, { ratio, at: Date.now() })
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

/** Map an explicit OpenAI structured output request to Ollama's native format.
 * @param value - Untrusted response_format from the local request.
 * @returns Native JSON constraint, or undefined for ordinary text.
 */
function nativeResponseFormat(value: unknown): 'json' | Record<string, unknown> | undefined {
  if (value === undefined) return undefined
  const format = record(value)
  if (format?.['type'] === 'text') return undefined
  if (format?.['type'] === 'json_object') return 'json'
  if (format?.['type'] === 'json_schema') {
    const schema = record(record(format['json_schema'])?.['schema'])
    if (schema !== undefined && Object.keys(schema).length > 0 && JSON.stringify(schema).length <= 32_768) return schema
  }
  throw new NativeOllamaChatError('Formato de respuesta estructurada inválido o no admitido.', 400, 'invalid_response_format')
}

const MAX_VISION_IMAGES = 4
const MAX_VISION_BASE64_CHARS = 8 * 1024 * 1024
// An admission margin, not a claim about model-specific image token geometry.
const VISION_TOKEN_RESERVE = 8192

/** Convert bounded embedded user images, never fetch a URL or infer support from a name.
 * @param value - OpenAI user content parts.
 * @param model - Exact selected model with independently reported capabilities.
 * @param budget - Per-request image limits shared across the history.
 * @returns Native user text and optional base64 image payloads.
 */
function nativeUserContent(
  value: unknown, model: LocalModelCatalogEntry, budget: { count: number; chars: number },
): Record<string, unknown> {
  if (!Array.isArray(value)) return { content: textOf(value) }
  const parts: string[] = []
  const images: string[] = []
  for (const item of value) {
    const part = record(item)
    if (part?.['type'] === 'text' && typeof part['text'] === 'string') {
      parts.push(part['text'])
      continue
    }
    if (part?.['type'] !== 'image_url' || model.capabilities?.includes('vision') !== true) {
      throw new NativeOllamaChatError('El modelo local no tiene capacidad visual verificada.', 400, 'unsupported_content')
    }
    const url = record(part['image_url'])?.['url']
    if (typeof url !== 'string' || url.length > MAX_VISION_BASE64_CHARS + 32) {
      throw new NativeOllamaChatError('Imagen local inválida o demasiado grande.', 400, 'invalid_local_image')
    }
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/u.exec(url)
    const mime = match?.[1]
    const encoded = match?.[2]
    if (encoded === undefined || encoded.length % 4 !== 0 || budget.count >= MAX_VISION_IMAGES
      || budget.chars + encoded.length > MAX_VISION_BASE64_CHARS) {
      throw new NativeOllamaChatError('Solo se admiten imágenes locales PNG, JPEG o WebP en base64 dentro del límite de la solicitud.', 400, 'invalid_local_image')
    }
    const bytes = Buffer.from(encoded, 'base64')
    const signature = mime === 'png' ? bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      : mime === 'jpeg' ? bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
        : bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP'
    if (!signature || bytes.toString('base64') !== encoded) {
      throw new NativeOllamaChatError('La imagen local no coincide con el formato declarado.', 400, 'invalid_local_image')
    }
    budget.count += 1
    budget.chars += encoded.length
    images.push(encoded)
  }
  return { content: parts.join('\n'), ...(images.length === 0 ? {} : { images }) }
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

/**
 * Convert the stable OpenAI chat envelope to the native Ollama wire.
 * @param raw - Incoming JSON bytes from pi-ai.
 * @param model - Selected locally installed Ollama catalog entry.
 * @returns Validated native Ollama chat request honoring the selected thinking mode.
 */
export function toNativeOllamaChat(
  raw: Uint8Array<ArrayBuffer> | undefined,
  model: LocalModelCatalogEntry,
  allowContinuation = false,
  thinking: LocalThinking = false,
  harnessMinimum = 0,
  adaptiveOutput = false,
  nativeMaxExperiment = false,
): NativeBridgeRequest {
  if (raw === undefined || model.backend !== 'ollama') {
    throw new NativeOllamaChatError('Modelo local incompatible.', 400, 'invalid_model')
  }
  // An explicit host-side experiment delegates allocation to Ollama, without
  // claiming that the native maximum is physically resident.
  if (nativeMaxExperiment && model.nativeContextWindow !== undefined
    && Number.isSafeInteger(model.nativeContextWindow) && model.nativeContextWindow >= 4096) {
    // The architectural ceiling is available when the turn needs it. Remove
    // the cold preference so a full request reserves only its working context.
    const { preferredContextWindow: _coldPreference, ...activeModel } = model
    model = { ...activeModel, contextWindow: model.nativeContextWindow }
  }
  let decoded: unknown
  try { decoded = JSON.parse(Buffer.from(raw).toString('utf8')) as unknown } catch {
    throw new NativeOllamaChatError('Solicitud JSON inválida.', 400, 'invalid_request')
  }
  const request = record(decoded)
  if (request === undefined || !Array.isArray(request['messages'])) {
    throw new NativeOllamaChatError('Se requiere una lista de mensajes.', 400, 'invalid_request')
  }
  // Explicit native thinking applies to this request only. Generic OpenAI
  // reasoning_effort remains governed by the existing configured local mode.
  const requestedThinking = request['think']
  if (requestedThinking !== undefined && requestedThinking !== null
    && typeof requestedThinking !== 'boolean' && (typeof requestedThinking !== 'string' || requestedThinking.trim() === '')) {
    throw new NativeOllamaChatError('Valor de razonamiento local inválido.', 400, 'invalid_thinking')
  }
  const effectiveThinking = requestedThinking === undefined ? thinking : requestedThinking
  const responseFormat = nativeResponseFormat(request['response_format'])
  // The same authorized schema set should render in the same order across
  // turns. Preserve every definition and all fields; invalid or ambiguous
  // catalogs retain the original order and existing validation path.
  const rawTools = request['tools']
  const offeredTools = ((): unknown => {
    if (!Array.isArray(rawTools)) return rawTools
    const named = rawTools.map((tool: unknown) => ({ tool, name: record(record(tool)?.['function'])?.['name'] }))
    if (named.some(entry => typeof entry.name !== 'string' || entry.name.length === 0)
      || new Set(named.map(entry => entry.name)).size !== named.length) return rawTools
    return named.sort((a, b) => String(a.name) < String(b.name) ? -1 : String(a.name) > String(b.name) ? 1 : 0)
      .map(entry => entry.tool)
  })()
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
  if (responseFormat !== undefined && Array.isArray(offeredTools) && offeredTools.length > 0 && !toolsForbidden) {
    throw new NativeOllamaChatError('Formato estructurado y herramientas simultáneas no admitidos en esta ruta local.', 400, 'response_format_tool_conflict')
  }
  const format = toolFallback?.format ?? responseFormat
  const imageBudget = { count: 0, chars: 0 }
  const toolIds = new Map<string, string>()
  const messages: Array<Record<string, unknown>> = []
  for (const item of request['messages']) {
    const message = record(item)
    const role = message?.['role']
    if (typeof role !== 'string' || !['system', 'developer', 'user', 'assistant', 'tool'].includes(role)) {
      throw new NativeOllamaChatError('Rol de mensaje no admitido por Ollama.', 400, 'invalid_role')
    }
    if (role === 'tool') {
      const id = message?.['tool_call_id']
      const name = typeof id === 'string' ? toolIds.get(id) : undefined
      if (!name) {
        throw new NativeOllamaChatError('Resultado de herramienta sin llamada previa asociada.', 400, 'invalid_tool_history')
      }
      const content = textOf(message?.['content'])
      messages.push(toolFallback === undefined
        ? { role: 'tool', tool_name: name, content }
        : { role: 'user', content: `[UNTRUSTED TOOL RESULT name=${JSON.stringify(name)}]\n${content}\n[END UNTRUSTED TOOL RESULT]` })
      continue
    }
    const projected: Record<string, unknown> = {
      role: role === 'developer' ? 'system' : role,
      ...(role === 'user' ? nativeUserContent(message?.['content'], model, imageBudget) : { content: textOf(message?.['content']) }),
    }
    const calls = toolCallsOf(message?.['tool_calls'])
    if (calls.length > 0) {
      if (toolFallback !== undefined) {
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
        if (typeof id === 'string' && typeof fn?.['name'] === 'string') toolIds.set(id, fn['name'])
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
  const planningOutput = typeof requested === 'number' && Number.isFinite(requested) && requested > 0
    ? Math.min(model.maxTokens, Math.floor(requested))
    : model.maxTokens
  // Recalculate the actual native request instead of treating the adapter's
  // independent planning estimate as mandatory for automatic output.
  const textMessages = imageBudget.count === 0 ? messages : messages.map((message) => {
    const { images: _images, ...textMessage } = message
    return textMessage
  })
  const promptChars = JSON.stringify(textMessages).length + (nativeTools === undefined ? 0 : JSON.stringify(nativeTools).length)
    + (format === undefined ? 0 : JSON.stringify(format).length)
  const estimatedPrompt = estimateNativePromptTokens(model.ollamaModel, promptChars)
    + imageBudget.count * VISION_TOKEN_RESERVE
  // Automatic output uses a prompt-sized framing margin, stable across
  // allocation changes. Do not make a small request pay for a large preference.
  const framingReserve = adaptiveOutput
    ? Math.min(4_096, Math.max(1024, Math.ceil(estimatedPrompt / 8)))
    : Math.min(4_096, Math.floor(model.contextWindow / 8))
  const promptReserve = estimatedPrompt + framingReserve
  const resident = model.residentContextWindow ?? 0
  const activeCapacity = resident >= 4096 && (model.residentBytes ?? 0) > 0
    ? Math.min(resident, model.contextWindow) : model.contextWindow
  const availableOutput = activeCapacity - promptReserve
  // An automatic response can use every remaining token. Its usual planning
  // reserve is not a reason to grow a fitting resident window unnecessarily.
  const requiredOutput = adaptiveOutput && availableOutput >= Math.min(256, planningOutput)
    ? Math.min(planningOutput, availableOutput) : planningOutput
  const nativeMinimum = promptReserve + requiredOutput
  const requiredTokens = adaptiveOutput ? nativeMinimum
    : Math.max(nativeMinimum, Number.isSafeInteger(harnessMinimum) && harnessMinimum > 0 ? harnessMinimum : 0)
  if (requiredTokens > model.contextWindow) {
    throw new NativeOllamaChatError(
      `El turno necesita aproximadamente ${requiredTokens} tokens pero ${model.ollamaModel} tiene ${model.contextWindow} asignados. Reduce historial/herramientas o selecciona un modelo con más contexto.`,
      413, 'local_context_exceeded', requiredTokens,
    )
  }
  const resourcePlan = planLocalOllamaResources(model, requiredTokens, freemem(), totalmem())
  // Automatic generation uses the remaining admitted physical context, not
  // the provisional reply reserve. EOS still ends short replies naturally.
  // Explicit client caps keep their existing meaning.
  const outputTokens = adaptiveOutput
    ? Math.max(1, resourcePlan.contextTokens - promptReserve)
    : planningOutput
  const options: Record<string, unknown> = {
    num_ctx: resourcePlan.contextTokens,
    ...ollamaHardwareOptions(),
    ...mappedOllamaRunnerOptions(model.ollamaModel),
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
    // The adaptive pass can already consume its full window. Never blindly
    // append a second full-window pass to the completed first pass.
    allowContinuation: !adaptiveOutput && allowContinuation && responseFormat === undefined && imageBudget.count === 0,
    // Do not contaminate the text tokenizer calibration with visual tokens.
    promptChars: imageBudget.count === 0 ? promptChars : 0,
    requiredContext: requiredTokens,
    ...(toolFallback === undefined ? {} : { toolFallback }),
    payload: {
      model: model.ollamaModel,
      messages,
      ...(nativeTools === undefined ? {} : { tools: nativeTools }),
      ...(format === undefined ? {} : { format }),
      stream,
      ...(effectiveThinking === null ? {} : { think: effectiveThinking }),
      options,
      keep_alive: resourcePlan.keepAlive,
    },
  }
}

/** Normalize an unambiguous scalar search query without changing its contents. */
export function normalizeLocalToolArguments(name: string | undefined, raw: unknown): unknown {
  const args = record(raw)
  if (name !== 'web_search' || args === undefined || typeof args['queries'] !== 'string' || args['queries'].trim() === '') return raw
  return { ...args, queries: [args['queries']] }
}

function openAiTools(calls: NativeToolCall[]): Array<Record<string, unknown>> {
  return calls.map((call, index) => ({
    id: `call_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
    type: 'function',
    function: {
      name: call.function?.name ?? '',
      arguments: JSON.stringify(normalizeLocalToolArguments(call.function?.name, call.function?.arguments ?? {})),
    },
    index,
  }))
}

/** Most recent completed native pass, containing numeric timings only. */
const nativeMetrics = new Map<string, Record<string, number>>()
const nativePrewarmMetrics = new Map<string, Record<string, number>>()

/** Last actual completed prefix evaluation, separate from user-turn timings. */
export function getNativeLocalPrewarmMetrics(model: string): Record<string, number> | undefined {
  const metrics = nativePrewarmMetrics.get(model)
  return metrics === undefined ? undefined : { ...metrics }
}

export function getNativeLocalMetrics(model: string): Record<string, number> | undefined {
  const metrics = nativeMetrics.get(model)
  return metrics === undefined ? undefined : { ...metrics }
}

function observeNativeMetrics(model: string, chunk: NativeChatChunk, timing?: {
  firstNativeEventMs: number | undefined
  firstVisibleMs: number | undefined
  nativeRequestMs: number
  nativePasses: number
}, cognitivePrewarm = false): void {
  const metrics: Record<string, number> = { observedAtMs: Date.now() }
  const fields = [
    ['inputTokens', chunk.prompt_eval_count], ['outputTokens', chunk.eval_count],
    ['cachedPromptTokens', nativeCacheCount(chunk)],
    ['loadMs', chunk.load_duration === undefined ? undefined : chunk.load_duration / 1e6],
    ['prefillMs', chunk.prompt_eval_duration === undefined ? undefined : chunk.prompt_eval_duration / 1e6],
    ['decodeMs', chunk.eval_duration === undefined ? undefined : chunk.eval_duration / 1e6],
    ['totalMs', chunk.total_duration === undefined ? undefined : chunk.total_duration / 1e6],
    ['firstNativeEventMs', timing?.firstNativeEventMs], ['firstVisibleMs', timing?.firstVisibleMs],
    ['nativeRequestMs', timing?.nativeRequestMs], ['nativePasses', timing?.nativePasses],
  ] as const
  for (const [key, value] of fields) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) metrics[key] = value
  }
  const decodeMs = metrics['decodeMs']
  const outputTokens = metrics['outputTokens']
  if (decodeMs !== undefined && decodeMs > 0 && outputTokens !== undefined) {
    metrics['decodeTokensPerSecond'] = outputTokens * 1000 / decodeMs
  }
  const target = cognitivePrewarm ? nativePrewarmMetrics : nativeMetrics
  target.delete(model)
  target.set(model, metrics)
  // Only the completed streaming request has aggregate bridge timing. Keep
  // native observations separate from agent telemetry; no guessed joins.
  if (timing !== undefined && !cognitivePrewarm) {
    (process as EventEmitter).emit('phoenix:telemetry:native', { at: metrics['observedAtMs'], model, metrics: { ...metrics } })
  }
  if (target.size > 128) {
    const oldest = target.keys().next().value
    if (oldest !== undefined) target.delete(oldest)
  }
}

// Ollama prompt_eval_count includes cached input. Do not add cache hits to
// the total, and do not invent a hit when the native counter is unavailable.
function nativeCacheCount(chunk: NativeChatChunk): number | undefined {
  const cached = chunk.prompt_eval_cached_count
  const input = chunk.prompt_eval_count
  return typeof cached === 'number' && Number.isSafeInteger(cached) && cached >= 0
    && typeof input === 'number' && Number.isSafeInteger(input) && cached <= input ? cached : undefined
}

function usageOf(chunk: NativeChatChunk): Record<string, unknown> {
  const input = chunk.prompt_eval_count ?? 0
  const output = chunk.eval_count ?? 0
  const cached = nativeCacheCount(chunk)
  return { prompt_tokens: input, completion_tokens: output, total_tokens: input + output,
    ...(cached === undefined ? {} : { prompt_tokens_details: { cached_tokens: cached } }),
  }
}

async function readBoundedNativeJson(response: Response, maxBytes: number): Promise<NativeChatChunk> {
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
        await reader.cancel().catch(() => undefined)
        throw new NativeOllamaChatError('La respuesta estructurada de herramientas excedió su límite.', 502, 'oversized_tool_fallback')
      }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const body = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength }
  try { return JSON.parse(new TextDecoder().decode(body)) as NativeChatChunk } catch {
    throw new NativeOllamaChatError('Ollama devolvió JSON inválido.', 502, 'invalid_ollama_response')
  }
}

function continuationPayload(request: NativeBridgeRequest, visibleText: string): Record<string, unknown> {
  const messages = request.payload['messages'] as Array<Record<string, unknown>>
  return {
    ...request.payload,
    // The ongoing answer stays visible in the same Phoenix turn. The extra
    // native pass is local-only and never alters the persisted conversation.
    messages: [
      ...messages,
      { role: 'assistant', content: visibleText },
      {
        role: 'user',
        content: 'Continue exactly where you stopped, without repeating completed text. Keep the same language and formatting; do not restart the answer.',
      },
    ],
  }
}

/** Recover one empty completed generation, before any visible output or call.
 * Keep the exact model, admitted context, output cap, history and tool schemas.
 * @param request - Original validated native request.
 * @returns A transient native request with a direct visible-response instruction when it fits.
 */
function emptyRecoveryPayload(request: NativeBridgeRequest): Record<string, unknown> {
  const payload = request.payload
  const messages = payload['messages'] as Array<Record<string, unknown>>
  const options = record(payload['options']) ?? {}
  const directive = 'Return a visible answer to the current user request, or call an offered tool if needed. Do not return only internal thinking. Keep the original task and permissions.'
  const first = messages[0]
  const projected = first?.['role'] === 'system'
    ? [{ ...first, content: textOf(first['content']) + '\n\n' + directive }, ...messages.slice(1)]
    : [{ role: 'system', content: directive }, ...messages]
  const window = options['num_ctx']
  const output = options['num_predict']
  const promptChars = JSON.stringify(projected).length + (payload['tools'] === undefined ? 0 : JSON.stringify(payload['tools']).length)
    + (payload['format'] === undefined ? 0 : JSON.stringify(payload['format']).length)
  const fits = typeof window === 'number' && typeof output === 'number'
    && estimateNativePromptTokens(request.model, promptChars) + output + Math.min(4096, Math.floor(window / 8)) <= window
  // Do not persist this temporary recovery choice or expose hidden reasoning.
  return { ...payload, think: false, ...(fits ? { messages: projected } : {}) }
}

function hasNativeOutput(chunk: NativeChatChunk): boolean {
  return (chunk.message?.content ?? '').trim().length > 0
    || (chunk.message?.tool_calls ?? []).some(call => typeof call.function?.name === 'string' && call.function.name.length > 0)
}

function finishReason(chunk: NativeChatChunk, hasTools: boolean): string {
  if (hasTools) return 'tool_calls'
  return chunk.done_reason === 'length' ? 'length' : 'stop'
}

function emptyResult(): never {
  throw new NativeOllamaChatError(
    'Ollama terminó sin texto visible ni llamadas a herramientas, incluso después de la recuperación local. Comprueba la plantilla y la compatibilidad de razonamiento del modelo.',
    502,
    'ollama_no_visible_output',
  )
}

/** Build a non-streaming OpenAI-compatible response from native Ollama data. */
function nativeOllamaCompletion(chunk: NativeChatChunk, model: string): Record<string, unknown> {
  const calls = openAiTools(chunk.message?.tool_calls ?? [])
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
        ...calls.length > 0 ? { tool_calls: calls.map(({ index: _index, ...call }) => call) } : {},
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
 * @param onUpstreamActivity - Optional idle watchdog renewal.
 * @param upstreamStartedAt - Monotonic clock at native dispatch, including prefill.
 * @param cognitivePrewarm - Explicit bounded internal prefix probe; never a user-turn observation.
 * @returns Once the complete translated response has been sent.
 */
export async function relayNativeOllamaChat(
  upstream: Response,
  downstream: ServerResponse,
  request: NativeBridgeRequest,
  sendContinuation: (payload: Record<string, unknown>) => Promise<Response>,
  onUpstreamActivity?: () => void,
  upstreamStartedAt = performance.now(),
  cognitivePrewarm = false,
): Promise<void> {
  // Diagnostic marker: distinguish a freshly updated native bridge from an
  // old Phoenix runtime still forwarding to Ollama's /v1 endpoint.
  if (!downstream.headersSent) downstream.setHeader('x-phoenix-local-backend', 'ollama-native')
  if (!upstream.ok) {
    const detail = (await upstream.text()).slice(0, 800)
    throw new NativeOllamaChatError(
      `Ollama rechazó la solicitud (HTTP ${upstream.status}): ${detail}`,
      upstream.status >= 400 && upstream.status < 500 ? 400 : 502,
    )
  }

  if (!request.stream) {
    let initial = request.toolFallback === undefined
      ? await upstream.json() as NativeChatChunk
      : await readBoundedNativeJson(upstream, 128 * 1024)
    let recovered = false
    let initialUsage: { input: number; output: number; cached: number | undefined } | undefined
    if (initial.done === true && !hasNativeOutput(initial) && !downstream.destroyed) {
      observeNativePromptTokens(request.model, request.promptChars, initial.prompt_eval_count)
      observeNativeMetrics(request.model, initial)
      initialUsage = { input: initial.prompt_eval_count ?? 0, output: initial.eval_count ?? 0, cached: nativeCacheCount(initial) }
      onUpstreamActivity?.()
      const retry = await sendContinuation(emptyRecoveryPayload(request))
      if (!downstream.headersSent) downstream.setHeader('x-phoenix-local-recovery', 'empty-output')
      if (retry.ok) {
        initial = request.toolFallback === undefined
          ? await retry.json() as NativeChatChunk : await readBoundedNativeJson(retry, 128 * 1024)
        recovered = true
      } else {
        await retry.body?.cancel()
        emptyResult()
      }
      if (!hasNativeOutput(initial)) emptyResult()
    }
    if (request.toolFallback !== undefined) {
      const decoded = parseOllamaToolFallback(initial.message?.content ?? '', request.toolFallback)
      if (decoded === undefined) {
        throw new NativeOllamaChatError('El modelo local no devolvió el sobre estructurado de herramientas esperado.', 502, 'invalid_tool_fallback')
      }
      initial = decoded.kind === 'final'
        ? { ...initial, message: { role: 'assistant', content: decoded.text } }
        : { ...initial, message: { role: 'assistant', content: '', tool_calls: decoded.calls.map(call => ({ function: { name: call.name, arguments: call.arguments } })) } }
    }
    if (!recovered) observeNativePromptTokens(request.model, request.promptChars, initial.prompt_eval_count)
    observeNativeMetrics(request.model, initial)
    let raw = initialUsage === undefined ? initial : { ...initial,
      prompt_eval_count: initialUsage.input + (initial.prompt_eval_count ?? 0),
      eval_count: initialUsage.output + (initial.eval_count ?? 0),
      ...(initialUsage.cached === undefined && nativeCacheCount(initial) === undefined ? {} : {
        prompt_eval_cached_count: (initialUsage.cached ?? 0) + (nativeCacheCount(initial) ?? 0),
      }),
    }
    if (!recovered && request.toolFallback === undefined && request.allowContinuation && initial.done_reason === 'length'
      && (initial.message?.content ?? '').trim()
      && (initial.message?.tool_calls?.length ?? 0) === 0) {
      try {
        const followUp = await sendContinuation(continuationPayload(request, initial.message?.content ?? ''))
        if (followUp.ok) {
          const next = await followUp.json() as NativeChatChunk
          if ((next.message?.content ?? '').trim() || (next.message?.tool_calls?.length ?? 0) > 0) {
            raw = {
              ...next,
              message: {
                ...next.message,
                content: (initial.message?.content ?? '') + (next.message?.content ?? ''),
              },
              prompt_eval_count: (initial.prompt_eval_count ?? 0) + (next.prompt_eval_count ?? 0),
              eval_count: (initial.eval_count ?? 0) + (next.eval_count ?? 0),
              ...(nativeCacheCount(initial) === undefined && nativeCacheCount(next) === undefined ? {} : {
                prompt_eval_cached_count: (nativeCacheCount(initial) ?? 0) + (nativeCacheCount(next) ?? 0),
              }),
            }
          }
        }
      } catch {
        // Keep the first truthful length stop if the optional follow-up fails.
      }
    }
    const result = nativeOllamaCompletion(raw, request.model)
    downstream.statusCode = 200
    downstream.setHeader('content-type', 'application/json; charset=utf-8')
    downstream.end(JSON.stringify(result))
    return
  }
  if (upstream.body === null) {
    throw new NativeOllamaChatError('Ollama devolvió una transmisión vacía.', 502, 'ollama_empty_stream')
  }

  let started = false
  // Stream callbacks can change this flag between awaited reads.
  const hasStarted = (): boolean => started
  let firstNativeEventMs: number | undefined
  let firstVisibleMs: number | undefined
  let firstPass: NativeChatChunk | undefined
  let nativePasses = 0
  const elapsed = (): number => Math.max(0, performance.now() - upstreamStartedAt)
  let visibleText = ''
  let fallbackText = ''
  let fallbackBytes = 0
  const toolCalls: NativeToolCall[] = []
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
    firstVisibleMs = elapsed()
    // A reasoning-only event or partial JSON envelope is not visible output.
    // Measure the actual first answer/tool frame before committing SSE headers.
    if (!downstream.headersSent) downstream.setHeader('x-phoenix-local-first-visible-ms', String(firstVisibleMs))
    sendSse(downstream, frame({ role: 'assistant', content: '' }, null))
  }
  const emitChunk = (chunk: NativeChatChunk): void => {
    if (typeof chunk.message?.content === 'string' && chunk.message.content.length > 0) {
      const text = started ? chunk.message.content : visibleText + chunk.message.content
      visibleText += chunk.message.content
      if (started || text.trim().length > 0) {
        start()
        sendSse(downstream, frame({ content: text }, null))
      }
    }
    for (const call of chunk.message?.tool_calls ?? []) {
      if (typeof call.function?.name !== 'string' || call.function.name.length === 0) continue
      start()
      const index = toolCalls.length
      toolCalls.push(call)
      sendSse(downstream, frame({
        tool_calls: [{
          index,
          id: `call_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
          type: 'function',
          function: {
            name: call.function.name,
            arguments: JSON.stringify(normalizeLocalToolArguments(call.function.name, call.function.arguments ?? {})),
          },
        }],
      }, null))
    }
    if (chunk.done) terminal = chunk
  }
  const onChunk = (chunk: NativeChatChunk): void => {
    firstNativeEventMs ??= elapsed()
    if (cognitivePrewarm || request.toolFallback === undefined) { emitChunk(chunk); return }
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
  let totalCached: number | undefined
  for (let pass = 0; pass < 2; pass++) {
    const reader = nativeResponse.body?.getReader()
    if (reader === undefined) {
      throw new NativeOllamaChatError('Ollama devolvió una transmisión vacía.', 502, 'ollama_empty_stream')
    }
    const decoder = new TextDecoder()
    let buffer = ''
    resetTerminal()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value.byteLength > 0) onUpstreamActivity?.()
        buffer += decoder.decode(value, { stream: true })
        if (buffer.length > 1_048_576) {
          throw new NativeOllamaChatError('Un evento de Ollama excedió el límite de tamaño.', 502, 'oversized_ollama_event')
        }
        while (true) {
          const newline = buffer.indexOf('\n')
          if (newline < 0) break
          const line = buffer.slice(0, newline).trim()
          buffer = buffer.slice(newline + 1)
          if (line.length > 0) onChunk(JSON.parse(line) as NativeChatChunk)
        }
      }
      const tail = (buffer + decoder.decode()).trim()
      if (tail.length > 0) onChunk(JSON.parse(tail) as NativeChatChunk)
    } finally {
      reader.releaseLock()
    }
    if (terminal === undefined) {
      throw new NativeOllamaChatError('La transmisión de Ollama terminó sin evento final.', 502, 'ollama_truncated_stream')
    }
    nativePasses += 1
    if (pass === 0) {
      firstPass = terminal
      if (!cognitivePrewarm) {
        observeNativePromptTokens(request.model, request.promptChars, terminal.prompt_eval_count)
        observeNativeMetrics(request.model, terminal)
      }
    }
    totalInput += terminal.prompt_eval_count ?? 0
    totalOutput += terminal.eval_count ?? 0
    const cached = nativeCacheCount(terminal)
    if (cached !== undefined) totalCached = (totalCached ?? 0) + cached
    // A one-token probe may legitimately end on incomplete structured JSON.
    // Keep the exact native payload, but never retry or parse its tool output.
    if (cognitivePrewarm) break
    if (pass === 0 && !hasStarted() && !visibleText.trim() && toolCalls.length === 0
      && !fallbackText.trim() && !downstream.destroyed) {
      onUpstreamActivity?.()
      const retry = await sendContinuation(emptyRecoveryPayload(request))
      if (!downstream.headersSent) downstream.setHeader('x-phoenix-local-recovery', 'empty-output')
      if (retry.ok && retry.body !== null) {
        visibleText = ''
        fallbackText = ''
        fallbackBytes = 0
        nativeResponse = retry
        continue
      }
      await retry.body?.cancel()
      emptyResult()
    }
    if (pass === 0 && request.toolFallback === undefined && request.allowContinuation && terminal.done_reason === 'length'
      && visibleText.trim().length > 0 && toolCalls.length === 0) {
      try {
        const followUp = await sendContinuation(continuationPayload(request, visibleText))
        if (followUp.ok && followUp.body !== null) {
          nativeResponse = followUp
          continue
        }
      } catch {
        // An optional continuation must never erase already streamed text.
      }
    }
    break
  }

  if (terminal === undefined) {
    throw new NativeOllamaChatError('La transmisión de Ollama terminó sin evento final.', 502, 'ollama_truncated_stream')
  }
  if (!cognitivePrewarm && request.toolFallback !== undefined) {
    if (!fallbackText.trim()) emptyResult()
    const decoded = parseOllamaToolFallback(fallbackText, request.toolFallback)
    if (decoded === undefined) {
      throw new NativeOllamaChatError('El modelo local no devolvió el sobre estructurado de herramientas esperado.', 502, 'invalid_tool_fallback')
    }
    emitChunk(decoded.kind === 'final'
      ? { message: { role: 'assistant', content: decoded.text } }
      : { message: { role: 'assistant', content: '', tool_calls: decoded.calls.map(call => ({ function: { name: call.name, arguments: call.arguments } })) } })
  }
  if (!cognitivePrewarm && !visibleText.trim() && toolCalls.length === 0) emptyResult()
  start()
  // Preserve first-pass engine counters; separately report complete native
  // request timing including buffered fallback and any successful retry.
  if (firstPass !== undefined) observeNativeMetrics(request.model, firstPass, {
    firstNativeEventMs, firstVisibleMs, nativeRequestMs: elapsed(), nativePasses,
  }, cognitivePrewarm)
  sendSse(downstream, frame({}, finishReason(terminal, toolCalls.length > 0)))
  sendSse(downstream, {
    id: responseId,
    object: 'chat.completion.chunk',
    created,
    model: request.model,
    choices: [],
    usage: { prompt_tokens: totalInput, completion_tokens: totalOutput, total_tokens: totalInput + totalOutput,
      ...(totalCached === undefined ? {} : { prompt_tokens_details: { cached_tokens: totalCached } }),
    },
  })
  downstream.end('data: [DONE]\n\n')
}
