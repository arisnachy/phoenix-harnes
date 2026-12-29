import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentProps } from 'react'
import type { FileAttachmentRef, ImageAttachmentRef } from '@phoenix-ai/dsh-attachment'
import type { ConversationLocation, ToolCallBlock } from '@phoenix-ai/dsh-client-runtime/client'
import { MarkdownText } from '@phoenix-ai/dsh-client-ui-primitives'
import type { MediaPreviewData } from '../conversation-nodes/media-preview.ts'
import type { AssistantChatData, ToolChatData } from '../contract/chat-nodes.ts'
import { isRunningTool, isSettledTool } from '../contract/chat-nodes.ts'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import { ChatNodeSeat } from './ChatNodeSeat.tsx'
import { PendingSteeringBubble } from './MessageItem.tsx'
import { formatRunDuration } from './message-chrome.ts'
import { ReasoningRow } from './ReasoningRow.tsx'
import { MiniBrowser, type SavedAccessNotice, type SecureLoginTarget, youtubeId } from './MiniBrowser.tsx'
import { DesktopLive } from './DesktopLive.tsx'
import { SecureAsk } from './SecureAsk.tsx'
import { GenerativeUi, type GenerativeUiBlock } from './GenerativeUi.tsx'
import { sportsCardsFromToolResult, unrenderedSportsCards } from './sports-tool-cards.ts'
import { healthiaCardsFromToolResult } from './healthia-tool-cards.ts'
import { oracleCardsFromToolResult } from './oracle-tool-cards.ts'
import { TradingDashboard } from './TradingDashboard.tsx'
import { TradingMarketChart } from './TradingMarketChart.tsx'
import { tradingDashboardFromToolResult, tradingMarketFromToolResult, type TradingDashboardSnapshot, type TradingMarketSelection } from './trading-tool-cards.ts'
import {
  isNativeVideoContinuation, isNativeVideoReceipt, isLocalMediaInspectionTool, nativeBrowserAction,
  toolActivity, type TurnActivity, type TurnProgress,
} from './turn-progress.ts'
import { LivingMascot, mascotPose, type FinixMediaPhase } from './LivingMascot.tsx'
import chatCss from './ChatView.module.css'
import css from './ToolActivityFlow.module.css'
import { videoPendingReview, videoRecovery, type VideoPendingReview, type VideoRecovery } from './video-recovery.ts'

type VideoShotPreview = { readonly shot: string; readonly status: 'candidate' | 'accepted' | 'rejected' }

export function GeneratedVideo({ attachment, load, preview, t }: {
  readonly attachment: FileAttachmentRef
  readonly load: (attachment: FileAttachmentRef) => Promise<string>
  readonly preview?: VideoShotPreview | undefined
  readonly t: ChatViewSlotProps['t']
}) {
  const [state, setState] = useState<{ url?: string; failed?: boolean }>({})
  useEffect(() => {
    let alive = true
    void load(attachment).then((url) => {
      if (alive) setState(url.startsWith('blob:') || url.startsWith('data:video/mp4;') ? { url } : { failed: true })
    }, () => { if (alive) setState({ failed: true }) })
    return () => { alive = false }
  }, [attachment, load])
  const title = preview ? t('video.card.shot').replace('{shot}',preview.shot) : t('video.card.video')
  const badge = preview?.status==='accepted'?'video.card.accepted':preview?.status==='rejected'?'video.card.rejected':'video.card.candidate'
  return <figure data-chat-flow-kind="generated-video" className={css.videoPreviewCard}>
    <figcaption className={css.videoPreviewHeader}>
      <span className={css.videoPreviewIcon}><VideoTimingGlyph kind="rendering" /></span>
      <span className={css.videoPreviewInfo}>
        <strong>{title}</strong>
        <span>{t('video.card.engine')}</span>
      </span>
      {preview && <span className={css.videoPreviewState} data-status={preview.status}>
        {preview.status==='accepted' && <VideoTimingGlyph kind="done" />}
        {t(badge)}
      </span>}
    </figcaption>
    {state.failed ? <p role="status" className={css.videoPreviewMessage}>{t('video.card.failed')}</p>
      : state.url === undefined ? <p role="status" className={css.videoPreviewMessage}>{t('video.card.loading')}</p>
        : <video aria-label={t('video.card.player')} controls playsInline preload="metadata" src={state.url}
          onError={() =>{  setState({ failed: true }) }} style={{ width: '100%', borderRadius: 12 }} />}
  </figure>
}

/** Play the exact session-authorized WAV, using the browser's native controls. */
export function GeneratedAudio({ attachment, load, t }: {
  readonly attachment: FileAttachmentRef
  readonly load: (attachment: FileAttachmentRef) => Promise<string>
  readonly t: ChatViewSlotProps['t']
}) {
  const [state, setState] = useState<{ url?: string; failed?: boolean }>({})
  useEffect(() => {
    let alive = true
    void load(attachment).then((url) => {
      if (alive) setState(url.startsWith('blob:') || url.startsWith('data:audio/wav;') ? { url } : { failed: true })
    }, () => { if (alive) setState({ failed: true }) })
    return () => { alive = false }
  }, [attachment, load])
  return <figure data-chat-flow-kind="generated-audio" className={css.videoPreviewCard}>
    <figcaption className={css.videoPreviewHeader}>
      <span className={css.videoPreviewIcon} aria-hidden="true">&#9835;</span>
      <span className={css.videoPreviewInfo}>
        <strong>{attachment.name ?? t('audio.card.title')}</strong>
        <span>{t('audio.card.engine')}</span>
      </span>
      {state.url && <a href={state.url} download={attachment.name ?? 'musica-original.wav'}>{t('audio.card.download')}</a>}
    </figcaption>
    {state.failed ? <p role="status" className={css.videoPreviewMessage}>{t('audio.card.failed')}</p>
      : state.url === undefined ? <p role="status" className={css.videoPreviewMessage}>{t('audio.card.loading')}</p>
        : <audio aria-label={t('audio.card.player')} controls preload="metadata" src={state.url}
          onError={() => setState(previous => ({ ...previous, failed: true }))} style={{ width:'100%' }} />}
  </figure>
}

type SeatProps = Omit<ComponentProps<typeof ChatNodeSeat>, 'nodeKey'>

interface OrderedChatNode {
  readonly location?: ConversationLocation
  readonly key: string
  readonly kind: string
  readonly data: unknown
}

interface ToolActivityFlowProps extends SeatProps {
  readonly stopDesktopTurn?: (() => void) | undefined
  readonly sessionId: string
  readonly inputActions: ChatViewSlotProps['inputActions']
  readonly nodes: readonly OrderedChatNode[]
  /** Runtime-open browser turn, even while Kira is streaming visible prose. */
  readonly browserTurnOpen?: boolean
  /** Ordinary prompt admitted locally but not yet present in the durable transcript. */
  readonly optimisticSubmit?: {
    readonly startedAt: number
    readonly text: string
    /** Last durable node that existed when Enter was pressed; null means before the first node. */
    readonly afterNodeKey: string | null
  } | undefined
  readonly turnStatus: {
    readonly startTime: number | null
    readonly progress: TurnProgress | null
    /** Fail-safe expiry for optimistic admission-only activity; runtime activity uses null. */
    readonly expiresAfterMs: number | null
  } | undefined
}

type ActivityItem =
  | {
    readonly kind: 'node'
    readonly key: string
    readonly liveTool: boolean
    readonly receipt?: {
      readonly activity: TurnActivity
      readonly failed: boolean
      readonly toolName: string
      readonly recovery?: VideoRecovery
      readonly pendingReview?: VideoPendingReview
      readonly proof?: Proof | undefined
    }
  }
  | {
    readonly kind: 'reasoning'
    readonly key: string
    readonly sourceKey: string
    readonly text: string
    readonly running: boolean
  }

type FlowItem =
  | { readonly kind: 'desktop'; readonly key: string; readonly userKey: string }
  | { readonly kind: 'browser'; readonly key: string; readonly userKey: string; readonly tabId?: string; readonly sourceUrl?: string; readonly toolBacked?: boolean; readonly retainMedia?: boolean }
  | { readonly kind: 'browser-workspace'; readonly key: string; readonly userKey: string; readonly tabId?: string; readonly sourceUrl?: string; readonly retainMedia?: boolean; readonly live: boolean; readonly items: readonly FlowItem[] }
  | { readonly kind: 'node'; readonly key: string }
  | { readonly kind: 'optimistic'; readonly key: string; readonly text: string }
  | {
    readonly kind: 'activity'
    readonly key: string
    readonly anchorKey: string | undefined
    readonly items: readonly ActivityItem[]
  }
  | {
    readonly kind: 'images'
    readonly key: string
    readonly images: readonly { readonly attachment: ImageAttachmentRef }[]
    readonly previewLabel?: string
  }
  | { readonly kind: 'local-audio'; readonly key: string; readonly attachment: FileAttachmentRef }
  | { readonly kind: 'local-video'; readonly key: string; readonly attachment: FileAttachmentRef; readonly preview?: VideoShotPreview }
  | {
    readonly kind: 'media-timing'
    readonly key: string
    readonly preview: MediaPreviewData
    readonly live: boolean
    readonly terminalAt?: number | undefined
  }
  | { readonly kind: 'media-status'; readonly key: string; readonly text: string }
  | { readonly kind: 'local-image'; readonly key: string; readonly markdown: string }
  | { readonly kind: 'sports'; readonly key: string; readonly blocks: readonly GenerativeUiBlock[] }
  | { readonly kind: 'healthia'; readonly key: string; readonly blocks: readonly GenerativeUiBlock[] }
  | { readonly kind: 'oracle'; readonly key: string; readonly blocks: readonly GenerativeUiBlock[] }
  | { readonly kind: 'trading'; readonly key: string; readonly snapshot?: TradingDashboardSnapshot }
  | { readonly kind: 'trading-market'; readonly key: string; readonly selection: TradingMarketSelection }

interface SecureAskState {
  readonly browserKey: string
  readonly target: SecureLoginTarget
}

function sameSecureAskState(left: SecureAskState, right: SecureAskState): boolean {
  return left.browserKey === right.browserKey
    && left.target.origin === right.target.origin
    && left.target.tabId === right.target.tabId
}

function imageActivity(node: OrderedChatNode): readonly { readonly attachment: ImageAttachmentRef }[] {
  if (node.kind !== 'tool-call') return []
  const root = (node.data as ToolChatData).root
  if (!isSettledTool(root)) return []
  return root.content.flatMap(block => block.type === 'image' ? [{ attachment: block.attachment }] : [])
}

// FastSD keeps raster bytes on the private loopback host, so text-only models
// never need to receive base64. Its exact successful receipt can drive the
// same Markdown image surface without depending on a model-authored response.
function fastSdImageReceipts(root: ToolCallBlock): string[] {
  const receipts = new Set<string>()
  const pending: ToolCallBlock[] = [root]
  const visited = new Set<ToolCallBlock>()
  while (pending.length > 0 && visited.size < 256) {
    const call = pending.pop()
    if (call === undefined || visited.has(call)) continue
    visited.add(call)
    pending.push(...(call.subCalls ?? []))
    if (!isSettledTool(call) || call.isError
      || !/^mcp__[a-z0-9_-]*fastsd[a-z0-9_-]*__generate_image$/iu.test(call.call?.name ?? '')) continue
    const raw = call.content.map(block => block.type === 'text' ? block.text : '').join('')
    try {
      const value = JSON.parse(raw) as { fileId?: unknown; markdown?: unknown; model?: unknown } | null
      if (value === null || typeof value.fileId !== 'string' || !/^[a-f0-9]{32}$/u.test(value.fileId)
        || !['rupeshs/sd-turbo-openvino', 'rupeshs/flux2-klein-4b-int4-ov'].includes(String(value.model))) continue
      const markdown = '![Imagen generada localmente](/local-images/' + value.fileId + '.jpg)'
      if (value.markdown === markdown) receipts.add(markdown)
    } catch {
      // Non-receipt tool text is not a generated image.
    }
  }
  return [...receipts]
}

function isWholeActivity(kind: string): boolean {
  return kind === 'context' || kind === 'tool-call' || kind === 'model-retry'
}

function isActionableConnectorRecovery(node: OrderedChatNode): boolean {
  if (node.kind !== 'tool-call') return false
  const root = (node.data as ToolChatData).root
  if (!isSettledTool(root) || root.isError || root.call?.name !== 'connector_list') return false
  const text = root.content
    .map(block => block.type === 'text' ? block.text : '')
    .join('')
  try {
    const parsed = JSON.parse(text) as { kind?: unknown; requested_target?: unknown; connectors?: unknown }
    if (parsed.kind !== 'connector_list' || typeof parsed.requested_target !== 'string'
      || parsed.requested_target.trim().toLowerCase() === 'mcp' || !Array.isArray(parsed.connectors)) return false
    if (parsed.connectors.some(value => value?.relevant === true && value?.recommended_action === 'use')) return false
    return parsed.connectors.some((value) => {
      if (typeof value !== 'object' || value === null) return false
      const candidate = value as { recommended_action?: unknown; relevant?: unknown }
      return candidate.relevant === true && candidate.recommended_action === 'connect-or-reconnect'
    })
  } catch {
    return false
  }
}

