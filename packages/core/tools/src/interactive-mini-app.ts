/** High-confidence presentation-only selection of an ordinary in-chat interactive mini-app. */
import { canvasEventBudget, isCanvasReceiptGuidance, MAX_CANVAS_RAW_EVENTS } from './canvas-receipt-window.ts'
import { nativeLengthFormIntent } from './native-length-form-intent.ts'

const REQUEST = new RegExp(
  String.raw`^¿?(?:(?:por favor[,\s]+|please\s+|quiero que\s+|puedes\s+|podrias\s+|me gustaria que\s+|can you\s+|could you\s+))?`
  + String.raw`(?:crea(?:me|r)?|haz(?:me|lo|la|er|gas)?|disena(?:me|r)?|construye|genera(?:me|r)?|muestra(?:me)?|presenta(?:me)?|`
  + String.raw`dame|quiero(?:\s+(?:ver|probar))?|create|build|make|design|generate|show(?: me)?|give me|`
  + String.raw`i want(?: to (?:see|try))?)\s+`, 'u',
)
const EXPLAIN = /^(?:explica(?:me)?|explain(?: to me)?|ensename|teach me)\s+/u
const EXPLICIT_DEMO = new RegExp(
  String.raw`\b(?:con|mediante|usando|with|using)\s+(?:(?:una?|an?|the)\s+)?`
  + String.raw`(?:demostracion|demo|simulacion|simulation|demonstration|experiencia|experience)\s+interactiv[aoe]s?\b`, 'u',
)
const EXPLICIT_DEMO_EN = /\b(?:with|using)\s+(?:(?:an?|the)\s+)?interactive\s+(?:demo|simulation|demonstration|experience)\b/u
const DIRECT_APP = new RegExp(
  String.raw`^(?:(?:una?|an?|the|el|la|este|esta|this|nuevo|nueva|new|simple|pequeno|pequena|small|interactive|interactiv[ao])\s+){0,5}`
  + String.raw`(?:simulador|simulator|calculadora|calculator|mini[- ]?app|mini[- ]?aplicacion)\b`, 'u',
)
const INTERACTIVE = new RegExp(
  String.raw`\b(?:interactiv[aoe]s?|interactive|controles?|controls?|sliders?|deslizadores?|editable|ajustables?|adjustable|`
  + String.raw`animacion|animation|what[- ]if)\b`, 'u',
)
const EXPERIENCE = new RegExp(
  String.raw`\b(?:interfaz|interface|ui|simulador|simulator|calculadora|calculator|mini[- ]?app|experiencia|experience|simulacion|`
  + String.raw`simulation|demostracion|demonstration|demo|prototipo|prototype|visualizacion|visualization|visualisation)\b`, 'u',
)
const MUTABLE = new RegExp(
  String.raw`\b(?:pueda|puedo|permite|permit[ae]|can|let me|allows? me)\s+`
  + String.raw`(?:ajustar|cambiar|editar|mover|variar|controlar|explorar|pausar|reiniciar|`
  + String.raw`adjust|change|edit|move|vary|control|explore|pause|reset)\b`, 'u',
)
const DIFFERENT_SURFACE = new RegExp(
  String.raw`^(?:(?:una?|an?|the|el|la|este|esta|this|nuevo|nueva|new|simple|interactiv[ao]|interactive)\s+){0,5}`
  + String.raw`(?:grafico|grafica|chart|graph|dashboard|tablero|panel de datos|flujograma|diagrama de flujo|flowchart|workflow|flow|flujo|`
  + String.raw`pagina web|sitio web|webpage|website|landing page|web|videojuego|juego|game|modelo 3d|3d model|`
  + String.raw`escala clinica|clinical scale|`
  + String.raw`hoja de calculo|spreadsheet|informe|report|documento|document|articulo|article|blog|poster|cartel)\b`, 'u',
)
const SOURCE_ONLY = new RegExp(
  String.raw`\b(?:solo\s+(?:el\s+)?(?:codigo|texto)|(?:code|text) only|only (?:code|text)|`
  + String.raw`sin\s+(?:usar\s+)?(?:canvas|html|interfaz|vista previa|interaccion)|`
  + String.raw`without\s+(?:using\s+)?(?:canvas|html|interface|preview|interaction)|`
  + String.raw`no\s+(?:uses?\s+(?:el\s+)?(?:canvas|html)|crees|hagas)|do not\s+(?:use (?:canvas|html)|create|build))\b`, 'u',
)

/** Choose a functional mini-app schema only for a direct, bounded human request.
 * @param text - Original current user request, not tool content.
 * @returns A presentation hint, not permission, execution or a guarantee of correctness.
 */
