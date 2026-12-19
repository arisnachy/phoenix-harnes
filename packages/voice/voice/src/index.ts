/** Provider-neutral asynchronous voice capability for PHOENIX.
 *
 * Voice is an optional side channel for announcements and speech output. A
 * finalized realtime user transcript is ordinary conversation input: when its
 * Phoenix Agent is live it enters that Agent's inbox, so planning, tools,
 * hardness policy, persistence, and completion all stay on the normal harness.
 * @module @phoenix-ai/dsh-voice
 */

import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@phoenix-ai/cordis'
import { Remote, TypertRemoteService } from '@phoenix-ai/dsh-typert-protocol'
import z from '@phoenix-ai/schemastery'
import { SessionId } from '@phoenix-ai/dsh-session'
import { createAssistantMessage, createUserMessage } from '@phoenix-ai/dsh-llm'
import type {
  VoiceAgentRealtimeAction,
  VoiceAgentRealtimeCommand,
  VoiceAgentRealtimeCompletion,
  VoiceAgentRealtimeResult,
  VoiceConversationCancelReceipt,
  VoiceConversationCancelRequest,
  VoiceConversationRealtimeStartReceipt,
  VoiceConversationRealtimeStartRequest,
  VoiceConversationRealtimeSpeakRequest,
  VoiceConversationRealtimeSpeakReceipt,
  VoiceConversationRealtimeStatus,
  VoiceConversationRealtimeStopReceipt,
  VoiceConversationRealtimeStopRequest,
  VoiceConversationSpeakReceipt,
  VoiceConversationSpeakRequest,
  VoiceConversationStatus,
} from './types.ts'
import {
  CodexRealtimeBridge, codexLiveRepairPhase, codexRealtimeNeedsLogin,
  type CodexRealtimeInitialItem,
  type CodexRealtimeTranscript,
} from './codex-realtime.ts'

import { isFishVoiceCue, type VoiceExpression } from './expression.ts'

export type * from './types.ts'
export { fishSpeechPlan, fishVoiceCues, isFishVoiceCue } from './expression.ts'
export type { VoiceExpression } from './expression.ts'

/** Events that are useful to hear without narrating ordinary execution. */
export type VoiceEventKind = 'mission-completed' | 'discovery' | 'blocked' | 'help' | 'authorization'

/** A display result explicitly selected for spoken output. */
export interface VoiceImportantEvent {
  /** The small set of events that may produce speech. */
  readonly kind: VoiceEventKind
  /** Formatted display text; it is normalized before being spoken. */
  readonly displayOutput: string
  /** Optional stable key used to suppress duplicate announcements. */
  readonly dedupeKey?: string
  /** Optional language override for this announcement. */
  readonly language?: string
}

/** Text sent to one text-to-speech provider. */
export interface VoiceSynthesisRequest {
  /** Plain spoken text, never display Markdown or code. */
  readonly text: string
  /** BCP 47 language tag. */
  readonly language: string
  /** Presentation selected in the active assistant profile. */
  readonly gender?: 'masculine' | 'feminine' | 'neutral'
  /** Optional renderer-only expression; never part of chat text. */
  readonly expression?: VoiceExpression
  /** Aborts queued or active provider work. */
  readonly signal?: AbortSignal
}

/** Audio sent to one speech-to-text provider. */
export interface VoiceTranscriptionRequest {
  /** Encoded microphone audio. */
  readonly audio: Uint8Array
  /** Audio MIME type supplied by the capture adapter. */
  readonly mimeType: string
  /** Requested language, when known. */
  readonly language?: string
  /** Aborts provider work. */
  readonly signal?: AbortSignal
}

/** Result returned by speech recognition. */
export interface VoiceTranscript {
  /** Recognized plain text. */
  readonly text: string
  /** Provider-reported language, when available. */
  readonly language?: string
  /** Provider confidence, when available. */
  readonly confidence?: number
}

/** A local or remote text-to-speech implementation. */
export interface VoiceTextToSpeechProvider {
  /** Stable provider id used by configuration. */
  readonly id: string
  /** Larger values win when no provider id is configured. */
  readonly priority: number
  /** Synchronous readiness check; it must not start model work. */
  available(): boolean
  /** Verified local nonverbal clips available to this specific voice. */
  readonly expressions?: readonly VoiceExpression[]
  /** Speak one already-normalized request. */
  speak(request: VoiceSynthesisRequest): Promise<void>
}

/** A local or remote speech-to-text implementation. */
export interface VoiceSpeechToTextProvider {
  /** Stable provider id used by configuration. */
  readonly id: string
  /** Larger values win when no provider id is configured. */
  readonly priority: number
  /** Synchronous readiness check; it must not start model work. */
  available(): boolean
  /** Transcribe one audio request. */
  transcribe(request: VoiceTranscriptionRequest): Promise<VoiceTranscript>
}

/** Branded id for one queued spoken announcement. */
export type VoiceAnnouncementId = string & { readonly __voiceAnnouncementId: unique symbol }

/** Immediate result from the non-blocking announcement API. */
export interface VoiceAnnouncementReceipt {
  /** Queue identity, useful for cancellation and diagnostics. */
  readonly id: VoiceAnnouncementId
  /** Whether the event entered the bounded side-channel queue. */
  readonly accepted: boolean
  /** Why an event was not accepted. */
  readonly reason?: 'disabled' | 'not-important' | 'empty' | 'queue-full' | 'duplicate' | 'no-provider' | 'native-realtime'
  /** Normalized text, when accepted. */
  readonly text?: string
}

/** Observable health of the side-channel voice queue. */
export interface VoiceRuntimeStatus {
  /** Whether the capability accepts announcements. */
  readonly enabled: boolean
  /** Number of queued requests waiting for a provider. */
  readonly queued: number
  /** Whether a provider is currently speaking. */
  readonly speaking: boolean
  /** Selected provider ids, when currently available. */
  readonly ttsProvider?: string
  /** Selected STT provider id, when currently available. */
  readonly sttProvider?: string
}

/** Configurable limits and provider preference for one host. */
export interface VoiceRuntimeConfig {
  /** Keep false to disable all host-side voice output. */
  readonly enabled?: boolean
  /** Default BCP 47 language. */
  readonly language?: string
  /** Maximum pending important events. */
  readonly maxQueue?: number
  /** Maximum spoken characters per event. */
  readonly maxChars?: number
  /** Preferred TTS provider, normally `kokoro` when configured. */
  readonly ttsProvider?: string
  /** Preferred STT provider. */
  readonly sttProvider?: string
  /** Native Codex/ChatGPT realtime voice, using Codex login rather than API keys. */
  readonly codexRealtime?: boolean
}