type Proof = 'activity.unconfirmed' | 'activity.mailAccepted' | 'activity.videoDecoded' | 'activity.videoSound'
  | 'activity.notDispatched' | 'activity.accessDenied' | 'activity.googleRead'

function toolProof(root: ToolCallBlock): Proof | undefined {
  if (!isSettledTool(root)) return
  const code = root.error?.code
  if (code === 'TOOL_OUTCOME_UNKNOWN') return 'activity.unconfirmed'
  if (code === 'TOOL_NOT_OFFERED' || code === 'PHOENIX_REPEATED_TOOL_FAILURE') return 'activity.notDispatched'
  if (code === 'GOOGLE_ACCESS_DENIED') return 'activity.accessDenied'
  if (root.isError) return
  const name = root.call?.name
  const first = root.content[0]
  if (first?.type !== 'text') return
  if (name === 'local_video_generation' && first.text.includes('Inicio decodificado (hasta 5 s):')) {
    return first.text.includes('Hay señal de audio en la muestra.') ? 'activity.videoSound' : 'activity.videoDecoded'
  }
  if (name !== 'gmail_send' && name !== 'gmail_search' && name !== 'gmail_read') return
  try {
    const value = JSON.parse(first.text)
    if (value?.ok !== true || value.truncated !== false || value.status !== 200) return
    const data = value.data
    if (name !== 'gmail_send') return 'activity.googleRead'
    const id = data?.id ?? data?.messageId ?? data?.message_id
    if (typeof id === 'string' && id.trim()) return 'activity.mailAccepted'
  } catch { /* Unstructured content cannot substantiate delivery. */ }
}

function activityNode(node: OrderedChatNode, recovery?: VideoRecovery): ActivityItem {
  if (node.kind !== 'tool-call') return { kind: 'node', key: node.key, liveTool: false }
  const root = (node.data as ToolChatData).root
  if (isRunningTool(root)) return { kind: 'node', key: node.key, liveTool: true }
  const pendingReview=videoPendingReview(root)
  return {
    kind: 'node', key: node.key, liveTool: false,
    ...(isSettledTool(root) ? { receipt: {
      activity: toolActivity(root.call?.name ?? '', root.call?.argsRaw),
      toolName: root.call?.name ?? '',
      failed: root.isError && !recovery && !pendingReview,
      ...(pendingReview?{ pendingReview }:{}),
      ...(recovery?{ recovery }:{}),
      proof: toolProof(root),
    } } : {}),
  }
}

function assistantData(node: OrderedChatNode): AssistantChatData | null {
  return node.kind === 'assistant-step' ? node.data as AssistantChatData : null
}

function reasoningItems(node: OrderedChatNode, data: AssistantChatData): ActivityItem[] {
  const last = data.blocks.length - 1
  return data.blocks.flatMap((block, index) => block.kind === 'reasoning'
    ? [{
      kind: 'reasoning' as const,
      key: `${node.key}:reasoning:${index}`,
      sourceKey: node.key,
      text: block.text,
      running: data.status === 'running' && index === last,
    }]
    : [])
}

function hasAssistantSurface(data: AssistantChatData): boolean {
  if (data.status === 'interrupted') return true
  return data.blocks.some((block) => {
    if (block.kind === 'reasoning' || block.kind === 'tool-call') return false
    if (block.kind === 'text') return block.text.trim() !== ''
    return true
  })
}

/**
 * Detect a user request to navigate the web.
 * @param text - Plain text from a durable or optimistic user message.
 * @returns Whether the message requests browser navigation.
 */
export function isBrowserPrompt(text: string): boolean {
  // Natural requests may include accents, conjugations and small typos:
  // "puedes entras a la pagina..." must open the same in-chat browser
  // that Kira controls, rather than silently omitting its card.
  const normalized = text.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase()
  // Native Windows requests are never automatic web-navigation intents even
  // when they say "entra", "abre" or mention the Desktop Live viewer.
  if (isDesktopPrompt(text)) return false
  const verb = /\b(?:abre|abres|abrir|abreme|abrirme|navega|navegas|navegar|entra|entras|entrar|ingresa|ingresas|ingresar)\b/u
  const verb2 = /\b(?:visita|visitas|visitar|accede|accedes|acceder)\b/u
  const englishVerb = /\b(?:open|browse|visit)\b/u
  const target = /\b(?:ir a|ve a|busca en|buscar en)\b|https?:\/\//u
  const webContext = /\b(?:pagina|web|sitio|portal|navegador|website|internet|url|enlace)\b|https?:\/\//u
  // "abre el archivo" is not browser navigation; a web context overrides it.
  const localObject = /\b(?:archivo|carpeta|documento|pdf|chat|conversacion|configuracion|terminal|proyecto|aplicacion|app)\b/u
  if (/\b(?:no|nunca)\s+(?:abras|abres|abrir|entres|entrar|navegues|navegar|visites|visitar)\b/u.test(normalized)) return false
  const youtubeReview = /\b(?:youtube|youtu\.be)\b/u.test(normalized)
    && /\b(?:video|tutorial|mira|ver|ve|revisa|analiza|estudia|reproduce)\b/u.test(normalized)
  return target.test(normalized) || youtubeReview
    || ((verb.test(normalized) || verb2.test(normalized) || englishVerb.test(normalized))
      && (webContext.test(normalized) || !localObject.test(normalized)))
}

/**
 * Detect an explicit request to keep a YouTube video playing after the agent turn.
 *
 * Homepage, channel, and search navigation deliberately do not retain a browser
 * card because they have no user-requested media playback to preserve.
 * @param text - Plain text from the user's request.
 * @returns Whether the request names a playable YouTube video and a playback action.
 */
export function isMediaPlaybackPrompt(text: string): boolean {
  const normalized = text.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase()
  const watchUrl = /https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?[^\s]*\bv=[a-z0-9_-]{11}\b|youtu\.be\/[a-z0-9_-]{11}\b)/u.test(normalized)
  if (watchUrl) return true
  if (!/\b(?:youtube|youtu\.be)\b/u.test(normalized)) return false
  if (/\b(?:busca|buscar|search|resultados|homepage|inicio|canal|playlist|lista)\b/u.test(normalized)) return false
  return /\b(?:video|tutorial|clip|stream)\b/u.test(normalized)
    && /\b(?:abre|abrir|mira|mirar|ver|ve|pon|poner|reproduce|reproducir|play|watch|escucha|escuchar|reanuda|reanudar)\b/u.test(normalized)
}

function isMediaPlaybackRequest(node: OrderedChatNode): boolean {
  if (node.kind !== 'user' && node.kind !== 'steering') return false
  const content = (node.data as { content?: unknown }).content
  if (!Array.isArray(content)) return false
  return isMediaPlaybackPrompt(content.map((block: unknown) =>
    block !== null && typeof block === 'object' && 'text' in block
      && typeof block.text === 'string' ? block.text : '').join(' '))
}

function isBrowserRequest(node: OrderedChatNode): boolean {
  if (node.kind !== 'user' && node.kind !== 'steering') return false
  const payload = node.data as { content?: unknown }
  if (!Array.isArray(payload.content)) return false
  const text = payload.content.map((value: unknown) => {
    if (value === null || typeof value !== 'object') return ''
    const block = value as { type?: unknown; text?: unknown }
    return block.type === 'text' && typeof block.text === 'string' ? block.text : ''
  }).join('')
  return isBrowserPrompt(text)
}

/**
 * Observe real MCP Chromium work during research or another broad task.
 * @param name - Tool name emitted by the active model or MCP bridge.
 * @returns Whether that tool operates on an embedded Chromium page.
 */
export function isEmbeddedNavigationTool(name: string): boolean {
  if (isLocalMediaInspectionTool(name)) return false
  const value = name.toLowerCase()
  // MCP browser bridges add operations over time (read_page, fill_form,
  // screenshot, and similar). The namespace is the stable signal; restricting
  // this to a hand-maintained verb list made nested Code calls invisible.
  return /(?:^|[_:./-])(?:browser|chrome)(?:[_:./-]|$)/u.test(value)
}

/** A pending or blank Chromium tab does not deserve a workspace column.
 * @param page - Last page independently confirmed by the Chromium state endpoint.
 * @returns True only when Chromium reports a navigated HTTP(S) web page.
 */
export function hasNavigatedWebPage(page: { readonly url: string } | null): boolean {
  if (page === null) return false
  try {
    const target = new URL(page.url)
    return (target.protocol === 'http:' || target.protocol === 'https:') && target.hostname !== ''
  } catch { return false }
}

interface EmbeddedBrowserUse {
  readonly found: boolean
  readonly tabId?: string
}

function toolCallName(block: ToolCallBlock): string | undefined {
  if ('kind' in block) return block.call?.name ?? undefined
  if ('name' in block && typeof block.name === 'string') return block.name
  if ('call' in block && block.call !== null && typeof block.call === 'object'
    && 'name' in block.call && typeof block.call.name === 'string') return block.call.name
  return undefined
}

function toolCallArguments(block: ToolCallBlock): string | undefined {
  if ('kind' in block) return block.call?.argsRaw ?? undefined
  if ('argsRaw' in block && typeof block.argsRaw === 'string') return block.argsRaw
  if ('call' in block && block.call !== null && typeof block.call === 'object'
    && 'argsRaw' in block.call && typeof block.call.argsRaw === 'string') return block.call.argsRaw
  return undefined
}

function toolCallTabId(block: ToolCallBlock): string | undefined {
  const raw = toolCallArguments(block)
  if (raw === undefined) return undefined
  try {
    const value = JSON.parse(raw) as { tabId?: unknown }
    return typeof value.tabId === 'string' && value.tabId.trim() !== '' ? value.tabId : undefined
  } catch {
    return undefined
  }
}

const MAX_EMBEDDED_BROWSER_DEPTH = 256

/**
 * Only public, credential-free HTTPS sources may be mirrored into Chromium.
 * This does not turn an HTTP fetch into a Chrome tool call: the viewport makes
 * a separate real navigation and will show its own loading/error state.
 */
export function visibleResearchSourceUrl(raw: string): string | undefined {
  if (raw.length === 0 || raw.length > 2048) return undefined
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password) return undefined
    // Exclude IP literals, local hostnames and private/internal endpoints. A
    // publicly named site may still fail to load, which Chromium will report.
    if (!/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]{1,}$/iu.test(url.hostname)) return undefined
    if (url.hostname.endsWith('.local') || url.hostname.endsWith('.internal')) return undefined
    if ([...url.searchParams.keys()].some(key =>
      /(?:token|api[_-]?key|password|secret|credential|signature|session|authorization)/iu.test(key))) return undefined
    url.hash = ''
    return url.href
  } catch { return undefined }
}

function fetchSourceUrl(block: ToolCallBlock): string | undefined {
  const name = toolCallName(block)?.toLowerCase()
  if (name === undefined || !/^(?:web_fetch|mcp__fetch__fetch|mcp__web__fetch|mcp__web_fetch__fetch)$/u.test(name)) return undefined
  const raw = toolCallArguments(block)
  if (raw === undefined) return undefined
  try {
    const args: unknown = JSON.parse(raw)
    if (args === null || typeof args !== 'object' || Array.isArray(args)) return undefined
    const url = (args as { url?: unknown }).url
    return typeof url === 'string' ? visibleResearchSourceUrl(url) : undefined
  } catch { return undefined }
}

/** Last public source actually requested by an HTTP fetch, including nested Code calls. */
function researchSourceUse(block: ToolCallBlock): string | undefined {
  const visited = new Set<ToolCallBlock>()
  const pending: Array<{ block: ToolCallBlock; depth: number }> = [{ block, depth: 0 }]
  let latest: string | undefined
  while (pending.length > 0) {
    const current = pending.pop()
    if (current === undefined || visited.has(current.block)) continue
    visited.add(current.block)
    latest = fetchSourceUrl(current.block) ?? latest
    if (current.depth >= MAX_EMBEDDED_BROWSER_DEPTH) continue
    for (let i = (current.block.subCalls ?? []).length - 1; i >= 0; i--) {
      const child = current.block.subCalls?.[i]
      if (child !== undefined) pending.push({ block: child, depth: current.depth + 1 })
    }
  }
  return latest
}

function embeddedBrowserUse(block: ToolCallBlock): EmbeddedBrowserUse {
  const visited = new Set<ToolCallBlock>()
  const pending: Array<{ readonly block: ToolCallBlock; readonly depth: number }> = [{ block, depth: 0 }]
  let found = false
  let tabId: string | undefined
  while (pending.length > 0) {
    const current = pending.pop()
    if (current === undefined || visited.has(current.block)) continue
    visited.add(current.block)
    if (isEmbeddedNavigationTool(toolCallName(current.block) ?? '') || nativeBrowserAction(toolCallName(current.block) ?? '', toolCallArguments(current.block)) !== undefined) {
      found = true
      // Traverse in transcript order; the latest explicit nested target owns
      // the preview card when one parent dispatch contains several Chrome calls.
      tabId = toolCallTabId(current.block) ?? tabId
    }
    if (current.depth >= MAX_EMBEDDED_BROWSER_DEPTH) continue
    const children = current.block.subCalls ?? []
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index]
      if (child !== undefined) pending.push({ block: child, depth: current.depth + 1 })
    }
  }
  return found ? tabId === undefined ? { found: true } : { found: true, tabId } : { found: false }
}