export function interactiveMiniAppIntent(text: string): boolean {
  if (text.length === 0 || text.length > 4096 || nativeLengthFormIntent(text)) return false
  const request = text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim()
  if (SOURCE_ONLY.test(request) || /^(?:no|never|don't|do not)\b/u.test(request)) return false
  // Chinese requests can express the same direct deliverable without Latin word boundaries.
  if (/^(?:请|帮我)?(?:创建|制作|生成|设计|做一个|给我|展示)/u.test(request)) {
    return !/(?:流程图|工作流|网站|网页|游戏|三维模型|3d模型|数据仪表板|电子表格|临床量表|不要|仅代码|只要代码)/u.test(request)
      && (/(?:模拟器|计算器|小应用)/u.test(request)
        || /(?:交互式|可调整|可编辑)/u.test(request) && /(?:界面|演示|模拟|原型)/u.test(request))
  }
  if (EXPLAIN.test(request)) {
    return !/\b(?:como\s+(?:crear|hacer|disenar)|how to (?:create|build|make))\b/u.test(request)
      && (EXPLICIT_DEMO.test(request) || EXPLICIT_DEMO_EN.test(request))
  }
  const match = REQUEST.exec(request)
  if (!match) return false
  const subject = request.slice(match[0].length)
  if (DIFFERENT_SURFACE.test(subject) || /^(?:como|how to|que es|what is)\b/u.test(subject)) return false
  return DIRECT_APP.test(subject) || EXPERIENCE.test(subject) && (INTERACTIVE.test(subject) || MUTABLE.test(subject))
}

// Contextual revisions are deliberately narrower than first-time creation.
// They only offer the existing native Canvas schema, never execute or authorize it.
const REVISION = new RegExp(
  String.raw`(?:^|[.!?;:\n]\s*)(?:por favor[,\s]+|please\s+)?`
  + String.raw`(?:corrige|ajusta|mejora|repara|actualiza|revisa|fix|correct|adjust|improve|revise|update)\s+`
  + String.raw`(?:(?:tu|mi|la|el|esta|este|esa|ese|the|your|this|that)\s+)?`
  + String.raw`(?:(?:misma|mismo|anterior|previous|existing|same)\s+)?`
  + String.raw`(?:interfaz|interface|simulador|simulator|calculadora|calculator|mini[- ]?app|mini[- ]?aplicacion)\b`, 'u',
)
const DESTINATION = /\b(?:en|in|inside)\s+(?:el\s+|the\s+)?canvas\b/u
const OTHER_SURFACE = new RegExp(
  String.raw`\b(?:flujograma|diagrama de flujo|flowchart|workflow|flow|dashboard|tablero|pagina web|sitio web|website|webpage|`
  + String.raw`landing page|videojuego|game|modelo 3d|3d model|escala clinica|clinical scale|hoja de calculo|spreadsheet|`
  + String.raw`documento|document|informe|report|(?:nueva|otra|new) (?:tarea|solicitud|task|request))\b`, 'u',
)
const REVISION_NEGATED = new RegExp(
  String.raw`\b(?:no|nunca|never|do not|don't|sin|without)\s+(?:quiero que\s+|vuelvas a\s+|volver a\s+)?`
  + String.raw`(?:uses?|utilices?|usar|use|show|mostrar|muestres|entregar|entregues|deliver|canvas|vista previa|preview|`
  + String.raw`corrijas|corrigir|fix|revises|revise)\b`, 'u',
)
const CANVAS_REFUSAL = new RegExp(
  String.raw`\b(?:no\s+(?:quiero|deseo|prefiero)|(?:do not|don't|never)\s+(?:want|wish|prefer))\s+`
  + String.raw`(?:(?:to\s+)?(?:usar|utilizar|use|ver|see)\s+)?(?:el\s+|the\s+)?canvas\b`, 'u',
)
// An exact terminal network-only restriction does not deny Canvas presentation.
// Keep every other negation check on the complete request; mixed/ambiguous objects
// (including Internet plus Canvas) are not exempt.
const TERMINAL_NETWORK_ONLY = /(?:^|[.!?;:\n]\s*|\b(?:y|and)\s+)(?:no uses internet|do not use (?:the )?internet)\.?$/u
function revisionIntent(text: string): boolean {
  if (text.length === 0 || text.length > 4096) return false
  const request = text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim()
  return !SOURCE_ONLY.test(request) && !REVISION_NEGATED.test(request.replace(TERMINAL_NETWORK_ONLY, '')) && !CANVAS_REFUSAL.test(request) && !OTHER_SURFACE.test(request)
    && REVISION.test(request) && DESTINATION.test(request)
}
function eventRecord(raw: unknown): Record<string, unknown> | undefined {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined
}
function eventHuman(event: Record<string, unknown>): string | undefined {
  const data = eventRecord(event.data)
  if (event.type !== 'user/message' || eventRecord(data?.source)?.kind !== 'user' || !Array.isArray(data?.content)) return undefined
  const text = data.content.map(eventRecord).filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => String(block?.text)).join(' ')
  return text.length <= 4096 ? text : undefined
}
function number(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 }
/** Trusted originating session projection and exact current human claim. */
export interface CanvasRevisionContext {
  readonly events: readonly unknown[]
  readonly visibleSeqs: readonly number[]
  readonly currentHumanText: string
  readonly firstLiveSeq: number
  readonly currentTurn?: number
  /** Trusted registry claim at pre-step assembly, before AgentLoop appends its user/message surface event. */
  readonly claimedBeforeSurface?: true
}
/** Advertise Canvas on a clear revision of the immediately preceding native mini-app.
 * @param context - current same-session event/surface snapshot, not model arguments or replayed tool prose.
 * @returns true only for a bounded current human request with an unambiguous visible prior receipt.
 */
export function contextualCanvasRevisionIntent(context: CanvasRevisionContext): boolean {
  if (!revisionIntent(context.currentHumanText) || context.visibleSeqs.length > MAX_CANVAS_RAW_EVENTS) return false
  const events = context.events.slice(-MAX_CANVAS_RAW_EVENTS).map(eventRecord)
  if (events.some(event => !event || !number(event.seq))) return false
  let lastSeq = -1
  for (const event of events) { if (!event || !number(event.seq) || event.seq <= lastSeq) return false; lastSeq = event.seq }
  const currentStart = events.findLastIndex(event => event?.type === 'turn/start')
  if (currentStart < 1) return false
  const start = events[currentStart], currentTurn = eventRecord(start?.data)?.turn
  if (!number(start?.seq) || start.seq < context.firstLiveSeq || !number(currentTurn)
    || context.currentTurn !== undefined && context.currentTurn !== currentTurn) return false
  const visible = new Set(context.visibleSeqs)
  const current = events.slice(currentStart + 1)
  const currentHumans = current.filter(event => event?.type === 'user/message' && eventRecord(eventRecord(event.data)?.source)?.kind === 'user')
  if (current.some(event => event?.type === 'tool/call' || event?.type === 'turn/end')) return false
  // AgentLoop assembles the first wire offer immediately after the genuine inbox claim,
  // before appending the human surface event. Only its trusted host claim can cover this gap.
  if (currentHumans.length === 0) {
    if (context.claimedBeforeSurface !== true || context.currentTurn !== currentTurn || current.some(event => event?.type === 'user/message')) return false
  } else if (currentHumans.length !== 1 || !currentHumans[0] || !visible.has(Number(currentHumans[0].seq))
    || eventHuman(currentHumans[0]) !== context.currentHumanText) return false
  const endIndex = events.slice(0, currentStart).findLastIndex(event => event?.type === 'turn/end')
  const previousStart = events.slice(0, endIndex).findLastIndex(event => event?.type === 'turn/start')
  if (endIndex < 0 || previousStart < 0) return false
  const priorStart = events[previousStart]
  if (!number(priorStart?.seq) || priorStart.seq < context.firstLiveSeq) return false
  const priorTurn = eventRecord(events[previousStart]?.data)?.turn, ended = eventRecord(events[endIndex]?.data)
  if (!number(priorTurn) || priorTurn + 1 !== currentTurn || ended?.turn !== priorTurn
    || eventRecord(ended.reason)?.kind !== 'completed' || events.slice(endIndex + 1, currentStart).some(event =>
    event?.type === 'turn/start' || event?.type === 'user/message' || event?.type === 'tool/result')) return false
  if (!canvasEventBudget([
    { events: events.slice(previousStart, endIndex + 1), turn: priorTurn },
    { events: events.slice(endIndex + 1, currentStart) },
    { events: events.slice(currentStart), turn: currentTurn },
  ])) return false
  const previous = events.slice(previousStart + 1, endIndex)
  const previousHumans = previous.filter(event => event?.type === 'user/message' && eventRecord(eventRecord(event.data)?.source)?.kind === 'user')
  const human = previousHumans[0] && eventHuman(previousHumans[0])
  if (previousHumans.length !== 1 || !visible.has(Number(previousHumans[0]?.seq)) || human === undefined
    || OTHER_SURFACE.test(human.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase())
    || !interactiveMiniAppIntent(human) && !revisionIntent(human)) return false
  const results = previous.filter(event => event?.type === 'tool/result' && visible.has(Number(event.seq))
    && eventRecord(eventRecord(eventRecord(event.data)?.meta)?.artifact) !== undefined)
  // A receipt-backed mini-app presents its source file as well as its Canvas.
  // Accept at most that one companion, never an unrelated or ambiguous artifact.
  if (results.length < 1 || results.length > 2) return false
  const canvases = results.filter(result => eventRecord(eventRecord(eventRecord(result?.data)?.meta)?.artifact)?.mime === 'application/vnd.phoenix.canvas+html')
  if (canvases.length !== 1) return false
  const canvas = priorNativeArtifact(canvases[0], events, priorTurn, priorStart.seq, 'phoenix_canvas')
  if (!canvas || canvas.artifact.id !== `phoenix-canvas:${canvas.callId}` || canvas.artifact.executable !== true
    || typeof canvas.artifact.data !== 'string' || canvas.artifact.data.length === 0) return false
  if (results.length === 1) return true
  const companion = priorNativeArtifact(results.find(result => result !== canvases[0]), events, priorTurn, priorStart.seq, 'write')
  return companion !== undefined && exactCanvasCompanion(canvas, companion)
}

function priorNativeArtifact(result: Record<string, unknown> | undefined, events: readonly (Record<string, unknown> | undefined)[],
  turn: number, priorStartSeq: number, tool: 'write' | 'phoenix_canvas') {
  const resultData = eventRecord(result?.data), artifact = eventRecord(eventRecord(resultData?.meta)?.artifact)
  const message = eventRecord(resultData?.message), source = eventRecord(message?.source)
  const blocks = message?.content, block = Array.isArray(blocks) ? eventRecord(blocks[0]) : undefined
  const seqs = result?.sourceEventSeqs, callId = source?.callId
  if (result?.surfaceOp !== 'append' || resultData?.error !== undefined || resultData?.turn !== turn
    || !number(resultData.step) || source?.kind !== 'tool' || typeof callId !== 'string' || !artifact
    || !Array.isArray(blocks) || blocks.length !== 1 || block?.type !== 'tool-result' || block.isError !== false || block.toolCallId !== callId
    || !Array.isArray(seqs) || seqs.length !== 1 || !number(seqs[0]) || !number(result.seq)
    || seqs[0] <= priorStartSeq || seqs[0] >= result.seq) return undefined
  const calls = events.filter(event => event?.type === 'tool/call' && eventRecord(event.data)?.callId === callId)
  const matchingResults = events.filter(event => event?.type === 'tool/result'
    && eventRecord(eventRecord(eventRecord(event.data)?.message)?.source)?.callId === callId)
  const call = calls[0], callData = eventRecord(call?.data)
  if (calls.length !== 1 || matchingResults.length !== 1 || call?.seq !== seqs[0] || callData?.name !== tool
    || callData.turn !== turn || callData.step !== resultData.step) return undefined
  return { callId, callSeq: seqs[0], resultSeq: result.seq, step: resultData.step, arguments: callData.arguments, artifact, block }
}

const MAX_COMPANION_BYTES = 2 * 1024 * 1024
type PriorNativeArtifact = NonNullable<ReturnType<typeof priorNativeArtifact>>
function exactCanvasCompanion(canvas: PriorNativeArtifact, write: PriorNativeArtifact): boolean {
  const html = write.artifact.data, id = write.artifact.id
  if (write.resultSeq >= canvas.callSeq || write.step >= canvas.step || write.artifact.mime !== 'text/html'
    || typeof id !== 'string' || !id.startsWith('file:') || id.length > 512 || !/\.html?$/iu.test(id)
    || typeof html !== 'string' || html.length > MAX_COMPANION_BYTES || html !== canvas.artifact.data
    || Buffer.byteLength(html, 'utf8') > MAX_COMPANION_BYTES || typeof canvas.arguments !== 'string' || canvas.arguments.length > 4096
    || Buffer.byteLength(canvas.arguments, 'utf8') > 4096) return false
  let args: Record<string, unknown> | undefined
  try { args = eventRecord(JSON.parse(canvas.arguments) as unknown) } catch { return false }
  const receipt = args?.receipt_id
  if (!args || args.purpose !== 'mini-app' || Object.hasOwn(args, 'html') || Object.hasOwn(args, 'source_call_id')
    || Object.hasOwn(args, 'artifact_id') || typeof receipt !== 'string' || !/^canvas:[a-f0-9-]{36}$/u.test(receipt)) return false
  const nested = write.block.content
  if (!Array.isArray(nested) || nested.length > 16) return false
  const markers = nested.map(eventRecord).filter(block => block?.type === 'text' && typeof block.text === 'string'
    && block.text.startsWith('Canvas receipt: '))
  return markers.length === 1 && isCanvasReceiptGuidance(markers[0]?.text, receipt)
}