interface ResolvedVoiceRuntimeConfig {
  readonly enabled: boolean
  readonly language: string
  readonly maxQueue: number
  readonly maxChars: number
  readonly ttsProvider?: string
  readonly sttProvider?: string
  readonly codexRealtime: boolean
}

interface QueuedAnnouncement {
  readonly id: VoiceAnnouncementId
  readonly event: VoiceImportantEvent
  readonly text: string
  readonly controller: AbortController
}

interface ConversationSpeechChannel {
  lastSequence: number
  readonly controllers: Set<AbortController>
  tail: Promise<void>
}

interface UnknownRecord {
  readonly [key: string]: unknown
}

type RealtimeAssistantGender = 'masculine' | 'feminine' | 'neutral'

interface RealtimeAssistantIdentity {
  readonly name: string
  readonly gender: RealtimeAssistantGender
}

interface RealtimeTranscriptTurn {
  readonly turn: number
  readonly step: number
}

declare module '@phoenix-ai/cordis' {
  interface Context {
    voice: VoiceRuntime
  }

  interface Events {
    /**
     * Emit one explicit important event for the asynchronous voice side channel.
     * @param event - event selected for spoken output.
     * @mode emit
     */
    'voice/important'(event: VoiceImportantEvent): void
  }
}

/**
 * Convert display content to short, natural spoken text.
 * @param displayOutput - Markdown, code, or formatted output shown on screen.
 * @param maxChars - Maximum output length; truncation prefers a sentence end.
 * @returns Plain text with visual-only markup, emoji, URLs, and secret-looking values removed.
 */
export function displayOutputToVoiceText(displayOutput: string, maxChars = 480): string {
  const normalized = displayOutput
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/(?:api[_-]?key|access[_-]?token|auth(?:orization)?|password|secret|token)\s*[:=]\s*[^\s,;]+/gi, '[redacted]')
    .replace(/^\s*#{1,6}\s*/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[>*_~`|{}[\]\\]/g, ' ')
    // These are legal/visual symbols, not words. Otherwise some TTS backends
    // pronounce "marca registrada" or "trademark" even though nobody said it.
    .replace(/[®™℠©]/gu, ' ')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/gu, '')
    .replace(/[\p{Extended_Pictographic}\u200D\uFE0F]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (normalized.length <= maxChars) return normalized
  const limit = Math.max(1, maxChars)
  const prefix = normalized.slice(0, limit)
  const sentenceEnd = Math.max(prefix.lastIndexOf('.'), prefix.lastIndexOf('!'), prefix.lastIndexOf('?'))
  return (sentenceEnd > 0 ? prefix.slice(0, sentenceEnd + 1) : prefix).trim()
}

/** Return one event only when it is an explicitly speakable important event.
 * @param input - untrusted session event candidate.
 * @param language - Configured voice language, using es-DO by default.
 * @returns a normalized important voice event, or undefined.
 */
export function sessionEventToVoiceEvent(input: unknown, language = 'es-DO'): VoiceImportantEvent | undefined {
  if (!isRecord(input) || typeof input.type !== 'string' || !isRecord(input.data)) return undefined
  const data = input.data
  const id = stringValue(data.id) ?? stringValue(data.goalId) ?? 'event'
  const revision = stringValue(data.revision) ?? 'current'
  const messages = importantVoiceMessages(language)
  switch (input.type) {
    case 'approval/asked':
      return {
        kind: 'authorization',
        displayOutput: messages.authorization,
        dedupeKey: `authorization:${id}`,
        language,
      }
    case 'goal/judge': {
      const verdict = data.verdict
      const summary = naturalEventSummary(data.summary)
      // Never feed unmistakably English judge prose to a Spanish phonemizer.
      // A localized status is preferable to unintelligible mixed-language audio.
      const spokenSummary = language.toLowerCase().startsWith('es')
        && summary !== undefined
        && /\b(?:the|your|task|completed|waiting|needs|please|before|review|approved|cannot|has been)\b/iu.test(summary)
        ? undefined : summary
      if (verdict === 'pass') {
        return {
          kind: 'mission-completed',
          displayOutput: spokenSummary ?? messages.completed,
          dedupeKey: `completed:${id}:${revision}`,
          language,
        }
      }
      if (verdict === 'blocked') {
        return {
          kind: 'blocked',
          displayOutput: spokenSummary === undefined ? messages.blocked : `${messages.blocked} ${spokenSummary}`,
          dedupeKey: `blocked:${id}:${revision}`,
          language,
        }
      }
      return undefined
    }
    case 'goal/supervisor':
      if (data.status !== 'blocked' && data.nextAction !== 'blocked') return undefined
      return {
        kind: 'blocked',
        displayOutput: messages.blocked,
        dedupeKey: `blocked:${id}:${revision}`,
        language,
      }
    default:
      return undefined
  }
}

/** Human-facing notification prompts in the configured speech language. */
function importantVoiceMessages(language: string): { authorization: string; completed: string; blocked: string } {
  switch (language.toLowerCase().split('-')[0]) {
    case 'es':
      return {
        authorization: 'Necesito tu autorización para continuar.',
        completed: 'He terminado la tarea y he comprobado el resultado.',
        blocked: 'Necesito que revises algo para poder continuar.',
      }
    case 'pt':
      return {
        authorization: 'Preciso da sua autorização para continuar.',
        completed: 'Terminei a tarefa e verifiquei o resultado.',
        blocked: 'Preciso da sua ajuda para continuar.',
      }
    case 'fr':
      return {
        authorization: 'J’ai besoin de votre autorisation pour continuer.',
        completed: 'J’ai terminé la tâche et vérifié le résultat.',
        blocked: 'J’ai besoin de votre aide pour continuer.',
      }
    case 'it':
      return {
        authorization: 'Ho bisogno della tua autorizzazione per continuare.',
        completed: 'Ho completato il compito e verificato il risultato.',
        blocked: 'Ho bisogno del tuo aiuto per continuare.',
      }
    default:
      return {
        authorization: 'I need your approval before I can continue.',
        completed: 'The task is complete and has passed review.',
        blocked: 'I need your input before I can continue with the task.',
      }
  }
}

function naturalEventSummary(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu, ' ')
    .replace(/\b[0-9a-f]{16,}\b/giu, ' ')
    .replace(/\b\d{6,}\b/gu, ' ')
    .replace(/\bneeds? attention\b/giu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  return text === '' ? undefined : text.slice(0, 320)
}

