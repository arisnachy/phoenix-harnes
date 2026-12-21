import { phoenixLocalProxyAddress } from '@phoenix-ai/dsh-llm'
import { createRustingAnswerObserver } from './rustingstrata-stream.js'
import { setTimeout as waitForDesktop } from 'node:timers/promises'
import { existsSync } from 'node:fs'
import { once } from 'node:events'
import { channel } from 'node:diagnostics_channel'
import { requestOllamaChat } from './ollama-http.ts'
import { readyHearthRoute, requestHearthLive } from './hearth-live.ts'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { freemem, totalmem } from 'node:os'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { LocalContextNegotiation, LocalModelRuntimeManager } from './manager.js'
import { getLocalModel, comparableOllamaTag, parseOllamaResidency } from './catalog.js'
import { refreshOllamaHardware, ollamaHardwareOptions, noteOllamaServerFailure, recoverOllamaRunnerReset, rebindUnsafeOllamaResidency } from './resource-plan.js'
import { describeLocalContextPolicy } from './virtual-context.js'
import { analyzeLocalDocument, parseLocalDocument } from './virtual-document.js'
import { VirtualMemoryGovernor } from './virtual-memory-governor.ts'
import { LocalInferenceAdmissionError, localInferenceAdmission, type InferenceAdmissionLease,
  type InferenceAdmission } from './inference-admission.js'
import { checkStrataHealth, getStrataRuntimeStatus, runStrataBenchmark } from './strata-runtime.ts'
import type { LocalModelCatalogEntry, LocalThinking } from './types.js'
import { NativeOllamaChatError, nativePromptTokensPerChar, relayNativeOllamaChat, toNativeOllamaChat, getNativeLocalMetrics, getNativeLocalPrewarmMetrics } from './ollama-native-chat.js'

/** Stable loopback port exposed to the normal Phoenix LLM provider. */
export const PHOENIX_LOCAL_PROXY_PORT = phoenixLocalProxyAddress(process.env.PHOENIX_LOCAL_PROXY_PORT).port

/** Stable OpenAI-compatible base URL used by the `phoenix-local` provider. */
export const PHOENIX_LOCAL_PROXY_BASE_URL = `http://127.0.0.1:${String(PHOENIX_LOCAL_PROXY_PORT)}/v1`

/** Internal route metadata header emitted by the Phoenix Local adapter. */
export const PHOENIX_LOCAL_MODEL_HEADER = 'x-phoenix-local-model-id'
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
/** Bound entire local requests, including non-streaming CPU inference. */
const LOCAL_REQUEST_MAX_MS = 10 * 60_000
const PREFILL_STREAM_HEADER = 'x-phoenix-local-prefill-stream'
const COGNITIVE_PREWARM_HEADER = 'x-phoenix-local-cognitive-prewarm'
const VIRTUAL_CHECKPOINT_HEADER = 'x-phoenix-local-checkpoint'
const VIRTUAL_HISTORY_HEADER = 'x-phoenix-local-ephemeral-history'

interface LocalProxyOptions {
  port?: number
  ollamaDeadlineMs?: number
  ollamaPrefillCommentMs?: number
  ggufDeadlineMs?: number
  virtualCheckpointRoot?: string
  admission?: InferenceAdmission
  virtualMemory?: { freeBytes: () => number; reserveBytes: number; sampleMs: number }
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

export function hasVisualInput(body: Uint8Array): boolean {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(body))
    if (!value || typeof value !== 'object' || !('messages' in value) || !Array.isArray(value.messages)) return false
    return value.messages.some((message: unknown) => !!message && typeof message === 'object'
      && 'content' in message && Array.isArray(message.content)
      && message.content.some((part: unknown) => !!part && typeof part === 'object' && 'type' in part && part.type === 'image_url'))
  } catch { return false }
}

