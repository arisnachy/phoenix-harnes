// ChatView: the default conversation view — one stable keyed parent list over
// final business Nodes, plus paging, pending steering and bottom-follow.
// Technical/context/tool rows are compacted by ToolActivityFlow before each
// business node dispatches through 'conversation.chat.node'. A Host open-path
// refusal from the injected opener is an in-page dialog here.
//
// Scroll: when nested under `[data-conversation-scroll]` (active conversation
// column), that host is the scrollport and this view is flow content; when
// mounted alone (unit tests), `.scroll` owns overflow. Bottom-follow and
// prepend anchoring always target the resolved scrollport.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  ConversationSnapshot, ConversationTimelineSnapshot, UserMessageNode,
} from '@phoenix-ai/dsh-client-runtime/client'
import { Button, IconChevronDownOutline14, Modal } from '@phoenix-ai/dsh-client-ui-primitives'
import type { ChatViewSlotProps, RenderMessageImages } from '../contract/slots.ts'
import { PendingSteeringBubble } from './MessageItem.tsx'
import { matchesSubmittedUserText } from './team-recipient.ts'
import { watchQuietTurn } from './watch-quiet-turn.ts'
import { turnProgress } from './turn-progress.ts'
import type { AssistantChatData } from '../contract/chat-nodes.ts'
import { ToolActivityFlow } from './ToolActivityFlow.tsx'
import { LiveDeliveryViewer } from './LiveDeliveryViewer.tsx'
import type { HardnessArtifactChatData } from '../conversation-nodes/hardness-artifact.ts'
import { LivingMascot } from './LivingMascot.tsx'
import css from './ChatView.module.css'

/** Read only the current open assistant step; ended turns cannot revive progress. */
function latestRunningAssistant(snapshot: ConversationSnapshot): AssistantChatData | undefined {
  const turn = snapshot.chat.timeline.turnOrder.at(-1)
  if (turn === undefined || snapshot.chat.timeline.turns.get(turn)?.status !== 'open') return undefined
  const keys = snapshot.chat.locations.getTurn(turn)
  for (let i = keys.length - 1; i >= 0; i--) {
    const key = keys[i]
    if (key === undefined) continue
    const node = snapshot.chat.nodes.get(key)
    if (node?.kind !== 'assistant-step') continue
    const data = node.data as AssistantChatData
    return data.status === 'running' ? data : undefined
  }
  return undefined
}
/** A summary-only step is deliberately hidden from message order, but its
 * public activity must still be available from the current open turn. */
function latestOpenPublicSummary(snapshot: ConversationSnapshot): AssistantChatData['publicReasoningSummary'] {
  const turnId = snapshot.chat.timeline.turnOrder.at(-1)
  const turn = turnId === undefined ? undefined : snapshot.chat.timeline.turns.get(turnId)
  if (turn?.status !== 'open') return undefined
  let latest: AssistantChatData['publicReasoningSummary']
  const consider = (data: AssistantChatData | undefined) => {
    const candidate = data?.publicReasoningSummary
    if (candidate !== undefined && (latest === undefined || (candidate.receivedAt ?? 0) >= (latest.receivedAt ?? 0))) latest = candidate
  }
  // Step data includes summary-only nodes that must not show a blank chat row.
  for (const step of turn.steps) consider(step.data.get('assistant-step'))
  // Also support existing visible/partially reconstructed steps.
  for (const key of snapshot.chat.locations.getTurn(turn.turn)) {
    const entry = snapshot.chat.nodes.get(key)
    if (entry?.kind === 'assistant-step') consider(entry.data as AssistantChatData)
  }
  return latest
}
const FOLLOW_THRESHOLD = 24

/** Active column host when present; otherwise the view-local scroller. */
function scrollerOf(from: HTMLElement): HTMLElement {
  const outer=from.closest<HTMLElement>('[data-conversation-scroll]')
  if(outer?.querySelector(':scope > [data-live-studio-host] > [data-live-studio], :scope > [data-live-studio-host] > [data-space-with-chat="true"]'))return from
  return outer ?? from
}

interface PagingAnchor {
  /** Stable node/call identity, independent of boundary-spanning group keys. */
  key: string
  /** Row top relative to the scrollport after the latest user scroll. */
  top: number
}