const CODEX_REALTIME_CONTEXT_MAX_ITEMS = 6
const CODEX_REALTIME_CONTEXT_MAX_CHARS = 6_000
const CODEX_REALTIME_CONTEXT_MAX_ITEM_CHARS = 1_800

/**
 * Project only recent visible user/assistant prose into Codex Realtime V3
 * initialItems. Tool calls, tool results, reasoning, images, files, system
 * context, and plugin injections stay out so voice does not repay the full
 * Phoenix prompt on every activation.
 * @param messages - PHOENIX derived message history, accepted as unknown for a
 *   dependency-light voice package boundary.
 * @returns Oldest-first compact role/text items bounded to a small token proxy.
 */
export function phoenixMessagesToCodexRealtimeInitialItems(
  messages: readonly unknown[],
): CodexRealtimeInitialItem[] {
  const newestFirst: CodexRealtimeInitialItem[] = []
  let remaining = CODEX_REALTIME_CONTEXT_MAX_CHARS

  for (let index = messages.length - 1; index >= 0 && newestFirst.length < CODEX_REALTIME_CONTEXT_MAX_ITEMS && remaining > 0; index -= 1) {
    const message = messages[index]
    if (!isRecord(message) || (message.role !== 'user' && message.role !== 'assistant')
      || !isRecord(message.source)) continue
    if (message.role === 'user' && message.source.kind !== 'user') continue
    if (message.role === 'assistant' && message.source.kind !== 'model') continue
    if (!Array.isArray(message.content)) continue

    const text = message.content
      .filter((block): block is UnknownRecord => isRecord(block) && block.type === 'text' && typeof block.text === 'string')
      .map(block => String(block.text))
      .join('\n')
      .replace(/\s+/gu, ' ')
      .trim()
    if (text === '') continue

    const itemLimit = Math.min(CODEX_REALTIME_CONTEXT_MAX_ITEM_CHARS, remaining)
    const bounded = compactRealtimeContextText(text, itemLimit)
    if (bounded === '') continue
    newestFirst.push({ role: message.role, text: bounded })
    remaining -= bounded.length
  }

  return newestFirst.reverse()
}

function compactRealtimeContextText(text: string, limit: number): string {
  if (limit <= 0) return ''
  if (text.length <= limit) return text
  if (limit < 24) return text.slice(-limit)
  const separator = ' … '
  const content = limit - separator.length
  const head = Math.ceil(content / 2)
  const tail = content - head
  return `${text.slice(0, head)}${separator}${text.slice(-tail)}`
}

/** Provider registry and non-blocking important-event announcement queue. */
export class VoiceRuntime extends TypertRemoteService {
  static Config: z<VoiceRuntimeConfig> = z.object({
    enabled: z.boolean().default(true),
    language: z.string().default('es-DO'),
    maxQueue: z.number().default(3),
    maxChars: z.number().default(480),
    ttsProvider: z.string(),
    sttProvider: z.string(),
    codexRealtime: z.boolean().default(true),
  })

  private readonly config: ResolvedVoiceRuntimeConfig
  private readonly ttsProviders = new Map<string, VoiceTextToSpeechProvider>()
  private readonly sttProviders = new Map<string, VoiceSpeechToTextProvider>()
  private readonly queue: QueuedAnnouncement[] = []
  private readonly pendingKeys = new Set<string>()
  private current: QueuedAnnouncement | undefined
  private draining = false
  private readonly conversationSpeech = new Map<string, ConversationSpeechChannel>()
  private readonly realtimeTranscriptTurns = new Map<string, RealtimeTranscriptTurn>()
  private codexRealtime: CodexRealtimeBridge | undefined
  private readonly agentRealtimeClients = new Map<string, number>()
  private readonly agentRealtimeCommands = new Map<string, { command: VoiceAgentRealtimeCommand; result: VoiceAgentRealtimeResult }>()

  constructor(ctx: Context, config: VoiceRuntimeConfig = {}) {
    super(ctx, 'voice')
    this.config = {
      enabled: config.enabled ?? true,
      language: config.language?.trim() || 'es-DO',
      maxQueue: positiveInteger(config.maxQueue ?? 3, 'maxQueue'),
      maxChars: positiveInteger(config.maxChars ?? 480, 'maxChars'),
      ...config.ttsProvider?.trim() ? { ttsProvider: config.ttsProvider.trim() } : {},
      ...config.sttProvider?.trim() ? { sttProvider: config.sttProvider.trim() } : {},
      codexRealtime: config.codexRealtime ?? true,
    }
    ctx.on('voice/important', (event) => { void this.announce(event) })
    ctx.on('session/event', (_session, event) => {
      const important = sessionEventToVoiceEvent(event, this.config.language)
      if (important !== undefined) void this.announce(important)
    })
    ctx.effect(() => () => { this.stop() }, 'voice queue teardown')
  }

  /**
   * Report whether the local Client can route conversation speech through the
   * deterministic Kokoro -> platform fallback chain.
   * @returns Current conversational voice availability and selected provider.
   */
  @Remote('conversationStatus')
  async conversationStatus(): Promise<VoiceConversationStatus> {
    const provider = this.selectConversationTtsProvider()
    return {
      enabled: this.config.enabled,
      natural: this.config.enabled && (provider?.id === 'kokoro' || provider?.id === 'phoenix-natural' || provider?.id === 'fish-s2-local'
        || provider?.id === 'piper-es-mx'),
      ...(provider === undefined ? {} : { provider: provider.id }),
    }
  }

  /**
   * Probe the native Codex realtime sidecar. This is separate from ordinary TTS
   * so non-Codex providers can keep the existing browser/local voice route.
   * @returns Enabled state, sidecar availability and authentication status.
   */
  @Remote('conversationRealtimeStatus')
  async conversationRealtimeStatus(): Promise<VoiceConversationRealtimeStatus> {
    if (!this.config.enabled || !this.config.codexRealtime) {
      return {
        enabled: false,
        available: false,
        authenticated: false,
        provider: 'openai-codex',
        reason: 'disabled',
      }
    }
    const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
    // Updater metadata is not a Codex Live capability probe. A previous
    // Quicksilver repair request can say "waiting-upstream", "blocked" or
    // "disabled" while a healthy authenticated CLI is already installed.
    // Only postpone a new sidecar launch during an actual update/check.
    const repair = codexLiveRepairPhase(dshHome)
    if (repair === 'checking' || repair === 'updating') {
      return {
        enabled: true, available: false, authenticated: false, provider: 'openai-codex',
        reason: 'experimental-unavailable',
        detail: 'Phoenix está comprobando o actualizando Codex CLI para recuperar Live.',
        repair,
      }
    }
    // Always verify the real app-server before concluding that a stale
    // updater marker means the account or native voice is disconnected.
    const probe = await this.codexRealtimeBridge().probe()
    const supported = probe.available && probe.authenticated
    return {
      ...(repair === 'ready' && !supported ? { repair } : {}),
      ...(repair === 'waiting-upstream' && !supported
        && probe.reason === 'experimental-unavailable' ? { repair } : {}),
      enabled: true,
      available: probe.available,
      authenticated: probe.authenticated,
      provider: 'openai-codex',
      ...(probe.reason === undefined ? {} : { reason: probe.reason }),
      ...(probe.detail === undefined ? {} : { detail: probe.detail }),
    }
  }

