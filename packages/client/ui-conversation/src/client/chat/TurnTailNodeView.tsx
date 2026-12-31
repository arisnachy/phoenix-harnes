import { phoneAudio } from './phone-audio.ts'
import { memo, useEffect } from 'react'
import type { PropsRenderSlots } from '@phoenix-ai/dsh-client-ui-slots'
import type { ChatNodeViewProps, TurnTailOwnerProps } from '../contract/slots.ts'
import { MessageIconActions } from './MessageIconActions.tsx'
import { assistantText } from './turn-assistant.ts'
import { speakVoiceAssistantResponse } from '../voice.ts'
import css from './TurnTailNodeView.module.css'
import { turnStopNotice } from './turn-stop.ts'

type TurnTailNodeViewProps = ChatNodeViewProps<'turn-tail'>
  & PropsRenderSlots<'conversation.chat.turnTail' | 'conversation.chat.assistant-actions'>

/** Turn-local actions and feature tail over the Location index, independent of Assistant placement. */
export const TurnTailNodeView = memo(function TurnTailNodeView({
  node, openFile, forkAt, renderSlot, renderSlotChain, t, useSession, sessionId,
}: TurnTailNodeViewProps) {
  const data = node.data
  const onPhone = useSession(snapshot => phoneAudio(snapshot, data.turn))
  const hasLaterChatNode = useSession(snapshot =>
    snapshot.chat.locations.getTurn(data.turn).at(-1) !== node.key)
  const turn = node.location.kind === 'turn' || node.location.kind === 'step'
    ? node.location.turn
    : undefined
  const closing = data.closing
  const responseText = closing === null ? '' : assistantText(closing.blocks)
  useEffect(() => {
    // Only the actual completed Turn closes the harness action. Do not voice
    // stale intermediate prose when a tool result arrived after that message.
    if (onPhone || closing === null || responseText === ''
      || data.reason.kind !== 'completed' || data.branchUnavailable
      || (closing.finalNode.provenance?.provider === 'phoenix-host' && ['finix-initiative','local-file-wake','native-reminder'].includes(closing.finalNode.provenance.model))) return
    speakVoiceAssistantResponse(`${String(sessionId)}:assistant:${closing.turn}:${closing.step}`,
      responseText, closing.time, String(sessionId))
  }, [closing, data.branchUnavailable, data.reason.kind, node.key, onPhone, responseText, sessionId])
  if (turn === undefined) return null
  const owner: TurnTailOwnerProps = { turn, seq: closing?.finalNode.seq ?? data.seq, openFile }
  // Dedicated error and token-limit nodes already show the actual failure.
  const key = data.reason.kind === 'error' || data.reason.kind === 'max-tokens'
    ? undefined : turnStopNotice(data.reason, closing !== null, data.terminalVisual === true)
  const notice = key === undefined ? null : (
    <div className={css.notice} role="status" data-turn-stop={data.turn}>
      <span className={css.noticeDot} aria-hidden="true" />
      <span>{t(key)}</span>
    </div>
  )
  const featureTail = renderSlotChain('conversation.chat.turnTail', owner)
  const tail = <>{notice}{featureTail}</>
  if (closing === null) return notice === null && featureTail === null ? null : <div className={css.root}>{tail}</div>
  const runMs = turn.start === undefined || turn.end === undefined
    ? undefined
    : Math.max(0, turn.end.time - turn.start.time)
  // Interruption-frozen partials carry no messageId, so they address no
  // durable message and contribute no per-message actions.
  const messageId = closing.finalNode.messageId
  const assistantActions = messageId === undefined
    ? null
    : renderSlot('conversation.chat.assistant-actions', { messageId })
  return (
    <div className={css.root} data-turn-tail={data.turn} data-time-hover-root>
      {tail}
      <MessageIconActions
        text={responseText}
        time={closing.time}
        runMs={runMs}
        ttftMs={data.ttftMs}
        tokensPerSecond={data.tokensPerSecond}
        clock="end"
        speak
        onBranch={() => { forkAt(closing.finalNode.seq) }}
        branchUnavailable={data.branchUnavailable || hasLaterChatNode}
        className={css.actions}
        extraActions={assistantActions}
        t={t}
      />
    </div>
  )
})
