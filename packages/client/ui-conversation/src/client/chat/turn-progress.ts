import type {
  ChatConversationViewNode, ConversationTimelineSnapshot, RunningToolCall, ToolCallBlock,
} from '@phoenix-ai/dsh-client-runtime/client'
import type { AssistantChatData, ToolChatData } from '../contract/chat-nodes.ts'
import { isRunningTool, isSettledTool } from '../contract/chat-nodes.ts'

/** High-level lifecycle label shown to the user. */
export type TurnPhase = 'preparing' | 'thinking' | 'running-tools' | 'verifying'

/** Visual activity used by the PHOENIX emblem. Every value comes from observed runtime state. */
export type TurnActivity =
  | 'preparing'
  | 'thinking'
  | 'searching'
  | 'browsing'
  | 'reading'
  | 'writing'
  | 'executing'
  | 'generating-image'
  | 'running-tools'
  | 'verifying'

/** Compact, truthful progress for the currently open turn. */
export interface TurnProgress {
  readonly reasoningActivityAt?: number
  readonly publicReasoningSummary?: import('./FinixSummaryDisclosure.tsx').FinixSummarySection
  readonly summaryIsLast?: true
  readonly operations?: number
  readonly plan?: 'status.createPlan'
    | 'status.compareRules' | 'status.researchPlan' | 'status.repairPlan' | 'status.reviewPlan' | undefined
  readonly phase: TurnPhase
  readonly activity: TurnActivity
  /** Current tool identity or validated native browser action. Raw arguments/results are never surfaced here. */
  readonly detail?: string
  /** Start time of the concrete activity, when the runtime exposes one. */
  readonly startedAt?: number
}

const IMAGE_CREATION_OBJECT = String.raw`(?:images?|photos?|pictures?|illustrations?|im[aá]genes?)\b`
const IMAGE_CREATION_ACTION = 'generate|generar|create|crear|render|edit|editar|upscale|transform|draw|dibujar'
const IMAGE_ACTION_FIRST = new RegExp(String.raw`\b(?:${IMAGE_CREATION_ACTION})\s+(?:an?\s+)?${IMAGE_CREATION_OBJECT}`, 'u')
const IMAGE_OBJECT_FIRST = new RegExp(
  String.raw`\b(?:images?|photos?|pictures?|im[aá]genes?)\s+`
  + String.raw`(?:gen|generation|generator|generate|generar|render|create|creation|edit|editing|upscale|transform)\b`,
  'u',
)

/**
 * Detect tools for image creation or editing, not search, read, or upload.
 * @param name - Tool identifier reported by the runtime.
 * @returns Whether the identifier represents image generation or editing.
 */
export function isImageGenerationTool(name: string): boolean {
  const normalized = name.toLowerCase().replace(/[_.:/-]+/gu, ' ').replace(/\s+/gu, ' ').trim()
  return /\b(?:text2im|img2img|imagegen|image2image|dall\s*e|imagen)\b/u.test(normalized)
    || IMAGE_ACTION_FIRST.test(normalized)
    || IMAGE_OBJECT_FIRST.test(normalized)
}

const TOOL_ACTIVITY_MATCHERS: readonly (readonly [TurnActivity, RegExp])[] = [
  ['verifying', /\b(vitest|test|tests|verify|verification|validate|validation|lint|typecheck|check)\b/],
  // Search wins before generic `web`, so web_search reports searching while browser_open stays browsing.
  ['searching', /\b(glob|grep|find|search|lookup|list files|scan)\b/],
  ['browsing', /\b(web|browser|url|http|https)\b/],
  ['reading', /\b(read|reader|fetch file|get file|open file|cat)\b/],
  ['writing', /\b(write|edit|patch|apply patch|create file|update file|delete file|move file|rename file)\b/],
  ['executing', /\b(bash|shell|terminal|exec|execute|run|command|powershell|spawn|npm|pnpm|node)\b/],
]

/** Resolve only the allowlisted operation selector of the native computer tool.
 * @param name - Observed tool identity.
 * @param argsRaw - Wire arguments; only the action enum is read, never text, URLs or credentials.
 * @returns A known browser operation, or undefined for all other calls.
 */
