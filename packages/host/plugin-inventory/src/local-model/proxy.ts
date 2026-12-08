import { addAbortListener, once } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Agent as LocalTransportAgent } from 'undici'
import type { LocalModelRuntimeManager } from './manager.js'
import { getLocalModel } from './catalog.js'
import { LocalInferenceAdmissionError, localInferenceAdmission, type InferenceAdmissionLease } from './inference-admission.js'
import { getStrataRuntimeStatus, runStrataBenchmark } from './strata-runtime.ts'
import type { LocalModelCatalogEntry, LocalThinking } from './types.js'
import { NativeOllamaChatError, nativePromptTokensPerChar, parseNativeOllamaEnvelope, relayNativeOllamaChat, toNativeOllamaChat, getNativeLocalMetrics } from './ollama-native-chat.js'

/** Stable loopback port exposed to the normal Phoenix LLM provider. */
export const PHOENIX_LOCAL_PROXY_PORT = 17_842

/** Stable OpenAI-compatible base URL used by the `phoenix-local` provider. */
export const PHOENIX_LOCAL_PROXY_BASE_URL = `http://127.0.0.1:${String(PHOENIX_LOCAL_PROXY_PORT)}/v1`

/** Internal route metadata header emitted by the Phoenix Local adapter. */
export const PHOENIX_LOCAL_MODEL_HEADER = 'x-phoenix-local-model-id'
const PHOENIX_LOCAL_CONTEXT_WINDOW_HEADER = 'x-phoenix-local-context-window'
/** Loopback-only endpoint that reports the selected model without starting it. */
export const PHOENIX_LOCAL_METADATA_PATH = '/phoenix-local/metadata'
/** Inspect the already running managed Strata process. */
export const PHOENIX_LOCAL_STRATA_STATUS_PATH = '/phoenix-local/strata/status'
/** Run an explicit bounded probe against the already running managed Strata process. */
export const PHOENIX_LOCAL_STRATA_BENCHMARK_PATH = '/phoenix-local/strata/benchmark'
/** Marker required by the built-in Phoenix Local provider on loopback. */
export const PHOENIX_LOCAL_PROXY_AUTHORIZATION = 'Bearer phoenix-local'

const MAX_REQUEST_BYTES = 16 * 1024 * 1024
/** Abort a silent streaming Ollama connection, not an actively generating CPU model. */
const OLLAMA_STREAM_IDLE_TIMEOUT_MS = 8 * 60_000
/** A silent optional JSON pass cannot hold an already verified answer indefinitely. */
const OLLAMA_JSON_CONTINUATION_MAX_MS = 90_000
/** Bound admitted local requests from queue entry through the final response. */
const LOCAL_REQUEST_MAX_MS = 10 * 60_000

interface LocalProxyOptions {
  port?: number
  ollamaDeadlineMs?: number
  ggufDeadlineMs?: number
  requestDeadlineMs?: number
}

async function readBody(request: IncomingMessage): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (request.method === 'GET' || request.method === 'HEAD') return undefined
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
    size += buffer.length
    if (size > MAX_REQUEST_BYTES) throw new Error('Phoenix Local request is larger than 16 MiB.')
    chunks.push(buffer)
  }
  const body = Buffer.concat(chunks)
  const copy = new Uint8Array(new ArrayBuffer(body.length))
  copy.set(body)
  return copy
}

function requestHeaders(request: IncomingMessage): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue
    if (name.toLowerCase() === 'host' || name.toLowerCase() === 'content-length'
      || name.toLowerCase() === 'x-phoenix-local-auto-continue'
      || name.toLowerCase() === PHOENIX_LOCAL_CONTEXT_WINDOW_HEADER
      || name.toLowerCase() === PHOENIX_LOCAL_MODEL_HEADER) continue
    if (Array.isArray(value)) value.forEach((item) =>{  headers.append(name, item) })
    else headers.set(name, value)
  }
  return headers
}

function jsonResponse(response: ServerResponse, statusCode: number, payload: unknown): void {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8')
  response.statusCode = statusCode
  response.setHeader('content-type', 'application/json; charset=utf-8')
  response.setHeader('content-length', encoded.byteLength)
  response.end(encoded)
}