/**
 * Only explicit user trading requests open a live viewer without model formatting.
 * @param text - User's ordinary chat prompt.
 * @returns Whether a Binance trading viewer is relevant to the user request.
 */
export function isTradingPanelPrompt(text: string): boolean {
  const normalized = text.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase()
  // REAL requires explicit Binance Agentic OAuth onboarding; never present a
  // PAPER-only visor as if it represented the user's funded real account.
  if (/\b(?:real|reales|live|testnet)\b/u.test(normalized)) return false
  // The only auto-opened visor executes PAPER. Without that explicit mode,
  // Kira must ask Testing/Real instead of silently selecting a wallet.
  if (!/\b(?:paper|simulacion|simulado|simulada)\b/u.test(normalized)) return false
  return /\b(?:binance|trading|cripto|criptomonedas)\b/u.test(normalized)
    && (/\b(?:visor|panel|dashboard|opera|operar|operaciones|inicia|iniciar|comienza|empezar|automat)\b/u.test(normalized)
      || /\b(?:muestra|mostrar|abre|abrir|hace|hacer|haz|deten|detener)\b/u.test(normalized))
}

function userRequestsTrading(node: OrderedChatNode): boolean {
  if (node.kind !== 'user' && node.kind !== 'steering') return false
  const content = (node.data as { content?: unknown }).content
  if (!Array.isArray(content)) return false
  return isTradingPanelPrompt(content.map((block: unknown) =>
    block !== null && typeof block === 'object' && 'text' in block
      && typeof block.text === 'string' ? block.text : '').join(' '))
}

/** Stable visual identity within one conversation; updating an event replaces
 * its earlier snapshot rather than appending many near-identical cards.
 * @param card - A previously validated first-party visual.
 * @returns A match-key for event and scoreboard panels, or null otherwise.
 */
function sportsVisualIdentity(card: GenerativeUiBlock): string | null {
  if (card.component === 'sports_game_card') {
    return 'game:' + (card.props.eventId ?? card.props.title).toLowerCase()
  }
  if (card.component === 'sports_espn_dashboard' && card.props.view === 'event') {
    // Matchup investigations are drafts until the final candidate is chosen:
    // update the same analysis surface instead of stacking exploratory cards.
    return 'analysis:active'
  }
  if (card.component === 'sports_schedule_card') {
    return 'slate:' + card.props.date + ':' + (card.props.providerLeague ?? card.props.league ?? '')
  }
  return null
}

/** Image artifacts accompany some tool results already shown in the native gallery. */
function repeatedImageArtifact(
  node: OrderedChatNode,
  toolImageIds: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  if (node.kind !== 'hardness-artifact') return false
  const artifact = node.data as { readonly mime?: unknown; readonly callId?: unknown; readonly data?: unknown }
  if (typeof artifact.mime !== 'string' || !artifact.mime.startsWith('image/')
    || typeof artifact.callId !== 'string') return false
  const payload = artifact.data
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return false
  const attachment = (payload as Record<string, unknown>).attachment
  if (typeof attachment !== 'object' || attachment === null || Array.isArray(attachment)) return false
  const attachmentId = (attachment as Record<string, unknown>).attachmentId
  return typeof attachmentId === 'string' && toolImageIds.get(artifact.callId)?.has(attachmentId) === true
}

function observedVideoRecoveries(nodes:readonly OrderedChatNode[]) {
  const rendered = new Map<string,number>()
  const recovered = new Map<string,VideoRecovery>()
  const later = new Map<number,{ name:string; args:string|undefined; resolved:boolean; allShots:boolean; startedAt:number }[]>()
  for (const node of nodes) {
    if (node.kind!=='media-preview') continue
    const event=node.data as MediaPreviewData
    if(event.kind==='candidate'||event.kind==='accepted'||(event.kind==='progress'&&event.progress?.phase==='rendering')){
      rendered.set(event.callId,Math.max(rendered.get(event.callId)??0,event.ordinal===event.total?2:1))
    }
  }
  for (let i=nodes.length-1;i>=0;i--) {
    const node=nodes[i]
    if (!node || node.kind!=='tool-call'||(node.location?.kind!=='step'&&node.location?.kind!=='turn')) continue
    const turn=node.location.turn.turn
    const root=(node.data as ToolChatData).root
    const call=isSettledTool(root)?root.call:root
    if (!call || call.name!=='local_video_generation') continue
    const choices=later.get(turn)??[]
    if (isSettledTool(root)&&root.isError) {
      for (const successor of [...choices].sort((a,b)=>Number(b.resolved)-Number(a.resolved))) {
        if(successor.startedAt<root.time)continue
        const candidate=videoRecovery(root,successor.name,successor.args,successor.resolved)
        const adjustment=candidate?.category==='speaker'&&!successor.allShots
          ?videoRecovery(root,successor.name,successor.args,false):candidate
        if (adjustment) { recovered.set(node.key,adjustment);break }
      }
    }
    const final=isSettledTool(root)&&!root.isError&&root.content.some(block=>block.type==='file'&&block.attachment.mediaType==='video/mp4')
    const resolved=rendered.has(root.callId)||final
    const startedAt=isSettledTool(root)?root.callTime:root.time
    if ((resolved||isRunningTool(root)) && startedAt!==null && Number.isSafeInteger(startedAt)) {
      choices.unshift({ name:call.name,args:call.argsRaw,resolved,allShots:final||rendered.get(root.callId)===2,startedAt })
      later.set(turn,choices.slice(0,16))
    }
  }
  return recovered
}

export function buildFlow(nodes: readonly OrderedChatNode[]): FlowItem[] {
  const statuses = new Map<string, 'accepted' | 'rejected'>()
  const recoveries=observedVideoRecoveries(nodes)
  const lastProgress=new Map<string,string>(), runningCalls=new Set<string>(), terminalCalls=new Map<string,number>()
  for(const node of nodes){
    if(node.kind==='media-preview'){
      const preview=node.data as MediaPreviewData
      if(preview.kind==='progress'&&preview.progress)lastProgress.set(preview.callId,preview.previewId)
    }else if(node.kind==='tool-call'){
      const root=(node.data as ToolChatData).root
      if(root&&isRunningTool(root))runningCalls.add(root.callId)
      else if(root && Number.isSafeInteger(root.time))terminalCalls.set(root.callId,root.time)
    }
  }
  for (const node of nodes) {
    if (node.kind !== 'media-preview') continue
    const item = node.data as MediaPreviewData
    if (item.clipId && (item.kind === 'accepted' || item.kind === 'rejected') && statuses.get(item.clipId) !== 'accepted') {
      statuses.set(item.clipId,item.kind)
    }
  }
  // A generated image is the primary UI. Keep the artifact only when it holds
  // genuinely different media or there is no native image in that tool call.
  // Correlating by call AND attachment prevents cross-turn/cross-tool hiding.
  const toolImageIds = new Map<string, Set<string>>()
  for (const candidate of nodes) {
    if (candidate.kind !== 'tool-call') continue
    const root = (candidate.data as ToolChatData).root
    if (!isSettledTool(root)) continue
    for (const { attachment } of imageActivity(candidate)) {
      const images = toolImageIds.get(root.callId) ?? new Set<string>()
      images.add(String(attachment.attachmentId))
      toolImageIds.set(root.callId, images)
    }
  }
  const flow: FlowItem[] = []
  const localImagesShown = new Set<string>()
  let pending: ActivityItem[] = []
  let pendingAnchorKey: string | undefined
  let sportsCards: GenerativeUiBlock[] = []
  const audioShown = new Set<string>()
  const videosShown = new Set<string>()
  const videoClipsShown = new Set<string>()
  let tradingVisible = false
  const sportsLocations = new Map<string, { flowIndex: number; blockIndex: number }>()
  // The current human turn owns the display domain. Incidental Binance reads
  // from a Code subcall must never insert the full trading dashboard.
  let tradingRequested = false
  let followsNativeVideoReceipt = false

  const flush = (avoidAnchorKey?: string): void => {
    const first = pending[0]
    if (first === undefined) return
    const candidate = pendingAnchorKey ?? (first.kind === 'node' ? first.key : first.sourceKey)
    flow.push({
      kind: 'activity',
      key: `activity:${first.kind === 'node' ? first.key : first.sourceKey}`,
      anchorKey: candidate === avoidAnchorKey ? undefined : candidate,
      items: pending,
    })
    pending = []
    pendingAnchorKey = undefined
  }

  for (const node of nodes) {
    if (node.kind === 'media-preview') {
      const preview=node.data as MediaPreviewData
      const block=preview.content
      if(preview.kind==='progress' && preview.progress && lastProgress.get(preview.callId)===preview.previewId){
        flush()
        flow.push({ kind:'media-timing',key:'timing:'+preview.callId,preview,live:runningCalls.has(preview.callId),
          terminalAt:terminalCalls.get(preview.callId) })
      }else if (preview.kind==='reference' && block?.type==='image') {
        flush()
        flow.push({ kind:'images',key:'reference:'+preview.previewId,images:[{ attachment:block.attachment }],
          previewLabel:'Imagen de referencia generada' })
      } else if ((preview.kind==='accepted' || preview.kind==='candidate') && block?.type==='file' && block.attachment.mediaType==='video/mp4'
        && block.attachment.bytes>0 && block.attachment.bytes<=24_000_000
        && (preview.clipId ? !videoClipsShown.has(preview.clipId) : !videosShown.has(block.attachment.attachmentId))) {
        videosShown.add(block.attachment.attachmentId)
        if (preview.clipId) videoClipsShown.add(preview.clipId)
        flush()
        const status = (preview.clipId && statuses.get(preview.clipId)) || preview.kind
        const shot = preview.ordinal+'/'+preview.total
        flow.push({ kind:'local-video',key:'preview:'+(preview.clipId ?? preview.previewId),attachment:block.attachment,
          preview:{ shot,status } })
      }
      else if (preview.kind==='assembly') {
        flush()
        flow.push({ kind:'media-status',key:'assembly:'+preview.previewId,text:'Montando las tomas verificadas' })
      }
      continue
    }
    if (node.kind === 'user' || node.kind === 'steering' || node.kind === 'turn-tail') followsNativeVideoReceipt = false
    if (node.kind === 'tool-call') followsNativeVideoReceipt = isNativeVideoReceipt((node.data as ToolChatData).root)
    if (repeatedImageArtifact(node, toolImageIds)) continue
    // Connector authorization is a user action, not background tool telemetry.
    // Keep its compact Connect/Reconnect card directly in the chat flow instead
    // of burying it inside the collapsed Tools disclosure.
    if (isActionableConnectorRecovery(node)) {
      flush()
      flow.push({ kind: 'node', key: node.key })
      continue
    }
    if (isWholeActivity(node.kind)) {
      if (node.kind === 'tool-call') {
        const result = (node.data as ToolChatData).root
        if (isSettledTool(result) && !result.isError && result.call?.name === 'local_video_generation') {
          for (const block of result.content) {
            if (block.type !== 'file' || block.attachment.mediaType !== 'video/mp4'
              || block.attachment.bytes <= 0 || block.attachment.bytes > 30_000_000
              || videosShown.has(block.attachment.attachmentId)) continue
            videosShown.add(block.attachment.attachmentId)
            flush()
            flow.push({ kind: 'local-video', key: 'video:' + block.attachment.attachmentId, attachment: block.attachment })
          }
        }
        if (isSettledTool(result) && !result.isError && result.call?.name === 'local_music_generation') {
          for (const block of result.content) {
            if (block.type !== 'file' || block.attachment.mediaType !== 'audio/wav'
              || block.attachment.bytes <= 0 || audioShown.has(block.attachment.attachmentId)) continue
            audioShown.add(block.attachment.attachmentId)
            flush()
            flow.push({ kind: 'local-audio', key: 'audio:' + block.attachment.attachmentId, attachment: block.attachment })
          }
        }
        for (const markdown of fastSdImageReceipts(result)) {
          if (localImagesShown.has(markdown)) continue
          localImagesShown.add(markdown)
          // Avoid a second copy if the assistant already emitted this exact
          // worker receipt. The path is random and unique to this generation.
          const inAssistant = nodes.some(candidate => assistantData(candidate)?.blocks
            .some(block => block.kind === 'text' && block.text.includes(markdown)))
          if (inAssistant) continue
          flush()
          flow.push({ kind: 'local-image', key: 'local-image:' + node.key + ':' + markdown, markdown })
        }
        const oracleCards = oracleCardsFromToolResult(result)
        if (oracleCards.length > 0) {
          flush()
          flow.push({ kind: 'oracle', key: 'oracle:' + node.key, blocks: oracleCards })
        }
        const healthCards = healthiaCardsFromToolResult(result)
        if (healthCards.length > 0) {
          // First-party tool evidence, not a model claim or hidden activity.
          flush()
          flow.push({ kind: 'healthia', key: 'healthia:' + node.key, blocks: healthCards })
        }
        sportsCards.push(...sportsCardsFromToolResult(result))
        // Fixture drills can return a dozen cards after a quote tool settles.
        // Preserve the latest ticket ahead of those supplemental cards.
        const latestTicket=sportsCards.findLast(card=>card.component==='sports_ticket_card')
        const recent=sportsCards.slice(-12)
        sportsCards=latestTicket&&!recent.includes(latestTicket)?
          [latestTicket,...recent.slice(1)]:recent
        // A settled Binance result owns its native dashboard immediately.
        // Do not depend on the assistant generating JSON or a special fence.
        const trading = tradingRequested ? tradingDashboardFromToolResult(result) : undefined
        if (trading !== undefined && !tradingVisible) {
          flush()
          flow.push({ kind: 'trading', key: 'trading:' + node.key, snapshot: trading })
          tradingVisible = true
        }
        if (tradingRequested && !tradingVisible) {
          const selection = tradingMarketFromToolResult(result)
          if (selection !== undefined) {
            flush()
            flow.push({ kind: 'trading-market', key: 'market:' + node.key, selection })
            tradingVisible = true
          }
        }
      }
      const images = imageActivity(node)
      if (images.length > 0) {
        flush()
        flow.push({ kind: 'images', key: `images:${node.key}`, images })
      } else {
        pending.push(activityNode(node,recoveries.get(node.key)))
        pendingAnchorKey ??= node.key
      }
      continue
    }

    const assistant = assistantData(node)
    if (assistant !== null) {
      if (followsNativeVideoReceipt && isNativeVideoContinuation(assistant)) continue
      const reasoning = reasoningItems(node, assistant)
      if (reasoning.length > 0) pending.push(...reasoning)
      if (hasAssistantSurface(assistant)) {
        flow.push({ kind: 'node', key: node.key })
        if (assistant.status === 'settled' && sportsCards.length > 0) {
          const remaining = unrenderedSportsCards(sportsCards,
            assistant.blocks.filter(b => b.kind === 'text').map(b => b.text))
          const fresh: GenerativeUiBlock[] = []
          for (const card of remaining) {
            const identity = sportsVisualIdentity(card)
            const prior = identity ? sportsLocations.get(identity) : undefined
            if (prior) {
              const old = flow[prior.flowIndex]
              if (old?.kind === 'sports') {
                const blocks = [...old.blocks]
                blocks[prior.blockIndex] = card
                flow[prior.flowIndex] = { ...old, blocks }
                continue
              }
            }
            fresh.push(card)
          }
          if (fresh.length > 0) {
            const flowIndex = flow.length
            flow.push({ kind: 'sports', key: 'sports:' + node.key, blocks: fresh })
            fresh.forEach((card,blockIndex)=>{
              const key = sportsVisualIdentity(card)
              if (key) sportsLocations.set(key,{ flowIndex,blockIndex })
            })
          }
          sportsCards = []
        }
        flush(node.key)
      } else if (reasoning.length === 0) {
        flush()
        flow.push({ kind: 'node', key: node.key })
      }
      continue
    }

    flush()
    flow.push({ kind: 'node', key: node.key })
    // User-owned trading launch guarantees a truthful visor even if Kira's
    // assistant response forgets to emit a visual artifact/tool call.
    if (node.kind === 'user' || node.kind === 'steering') {
      const ticket=sportsCards.findLast(card=>card.component==='sports_ticket_card')
      if(ticket)flow.splice(flow.length-1,0,{ kind:'sports',key:'sports:before:'+node.key,blocks:[ticket] })
      sportsCards = []
      // Previous game analyses belong to their own turns. Reusing the same
      // 'analysis:active' identity across users' turns replaced a card far
      // above the latest reply, making Kira's new card appear to be missing.
      // Keep only same-turn draft replacement; never teleport across turns.
      sportsLocations.clear()
      tradingVisible = false
      tradingRequested = userRequestsTrading(node)
      if (tradingRequested) {
        flow.push({ kind: 'trading', key: 'trading:user:' + node.key })
        tradingVisible = true
      }
    }
  }

  flush()
  const lastTicket=sportsCards.findLast(card=>card.component==='sports_ticket_card')
  if(lastTicket)flow.push({ kind:'sports',key:'sports:pending-ticket',blocks:[lastTicket] })
  return flow
}

