/**
 * pi-ai assistant event translation into the Harness streaming protocol.
 *
 * pi-ai tool-call arguments are parsed objects while the Harness keeps their
 * raw JSON representation. pi-ai also reports failures as terminal stream
 * events, which this module maps into Harness finish chunks.
 *
 * @module dsh-llm-pi-ai/stream
 */

import { CallId, CONTEXT_WINDOW_EXCEEDED_CODE, EMPTY_RESPONSE_CODE, isContextWindowExceededError, isQuotaExceededError, LlmError, QUOTA_EXCEEDED_CODE } from '@phoenix-ai/dsh-llm'
import type { FinishReason, StreamChunk, TokenUsage } from '@phoenix-ai/dsh-llm'
import { isContextOverflow } from '@earendil-works/pi-ai'
import type { AssistantMessage, AssistantMessageEvent, Usage as PiUsage } from '@earendil-works/pi-ai'
import { toPiReplayState } from './replay.ts'
import { RECOVERABLE_PI_AI_ERROR_CODE } from './provider-recovery.ts'

/**
 * Map pi-ai usage (reasoning folded into output by pi-ai).
 * @param usage - cumulative usage from the terminal pi-ai event.
 * @returns harness counts; cache fields appear only when non-zero (pi-ai reports zeros, not absence).
 */
export function mapUsage(usage: PiUsage): TokenUsage {
  return {
    inputTokens: usage.input,
    outputTokens: usage.output,
    ...usage.cacheRead > 0 ? { cacheReadTokens: usage.cacheRead } : {},
    ...usage.cacheWrite > 0 ? { cacheWriteTokens: usage.cacheWrite } : {},
  }
}

// XXX(pi-ai upstream): pi-ai flattens the caught error to `error.message`
// (api/anthropic-messages.js: `errorMessage = error instanceof Error ?
// error.message : JSON.stringify(error)`), discarding the original Error and its
// `cause` chain before it reaches us. undici carries the actionable transport
// detail on `cause` (e.g. `SocketError: other side closed`) but hands the fetch
// wrapper a bare `terminated`, so we are left pattern-matching terse words here.
// If pi-ai ever forwards the original Error (or a fetch/dispatcher hook that lets
// us capture the cause ourselves), classify on `code`/`cause` instead of text.
/** Recover provider wait hints that pi-ai flattened into the error message. */
function retryAfterMsFromMessage(message: string): number | undefined {
  const match = message.match(
    /\b(?:(?:please\s+)?(?:try|retry)\s+again\s+in|retry[- ]after\s*:?)\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec(?:ond)?s?)\b/i,
  )
  if (match === null) return undefined
  const amount = Number(match[1])
  if (!Number.isFinite(amount) || amount <= 0) return undefined
  const unit = match[2]?.toLowerCase() ?? 's'
  const milliseconds = unit.startsWith('m') ? amount : amount * 1_000
  return Math.max(1, Math.ceil(milliseconds))
}

