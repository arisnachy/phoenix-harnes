import type { TurnEndReason } from '@phoenix-ai/dsh-session'
import type {
  AssistantBlock, AssistantMessageNode, AssistantProvenanceView, ChatConversationViewNode, CommandNode,
  CompactionSummaryNode, ModelRetryNode, RunningToolCall, ToolCallBlock,
} from '@phoenix-ai/dsh-client-runtime/client'

/** One lightweight reaction rendered under a real KIRA Team message. */
export interface KiraTeamReactionChatData {
  readonly reactorId: string
  readonly reactorName: string
  readonly reaction: 'ack' | 'agree' | 'insight' | 'blocked' | 'done'
}

/** Durable KIRA Team message projected into the ordinary Phoenix chat stream. */
export interface KiraTeamMessageChatData {
  readonly pendingDelivery?: boolean
  readonly avatar?: string
  readonly role?: string
  readonly missionId?: string
  readonly senderKind?: 'user' | 'kira' | 'agent'
  readonly replyTo?: string
  readonly replyQuote?: string
  readonly messageId: string
  readonly senderId: string
  readonly senderName: string
  readonly targetId: string
  readonly targetName?: string
  readonly purpose?: 'assignment' | 'question' | 'blocker' | 'result' | 'review' | 'decision' | 'update'
  readonly content: readonly unknown[]
  readonly time: number
  readonly seq: number
  readonly reactions: readonly KiraTeamReactionChatData[]
}

/** Merge-extensible payload registry keyed by final Chat renderer kind. */
export interface ChatNodeDataMap {
  /** Real peer-to-peer KIRA Team collaboration, never synthetic role-play. */
  'kira-team-message': KiraTeamMessageChatData
}

/** Renderer kinds contributed by the currently installed Chat business modules. */
export type ChatNodeKind = Extract<keyof ChatNodeDataMap, string>

/** Final Chat Node narrowed to one registered renderer kind and payload. */
export type ChatNode<Kind extends ChatNodeKind = ChatNodeKind> = {
  [RegisteredKind in Kind]: ChatConversationViewNode & {
    readonly kind: RegisteredKind
    readonly data: ChatNodeDataMap[RegisteredKind]
  }
}[Kind]

/** Final Assistant row payload shared by streaming and settled states. */
export interface AssistantChatData {
  readonly status: 'running' | 'settled' | 'interrupted'
  readonly turn: number
  readonly step: number
  readonly blocks: readonly AssistantBlock[]
  /** Timestamp of actual reasoning activity; never includes private text. */
  readonly reasoningActivityAt?: number
  readonly publicReasoningSummary?: { readonly title: string; readonly paragraph: string; readonly receivedAt?: number }
  /** True for the last validated public update from a previous reasoning block. */
  readonly publicReasoningSummaryPrevious?: boolean
  readonly time: number
  readonly usage?: unknown
  /** Actual model source of this output; absent when no durable model source exists. */
  readonly provenance?: AssistantProvenanceView
  readonly finalNode?: AssistantMessageNode
}

/** Settled or interrupted Assistant payload with its durable presentation node. */
export type FinalAssistantChatData = AssistantChatData & {
  readonly finalNode: AssistantMessageNode
}

/** Root Tool row payload; the root lifecycle owns all recursive subcalls. */
export interface ToolChatData {
  readonly root: ToolCallBlock
}

/** One manual command and its correlated compaction transaction. */
export interface ManualCompactionChatData {
  readonly command: CommandNode
  readonly compaction: CompactionSummaryNode | null
}

/** One durable retry chain rendered as a single row. */
export interface RetryChatData {
  readonly attempts: readonly ModelRetryNode[]
  readonly current: ModelRetryNode
}

/** Turn-local footer row that owns actions and optional feature contributions. */
export interface TurnTailChatData {
  /** Durable terminal cause; a turn ending is not proof of mission completion. */
  readonly reason: TurnEndReason
  readonly turn: number
  readonly seq: number
  readonly time: number
  /** Last finalized content-bearing Assistant in this Turn. */
  readonly closing: FinalAssistantChatData | null
  /** Settled self-contained visual output deliberately ending this turn without prose. */
  readonly terminalVisual?: boolean
  /** Whether non-rendered later evidence makes the closing seq non-tail. */
  readonly branchUnavailable: boolean
  readonly ttftMs?: number
  readonly tokensPerSecond?: number
}

/**
 * Test whether a Tool root has settled.
 * @param block - Tool root lifecycle value.
 * @returns whether the root carries its final result.
 */
export function isSettledTool(block: ToolCallBlock): block is Extract<ToolCallBlock, { kind: 'tool-result' }> {
  return 'kind' in block
}

/**
 * Test whether a Tool root is still running.
 * @param block - Tool root lifecycle value.
 * @returns whether the root lacks a final result.
 */
export function isRunningTool(block: ToolCallBlock): block is RunningToolCall {
  return !isSettledTool(block)
}