/**
 * Insert the local user gesture at the durable boundary that existed when it
 * was sent. Building the two sides independently also prevents later tool
 * activity from being folded into a group that visually crosses the user.
 */
function buildAnchoredFlow(
  nodes: readonly OrderedChatNode[],
  optimisticSubmit: ToolActivityFlowProps['optimisticSubmit'],
): FlowItem[] {
  if (optimisticSubmit === undefined || optimisticSubmit.text === '') return buildFlow(nodes)
  const anchorIndex = optimisticSubmit.afterNodeKey === null
    ? -1
    : nodes.findIndex(node => node.key === optimisticSubmit.afterNodeKey)
  const splitAt = anchorIndex < 0
    ? (optimisticSubmit.afterNodeKey === null ? 0 : nodes.length)
    : anchorIndex + 1
  return [
    ...buildFlow(nodes.slice(0, splitAt)),
    {
      kind: 'optimistic',
      key: `optimistic-user:${optimisticSubmit.startedAt}`,
      text: optimisticSubmit.text,
    },
    ...buildFlow(nodes.slice(splitAt)),
  ]
}

/**
 * Insert independently keyed browser cards at stable transcript boundaries.
 * @param flow - Ordered render items, including optimistic messages.
 * @param nodes - Durable messages used to recognize navigation requests.
 * @returns The chat flow with browser cards after each relevant turn.
 */
export function addBrowserCards(
  flow: FlowItem[],
  nodes: readonly OrderedChatNode[],
): FlowItem[] {
  const desktopRequests = new Set(nodes.filter(isDesktopRequest).map(node => node.key))
  const requests = new Set(nodes.filter(node => !desktopRequests.has(node.key) && isBrowserRequest(node)).map(node => node.key))
  const mediaRequests = new Set(nodes.filter(isMediaPlaybackRequest).map(node => node.key))
  const browserTabIds = new Map<string, string>()
  const researchUrls = new Map<string, string>()
  const directChromeTurns = new Set<string>()
  let currentUserKey: string | undefined
  for (const node of nodes) {
    if (node.kind === 'user' || node.kind === 'steering') currentUserKey = node.key
    if (node.kind === 'tool-call' && currentUserKey !== undefined && !desktopRequests.has(currentUserKey)) {
      const root = (node.data as ToolChatData).root
      const browserUse = embeddedBrowserUse(root)
      if (browserUse.found) {
        requests.add(currentUserKey)
        directChromeTurns.add(currentUserKey)
        if (browserUse.tabId !== undefined) browserTabIds.set(currentUserKey, browserUse.tabId)
      }
      const sourceUrl = researchSourceUse(root)
      if (sourceUrl !== undefined) {
        requests.add(currentUserKey)
        researchUrls.set(currentUserKey, sourceUrl)
      }
    }
  }
  if (requests.size === 0 && !flow.some(item => item.kind === 'optimistic' && isBrowserPrompt(item.text))) return flow
  const result: FlowItem[] = []
  for (const item of flow) {
    result.push(item)
    // Browser is the next transcript surface after the request, not after
    // the answer. Assistant messages therefore continue below it on completion.
    if (item.kind === 'node' && requests.has(item.key)
      || item.kind === 'optimistic' && isBrowserPrompt(item.text)) {
      const tabId = browserTabIds.get(item.key)
      const sourceUrl = directChromeTurns.has(item.key) ? undefined : researchUrls.get(item.key)
      const retainMedia = item.kind === 'optimistic'
        ? isMediaPlaybackPrompt(item.text)
        : mediaRequests.has(item.key)
      result.push({ kind: 'browser', key: 'browser:' + item.key, userKey: item.key,
        ...(directChromeTurns.has(item.key) ? { toolBacked: true } : {}),
        ...(tabId === undefined ? {} : { tabId }),
        ...(sourceUrl === undefined ? {} : { sourceUrl }),
        ...(retainMedia ? { retainMedia: true } : {}) })
    }
  }
  return result
}

/** Explicit user requests for a real Windows application, not web browsing.
 * @param text - Latest user prompt text.
 * @returns Whether the user intends a native application viewer.
 */
export function isDesktopPrompt(text: string): boolean {
  const normalized = text.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase()
  if (/\bdesktop[\s-]*live\b/u.test(normalized)) return true
  const application = /\b(?:microsoft paint|paint|mspaint|bloc de notas|notepad|explorador de windows)\b/u.test(normalized)
    || /\b(?:calculadora|calculator|explorador de archivos|file explorer)\b/u.test(normalized)
  const action = /\b(?:abre|abres|abrir|entra|entrar|ingresa|ingresar|inicia|ejecuta|dibuja|dibujo|trazo|traza)\b/u.test(normalized)
    || /\b(?:trabaja|controla|muestra|open|draw|launch|use|usa)\b/u.test(normalized)
  const desktop = /\b(?:escritorio|desktop|windows)\b/u.test(normalized)
  const skydive = /\b(?:sky|ski)[ -]?dive\b/u.test(normalized)
  return (application || desktop && skydive) && action
}

function isDesktopRequest(node: OrderedChatNode): boolean {
  if (node.kind !== 'user' && node.kind !== 'steering') return false
  const content = (node.data as { content?: unknown }).content
  if (!Array.isArray(content)) return false
  return isDesktopPrompt(content.map((block: unknown) =>
    block !== null && typeof block === 'object' && 'text' in block
      && typeof block.text === 'string' ? block.text : '').join(' '))
}

/** Put a real native Desktop Live status/viewport where users requested it.
 * A disconnected viewer is explicitly unavailable, never a made-up screenshot.
 * @param flow - Ordered chat items.
 * @param nodes - Durable chat messages.
 * @returns Flow with viewer cards beside relevant user prompts.
 */
export function addDesktopCards(flow: FlowItem[], nodes: readonly OrderedChatNode[]): FlowItem[] {
  const requests = new Set(nodes.filter(isDesktopRequest).map(node => node.key))
  let owner: string | undefined
  for (const node of nodes) {
    if (node.kind === 'user' || node.kind === 'steering') owner = node.key
    if (!owner || node.kind !== 'tool-call') continue
    const root = (node.data as ToolChatData).root
    if (root && toolCallName(root) === 'computer' && !nativeBrowserAction('computer', toolCallArguments(root))) {
      requests.add(owner)
    }
  }
  const output: FlowItem[] = []
  for (const item of flow) {
    output.push(item)
    if (item.kind === 'node' && requests.has(item.key)
      || item.kind === 'optimistic' && isDesktopPrompt(item.text)) {
      output.push({ kind: 'desktop', key: 'desktop:' + item.key, userKey: item.key })
    }
  }
  return output
}

/**
 * Show real assistant/tool rows beside the browser ONLY while its own latest
 * turn is active. Moving the same keyed nodes (never cloning them) back into
 * the ordinary timeline on completion prevents duplicate assistant messages.
 * Later user turns must never relight an older browser's activity panel.
 */
export function groupActiveBrowserFlow(
  flow: FlowItem[],
  userKey: string,
  nodes: readonly OrderedChatNode[],
): FlowItem[] {
  const index = flow.findIndex(item => item.kind === 'browser' && item.userKey === userKey)
  if (index < 0) return flow
  const userKeys = new Set(nodes.filter(node => node.kind === 'user' || node.kind === 'steering').map(node => node.key))
  const nextTurn = flow.slice(index + 1).some(item =>
    item.kind === 'optimistic'
    || item.kind === 'browser'
    || item.kind === 'node' && userKeys.has(item.key))
  if (nextTurn) return flow
  const browser = flow[index]
  const tabId = browser?.kind === 'browser' ? browser.tabId : undefined
  const sourceUrl = browser?.kind === 'browser' ? browser.sourceUrl : undefined
  const retainMedia = browser?.kind === 'browser' && browser.retainMedia === true
  return [
    ...flow.slice(0, index),
    { kind: 'browser-workspace', key: 'browser-workspace:' + userKey, userKey,
      ...(tabId === undefined ? {} : { tabId }),
      ...(sourceUrl === undefined ? {} : { sourceUrl }),
      ...(retainMedia ? { retainMedia: true } : {}),
      live: true, items: flow.slice(index + 1) },
  ]
}