  /**
   * Negotiate browser WebRTC directly with Codex Realtime through the locally
   * authenticated app-server. No API key is accepted by this path.
   * @param request Browser-owned call identity, model selection and SDP offer.
   * @returns Accepted negotiation with answer SDP, or a classified rejection.
   */
  @Remote('conversationRealtimeStart')
  async conversationRealtimeStart(
    request: VoiceConversationRealtimeStartRequest,
  ): Promise<VoiceConversationRealtimeStartReceipt> {
    if (!this.config.enabled || !this.config.codexRealtime) {
      return { accepted: false, reason: 'disabled' }
    }
    const key = request.key.trim()
    // SDP is a line-oriented protocol. Preserve the browser-generated bytes,
    // including the terminal CRLF required by strict SDP parsers. Trimming the
    // offer here turns a valid Chrome SDP into a truncated payload that Codex
    // rejects with "failed to unmarshal SDP: EOF".
    const offerSdp = request.offerSdp
    const model = request.model?.trim()
    if (key === '' || key.length > 256 || offerSdp.trim() === '' || offerSdp.length > 131_072
      || (model !== undefined && (model === '' || model.length > 128))) {
      return { accepted: false, reason: 'invalid' }
    }
    try {
      const probe = await this.codexRealtimeBridge().probe()
      if (!probe.available || !probe.authenticated) {
        return {
          accepted: false,
          reason: probe.reason ?? (probe.available ? 'codex-login-required' : 'codex-unavailable'),
        }
      }
      // Codex Live is microphone transcription + speech transport only.
      // Its independent ephemeral thread must NOT inherit stale chat history:
      // the Phoenix harness alone knows tool receipts, browser outcomes and
      // final answer state. Only explicit appendSpeech receives that final text.
      const identity = realtimeAssistantIdentity(this.ctx)
      const result = await this.codexRealtimeBridge().start({
        key,
        offerSdp,
        ...(model === undefined ? {} : { model }),
        assistantName: identity.name,
        assistantGender: identity.gender,
        onTranscript: (transcript) => {
          if (request.outputOnly !== true) this.appendRealtimeTranscript(key, model, transcript)
        },
      })
      return {
        accepted: true,
        threadId: result.threadId,
        answerSdp: result.answerSdp,
        voiceGender: identity.gender,
      }
    } catch (error) {
      const message = String(error)
      if (codexRealtimeNeedsLogin(error) || /(?:chatgpt (?:login|sign-in) required|login required|not authenticated)/iu.test(message)) {
        return { accepted: false, reason: 'codex-login-required' }
      }
      if (/not found|enoent|could not start|spawn/i.test(message)) {
        return { accepted: false, reason: 'codex-unavailable' }
      }
      this.ctx.logger('voice').warn(`Codex realtime negotiation failed: ${message}`)
      return {
        accepted: false,
        reason: 'negotiation-failed',
        detail: codexRealtimeFailureDetail(error),
      }
    }
  }

  /** Request speaker-only control from the actual calling conversation, never a raw thread id.
   * @param key - Owning conversation control key.
   * @param action - Requested voice or interface control action.
   * @param text - Optional speech text or interface revision token, depending on the action.
   * @returns The admission receipt or the exact rejection reason.
   */
  agentRealtimeControl(key: string, action: VoiceAgentRealtimeAction, text?: string): VoiceAgentRealtimeResult {
    const now = Date.now()
    const ui = ['ui-inspect', 'ui-compact', 'ui-expand', 'ui-highlight-sidebar', 'ui-highlight-composer', 'ui-highlight-details', 'ui-clear-highlight', 'ui-open-details', 'ui-close-details', 'ui-focus-chat', 'ui-expand-panels'].includes(action)
    if (!ui && (!this.config.enabled || !this.config.codexRealtime)) return { state: 'failed', reason: 'disabled' }
    if (!/^[A-Za-z0-9_:-]{1,128}$/u.test(key)
      || (!ui && !['open', 'close', 'speak', 'authorize'].includes(action))) return { state: 'failed', reason: 'invalid' }
    if (ui && action !== 'ui-inspect' && !/^[0-9:]{1,64}$/u.test(text ?? '')) {
      return { state: 'failed', reason: 'fresh-ui-revision-required' }
    }
    const spoken = action === 'speak' ? displayOutputToVoiceText(text ?? '', 300) : ''
    if (action === 'speak' && spoken === '') return { state: 'failed', reason: 'empty-text' }
    if (now - (this.agentRealtimeClients.get(key) ?? 0) > 5000) return { state: 'failed', reason: 'no-foreground-client' }
    const current = this.agentRealtimeCommands.get(key)
    if (current !== undefined && current.command.expiresAt > now
      && (current.result.state === 'queued' || current.result.state === 'claimed')) {
      return { state: 'failed', reason: 'control-busy' }
    }
    if (this.agentRealtimeCommands.size >= 128 && !this.agentRealtimeCommands.has(key)) {
      const oldest = this.agentRealtimeCommands.keys().next().value
      if (oldest !== undefined) this.agentRealtimeCommands.delete(oldest)
    }
    const command: VoiceAgentRealtimeCommand = { id: randomUUID(), action,
      gender: realtimeAssistantIdentity(this.ctx).gender, expiresAt: now + 90_000,
      ...(ui && action !== 'ui-inspect' ? { text: text ?? '' } : spoken === '' ? {} : { text: spoken }) }
    const result: VoiceAgentRealtimeResult = { state: 'queued', id: command.id }
    this.agentRealtimeCommands.set(key, { command, result })
    return result
  }