function classifyPiAiError(message: string): string {
  if (/\b(?:401|403)\b/.test(message)) return 'AUTH'
  // A removed endpoint or retired model will not recover through retries.
  // NVIDIA also reports 410 when an account lacks hosted inference access.
  if (/\b410\b/.test(message)) return 'MODEL_UNAVAILABLE'
  // pi-ai's ChatGPT Codex backend derives the account from an OAuth JWT's
  // claims; any other credential shape dies here before wire I/O.
  if (/failed to extract account\s*id from token/i.test(message)) return 'AUTH'
  if (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE
  if (/\b429\b|rate.?limit/i.test(message)) return 'RATE_LIMIT'
  // A rejected request body (gateway or provider size cap): resending the
  // same request cannot succeed, so it is invalid, not transient.
  if (/\b413\b|failed to buffer the request body:\s*length limit exceeded|payload too large|request body too large/i.test(message)) return 'INVALID_REQUEST'
  if (/\b400\b|invalid.?request|invalid arguments|invalid tool (?:call|arguments)|malformed (?:json|tool|arguments)|schema validation failed/i.test(message)) return 'INVALID_REQUEST'
  if (/\b5\d\d\b/.test(message)) return 'SERVER'
  if (/\btime(?:d)?\s*out\b|timeout/i.test(message)) return 'TIMEOUT'
  // A stream truncated before the provider's terminal event: each pi-ai provider
  // throws its own wording when the wire closes mid-response without a terminal
  // event (`… stream ended before message_stop`, `… before a terminal response
  // event`, `… ended without a terminal event`, `Stream ended without
  // finish_reason`). The connection dropped mid-response, so this is a transport
  // truncation, not a model-level error.
  if (/stream ended (?:before|without)\b/i.test(message)) return 'TRANSPORT'
  const websocketClosed = /\b(?:other side closed|HTTP2 request did not get a response)\b/i.test(message)
  const websocketCode = /\bWebSocket closed(?: unexpectedly|(?: with code)?\s+1006)\b/i.test(message)
  if (/\b(?:network|connection|socket|fetch)\b|\bECONN[A-Z]+\b/i.test(message)
    || websocketClosed
    || websocketCode
    // undici renders a mid-stream socket drop as a bare `terminated` (its
    // `cause` — the real SocketError — was flattened away upstream); Node's
    // stream layer says `Premature close`.
    || /\bterminated\b|premature close/i.test(message)) {
    return 'TRANSPORT'
  }
  return 'PI_AI_ERROR'
}

/**
 * Detect a provider length stop that ended before the caller/model output budget.
 * pi-ai 0.82.x only classifies zero-output near-full-window length stops as
 * context overflow; newer pi-ai releases broaden this to short length stops so
 * callers can make one bounded compact-and-retry attempt.
 */
function isRecoverableLength(message: AssistantMessage, desiredMaxOutput?: number): boolean {
  return message.stopReason === 'length'
    && desiredMaxOutput !== undefined
    && desiredMaxOutput > 0
    && message.usage.output < desiredMaxOutput
}

/** A local short length stop alone is not overflow. Require measured context saturation and no visible answer or tool call. */
function localLengthFillsContext(message: AssistantMessage, contextWindow?: number, desiredMaxOutput?: number): boolean {
  if (!isRecoverableLength(message, desiredMaxOutput) || contextWindow === undefined
    || !Number.isSafeInteger(contextWindow) || contextWindow <= 0
    || message.content.some(block => block.type === 'toolCall' || (block.type === 'text' && block.text.trim().length > 0))) return false
  const { input, output, cacheRead, cacheWrite } = message.usage
  return [input, output, cacheRead, cacheWrite].every(value => Number.isSafeInteger(value) && value >= 0)
    && input + cacheRead + cacheWrite + output >= contextWindow - Math.min(128, Math.floor(contextWindow / 100))
}
/**
 * Map a terminal pi-ai event to the harness finish reason.
 * @param message - the assistant message carried by the `done` or `error` event.
 * @param contextWindow - resolved catalog capacity for usage-based overflow detection.
 * @param desiredMaxOutput - original intended output budget before provider/context clamping.
 * @param lengthIsOutputLimit - OpenRouter length is output truncation, not speculative context overflow.
 * @param recoverUnknownProviderError - Whether this exact route and model supports bounded generic recovery.
 * @param recoverLocalContextLength - whether this route permits usage-confirmed local length recovery.
 * @returns the mapped harness reason. Recognized error text, `stop` usage above
 *   `contextWindow`, and zero-output `length` usage that fills the window map
 *   to `CONTEXT_WINDOW_EXCEEDED`; a `stop` with no content blocks maps to an
 *   `EMPTY_RESPONSE` error.
 */
export function mapStopReason(
  message: AssistantMessage,
  contextWindow?: number,
  desiredMaxOutput?: number,
  lengthIsOutputLimit = false,
  recoverUnknownProviderError = false,
  recoverLocalContextLength = false,
): FinishReason {
  const piAiOverflow = isContextOverflow(message, contextWindow)
  const harnessOverflow = message.stopReason === 'error'
    && message.errorMessage !== undefined
    && isContextWindowExceededError(message.errorMessage)
  const recoverableLength = !lengthIsOutputLimit && isRecoverableLength(message, desiredMaxOutput)
  const localContextLength = recoverLocalContextLength && localLengthFillsContext(message, contextWindow, desiredMaxOutput)
  if (piAiOverflow || harnessOverflow || recoverableLength || localContextLength) {
    const used = message.usage.input + message.usage.cacheRead + message.usage.cacheWrite + message.usage.output
    return {
      kind: 'error',
      failure: {
        message: message.errorMessage
          ?? (localContextLength
            ? `Phoenix Local exhausted context: ${used} of ${contextWindow} tokens with no visible response`
            : recoverableLength
              ? `pi-ai returned an early length stop for model "${message.model}" after ${message.usage.output} of ${desiredMaxOutput} intended output tokens`
              : `pi-ai detected context overflow for model "${message.model}"`),
        code: CONTEXT_WINDOW_EXCEEDED_CODE,
      },
    }
  }

  switch (message.stopReason) {
    case 'stop':
      // A terminal stop that produced no content blocks is a degenerate
      // provider completion, not a successful (empty) assistant message.
      if (message.content.length === 0) {
        return {
          kind: 'error',
          failure: {
            message: `model "${message.model}" returned a completed response with no content`,
            code: EMPTY_RESPONSE_CODE,
          },
        }
      }
      return { kind: 'stop' }
    case 'length': return { kind: 'max-tokens' }
    case 'toolUse': return { kind: 'tool-calls' }
    case 'aborted': return {
      kind: 'aborted',
      failure: { message: message.errorMessage ?? 'pi-ai stream aborted', code: 'ABORTED' },
    }
    case 'error': {
      const text = message.errorMessage ?? 'pi-ai stream error'
      const classified = classifyPiAiError(text)
      const code = classified === 'PI_AI_ERROR' && recoverUnknownProviderError
        ? RECOVERABLE_PI_AI_ERROR_CODE
        : classified
      const providerRetryAfterMs = code === 'RATE_LIMIT' ? retryAfterMsFromMessage(text) : undefined
      const nvidiaGone = code === 'MODEL_UNAVAILABLE' && /^nvidia(?:-nim)?$/i.test(message.provider)
      const retiredTrial = nvidiaGone && message.model === 'minimaxai/minimax-m3'
      const detail = retiredTrial
        ? 'NVIDIA dejó de ofrecer el endpoint gratuito de MiniMax-M3 (HTTP 410). '
          + 'Selecciona minimaxai/minimax-m3.1-flash en Modelos; '
          + 'NVIDIA indica que su endpoint gratuito está disponible. '
          + 'El M3 original puede seguir accesible mediante proveedores asociados. '
          + `Error original: ${text}`
        : nvidiaGone
          ? `NVIDIA NIM returned HTTP 410 for model "${message.model}".`
            + ' The model may be retired or this account may lack Public API Endpoints access.'
            + ' Select a confirmed working model or check NVIDIA access.'
            + ` Original error: ${text}`
          : text
      return {
        kind: 'error',
        failure: {
          message: detail,
          code,
          ...providerRetryAfterMs === undefined ? {} : { providerRetryAfterMs },
        },
      }
    }
  }
}

/**
 * Translate the pi-ai event stream into StreamChunks. pi-ai never throws
 * mid-stream — failures arrive as `error` events, which become error/aborted
 * `finish` chunks (the harness protocol's other error-delivery style).
 * @param events - one assistant turn's pi-ai event stream.
 * @param contextWindow - resolved catalog capacity for usage-based overflow detection.
 * @param desiredMaxOutput - original intended output budget used to classify early length stops.
 * @param lengthIsOutputLimit - true for OpenRouter's provider-side output cap.
 * @param recoverUnknownProviderError - true only for eligible non-Codex routes/models.
 * @param recoverLocalContextLength - true only for native local completions.
 * @returns the harness chunks, ending with `usage` then `finish`; throws
 *   `LlmError` (`STREAM_CLOSED`) if the source ends without a terminal event.
 */
export async function* toStreamChunks(
  events: AsyncIterable<AssistantMessageEvent>,
  contextWindow?: number,
  desiredMaxOutput?: number,
  lengthIsOutputLimit = false,
  recoverUnknownProviderError = false,
  recoverLocalContextLength = false,
): AsyncGenerator<StreamChunk> {
  // pi-ai contentIndex ↔ our block index map 1:1 (both count blocks from 0
  // in stream order), but we track ids per index for tool calls.
  const toolIds = new Map<number, { id: string; name: string }>()

  for await (const event of events) {
    switch (event.type) {
      case 'start':
        break
      case 'text_start':
        yield { type: 'block-start', index: event.contentIndex, blockType: 'text' }
        break
      case 'text_delta':
        yield { type: 'text-delta', index: event.contentIndex, text: event.delta }
        break
      case 'text_end':
        yield { type: 'block-end', index: event.contentIndex, block: { type: 'text', text: event.content } }
        break
      case 'thinking_start':
        yield { type: 'block-start', index: event.contentIndex, blockType: 'reasoning' }
        break
      case 'thinking_delta':
        yield { type: 'reasoning-delta', index: event.contentIndex, text: event.delta }
        break
      case 'thinking_end':
        yield { type: 'block-end', index: event.contentIndex, block: { type: 'reasoning', text: event.content } }
        break
      case 'toolcall_start': {
        // The id/name live on the partial's content at this index.
        const partial = event.partial.content[event.contentIndex]
        const id = partial?.type === 'toolCall' ? partial.id : ''
        const name = partial?.type === 'toolCall' ? partial.name : ''
        toolIds.set(event.contentIndex, { id, name })
        yield { type: 'block-start', index: event.contentIndex, blockType: 'tool-call' }
        break
      }
      case 'toolcall_delta': {
        const known = toolIds.get(event.contentIndex)
        yield {
          type: 'tool-call-delta',
          index: event.contentIndex,
          id: CallId(known?.id ?? ''),
          ...known?.name !== undefined && known.name.length > 0 ? { name: known.name } : {},
          argumentsDelta: event.delta,
        }
        break
      }
      case 'toolcall_end':
        yield {
          type: 'block-end',
          index: event.contentIndex,
          block: {
            type: 'tool-call',
            id: CallId(event.toolCall.id),
            name: event.toolCall.name,
            // pi-ai hands back the PARSED arguments; the harness vocabulary
            // keeps the raw string.
            arguments: JSON.stringify(event.toolCall.arguments),
          },
        }
        break
      case 'done':
        yield { type: 'usage', usage: mapUsage(event.message.usage) }
        yield {
          type: 'finish',
          reason: mapStopReason(event.message, contextWindow, desiredMaxOutput, lengthIsOutputLimit,
            recoverUnknownProviderError, recoverLocalContextLength),
          replayState: toPiReplayState(event.message),
        }
        return
      case 'error':
        // In-stream error delivery (pi-ai's style) → error finish chunk
        // (the harness's other sanctioned error path besides throwing).
        yield { type: 'usage', usage: mapUsage(event.error.usage) }
        yield { type: 'finish', reason: mapStopReason(event.error, contextWindow, desiredMaxOutput, lengthIsOutputLimit,
          recoverUnknownProviderError, recoverLocalContextLength) }
        return
      // no default: AssistantMessageEvent is pi-ai's closed union; a new
      // event type should fail compilation here via tsc's exhaustiveness
      // when one is added (switch covers all current variants).
    }
  }
  throw new LlmError('pi-ai event stream ended without done/error', 'STREAM_CLOSED')
}
