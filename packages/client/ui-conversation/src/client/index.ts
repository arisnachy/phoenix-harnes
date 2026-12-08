/**
 * Browser conversation plugin. `contract/` is the shared type boundary
 * between the independently implemented skeleton and chat domains; `apply.ts`
 * owns their slot assembly.
 */
export type {} from './conversation-nodes/assistant.ts'
export type {} from './conversation-nodes/command.ts'
export type {} from './conversation-nodes/compaction.ts'
export type {} from './conversation-nodes/fallback.ts'
export type {} from './conversation-nodes/hardness-artifact.ts'
export type {} from './conversation-nodes/message.ts'
export type {} from './conversation-nodes/kira-team-message.ts'
export type {} from './conversation-nodes/retry.ts'
export type {} from './conversation-nodes/tool.ts'
export type {} from './conversation-nodes/turn-error.ts'
export type {} from './conversation-nodes/turn-max-tokens.ts'
export type {} from './conversation-nodes/turn-tail.ts'

export { apply, inject } from './apply.ts'
export { ConversationController } from './service.ts'
export type { IConversation } from './service.ts'
export type { DraftAttachmentId } from './input/contract.ts'
export type { HardnessArtifactChatData, HardnessArtifactValue } from './conversation-nodes/hardness-artifact.ts'
export { Scene3DView, parseScene3D } from './chat/Scene3DView.tsx'
export { exportSceneGLTF, exportSceneGLB, importSceneGLTF } from './chat/scene3d-formats.ts'
export type { Scene3D, Scene3DNode, Scene3DMaterial } from './chat/Scene3DView.tsx'

export type {
  CallId, ChatStoreState, SelectionTarget, ViewTab,
} from './contract/views.ts'
export type { ConversationKey } from './locales.ts'
export type {
  AssistantChatData, ChatNode, ChatNodeDataMap, ChatNodeKind, KiraTeamMessageChatData, KiraTeamReactionChatData, ManualCompactionChatData,
  RetryChatData, ToolChatData, TurnTailChatData,
} from './contract/chat-nodes.ts'
export type {
  ChatFileMentions, ChatNodeOwnerProps, ChatNodeViewProps,
  ChatStore, ChatViewInjected, ChatViewSlotProps, CommandRowOwnerProps, CommandRowProps, ComposerBarInjected,
  ComposerAttachment, ComposerAttachmentsOwnerProps, ComposerAttachmentsProps, ComposerCaptureProps,
  ComposerChainProps, ConversationInjected,
  ConversationHeaderLineageOwnerProps, ConversationSessionHeaderInjected, ConversationSessionInjected,
  ConversationSlotProps, ConvViewOwnerProps,
  ConvViewProps, DetailsInjected, DetailsSlotProps, DetailsToolOwnerProps, EmptyWorkspaceOwnerProps, HeroBrandMarkOwnerProps,
  MessageImagesOwnerProps, MessageImagesProps, RenderMessageImages, TurnTailOwnerProps, UseChatNodeTurnData,
} from './contract/slots.ts'
// Export discipline: packages/client/AGENTS.md.

declare module '@phoenix-ai/cordis' {
  interface Events {
    /**
     * Let a team plugin handle an explicitly addressed composer message before ordinary submission.
     * @mode bail
     * @param request - Target session, submitted text, attachment presence and cancellation signal.
     * @returns A handled submission outcome, or undefined to continue ordinary routing.
     */
    'conversation/addressed-submit'(request: { sessionId: import('@phoenix-ai/dsh-client-runtime/client').SessionId; text: string; hasImages: boolean; signal: AbortSignal }): Promise<import('@phoenix-ai/dsh-client-ui-input-trigger/client').SubmitOutcome | undefined> | undefined
  }
  interface Context {
    /** The outward face only; the concrete service stays inside this plugin. */
    conversation: import('./service.ts').IConversation
  }
}
