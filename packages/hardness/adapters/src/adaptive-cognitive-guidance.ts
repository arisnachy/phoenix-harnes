/** Deterministic request-scoped guidance for relevant HARDNESS cognitive work.
 * @module dsh-hardness-adapters/adaptive-cognitive-guidance
 */

import type { Agent } from '@phoenix-ai/dsh-agent'
import { inspectCognitiveReceipts } from './cognitive-execution.ts'
import { isContextualConversationFastPathText, isConversationalFastPathText } from '@phoenix-ai/dsh-agent'

/** Assembly values consumed by the adaptive cognitive-execution section. */
export interface AdaptiveCognitiveAssembly {
  /** Direct human text for the request being assembled, when present. */
  readonly incomingUserText?: string
  /** Provider selected for this assembly, when routing has resolved it. */
  readonly requestProvider?: string
  /** Agent whose scoped prompt is being assembled. */
  readonly agent?: Pick<Agent, 'options' | 'session'>
}

/** One dynamic prompt section supported by the system-prompt registrar. */
export interface AdaptiveCognitiveSection {
  /** Stable registry name. */
  readonly name: string
  /** Prompt order shared with the former static cognitive-execution section. */
  readonly order: number
  /** Rendered separately for each provider-aware prompt assembly. */
  readonly text: (assembly: AdaptiveCognitiveAssembly) => string
}

/** Structural registrar for the request-scoped cognitive section. */
export interface AdaptiveCognitivePromptRegistrar {
  /** Register one ordered section and return its disposer. */
  section: (section: AdaptiveCognitiveSection) => () => void
}

interface TurnSignals {
  readonly text: string
  readonly currentTurnFailed: boolean
}

interface CognitiveNeeds {
  readonly grounding: boolean
  readonly verification: boolean
  readonly recovery: boolean
  readonly caseSearch: boolean
  readonly contextRecovery: boolean
  readonly explicitExplore: boolean
  readonly promptExperiment: boolean
}

function activeTurnSignals(agent: Pick<Agent, 'session'> | undefined): TurnSignals {
  if (agent === undefined) return { text: '', currentTurnFailed: false }
  let text: string | undefined
  let failed = false
  const hasCurrentTurn = agent.session.events.findLast((event) => {
    if (event.type === 'turn/start') {
      return true
    }
    if (text === undefined && event.type === 'user/message' && event.data.source.kind === 'user') {
      text = event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join(' ')
    }
    if (!failed && event.type === 'tool/result') {
      failed = event.data.error !== undefined || event.data.message.content.some(block => block.isError === true)
    }
    if (!failed && event.type === 'assistant/chunk') {
      failed = event.data.chunk.type === 'finish' && event.data.chunk.reason.kind === 'error'
    }
    return false
  }) !== undefined
  return hasCurrentTurn ? { text: text ?? '', currentTurnFailed: failed } : { text: '', currentTurnFailed: false }
}

function turnSignals(assembly: AdaptiveCognitiveAssembly): TurnSignals {
  const incoming = assembly.incomingUserText?.trim() ?? ''
  const current = activeTurnSignals(assembly.agent)
  return { text: incoming.length > 0 ? incoming : current.text, currentTurnFailed: current.currentTurnFailed }
}

/** Inspect current-turn canonical receipts before inference, without a model tool call or payload exposure. */
function currentReceiptSummary(agent: Pick<Agent, 'session'> | undefined): string {
  if (agent === undefined) return ''
  const recent = agent.session.events.slice(-512)
  const start = recent.findLastIndex(event => event.type === 'turn/start')
  if (start < 0) return ''
  const current = recent.slice(start + 1)
  const ids = current.flatMap(event => event.type === 'tool/call' && typeof event.data.callId === 'string'
    && /^[a-zA-Z0-9_.:-]{1,80}$/u.test(event.data.callId) ? [event.data.callId] : [])
  const callIds = [...new Set(ids)].slice(-24)
  if (callIds.length === 0) return ''
  const inspection = inspectCognitiveReceipts({ callIds }, current, agent.session.header.seedLength ?? 0, new AbortController().signal)
  const receipts = inspection.receipts
  const returned = receipts.filter(receipt => receipt.state === 'tool-returned').length
  const errors = receipts.filter(receipt => receipt.state === 'tool-error').length
  const cognitive = receipts.filter(receipt => receipt.tool === 'phoenix_cognitive_execute' && receipt.state === 'tool-returned').length
  return `Host-observed current-turn receipts (latest ${receipts.length}): returned=${returned}, errors=${errors}, unresolved=${receipts.length - returned - errors}, cognitive returns=${cognitive}. A return is not proof of an external effect.`
}