function ggufChatStreamFlag(body: Uint8Array | undefined, isStrata: boolean): boolean | undefined {
  if (body === undefined || body.byteLength === 0) return undefined
  try {
    const parsed: unknown = JSON.parse(Buffer.from(body).toString('utf8'))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    const { messages, stream } = parsed as { messages?: unknown; stream?: unknown }
    if (isStrata && (!Array.isArray(messages) || messages.length === 0
      || (stream !== undefined && typeof stream !== 'boolean'))) return undefined
    return stream === true
  } catch {
    return undefined
  }
}

/**
 * Adapt Phoenix's stable provider model name to the model already in Ollama.
 * Preserve explicitly configured Ollama thinking levels while capping CPU
 * replies and retaining caller tool declarations and streaming flags.
 * The rewritten request never leaves 127.0.0.1.
 * @param suffix - Route on the local OpenAI-compatible backend.
 * @param body - Original encoded request body.
 * @param model - Selected local catalog entry.
 * @param thinking - Configured reasoning level from the runtime.
 * @returns The original or adapted encoded body.
 */
export function rewriteOllamaOpenAiBody(
  suffix: string,
  body: Uint8Array<ArrayBuffer> | undefined,
  model: LocalModelCatalogEntry | undefined,
  thinking: LocalThinking = false,
): Uint8Array<ArrayBuffer> | undefined {
  if (body === undefined || model === undefined || model.backend === 'llama-server') return body
  if (model.backend === 'strata') {
    if (suffix.split('?')[0] !== '/chat/completions') throw new Error('Strata route supports chat completions only')
    const parsed: unknown = JSON.parse(Buffer.from(body).toString('utf8'))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid Strata request')
    const value = parsed as Record<string, unknown>
    const requested = value.max_tokens ?? value.max_completion_tokens
    value.model = model.strataModelName
    value.max_tokens = typeof requested === 'number' && Number.isFinite(requested) && requested > 0 ? Math.min(Math.floor(requested),model.maxTokens) : model.maxTokens
    delete value.max_completion_tokens
    delete value.max_output_tokens
    return new Uint8Array(Buffer.from(JSON.stringify(value),'utf8'))
  }
  if (!model.ollamaModel) return body
  const route = suffix.split('?')[0]
  if (route !== '/chat/completions' && route !== '/responses') return body
  const original = JSON.parse(Buffer.from(body).toString('utf8')) as unknown
  if (typeof original !== 'object' || original === null || Array.isArray(original)) {
    throw new Error('Invalid Phoenix Local JSON request.')
  }
  const request = original as Record<string, unknown>
  const limitField = route === '/responses' ? 'max_output_tokens' : 'max_tokens'
  const requested = request[limitField] ?? (route === '/chat/completions' ? request['max_completion_tokens'] : undefined)
  const maxTokens = typeof requested === 'number' && Number.isFinite(requested) && requested > 0
    ? Math.min(Math.floor(requested), model.maxTokens)
    : model.maxTokens
  const adapted: Record<string, unknown> = {
    ...request,
    model: model.ollamaModel,
    [limitField]: maxTokens,
  }
  if (route === '/chat/completions') {
    // The Ollama OpenAI-compatible endpoint documents max_tokens, not
    // max_completion_tokens. Do not send two conflicting output budgets.
    delete adapted['max_completion_tokens']
    delete adapted['max_output_tokens']
    if (thinking === false) adapted['reasoning_effort'] = 'none'
    else if (typeof thinking === 'string') adapted['reasoning_effort'] = thinking
    else delete adapted['reasoning_effort']
    delete adapted['reasoning']
  } else {
    if (thinking === null) {
      delete adapted['think']
      delete adapted['reasoning']
    } else {
      adapted['think'] = thinking
      adapted['reasoning'] = { effort: thinking === false ? 'none' : thinking === true ? 'high' : thinking }
    }
  }
  const encoded = Buffer.from(JSON.stringify(adapted), 'utf8')
  const copy = new Uint8Array(new ArrayBuffer(encoded.length))
  copy.set(encoded)
  return copy
}

function responseHeaders(source: Headers, target: ServerResponse): void {
  source.forEach((value, name) => {
    if (name.toLowerCase() === 'content-encoding'
      || name.toLowerCase() === 'content-length'
      || name.toLowerCase() === 'transfer-encoding'
      || name.toLowerCase() === 'connection') return
    target.setHeader(name, value)
  })
}