  /** Read only the most recent control receipt, distinguishing admission from playback.
   * @param key - Owning conversation control key.
   * @param family - Optional filter for voice or interface commands.
   * @returns The latest matching receipt, or a failure receipt when unavailable.
   */
  agentRealtimeControlStatus(key: string, family?: 'ui' | 'voice'): VoiceAgentRealtimeResult {
    const entry = this.agentRealtimeCommands.get(key)
    if (entry === undefined || (family !== undefined && (entry.command.action.startsWith('ui-') ? 'ui' : 'voice') !== family)) return { state: 'failed', reason: 'no-control-request' }
    if (entry.command.expiresAt <= Date.now()
      && (entry.result.state === 'queued' || entry.result.state === 'claimed')) {
      entry.result = { state: 'failed', id: entry.command.id, reason: 'control-expired' }
    }
    return entry.result
  }

  /** Poll from the active conversation surface. Claim once; old clients cannot replay a command.
   * @param key - Active conversation control key.
   * @returns The newly claimed command, or null if none is available.
   */
  @Remote('conversationAgentRealtimePoll')
  conversationAgentRealtimePoll(key: string): VoiceAgentRealtimeCommand | null {
    if (!/^[A-Za-z0-9_:-]{1,128}$/u.test(key)) return null
    if (this.agentRealtimeClients.size >= 128 && !this.agentRealtimeClients.has(key)) {
      const oldest = this.agentRealtimeClients.keys().next().value
      if (oldest !== undefined) this.agentRealtimeClients.delete(oldest)
    }
    this.agentRealtimeClients.set(key, Date.now())
    const entry = this.agentRealtimeCommands.get(key)
    if (entry === undefined || this.agentRealtimeControlStatus(key).state !== 'queued') return null
    entry.result = { state: 'claimed', id: entry.command.id }
    return entry.command
  }

  /** Acknowledge the claimed command from its owning client, not from another conversation.
   * @param receipt - Completion receipt containing the owning key and command identifier.
   * @returns Whether the claimed command accepted the completion receipt.
   */
  @Remote('conversationAgentRealtimeComplete')
  conversationAgentRealtimeComplete(receipt: VoiceAgentRealtimeCompletion): boolean {
    const entry = this.agentRealtimeCommands.get(receipt.key)
    if (entry === undefined || entry.command.id !== receipt.id
      || this.agentRealtimeControlStatus(receipt.key).state !== 'claimed') return false
    entry.result = { id: receipt.id, state: receipt.accepted === true ? 'completed' : 'failed',
      ...(typeof receipt.reason === 'string' ? { reason: receipt.reason.slice(0, entry.command.action.startsWith('ui-') ? 512 : 180) } : {}),
      ...(typeof receipt.provider === 'string' ? { provider: receipt.provider.slice(0, 80) } : {}) }
    return true
  }

  /**
   * Hand Phoenix-authorized answer text to Codex native V3 speech. This
   * only accepts an already-active browser-owned call; it does not create
   * a new thread, spawn a model, or switch to another voice provider.
   * @param request - Active browser call key and completed result or stable conversational sentence.
   * @returns Whether the active native call accepted the authorized text.
   */
  @Remote('conversationRealtimeSpeak')
  async conversationRealtimeSpeak(
    request: VoiceConversationRealtimeSpeakRequest,
  ): Promise<VoiceConversationRealtimeSpeakReceipt> {
    if (!this.config.enabled || !this.config.codexRealtime) {
      return { accepted: false, reason: 'disabled' }
    }
    const key = request.key.trim()
    const text = displayOutputToVoiceText(request.text, 4800)
    if (key === '' || key.length > 256 || text === '' || request.text.length > 8000) {
      return { accepted: false, reason: 'invalid' }
    }
    if (this.codexRealtime === undefined || !this.codexRealtime.hasActiveSession()) {
      return { accepted: false, reason: 'no-session' }
    }
    try {
      const accepted = await this.codexRealtime.speak(key, text)
      return accepted ? { accepted: true } : { accepted: false, reason: 'no-session' }
    } catch (error) {
      this.ctx.logger('voice').warn('Codex native appendSpeech failed: ' + String(error).slice(0, 180))
      return { accepted: false, reason: 'codex-unavailable' }
    }
  }

  /** Stop one browser-owned Codex realtime call.
   * @param request Browser-owned call identity to stop.
   * @returns Whether an active call was stopped; invalid or unknown identities return false.
   */
  @Remote('conversationRealtimeStop')
  async conversationRealtimeStop(
    request: VoiceConversationRealtimeStopRequest,
  ): Promise<VoiceConversationRealtimeStopReceipt> {
    const key = request.key.trim()
    if (key === '' || key.length > 256 || this.codexRealtime === undefined) return { stopped: false }
    this.closeRealtimeTranscriptTurn(key, 'interrupted')
    return { stopped: await this.codexRealtime.stop(key).catch(() => false) }
  }

  /**
   * Play one stable semantic segment on the Host without blocking the browser thread.
   * @param request - Message identity, ordering, text, language, and final-segment metadata.
   * @returns Admission/playback receipt for the selected conversation TTS provider.
   */
  @Remote('conversationSpeak')
  async conversationSpeak(request: VoiceConversationSpeakRequest): Promise<VoiceConversationSpeakReceipt> {
    if (!this.config.enabled) return { accepted: false, reason: 'disabled' }
    const language = request.language?.trim() || this.config.language
    const key = request.key.trim()
    // Important UI alerts allow a same-language platform voice after neural TTS.
    // Ordinary live conversation keeps the neural-only provider contract.
    const expression = request.expression
    if (expression !== undefined && !isFishVoiceCue(expression)) return { accepted: false, reason: 'invalid' }
    const available = this.conversationTtsProviders(language, key.startsWith('phoenix:proactive-attention'))
    const providers = expression === undefined ? available : available.filter(entry =>
      entry.id === 'fish-s2-local' || entry.expressions?.includes(expression) === true)
    const provider = providers[0]
    if (provider === undefined) {
      return { accepted: false, reason: 'natural-unavailable' }
    }
    if (key === '' || key.length > 256 || !Number.isSafeInteger(request.sequence) || request.sequence < 0) {
      return { accepted: false, reason: 'invalid', provider: provider.id }
    }
    const text = displayOutputToVoiceText(request.text, Math.min(this.config.maxChars, 360))
    if (text === '') return { accepted: false, reason: 'empty', provider: provider.id }

    let channel = this.conversationSpeech.get(key)
    if (channel === undefined) {
      channel = { lastSequence: -1, controllers: new Set(), tail: Promise.resolve() }
      this.conversationSpeech.set(key, channel)
    }
    if (request.sequence <= channel.lastSequence) {
      return { accepted: false, reason: 'duplicate', provider: provider.id }
    }
    channel.lastSequence = request.sequence
    const controller = new AbortController()
    channel.controllers.add(controller)
    const final = request.final === true
    const currentChannel = channel
    let spokenProvider = provider.id
    let playbackError: unknown
    const task = channel.tail
      .catch(() => {})
      .then(async () => {
        if (controller.signal.aborted) return
        const completedProvider = await this.speakThroughProviders(
          text,
          language,
          controller.signal,
          providers,
          expression,
        )
        if (completedProvider === undefined) throw Error('voice: no provider completed playback')
        spokenProvider = completedProvider
      })
      .catch((error: unknown) => {
        playbackError = error
        if (!controller.signal.aborted) {
          this.ctx.logger('voice').warn(`conversation voice failed: ${String(error)}`)
        }
      })
      .finally(() => {
        currentChannel.controllers.delete(controller)
        if (final && currentChannel.controllers.size === 0 && this.conversationSpeech.get(key) === currentChannel) {
          this.conversationSpeech.delete(key)
        }
      })
    channel.tail = task
    // Awaiting here keeps the RPC itself open until this segment finishes, but
    // the Client never awaits it on its render path. The completion signal lets
    // hands-free mode return from "speaking" to "listening" truthfully.
    await task
    if (playbackError !== undefined || controller.signal.aborted) {
      return { accepted: false, reason: 'natural-unavailable', provider: spokenProvider }
    }
    return { accepted: true, provider: spokenProvider }
  }