function providerFor(assembly: AdaptiveCognitiveAssembly): string | undefined {
  const request = assembly.requestProvider?.trim()
  if (request) return request
  const session = assembly.agent?.session.requestContext()?.provider.trim()
  if (session) return session
  const agent = assembly.agent?.options.provider?.trim()
  return agent || undefined
}

function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
}

function keywordPattern(...terms: string[]): RegExp {
  return new RegExp(`\\b(?:${terms.join('|')})\\b`, 'u')
}

const CURRENT_FACTS = keywordPattern(
  'current', 'latest', 'today', 'now', 'recent', 'research', 'source', 'citation', 'cite', 'evidence', 'verify',
  'look up', 'search', 'price', 'weather', 'news', 'live', 'actual', 'reciente', 'hoy', 'investiga', 'fuente',
  'cita', 'evidencia', 'busca',
)
const WORKSPACE_EVIDENCE = keywordPattern(
  'repository', 'repo', 'workspace', 'project', 'file', 'folder', 'directory', 'code', 'log', 'configuration',
  'config', 'test', 'document',
)
const WORKSPACE_EVIDENCE_ES = keywordPattern(
  'archivo', 'carpeta', 'repositorio', 'espacio de trabajo', 'codigo', 'registro', 'configuracion',
)
const CHANGE_REQUEST = keywordPattern(
  'build', 'create', 'write', 'draft', 'implement', 'fix', 'edit', 'change', 'modify', 'repair', 'generate',
  'produce', 'design', 'publish', 'send', 'schedule', 'configure', 'deploy', 'delete', 'update',
)
const CHANGE_REQUEST_ES = keywordPattern(
  'crear', 'escribe', 'redacta', 'implementa', 'corrige', 'edita', 'cambia', 'modifica', 'repara', 'genera',
  'produce', 'disena', 'publica', 'envia', 'programa', 'configura', 'despliega', 'elimina', 'actualiza',
  'implementar', 'arreglar', 'arregla', 'corregir', 'verificar', 'revisar', 'completar', 'terminar', 'conectar',
)
const REPORTED_FAILURE = keywordPattern(
  'debug', 'debugging', 'troubleshoot', 'broken', 'doesnt work', 'not working', 'failed', 'failure', 'error',
  'diagnose', 'root cause',
)
const REPORTED_FAILURE_ES = keywordPattern(
  'depura', 'depuracion', 'soluciona', 'fallo', 'error', 'diagnostica', 'causa raiz',
  'fallos', 'errores', 'bloqueo', 'bloqueos', 'conflicto', 'conflictos', 'no funciona', 'no funcionan',
)
const PRIOR_CASE = keywordPattern(
  'remember', 'memory', 'previous', 'prior', 'last time', 'again', 'same issue', 'history', 'past case', 'similar case',
)
const PRIOR_CASE_ES = keywordPattern(
  'recuerda', 'memoria', 'anterior', 'antes', 'otra vez', 'mismo problema', 'historial', 'caso previo', 'caso similar',
)
const PROMPT_REFERENCE = keywordPattern(
  'prompt', 'prompts', 'instruction', 'instructions', 'plantilla', 'plantillas', 'instruccion', 'instrucciones',
)
const PROMPT_STRATEGIES = keywordPattern(
  'strategy', 'strategies', 'variant', 'variants', 'approach', 'estrategia', 'estrategias', 'variante', 'variantes', 'enfoque',
)
const CONTEXT_RECOVERY_ACTION = keywordPattern(
  'recover', 'restore', 'resume', 'continue', 'reconstruct', 'recupera', 'restaura', 'reanuda', 'continua', 'reconstruye',
)
const CONTEXT_RECOVERY_SUBJECT = keywordPattern(
  'context', 'history', 'source', 'fragment', 'decision', 'contexto', 'historial', 'fuente', 'fragmento', 'decision',
)
const OFFLINE_EXPERIMENT = /\b(?:experiment\w*|optim\w*|held.out|training|experimento|optimiz\w*)\b/u
const CANDIDATE_EVALUATION = /\b(?:test|evaluat\w*|probar|evaluar)\b/u
const CANDIDATE = keywordPattern('candidate', 'candidato')