/** Find an already-rendered settled row without interpolating a selector. */
function anchorElement(list: HTMLElement, key: string): HTMLElement | null {
  for (const row of list.querySelectorAll<HTMLElement>('[data-chat-anchor-key]')) {
    if (row.dataset.chatAnchorKey === key) return row
  }
  return null
}

/** Row position in scrollport coordinates (viewport-independent). */
function flowTop(row: HTMLElement, scrollport: HTMLElement): number {
  return row.getBoundingClientRect().top - scrollport.getBoundingClientRect().top
}

/** Select a visible stable node/call identity, falling back only when layout
 * has not exposed a visible box yet. */
function pagingAnchor(list: HTMLElement, scrollport: HTMLElement): HTMLElement | null {
  const viewport = scrollport.getBoundingClientRect()
  const composer = scrollport.querySelector<HTMLElement>('[data-composer-seat]')
  const visibleBottom = composer?.getBoundingClientRect().top ?? viewport.bottom
  // Scroll events are hot: hit-test a few points through the stretched flow
  // rows before considering the full mounted set. The fallback keeps jsdom
  // and pre-layout states deterministic; a virtualizer naturally bounds it.
  if (typeof document.elementsFromPoint === 'function' && visibleBottom > viewport.top) {
    const content = list.getBoundingClientRect()
    const left = Math.max(viewport.left, content.left)
    const right = Math.min(viewport.right, content.right)
    const x = left + Math.max(0, right - left) / 2
    const height = visibleBottom - viewport.top
    const points = [1, Math.min(32, height / 3), height / 2, Math.max(1, height - 1)]
    for (const offset of points) {
      for (const element of document.elementsFromPoint(x, viewport.top + offset)) {
        const row = element instanceof HTMLElement
          ? element.closest<HTMLElement>('[data-chat-anchor-key]')
          : null
        if (row !== null && list.contains(row)) return row
      }
    }
  }
  const rows = [...list.querySelectorAll<HTMLElement>('[data-chat-anchor-key]')]
  const visibleRows = rows.filter((row) => {
    const rect = row.getBoundingClientRect()
    return rect.bottom > viewport.top && rect.top < visibleBottom
  })
  return visibleRows[0] ?? rows[0] ?? null
}

type ChatScrollPosition = NonNullable<ReturnType<ChatViewSlotProps['chatScroll']['read']>>

/** Capture a reflow-resistant reader position from the current rendered window. */
function scrollPosition(list: HTMLElement, scrollport: HTMLElement): ChatScrollPosition | null {
  const row = pagingAnchor(list, scrollport)
  const anchorKey = row?.dataset.chatAnchorKey
  if (row === null || anchorKey === undefined) return null
  return {
    anchorKey,
    anchorTop: flowTop(row, scrollport),
    scrollTop: scrollport.scrollTop,
  }
}

/** Host/OS refusal text for the file-open dialog; empty throws keep a locale fallback. */
function openFailureMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : String(error)
  return message === '' ? fallback : message
}

/** ProducedFiles opens the session workspace as `.`. */
function isFolderOpenPath(path: string): boolean {
  return path === '.'
}

function runningTurnStartTime(timeline: ConversationTimelineSnapshot): number | null {
  let latest: number | null = null
  for (const turn of timeline.turns.values()) {
    if (turn.status === 'open' && turn.start !== undefined) latest = turn.start.time
  }
  return latest
}

/** Plain-text projection used only to disambiguate Host/browser clock jitter during optimistic handoff. */
function userMessageText(node: UserMessageNode): string {
  return node.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
}

/**
 * The chat view slot entry: pure component over the composed props; each
 * ordered business Node crosses the keyed renderer seat.
 */
