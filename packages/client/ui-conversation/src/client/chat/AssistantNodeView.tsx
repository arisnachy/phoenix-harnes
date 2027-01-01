import { phoneAudio } from './phone-audio.ts'
import { memo, useCallback, useEffect, useMemo } from 'react'
import type { ChatNodeViewProps, TurnTailOwnerProps } from '../contract/slots.ts'
import { AssistantMarkdown } from './AssistantMarkdown.tsx'
import { FinixSummaryDisclosure } from './FinixSummaryDisclosure.tsx'
import { splitGenerativeUiText } from './GenerativeUi.tsx'
import { isRecentSheetSubmission } from './active-sheet-context.ts'
import { assistantText } from './turn-assistant.ts'
import { cancelVoiceAssistantSentenceStream, streamVoiceAssistantResponse } from '../voice.ts'

/** Streaming, settled, and interrupted Assistant states share one keyed renderer instance. */
export const AssistantNodeView = memo(function AssistantNodeView({
  node, useSession, useTurnData, cwd, openFile, renderMessageImages, fileMentions, workspaceFileMentions, inputActions, sessionId, t,
}: ChatNodeViewProps<'assistant-step'>) {
  const data = node.data
  const onPhone = useSession(snapshot => phoneAudio(snapshot, data.turn))
  const onUiAction = useCallback((prompt: string, mode: 'draft' | 'submit') => {
    // Never let a model-authored UI bypass the existing composer, admission,
    // queue and permissions. Only a human click can reach this callback.
    inputActions.setDraft(prompt)
    if (mode === 'submit') inputActions.submit()
  }, [inputActions])
  const responseText = useMemo(() => assistantText(data.blocks), [data.blocks])
  // Voice must never read declarative machine payloads aloud.
  const spokenText = useMemo(() => splitGenerativeUiText(
    responseText, { streaming: data.status === 'running' },
  ).map(segment => segment.kind === 'ui'
    ? ('title' in segment.block.props ? segment.block.props.title
      : 'label' in segment.block.props ? segment.block.props.label : 'Interfaz interactiva')
    : segment.kind === 'notice' && segment.localeKey !== undefined ? t(segment.localeKey) : segment.text).join('\n').trim(), [responseText, data.status, t])
  // Contextual/tool-bearing assistant steps wait for the owning harness turn
  // to close. A durable conversational tail may stream through native Codex.
  const turn = node.location.kind === 'turn' || node.location.kind === 'step'
    ? node.location.turn
    : undefined
  const tail = useTurnData('turn-tail')
  const owner = useMemo<TurnTailOwnerProps | undefined>(() => {
    if (turn?.status !== 'closed' || data.finalNode === undefined) return undefined
    if (tail?.closing?.finalNode.seq !== data.finalNode.seq) return undefined
    return { turn, seq: data.finalNode.seq, openFile }
  }, [data.finalNode, openFile, tail, turn])
  // Voice follows the same final assistant output shown in this chat.
  // In-progress conversational tails are not authoritative: an early "sigo
  // en ello" becomes stale when tools finish during the same harness turn.
  // Only the final node of a CLOSED owning turn may speak via Codex Live.
  const messageKey = `${String(sessionId)}:assistant:${data.turn}:${data.step}`
  // Retry/rewrite folds may remove the AssistantNode before a replacement is
  // projected. Unmount cleanup is the last client-owned cancellation boundary.
  useEffect(() => () => {
    cancelVoiceAssistantSentenceStream(messageKey, true)
  }, [messageKey])
  useEffect(() => {
    if (onPhone || data.status === 'interrupted' || (owner !== undefined && spokenText === '')) {
      cancelVoiceAssistantSentenceStream(messageKey)
      return
    }
    // Neither partial prose nor an earlier settled step can represent the
    // outcome of a running tool. Wait until the actual final chat reply exists.
    if (owner === undefined || data.status === 'running' || spokenText === '') return
    streamVoiceAssistantResponse(messageKey, spokenText, data.time, true, true, false, String(sessionId))
  }, [data.status, data.time, messageKey, onPhone, owner, sessionId, spokenText])
  const mentions = useMemo(
    () => owner === undefined
      ? workspaceFileMentions?.({ cwd, openFile })
      : fileMentions(owner) ?? workspaceFileMentions?.({ cwd, openFile }),
    [cwd, fileMentions, openFile, owner, workspaceFileMentions],
  )
  // Persist the separately generated public section after settlement, not raw
  // reasoning blocks or the technical phase-closed marker. During streaming
  // the turn-level status owns this same information, avoiding duplication.
  const publicSummary = data.status === 'running' ? undefined : data.publicReasoningSummary
  return (
    <>
      {publicSummary !== undefined && <FinixSummaryDisclosure section={publicSummary} defaultOpen />}
      <AssistantMarkdown
        blocks={data.blocks}
        streaming={data.status === 'running'}
        interrupted={data.status === 'interrupted'}
        renderMessageImages={renderMessageImages}
        mentions={mentions}
        onUiAction={onUiAction}
        conversationId={String(sessionId)}
        allowArtifactAuto={owner!==undefined&&data.status==='settled'}
        allowArtifactOpen={data.status!=='interrupted'&&(turn?.status==='open'||isRecentSheetSubmission(String(sessionId),data.time))}
        t={t}
      />
    </>
  )
})