function needsFor(text: string, failed: boolean): CognitiveNeeds {
  const request = normalize(text)
  const grounding = CURRENT_FACTS.test(request)
    || WORKSPACE_EVIDENCE.test(request) || WORKSPACE_EVIDENCE_ES.test(request)
  const verification = CHANGE_REQUEST.test(request) || CHANGE_REQUEST_ES.test(request)
  const recovery = failed || REPORTED_FAILURE.test(request) || REPORTED_FAILURE_ES.test(request)
  const caseSearch = PRIOR_CASE.test(request) || PRIOR_CASE_ES.test(request)
  const exploreAction = /\b(?:explor\w*|compar\w*|test|evaluat\w*|probar|evaluar)\b/u
  const explicitExplore = PROMPT_REFERENCE.test(request) && exploreAction.test(request)
    && PROMPT_STRATEGIES.test(request)
  const contextRecovery = CONTEXT_RECOVERY_ACTION.test(request) && CONTEXT_RECOVERY_SUBJECT.test(request)
  const offlineExperiment = OFFLINE_EXPERIMENT.test(request)
  const candidateEvaluation = CANDIDATE_EVALUATION.test(request) && CANDIDATE.test(request)
  const promptExperiment = PROMPT_REFERENCE.test(request) && (offlineExperiment || candidateEvaluation)
  return { grounding, verification, recovery, caseSearch, contextRecovery, explicitExplore, promptExperiment }
}

function workerAgent(agent: Pick<Agent, 'session'> | undefined): boolean {
  const header = agent?.session.header
  return header?.origin === 'subagent' || (header?.delegationDepth ?? 0) > 0
}

function addGuidance(guidance: string[], ...parts: string[]): void {
  guidance.push(parts.join(' '))
}

/** Render a short guide only when current work calls for evidence or recovery.
 * @param assembly - Existing system-prompt assembly values for this request.
 * @param cognitiveExecutionAvailable - Whether this scope registered the optional cognitive execution tool.
 * @returns Relevant provider-neutral guidance, or empty text for conversational, worker, and routine turns.
 */