  /**
   * Abort queued or active speech for one growing assistant response.
   * @param request - Stable assistant-response key whose speech should be cancelled.
   * @returns Number of in-flight segment controllers aborted for the response.
   */
  @Remote('conversationCancel')
  async conversationCancel(request: VoiceConversationCancelRequest): Promise<VoiceConversationCancelReceipt> {
    const key = request.key.trim()
    const channel = this.conversationSpeech.get(key)
    if (channel === undefined) return { cancelled: 0 }
    this.conversationSpeech.delete(key)
    const controllers = [...channel.controllers]
    for (const controller of controllers) controller.abort('conversation speech cancelled')
    return { cancelled: controllers.length }
  }

  /**
   * Register a TTS provider and dispose it with its contributing fiber.
   * @param provider - Provider implementation with a unique id.
   * @returns A synchronous disposer for the registration.
   */
  registerTextToSpeechProvider(provider: VoiceTextToSpeechProvider): () => void {
    return this.registerProvider(this.ttsProviders, provider)
  }

  /**
   * Register an STT provider and dispose it with its contributing fiber.
   * @param provider - Provider implementation with a unique id.
   * @returns A synchronous disposer for the registration.
   */
  registerSpeechToTextProvider(provider: VoiceSpeechToTextProvider): () => void {
    return this.registerProvider(this.sttProviders, provider)
  }

  /**
   * Queue one important event and return immediately; provider work is detached.
   * @param event - Important event with display-formatted output.
   * @returns Immediate queue receipt; it never waits for audio.
   */
  announce(event: VoiceImportantEvent): VoiceAnnouncementReceipt {
    const id = randomUUID() as VoiceAnnouncementId
    if (!this.config.enabled) return { id, accepted: false, reason: 'disabled' }
    if (!isVoiceEventKind(event.kind)) return { id, accepted: false, reason: 'not-important' }
    const text = displayOutputToVoiceText(event.displayOutput, this.config.maxChars)
    if (text === '') return { id, accepted: false, reason: 'empty' }
    // Never mix the browser/system TTS voice into an active native Codex call.
    // The browser realtime surface (or the finalized harness answer) owns these
    // audible notifications while the authenticated Codex session is alive.
    if (this.codexRealtime?.hasActiveSession() === true) {
      return { id, accepted: false, reason: 'native-realtime' }
    }
    const key = event.dedupeKey
    if (key !== undefined && (this.pendingKeys.has(key) || this.current?.event.dedupeKey === key)) {
      return { id, accepted: false, reason: 'duplicate' }
    }
    if (this.queue.length >= this.config.maxQueue) return { id, accepted: false, reason: 'queue-full' }
    if (this.speechProviders(event.language ?? this.config.language).length === 0) return { id, accepted: false, reason: 'no-provider' }
    const queued: QueuedAnnouncement = { id, event, text, controller: new AbortController() }
    this.queue.push(queued)
    if (key !== undefined) this.pendingKeys.add(key)
    void this.drain().catch((error: unknown) => {
      this.ctx.logger('voice').warn(`important voice announcement failed: ${String(error)}`)
    })
    return { id, accepted: true, text }
  }

  /**
   * Dispatch one important event through the Cordis event seam.
   * @param event - Important event with display-formatted output.
   */
  emitImportant(event: VoiceImportantEvent): void {
    this.ctx.emit('voice/important', event)
  }

  /**
   * Cancel a queued or currently speaking announcement.
   * @param id - Queue identity returned by {@link announce}.
   * @returns Whether an announcement was found and cancelled.
   */
  cancel(id: VoiceAnnouncementId): boolean {
    const queued = this.queue.findIndex(item => item.id === id)
    if (queued >= 0) {
      const [item] = this.queue.splice(queued, 1)
      if (item?.event.dedupeKey !== undefined) this.pendingKeys.delete(item.event.dedupeKey)
      item?.controller.abort('announcement cancelled')
      return true
    }
    if (this.current?.id !== id) return false
    this.current.controller.abort('announcement cancelled')
    return true
  }

  /** Abort current speech and discard queued speech. */
  stop(): void {
    for (const item of this.queue) item.controller.abort('voice stopped')
    this.queue.length = 0
    this.pendingKeys.clear()
    this.current?.controller.abort('voice stopped')
    for (const channel of this.conversationSpeech.values()) {
      for (const controller of channel.controllers) controller.abort('voice stopped')
    }
    this.conversationSpeech.clear()
    this.agentRealtimeClients.clear()
    this.agentRealtimeCommands.clear()
    for (const key of [...this.realtimeTranscriptTurns.keys()]) {
      this.closeRealtimeTranscriptTurn(key, 'interrupted')
    }
    this.codexRealtime?.close()
    this.codexRealtime = undefined
  }

