/** Client-safe Remote vocabulary for conversational PHOENIX voice. */

/** Current Host speech route visible to the local Client. */
export interface VoiceConversationStatus {
  readonly enabled: boolean
  readonly natural: boolean
  readonly provider?: string
}

import type { VoiceExpression } from './expression.ts'

/** One already-stable semantic speech segment from a growing assistant reply. */
export interface VoiceConversationSpeakRequest {
  readonly key: string
  readonly sequence: number
  readonly text: string
  readonly language?: string
  readonly final?: boolean
  /** Optional local voice direction, separately validated by the Host. */
  readonly expression?: VoiceExpression
}

/** Immediate admission result; playback continues asynchronously on the Host. */
export interface VoiceConversationSpeakReceipt {
  readonly accepted: boolean
  readonly reason?: 'disabled' | 'natural-unavailable' | 'empty' | 'invalid' | 'duplicate'
  readonly provider?: string
}

/** Cancel all queued/active speech belonging to one assistant response. */
export interface VoiceConversationCancelRequest {
  readonly key: string
}

/** Number of in-flight segment controllers aborted for one response. */
export interface VoiceConversationCancelReceipt {
  readonly cancelled: number
}


/** Capability of the native Codex/ChatGPT realtime voice sidecar. */
export interface VoiceConversationRealtimeStatus {
  readonly enabled: boolean
  readonly available: boolean
  readonly authenticated: boolean
  readonly provider: 'openai-codex'
  readonly reason?: 'disabled' | 'codex-unavailable' | 'codex-login-required' | 'experimental-unavailable'
  /** Sanitized diagnostic from Codex CLI on failed native startup. */
  readonly detail?: string
  /** Existing single-owner updater's progress; optional for rolling clients. */
  readonly repair?: 'checking' | 'updating' | 'waiting-upstream' | 'ready' | 'blocked' | 'disabled'
}

/** Browser WebRTC offer for one PHOENIX session using its current Codex route. */
export interface VoiceConversationRealtimeStartRequest {
  readonly key: string
  readonly offerSdp: string
  /** Agent-initiated speaker-only negotiation, with no microphone input. */
  readonly outputOnly?: boolean
  /** Current direct Codex model. Phoenix Auto omits its synthetic id. */
  readonly model?: string
}

/** WebRTC answer returned after Codex app-server negotiated the realtime call. */
export interface VoiceConversationRealtimeStartReceipt {
  readonly accepted: boolean
  readonly threadId?: string
  readonly answerSdp?: string
  readonly voiceGender?: 'feminine' | 'masculine' | 'neutral'
  readonly reason?: 'disabled' | 'invalid' | 'codex-unavailable' | 'codex-login-required' | 'experimental-unavailable' | 'negotiation-failed'
  /** Bounded sanitized startup diagnostic when native Codex negotiation fails. */
  readonly detail?: string
}

/** Read aloud a Phoenix-authorized final answer over the active Codex V3 session. */
export interface VoiceConversationRealtimeSpeakRequest {
  /** Browser-owned call key; never the raw Codex thread id. */
  readonly key: string
  /** Completed result or stable conversational sentence authorized by Phoenix. */
  readonly text: string
}

/** Admission result for authorized native speech; acceptance does not prove audible playback. */
export interface VoiceConversationRealtimeSpeakReceipt {
  readonly accepted: boolean
  readonly reason?: 'disabled' | 'invalid' | 'no-session' | 'codex-unavailable'
}

/** Stop one native Codex realtime session addressed by its PHOENIX session key. */
export interface VoiceConversationRealtimeStopRequest {
  readonly key: string
}

/** Whether a native Codex realtime session was active and stopped. */
export interface VoiceConversationRealtimeStopReceipt {
  readonly stopped: boolean
}

/** Session-scoped, single-claim command for the foreground voice client. */
export type VoiceAgentRealtimeAction = 'open' | 'close' | 'speak' | 'authorize' | 'ui-inspect' | 'ui-compact' | 'ui-expand' | 'ui-highlight-sidebar' | 'ui-highlight-composer' | 'ui-highlight-details' | 'ui-clear-highlight' | 'ui-open-details' | 'ui-close-details' | 'ui-focus-chat' | 'ui-expand-panels'
/** One foreground-client action that can be claimed until its expiration. */
export interface VoiceAgentRealtimeCommand {
  readonly id: string
  readonly action: VoiceAgentRealtimeAction
  readonly gender: 'feminine' | 'masculine' | 'neutral'
  readonly expiresAt: number
  readonly text?: string
}
/** Queue or completion state of a foreground action, with an optional diagnostic. */
export interface VoiceAgentRealtimeResult {
  readonly state: 'queued' | 'claimed' | 'completed' | 'failed'
  readonly id?: string
  readonly reason?: string
  readonly provider?: string
}
/** Foreground client acknowledgment for the claimed command and its session. */
export interface VoiceAgentRealtimeCompletion {
  readonly key: string
  readonly id: string
  readonly accepted: boolean
  readonly reason?: string
  readonly provider?: string
}