function requestHeaders(request: IncomingMessage): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue
    if (name.toLowerCase() === 'host' || name.toLowerCase() === 'content-length'
      || name.toLowerCase() === 'x-phoenix-local-progress-id'
      || name.toLowerCase() === PREFILL_STREAM_HEADER
      || name.toLowerCase() === COGNITIVE_PREWARM_HEADER
      || name.toLowerCase() === 'x-phoenix-local-auto-continue'
      || name.toLowerCase() === 'x-phoenix-local-required-context'
      || name.toLowerCase() === VIRTUAL_HISTORY_HEADER
      || name.toLowerCase() === VIRTUAL_CHECKPOINT_HEADER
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

/**
 * Adapt Phoenix's stable provider model name to the model already in Ollama.
 * Preserve explicitly configured Ollama thinking levels while capping CPU
 * replies and retaining caller tool declarations and streaming flags.
 * The rewritten request never leaves 127.0.0.1.
 * @param suffix - Route on the local OpenAI-compatible backend.
 * @param body - Original encoded request body.
 * @param model - Selected local catalog entry.
 * @param thinking - Configured reasoning level from the runtime.
 * @param adaptiveOutput - Let Strata calculate remaining space after native tokenization.
 * @returns The original or adapted encoded body.
 */
export function rewriteOllamaOpenAiBody(
  suffix: string,
  body: Uint8Array<ArrayBuffer> | undefined,
  model: LocalModelCatalogEntry | undefined,
  thinking: LocalThinking = false,
  adaptiveOutput = false,
): Uint8Array<ArrayBuffer> | undefined {
  if (body === undefined || model === undefined || model.backend === 'llama-server') return body
  if (model.backend === 'rustingstrata') {
    if (suffix !== '/chat/completions') throw new Error('RustingStrata supports chat completions only')
    const parsed: unknown = JSON.parse(Buffer.from(body).toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid RustingStrata request')
    const value = parsed as Record<string, unknown>
    value.model = model.rustingStrataModelName
    const requested = value.max_tokens ?? value.max_completion_tokens ?? value.max_output_tokens
    if (typeof requested === 'number' && Number.isSafeInteger(requested) && requested > 0) {
      value.max_tokens = Math.min(requested, model.maxTokens)
    }
    delete value.max_completion_tokens
    delete value.max_output_tokens
    return new Uint8Array(Buffer.from(JSON.stringify(value), 'utf8'))
  }
  if (model.backend === 'strata') {
    if (suffix.split('?')[0] !== '/chat/completions') throw new Error('Strata route supports chat completions only')
    const parsed: unknown = JSON.parse(Buffer.from(body).toString('utf8'))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid Strata request')
    const value = parsed as Record<string, unknown>
    const requested = adaptiveOutput ? undefined : value.max_tokens ?? value.max_completion_tokens ?? value.max_output_tokens
    value.model = model.strataModelName
    // Qwen4 encodes effort in its template. Only adapt unpinned, plain social
    // turns. Never downgrade follow-up tool results or compound requests.
    const last: unknown = Array.isArray(value.messages) ? value.messages.at(-1) : undefined
    if (adaptiveOutput && /qwen4(?:-|$)/iu.test(model.strataModelName ?? '')
      && value.reasoning_effort === undefined && value.reasoning === undefined
      && value.chat_template_kwargs === undefined && value.thinking === undefined
      && last !== null && typeof last === 'object' && 'role' in last && last.role === 'user'
      && 'content' in last && typeof last.content === 'string'
      && /^\s*[¡¿]?(?:hola|buenos dias|buenas tardes|como estas|que puedes hacer|hello|hi|how are you|what can you do)[.!?\s]*$/iu
        .test(last.content.normalize('NFD').replace(/\p{Diacritic}/gu, ''))) {
      value.reasoning_effort = 'low'
    }
    // Unset means the full remaining context, even when fit_max_tokens is disabled.
    if (typeof requested === 'number' && Number.isFinite(requested) && requested > 0) {
      value.max_tokens = Math.min(Math.floor(requested), model.maxTokens)
    } else delete value.max_tokens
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

/** Explicit local experiment, never a default or a claim of verified RAM residency. */
function nativeMaxExperiment(model: LocalModelCatalogEntry): boolean {
  return process.env.PHOENIX_LOCAL_NATIVE_MAX_EXPERIMENT === '1'
    && model.backend === 'ollama' && model.nativeContextWindow !== undefined
    && Number.isSafeInteger(model.nativeContextWindow) && model.nativeContextWindow >= 4096
}

async function forward(
  manager: LocalModelRuntimeManager,
  request: IncomingMessage,
  response: ServerResponse,
  options: LocalProxyOptions,
): Promise<void> {
  const gatewayStartedAt = performance.now()
  let prefillTimer: ReturnType<typeof setInterval> | undefined
  let prefillStream = false
  let admission: InferenceAdmissionLease | undefined
  let releaseInference: (() => void) | undefined
  let clearIdleTimer: (() => void) | undefined
  let ephemeralHistoryRoot: string | undefined
  let backendName = 'motor local'
  const queue = options.admission ?? localInferenceAdmission
  const clientClosed = new AbortController()
  const upstreamCleanup = new AbortController()
  const onClientClose = (): void => { clientClosed.abort() }
  response.once('close', onClientClose)
  try {
    const incomingPath = request.url ?? '/v1'
    const suffix = incomingPath.startsWith('/v1') ? incomingPath.slice(3) : incomingPath
    // The adapter asks for metadata before fitting a request. Keep this path
    // independent from the backend lifecycle so a stopped model remains
    // inspectable and a context switch cannot wake the wrong process.
    if ((request.method === 'GET' || request.method === 'POST') && suffix.split('?')[0] === PHOENIX_LOCAL_METADATA_PATH) {
      if (request.headers.authorization !== PHOENIX_LOCAL_PROXY_AUTHORIZATION) {
        jsonResponse(response, 401, {
          error: { message: 'Phoenix Local metadata requires the loopback provider authorization.', type: 'phoenix_local_unauthorized' },
        })
        return
      }
      const hearthRuntime = manager.snapshot()
      const planned = Number(process.env['PHOENIX_LOCAL_HEARTH_CONTEXT'])
      const config = process.env['PHOENIX_LOCAL_HEARTH_CONFIG']
      let hearthModel = manager.selectedModelMetadata?.() ?? getLocalModel(hearthRuntime.selectedModelId)
      // Resolve the installed manifest before the first metadata response,
      // even when the catalog is still starting with an empty model entry.
      if (config && hearthRuntime.mode !== 'off' && hearthRuntime.selectedModelId === process.env['PHOENIX_LOCAL_HEARTH_MODEL']
        && (!hearthModel || (hearthModel.backend === 'ollama' && !hearthModel.capabilities))) {
        await manager.refreshSelectedOllamaContext?.(clientClosed.signal)
        if (manager.snapshot().selectedModelId !== hearthRuntime.selectedModelId) {
          jsonResponse(response, 409, { error: { type: 'phoenix_local_model_mismatch' } })
          return
        }
        hearthModel = manager.selectedModelMetadata?.() ?? getLocalModel(hearthRuntime.selectedModelId)
      }
      const hearth = hearthRuntime.mode === 'off' ? undefined : await readyHearthRoute(hearthModel, clientClosed.signal)
      if (hearthRuntime.mode !== 'off' && hearthModel?.backend === 'ollama'
        && hearthModel.id === process.env['PHOENIX_LOCAL_HEARTH_MODEL']
        && Number.isSafeInteger(planned) && planned >= 4096 && planned <= (hearthModel.nativeContextWindow ?? 1048576)
        && config && !hearth) {
        // Startup knows the admitted allocation but cannot claim resident KV yet.
        if (request.method === 'POST' && request.headers[PHOENIX_LOCAL_MODEL_HEADER] !== hearthModel.id) {
          jsonResponse(response, 409, { error: { type: 'phoenix_local_model_mismatch' } })
          return
        }
        jsonResponse(response, 200, {
          selectedModelId: hearthModel.id, backend: 'hearth-native', preparing: true,
          ...(hearthModel.capabilities?.includes('vision') ? { supportsImages: true } : {}),
          contextWindow: planned, recoveryContextWindow: planned, maxTokens: planned - 1,
          outputPlanningTokens: Math.min(hearthModel.maxTokens, planned - 1),
          localToolCapacity: hearthModel.localToolCapacity, virtualHistorySupported: false,
          promptTokensPerChar: nativePromptTokensPerChar(hearthModel.ollamaModel),
        })
        return
      }
      if (hearth !== undefined && hearthModel?.backend === 'ollama') {
        if (request.method === 'POST') {
          const required = Number(new URL(incomingPath, 'http://127.0.0.1').searchParams.get('required_context'))
          if (request.headers[PHOENIX_LOCAL_MODEL_HEADER] !== hearthRuntime.selectedModelId
            || !Number.isSafeInteger(required) || required < 4096 || required > hearth.context) {
            jsonResponse(response, 409, { error: { type: 'hearth_context_mismatch' } })
            return
          }
        }
        if (manager.snapshot().selectedModelId !== hearthRuntime.selectedModelId || manager.snapshot().mode === 'off') {
          jsonResponse(response, 409, { error: { type: 'phoenix_local_model_mismatch' } })
          return
        }
        jsonResponse(response, 200, {
          selectedModelId: hearthRuntime.selectedModelId, backend: 'hearth-native',
          ...(hearthModel.capabilities?.includes('vision') ? { supportsImages: true } : {}),
          inferenceAdmission: queue.snapshot(), contextWindow: hearth.context,
          recoveryContextWindow: hearth.context,
          ...(hearthModel.localToolCapacity === undefined ? {} : { localToolCapacity: hearthModel.localToolCapacity }),
          promptTokensPerChar: nativePromptTokensPerChar(hearthModel.ollamaModel),
          residentContextWindow: hearth.context, nativeContextWindow: hearthModel.nativeContextWindow ?? hearth.context,
          maxTokens: hearth.context - 1, outputPlanningTokens: Math.min(hearthModel.maxTokens, hearth.context - 1),
          contextPolicy: describeLocalContextPolicy(hearth.context, hearth.context), virtualHistorySupported: false,
        })
        return
      }
      if (!hearthModel && /^(?:strata|rustingstrata|ollama):/u.test(hearthRuntime.selectedModelId)) await manager.refreshCatalog()
      let contextNegotiation: LocalContextNegotiation | void = undefined
      if (request.method === 'POST') {
        const required = Number(new URL(incomingPath, 'http://127.0.0.1').searchParams.get('required_context'))
        const expected = request.headers[PHOENIX_LOCAL_MODEL_HEADER]
        if (!Number.isSafeInteger(required) || required < 4096 || typeof expected !== 'string') {
          jsonResponse(response, 400, { error: { type: 'phoenix_local_invalid_context_request' } })
          return
        }
        if (expected !== manager.snapshot().selectedModelId) {
          jsonResponse(response, 409, { error: { type: 'phoenix_local_model_mismatch' } })
          return
        }
        const target = manager.selectedModelMetadata?.() ?? getLocalModel(expected)
        if (target === undefined || !nativeMaxExperiment(target)) {
          admission = await queue.acquire({ profile: { key: expected, reservationBytes: 0 }, purpose: 'context-negotiation', signal: clientClosed.signal })
          contextNegotiation = await manager.negotiateOllamaContext?.(expected, required, clientClosed.signal)
        }
        // Experimental metadata advertises a candidate only. The actual native
        // request, not this metadata operation, asks Ollama to allocate it.
      } else {
        await manager.refreshSelectedOllamaContext()
      }
      const selected = manager.selectedModelMetadata?.() ?? getLocalModel(manager.snapshot().selectedModelId)
      if (selected === undefined) {
        jsonResponse(response, 409, { error: { message: 'Phoenix Local no reconoce el modelo seleccionado.' } })
        return
      }
      if (selected.backend === 'ollama') await refreshOllamaHardware()
      const experiment = nativeMaxExperiment(selected)
      const offeredContext = experiment ? selected.nativeContextWindow ?? selected.contextWindow : selected.contextWindow
      jsonResponse(response, 200, {
        selectedModelId: selected.id,
        ...((selected.backend === 'ollama' && selected.capabilities?.includes('vision'))
          || ((selected.backend === 'strata' || selected.backend === 'rustingstrata') && selected.vision === true) ? { supportsImages: true } : {}),
        inferenceAdmission: queue.snapshot(),
        ...(selected.backend === 'ollama' ? { runnerGuardian: 'windows-runner-reset-v2',
          devicePolicy: ollamaHardwareOptions().num_gpu === 0 ? 'cpu-only' : 'backend-auto' } : {}),
        contextWindow: offeredContext,
        ...(experiment ? { nativeMaxExperiment: true } : {}),
        contextPolicy: describeLocalContextPolicy(selected.contextWindow, selected.recoveryContextWindow ?? selected.nativeContextWindow),
        virtualHistorySupported: selected.backend === 'ollama' && options.virtualCheckpointRoot !== undefined,
        // Ollama's legacy reply budget is a planning reserve, not a model capability.
        maxTokens: selected.backend === 'ollama' ? Math.max(1, offeredContext - 1) : selected.maxTokens,
        ...(selected.backend === 'ollama' ? { outputPlanningTokens: selected.maxTokens }
          : { outputPlanningTokens: Math.min(4096, Math.floor(offeredContext / 4), selected.maxTokens) }),
        ...(selected.localToolCapacity === undefined ? {} : { localToolCapacity: selected.localToolCapacity }),
        ...(selected.backend === 'ollama' ? {
          promptTokensPerChar: nativePromptTokensPerChar(selected.ollamaModel),
          ...(selected.residentBytes === undefined ? {} : { residentBytes: selected.residentBytes }),
          ...(selected.residentVramBytes === undefined ? {} : { residentVramBytes: selected.residentVramBytes }),
          ...(selected.residentContextWindow === undefined ? {} : { residentContextWindow: selected.residentContextWindow }),
          lastNativePass: getNativeLocalMetrics(selected.ollamaModel),
          lastCognitivePrewarm: getNativeLocalPrewarmMetrics(selected.ollamaModel),
        } : {}),
        nativeContextWindow: selected.nativeContextWindow,
        ...(selected.recoveryContextWindow === undefined ? {} : { recoveryContextWindow: selected.recoveryContextWindow }),
        ...(selected.minimumWorkingContext === undefined ? {} : { minimumWorkingContext: selected.minimumWorkingContext }),
        ...(contextNegotiation === undefined ? {} : { contextNegotiation }),
        ...(selected.backend !== 'ollama' ? {} : { modelBytes: selected.sizeBytes,
          kvBytesPerToken: selected.kvBytesPerToken ?? null,
          contextCalibration: manager.snapshot().contextCalibration === undefined ? null : {
            maxAllocated: manager.snapshot().contextCalibration?.maxAllocated,
            safeContext: manager.snapshot().contextCalibration?.safeContext,
            stopReason: manager.snapshot().contextCalibration?.stopReason,
          },
        }),
      })
      return
    }
    const route = suffix.split('?')[0]
    const isVirtualDocument = route === '/phoenix-local/virtual-context'
    if (isVirtualDocument && request.headers.authorization !== PHOENIX_LOCAL_PROXY_AUTHORIZATION) {
      jsonResponse(response, 401, { error: { type: 'phoenix_local_unauthorized' } })
      return
    }
    if (isVirtualDocument && request.method !== 'POST') {
      jsonResponse(response, 405, { error: { type: 'phoenix_local_method_not_allowed' } })
      return
    }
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
        || runtime.phase !== 'running' || runtime.port === undefined
        || runtime.baseUrl !== `http://127.0.0.1:${runtime.port}/v1`) {
        jsonResponse(response, 409, { error: { type: 'phoenix_local_strata_not_running' } })
        return
      }
      if (isStrataBenchmark) {
        admission = await queue.acquire({
          profile: { key: model.id, reservationBytes: 0 },
          purpose: 'benchmark',
          signal: clientClosed.signal,
        })
        const current = manager.snapshot()
        if (current.selectedModelId !== model.id || current.phase !== 'running' || current.baseUrl !== runtime.baseUrl) {
          jsonResponse(response, 409, { error: { type: 'phoenix_local_strata_not_running' } })
          return
        }
      }
      clientClosed.signal.throwIfAborted()
      releaseInference = manager.acquireInference?.(model.id)
      const measurement = isStrataBenchmark
        ? await runStrataBenchmark(model, runtime.port)
        : await getStrataRuntimeStatus(model, runtime.port)
      if (!response.destroyed) jsonResponse(response, 200, measurement)
      return
    }
    const ephemeralHistory = isVirtualDocument && request.headers[VIRTUAL_HISTORY_HEADER] === '1'
    const checkpointKey = isVirtualDocument ? request.headers[VIRTUAL_CHECKPOINT_HEADER] : undefined
    if (ephemeralHistory && (checkpointKey !== undefined || options.virtualCheckpointRoot === undefined)) {
      jsonResponse(response, 400, { error: { type: 'phoenix_local_invalid_virtual_checkpoint' } })
      return
    }
    if (checkpointKey !== undefined && (typeof checkpointKey !== 'string' || !/^[0-9a-f]{64}$/u.test(checkpointKey)
      || options.virtualCheckpointRoot === undefined)) {
      jsonResponse(response, 400, { error: { type: 'phoenix_local_invalid_virtual_checkpoint' } })
      return
    }
    let body = await readBody(request)
    if (request.method === 'POST' && route === '/chat/completions') {
      await manager.waitForMediaRestore?.(clientClosed.signal)
    }
    const runtime = manager.snapshot()
    const selected = manager.selectedModelMetadata?.() ?? getLocalModel(runtime.selectedModelId)
    const requestedModel = request.headers[PHOENIX_LOCAL_MODEL_HEADER]
    const requestedModelId = Array.isArray(requestedModel) ? requestedModel[0] : requestedModel
    if (isVirtualDocument && (typeof requestedModel !== 'string' || selected?.backend !== 'ollama')) {
      jsonResponse(response, 409, { error: { type: 'phoenix_local_virtual_model_required' } })
      return
    }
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
    if (selected.backend === 'rustingstrata' && request.headers.authorization !== PHOENIX_LOCAL_PROXY_AUTHORIZATION) {
      jsonResponse(response, 401, { error: { type: 'phoenix_local_unauthorized' } })
      return
    }
    if (selected.backend === 'rustingstrata' && (request.method !== 'POST' || suffix !== '/chat/completions')) {
      jsonResponse(response, 404, { error: { type: 'phoenix_local_unsupported_route' } })
      return
    }
    // Explicit one-shot, local-only lab export. Never send content to telemetry,
    // overwrite an existing export, or capture internal prewarm requests.
    const capturePath = process.env['PHOENIX_LOCAL_CAPTURE_REQUEST']
    if (capturePath !== undefined && isAbsolute(capturePath) && body !== undefined
      && request.method === 'POST' && route === '/chat/completions'
      && request.headers.authorization === PHOENIX_LOCAL_PROXY_AUTHORIZATION
      && request.headers[COGNITIVE_PREWARM_HEADER] !== '1') {
      await writeFile(capturePath, body, { flag: 'wx', mode: 0o600 }).catch(() => undefined)
    }
    // Explicit two-capture preparation for the private live Hearth service.
    // Write exactly two foreground requests, never overwrite or log content.
    const captureDir = process.env['PHOENIX_LOCAL_CAPTURE_DIR']
    if (captureDir !== undefined && isAbsolute(captureDir) && body !== undefined
      && request.method === 'POST' && route === '/chat/completions'
      && request.headers.authorization === PHOENIX_LOCAL_PROXY_AUTHORIZATION
      && request.headers[COGNITIVE_PREWARM_HEADER] !== '1') {
      for (const name of ['request-a.json', 'request-b.json']) {
        try {
          await writeFile(join(captureDir, name), body, { flag: 'wx', mode: 0o600 })
          break
        } catch (error: unknown) {
          if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'EEXIST') break
        }
      }
    }
    const document = isVirtualDocument ? parseLocalDocument(body, typeof checkpointKey === 'string') : undefined
    const reservationBytes = body?.byteLength ?? 0
    if (isVirtualDocument) body = undefined
    if (request.method === 'POST' && (route === '/chat/completions' || route === '/responses' || isVirtualDocument)) {
      admission = await queue.acquire({
        profile: { key: selected.id, reservationBytes },
        residentStrata: selected.backend === 'strata' && runtime.phase === 'running'
          && runtime.strataActive === true && runtime.selectedModelId === selected.id
          && runtime.baseUrl !== undefined && await checkStrataHealth(runtime.baseUrl, selected),
        purpose: isVirtualDocument ? 'document' : request.headers[COGNITIVE_PREWARM_HEADER] === '1'
          && request.headers.authorization === PHOENIX_LOCAL_PROXY_AUTHORIZATION ? 'prewarm' : 'chat',
        signal: clientClosed.signal,
      })
    }
    clientClosed.signal.throwIfAborted()
    if (admission !== undefined) await manager.interruptAutomaticCalibration?.(clientClosed.signal)
    const admittedModelId = manager.snapshot().selectedModelId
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
    // Explicit same-model Hearth route: use the qualified native snapshot
    // instead of loading Ollama's separate recurrent runner. Normal requests
    // retain the same admission lease and authorized tool execution boundary.
    const progressId = request.headers['x-phoenix-local-progress-id']
    const notifyProgress = () => {
      if (request.headers.authorization === PHOENIX_LOCAL_PROXY_AUTHORIZATION && requestedModelId === selected.id
        && typeof progressId === 'string' && /^[a-f0-9-]{36}$/u.test(progressId)) {
        channel('phoenix.local.inference.progress').publish(progressId)
      }
    }
    const hearthSignal = AbortSignal.any([clientClosed.signal, upstreamCleanup.signal])
    // Allow an atomic handoff to finish, but never queue behind a cold build.
    const managedConfig = process.env['PHOENIX_LOCAL_HEARTH_CONFIG']
    if (managedConfig && request.method === 'POST' && route === '/chat/completions'
      && selected.id === process.env['PHOENIX_LOCAL_HEARTH_MODEL']
      && request.headers.authorization === PHOENIX_LOCAL_PROXY_AUTHORIZATION && requestedModelId === selected.id) {
      const owner = Number(process.env['PHOENIX_LOCAL_HEARTH_PID'])
      const deadline = Date.now() + 30_000
      for (let i = 0; !existsSync(managedConfig) && Date.now() < deadline; i++) {
        if (i >= 4) {
          if (!Number.isSafeInteger(owner) || owner <= 0) break
          try { process.kill(owner, 0) } catch { break }
          const current = manager.snapshot()
          if (current.mode === 'off' || current.selectedModelId !== selected.id) break
        }
        await waitForDesktop(75, undefined, { signal: hearthSignal })
      }
      if (manager.snapshot().mode === 'off' || manager.snapshot().selectedModelId !== selected.id) {
        jsonResponse(response, 409, { error: { type: 'phoenix_local_model_mismatch' } })
        return
      }
    }
    const hearth = request.method === 'POST' && route === '/chat/completions'
      ? await readyHearthRoute(selected, hearthSignal) : undefined
    // The desktop slot is text-only. Route structured images through the
    // selected Ollama model's own projector and normal residency checks.
    const visual = hearth !== undefined && selected.backend === 'ollama' && body !== undefined
      && request.headers.authorization === PHOENIX_LOCAL_PROXY_AUTHORIZATION && requestedModelId === selected.id
      && hasVisualInput(body)
    if (hearth !== undefined && (!visual || hearth.vision === true)) {
      backendName = 'Hearth'
      if (request.headers.authorization !== PHOENIX_LOCAL_PROXY_AUTHORIZATION
        || requestedModelId !== selected.id) {
        jsonResponse(response, 401, { error: { type: 'hearth_unauthorized' } })
        return
      }
      if (manager.snapshot().mode === 'off' || body === undefined
        || request.headers[COGNITIVE_PREWARM_HEADER] === '1') {
        jsonResponse(response, 409, { error: { type: 'hearth_unavailable_for_request' } })
        return
      }
      releaseInference = manager.acquireInference?.(selected.id)
      const inactive = new AbortController()
      const timer = setTimeout(() => { inactive.abort(new DOMException('Hearth idle', 'TimeoutError')) }, LOCAL_REQUEST_MAX_MS)
      timer.unref()
      clearIdleTimer = () => { clearTimeout(timer) }
      const signal = AbortSignal.any([hearthSignal, inactive.signal])
      const upstream = await requestHearthLive(hearth, body, request.headers['x-phoenix-local-adaptive-output'] === '1', signal, runtime.thinking)
      response.statusCode = upstream.status
      responseHeaders(upstream.headers, response)
      if (upstream.body !== null) {
        const reader = upstream.body.getReader()
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (value.byteLength) {
              timer.refresh()
              notifyProgress()
            }
            if (!response.write(Buffer.from(value))) await once(response, 'drain', { signal })
          }
        } finally { reader.releaseLock() }
      }
      response.end()
      return
    }
    // The native serializer can require more context than the adapter's
    // estimate. Negotiate that exact requirement before acquiring the inference
    // lease; negotiation itself owns a lease and refuses concurrent inference.
    const nativeRoute = request.method === 'POST' && suffix.split('?')[0] === '/chat/completions'
      && selected.backend === 'ollama'
    const experiment = nativeRoute && request.headers.authorization === PHOENIX_LOCAL_PROXY_AUTHORIZATION
      && nativeMaxExperiment(selected)
    let nativeModel = selected
    const configuredThinking = manager.snapshot().thinking
    const preflightThinking = configuredThinking === undefined ? false : configuredThinking
    const adaptiveNative = request.headers['x-phoenix-local-adaptive-output'] === '1'
    const prewarmNative = request.headers[COGNITIVE_PREWARM_HEADER] === '1'
      && request.headers.authorization === PHOENIX_LOCAL_PROXY_AUTHORIZATION
    const verifyNativeResidency = adaptiveNative || prewarmNative
    const buildNative = (model: LocalModelCatalogEntry, thinking: LocalThinking) => toNativeOllamaChat(
      body, model, request.headers['x-phoenix-local-auto-continue'] === '1', thinking,
      Number(request.headers['x-phoenix-local-required-context'] ?? 0),
      adaptiveNative, experiment)
    if (nativeRoute && !experiment && manager.negotiateOllamaContext !== undefined) {
      const latest = manager.selectedModelMetadata?.()
      if (latest?.id === selected.id && latest.backend === 'ollama') nativeModel = latest
      try {
        const native = buildNative(nativeModel, preflightThinking)
        // The automatic-output adapter delegates admission to this Host.
        // Prove any necessary cold allocation or growth before forwarding.
        if (verifyNativeResidency && nativeModel.recoveryContextWindow !== undefined
          && (nativeModel.residentContextWindow ?? 0) < native.requiredContext) {
          throw new NativeOllamaChatError('El turno requiere verificar la residencia del contexto nativo.',
            413, 'local_context_exceeded', Math.max(4096, native.requiredContext))
        }
      } catch (error) {
        if (!(error instanceof NativeOllamaChatError) || error.code !== 'local_context_exceeded'
          || error.requiredContext === undefined || nativeModel.nativeContextWindow === undefined) throw error
        const required = error.requiredContext
        const ceiling = Math.min(nativeModel.nativeContextWindow, nativeModel.recoveryContextWindow ?? nativeModel.nativeContextWindow)
        const needsResidency = verifyNativeResidency && nativeModel.recoveryContextWindow !== undefined
          && (nativeModel.residentContextWindow ?? 0) < required
        if (required > ceiling) {
          const configuredCeiling = ceiling < nativeModel.nativeContextWindow
          throw new NativeOllamaChatError(
            `Phoenix Local: el turno requiere aproximadamente ${required} tokens; el máximo ${configuredCeiling ? 'configurado' : 'nativo'} es ${ceiling}. `
            + (configuredCeiling ? 'Selecciona contexto automático si deseas permitir crecimiento según los recursos reales.'
              : 'El modelo seleccionado no admite esa ventana completa.'),
            413, 'local_context_exceeded', required,
          )
        }
        if (required <= nativeModel.contextWindow && !needsResidency) throw error
        const outcome = await manager.negotiateOllamaContext(selected.id, required, clientClosed.signal)
        clientClosed.signal.throwIfAborted()
        if (manager.snapshot().selectedModelId !== selected.id) {
          throw new NativeOllamaChatError('Phoenix Local cambió de modelo durante la recuperación de contexto.', 409, 'phoenix_local_model_mismatch')
        }
        const expanded = manager.selectedModelMetadata?.()
        if (outcome?.status !== 'confirmed' || expanded?.backend !== 'ollama' || expanded.id !== selected.id
          || expanded.contextWindow < required || (expanded.residentContextWindow ?? 0) < required) {
          const reason = outcome?.status === 'blocked' ? outcome.reason : 'allocation-unverified'
          const memory = outcome === undefined ? '' : ` RAM libre al negociar: ${(outcome.freeRamBytes / 1024 ** 3).toFixed(2)} GiB.`
          const resident = expanded?.backend === 'ollama' && expanded.id === selected.id
            ? expanded.residentContextWindow ?? 0 : nativeModel.residentContextWindow ?? 0
          const guidance = reason === 'context-recovery-memory-pressure' || reason === 'context-recovery-admission'
            ? ' La ampliación no superó la protección de memoria física; libera RAM o utiliza una configuración compatible de menor consumo.'
            : reason === 'outside-context-ceiling' ? ' La solicitud supera el máximo de recuperación vigente.'
              : reason === 'resident-below-request' || reason === 'allocation-unverified'
                ? ' Ollama no confirmó una ventana residente suficiente.'
                : reason === 'context-recovery-timeout' ? ' Ollama no confirmó la asignación antes del plazo de negociación.'
                  : reason === 'context-recovery-transport' ? ' Se interrumpió la conexión local con Ollama.'
                    : ' El motor no pudo completar la negociación.'
          throw new NativeOllamaChatError(
            `Phoenix Local: se requieren aproximadamente ${required} tokens; contexto residente verificado: ${resident}. `
            + `Ampliación no confirmada (${reason}).` + memory + guidance
            + ' Se conserva la solicitud original sin recortar instrucciones ni cambiar de modelo.',
            413, 'local_context_exceeded', required,
          )
        }
        nativeModel = expanded
        buildNative(nativeModel, preflightThinking)
      }
    }
    releaseInference = manager.acquireInference?.(runtime.selectedModelId)
    const backendBaseUrl = await manager.ensureRunning()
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
    const thinking = startedRuntime.thinking === undefined ? false : startedRuntime.thinking
    const isOllama = selected.backend === 'ollama'
    backendName = isOllama ? 'Ollama' : selected.backend === 'strata' ? 'Strata' : selected.backend === 'rustingstrata' ? 'RustingStrata' : 'llama-server'
    if (document !== undefined) {
      if (ephemeralHistory) await manager.refreshSelectedOllamaContext()
      const currentModel = (): LocalModelCatalogEntry | undefined => {
        if (manager.snapshot().selectedModelId !== selected.id) return undefined
        const live = manager.selectedModelMetadata?.() ?? getLocalModel(selected.id)
        if (!ephemeralHistory || live?.backend !== 'ollama') return live
        const physical = Math.min(live.contextWindow, live.residentContextWindow ?? 0)
        if (physical < 4096) return undefined
        return { ...live, contextWindow: physical, maxTokens: Math.min(live.maxTokens, Math.max(1, Math.floor(physical / 8))) }
      }
      const liveModel = currentModel()
      if (liveModel?.backend !== 'ollama' || liveModel.id !== selected.id) {
        jsonResponse(response, 409, { error: { type: 'phoenix_local_model_mismatch' } })
        return
      }
      // Automatic history recovery never advertises a guessed cold window.
      // It must use the same already-resident model with a verified allocation.
      const resident = liveModel.residentContextWindow ?? 0
      if (ephemeralHistory && resident < 4096) {
        jsonResponse(response, 409, { error: { type: 'phoenix_local_virtual_residency_required' } })
        return
      }
      const physical = Math.min(liveModel.contextWindow, resident)
      const model = ephemeralHistory ? { ...liveModel, contextWindow: physical,
        maxTokens: Math.min(liveModel.maxTokens, Math.max(1, Math.floor(physical / 8))) } : liveModel
      const root = options.virtualCheckpointRoot
      if (ephemeralHistory && root !== undefined) {
        await mkdir(root, { recursive: true, mode: 0o700 })
        ephemeralHistoryRoot = await mkdtemp(join(root, 'history-'))
      }
      const checkpoint = ephemeralHistoryRoot === undefined
        ? typeof checkpointKey === 'string' && root !== undefined ? { root, secret: checkpointKey } : undefined
        : { root: ephemeralHistoryRoot, secret: randomBytes(32).toString('hex') }
      const governor = root === undefined ? undefined : new VirtualMemoryGovernor({
        ...(options.virtualMemory ?? {
          freeBytes: freemem, reserveBytes: Math.max(2 * 1024 ** 3, totalmem() * 0.1), sampleMs: 250,
          recoveryHeadroomBytes: 512 * 1024 ** 2,
        }),
        maxRecoveries: 3,
        release: () => {
          releaseInference?.()
          releaseInference = undefined
          admission?.release()
          admission = undefined
        },
        readmit: async (signal) => {
          admission = await queue.acquire({ profile: { key: model.id, reservationBytes }, purpose: 'document', signal })
          await manager.interruptAutomaticCalibration?.(signal)
          if (currentModel()?.id !== model.id || await manager.ensureRunning() !== backendBaseUrl) {
            throw new NativeOllamaChatError('Cambió el motor local durante la readmisión.', 409, 'virtual_admission_changed')
          }
          releaseInference = manager.acquireInference?.(model.id)
          await manager.refreshSelectedOllamaContext()
        },
      })
      const measurement = await analyzeLocalDocument(document, model, backendBaseUrl, currentModel,
        AbortSignal.any([clientClosed.signal, AbortSignal.timeout(LOCAL_REQUEST_MAX_MS)]), {
          ...(governor === undefined ? {} : { governor }),
          ...(checkpoint === undefined ? {} : { checkpoint }),
        })
      if (!clientClosed.signal.aborted) jsonResponse(response, 200, measurement)
      return
    }
    if (isOllama) await refreshOllamaHardware()
    clientClosed.signal.throwIfAborted()
    // Startup, context negotiation and hardware refresh may have changed the
    // physical allocation or device placement. Use fresh authoritative model
    // metadata and the same unmodified request, not a stale preflight plan.
    // Resizing a fitting resident allocation would invalidate its KV prefix.
    const liveNativeModel = nativeRoute ? manager.selectedModelMetadata?.() ?? nativeModel : undefined
    if (liveNativeModel !== undefined && (liveNativeModel.id !== selected.id || liveNativeModel.backend !== 'ollama')) {
      jsonResponse(response, 409, { error: { type: 'phoenix_local_model_mismatch' } })
      return
    }
    const nativeChat = liveNativeModel === undefined ? undefined : buildNative(liveNativeModel, thinking)
    const forwardedBody = nativeChat === undefined && request.method === 'POST'
      ? rewriteOllamaOpenAiBody(suffix, body, selected, thinking, adaptiveNative) : body
    // Larger GGUF prompts need time for CPU prefill. Renew the idle deadline
    // on each nonempty upstream chunk. Nonstreaming cannot report progress.
    const ggufStreaming = !isOllama && request.method === 'POST'
      && suffix.split('?')[0] === '/chat/completions' && body !== undefined
      && (JSON.parse(Buffer.from(body).toString('utf8')) as { stream?: unknown } | null)?.stream === true
    const idleMs = nativeChat?.stream === true ? (options.ollamaDeadlineMs ?? OLLAMA_STREAM_IDLE_TIMEOUT_MS)
      : ggufStreaming ? (options.ggufDeadlineMs ?? Math.min(OLLAMA_STREAM_IDLE_TIMEOUT_MS, 45_000 + reservationBytes * 4))
        : undefined
    const streamIdle = new AbortController()
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    const markActivity = (): void => {
      if (idleMs === undefined || streamIdle.signal.aborted) return
      notifyProgress()
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        streamIdle.abort(new DOMException('The local model stopped streaming', 'TimeoutError'))
      }, idleMs)
      idleTimer.unref()
    }
    clearIdleTimer = () => { if (idleTimer !== undefined) clearTimeout(idleTimer) }
    markActivity()
    const deadline = AbortSignal.timeout(LOCAL_REQUEST_MAX_MS)
    const signal = AbortSignal.any([
      clientClosed.signal, upstreamCleanup.signal,
      idleMs === undefined ? deadline : streamIdle.signal,
    ])
    const started = Date.now()
    const nativeStartedAt = performance.now()
    // Check actual Windows residency, not the stale catalog snapshot. A
    // verified CPU runner keeps its cache; only a mixed runner is rebound.
    if (nativeChat !== undefined && selected.backend === 'ollama' && process.platform === 'win32'
      && (nativeChat.payload['options'] as { num_gpu?: unknown }).num_gpu === 0) {
      const rebound = await rebindUnsafeOllamaResidency(nativeChat.payload, async () => {
        const status = await fetch(new URL('/api/ps', backendBaseUrl), {
          signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
        })
        if (!status.ok) {
          await status.body?.cancel()
          throw new Error('Ollama residency verification failed.')
        }
        const snapshot: unknown = await status.json()
        if (snapshot === null || typeof snapshot !== 'object' || !Array.isArray((snapshot as { models?: unknown }).models)) {
          throw new Error('Ollama returned invalid residency metadata.')
        }
        return parseOllamaResidency(snapshot).get(comparableOllamaTag(selected.ollamaModel))?.residentVramBytes
      }, payload => requestOllamaChat(new URL('/api/chat', backendBaseUrl), requestHeaders(request),
        JSON.stringify(payload), AbortSignal.any([signal, AbortSignal.timeout(60_000)])), signal)
      if (rebound) response.setHeader('x-phoenix-local-residency-rebound', 'cpu-only')
      markActivity()
    }
    if (nativeChat?.stream === true && request.headers[PREFILL_STREAM_HEADER] === '1') {
      // Send transport activity only. Ollama's deadlines and first-visible
      // telemetry still advance exclusively on native inference events.
      prefillTimer = setInterval(() => {
        if (response.destroyed || response.writableEnded || response.writableNeedDrain) return
        if (!response.headersSent) {
          response.setHeader('content-type', 'text/event-stream; charset=utf-8')
          response.setHeader('cache-control', 'no-cache')
          response.setHeader('x-accel-buffering', 'no')
          response.setHeader('x-phoenix-local-backend', 'ollama-native')
          prefillStream = true
        }
        if (prefillStream) response.write(': phoenix-local prefill\n\n')
      }, options.ollamaPrefillCommentMs ?? 30_000)
      prefillTimer.unref()
    }
    const upstreamHeaders = requestHeaders(request)
    if (selected.backend === 'rustingstrata') {
      const authorization = manager.rustingStrataAuthorization?.(backendBaseUrl, selected.id)
      if (authorization === undefined || !/^http:\/\/127\.0\.0\.1:[0-9]+\/v1$/u.test(backendBaseUrl)) {
        jsonResponse(response, 503, { error: { type: 'phoenix_local_unavailable' } })
        return
      }
      // Only these two headers reach the engine. Never forward a browser credential or proxy header.
      for (const name of Array.from(upstreamHeaders.keys())) upstreamHeaders.delete(name)
      upstreamHeaders.set('content-type', 'application/json')
      upstreamHeaders.set('authorization', authorization)
    }
    const upstream = nativeChat === undefined
      ? await fetch(`${backendBaseUrl}${suffix}`, {
        method: request.method ?? 'POST', headers: upstreamHeaders,
        ...(selected.backend === 'strata' || selected.backend === 'rustingstrata' ? { redirect: 'error' as const } : {}),
        ...(forwardedBody === undefined ? {} : { body: forwardedBody }), signal,
      })
      : await requestOllamaChat(new URL('/api/chat', backendBaseUrl), requestHeaders(request),
        JSON.stringify(nativeChat.payload), signal)
    markActivity()
    if (nativeChat !== undefined) {
      const device = nativeChat.payload['options'] as { num_gpu?: unknown; num_predict?: unknown }
      const cognitivePrewarm = request.headers[COGNITIVE_PREWARM_HEADER] === '1'
        && request.headers.authorization === PHOENIX_LOCAL_PROXY_AUTHORIZATION
        && nativeChat.stream && device.num_predict === 1
      noteOllamaServerFailure(upstream.status, device)
      if (!response.headersSent) response.setHeader('x-phoenix-local-device-policy', device.num_gpu === 0 ? 'cpu-only' : 'backend-auto')
      const recovered = await recoverOllamaRunnerReset(upstream, nativeChat.payload, (payload) => {
        const headers = requestHeaders(request)
        headers.set('connection', 'close')
        return requestOllamaChat(new URL('/api/chat', backendBaseUrl), headers, JSON.stringify(payload),
          payload['keep_alive'] === 0 ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : signal)
      }, signal, process.platform === 'win32')
      if (recovered.recovered) {
        if (!response.headersSent) {
          response.setHeader('x-phoenix-local-runner-recovery', 'cpu-retry')
          response.setHeader('x-phoenix-local-device-policy', 'cpu-only')
        }
        markActivity()
      }
      await relayNativeOllamaChat(recovered.response, response, nativeChat, async (payload) => {
        // Retain the effective runner placement for this admitted request.
        // A verified CPU recovery must not switch back to GPU mid-response.
        const followUpDevice = recovered.recovered ? { num_gpu: 0 } : device
        const followUp = await requestOllamaChat(new URL('/api/chat', backendBaseUrl), requestHeaders(request),
          JSON.stringify({ ...payload, options: { ...payload['options'] as Record<string, unknown>, ...followUpDevice } }), signal)
        noteOllamaServerFailure(followUp.status, followUpDevice)
        return followUp
      }, markActivity, nativeStartedAt, cognitivePrewarm)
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
    const observeAnswer = selected.backend === 'rustingstrata' && ggufStreaming && upstream.ok
      && upstream.headers.get('content-type')?.includes('text/event-stream') === true
      ? createRustingAnswerObserver() : undefined
    let firstAnswerMs: number | undefined
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value.byteLength > 0) markActivity()
        if (observeAnswer?.(value)) firstAnswerMs = Math.round(performance.now() - gatewayStartedAt)
        if (firstByte) {
          firstByte = false
          // The request text, tool schemas, and model context are never logged.
          if (isOllama) response.setHeader('x-phoenix-local-first-byte-ms', String(Date.now() - started))
        }
        if (!response.write(Buffer.from(value))) {
          await once(response, 'drain', { signal: clientClosed.signal })
        }
      }
    } finally {
      reader.releaseLock()
    }
    response.end()
    if (firstAnswerMs !== undefined) manager.recordRustingGatewayTiming?.(selected.id, backendBaseUrl, firstAnswerMs)
  } catch (error) {
    if (response.destroyed) return
    if (prefillStream) {
      const nativeError = error instanceof NativeOllamaChatError ? error : undefined
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
      const message = timedOut ? 'Phoenix Local: Ollama prefill or stream timed out.'
        : error instanceof Error ? error.message : String(error)
      const code = nativeError?.code ?? (timedOut ? 'phoenix_local_timeout' : 'phoenix_local_unavailable')
      response.end(`data: ${JSON.stringify({ error: { message, type: code, code } })}\n\n`)
      return
    }
    if (response.headersSent) {
      response.destroy(error instanceof Error ? error : new Error(String(error)))
      return
    }
    if (error instanceof LocalInferenceAdmissionError) {
      jsonResponse(response, error.code === 'wait-timeout' ? 504 : error.code === 'memory-pressure' ? 503 : 429, {
        error: { message: error.message, type: 'phoenix_local_' + error.code.replaceAll('-', '_'),
          ...(error.code === 'wait-timeout' && request.headers.authorization === PHOENIX_LOCAL_PROXY_AUTHORIZATION
            ? { inferenceAdmission: queue.snapshot() } : {}) },
      })
      return
    }
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    const nativeError = error instanceof NativeOllamaChatError ? error : undefined
    response.statusCode = nativeError?.statusCode ?? (timedOut ? 504 : 503)
    response.setHeader('content-type', 'application/json; charset=utf-8')
    response.end(JSON.stringify({
      error: {
        message: timedOut
          ? `Phoenix Local: ${backendName} dejó de responder a tiempo. Puedes reintentar con el modelo local seleccionado.`
          : error instanceof Error ? error.message : String(error),
        type: nativeError?.code ?? (timedOut ? 'phoenix_local_timeout' : 'phoenix_local_unavailable'),
      },
    }))
  } finally {
    if (prefillTimer !== undefined) clearInterval(prefillTimer)
    upstreamCleanup.abort()
    response.off('close', onClientClose)
    clearIdleTimer?.()
    // Even if backend lifecycle cleanup throws, never strand the Host queue.
    try { releaseInference?.() } finally { admission?.release() }
    if (ephemeralHistoryRoot !== undefined) await rm(ephemeralHistoryRoot, { recursive: true, force: true }).catch(() => undefined)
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
  const server = createServer((request, response) => {
    void forward(manager, request, response, options)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? PHOENIX_LOCAL_PROXY_PORT, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  server.unref()
  return server
}