function ToolActivityIcon() {
  return (
    <svg className={css.icon} viewBox="0 0 20 20" aria-hidden="true">
      <path
        d="M7.4 3.4H6.2c-1 0-1.7.7-1.7 1.7v2c0 1-.5 1.7-1.5 2 1 .3 1.5 1 1.5 2v2c0 1 .7 1.7 1.7 1.7h1.2M12.6 3.4h1.2c1 0 1.7.7 1.7 1.7v2c0 1 .5 1.7 1.5 2-1 .3-1.5 1-1.5 2v2c0 1-.7 1.7-1.7 1.7h-1.2M8.1 7.2h3.8M8.1 10h3.8M8.1 12.8h3.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Only registered tool identity supplies the receipt label. Never display arguments or raw output. */
function connectorReceipt(name: string): { provider: string; action: string } | null {
  const match = /^mcp__([a-z0-9][a-z0-9_-]{0,49})__([a-z0-9][a-z0-9_-]{0,79})$/i.exec(name)
  const provider = match?.[1], action = match?.[2]
  if (!provider || !action) return null
  const readable = (value: string) => value.replace(/[_-]+/g, ' ').trim()
  const known: Record<string,string> = { github:'GitHub', gmail:'Gmail', google_drive:'Google Drive', google_calendar:'Google Calendar', magnific:'Magnific', chrome:'Chrome', figma:'Figma', canva:'Canva' }
  const key = provider.toLowerCase()
  return { provider: Object.hasOwn(known, key) ? known[key] ?? readable(provider) : readable(provider), action: readable(action) }
}

function ReceiptIcon({ provider }: { readonly provider?: string | undefined }) {
  return provider ? <span className={css.receiptIcon} aria-hidden="true">{provider.slice(0,1).toUpperCase()}</span> : <ToolActivityIcon />
}

function ToolActivityChevron({ open }: { readonly open: boolean }) {
  return (
    <span className={css.chevron} data-open={open || undefined} aria-hidden="true">
      <svg className={css.chevronIcon} viewBox="0 0 12 12" data-tool-activity-chevron>
        <path
          d="M3 4.5 6 7.5 9 4.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  )
}

const evidenceLabels = {
  sports: 'Panel deportivo de Kira',
  oracle: 'ORÁCULO · Investigación y pronóstico científico',
  healthia: 'Tarjeta clínica de HealthIA',
} as const
const evidenceFlowKinds = {
  sports: 'sports-evidence',
  oracle: 'oracle-evidence',
  healthia: 'healthia-evidence',
} as const

/** Tool-backed evidence remains in the conversation, never a tool disclosure. */
function EvidenceSurface({ kind, blocks, inputActions }: {
  readonly kind: keyof typeof evidenceLabels
  readonly blocks: readonly GenerativeUiBlock[]
  readonly inputActions: ChatViewSlotProps['inputActions']
}) {
  return <section data-chat-flow-kind={evidenceFlowKinds[kind]} aria-label={evidenceLabels[kind]}>
    {blocks.map((block, index) => <GenerativeUi key={index} block={block}
      onAction={(prompt, mode) => {
        inputActions.setDraft(prompt)
        if (mode === 'submit') inputActions.submit()
      }} />)}
  </section>
}

/** Locale key for a recorded operation, without exposing its arguments or result payload. */
function activityReceiptKey(activity: TurnActivity | undefined) {
  return activity === 'searching' ? 'activity.searching'
    : activity === 'browsing' ? 'activity.browsing'
      : activity === 'reading' ? 'activity.reading'
        : activity === 'writing' ? 'activity.writing'
          : activity === 'executing' ? 'activity.executing'
            : activity === 'verifying' ? 'activity.verifying'
              : activity === 'generating-image' ? 'activity.generatingImage'
                : 'activity.other'
}

/** Summarize only completed operations preceding this phase in the same activity group. */
function precedingActivitySummary(items: readonly ActivityItem[], index: number, t: ChatViewSlotProps['t']): string | undefined {
  const receipts = items.slice(0, index).flatMap(item =>
    item.kind === 'node' && item.receipt !== undefined ? [item.receipt] : [])
  const latest = receipts.at(-1)
  if (latest === undefined) return undefined
  const action = latest.pendingReview?t('video.reviewPending.label'):
    latest.recovery?recoveryLabel(latest.recovery,t):t(activityReceiptKey(latest.activity))
  const summary = receipts.length === 1
    ? t('activity.latestOne', { action })
    : t('activity.latest', { count: receipts.length, action })
  return latest.failed ? `${summary} · ${t('activity.failed')}` : summary
}

const recoveryKey=(recovery:VideoRecovery)=>recovery.category+':'+(recovery.speaker??'')+':'+String(recovery.resolved)

function recoveryLabel(recovery:VideoRecovery,t:ChatViewSlotProps['t']):string {
  if(recovery.category==='speaker'&&recovery.speaker) {
    return t(recovery.resolved?'video.recovery.namedSpeaker':'video.recovery.pendingNamedSpeaker').replace('{speaker}',recovery.speaker)
  }
  if(recovery.category==='dialogue')return t(recovery.resolved?'video.recovery.dialogue':'video.recovery.pendingDialogue')
  if(recovery.category==='cast')return t(recovery.resolved?'video.recovery.cast':'video.recovery.pendingCast')
  if(!recovery.resolved)return t(recovery.category==='action'?'video.recovery.pendingAction':
    recovery.category==='brief'?'video.recovery.pendingBrief':'video.recovery.pendingSpeaker')
  return t('video.recovery.'+recovery.category as 'video.recovery.action'|'video.recovery.brief'|'video.recovery.speaker')
}

export function VideoPendingReviewRow({ review,nodeKey,t }:{
  review: VideoPendingReview
  nodeKey: string
  t: ChatViewSlotProps['t']
}){
  const checks=review.checks.map(check=>t('video.reviewPending.'+check as
    'video.reviewPending.picture'|'video.reviewPending.speech'|'video.reviewPending.margin')).join(', ')
  return <details className={css.videoReviewPendingRow} data-review-pending data-chat-anchor-key={nodeKey}>
    <summary className={css.toggle} title={t('video.recovery.details')}>
      <ToolActivityIcon />
      <span className={css.receipt}>
        <span className={css.videoReviewPendingLabel}>{t('video.reviewPending.label')}</span>
        {' · '}<span>{t('video.reviewPending.shot').replace('{shot}',String(review.shot))}</span>
        {' · '}{t('video.reviewPending.findings')}: {checks}.
      </span>
      <ToolActivityChevron open={false} />
    </summary>
    <div className={css.videoReviewPendingEvidence}>{review.evidence.replace(/^Error:\s*/u,'')}</div>
  </details>
}

function ToolActivityGroup({
  items, anchorKey, t, ...seatProps
}: {
  readonly items: readonly ActivityItem[]
  readonly anchorKey: string | undefined
  readonly t: ChatViewSlotProps['t']
} & SeatProps) {
  const [open, setOpen] = useState(false)
  const liveTools = items.filter((item): item is Extract<ActivityItem, { kind: 'node' }> =>
    item.kind === 'node' && item.liveTool)
  const history = items.filter(item => item.kind !== 'node' || !item.liveTool)
  const hasHistory = history.length > 0
  // The collapsed group stands in for its first hidden row during scroll recovery.
  // A mounted row owns its own anchor so geometry lookups find exactly one element.
  const anchorIsMounted = anchorKey !== undefined && items.some(item =>
    item.kind === 'node' && item.key === anchorKey && (item.liveTool || open))
  const receipts = history.flatMap(item =>
    item.kind === 'node' && item.receipt !== undefined ? [item.receipt] : [])
  const latest = receipts.at(-1)
  const previousErrors = receipts.slice(0, -1).filter(item => item.failed).length
  const recovered = new Map<string,string[]>()
  for (const item of history) {
    if (item.kind!=='node'||!item.receipt?.recovery) continue
    const key=recoveryKey(item.receipt.recovery)
    const items=recovered.get(key)??[]
    items.push(item.key)
    recovered.set(key,items)
  }
  const uncertain = receipts.slice(0, -1).some(item => item.proof === 'activity.unconfirmed')
  const resolvedCount = new Set(receipts.flatMap(item=>item.recovery?.resolved?[recoveryKey(item.recovery)]:[])).size
  const groupTitle = t(history.every(item => item.kind === 'reasoning') ? 'context.analysis' : 'context.tools')
  const connector = latest === undefined ? null : connectorReceipt(latest.toolName)
  const latestLabel = latest?.pendingReview?t('video.reviewPending.label'):
    latest?.recovery?recoveryLabel(latest.recovery,t):t(activityReceiptKey(latest?.activity))
  const recoveryCountLabel=resolvedCount>0
    ?t(resolvedCount===1?'video.recovery.one':'video.recovery.count').replace('{count}',String(resolvedCount)):undefined

  return (
    <div
      className={css.group}
      data-chat-flow-kind="tool-activity"
      data-chat-anchor-key={anchorIsMounted ? undefined : anchorKey}
    >
      {liveTools.map(item => (
        <div key={`live:${item.key}`} className={css.liveTool} data-testid="live-tool-activity">
          <ChatNodeSeat
            nodeKey={item.key}
            t={t}
            {...seatProps}
          />
        </div>
      ))}
      {hasHistory && (
        <button
          type="button"
          className={css.toggle}
          aria-expanded={open}
          aria-label={groupTitle}
          title={groupTitle}
          onClick={() => { setOpen(value => !value) }}
        >
          <ReceiptIcon provider={connector?.provider} />
          {latest === undefined ? <span>{groupTitle}</span> : (
            <span className={css.receipt} data-testid="tool-activity-receipt">
              {connector ? <>{connector.provider} · {connector.action}{receipts.length > 1 && <> · {receipts.length}</>}</>
                : receipts.length === 1
                  ? t('activity.latestOne', { action: latestLabel })
                  : t('activity.latest', { count: receipts.length, action: latestLabel })}
              {recoveryCountLabel && <> · {recoveryCountLabel}</>}
              {latest.proof ? <> · {t(latest.proof)}</> : latest.failed && <> · {t('activity.failed')}</>}
              {uncertain ? <> · {t('activity.priorUnknown')}</>
                : previousErrors > 0 && <> · {t('activity.priorErrors', { count: previousErrors })}</>}
            </span>
          )}
          <ToolActivityChevron open={open} />
        </button>
      )}
      {open && hasHistory && (
        <div className={css.body}>
          {history.map((item, index) => item.kind === 'node'
            ? item.receipt?.pendingReview ? (
              <VideoPendingReviewRow key={item.key} review={item.receipt.pendingReview} nodeKey={item.key} t={t} />
            ) : item.receipt?.recovery ? recovered.get(recoveryKey(item.receipt.recovery))?.[0]===item.key && (
              <details key={item.key} className={css.videoReviewPendingRow} data-chat-anchor-key={item.key}>
                <summary className={css.toggle} title={t('video.recovery.details')}>
                  <ToolActivityIcon />
                  <span className={css.receipt}>
                    <span className={item.receipt.recovery.resolved?css.videoRecoveryResolved:css.videoReviewPendingLabel}>
                      {item.receipt.recovery.resolved?<>✓ {t('video.recovery.resolved')}</>:t('video.reviewPending.label')}
                    </span>
                    {' · '}{recoveryLabel(item.receipt.recovery,t)}
                  </span>
                  <ToolActivityChevron open={false} />
                </summary>
                <div className={css.videoReviewPendingEvidence}>
                  {recovered.get(recoveryKey(item.receipt.recovery))?.map(key=>
                    <ChatNodeSeat key={key} nodeKey={key} t={t} {...seatProps} />)}
                </div>
              </details>
            ) : (
              <ChatNodeSeat
                key={item.key}
                nodeKey={item.key}
                t={t}
                {...seatProps}
              />
            )
            : (
              <ReasoningRow
                key={item.key}
                text={item.text}
                running={item.running}
                activitySummary={precedingActivitySummary(history, index, t)}
                t={t}
              />
            ))}
        </div>
      )}
    </div>
  )
}

/** Turn-level model activity label retained across first-token, tool, and streaming phases. */
/** Measure elapsed against the owning tool result, never the start of its last phase. */
export function videoTimingElapsedMs(row: NonNullable<MediaPreviewData['progress']>,
  running: boolean, now: number, terminalAt?: number): number | undefined {
  const end = !running && terminalAt !== undefined && terminalAt >= row.phaseAt
    ? terminalAt : running ? now : row.phase==='done' ? row.phaseAt : undefined
  return end===undefined ? undefined : Math.max(0,end-row.startedAt)
}

function VideoTimingGlyph({ kind }:{ kind:NonNullable<MediaPreviewData['progress']>['phase']|'elapsed'|'remaining' }){
  const paths={
    references:'M5 15H3V5h12v2 M7 8h10v10H7z M8 15l3-3 2 2 1-1 2 2',
    rendering:'M3 7h10v9H3z M13 10l4-2v7l-4-2 M6 4h4',
    review:'M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5z M10 8v4m-2-2h4',
    assembly:'M3 5h14v10H3z M3 8h14 M7 5v3m6-3v3 M8 11h4',
    done:'M4 10l4 4 8-8',
    elapsed:'M10 6v4l2.7 1.7 M10 3a7 7 0 1 1 0 14 7 7 0 0 1 0-14z',
    remaining:'M5 3h10M5 17h10 M6 3v2l4 5-4 5v2 M14 3v2l-4 5 4 5v2',
  } as const
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 20 20" fill="none"
    stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[kind]} />
  </svg>
}

export function VideoTiming({ preview,live,t,terminalAt }:{
  preview: MediaPreviewData
  live: boolean
  t: ChatViewSlotProps['t']
  terminalAt?: number | undefined
}){
  const [now,setNow]=useState(Date.now)
  const row=preview.progress
  const running=live && row?.phase!=='done'
  useEffect(()=>{
    if(!running)return
    setNow(Date.now())
    const timer=setInterval(()=>setNow(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[running])
  if(!row)return null
  const shot=preview.ordinal+'/'+preview.total
  const phase=t(`video.timing.${row.phase}` as const).replace('{shot}',shot)
  const stepLabel=row.phase==='rendering'&&Number.isInteger(row.step)&&Number.isInteger(row.steps)
    ?' · '+t('video.timing.step').replace('{step}',String(row.step)).replace('{steps}',String(row.steps)):''
  const elapsedMs=videoTimingElapsedMs(row,running,now,terminalAt)
  const elapsed=elapsedMs===undefined?undefined:formatRunDuration(elapsedMs,t)
  const phaseSeconds=Math.max(0,(now-row.phaseAt)/1000)
  const estimate=running&&row.phase==='rendering'&&row.estimate&&phaseSeconds<row.estimate.activeSeconds
    ? formatRunDuration((row.estimate.renderSeconds-phaseSeconds)*1000,t):undefined
  const prefix=!running&&row.phase!=='done'?t('video.timing.lastPhase')+' ':''
  const elapsedLabel=t(row.scope==='turn'?'video.timing.elapsed':'video.timing.elapsedProduction')
  const etaLabel=t('video.timing.eta')
  return <div className={css.videoTiming} data-phase={row.phase} data-live={running || undefined}>
    <span className={css.videoTimingIdentity}>
      <span className={css.videoTimingIcon}><VideoTimingGlyph kind={row.phase} /></span>
      <span role="status" className={css.videoTimingPhase}>{prefix}{phase}{stepLabel}</span>
    </span>
    {(elapsed !== undefined || estimate) && <span className={css.videoTimingMetrics}>
      {elapsed !== undefined && <span role="timer" className={css.videoTimingElapsed} aria-label={elapsedLabel} title={elapsedLabel}>
        <VideoTimingGlyph kind="elapsed" />
        <span className={css.videoTimingMetricLabel}>{t('video.timing.elapsedShort')}</span>
        <strong>{elapsed}</strong>
      </span>}
      {estimate && <span role="note" className={css.videoTimingEstimate} title={etaLabel} aria-label={etaLabel}>
        <VideoTimingGlyph kind="remaining" />
        <span className={css.videoTimingMetricLabel}>{t('video.timing.remainingShort')}</span>
        <strong>≈ {estimate}</strong>
      </span>}
    </span>}
  </div>
}

/** Keep mascot props tied to the current owning video tool, not stale previews or model prose. */
export function activeVideoMascotPhase(items: readonly FlowItem[]): FinixMediaPhase | undefined {
  const owned=items.findLast(item=>item.kind==='media-timing'&&item.live)
  const phase=owned?.kind==='media-timing'?owned.preview.progress?.phase:undefined
  return phase==='done'?undefined:phase
}

export function TurnStatus({ startTime, progress, expiresAfterMs, t, centered = false, observedUrl, hideClock = false, videoPhase }: {
  /** The running turn's logged `turn/start` time; null falls back to mount
   *  time when that boundary is outside the window. */
  readonly startTime: number | null
  /** Safe phase and activity derived from the current chat projection. */
  readonly progress: TurnProgress
  /** Optional age ceiling for admission-only feedback. */
  readonly expiresAfterMs: number | null
  /** Use the reference hero-like position only for the first unfinished reply. */
  readonly centered?: boolean
  readonly observedUrl?: string | undefined
  readonly hideClock?: boolean
  readonly videoPhase?: FinixMediaPhase | undefined
  /** The owning view's locale seat. */
  readonly t: ChatViewSlotProps['t']
}) {
  const [expanded, setExpanded] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const [targets, setTargets] = useState<{ composer?: HTMLTextAreaElement; activity?: HTMLElement }>({})
  useEffect(() => {
    if (!expanded) return
    const root = panel.current?.closest('[data-conversation-scroll]')
    const composer = root?.querySelector<HTMLTextAreaElement>('[data-composer-seat] textarea:not(:disabled)')
    const activity = root?.querySelectorAll<HTMLElement>('[data-chat-flow-kind="tool-activity"]')
    const last = progress.operations ? activity?.item(activity.length - 1) : null
    setTargets({ ...(composer ? { composer } : {}), ...(last ? { activity: last } : {}) })
  }, [expanded, progress.operations, progress.activity])
  const [mountedAt] = useState(() => Date.now())
  const anchor = startTime ?? mountedAt
  const [elapsedMs, setElapsedMs] = useState(() => Math.max(0, Date.now() - anchor))
  useEffect(() => {
    const tick = (): void => {
      setElapsedMs(Math.max(0, Date.now() - anchor))
    }
    tick()
    const id = setInterval(tick, 1000)
    return () => { clearInterval(id) }
  }, [anchor])
  const statusKey = progress.activity === 'generating-image'
    ? 'status.generatingImage'
    : progress.activity === 'searching'
      ? 'status.searching'
      : progress.activity === 'browsing'
        ? 'status.browsing'
        : progress.activity === 'reading'
          ? 'status.reading'
          : progress.activity === 'writing'
            ? 'status.writing'
            : progress.activity === 'executing'
              ? 'status.executing'
              : progress.phase === 'running-tools'
                ? 'status.runningTools'
                : progress.phase === 'verifying'
                  ? 'status.verifying'
                  : progress.phase === 'preparing'
                    ? 'status.preparing'
                    : 'status.thinking'
  const waiting = elapsedMs >= 30_000 && (progress.phase === 'thinking' || progress.phase === 'preparing')
  const videoStatusKey = progress.detail === 'local_video_generation' ? 'status.generatingVideo'
    : progress.detail === 'local_video_status' ? 'status.checkingVideo' : undefined
  const plan = progress.phase === 'preparing' ? progress.plan : undefined
  const recentReasoning = progress.phase === 'thinking' && progress.reasoningActivityAt !== undefined
    && Date.now() - progress.reasoningActivityAt < 20_000
  const message = t(videoStatusKey ?? plan ?? statusKey)
  const showWait = waiting && !recentReasoning && !progress.operations && !plan && !videoStatusKey
  const label = progress.operations ? message + ' · ' + t('status.operations') + ' ' + progress.operations
    : showWait ? t(progress.phase === 'preparing' ? 'status.awaitingFirst' : 'status.awaitingResult') : message
  const candidateSummary = progress.activity === 'thinking' ? progress.publicReasoningSummary : undefined
  const summaryAge = candidateSummary?.receivedAt === undefined ? 0 : Date.now() - candidateSummary.receivedAt
  // A validated summary belongs to the current reasoning block. Never invent a
  // sentence to fill the gap between summaries or erase the last real one just
  // because the CPU sidecar has not emitted a newer result yet.
  const publicSummary = candidateSummary
  const summaryStale = publicSummary !== undefined && summaryAge >= 24_000
  const quietModelPhase = (progress.activity === 'thinking' || progress.activity === 'preparing') && videoStatusKey === undefined
  const mediaPhase=videoPhase??(progress.detail==='local_video_generation'?'video':undefined)
  const showClock = !hideClock && (quietModelPhase || elapsedMs >= 15_000)
  const technicalTitle = progress.detail === undefined || progress.detail === ''
    ? label
    : `${label} · ${progress.detail}`
  if (expiresAfterMs !== null && elapsedMs >= expiresAfterMs) return null
  if (progress.activity === 'generating-image') {
    // Codex does not expose a measured completion percentage here. Use the
    // real elapsed duration and an indeterminate track, never a fabricated ETA.
    const duration = formatRunDuration(elapsedMs, t)
    return (
      <div className={chatCss.imageGenerationCard}
        data-chat-flow-kind="image-generation-progress"
        data-activity="generating-image"
        role="status" aria-label={label}>
        <div className={chatCss.imageGenerationPreview} aria-hidden="true">
          <LivingMascot pose="paint" activity={progress.activity} toolName={progress.detail} />
        </div>
        <div className={chatCss.imageGenerationContent}>
          <div className={chatCss.imageGenerationHeader}>
            <strong>{label}</strong>
            <span className={chatCss.imageGenerationElapsed}>{duration}</span>
          </div>
          <div className={chatCss.imageGenerationTrack}
            role="progressbar" aria-label={t('image.progressInFlight')}
            aria-valuetext={t('image.progressInFlight')}>
            <span aria-hidden="true" />
          </div>
          <span className={chatCss.imageGenerationRemaining}>
            {t('image.progressElapsed', { duration })}
          </span>
          <span className={chatCss.imageGenerationNote}>{t('image.progressUnknown')}</span>
        </div>
      </div>
    )
  }
  return (
    <div
      ref={panel}
      className={chatCss.turnStatus + ' ' + chatCss.livingStatus}
      data-centered={centered ? 'true' : undefined}
      data-phase={progress.phase}
      data-activity={progress.activity}
      data-public-progress={publicSummary !== undefined ? 'true' : undefined}
      data-summary-stale={summaryStale ? 'true' : undefined}
      role="status"
      aria-live="polite"
      title={publicSummary?.title ?? technicalTitle}
    >
      <button type="button" className={chatCss.finixActivityButton} aria-expanded={expanded}
        aria-label={t('status.activityDetails')} title={t('status.activityDetails')}
        onClick={() => setExpanded(value => !value)}>
        <LivingMascot pose={mascotPose(progress)} activity={progress.activity} toolName={progress.detail} observedUrl={observedUrl}
          mediaPhase={mediaPhase} />
      </button>
      {expanded && <span className={chatCss.finixActivityDetails}>
        <span>{t(statusKey)}</span>
        {progress.operations !== undefined && <span>{t('status.operations')} · {progress.operations}</span>}
        <span aria-live="off">{formatRunDuration(elapsedMs, t)}</span>
        {targets.activity && <button type="button" onClick={() => targets.activity?.scrollIntoView({ block: 'center' })}>
          {t('status.viewActivity')}
        </button>}
        {targets.composer && <button type="button" onClick={() => {
          targets.composer?.focus()
          setExpanded(false)
        }}>{t('status.steer')}</button>}
      </span>}
      {publicSummary !== undefined ? (
        <span className={chatCss.turnStatusText} style={{ flex: '0 1 auto', whiteSpace: 'normal', lineHeight: 1.35 }}>
          {summaryStale && <span>{t('status.lastPublicSummary')}: </span>}
          <span>{finixSummary(publicSummary.paragraph)}</span>
        </span>
      ) : expanded ? null : quietModelPhase && !plan ? (
        progress.operations === undefined ? null : <span className={chatCss.turnStatusText}>{t('status.operations')} {progress.operations}</span>
      ) : (
        <span className={chatCss.turnStatusText}
          style={plan || progress.operations || waiting ? { flex: '0 1 auto', whiteSpace: 'normal', lineHeight: 1.35 } : undefined}>
          {label.startsWith('Phoenix ') || label.startsWith('PHOENIX ')
            ? <><strong className={chatCss.turnStatusBrand}>{label.split(' ')[0]}</strong>{label.slice(label.indexOf(' '))}</>
            : label}
        </span>
      )}
      {showClock && !expanded && (
        <span className={chatCss.turnStatusClock} aria-hidden>
          {formatRunDuration(elapsedMs, t)}
        </span>
      )}
    </div>
  )
}

/**
 * Return whether the reader is close enough to the live activity tail to resume following.
 * @param scrollTop - Current scroll offset of the sidecar's own scrollport.
 * @param scrollHeight - Total height of the sidecar's transcript.
 * @param clientHeight - Visible height of the sidecar.
 * @returns True when the newest visible text is at most 48px away.
 */
export function isAtActivityTail(scrollTop: number, scrollHeight: number, clientHeight: number): boolean {
  return Math.max(0, scrollHeight - clientHeight - scrollTop) <= 48
}


/** "Ahora no" is an explicit user choice; detection polling must not undo it. */
const dismissedSecureOrigins = new Map<string, Set<string>>()
function secureDismissStorageKey(sessionId: string): string {
  return 'phoenix:secure-ask-dismissed:' + sessionId
}
/** Read dismissal per conversation and site, including after re-mounts/reloads. */
export function isSecureAskDismissed(sessionId: string, origin: string): boolean {
  if (dismissedSecureOrigins.get(sessionId)?.has(origin)) return true
  try {
    const raw = window.sessionStorage.getItem(secureDismissStorageKey(sessionId))
    const saved: unknown = raw === null ? [] : JSON.parse(raw)
    return Array.isArray(saved) && saved.includes(origin)
  } catch { return false }
}
/** Explicitly reopening a panel is the only way to clear its dismissal. */
export function setSecureAskDismissed(sessionId: string, origin: string, dismissed: boolean): void {
  const current = dismissedSecureOrigins.get(sessionId) ?? new Set<string>()
  if (dismissed) current.add(origin)
  else current.delete(origin)
  dismissedSecureOrigins.set(sessionId, current)
  try {
    const raw = window.sessionStorage.getItem(secureDismissStorageKey(sessionId))
    const saved: unknown = raw === null ? [] : JSON.parse(raw)
    const updated = new Set<string>(Array.isArray(saved)
      ? saved.filter((entry): entry is string => typeof entry === 'string') : [])
    if (dismissed) updated.add(origin)
    else updated.delete(origin)
    window.sessionStorage.setItem(secureDismissStorageKey(sessionId), JSON.stringify([...updated]))
  } catch { /* In-memory fallback still prevents reopening during this chat. */ }
}

/** Release only the Chromium child belonging to this chat, not other conversations. */
export async function releaseMiniBrowserSession(sessionId: string): Promise<boolean> {
  if (!/^[A-Za-z0-9._:-]{1,256}$/u.test(sessionId)) return false
  try {
    const response = await fetch('/phoenix-mini-browser/action', {
      method: 'POST', cache: 'no-store', keepalive: true,
      headers: { 'content-type': 'application/json', 'x-phoenix-mini-browser': '1' },
      body: JSON.stringify({ type: 'release-session', sessionId }),
    })
    return response.ok
  } catch { return false }
}

/** Same real transcript seats as the ordinary chat, inside the temporary sidecar. */
function BrowserWorkspace({
  items, live, active, selected, onActivate, seatProps, turnStatus, tabId, sourceUrl, sessionId, inputActions,
  onSecureLoginRequest, secureLoginRequestEpoch, onPageChange,
  pinned, onPinChange, onClose,
}: {
  readonly items: readonly FlowItem[]
  readonly sessionId: string
  readonly inputActions: ChatViewSlotProps['inputActions']
  readonly live: boolean
  readonly active: boolean
  readonly selected: boolean
  readonly tabId?: string
  readonly sourceUrl?: string
  readonly onSecureLoginRequest: (request: SecureLoginTarget | null) => boolean
  readonly secureLoginRequestEpoch: number
  readonly onPageChange: (page: { title: string; url: string } | null) => void
  readonly onActivate: () => void
  readonly pinned: boolean
  readonly onPinChange: (value: boolean) => void
  readonly onClose: () => void
  readonly seatProps: SeatProps
  readonly turnStatus: ToolActivityFlowProps['turnStatus']
}) {
  const [page, setPage] = useState<{ title: string; url: string } | null>(null)
  const [savedAccessNotice, setSavedAccessNotice] = useState<SavedAccessNotice | null>(null)
  const handleSecureRequest = useCallback((request: SecureLoginTarget | null) => {
    const accepted = onSecureLoginRequest(request)
    if (accepted && request !== null && (request.explicit || (request.formObserved === true && !request.automatic))) onPinChange(true)
  }, [onPinChange, onSecureLoginRequest])
  const handleSavedAccessNotice = useCallback((next: SavedAccessNotice | null) => {
    setSavedAccessNotice(previous => previous?.origin === next?.origin && previous?.phase === next?.phase
      ? previous : next)
  }, [])
  const handlePageChange = useCallback((next: { title: string; url: string } | null): void => {
    setPage(next)
    onPageChange(next)
  }, [onPageChange])
  // The browser and Kira replies share ONLY the conversation response area.
  // The composer and the PHOENIX shell never move or reserve a second column.
  const showSidecar = live || savedAccessNotice !== null
  const visibleDock = hasNavigatedWebPage(page) && selected
  const activityRef = useRef<HTMLDivElement | null>(null)
  const followingRef = useRef(true)
  const [following, setFollowing] = useState(true)
  const deliveredTopRef = useRef(0)

  // The sidecar is an independent scrollport. The outer ChatView's bottom
  // follower cannot follow streamed messages inside this nested overflow pane.
  useEffect(() => {
    if (!live) return
    const scrollport = activityRef.current
    if (scrollport === null) return
    const followLatest = (): void => {
      if (!followingRef.current) return
      scrollport.scrollTop = scrollport.scrollHeight
      deliveredTopRef.current = scrollport.scrollTop
    }
    const onScroll = (): void => {
      const floor = Math.max(0, scrollport.scrollHeight - scrollport.clientHeight)
      const movedByReader = Math.abs(scrollport.scrollTop - Math.min(deliveredTopRef.current, floor)) > 0.5
      if (movedByReader) {
        const atTail = isAtActivityTail(scrollport.scrollTop, scrollport.scrollHeight, scrollport.clientHeight)
        followingRef.current = atTail
        setFollowing(atTail)
      }
      deliveredTopRef.current = scrollport.scrollTop
    }
    scrollport.addEventListener('scroll', onScroll, { passive: true })
    // Character-data updates matter: streaming often extends an existing
    // assistant bubble without appending a new keyed React message.
    const mutations = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(followLatest)
    mutations?.observe(scrollport, { childList: true, subtree: true, characterData: true })
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(followLatest)
    resize?.observe(scrollport)
    followLatest()
    return () => {
      mutations?.disconnect()
      resize?.disconnect()
      scrollport.removeEventListener('scroll', onScroll)
    }
  }, [live])

  const returnToLatest = (): void => {
    const scrollport = activityRef.current
    if (scrollport === null) return
    followingRef.current = true
    setFollowing(true)
    scrollport.scrollTop = scrollport.scrollHeight
    deliveredTopRef.current = scrollport.scrollTop
  }

  const browserContent = (
    <div className={css.browserWorkspace} data-browser-workspace-active={visibleDock && (live || pinned) ? '' : undefined}
      data-browser-workspace-visible={visibleDock ? 'true' : undefined} data-browser-workspace={live && visibleDock ? '' : undefined}
      data-activity-open={showSidecar ? 'true' : undefined} data-chat-flow-kind="browser-workspace">
      <div className={css.browserPane}>
        <MiniBrowser key={sessionId} sessionId={sessionId} requested active={active} compact
          pinned={pinned} onPinChange={onPinChange} onClose={onClose}
          {...sourceUrl === undefined ? {} : { sourceUrl }}
          {...tabId === undefined ? {} : { initialTabId: tabId }}
          onActivate={onActivate} autoScroll={false}
          onSecureLoginRequest={handleSecureRequest} onSavedAccessNotice={handleSavedAccessNotice}
          onPageChange={handlePageChange}
          secureLoginRequestEpoch={secureLoginRequestEpoch} />
      </div>
      {showSidecar && <aside className={css.activityPane} aria-label="Actividad del agente">
        <header className={css.activityHeader}>
          <strong>Actividad del agente</strong>
          <span className={css.livePill}><span aria-hidden="true" /> En vivo</span>
        </header>
        {sourceUrl !== undefined && (
          <div className={css.pageInfo} role="status">
            <span className={css.pageCaption}>Fuente de investigación</span>
            <span>
              La fuente consultada por fetch se abre por separado en Chromium. La vista no sustituye ni confirma el resultado de fetch.
            </span>
          </div>
        )}
        {page !== null && (
          <div className={css.pageInfo}>
            <span className={css.pageCaption}>Pestaña en uso</span>
            <strong title={page.title}>{page.title || 'Página actual'}</strong>
            <span className={css.pageUrl} title={page.url}>{page.url}</span>
          </div>
        )}
        {savedAccessNotice !== null && <div className={css.pageInfo} role="status" aria-live="polite">
          <strong>Kira · Acceso guardado</strong>
          <span>{savedAccessNotice.phase === 'using'
            ? 'Ya tengo un acceso registrado para ' + savedAccessNotice.origin + '. Voy a utilizarlo para iniciar sesión y comprobaré si la página confirma el acceso.'
            : savedAccessNotice.phase === 'available'
              ? 'Ya existe un acceso cifrado para ' + savedAccessNotice.origin + '. Lo conservaré y, cuando la página lo requiera, podré utilizarlo con la autorización correspondiente.'
              : savedAccessNotice.phase === 'related'
                ? 'Encontré un acceso cifrado de un módulo relacionado. La página principal utiliza otro dominio. Puedes autorizar su reutilización desde Acceso seguro sin escribir de nuevo la contraseña.'
                : savedAccessNotice.phase === 'vault-unavailable'
                  ? 'No pude consultar los accesos guardados para ' + savedAccessNotice.origin + '. No te pediré las credenciales otra vez hasta recuperar la bóveda.'
                  : 'Tengo un acceso registrado para ' + savedAccessNotice.origin + ', pero no puedo confirmar el inicio de sesión. Puedes revisar el acceso guardado.'}</span>
        </div>}
        <div ref={activityRef} className={css.activityMessages} aria-live="polite" aria-relevant="additions text">
          {items.map(item => (
            <Fragment key={item.key}>
              {item.kind === 'trading'
                ? <TradingDashboard initial={item.snapshot} />
                : item.kind === 'trading-market'
                  ? <TradingMarketChart symbols={[item.selection.symbol]} initialInterval={item.selection.interval} trades={[]} />
                  : item.kind === 'sports' || item.kind === 'oracle' || item.kind === 'healthia'
                    ? <EvidenceSurface kind={item.kind} blocks={item.blocks} inputActions={inputActions} />
                    : item.kind === 'node'
                      ? <ChatNodeSeat nodeKey={item.key} {...seatProps} />
                      : item.kind === 'activity'
                        ? <ToolActivityGroup items={item.items} anchorKey={item.anchorKey} {...seatProps} />
                        : item.kind === 'local-audio'
                          ? (seatProps.loadImage === undefined ? null
                            : <GeneratedAudio attachment={item.attachment} load={seatProps.loadImage} t={seatProps.t} />)
                          : item.kind === 'local-video'
                            ? (seatProps.loadImage === undefined ? null
                              : <GeneratedVideo attachment={item.attachment} load={seatProps.loadImage}
                                preview={item.preview} t={seatProps.t} />)
                            : item.kind === 'media-timing'
                              ? <VideoTiming preview={item.preview} live={item.live} terminalAt={item.terminalAt} t={seatProps.t} />
                              : item.kind === 'media-status'
                                ? <div role='status'>{item.text}</div>
                                : item.kind === 'local-image'
                                  ? <div data-chat-flow-kind="generated-image"><MarkdownText text={item.markdown} /></div>
                                  : item.kind === 'images'
                                    ? <div data-chat-flow-kind="generated-image">
                                      {item.previewLabel && <div className={css.referencePreviewHeader}><span className={css.videoTimingIcon}><VideoTimingGlyph kind="references" /></span><span>{seatProps.t('video.card.reference')}</span></div>}
                                      {seatProps.renderMessageImages({ images: item.images, align: 'start' })}
                                    </div>
                                    : item.kind === 'optimistic'
                                      ? <PendingSteeringBubble
                                        content={[{ type: 'text', text: item.text }]}
                                        renderMessageImages={seatProps.renderMessageImages}
                                        t={seatProps.t}
                                      />
                                      : null}
            </Fragment>
          ))}
        </div>
        <div className={css.activityFooter}>
          {turnStatus?.progress != null && (
            <TurnStatus startTime={turnStatus.startTime} progress={turnStatus.progress}
              expiresAfterMs={turnStatus.expiresAfterMs} t={seatProps.t} observedUrl={live && active ? page?.url : undefined}
              hideClock={items.some(item=>item.kind==='media-timing'&&item.live)} videoPhase={activeVideoMascotPhase(items)} />
          )}
        </div>
        {!following && <button type="button" className={css.followLatest}
          onClick={returnToLatest} aria-label="Ir a la última conversación de Kira">
          ↓ Ir a lo más reciente
        </button>}
      </aside>}
    </div>

  )
  return browserContent
}

/**
 * Render ordered chat nodes while collapsing model-internal/tool activity into one disclosure.
 * Visible assistant prose precedes its technical activity, and the running status precedes a trailing Tools group.
 * An ordinary locally admitted send stays at its send-time transcript boundary until its durable user/steering node arrives.
 * Running Tool rows stay live above the disclosure and join history once settled.
 * @param props - Ordered nodes plus the ordinary ChatNodeSeat owner/runtime props.
 * @returns The grouped transcript flow.
 */
export function ToolActivityFlow({
  nodes, optimisticSubmit, turnStatus, browserTurnOpen, sessionId, inputActions, stopDesktopTurn, ...seatProps
}: ToolActivityFlowProps) {
  const ordinaryFlow = useMemo(
    () => addDesktopCards(addBrowserCards(buildAnchoredFlow(nodes, optimisticSubmit), nodes), nodes),
    [nodes, optimisticSubmit],
  )
  const browserKeys = ordinaryFlow.filter(item => item.kind === 'browser').map(item => item.userKey)
  const [selectedBrowserKey, setSelectedBrowserKey] = useState<string | undefined>()
  const newestBrowserKey = browserKeys.at(-1)
  // A requested page or a fetch is NOT a Chromium session. Only a real
  // browser-tool invocation may open the dock automatically.
  const newestToolBackedBrowserKey = ordinaryFlow.flatMap(item => item.kind === 'browser' && item.toolBacked === true ? [item.userKey] : []).at(-1)
  const [lastBrowserKey, setLastBrowserKey] = useState<string | undefined>()
  const [verifiedMediaBrowserKey, setVerifiedMediaBrowserKey] = useState<string | undefined>()
  useEffect(() => {
    if (newestBrowserKey !== lastBrowserKey) {
      setLastBrowserKey(newestBrowserKey)
      setSelectedBrowserKey(newestBrowserKey)
    }
  }, [newestBrowserKey, lastBrowserKey])
  const activeBrowserKey = selectedBrowserKey ?? newestBrowserKey
  const latestDesktopKey = ordinaryFlow.filter(item => item.kind === 'desktop').at(-1)?.key
  const browserTurnRunning = browserTurnOpen ?? (turnStatus?.progress != null)
  // A later unrelated question must not resurrect a browser opened by an old turn.
  const newestRequestKey = ordinaryFlow.filter(item => item.kind === 'optimistic'
    || item.kind === 'node' && nodes.some(node => node.key === item.key
      && (node.kind === 'user' || node.kind === 'steering'))).at(-1)?.key
  const activeBrowserTurn = browserTurnRunning && newestBrowserKey !== undefined
    && newestBrowserKey === newestRequestKey && newestBrowserKey === newestToolBackedBrowserKey
  const [pinnedBrowserKey, setPinnedBrowserKey] = useState<string | undefined>()
  const [dismissedBrowserKey, setDismissedBrowserKey] = useState<string | undefined>()
  const [previewKey, setPreviewKey] = useState<string>()
  const previouslyActiveBrowser = useRef<string | undefined>(undefined)
  const visibleBrowserKey = activeBrowserTurn && dismissedBrowserKey !== newestBrowserKey
    ? newestBrowserKey : pinnedBrowserKey ?? verifiedMediaBrowserKey ?? previewKey
  // Secure Ask is a local human-only surface. Keep its state with the chat
  // flow so the form is a sibling of the browser workspace, never a child of
  // the browser image or the activity sidebar. It is not a ChatNode and is
  // never forwarded through inputActions or the ordinary transcript.
  const [secureRequest, setSecureRequest] = useState<SecureAskState | null>(null)
  const secureRequestRef = useRef<SecureAskState | null>(null)
  const [secureRequestEpoch, setSecureRequestEpoch] = useState(0)
  const clearSecureRequest = useCallback((dismiss: boolean): void => {
    const current = secureRequestRef.current
    if (current === null) {
      setSecureRequest(null)
      return
    }
    if (dismiss) setSecureAskDismissed(sessionId, current.target.origin, true)
    secureRequestRef.current = null
    setSecureRequestEpoch(value => value + 1)
    setSecureRequest(null)
  }, [sessionId])
  const handleBrowserSecureRequest = useCallback((browserKey: string, request: SecureLoginTarget | null): boolean => {
    if (request === null) {
      if (secureRequestRef.current?.browserKey === browserKey) clearSecureRequest(false)
      return false
    }
    if (request.explicit) setSecureAskDismissed(sessionId, request.origin, false)
    else if (isSecureAskDismissed(sessionId, request.origin)) return false
    const next = { browserKey, target: request } satisfies SecureAskState
    secureRequestRef.current = next
    setSecureRequest(next)
    return true
  }, [clearSecureRequest, sessionId])
  const handleBrowserPageChange = useCallback((browserKey: string, page: { title: string; url: string } | null): void => {
    setVerifiedMediaBrowserKey((current) => {
      if (page !== null && youtubeId(page.url) !== undefined) return browserKey
      return current === browserKey ? undefined : current
    })
  }, [])
  useEffect(() => {
    const current = secureRequestRef.current
    if (current !== null && current.browserKey !== visibleBrowserKey) clearSecureRequest(false)
  }, [clearSecureRequest, visibleBrowserKey])
  useEffect(() => {
    if (activeBrowserTurn) {
      setPreviewKey(undefined)
      // Optimistic admission alone does not replace a retained player because
      // the new browser has not become active yet.
      if (verifiedMediaBrowserKey !== undefined && verifiedMediaBrowserKey !== newestBrowserKey)
        setVerifiedMediaBrowserKey(undefined)
      previouslyActiveBrowser.current = newestBrowserKey
    }
    else if (!browserTurnRunning && previouslyActiveBrowser.current !== undefined) {
      // Keep a verified browser visible briefly so the reader can inspect or pin it.
      const retainedMedia = previouslyActiveBrowser.current === verifiedMediaBrowserKey
      if (pinnedBrowserKey === undefined && !retainedMedia && previouslyActiveBrowser.current !== dismissedBrowserKey)
        setPreviewKey(previouslyActiveBrowser.current)
      previouslyActiveBrowser.current = undefined
    }
  }, [activeBrowserTurn, browserTurnRunning, newestBrowserKey, pinnedBrowserKey, sessionId, verifiedMediaBrowserKey, dismissedBrowserKey])
  useEffect(() => {
    if (!previewKey || activeBrowserTurn || pinnedBrowserKey || verifiedMediaBrowserKey || dismissedBrowserKey === previewKey) return
    const timer = window.setTimeout(() => {
      setPreviewKey(undefined)
      void releaseMiniBrowserSession(sessionId)
    }, 45_000)
    return () => window.clearTimeout(timer)
  }, [activeBrowserTurn, sessionId, previewKey, pinnedBrowserKey, verifiedMediaBrowserKey, dismissedBrowserKey])
  useEffect(() => {
    setPreviewKey(undefined)
    setPinnedBrowserKey(undefined)
    setDismissedBrowserKey(undefined)
    setVerifiedMediaBrowserKey(undefined)
    previouslyActiveBrowser.current = undefined
    secureRequestRef.current = null
    setSecureRequest(null)
    setSecureRequestEpoch(value => value + 1)
  }, [sessionId])
  // Side-by-side content lives inside the message flow; not AppFrame.
  const flow = useMemo(() => {
    const grouped = activeBrowserTurn && newestBrowserKey !== undefined && visibleBrowserKey === newestBrowserKey
      ? groupActiveBrowserFlow(ordinaryFlow, newestBrowserKey, nodes)
      : ordinaryFlow
    // Keep every browser mounted under the SAME React key as the sidecar opens
    // and closes. Changing layouts must never recreate the CDP tab/session.
    return grouped.map(item => item.kind === 'browser'
      ? { kind: 'browser-workspace' as const, key: 'browser-workspace:' + item.userKey,
        userKey: item.userKey, ...(item.tabId === undefined ? {} : { tabId: item.tabId }),
        ...(item.sourceUrl === undefined ? {} : { sourceUrl: item.sourceUrl }),
        ...(item.retainMedia === true ? { retainMedia: true } : {}), live: false, items: [] }
      : item)
  }, [ordinaryFlow, newestBrowserKey, nodes, activeBrowserTurn, visibleBrowserKey])
  const hasBrowserWorkspace = flow.some(item => item.kind === 'browser-workspace' && item.live)
  const hasLiveVideoTiming = flow.some(item=>item.kind==='media-timing'&&item.live)
  const videoPhase=activeVideoMascotPhase(flow)
  // The screenshot-like centered preparation state is confined to a blank
  // conversation's first pending answer, never to a continuing transcript.
  const centeredPreparing = turnStatus?.progress?.phase === 'preparing'
    && nodes.filter(node => node.kind === 'user' || node.kind === 'steering').length <= 1
    && !nodes.some((node) => {
      const assistant = assistantData(node)
      return node.kind === 'hardness-artifact'
        || (assistant !== null && hasAssistantSurface(assistant))
    })
    && (nodes.some(node => node.kind === 'user' || node.kind === 'steering')
      || flow.some(item => item.kind === 'optimistic'))
  const statusBeforeIndex = turnStatus === undefined || flow.at(-1)?.kind !== 'activity'
    ? -1
    : flow.length - 1
  return (
    <>
      {flow.map((item, index) => (
        <Fragment key={sessionId + ':' + item.key}>
          {!hasBrowserWorkspace && turnStatus !== undefined && turnStatus.progress !== null && index === statusBeforeIndex && (
            <TurnStatus
              startTime={turnStatus.startTime}
              progress={turnStatus.progress}
              expiresAfterMs={turnStatus.expiresAfterMs}
              centered={centeredPreparing}
              hideClock={hasLiveVideoTiming} videoPhase={videoPhase}
              t={seatProps.t}
            />
          )}
          {item.kind === 'trading'
            ? <TradingDashboard initial={item.snapshot} />
            : item.kind === 'trading-market'
              ? <TradingMarketChart symbols={[item.selection.symbol]} initialInterval={item.selection.interval} trades={[]} />
              : item.kind === 'sports' || item.kind === 'oracle' || item.kind === 'healthia'
                ? <EvidenceSurface kind={item.kind} blocks={item.blocks} inputActions={inputActions} />
                : item.kind === 'desktop'
                  ? <DesktopLive sessionId={sessionId} running={browserTurnRunning}
                    active={item.key === latestDesktopKey} onTakeover={stopDesktopTurn} />
                  : item.kind === 'browser-workspace'
                    ? item.userKey === visibleBrowserKey
                      ? <BrowserWorkspace
                        sessionId={sessionId}
                        inputActions={inputActions}
                        live={item.live}
                        active={activeBrowserTurn || pinnedBrowserKey === item.userKey || previewKey === item.userKey}
                        items={item.items}
                        {...item.tabId === undefined ? {} : { tabId: item.tabId }}
                        {...item.sourceUrl === undefined ? {} : { sourceUrl: item.sourceUrl }}
                        selected={item.userKey === visibleBrowserKey || item.userKey === (pinnedBrowserKey ?? activeBrowserKey)}
                        onActivate={() => { setSelectedBrowserKey(item.userKey) }}
                        pinned={pinnedBrowserKey === item.userKey}
                        onPinChange={(value) => {
                          setPreviewKey(undefined)
                          setPinnedBrowserKey(value ? item.userKey : undefined)
                          if (!value && !activeBrowserTurn && item.userKey !== verifiedMediaBrowserKey)
                            void releaseMiniBrowserSession(sessionId)
                        }}
                        onSecureLoginRequest={request => handleBrowserSecureRequest(item.userKey, request)}
                        secureLoginRequestEpoch={secureRequestEpoch}
                        onPageChange={(page) => {
                          // Prompt intent is an eligibility guard; the page callback
                          // must still verify that Chromium reached a real watch URL.
                          if (item.retainMedia === true) handleBrowserPageChange(item.userKey, page)
                        }}
                        onClose={() => {
                          setPinnedBrowserKey(undefined)
                          setPreviewKey(undefined)
                          setDismissedBrowserKey(item.userKey)
                          setVerifiedMediaBrowserKey(current => current === item.userKey ? undefined : current)
                          void releaseMiniBrowserSession(sessionId)
                        }}
                        seatProps={seatProps}
                        turnStatus={turnStatus}
                      />
                      : null
                    : item.kind === 'node'
                      ? <ChatNodeSeat nodeKey={item.key} {...seatProps} />
                      : item.kind === 'optimistic'
                        ? (
                          <PendingSteeringBubble
                            content={[{ type: 'text', text: item.text }]}
                            renderMessageImages={seatProps.renderMessageImages}
                            t={seatProps.t}
                          />
                        )
                        : item.kind === 'local-audio'
                          ? (seatProps.loadImage === undefined ? null
                            : <GeneratedAudio attachment={item.attachment} load={seatProps.loadImage} t={seatProps.t} />)
                          : item.kind === 'local-video'
                            ? (seatProps.loadImage === undefined ? null
                              : <GeneratedVideo attachment={item.attachment} load={seatProps.loadImage}
                                preview={item.preview} t={seatProps.t} />)
                            : item.kind === 'media-timing'
                              ? <VideoTiming preview={item.preview} live={item.live} terminalAt={item.terminalAt} t={seatProps.t} />
                              : item.kind === 'media-status'
                                ? <div role='status'>{item.text}</div>
                                : item.kind === 'local-image'
                                  ? <div data-chat-flow-kind="generated-image"><MarkdownText text={item.markdown} /></div>
                                  : item.kind === 'images'
                                    ? (
                                      <div data-chat-flow-kind="generated-image">
                                        {item.previewLabel && <div className={css.referencePreviewHeader}><span className={css.videoTimingIcon}><VideoTimingGlyph kind="references" /></span><span>{seatProps.t('video.card.reference')}</span></div>}
                                        {seatProps.renderMessageImages({ images: item.images, align: 'start' })}
                                      </div>
                                    )
                                    : (
                                      <ToolActivityGroup
                                        items={item.items}
                                        anchorKey={item.anchorKey}
                                        {...seatProps}
                                      />
                                    )}
        </Fragment>
      ))}
      {secureRequest !== null && secureRequest.browserKey === visibleBrowserKey && (
        <div className={css.secureAskSlot} data-chat-flow-kind="secure-ask">
          <SecureAsk key={secureRequest.target.origin + ':' + secureRequest.target.tabId}
            target={secureRequest.target}
            onClose={() => {
              if (secureRequestRef.current !== null && sameSecureAskState(secureRequestRef.current, secureRequest)) clearSecureRequest(true)
            }}
            onSaved={() => {
              if (secureRequestRef.current !== null && sameSecureAskState(secureRequestRef.current, secureRequest)) clearSecureRequest(true)
            }} />
        </div>
      )}
      {!hasBrowserWorkspace && turnStatus !== undefined && turnStatus.progress !== null && statusBeforeIndex === -1 && (
        <TurnStatus
          startTime={turnStatus.startTime}
          progress={turnStatus.progress}
          expiresAfterMs={turnStatus.expiresAfterMs}
          centered={centeredPreparing}
          hideClock={hasLiveVideoTiming} videoPhase={videoPhase}
          t={seatProps.t}
        />
      )}
    </>
  )
}

// Preserve the topic of a validated summary and never invent milestones.
function finixSummary(text: string): string {
  const lead: Record<string, string> = {
    Comparo: 'Estoy comparando', Compruebo: 'Quiero comprobar bien',
    Reviso: 'Déjame revisar con calma', Analizo: 'Estoy mirando de cerca',
    Verifico: 'Voy a verificar con cuidado', Considero: 'Estoy teniendo en cuenta',
    Evalúo: 'Estoy valorando', Calculo: 'Estoy calculando',
  }
  return text.replace(/^[A-Z]\p{Ll}+(?= (?:el|la|los|las|un|una) [^.!?\n]+\.$)/u, verb => lead[verb] ?? verb)
}