export function nativeBrowserAction(name: string, argsRaw?: string): string | undefined {
  if (name.toLowerCase() !== 'computer' || argsRaw === undefined || argsRaw.length > 65536) return undefined
  try {
    const value: unknown = JSON.parse(argsRaw)
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
    const action = (value as { action?: unknown }).action
    return typeof action === 'string' && /^(?:browser_open|browser_close|browser_back|browser_forward|browser_reload|browser_focus|browser_inspect|browser_fill_form|browser_click_text|browser_login)$/u.test(action) ? action : undefined
  } catch { return undefined }
}

/** Classify observed tool identity and the native computer action selector.
 * @param name - Observed tool identity.
 * @param argsRaw - Optional wire arguments for native computer action classification only.
 * @returns Observed activity; unknown operations retain the generic label.
 */
export function isLocalMediaInspectionTool(name: string): boolean {
  // The connector decodes stored media with FFmpeg, not a Chromium page.
  return /(?:^|__)video_media_inspect$/iu.test(name)
}

export function toolActivity(name: string, argsRaw?: string): TurnActivity {
  if (isLocalMediaInspectionTool(name)) return 'verifying'
  if (nativeBrowserAction(name, argsRaw) !== undefined) return 'browsing'
  if (isImageGenerationTool(name)) return 'generating-image'
  const normalized = name.toLowerCase().replace(/[_.:/-]+/g, ' ').replace(/\s+/g, ' ').trim()
  return TOOL_ACTIVITY_MATCHERS.find(([, pattern]) => pattern.test(normalized))?.[0] ?? 'running-tools'
}

/** Whether a tool belongs to the native MiniMax control flow. */
function isNativeVideoTool(name: string | undefined): boolean {
  return name === 'local_video_status' || name === 'local_video_generation'
}

/** Whether the immediately preceding operation is a settled native video call. */
export function isNativeVideoReceipt(block: ToolCallBlock): boolean {
  return isSettledTool(block) && isNativeVideoTool(block.call?.name)
}

/**
 * Keep provisional native video continuation prose out of the visible transcript.
 * @param data - Assistant step after a native video receipt in the same turn.
 * @returns Whether the dashboard should present tool activity instead of commentary.
 */
export function isNativeVideoContinuation(data: AssistantChatData): boolean {
  if (data.status === 'interrupted') return false
  let videoCall = false
  for (const block of data.blocks) {
    if (block.kind === 'tool-call') {
      if (block.name === '' && data.status === 'running') continue
      if (!isNativeVideoTool(block.name)) return false
      videoCall = true
    } else if (block.kind === 'text') {
      if (block.text.includes('```')) return false
    } else if (block.kind !== 'reasoning') {
      return false
    }
  }
  return data.status === 'running' || videoCall
}

/** Prefer the most recently started running child so Code Dispatch reports the work actually in flight. */
function latestRunningTool(block: ToolCallBlock): RunningToolCall | null {
  let latest = isRunningTool(block) ? block : null
  for (const child of block.subCalls) {
    const candidate = latestRunningTool(child)
    if (candidate !== null && (latest === null || candidate.time >= latest.time)) latest = candidate
  }
  return latest
}

function toolProgress(tool: RunningToolCall): TurnProgress {
  const activity = toolActivity(tool.name, tool.argsRaw)
  return {
    phase: activity === 'verifying' ? 'verifying' : 'running-tools',
    activity,
    detail: nativeBrowserAction(tool.name, tool.argsRaw) ?? tool.name,
    startedAt: tool.time,
  }
}