export function renderAdaptiveCognitiveGuidance(
  assembly: AdaptiveCognitiveAssembly,
  cognitiveExecutionAvailable: boolean,
): string {
  if (workerAgent(assembly.agent)) return ''
  const { text, currentTurnFailed: failed } = turnSignals(assembly)
  const receiptSummary = currentReceiptSummary(assembly.agent)
  const request = normalize(text)
  const dependencies = /\b(?:dependencies|dependency graph|dependencias|grafo de tareas)\b/u.test(request)
  const environment = /\b(?:system state|device state|windows state|estado del sistema|estado del dispositivo|estado de windows)\b/u.test(request)
  const knownChecks = /\b(?:known checks|deterministic checks|comprobaciones deterministas|pruebas deterministas)\b/u.test(request)
  const explicitSources = /\b(?:sources|source fragments|quotes|fuentes|fragmentos|citas)\b/u.test(request)
  if (!failed && !receiptSummary && !dependencies && !environment && !knownChecks
    && (text.length === 0 || isConversationalFastPathText(text) || isContextualConversationFastPathText(text))) return ''

  const needs = needsFor(text, failed)
  const toolGuideNeeded = cognitiveExecutionAvailable
    && (needs.contextRecovery || needs.explicitExplore || needs.promptExperiment || knownChecks || (needs.grounding && explicitSources))
  if (!needs.grounding && !needs.verification && !needs.recovery && !needs.caseSearch && !toolGuideNeeded
    && !dependencies && !environment && !receiptSummary) return ''

  const local = providerFor(assembly) === 'phoenix-local'
  const guidance: string[] = []
  if (local) {
    if (needs.grounding) guidance.push('Use the narrowest authorized source; keep evidence reads small.')
    if (needs.verification) guidance.push('Verify changes with fresh evidence.')
    if (needs.recovery) guidance.push(failed
      ? 'On a current-turn failure, inspect its result, isolate cause, and choose one materially different bounded approach.'
      : 'Diagnose the failure from evidence before a bounded different attempt.')
    if (needs.caseSearch) guidance.push('Search prior cases only when needed; separate verified fixes from hypotheses.')
    if (cognitiveExecutionAvailable && needs.contextRecovery) addGuidance(guidance,
      'If offered, use phoenix_cognitive_execute operation "analyze" for authorized, non-sensitive fragment recovery',
      'when useful and budget allows; preserve IDs.',
    )
    if (cognitiveExecutionAvailable && needs.explicitExplore) addGuidance(guidance,
      'If offered, use phoenix_cognitive_execute operation "optimize" with two request.explore.strategies',
      'for explicit prompt-strategy requests only.',
    )
    if (cognitiveExecutionAvailable && needs.promptExperiment) addGuidance(guidance,
      'If offered, use phoenix_cognitive_execute operation "experiment" for one authored candidate and held-out exact-answer cases,',
      'or "optimize" for one candidate from separate training cases before testing. Never promote automatically.',
    )
  } else {
    if (needs.grounding) guidance.push('Ground changing facts and workspace claims in the narrowest authorized source; inspect only relevant evidence.')
    if (needs.verification) guidance.push('Verify requested changes against fresh evidence; a tool call alone does not prove success.')
    if (needs.recovery) guidance.push(failed
      ? 'A current-turn operation failed: inspect its result, isolate the cause, then choose one materially different bounded approach.'
      : 'Diagnose the reported failure from evidence before changing anything; do not repeat an unchanged failed attempt.')
    if (needs.caseSearch) guidance.push('When prior decisions matter, search a scoped prior case and distinguish verified outcomes from failed hypotheses.')
    if (cognitiveExecutionAvailable && needs.contextRecovery) addGuidance(guidance,
      'If offered, use phoenix_cognitive_execute operation "analyze" when recovery needs authorized, non-sensitive source fragments',
      'and fresh model calls materially help; obtain bounded scoped reads, preserve source IDs, and reduce larger sets',
      'hierarchically only when the selected route has budget.',
    )
    if (cognitiveExecutionAvailable && needs.explicitExplore) addGuidance(guidance,
      'If offered, use phoenix_cognitive_execute operation "optimize" with two materially distinct request.explore.strategies',
      'only for explicit prompt-strategy exploration; skip routine tasks.',
    )
    if (cognitiveExecutionAvailable && needs.promptExperiment) addGuidance(guidance,
      'If offered for an explicit offline prompt experiment, use phoenix_cognitive_execute operation "experiment" with one authored candidate',
      'and independently authored held-out exact-answer cases, or operation "optimize" for one candidate from separate training cases',
      'before testing; never promote automatically.',
    )
  }

  if (dependencies) guidance.push('Use phoenix_cognitive_execute schedule to validate actual task dependencies before execution.')
  if (environment) guidance.push('Acquire authorized live read-back; use phoenix_cognitive_execute observe to detect missing, stale or conflicting reports.')
  if (cognitiveExecutionAvailable && needs.grounding && explicitSources) guidance.push('Use phoenix_cognitive_execute ground for literal quote checks when budget allows; verify semantic support separately.')
  if (cognitiveExecutionAvailable && knownChecks) guidance.push('Use phoenix_cognitive_execute solve with genuinely known checks when budget allows; never invent expected answers.')
  if (receiptSummary) guidance.push(receiptSummary)
  return `<phoenix_cognitive_execution>\n${guidance.join(' ')}\n</phoenix_cognitive_execution>`
}

/** Install the dynamic section under the existing model-visible name and order.
 * @param systemPrompt - Registrar that owns the cognitive-execution section.
 * @param cognitiveExecutionAvailable - Whether the scoped tool was registered with this adapter.
 * @returns The registrar's disposer.
 */
export function installAdaptiveCognitiveGuidance(
  systemPrompt: AdaptiveCognitivePromptRegistrar,
  cognitiveExecutionAvailable: boolean,
): () => void {
  return systemPrompt.section({
    name: 'phoenix:cognitive-execution',
    order: 157,
    text: assembly => renderAdaptiveCognitiveGuidance(assembly, cognitiveExecutionAvailable),
  })
}