export function ChatView({
  useSession, useSessions, useInput, useStore, renderSlot, sessionId, openFile,
  refreshTurnStatus, stopDesktopTurn, loadOlder, loadImage, inspectCall, chatScroll, forkAt,
  fileMentions, workspaceFileMentions, openCanvas, runArtifact, inputActions, t,
}: ChatViewSlotProps) {
  const order = useSession(s => s.chat.order)
  const nodeStore = useSession(s => s.chat.nodes)
  // Reasoning already owns a visible key. Its first public text must mount
  // the keyed seat even when neither the order nor the mutable store changes.
  // Subsequent deltas go directly to ChatNodeSeat.
  const liveProseKey = useSession((s) => {
    const partial = s.chat.legacy.partial
    return partial?.blocks.some(block => block.kind === 'text' && block.text.trim() !== '')
      ? String(partial.turn) + '/' + String(partial.step) : null
  })
  const localPublicSummary = useSession(s => latestOpenPublicSummary(s) ?? null)
  // Subscribe only to the event timestamp, not the private reasoning content.
  const reasoningActivityAt = useSession(s => latestRunningAssistant(s)?.reasoningActivityAt ?? null)
  const timeline = useSession(s => s.chat.timeline)
  const inbox = useSession(s => s.queue)
  const pendingSubmit = useInput(s => s.pendingSubmit)
  const inputPhase = useInput(s => s.phase)
  // Workspace root off the session list row: path summaries display relative to it.
  const cwd = useSessions(s => s.byId[sessionId]?.cwd)
  const running = useSession(s => s.running)
  const openState = useSession(s => s.openState)
  const openError = useSession(s => s.openError)
  const hasMore = useSession(s => s.hasMore)
  const loadingOlder = useSession(s => s.loadingOlder)
  const selectedCallId = useStore(s => s.selection?.callId)
  const [fileOpenError, setFileOpenError] = useState<{ path: string; message: string } | null>(null)
  const [fileOpenBusy, setFileOpenBusy] = useState(false)
  const [completionPulse, setCompletionPulse] = useState(false)
  const previousRunning = useRef(running)
  // Close/retry must ignore a settlement that started before the latest
  // gesture; otherwise a cancelled in-flight refusal reopens the dialog.
  const fileOpenRequest = useRef(0)

  const requestOpenFile = useCallback((path: string) => {
    const id = ++fileOpenRequest.current
    setFileOpenBusy(true)
    void openFile(path).then(
      () => {
        if (id !== fileOpenRequest.current) return
        setFileOpenError(null)
        setFileOpenBusy(false)
      },
      (error: unknown) => {
        if (id !== fileOpenRequest.current) return
        setFileOpenError({
          path,
          message: openFailureMessage(
            error,
            t(isFolderOpenPath(path) ? 'fileOpen.folderUnknown' : 'fileOpen.unknown'),
          ),
        })
        setFileOpenBusy(false)
      },
    )
  }, [openFile, t])

  const closeFileOpenError = useCallback(() => {
    fileOpenRequest.current += 1
    setFileOpenError(null)
    setFileOpenBusy(false)
  }, [])

  const transientSteering = useMemo(
    () => inbox.filter(item => item.placement === 'steering'),
    [inbox],
  )
  const renderMessageImages = useCallback<RenderMessageImages>(
    owner => renderSlot('conversation.message.images', { ...owner, loadImage }),
    [loadImage, renderSlot],
  )
  const runningTurnStart = useMemo(() => runningTurnStartTime(timeline), [timeline])
  const chatNodes = useMemo(
    () => order.flatMap((key) => {
      const node = nodeStore.get(key)
      return node === undefined ? [] : [node]
    }),
    [nodeStore, order, liveProseKey, localPublicSummary, reasoningActivityAt],
  )
  // Freeze the durable flow position that existed when this local submission
  // appeared. Later assistant/tool nodes must render after the user's bubble,
  // not above it while Host steering admission is still settling.
  const pendingSubmitAnchor = useRef<{ startedAt: number; afterNodeKey: string | null } | null>(null)
  if (pendingSubmit === undefined) {
    pendingSubmitAnchor.current = null
  } else if (pendingSubmitAnchor.current?.startedAt !== pendingSubmit.startedAt) {
    pendingSubmitAnchor.current = {
      startedAt: pendingSubmit.startedAt,
      afterNodeKey: order.at(-1) ?? null,
    }
  }
  // Session events and the transient queue arrive on independent streams.
  // A claimed steer can briefly be projected as either a durable steering node
  // or an ordinary durable user node before the queue mirror retires. Suppress
  // only by the stable MessageId carried by both durable forms — never by text,
  // because repeated human text is legitimate.
  const durableUserMessageIds = useMemo(() => new Set(
    chatNodes.flatMap((node) => {
      if (node.kind !== 'user' && node.kind !== 'steering') return []
      const messageId = (node.data as { messageId?: unknown }).messageId
      return messageId === undefined ? [] : [String(messageId)]
    }),
  ), [chatNodes])
  const pendingSteering = useMemo(
    () => transientSteering.filter(item => !durableUserMessageIds.has(String(item.messageId))),
    [durableUserMessageIds, transientSteering],
  )
  const progress = useMemo(() => {
    const state = turnProgress(timeline, chatNodes)
    if (state === null || localPublicSummary === null) return state
    if (state.publicReasoningSummary !== undefined
      && (state.publicReasoningSummary.receivedAt ?? 0) >= (localPublicSummary.receivedAt ?? 0)) return state
    return { ...state, publicReasoningSummary: localPublicSummary, summaryIsLast: true as const }
  }, [chatNodes, timeline, localPublicSummary])
  // Keep the local submission until either durable user OR durable steering
  // owns it. Steering and transcript streams can arrive in either order.
  const pendingSubmitDurable = useMemo(() => {
    if (pendingSubmit === undefined) return false
    const floor = pendingSubmit.startedAt - 1_000
    const expectedText = pendingSubmit.modelText ?? pendingSubmit.text
    return chatNodes.some((node) => {
      if (node.kind !== 'user' && node.kind !== 'steering') return false
      const message = node.data as UserMessageNode
      const received=userMessageText(message)
      return message.time >= floor && matchesSubmittedUserText(received, expectedText)
    })
  }, [chatNodes, pendingSubmit])
  // Host steering acknowledgement is a transport mirror of the same local
  // gesture, not a second visual message. Keep the optimistic bubble as the
  // single owner so its chronological anchor cannot jump to the transcript tail.
  const pendingSubmitSteeringId = useMemo(() => {
    if (pendingSubmit === undefined) return undefined
    const expected = new Set(
      [pendingSubmit.text, pendingSubmit.modelText]
        .filter((value): value is string => value !== undefined && value !== ''),
    )
    for (let index = pendingSteering.length - 1; index >= 0; index -= 1) {
      const item = pendingSteering[index]
      if (item === undefined) continue
      const text = item.content
        .flatMap(block => block.type === 'text' ? [block.text] : [])
        .join('')
      if ([...expected].some(value => matchesSubmittedUserText(text, value))) return item.id
    }
    return undefined
  }, [pendingSteering, pendingSubmit])
  const visiblePendingSteering = useMemo(
    () => pendingSubmitSteeringId === undefined
      ? pendingSteering
      : pendingSteering.filter(item => item.id !== pendingSubmitSteeringId),
    [pendingSteering, pendingSubmitSteeringId],
  )
  const optimisticSubmit = useMemo(() => {
    if (pendingSubmit === undefined || pendingSubmitDurable || pendingSubmit.text === '') return undefined
    const anchor = pendingSubmitAnchor.current
    return {
      startedAt: pendingSubmit.startedAt,
      text: pendingSubmit.text,
      afterNodeKey: anchor?.startedAt === pendingSubmit.startedAt ? anchor.afterNodeKey : null,
    }
  }, [pendingSubmit, pendingSubmitDurable])
  // A stale pendingSubmit must never resurrect "preparing" after the durable
  // transcript has already taken ownership of the send.
  const visiblePendingSubmit = pendingSubmit !== undefined && !pendingSubmitDurable
    ? pendingSubmit
    : undefined
  // Enter is a local UX boundary: show PHOENIX as preparing in the same render
  // as the optimistic bubble instead of waiting for Host admission/running
  // propagation. Authoritative turn progress replaces this placeholder as soon
  // as the session stream exposes it.
  //
  // The timeline projection may lag one event behind Session.running when a
  // turn settles. Never let that stale open-turn projection keep the PHOENIX
  // activity animation alive after the runtime has declared the turn finished.
  // The optimistic submit remains independent so the immediate post-Enter
  // feedback still appears before running flips true.
  // Quiet turns may have missed a terminal event. Refresh the authoritative
  // running bit, never replay a tool or cancel a slow render.
  const refreshRef = useRef(refreshTurnStatus)
  useEffect(() => { refreshRef.current = refreshTurnStatus }, [refreshTurnStatus])
  useEffect(() => {
    if (!running || !refreshRef.current) return
    return watchQuietTurn(() => refreshRef.current?.() ?? Promise.resolve())
  }, [running, sessionId, timeline, order, liveProseKey])
  const activeProgress = running ? progress : null
  const admissionInFlight = inputPhase === 'adjudicating' || inputPhase === 'submitting'
  // Keep the optimistic user bubble until the durable transcript takes over,
  // but do not let that receipt impersonate model activity after Host
  // admission has already settled. This is the race that left "preparing"
  // spinning after a completed/closed task.
  const admissionProgress = admissionInFlight && visiblePendingSubmit !== undefined
    ? {
      phase: 'preparing' as const,
      activity: 'preparing' as const,
      startedAt: visiblePendingSubmit.startedAt,
    }
    : null
  const lifecycle = activeProgress ?? admissionProgress
  const operations = useMemo(() => {
    let count = 0
    for (let i = chatNodes.length - 1; i >= 0; i--) {
      if (chatNodes[i]?.kind === 'user') break
      if (chatNodes[i]?.kind === 'tool-call') count++
    }
    return count
  }, [chatNodes])
  const visibleProgress = lifecycle && operations && activeProgress
    ? { ...lifecycle, operations } : lifecycle
  // Session.running can remain true while Host-side settlement, logging, or
  // verification finishes after user-visible assistant output has arrived.
  // Render status only for an observable activity, never from running alone,
  // and never from a stale open-turn projection after running becomes false.
  const visibleTurnStatus = visibleProgress === null
    ? undefined
    : {
      startTime: activeProgress?.startedAt
        ?? (running ? runningTurnStart : null)
        ?? visiblePendingSubmit?.startedAt
        ?? null,
      progress: visibleProgress,
      // A lost Host admission settlement must not leave an eternal animation.
      // Real runtime activity is authoritative and never expires here.
      expiresAfterMs: activeProgress === null ? 30_000 : null,
    }

  useEffect(() => {
    const finished = previousRunning.current && !running
    previousRunning.current = running
    if (!finished) {
      if (running) setCompletionPulse(false)
      return
    }
    setCompletionPulse(true)
    const id = setTimeout(() => { setCompletionPulse(false) }, 1600)
    return () => { clearTimeout(id) }
  }, [running])

  const listRef = useRef<HTMLDivElement | null>(null)
  const columnRef = useRef<HTMLDivElement | null>(null)
  const atBottomRef = useRef(true)
  const [atBottom, setAtBottom] = useState(true)
  /** Last position delivered or written on the main thread. */
  const observedTopRef = useRef(0)
  /** Paging anchor: semantic row/position at click, updated by reader scrolls
   * while the request is pending and restored after the prepend lands. */
  const anchorRef = useRef<PagingAnchor | null>(null)
  const firstSeqRef = useRef<number | null>(null)
  const openedRef = useRef(false)
  const lastKeyRef = useRef<string | null>(null)
  const lastSteeringIdRef = useRef<string | null>(null)
  /** Flow tip signature — follow-scroll only when this moves, never on a
   *  scroll-driven at-bottom chrome re-render (which would snap inertial
   *  scrolls the rest of the way to the floor). */
  const followSigRef = useRef<string | null>(null)
  /** Only a new local composer submit may repin a reader viewing older turns. */
  const lastLocalSubmitRef = useRef<number | null>(null)
  /** Debounce the gap before Session.loadingOlder changes. */
  const olderRequestRef = useRef(false)
  const olderBusySeenRef = useRef(false)
  const olderRequestedHeadRef = useRef<number | null>(null)

  const firstKey = order[0]
  const firstSeq = firstKey === undefined ? null : nodeStore.get(firstKey)?.anchorSeq ?? null
  const lastKey = order.at(-1) ?? null
  const lastSteeringId = visiblePendingSteering[visiblePendingSteering.length - 1]?.id ?? null
  // Prepending historical rows changes firstSeq/order.length, not the flow tip.
  const followSig = `${openState}:${lastKey}:${running ? 1 : 0}:${optimisticSubmit?.startedAt ?? ''}:${lastSteeringId ?? ''}`

  const toBottom = (el: HTMLElement): void => {
    anchorRef.current = null
    el.scrollTop = el.scrollHeight
    observedTopRef.current = el.scrollTop
    atBottomRef.current = true
    setAtBottom(true)
    chatScroll.save(null)
  }

  useLayoutEffect(() => {
    const local = listRef.current
    /* v8 ignore next -- ref-null guard: React attaches the ref before layout effects run. */
    if (local === null) return
    const el = scrollerOf(local)
    // Open completed: jump to the bottom once — unless a scroll position
    // survives from a previous mount (view-tab switch away and back), which
    // is restored instead of snapping the reader back to the floor.
    if (openState === 'open' && !openedRef.current) {
      openedRef.current = true
      const saved = chatScroll.read()
      if (saved === null) {
        toBottom(el)
      } else {
        el.scrollTop = saved.scrollTop
        const row = anchorElement(local, saved.anchorKey)
        if (row !== null) el.scrollTop += flowTop(row, el) - saved.anchorTop
        observedTopRef.current = el.scrollTop
        const isAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_THRESHOLD + 1
        atBottomRef.current = isAtBottom
        setAtBottom(isAtBottom)
        const normalized = isAtBottom ? null : scrollPosition(local, el)
        if (isAtBottom) chatScroll.save(null)
        else if (normalized !== null) chatScroll.save(normalized)
      }
      firstSeqRef.current = firstSeq
      lastKeyRef.current = lastKey
      lastSteeringIdRef.current = lastSteeringId
      followSigRef.current = followSig
      return
    }
    // A prepend can happen while the reader is at an old row OR after they
    // explicitly returned to the bottom. Preserve whichever position they chose.
    if (firstSeq !== null && firstSeqRef.current !== null && firstSeq < firstSeqRef.current) {
      const anchor = anchorRef.current
      anchorRef.current = null
      if (anchor !== null) {
        const row = anchorElement(local, anchor.key)
        if (row !== null) el.scrollTop += flowTop(row, el) - anchor.top
      } else if (atBottomRef.current) {
        // A late page after "Ir al final" must keep the requested latest turn
        // visible; prepend-only updates still must not claim follow ownership.
        toBottom(el)
      }
      observedTopRef.current = el.scrollTop
      firstSeqRef.current = firstSeq
      lastKeyRef.current = lastKey
      lastSteeringIdRef.current = lastSteeringId
      followSigRef.current = followSig
      return
    }
    firstSeqRef.current = firstSeq
    // Incoming durable/remote nodes must not pull the reader away from history.
    // A genuinely new local submission is the only explicit repin gesture.
    const submittedAt = pendingSubmit?.startedAt ?? null
    const ownNewSubmission = submittedAt !== null && submittedAt !== lastLocalSubmitRef.current
    if (ownNewSubmission) lastLocalSubmitRef.current = submittedAt
    const tipMoved = followSigRef.current !== followSig
    lastKeyRef.current = lastKey
    lastSteeringIdRef.current = lastSteeringId
    followSigRef.current = followSig
    if (ownNewSubmission || (tipMoved && atBottomRef.current)) toBottom(el)
  })

  /** One anchored request path for the fallback button and upward scrolling. */
  const loadOlderAnchored = (): void => {
    if (openState !== 'open' || !hasMore || loadingOlder || olderRequestRef.current) return
    const local = listRef.current
    if (local === null) return
    const el = scrollerOf(local)
    const row = pagingAnchor(local, el)
    if (row?.dataset.chatAnchorKey !== undefined) {
      anchorRef.current = { key: row.dataset.chatAnchorKey, top: flowTop(row, el) }
    }
    olderRequestRef.current = true
    olderRequestedHeadRef.current = firstSeq
    loadOlder()
  }

  const requestOlderRef = useRef<(() => void) | null>(null)
  requestOlderRef.current = loadOlderAnchored
  const onScrollRef = useRef(() => {})
  onScrollRef.current = () => {
    const local = listRef.current
    /* v8 ignore next -- ref-null guard: the handler only fires while mounted. */
    if (local === null) return
    const el = scrollerOf(local)
    // Only reader input may make raw scroll geometry change follow ownership:
    // a delivered position that deviates from the observed-top ledger (every
    // programmatic write records itself there synchronously). This covers
    // wheel, touch, scrollbar, and keyboard alike without naming devices.
    // Browser shrink-clamps land exactly on the floor min and delayed
    // programmatic deliveries land on the ledger itself, so both preserve
    // the current ownership state.
    const floor = Math.max(0, el.scrollHeight - el.clientHeight)
    const previousTop = observedTopRef.current
    const movedByReader = Math.abs(el.scrollTop - Math.min(previousTop, floor)) > 0.5
    const isAtBottom = movedByReader
      ? floor - el.scrollTop <= FOLLOW_THRESHOLD + 1
      : atBottomRef.current
    if (!movedByReader && isAtBottom) {
      // Delayed programmatic events and browser clamps do not justify a jump.
      observedTopRef.current = el.scrollTop
      return
    }
    atBottomRef.current = isAtBottom
    setAtBottom(isAtBottom)
    const position = isAtBottom ? null : scrollPosition(local, el)
    if (isAtBottom) {
      anchorRef.current = null
    } else if (anchorRef.current !== null && position !== null) {
      anchorRef.current = { key: position.anchorKey, top: position.anchorTop }
    }
    // Continuous save (unmount happens after ref detach, so saving there is
    // too late); pinned-to-bottom clears so a remount keeps following.
    if (isAtBottom) chatScroll.save(null)
    else if (position !== null) chatScroll.save(position)
    observedTopRef.current = el.scrollTop
    // A page request follows only a genuine upward move into the loaded head.
    if (movedByReader && el.scrollTop < previousTop - 1
      && el.scrollTop <= 240) requestOlderRef.current?.()
  }

  const [studioScroll,setStudioScroll]=useState(false)
  useEffect(()=>{
    const local=listRef.current
    const host=local?.closest('[data-conversation-scroll]')?.querySelector('[data-live-studio-host]')
    if(!host||!local||typeof MutationObserver==='undefined')return
    const sync=()=>setStudioScroll(scrollerOf(local)===local)
    sync()
    const observer=new MutationObserver(sync)
    observer.observe(host,{ childList:true,subtree:true,attributes:true,attributeFilter:['data-space-with-chat','data-live-studio'] })
    return()=>observer.disconnect()
  },[])
  // Bind the scroll listener to the current resolved scrollport;
  // reader-input attribution rides the observed-top ledger, not per-device
  // input listeners.
  useEffect(() => {
    const local = listRef.current
    /* v8 ignore next -- ref-null guard: effect runs after the list node commits. */
    if (local === null) return
    const el = scrollerOf(local)
    const onScroll = (): void => { onScrollRef.current() }
    // When the short transcript already starts at 0, wheel-up cannot emit
    // a native scroll event. It should still request the previous page.
    const onWheel = (event: WheelEvent): void => {
      if (event.deltaY < 0 && el.scrollTop <= 240) requestOlderRef.current?.()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target
      if (target instanceof HTMLElement &&
        (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/u.test(target.tagName))) return
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) && el.scrollTop <= 240)
        requestOlderRef.current?.()
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', onWheel, { passive: true })
    el.addEventListener('keydown', onKeyDown)
    return () => {
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('keydown', onKeyDown)
    }
  }, [studioScroll])

  // The ref starts null and is assigned every render, so the placeholder
  // initializer a function initial value would need never exists.
  const followRef = useRef<(() => void) | null>(null)
  followRef.current = () => {
    const local = listRef.current
    if (local !== null && atBottomRef.current) {
      const el = scrollerOf(local)
      el.scrollTop = el.scrollHeight
      observedTopRef.current = el.scrollTop
      chatScroll.save(null)
    }
  }
  // Streaming, tool disclosures, and other flow changes resize the column;
  // the sticky composer resizes outside it. This observer owns ChatView's
  // dynamic-height follow decisions and writes only while the reader is pinned.
  useEffect(() => {
    const column = columnRef.current
    const local = listRef.current
    if (column === null || local === null || typeof ResizeObserver === 'undefined') return
    const composer = local.closest('[data-conversation-scroll]')?.querySelector<HTMLElement>('[data-composer-seat]') ?? null
    const observer = new ResizeObserver(() => { followRef.current?.() })
    observer.observe(column)
    if (composer !== null) observer.observe(composer)
    return () => { observer.disconnect() }
  }, [studioScroll])

  // Release the request latch after a new head lands, or once the backend
  // finishes an unsuccessful/empty request. No uncontrolled pagination loop.
  useEffect(() => {
    if (olderRequestRef.current && olderRequestedHeadRef.current !== firstSeq) {
      olderRequestRef.current = false
      olderRequestedHeadRef.current = null
    }
  }, [firstSeq])
  useEffect(() => {
    if (loadingOlder) {
      olderBusySeenRef.current = true
    } else {
      if (olderBusySeenRef.current) {
        olderRequestRef.current = false
        olderRequestedHeadRef.current = null
        olderBusySeenRef.current = false
      }
      anchorRef.current = null
    }
  }, [loadingOlder])

  return (
    <div className={css.root}>
      <div ref={listRef} className={css.scroll}>
        <div ref={columnRef} className={css.column} data-chat-flow="">
          {openState === 'loading' && <div className={css.hint} role="status">{t('chat.loadingHistory')}</div>}
          {openState === 'error' && openError !== null && (
            <div className={css.openError}>
              {t('chat.loadError', { message: openError.message, code: openError.code })}
            </div>
          )}
          {hasMore && (
            <div className={css.older}>
              <button type="button" disabled={loadingOlder} onClick={loadOlderAnchored}>
                {loadingOlder ? t('loading') : t('chat.loadOlder')}
              </button>
            </div>
          )}
          {openState === 'open' && <div className={css.mobileConnect}>
            <a href={'/phoenix-mobile?sessionId=' + encodeURIComponent(String(sessionId))} target="_blank" rel="noopener noreferrer">{t('chat.mobileConnect')}</a>
          </div>}
          <LiveDeliveryViewer key={sessionId} sessionId={sessionId} running={running} t={t} renderMessageImages={renderMessageImages}
            versions={chatNodes.flatMap(node => node.kind === 'hardness-artifact' ? [node.data as HardnessArtifactChatData] : [])}/>
          <ToolActivityFlow stopDesktopTurn={stopDesktopTurn}
            sessionId={sessionId}
            inputActions={inputActions}
            nodes={chatNodes}
            optimisticSubmit={optimisticSubmit}
            turnStatus={visibleTurnStatus}
            browserTurnOpen={running || admissionInFlight}
            useSession={useSession}
            selectedCallId={selectedCallId}
            cwd={cwd}
            openFile={requestOpenFile}
            inspectCall={inspectCall}
            forkAt={forkAt}
            renderMessageImages={renderMessageImages}
            loadImage={loadImage}
            fileMentions={fileMentions}
            workspaceFileMentions={workspaceFileMentions}
            {...openCanvas === undefined ? {} : { openCanvas }}
            {...runArtifact === undefined ? {} : { runArtifact }}
            renderSlot={renderSlot}
            t={t}
          />
          {/* No pending placeholders: questions (ui-user-questions) and approvals
              (ApprovalPanel) both take over the composer, so a flow card would
              double-render the same wait. */}
          {completionPulse && (
            <div className={css.livingCompletion} aria-hidden="true">
              <LivingMascot pose="settled" />
            </div>
          )}
          {visiblePendingSteering.map(item => (
            <PendingSteeringBubble
              key={item.id}
              content={item.content}
              renderMessageImages={renderMessageImages}
              t={t}
            />
          ))}
        </div>
        {!atBottom && (
          <div className={css.toBottomSlot}>
            <button
              type="button"
              className={css.toBottom}
              aria-label={t('chat.toBottom')}
              onClick={() => {
                const local = listRef.current
                /* v8 ignore next -- ref-null guard: the button only renders alongside the mounted list. */
                if (local !== null) toBottom(scrollerOf(local))
              }}
            >
              <IconChevronDownOutline14 />
            </button>
          </div>
        )}
      </div>
      {fileOpenError !== null && (
        <FileOpenErrorDialog
          path={fileOpenError.path}
          message={fileOpenError.message}
          busy={fileOpenBusy}
          onClose={closeFileOpenError}
          onRetry={() => { requestOpenFile(fileOpenError.path) }}
          t={t}
        />
      )}
    </div>
  )
}

/** In-page Host open-path refusal: the wire reason plus a retry of the same path. */
function FileOpenErrorDialog({
  path, message, busy, onClose, onRetry, t,
}: {
  path: string
  message: string
  busy: boolean
  onClose: () => void
  onRetry: () => void
  t: ChatViewSlotProps['t']
}) {
  return (
    <Modal
      open
      onClose={onClose}
      closeLabel={t('close')}
      title={t(isFolderOpenPath(path) ? 'fileOpen.folderTitle' : 'fileOpen.title')}
      description={message}
      footer={(
        <>
          <Button variant="outline" className={css.modalAction} onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" className={css.modalAction} disabled={busy} onClick={onRetry}>{t('retry')}</Button>
        </>
      )}
    />
  )
}