function nodeTurn(node: ChatConversationViewNode): number | undefined {
  return node.location.kind === 'turn' || node.location.kind === 'step'
    ? node.location.turn.turn
    : undefined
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
 * Derive a safe progress label from the existing chat projection.
 * Only the allowlisted native computer action selector is inspected; no raw arguments or result payloads are surfaced. Once
 * user-visible assistant output is the latest work in the open turn, technical
 * host settlement must not keep a stale preparing/thinking indicator alive.
 * @param timeline - current conversation timeline snapshot.
 * @param nodes - visible conversation nodes to classify.
 * @returns the current safe phase, or null when no turn is open or visible assistant output owns the tail.
 */
export function turnProgress(
  timeline: ConversationTimelineSnapshot,
  nodes: readonly ChatConversationViewNode[],
): TurnProgress | null {
  // Only the newest timeline turn may own the global activity indicator.
  // Older turns can remain transiently marked open while their close event is
  // settling; treating any open entry as current resurrects a false
  // "preparing/thinking" animation after the visible answer is already done.
  const latestTurnId = timeline.turnOrder.at(-1)
  if (latestTurnId === undefined) return null
  const turn = timeline.turns.get(latestTurnId)
  if (turn?.status !== 'open') return null

  const turnNodes = nodes.filter(node => nodeTurn(node) === turn.turn)
  const tools = turnNodes.filter(node => node.kind === 'tool-call')
  // Keep only the newest safe public section from this still-open turn. A
  // settled assistant step may own the most recent validated update.
  const summaryNode = [...turnNodes].reverse().find(node => node.kind === 'assistant-step'
    && (node.data as AssistantChatData).publicReasoningSummary !== undefined)
  const summaryData = summaryNode?.data as AssistantChatData | undefined
  const summary = summaryData?.publicReasoningSummary
  const withSummary = (progress: TurnProgress, isLast: boolean): TurnProgress => summary === undefined
    ? progress : { ...progress, publicReasoningSummary: summary, ...(isLast ? { summaryIsLast: true as const } : {}) }


  let runningTool: RunningToolCall | null = null
  for (const node of tools) {
    const candidate = latestRunningTool((node.data as ToolChatData).root)
    if (candidate !== null && (runningTool === null || candidate.time >= runningTool.time)) {
      runningTool = candidate
    }
  }
  if (runningTool !== null) return withSummary(toolProgress(runningTool), true)

  let assistantIndex = -1
  let toolIndex = -1
  for (let index = turnNodes.length - 1; index >= 0 && (assistantIndex < 0 || toolIndex < 0); index -= 1) {
    const node = turnNodes[index]
    if (node?.kind === 'assistant-step' && assistantIndex < 0) assistantIndex = index
    if (node?.kind === 'tool-call' && toolIndex < 0) toolIndex = index
  }

  const assistant = assistantIndex < 0 ? undefined : turnNodes[assistantIndex]
  if (assistant?.kind === 'assistant-step') {
    const data = assistant.data as AssistantChatData
    const lastBlock = data.blocks.at(-1)
    if (data.status === 'running' && (lastBlock?.kind === 'reasoning' || lastBlock?.kind === 'tool-call')) {
      return withSummary({
        phase: 'thinking', activity: 'thinking',
        ...lastBlock.kind !== 'reasoning' || data.reasoningActivityAt === undefined
          ? {} : { reasoningActivityAt: data.reasoningActivityAt },
      }, lastBlock.kind !== 'reasoning' || assistant !== summaryNode || data.publicReasoningSummaryPrevious === true)
    }
    const previous = turnNodes[toolIndex]
    const videoContinuation = previous?.kind === 'tool-call'
      && isNativeVideoReceipt((previous.data as ToolChatData).root)
      && isNativeVideoContinuation(data)
    if (!videoContinuation && assistantIndex > toolIndex && hasAssistantSurface(data)) return null
  }

  if (tools.length > 0) return withSummary({ phase: 'verifying', activity: 'verifying' }, true)
  return withSummary({ phase: 'preparing', activity: 'preparing' }, true)
}

/**
 * Show intent separately from assistant output, including strict JSON tasks.
 * @param text - Current user request.
 * @returns Localized plan key when the request matches a supported intent.
 */
export function taskIntent(text: string): TurnProgress['plan'] {
  const q = text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
  if (/\b(?:restricciones|constraints|subject to|minimizar|optimizar|minimize|maximize)\b/u.test(q)) return 'status.compareRules'
  // A negative instruction is not evidence of a research plan.
  const prohibitsSearch = new RegExp(
    /\b(?:no|sin|evita|do not|don't|without|never|avoid)\s+(?:\w+\s+){0,2}/u.source
    + /(?:busca\w*|investig\w*|navega\w*|search\w*|brows\w*|research)\b/u.source, 'u',
  ).test(q)
  if (!prohibitsSearch && /\b(?:investiga\w*|busca\w*|research|search|browse|navega\w*|noticias)\b/u.test(q)) return 'status.researchPlan'
  if (/\b(?:arregla\w*|repara\w*|fix|repair|corrige|debug)\b/u.test(q)) return 'status.repairPlan'
  if (/\b(?:crea(?:me|r)?|disena\w*|construye|desarrolla\w*|create|design|build|implementa?\w*)\b/u.test(q)) return 'status.createPlan'
  if (/\b(?:analiza\w*|revisa\w*|review|analyze|verifica\w*|comprueba)\b/u.test(q)) return 'status.reviewPlan'
  return undefined
}