/**
 * Stop waiting for a disconnected caller without cancelling the manager's
 * shared startup. Another admitted request can wait on that same operation.
 */
async function waitForRuntimeStartup(manager: LocalModelRuntimeManager, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const cancelled = Promise.withResolvers<never>()
  const listener = addAbortListener(signal, () => {
    const reason: unknown = signal.reason
    cancelled.reject(reason instanceof Error ? reason : new DOMException('Local request cancelled', 'AbortError'))
  })
  try {
    return await Promise.race([manager.ensureRunning(), cancelled.promise])
  } finally {
    listener[Symbol.dispose]()
  }
}

/** Keep model requests on the endpoint selected by the Host, including follow-ups. */
async function fetchPinnedLocal(
  endpoint: string | URL,
  options: RequestInit,
  dispatcher?: LocalTransportAgent,
): Promise<Response> {
  const init: RequestInit & { dispatcher?: LocalTransportAgent } = {
    ...options, redirect: 'manual', ...(dispatcher === undefined ? {} : { dispatcher }),
  }
  const response = await fetch(endpoint, init)
  if (response.status >= 300 && response.status < 400) {
    void response.body?.cancel().catch(() => undefined)
    throw new NativeOllamaChatError(
      'Phoenix Local rechazó una redirección del motor. No se reenvió la solicitud.',
      502,
      'phoenix_local_redirect_blocked',
    )
  }
  return response
}