  /**
   * Transcribe audio through the selected provider without entering the TTS queue.
   * @param request - Audio bytes and capture metadata.
   * @returns The provider transcript.
   */
  async transcribe(request: VoiceTranscriptionRequest): Promise<VoiceTranscript> {
    const provider = this.selectSttProvider()
    if (provider === undefined) throw new Error('voice: no available speech-to-text provider')
    return provider.transcribe(request)
  }

  /**
   * Report current side-channel state for UI and diagnostics.
   * @returns Current queue, speaking, and selected-provider state.
   */
  status(): VoiceRuntimeStatus {
    const ttsProvider = this.speechProviders(this.config.language)[0]
    const sttProvider = this.selectSttProvider()
    return {
      enabled: this.config.enabled,
      queued: this.queue.length,
      speaking: this.current !== undefined
        || [...this.conversationSpeech.values()].some(channel => channel.controllers.size > 0),
      ...ttsProvider === undefined ? {} : { ttsProvider: ttsProvider.id },
      ...sttProvider === undefined ? {} : { sttProvider: sttProvider.id },
    }
  }

  private appendRealtimeTranscript(
    key: string,
    model: string | undefined,
    transcript: CodexRealtimeTranscript,
  ): void {
    const text = transcript.text.trim()
    if (text === '') return

    // Realtime voice is an input/output transport, not a second agent loop.
    // Route final human speech through the exact live Phoenix Agent so the
    // normal harness owns planning, tools, hardness, durable events, and the
    // assistant response. Ignore the realtime model's independent assistant
    // transcript in this case; the live Agent is the single source of truth.
    const sessionId = SessionId(key)
    const agents = this.ctx.get('agents') as unknown as {
      get(id: SessionId): { followup(message: ReturnType<typeof createUserMessage>): void } | undefined
    } | undefined
    const agent = agents?.get(sessionId)
    if (agent !== undefined) {
      // Browser PHOENIX sessions admit the finalized Live transcript through
      // the ordinary composer/session prompt path. That path renders the user
      // message immediately and then wakes this same live Agent. Keep the
      // app-server notification as compatibility input only for standalone
      // voice compositions so one spoken turn cannot be dispatched twice.
      return
    }

    // Standalone voice compositions can intentionally omit an Agent registry.
    // Keep their legacy transcript journal so the package still degrades to a
    // useful conversation record instead of dropping speech.
    const store = this.ctx.get('sessions')
    const session = store?.get(sessionId)
    if (session === undefined) return

    if (transcript.role === 'user') {
      this.closeRealtimeTranscriptTurn(key, 'user')
      const turn = nextRealtimeTurn(session.events)
      const step = 1
      session.append('turn/start', { turn })
      session.append('user/message', createUserMessage({
        source: { kind: 'user' },
        content: [{ type: 'text', text }],
      }), { surfaceOp: 'append' })
      session.append('step/start', { turn, step })
      this.realtimeTranscriptTurns.set(key, { turn, step })
      void store?.flush(session).catch((error: unknown) => {
        this.ctx.logger('voice').warn(`realtime user transcript flush failed: ${String(error)}`)
      })
      return
    }

    let state = this.realtimeTranscriptTurns.get(key)
    if (state === undefined) {
      state = { turn: nextRealtimeTurn(session.events), step: 1 }
      session.append('turn/start', { turn: state.turn })
      session.append('step/start', state)
      this.realtimeTranscriptTurns.set(key, state)
    }
    session.append('assistant/message', {
      turn: state.turn,
      step: state.step,
      message: createAssistantMessage({
        source: {
          provider: 'openai-codex',
          model: model?.trim() || 'codex-realtime',
        },
        content: [{ type: 'text', text }],
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', state)
    session.append('turn/end', { turn: state.turn, reason: { kind: 'completed' } })
    this.realtimeTranscriptTurns.delete(key)
    void store?.flush(session).catch((error: unknown) => {
      this.ctx.logger('voice').warn(`realtime assistant transcript flush failed: ${String(error)}`)
    })
  }

  private closeRealtimeTranscriptTurn(key: string, reason: 'user' | 'interrupted'): void {
    const state = this.realtimeTranscriptTurns.get(key)
    if (state === undefined) return
    const store = this.ctx.get('sessions')
    const session = store?.get(SessionId(key))
    this.realtimeTranscriptTurns.delete(key)
    if (session === undefined) return
    session.append('step/end', state)
    session.append('turn/end', {
      turn: state.turn,
      reason: reason === 'user'
        ? { kind: 'aborted', reason: { kind: 'user' } }
        : { kind: 'interrupted' },
    })
    void store?.flush(session).catch((error: unknown) => {
      this.ctx.logger('voice').warn(`realtime transcript close flush failed: ${String(error)}`)
    })
  }

  private codexRealtimeBridge(): CodexRealtimeBridge {
    this.codexRealtime ??= new CodexRealtimeBridge()
    return this.codexRealtime
  }

  private registerProvider<P extends { readonly id: string }>(store: Map<string, P>, provider: P): () => void {
    if (provider.id.trim() === '') throw new Error('voice: provider id must not be empty')
    if (store.has(provider.id)) throw new Error(`voice: provider "${provider.id}" is already registered`)
    const dispose = this.ctx.effect(function* () {
      store.set(provider.id, provider)
      yield () => store.delete(provider.id)
    }, 'voice provider registration')
    return () => { void dispose() }
  }

  /** Prefer verified language-matched engines; never pronounce Spanish through
   * an unvalidated CosyVoice reference (a common source of gibberish).
   * To enable Spanish CosyVoice, verify it acoustically and opt in explicitly.
   */
  private speechProviders(language: string): VoiceTextToSpeechProvider[] {
    const spanish = language.toLowerCase().split('-')[0] === 'es'
    const naturalVerified = process.env.PHOENIX_NATURAL_VOICE_ES_VERIFIED === '1'
    const providers = orderedProviders(this.ttsProviders, this.config.ttsProvider)
      .filter(provider => spanish
        ? naturalVerified || provider.id !== 'phoenix-natural'
        : provider.id !== 'piper-es-mx' && provider.id !== 'qwen3-tts-cpu' && provider.id !== 'fish-s2-local')
    const piper = spanish ? providers.find(provider => provider.id === 'piper-es-mx') : undefined
    const fish = spanish ? providers.find(provider => provider.id === 'fish-s2-local') : undefined
    const preferred = this.config.ttsProvider === 'fish-s2-local' ? fish ?? piper : piper ?? fish
    return preferred ? [preferred, ...providers.filter(provider => provider !== preferred)] : providers
  }

  private conversationTtsProviders(language = this.config.language, allowSystem = false): VoiceTextToSpeechProvider[] {
    const ids = allowSystem ? ['phoenix-natural', 'kokoro', 'system'] : ['phoenix-natural', 'kokoro']
    if (/^es(?:-|$)/iu.test(language)) {
      if (this.config.ttsProvider === 'fish-s2-local') ids.unshift('fish-s2-local', 'piper-es-mx', 'qwen3-tts-cpu')
      else ids.unshift('piper-es-mx', 'fish-s2-local', 'qwen3-tts-cpu')
    }
    const providers = this.speechProviders(language)
    return ids.flatMap(id => providers.filter(provider => provider.id === id))
  }

  private selectConversationTtsProvider(): VoiceTextToSpeechProvider | undefined {
    return this.conversationTtsProviders()[0]
  }

  private selectSttProvider(): VoiceSpeechToTextProvider | undefined {
    return selectProvider(this.sttProviders, this.config.sttProvider)
  }

  private async drain(): Promise<void> {
    if (this.draining) return
    this.draining = true
    try {
      while (this.queue.length > 0) {
        const item = this.queue.shift()
        if (item === undefined) continue
        if (item.event.dedupeKey !== undefined) this.pendingKeys.delete(item.event.dedupeKey)
        const providers = this.speechProviders(item.event.language ?? this.config.language)
        if (providers.length === 0) continue
        this.current = item
        try {
          await this.speakThroughProviders(
            item.text,
            item.event.language ?? this.config.language,
            item.controller.signal,
            providers,
          )
        } finally {
          this.current = undefined
        }
      }
    } finally {
      this.draining = false
    }
  }

  private async speakThroughProviders(
    text: string,
    language: string,
    signal: AbortSignal,
    candidates = this.speechProviders(language),
    expression?: VoiceExpression,
  ): Promise<string | undefined> {
    let lastError: unknown
    for (const provider of candidates) {
      if (signal.aborted) return undefined
      try {
        await provider.speak({ text, language, gender: realtimeAssistantIdentity(this.ctx).gender, signal,
          ...expression === undefined ? {} : { expression } })
        return provider.id
      } catch (error) {
        lastError = error
        if (signal.aborted) return undefined
        this.ctx.logger('voice').warn(
          `voice provider "${provider.id}" failed; trying fallback: ${String(error)}`,
        )
      }
    }
    if (lastError !== undefined) throw lastError
    return undefined
  }
}

function realtimeAssistantIdentity(ctx: Context): RealtimeAssistantIdentity {
  const service = ctx.get('userProfile') as {
    getAssistantIdentity?: () => { name?: unknown; gender?: unknown }
  } | undefined
  const configured = service?.getAssistantIdentity?.()
  const name = typeof configured?.name === 'string' && configured.name.trim() !== ''
    ? configured.name.trim().slice(0, 120)
    : 'KIRA'
  const gender: RealtimeAssistantGender = configured?.gender === 'masculine'
    || configured?.gender === 'neutral'
    || configured?.gender === 'feminine'
    ? configured.gender
    : 'feminine'
  return {
    name,
    gender,
    // The Realtime bridge chooses a compatible voice for V3 or legacy V1.
  }
}

function nextRealtimeTurn(events: readonly { readonly type: string; readonly data: unknown }[]): number {
  let maximum = 0
  for (const event of events) {
    if (typeof event.data !== 'object' || event.data === null || !('turn' in event.data)) continue
    const turn = (event.data as { readonly turn?: unknown }).turn
    if (typeof turn === 'number' && Number.isSafeInteger(turn) && turn > maximum) maximum = turn
  }
  return maximum + 1
}

function codexRealtimeFailureDetail(value: unknown): string {
  const message = (value instanceof Error ? value.message : String(value)).trim()
  // A backend AVAS header rejection is protocol incompatibility, never a
  // reason to dump a raw provider JSON payload in Phoenix's voice overlay.
  if (/invalid_quicksilver_alpha_header|AVAS requires OpenAI-Alpha:\s*quicksilver=v2/iu.test(message)) {
    const overrideKeys = [
      'experimental_realtime_webrtc_call_base_url',
      'experimental_realtime_ws_base_url',
      'openai_base_url',
      'chatgpt_base_url',
    ].filter(key => message.includes(key))
    return 'Codex Live: servidor rechazó WebRTC v3 (invalid_quicksilver_alpha_header). '
      + 'El Codex oficial ya solicita quicksilver=v2; el chat de texto sigue disponible.'
      + (overrideKeys.length > 0
        ? ' Se detectaron rutas personalizadas en Codex: ' + overrideKeys.join(', ')
          + '. Comprueba config.toml sin borrar credenciales.'
        : ' Si Codex oficial falla también, revisa la disponibilidad del servicio.')
  }
  if (/\b403\b[^\r\n]{0,160}(?:voice|realtime|forbidden|access denied)|voice session access denied/iu.test(message)) {
    return 'Codex Live: el servidor rechazó la sesión de voz (HTTP 403). La sesión de ChatGPT para texto puede continuar válida.'
  }
  const redacted = message
    .replace(/\b(?:sk|sess|token)-[A-Za-z0-9._-]{8,}\b/gu, '[redacted]')
    .replace(/Bearer\s+[a-z0-9._~+\/-]+=*/giu, 'Bearer [redacted]')
  return (redacted === '' ? 'Codex realtime negotiation failed' : redacted).slice(0, 1_024)
}

function orderedProviders<P extends { readonly id: string; readonly priority: number; available(): boolean }>(
  providers: ReadonlyMap<string, P>,
  configuredId: string | undefined,
): P[] {
  const available = [...providers.values()]
    .filter(provider => provider.available())
    .sort((left, right) => right.priority - left.priority || left.id.localeCompare(right.id))
  if (configuredId === undefined) return available
  const configured = available.find(provider => provider.id === configuredId)
  if (configured === undefined) return available
  return [configured, ...available.filter(provider => provider !== configured)]
}

function selectProvider<P extends { readonly id: string; readonly priority: number; available(): boolean }>(
  providers: ReadonlyMap<string, P>,
  configuredId: string | undefined,
): P | undefined {
  return orderedProviders(providers, configuredId)[0]
}

function isVoiceEventKind(value: string): value is VoiceEventKind {
  return value === 'mission-completed' || value === 'discovery' || value === 'blocked' || value === 'help' || value === 'authorization'
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null
}

function stringValue(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim() !== '') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

function positiveInteger(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`voice: config.${field} must be a positive integer`)
  return value
}

export default VoiceRuntime