async function forward(
  manager: LocalModelRuntimeManager,
  request: IncomingMessage,
  response: ServerResponse,
  options: LocalProxyOptions,
  nativeStreamTransport: LocalTransportAgent,
): Promise<void> {
  let admission: InferenceAdmissionLease | undefined
  let releaseInference: (() => void) | undefined
  let clearIdleTimer: (() => void) | undefined
  let backendName = 'motor local'
  let awaitingBackendHeaders = false
  const clientClosed = new AbortController()
  const onClientClose = (): void => { clientClosed.abort() }
  response.once('close', onClientClose)
  try {
    const incomingPath = request.url ?? '/v1'
    const suffix = incomingPath.startsWith('/v1') ? incomingPath.slice(3) : incomingPath
    // The adapter asks for metadata before fitting a request. Keep this path
    // independent from the backend lifecycle so a stopped model remains
    // inspectable and a context switch cannot wake the wrong process.
    if (request.method === 'GET' && suffix.split('?')[0] === PHOENIX_LOCAL_METADATA_PATH) {
      if (request.headers.authorization !== PHOENIX_LOCAL_PROXY_AUTHORIZATION) {
        jsonResponse(response, 401, {
          error: { message: 'Phoenix Local metadata requires the loopback provider authorization.', type: 'phoenix_local_unauthorized' },
        })
        return
      }
      await manager.refreshSelectedOllamaContext()
      const selected = manager.selectedModelMetadata?.() ?? getLocalModel(manager.snapshot().selectedModelId)
      if (selected === undefined) {
        jsonResponse(response, 409, { error: { message: 'Phoenix Local no reconoce el modelo seleccionado.' } })
        return
      }
      jsonResponse(response, 200, {
        selectedModelId: selected.id,
        contextWindow: selected.contextWindow,
        maxTokens: selected.maxTokens,
        ...(selected.backend === 'ollama' ? {
          promptTokensPerChar: nativePromptTokensPerChar(selected.ollamaModel),
          ...(selected.residentBytes === undefined ? {} : { residentBytes: selected.residentBytes }),
          ...(selected.residentVramBytes === undefined ? {} : { residentVramBytes: selected.residentVramBytes }),
          ...(selected.residentContextWindow === undefined ? {} : { residentContextWindow: selected.residentContextWindow }),
          lastNativePass: getNativeLocalMetrics(selected.ollamaModel),
        } : {}),
        nativeContextWindow: selected.nativeContextWindow,
      })
      return
    }
    const route = suffix.split('?')[0]
    const isStrataStatus = route === PHOENIX_LOCAL_STRATA_STATUS_PATH
    const isStrataBenchmark = route === PHOENIX_LOCAL_STRATA_BENCHMARK_PATH
    if (isStrataStatus || isStrataBenchmark) {
      if (request.headers.authorization !== PHOENIX_LOCAL_PROXY_AUTHORIZATION) {
        jsonResponse(response, 401, { error: { type: 'phoenix_local_unauthorized' } })
        return
      }
      if (request.method !== (isStrataBenchmark ? 'POST' : 'GET')) {
        jsonResponse(response, 405, { error: { type: 'phoenix_local_method_not_allowed' } })
        return
      }
      const runtime = manager.snapshot()
      const model = manager.selectedModelMetadata?.() ?? getLocalModel(runtime.selectedModelId)
      if (model?.backend !== 'strata' || model.id !== runtime.selectedModelId
        || runtime.mode === 'off' || runtime.phase !== 'running' || runtime.port === undefined
        || runtime.baseUrl !== `http://127.0.0.1:${runtime.port}/v1`) {
        jsonResponse(response, 409, { error: { type: 'phoenix_local_strata_not_running' } })
        return
      }
      if (isStrataBenchmark) {
        admission = await localInferenceAdmission.acquire({
          profile: { key: model.id, reservationBytes: 0 },
          signal: clientClosed.signal,
        })
        const current = manager.snapshot()
        if (current.selectedModelId !== model.id || current.phase !== 'running' || current.baseUrl !== runtime.baseUrl) {
          jsonResponse(response, 409, { error: { type: 'phoenix_local_strata_not_running' } })
          return
        }
      }
      clientClosed.signal.throwIfAborted()
      if (isStrataBenchmark) {
        releaseInference = manager.acquireInference?.(model.id)
        const measurement = await runStrataBenchmark(model, runtime.port, clientClosed.signal)
        if (!response.destroyed) jsonResponse(response, 200, measurement)
        return
      }
      // A status read is not inference. Let Stop and local recovery proceed,
      // then discard an observation from a runtime that is no longer current.
      const measurement = await getStrataRuntimeStatus(model, runtime.port)
      if (response.destroyed) return
      const current = manager.snapshot()
      if (current.selectedModelId !== model.id || current.mode === 'off' || current.phase !== 'running'
        || current.baseUrl !== runtime.baseUrl || current.port !== runtime.port || current.pid !== runtime.pid) {
        jsonResponse(response, 409, { error: { type: 'phoenix_local_strata_not_running' } })
        return
      }
      jsonResponse(response, 200, measurement)
      return
    }
    const body = await readBody(request)
    const runtime = manager.snapshot()
    const selected = manager.selectedModelMetadata?.() ?? getLocalModel(runtime.selectedModelId)
    const requestedModel = request.headers[PHOENIX_LOCAL_MODEL_HEADER]
    const requestedModelId = Array.isArray(requestedModel) ? requestedModel[0] : requestedModel
    if (requestedModelId !== undefined && requestedModelId !== runtime.selectedModelId) {
      jsonResponse(response, 409, {
        error: {
          message: `Phoenix Local cambió de modelo durante la solicitud. Reintenta con el modelo seleccionado (${runtime.selectedModelId}).`,
          type: 'phoenix_local_model_mismatch',
          expected_model: runtime.selectedModelId,
          requested_model: requestedModelId,
        },
      })
      return
    }
    if (selected === undefined) {
      jsonResponse(response, 409, {
        error: {
          message: `Phoenix Local no reconoce el modelo seleccionado: ${runtime.selectedModelId}.`,
          type: 'phoenix_local_unknown_model',
        },
      })
      return
    }
    const isStrata = selected.backend === 'strata'
    const isOllama = selected.backend === 'ollama'
    if (isStrata && request.method === 'POST' && route === '/responses') {
      jsonResponse(response, 404, {
        error: {
          message: 'Strata admite /chat/completions, no /responses.',
          type: 'phoenix_local_unsupported_route',
        },
      })
      return
    }
    // Validate the request before taking a slot or waking a cold GGUF model.
    let ggufStreaming = false
    if (request.method === 'POST' && route === '/chat/completions'
      && (selected.backend === 'llama-server' || isStrata)) {
      const streamFlag = ggufChatStreamFlag(body, isStrata)
      if (streamFlag === undefined) {
        jsonResponse(response, 400, {
          error: {
            message: isStrata
              ? 'Strata requiere un JSON con mensajes y un valor booleano si se indica stream.'
              : 'Phoenix Local requiere un objeto JSON válido para el chat.',
            type: 'phoenix_local_invalid_request',
          },
        })
        return
      }
      ggufStreaming = streamFlag
    }
    const ollamaEnvelope = request.method === 'POST' && route === '/chat/completions' && isOllama
      ? parseNativeOllamaEnvelope(body) : undefined
    backendName = isOllama ? 'Ollama' : isStrata ? 'Strata' : 'llama-server'
    // A cold startup consumes the same budget as queueing and inference. The
    // deadline releases this request's slot, not the manager's shared launch.
    const queuedAt = performance.now()
    const deadline = AbortSignal.timeout(options.requestDeadlineMs ?? LOCAL_REQUEST_MAX_MS)
    const requestSignal = AbortSignal.any([clientClosed.signal, deadline])
    if (request.method === 'POST' && (route === '/chat/completions' || route === '/responses')) {
      try {
        admission = await localInferenceAdmission.acquire({
          profile: { key: selected.id, reservationBytes: body?.byteLength ?? 0 },
          signal: requestSignal,
        })
      } catch (error) {
        deadline.throwIfAborted()
        throw error
      }
    }
    requestSignal.throwIfAborted()
    const admittedAt = performance.now()
    const admittedRuntime = manager.snapshot()
    const admittedModelId = admittedRuntime.selectedModelId
    if (admittedModelId !== selected.id) {
      jsonResponse(response, 409, {
        error: {
          message: 'Phoenix Local cambió de modelo mientras esperaba. Reintenta la solicitud.',
          type: 'phoenix_local_model_mismatch',
          expected_model: admittedModelId,
          requested_model: selected.id,
        },
      })
      return
    }
    const allowContinuation = request.headers['x-phoenix-local-auto-continue'] === '1'
    const admittedThinking = admittedRuntime.thinking === undefined ? false : admittedRuntime.thinking
    const currentOllamaModel = () => {
      const model = manager.selectedModelMetadata?.() ?? getLocalModel(selected.id)
      if (model?.backend !== 'ollama' || model.id !== selected.id) {
        throw new NativeOllamaChatError('Phoenix Local cambió de modelo. Reintenta la solicitud.', 409, 'phoenix_local_model_mismatch')
      }
      return model
    }
    // Validate the request against current capabilities and memory only after
    // admission: the selected model inventory may have refreshed while queued.
    const admittedOllamaModel = ollamaEnvelope === undefined ? undefined : currentOllamaModel()
    let nativeChat = ollamaEnvelope === undefined || admittedOllamaModel === undefined
      ? undefined : toNativeOllamaChat(ollamaEnvelope, admittedOllamaModel, allowContinuation, admittedThinking)
    // Strata recovery may stop and replace its own stale backend. Don't take
    // the active-stream lease until that recovery has succeeded; the global
    // admission slot still serializes chat and benchmark work during startup.
    if (!isStrata) releaseInference = manager.acquireInference?.(runtime.selectedModelId)
    const startupAt = performance.now()
    const backendBaseUrl = await waitForRuntimeStartup(manager, requestSignal)
    const gatewayRuntimeWaitMs = performance.now() - startupAt
    requestSignal.throwIfAborted()
    if (response.destroyed) return
    // Starting a managed backend can await a download/process health check.
    // Re-read the selection before rewriting or forwarding so a concurrent
    // Settings switch cannot send a request fitted for the previous model to
    // the new backend.
    const startedRuntime = manager.snapshot()
    if (startedRuntime.selectedModelId !== runtime.selectedModelId) {
      jsonResponse(response, 409, {
        error: {
          message: 'Phoenix Local cambió de modelo mientras se iniciaba. Reintenta la solicitud.',
          type: 'phoenix_local_model_mismatch',
          expected_model: startedRuntime.selectedModelId,
          requested_model: runtime.selectedModelId,
        },
      })
      return
    }
    if (isStrata) {
      if (startedRuntime.mode === 'off' || startedRuntime.phase !== 'running' || startedRuntime.baseUrl !== backendBaseUrl) {
        jsonResponse(response, 409, { error: {
          message: 'El motor Strata cambió durante el arranque. Reintenta con el modelo local seleccionado.',
          type: 'phoenix_local_strata_not_running',
        } })
        return
      }
      releaseInference = manager.acquireInference?.(startedRuntime.selectedModelId)
    }
    // Startup can finish just as the user stops or disables the local model.
    // A user-owned Ollama service can still listen after PHOENIX disconnects.
    if (admission !== undefined && !isStrata) {
      if (startedRuntime.mode === 'off') {
        jsonResponse(response, 503, { error: {
          message: 'Phoenix Local se apagó mientras se iniciaba. Actívalo en Settings para volver a intentarlo.',
          type: 'phoenix_local_disabled',
        } })
        return
      }
      if (startedRuntime.phase !== 'running') {
        jsonResponse(response, 503, { error: {
          message: 'Phoenix Local se detuvo durante el arranque. Reintenta con el modelo local seleccionado.',
          type: 'phoenix_local_not_running',
        } })
        return
      }
    }
    if (admission !== undefined && !isStrata && startedRuntime.baseUrl !== undefined
      && startedRuntime.baseUrl !== backendBaseUrl) {
      jsonResponse(response, 503, { error: {
        message: 'El motor local cambió de endpoint durante el arranque. Reintenta con el mismo modelo.',
        type: 'phoenix_local_endpoint_changed',
      } })
      return
    }
    // Managed backends can reopen with a smaller context while the request
    // waits. Read their current limits before dispatching the previously fit turn.
    const managedInference = (selected.backend === 'llama-server' || isStrata)
      && request.method === 'POST' && (route === '/chat/completions' || route === '/responses')
    const startedModel = managedInference ? manager.selectedModelMetadata?.() ?? getLocalModel(startedRuntime.selectedModelId) : selected
    if (managedInference && (startedModel?.id !== selected.id || startedModel.backend !== selected.backend)) {
      jsonResponse(response, 409, { error: {
        message: 'Phoenix Local cambió de modelo mientras se iniciaba. Reintenta la solicitud.',
        type: 'phoenix_local_model_mismatch',
      } })
      return
    }
    const fittedContextHeader = request.headers[PHOENIX_LOCAL_CONTEXT_WINDOW_HEADER]
    if (managedInference && startedModel !== undefined
      && typeof fittedContextHeader === 'string' && /^\d+$/u.test(fittedContextHeader)) {
      const fittedContextWindow = Number(fittedContextHeader)
      if (Number.isSafeInteger(fittedContextWindow) && fittedContextWindow > startedModel.contextWindow) {
        jsonResponse(response, 413, { error: {
          type: 'local_context_exceeded',
          message: 'local_context_exceeded: Phoenix Local reinició con una ventana menor. Vuelve a ajustar el turno al mismo modelo.',
        } })
        return
      }
    }
    const thinking = startedRuntime.thinking === undefined ? false : startedRuntime.thinking
    // Inventory can update the allocation or capabilities without changing the
    // selected ID during startup. Never dispatch a request using a stale plan.
    if (admittedOllamaModel !== undefined && ollamaEnvelope !== undefined) {
      const startedOllamaModel = currentOllamaModel()
      if (startedOllamaModel !== admittedOllamaModel || thinking !== admittedThinking) {
        nativeChat = toNativeOllamaChat(ollamaEnvelope, startedOllamaModel, allowContinuation, thinking)
      }
    }
    const forwardedBody = nativeChat === undefined
      ? request.method === 'POST' ? rewriteOllamaOpenAiBody(suffix, body, startedModel, thinking) : body
      : (() => {
        const encoded = Buffer.from(JSON.stringify(nativeChat.payload), 'utf8')
        const copy = new Uint8Array(new ArrayBuffer(encoded.length))
        copy.set(encoded)
        return copy
      })()
    // Larger GGUF prompts need time for CPU prefill. Renew the idle deadline
    // on a native event or GGUF bytes. Nonstreaming cannot report progress.
    const idleMs = nativeChat?.stream === true ? (options.ollamaDeadlineMs ?? OLLAMA_STREAM_IDLE_TIMEOUT_MS)
      : ggufStreaming ? (options.ggufDeadlineMs ?? Math.min(OLLAMA_STREAM_IDLE_TIMEOUT_MS, 45_000 + (body?.byteLength ?? 0) * 4))
        : undefined
    const streamIdle = new AbortController()
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    const markActivity = (): void => {
      if (idleMs === undefined || streamIdle.signal.aborted) return
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        streamIdle.abort(new DOMException('The local model stopped streaming', 'TimeoutError'))
      }, idleMs)
      idleTimer.unref()
    }
    const stopIdleTimer = (): void => {
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      idleTimer = undefined
    }
    clearIdleTimer = stopIdleTimer
    markActivity()
    const signal = idleMs === undefined ? requestSignal : AbortSignal.any([requestSignal, streamIdle.signal])
    const setDownstreamPaused = (paused: boolean): void => {
      // A backpressured reader is not evidence that the model has stalled.
      // Client disconnect and the absolute lifetime are still enforced.
      if (paused) stopIdleTimer()
      else if (!signal.aborted) markActivity()
    }
    // A backend startup or health probe may outlive the RAM sample used
    // to grant this slot. Recheck before dispatching any admitted inference.
    admission?.assertMemoryAvailable()
    const started = performance.now()
    awaitingBackendHeaders = true
    const upstream = await fetchPinnedLocal(nativeChat === undefined
      ? `${backendBaseUrl}${suffix}`
      : new URL('/api/chat', backendBaseUrl), {
      method: request.method ?? 'POST',
      headers: requestHeaders(request),
      ...(forwardedBody === undefined ? {} : { body: forwardedBody }),
      signal,
    }, nativeChat?.stream === true ? nativeStreamTransport : undefined)
    awaitingBackendHeaders = false
    markActivity()
    if (nativeChat !== undefined) {
      // The transport receives the idle signal; the relay only receives client
      // cancellation and the overall deadline so it can finish a valid prefix.
      await relayNativeOllamaChat(upstream, response, nativeChat, async (payload) => {
        // A verified first pass may outlive the RAM sample used to admit it.
        // The relay preserves that output if this optional second pass cannot start.
        signal.throwIfAborted()
        const current = manager.snapshot()
        if (current.mode === 'off') {
          throw new NativeOllamaChatError('Phoenix Local está apagado.', 503, 'phoenix_local_disabled')
        }
        if (current.phase !== 'running') {
          throw new NativeOllamaChatError('Phoenix Local ya no está ejecutándose.', 503, 'phoenix_local_not_running')
        }
        if (current.selectedModelId !== selected.id) {
          throw new NativeOllamaChatError('Phoenix Local cambió de modelo.', 409, 'phoenix_local_model_mismatch')
        }
        if (current.baseUrl !== undefined && current.baseUrl !== backendBaseUrl) {
          throw new NativeOllamaChatError('El motor local cambió de endpoint.', 503, 'phoenix_local_endpoint_changed')
        }
        // Do not start another pass with a reasoning mode the user has
        // since changed. The next explicit turn uses the new setting.
        const currentThinking = current.thinking === undefined ? false : current.thinking
        if (currentThinking !== thinking) {
          throw new NativeOllamaChatError('Phoenix Local cambió el modo de razonamiento.', 409, 'phoenix_local_thinking_changed')
        }
        const currentModel = currentOllamaModel()
        if (payload['model'] !== currentModel.ollamaModel) {
          throw new NativeOllamaChatError('Phoenix Local cambió de modelo.', 409, 'phoenix_local_model_mismatch')
        }
        // A revised context limit also applies to optional passes. Do not
        // resize or clip a continuation fitted to the original request.
        const payloadOptions = payload['options']
        if (payloadOptions !== null && typeof payloadOptions === 'object' && 'num_ctx' in payloadOptions
          && typeof payloadOptions.num_ctx === 'number' && payloadOptions.num_ctx > currentModel.contextWindow) {
          throw new NativeOllamaChatError('Phoenix Local redujo el contexto disponible.', 413, 'local_context_exceeded')
        }
        if (payloadOptions !== null && typeof payloadOptions === 'object' && 'num_predict' in payloadOptions
          && typeof payloadOptions.num_predict === 'number' && payloadOptions.num_predict > currentModel.maxTokens) {
          throw new NativeOllamaChatError('Phoenix Local redujo el límite de salida.', 413, 'local_output_limit_changed')
        }
        admission?.assertMemoryAvailable()
        // Keep the main request alive so a timeout here can return its first
        // result. Streaming already has an idle timer driven by progress.
        const continuationSignal = idleMs !== undefined ? signal : AbortSignal.any([
          signal, AbortSignal.timeout(options.ollamaDeadlineMs ?? OLLAMA_JSON_CONTINUATION_MAX_MS),
        ])
        return fetchPinnedLocal(new URL('/api/chat', backendBaseUrl), {
          method: 'POST',
          headers: requestHeaders(request),
          body: JSON.stringify(payload),
          signal: continuationSignal,
        })
      }, markActivity, requestSignal, setDownstreamPaused, started, {
        gatewayQueueMs: admittedAt - queuedAt,
        gatewayRuntimeWaitMs,
        gatewayBeforeDispatchMs: started - queuedAt,
      })
      return
    }
    response.statusCode = upstream.status
    responseHeaders(upstream.headers, response)
    if (upstream.body === null) {
      response.end()
      return
    }
    const reader = upstream.body.getReader()
    let firstByte = true
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value.byteLength > 0) markActivity()
        if (firstByte) {
          firstByte = false
          // The request text, tool schemas, and model context are never logged.
          if (isOllama) response.setHeader('x-phoenix-local-first-byte-ms', String(Math.round(performance.now() - started)))
        }
        if (!response.write(Buffer.from(value))) {
          setDownstreamPaused(true)
          await once(response, 'drain', { signal })
          setDownstreamPaused(false)
        }
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined)
      throw error
    } finally {
      reader.releaseLock()
    }
    response.end()
  } catch (error) {
    if (response.destroyed) return
    if (response.headersSent) {
      response.destroy(error instanceof Error ? error : new Error(String(error)))
      return
    }
    if (error instanceof LocalInferenceAdmissionError) {
      jsonResponse(response, error.code === 'wait-timeout' ? 504 : 429, {
        error: { message: error.message, type: 'phoenix_local_' + error.code.replaceAll('-', '_') },
      })
      return
    }
    // Node fetch wraps its response-header timeout in a TypeError. Keep
    // that phase distinct from a disconnected backend or our own deadline.
    const cause: unknown = error instanceof TypeError ? error.cause : undefined
    const headersTimedOut = awaitingBackendHeaders && cause !== null && typeof cause === 'object'
      && 'code' in cause && cause.code === 'UND_ERR_HEADERS_TIMEOUT'
    const timedOut = headersTimedOut || (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
    const nativeError = error instanceof NativeOllamaChatError ? error : undefined
    response.statusCode = nativeError?.statusCode ?? (timedOut ? 504 : 503)
    response.setHeader('content-type', 'application/json; charset=utf-8')
    response.end(JSON.stringify({
      error: {
        message: timedOut
          ? `Phoenix Local: ${backendName} dejó de responder a tiempo. Puedes reintentar con el modelo local seleccionado.`
          : error instanceof Error ? error.message : String(error),
        type: nativeError?.code ?? (timedOut ? 'phoenix_local_timeout' : 'phoenix_local_unavailable'),
        ...(headersTimedOut ? { timeout_phase: 'upstream_headers' } : {}),
        ...(nativeError?.contextBudget === undefined ? {} : { context_budget: nativeError.contextBudget }),
      },
    }))
  } finally {
    response.off('close', onClientClose)
    clearIdleTimer?.()
    releaseInference?.()
    admission?.release()
  }
}

/**
 * Start the lightweight loopback gateway that lazily wakes the heavy model.
 * @param managerPromise - host-owned runtime manager promise.
 * @param options - Optional loopback port/deadline injection for integration tests.
 * @returns the listening unreferenced HTTP server.
 */
export async function startPhoenixLocalProxy(
  managerPromise: Promise<LocalModelRuntimeManager>,
  options: LocalProxyOptions = {},
): Promise<Server> {
  const manager = await managerPromise
  // Cold CPU prefill may outlive fetch's default 300 s header timer. The
  // proxy's existing idle/client/lifetime signals still bound native streams.
  const nativeStreamTransport = new LocalTransportAgent({ headersTimeout: LOCAL_REQUEST_MAX_MS })
  const closeTransport = (): void => { void nativeStreamTransport.destroy().catch(() => undefined) }
  const server = createServer((request, response) => {
    void forward(manager, request, response, options, nativeStreamTransport)
  })
  server.once('close', closeTransport)
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(options.port ?? PHOENIX_LOCAL_PROXY_PORT, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
  } catch (error: unknown) {
    closeTransport()
    throw error
  }
  server.unref()
  return server
}
