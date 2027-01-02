/**
 * Persistent learning memory for PHOENIX. The service observes durable session
 * events, records bounded lessons with provenance, and exposes explicit search
 * and forgetting operations. It does not alter the system prompt or grant
 * permissions on its own.
 *
 * @module @phoenix-ai/dsh-session-learning
 */

import { Context, Service } from '@phoenix-ai/cordis'
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import z from '@phoenix-ai/schemastery'
import type {} from '@phoenix-ai/dsh-agent'
import { SessionId } from '@phoenix-ai/dsh-session'
import type { Session, SessionEvent } from '@phoenix-ai/dsh-session'
import { CognitiveMemoryCapacityError, CognitiveMemoryLedger } from './cognitive.ts'
import type { CognitiveMemoryEntity, CognitiveMemoryInput, CognitiveMemoryLayer, CognitiveMemoryKind, CognitiveMemoryQuery, CognitiveMemoryRecord, CognitiveMemoryHit } from './cognitive.ts'
import { MemoryLedger } from './ledger.ts'
import type { MemoryId, MemoryKind, MemoryRecord, MemoryRecordInput } from './ledger.ts'

export { MemoryLedger } from './ledger.ts'
export type { MemoryId, MemoryKind, MemoryRecord, MemoryRecordInput } from './ledger.ts'
export { CognitiveMemoryLedger, normalize } from './cognitive.ts'
export type {
  CognitiveMemoryEntity,
  CognitiveMemoryHit,
  CognitiveMemoryInput,
  CognitiveMemoryKind,
  CognitiveMemoryLayer,
  CognitiveMemoryProvenance,
  CognitiveMemoryQuery,
  CognitiveMemoryRecord,
  CognitiveMemoryRelation,
  CognitiveMemoryStatus,
} from './cognitive.ts'

declare module '@phoenix-ai/cordis' {
  interface Context {
    learningMemory: LearningMemoryService
  }
}

/** Plugin configuration for the owner-only learning ledger. */
export interface Config {
  /** Absolute or process-relative JSONL path owned by Phoenix. */
  path: string
  /** Compatibility limit for bounded legacy queries; canonical records are never pruned. */
  maxRecords?: number
}

/** Config schema; the path is explicit so profiles cannot scatter memory files. */
export const Config: z<Config> = z.object({
  path: z.string().required(),
  maxRecords: z.number().step(1).min(1).default(10_000),
})

const DEFAULT_MAX_RECORDS = 10_000
const MAX_SESSION_COGNITIVE_RECORDS = 128
const MAX_SUMMARY_CHARS = 4_096

export type OwnerMemoryRequest = {
  project: string | null
  offset?: number
  search?: string
} & ({ action: 'list' } | { action: 'forget'; id: string }
  | { action: 'edit'; id: string; text: string } | { action: 'copy'; id: string; target: string | null })

export interface OwnerMemoryPage {
  projects: (string | null)[]
  total: number
  items: { id: string; text: string; kind: string; at: number; source: string; editable: boolean }[]
}

/**
 * Event-backed memory service. Every source event is deduplicated by the
 * ledger, so hot reload and resumed sessions do not multiply memories.
 */
export class LearningMemoryService extends Service {
  static inject = ['sessions']
  static Config = Config

  private readonly ledger: MemoryLedger
  private readonly cognitive: CognitiveMemoryLedger
  private operationTail: Promise<void> = Promise.resolve()
  private loadFailed = false
  private capacityWarning = false
  private currentProject: string | undefined
  private currentSession: string | undefined
  private currentSessionCreatedAt = -1

  /** @param ctx - Host context containing the live session store. */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'learningMemory')
    this.ledger = new MemoryLedger(config.path, config.maxRecords ?? DEFAULT_MAX_RECORDS)
    this.cognitive = new CognitiveMemoryLedger(cognitivePath(config.path))
  }

  /** Load memory without holding Phoenix boot on large historical ledgers. */
  protected async [Service.init](): Promise<void> {
    for (const session of this.ctx.sessions.list()) this.setCurrentSession(session)

    const loading = Promise.allSettled([this.ledger.load(), this.cognitive.load()])
      .then((results) => {
        if (results.some(result => result.status === 'rejected')) {
          this.loadFailed = true
          this.ctx.logger.warn('learning-memory: initial ledger load failed; writes and historical replay suspended, Phoenix remains available')
        }
      })
    this.operationTail = loading

    this.ctx.on('session/created', (session) => { this.observeSession(session) })
    this.ctx.on('session/event', (session, event) => {
      if (shouldObserveMemoryEvent(event)) this.queueAutomatic(() => this.observeEvent(session, event))
    })
    this.ctx.on('agent/error', ({ agent, turn, step, error }) => {
      this.queueAutomatic(() => this.observeAgentError(agent.session, turn, step, error))
    })
    this.ctx.effect(() => async () => this.ready(), 'learningMemory.flush')

    // Historical replay remains durable and idempotent, but it is deliberately
    // scheduled after loading instead of blocking Service.init. This keeps the
    // web/client bootstrap responsive even with a very large memory archive.
    void loading.then(() => {
      if (this.loadFailed) return
      for (const session of this.ctx.sessions.list()) this.observeSession(session)
    })
  }

  /** Wait until all queued learning writes have reached the ledger. */
  async ready(): Promise<void> {
    await this.operationTail
  }

  /**
   * Search active memories by words in their summary or provenance.
   * @param query - Words to match against memory text.
   * @param limit - Maximum number of records to return.
   * @returns Matching active memory records.
   */
  search(query: string = '', limit: number = 50): Promise<MemoryRecord[]> {
    return this.ledger.search(query, limit)
  }

  /**
   * Read newest active records for bounded automatic model recall.
   * @param limit - Maximum number of records to return.
   * @returns Newest active memory records.
   */
  recent(limit: number = 20): MemoryRecord[] {
    return this.ledger.recent(limit)
  }

  /**
   * Read bounded automatic continuity context, prioritizing durable memories.
   * @param limit - Maximum number of records to return.
   * @returns Durable high-confidence memories followed by recent evidence.
   */
  recall(limit: number = 20): MemoryRecord[] {
    return this.ledger.recall(limit)
  }

  /**
   * Search cognitive memory with project, temporal, entity, and layer filters.
   * @param query - Words to match against normalized memory content.
   * @param limit - Maximum number of ranked hits.
   * @param filters - Optional metadata and lifecycle filters.
   * @returns Ranked cognitive memory hits with explainable reasons.
   */
  searchCognitive(query: string = '', limit: number = 50, filters: Omit<CognitiveMemoryQuery, 'query' | 'limit'> = {}): CognitiveMemoryHit[] {
    const project = filters.projectId ?? (filters.strictProject ? undefined : this.currentProject)
    return this.cognitive.search({
      ...filters,
      ...project === undefined ? {} : { projectId: project },
      query,
      limit,
    })
  }

  /** Search only the explicit owning session, without the globally current project fallback.
   * @param sessionId - Owning session identifier.
   * @param query - Text to match against cognitive memory.
   * @param limit - Maximum number of ranked hits.
   * @returns Ranked active cognitive memory hits scoped to that session.
   */
  searchCognitiveForSession(sessionId: string, query: string, limit: number = 20): CognitiveMemoryHit[] {
    if (sessionId.trim() === '' || query.trim() === '') return []
    return this.cognitive.search({ sessionId, query, limit, includeHistory: false })
  }

  /**
   * Read bounded, project-scoped cognitive context for automatic recall.
   * @param query - Optional query and filter set.
   * @returns Ranked active cognitive memory hits.
   */
  recallCognitive(query: Omit<CognitiveMemoryQuery, 'limit'> & { limit?: number } = {}): CognitiveMemoryHit[] {
    const project = query.projectId ?? (query.promptOnly || query.strictProject ? undefined : this.currentProject)
    const limit = query.limit ?? 20
    const scoped = {
      ...query,
      ...project === undefined ? {} : { projectId: project },
      limit,
    }
    const relevant = this.cognitive.recall(scoped)
    const text = query.query?.trim() ?? ''
    if (text === '' || query.layers !== undefined || query.strictProject || query.promptOnly) return relevant

    // Automatic task recall must not erase stable identity/preferences simply
    // because the current wording shares no lexical token with them. Merge a
    // small durable semantic/procedural continuity set, still subject to the
    // ledger's intelligent-forgetting policy.
    const durable = this.cognitive.recall({
      ...project === undefined ? {} : { projectId: project },
      layers: ['semantic'],
      limit: Math.min(64, limit * 2),
    }).filter(hit => /^(?:user\.(?:identity|preference)\.|phoenix\.identity\.|assistant\.identity\.)/u.test(hit.record.subject ?? ''))
    const unique = new Map<string, CognitiveMemoryHit>()
    for (const hit of [...relevant, ...durable]) {
      if (!unique.has(String(hit.record.id))) unique.set(String(hit.record.id), hit)
    }
    return [...unique.values()]
      .sort((left, right) => right.score - left.score || right.record.lastObservedAt - left.record.lastObservedAt)
      .slice(0, limit)
  }

  /**
   * Read a chronological cognitive timeline, retaining superseded history when requested.
   * @param query - Project, session, time, and history filters.
   * @returns Cognitive records ordered by source occurrence.
   */
  timeline(query: Pick<CognitiveMemoryQuery, 'projectId' | 'sessionId' | 'from' | 'to' | 'includeHistory'> = {}): CognitiveMemoryRecord[] {
    const project = query.projectId ?? this.currentProject
    return this.cognitive.timeline({ ...query, ...project === undefined ? {} : { projectId: project } })
  }

  /**
   * Read the newest active cognitive records for one exact session.
   * @param sessionId - Branded session identity to read.
   * @param limit - Maximum number of records to return, from 1 through 128.
   * @returns Active records in chronological order.
   * @throws {TypeError} When limit is outside the supported range.
   */
  cognitiveForSession(sessionId: SessionId, limit: number = 20): CognitiveMemoryRecord[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_SESSION_COGNITIVE_RECORDS) {
      throw new TypeError('cognitive memory session limit must be an integer between 1 and 128')
    }
    const records = this.cognitive.timeline({ sessionId: String(sessionId), includeHistory: false })
    return records.slice(Math.max(0, records.length - limit))
  }

  /**
   * Read the latest working-memory records for the current project.
   * @param limit - Maximum number of records.
   * @returns Active working-memory records.
   */
  workingMemory(limit: number = 20): CognitiveMemoryRecord[] {
    return this.cognitive.working(this.currentProject, this.currentSession, limit)
  }

  /**
   * Return all canonical cognitive records for diagnostics and audit.
   * @returns All records, including explicit forget tombstone state.
   */
  allCognitiveRecords(): CognitiveMemoryRecord[] {
    return this.cognitive.allRecords()
  }

  /**
   * Read the project used to isolate automatic model recall.
   * @returns The current project identifier, when the active session has one.
   */
  currentProjectId(): string | undefined {
    return this.currentProject
  }

  /**
   * Resolve the project for the owning session, never another active chat.
   * @param sessionId - Root human conversation or mission session.
   * @returns Project scope to use when assembling its model context.
   */
  projectIdForSession(sessionId: string): string | undefined {
    return this.projectForSession(sessionId)
  }

  /**
   * Store an explicit, bounded lesson supplied by the model or user workflow.
   * @param input - Memory record to persist.
   * @returns The persisted memory record.
   */
  remember(input: MemoryRecordInput): Promise<MemoryRecord> {
    return this.queue(async () => {
      const safeInput = {
        ...input,
        summary: sanitize(input.summary),
        sourceEventType: sanitize(input.sourceEventType),
      }
      const record = await this.ledger.remember(safeInput)
      await this.cognitive.remember(explicitCognitiveInput(safeInput, this.projectForSession(input.sessionId)))
      return record
    })
  }

  /**
   * Store an explicit cognitive record for a verified lesson or user preference.
   * @param input - Redacted cognitive memory input.
   * @returns The persisted cognitive record.
   */
  rememberCognitive(input: CognitiveMemoryInput): Promise<CognitiveMemoryRecord> {
    return this.queue(() => this.cognitive.remember({
      ...input,
      content: sanitize(input.content),
      summary: sanitize(input.summary),
      sourceEventType: sanitize(input.sourceEventType),
      ...input.value === undefined ? {} : { value: sanitize(input.value) },
    }))
  }

  /**
   * Forget one memory while preserving an auditable tombstone.
   * @param id - Memory identity to forget.
   */
  forget(id: MemoryId): Promise<void> {
    return this.queue(() => this.ledger.forget(id))
  }

  /**
   * Forget a cognitive record only when an explicit caller requests it.
   * @param id - Cognitive memory identity to tombstone.
   */
  forgetCognitive(id: MemoryId): Promise<void> {
    return this.queue(() => this.cognitive.forget(id))
  }

  /** Review personal facts in local Settings. Mutations serialize with session writes.
   * @param request - Explicit owner action scoped to a selected project.
   * @returns Page of reviewed user evidence, excluding raw interactions and tool output.
   */
  managePersonalMemory(request: OwnerMemoryRequest): Promise<OwnerMemoryPage> {
    return this.queue(async () => {
      const projectId = request.project ?? undefined
      const projects = new Set<string | null>([null])
      for (const session of this.ctx.sessions.list()) {
        if (session.header.origin !== 'subagent') projects.add(projectIdFor(session) ?? null)
      }
      const records = this.cognitive.personalRecords()
      for (const record of records) projects.add(record.projectId ?? null)
      const scoped = records.filter(record => record.projectId === projectId)
      if (request.action !== 'list') {
        const old = scoped.find(r => r.id === request.id)
        if (!old) throw Error('Stale memory')
        if (request.action === 'forget') {
          await this.cognitive.forget(old.id)
        } else {
          const copy = request.action === 'copy'
          const target = copy ? request.target ?? undefined : projectId
          if (copy && (target === projectId || !projects.has(request.target)
            || records.some(r => r.projectId === target && (old.subject ? r.subject === old.subject : r.content === old.content)))) {
            throw Error('Invalid destination or conflicting memory')
          }
          const text = copy ? old.content : request.text.trim()
          if (!text || text.length > 420 || !eligibleStatement(text) || /[<>\r\n]/u.test(text)) throw Error('Invalid memory')
          if (!copy && old.subject?.startsWith('user.commitment.')) throw Error('Use an explicit commitment update')
          const value = copy ? old.value : old.subject ? durableFact(text) : undefined
          if (typeof value === 'object' && value.subject !== old.subject || !copy && old.subject && !value) {
            throw Error('Keep the same fact subject')
          }
          const nextValue = typeof value === 'object' ? value.value : value
          const change: CognitiveMemoryInput = {
            sessionId: 'owner-' + randomUUID(), eventSeq: 0, occurredAt: Date.now(),
            kind: old.kind, layers: old.layers, confidence: old.confidence, importance: old.importance,
            sourceEventType: copy ? 'owner/copy' : 'owner/revision', content: text, summary: text,
            ...target === undefined ? {} : { projectId: target },
            ...old.subject ? { subject: old.subject } : {},
            ...nextValue === undefined ? {} : { value: nextValue },
          }
          if (copy) await this.cognitive.remember(change)
          else await this.cognitive.revise(old.id, change)
        }
      }
      const current = request.action === 'list' ? scoped
        : this.cognitive.personalRecords().filter(r => r.projectId === projectId)
      const term = request.search?.trim().toLowerCase()
      const matches = current.filter(r => !term || r.content.toLowerCase().includes(term))
        .sort((a, b) => b.lastObservedAt - a.lastObservedAt)
      const start = request.offset ?? 0
      return {
        projects: [...projects], total: matches.length,
        items: matches.slice(start, start + 25).map(r => ({
          id: r.id, text: r.content, at: r.lastObservedAt, kind: r.kind, source: r.provenance.sourceEventType,
          editable: !r.subject?.startsWith('user.commitment.') && r.content.length <= 420,
        })),
      }
    })
  }

  /** Return the underlying path for diagnostics and backup tooling. */
  get storagePath(): string {
    return this.ledger.path
  }

  /** Return the append-only cognitive ledger path for backup and diagnostics. */
  get cognitiveStoragePath(): string {
    return this.cognitive.path
  }

  private observeSession(session: Session): void {
    this.setCurrentSession(session)
    if (this.loadFailed) return
    for (const event of session.events) {
      if (shouldObserveMemoryEvent(event)) this.queueAutomatic(() => this.observeEvent(session, event))
    }
  }

  private observeEvent(session: Session, event: SessionEvent): Promise<void> {
    this.setCurrentSession(session)
    // Runtime-context snapshots are derived projections of state Phoenix
    // already owns (memory, reality, initiative, etc.). Re-indexing them as
    // new autobiographical memories creates a feedback loop in which memory
    // learns its own prompt projection. The canonical session log still keeps
    // the snapshot for replay/diagnostics; the learning index ignores it.
    if (!shouldObserveMemoryEvent(event)) return Promise.resolve()
    const observation = observationFor(session, event)
    const cognitiveObservation = cognitiveObservationFor(session, event)
    // A separate derived row also backfills older model decisions during
    // canonical session replay without changing the original conversation.
    const decision = assistantDecisionObservationFor(session, event)
    return Promise.all([
      this.cognitive.remember(cognitiveObservation),
      ...decision === undefined ? [] : [this.cognitive.remember(decision)],
      ...observation === undefined ? [] : [this.ledger.remember(observation)],
    ]).then(() => undefined).catch((error: unknown) => {
      if (this.reportCapacity(error)) return
      this.ctx.logger.warn(`learning-memory: ignored event ${event.type} in ${String(session.id)}: ${String(error)}`)
    })
  }

  private observeAgentError(session: Session, turn: number, step: number, error: unknown): Promise<void> {
    const safeError = sanitize(`Agent failed at turn ${String(turn)}, step ${String(step)}: ${errorText(error)}`)
    const projectId = this.projectForSession(String(session.id))
    const cognitiveError: CognitiveMemoryInput = {
      sessionId: String(session.id),
      eventSeq: session.seq,
      kind: 'error',
      layers: ['autobiographical', 'working', 'episodic', 'procedural', 'temporal'],
      content: safeError,
      summary: safeError,
      sourceEventType: 'agent/error',
      occurredAt: Date.now(),
      confidence: 0.95,
      importance: 0.9,
      ...projectId === undefined ? {} : { projectId },
    }
    return Promise.all([
      this.ledger.remember({
        sessionId: String(session.id),
        eventSeq: session.seq,
        kind: 'error',
        summary: safeError,
        sourceEventType: 'agent/error',
        confidence: 0.95,
        occurredAt: Date.now(),
      }),
      this.cognitive.remember(cognitiveError),
    ]).then(() => undefined).catch((failure: unknown) => {
      if (this.reportCapacity(failure)) return
      this.ctx.logger.warn(`learning-memory: ignored agent error in ${String(session.id)}: ${String(failure)}`)
    })
  }

  private setCurrentSession(session: Session): void {
    if (session.header.createdAt < this.currentSessionCreatedAt) return
    this.currentSession = String(session.id)
    this.currentProject = projectIdFor(session)
    this.currentSessionCreatedAt = session.header.createdAt
  }

  private projectForSession(sessionId: string): string | undefined {
    const session = this.ctx.sessions.get(SessionId(sessionId))
    return session === undefined
      ? sessionId === this.currentSession ? this.currentProject : undefined
      : projectIdFor(session)
  }

  private reportCapacity(error: unknown): boolean {
    if (!(error instanceof CognitiveMemoryCapacityError)) return false
    if (!this.capacityWarning) {
      this.capacityWarning = true
      this.ctx.logger.warn(error.message)
    }
    return true
  }

  private queueAutomatic(operation: () => Promise<void>): void {
    if (this.loadFailed) return
    void this.queue(operation).catch(() => {
      if (!this.loadFailed) this.ctx.logger.warn('learning-memory: automatic write failed')
    })
  }

  private queue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.operationTail.then(() => {
      if (this.loadFailed) throw new Error('learning-memory: initial ledger load failed; writes suspended')
      return operation()
    })
    this.operationTail = next.then(() => undefined, () => undefined)
    return next
  }
}

/** Streaming token deltas are already preserved in the canonical session; only assembled messages are memories. */
function shouldObserveMemoryEvent(event: SessionEvent): boolean {
  return event.type !== 'assistant/chunk' && !isDerivedRuntimeContextEvent(event)
}

const RUNTIME_CONTEXT_PLUGIN = '@phoenix-ai/dsh-system-prompt'

function isDerivedRuntimeContextEvent(event: SessionEvent): boolean {
  return event.type === 'user/message'
    && event.data.source.kind === 'plugin'
    && event.data.source.plugin === RUNTIME_CONTEXT_PLUGIN
}

interface Observation {
  sessionId: string
  eventSeq: number
  kind: MemoryKind
  summary: string
  sourceEventType: string
  confidence: number
  occurredAt: number
}

function cognitiveObservationFor(session: Session, event: SessionEvent): CognitiveMemoryInput {
  const content = eventText(event)
  // An assistant saying "prefiero" must never become a user preference.
  const authored = event.type === 'user/message' && event.data.source.kind === 'user'
    && session.header.origin !== 'subagent' && eligibleStatement(content)
  const decided = authored && /^(?:decidimos|elegimos|escogimos|acordamos|optamos por|we (?:chose|decided|agreed))\s+/iu.test(content)
    && content.length <= 420
  const episode = authored && content.length <= 420
    && /^(?:terminamos juntos|logramos|completamos|publicamos|we (?:finished|completed|published|achieved))\s+/iu.test(content)
  const commitment = authored ? commitmentFor(content) : undefined
  const durable = commitment ?? (authored && !decided && !episode ? durableFact(content) : undefined)
  const projectId = projectIdFor(session)
  const entities = entitiesFor(content, projectId, event.type)
  const error = isErrorEvent(event, content)
  const success = isSuccessEvent(event)
  const prospective = commitment ? commitment.pending
    : /\b(?:goal|mission|pending|blocked|blocker|unfinished|follow[- ]?up|pendiente|misión|bloqueo)\b/iu.test(content)
  const procedural = String(event.type) === 'goal/false-pass'
    || event.type.startsWith('tool/')
    || error
    || /\b(?:strategy|workflow|skill|estrategia|flujo|habilidad)\b/iu.test(content)
  const layers: CognitiveMemoryLayer[] = ['autobiographical', 'working', 'episodic', 'temporal']
  if (durable !== undefined || decided || episode) layers.push('semantic')
  if (procedural) layers.push('procedural')
  if (prospective) layers.push('prospective')
  if (entities.length > 0) layers.push('associative')
  const kind: CognitiveMemoryKind = commitment ? commitment.pending ? 'pending' : 'fact'
    : episode ? 'fact' : decided ? 'decision' : durable !== undefined
    ? 'preference'
    : prospective ? 'pending'
      : error ? 'error'
        : success ? 'success'
          : event.type === 'user/message' || event.type === 'assistant/message' ? 'conversation' : 'event'
  const safeContent = sanitize(content)
  return {
    sessionId: String(session.id),
    eventSeq: event.seq,
    kind,
    layers: [...new Set(layers)],
    content: safeContent,
    summary: sanitize(`${event.type}: ${safeContent}`),
    sourceEventType: event.type,
    occurredAt: event.time,
    ...projectId === undefined ? {} : { projectId },
    ...durable?.subject ? { subject: durable.subject } : {},
    ...durable ? { value: durable.value } : {},
    entities,
    confidence: durable || decided || episode ? 0.95 : error ? 0.9 : 0.7,
    importance: durable || decided || episode ? 0.95 : prospective || error ? 0.9 : success ? 0.65 : 0.5,
  }
}

/**
 * Capture an explicit choice as a durable decision, separate from its raw
 * assistant message. The decision documents what Kira said, not whether that
 * forecast was correct. Distinct provenance allows replay to backfill older
 * conversations and preserves later changed picks as chronological history.
 */
function assistantDecisionObservationFor(session: Session, event: SessionEvent): CognitiveMemoryInput | undefined {
  // Subagent deliberation is not a public choice made by Kira.
  if (event.type !== 'assistant/message' || session.header.origin === 'subagent') return undefined
  const content = eventText(event)
  if (!isExplicitAssistantDecision(content)) return undefined
  const projectId = projectIdFor(session)
  const safeContent = sanitize(content)
  const questionEvent = session.events.findLast(candidate =>
    candidate.seq < event.seq && candidate.type === 'user/message' && candidate.data.source.kind === 'user')
  const question = questionEvent === undefined ? undefined : messageText(questionEvent.data)
  // "Voy con Milwaukee" remains searchable by Brewers–Rays even when the
  // model's short answer omitted the matchup named in the human question.
  const referencedQuestion = question === undefined ? '' : sanitize(question).slice(0, 320)
  const summary = referencedQuestion === ''
    ? `Kira decision: ${safeContent}`
    : `Kira decision responding to [${referencedQuestion}]: ${safeContent}`
  return {
    sessionId: String(session.id),
    eventSeq: event.seq,
    kind: 'decision',
    layers: ['autobiographical', 'episodic', 'semantic', 'associative', 'temporal'],
    content: safeContent,
    summary: sanitize(summary),
    sourceEventType: 'assistant/decision',
    occurredAt: event.time,
    ...projectId === undefined ? {} : { projectId },
    entities: entitiesFor(content, projectId, 'assistant/decision'),
    confidence: 0.92,
    importance: 0.94,
  }
}

function isExplicitAssistantDecision(text: string): boolean {
  const normalized = text.normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase()
  if (/\b(?:no tengo (?:un |una )?(?:favorito|pronostico|seleccion)|no puedo elegir|sin (?:favorito|seleccion))\b/u
    .test(normalized)) return false
  return /\b(?:mi|nuestro|nuestra|el|la)\s+(?:favorito|pronostico|pick|seleccion|eleccion)\s*(?:es\b|sera\b|para\b|del\b|:)/u
    .test(normalized)
    || /\b(?:elijo|elegimos|escogi|escogimos|selecciono|seleccionamos|me inclino por|nos quedamos con|voy con|vamos con)\b/u
      .test(normalized)
}

function explicitCognitiveInput(input: MemoryRecordInput, projectId: string | undefined): CognitiveMemoryInput {
  const entities = entitiesFor(input.summary, projectId, input.sourceEventType)
  const layers: CognitiveMemoryLayer[] = ['autobiographical', 'semantic', 'temporal']
  if (input.kind === 'lesson' || input.kind === 'skill') layers.push('procedural')
  if (entities.length > 0) layers.push('associative')
  return {
    sessionId: input.sessionId,
    eventSeq: input.eventSeq,
    kind: input.kind,
    layers,
    content: sanitize(input.summary),
    summary: sanitize(input.summary),
    sourceEventType: sanitize(input.sourceEventType),
    occurredAt: input.occurredAt,
    ...projectId === undefined ? {} : { projectId },
    entities,
    confidence: input.confidence,
    importance: input.confidence,
  }
}

function eventText(event: SessionEvent): string {
  switch (event.type) {
    case 'user/message': return messageText(event.data) ?? event.type
    // Assistant events wrap their Message in { turn, step, message }.
    // Reading the envelope silently reduced every model answer to a label.
    case 'assistant/message': return messageText(event.data.message) ?? event.type
    case 'tool/result': return toolResultText(event.data.message)
    case 'tool/call': return sanitize(`${event.data.name}: ${event.data.arguments}`)
    case 'turn/end': return event.data.reason.kind === 'error' ? `turn failed: ${errorText(event.data.reason.error)}` : `turn ${event.data.reason.kind}`
    default: return safeJsonText(event.data) || event.type
  }
}

function safeJsonText(value: unknown): string {
  try {
    const text = JSON.stringify(value)
    return typeof text === 'string' ? text.slice(0, MAX_SUMMARY_CHARS) : ''
  } catch {
    return ''
  }
}

function isErrorEvent(event: SessionEvent, content: string): boolean {
  if (event.type === 'turn/end') return event.data.reason.kind === 'error'
  if (event.type === 'tool/result') return event.data.message.content[0].isError === true
  return /\b(?:error|failed|failure|timeout|timed out|falló|fallido|bloqueado)\b/iu.test(content)
}

function isSuccessEvent(event: SessionEvent): boolean {
  if (event.type === 'turn/end') return event.data.reason.kind === 'completed'
  return event.type === 'tool/result' && event.data.message.content[0].isError !== true
}

// A question about a memory must never become its replacement value.
function eligibleStatement(text: string): boolean {
  if (/[¿?]/u.test(text) || sanitize(text) !== text || /\[redacted/iu.test(text)) return false
  if (/\b(?:no (?:lo )?(?:guardes|recuerdes|memorices)|olvida|do not (?:save|remember)|don't remember)\b/iu.test(text)) return false
  return !/\b(?:contraseña|contrasena|clave|password|secret|token|passcode|pin|api[_ -]?key)\b/iu.test(text)
}

// Close only an explicitly named, identical commitment. A model's claim of
// success cannot close one, and remembered intent never authorizes execution.
function commitmentFor(text: string) {
  const label = /^(queda pendiente|dejamos pendiente|pendiente:|ya terminamos|resuelto:|still pending:|completed:)\s+/iu.exec(text)
  const match = label && /^([^.!?\n]{3,180})[.!]?$/u.exec(text.slice(label[0].length))
  if (!label || !match?.[1]) return undefined
  const topic = match[1].normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ')
  const pending = /pendiente|pending/iu.test(label[0])
  return { subject: 'user.commitment.' + topic, value: pending ? 'open' : 'closed', pending }
}

/** Determine whether a user message already has a unique fact slot.
 * @param text - Original human statement.
 * @returns Whether to omit a second, unkeyed automatic copy.
 */
export function isStructuredPersonalFact(text: string): boolean {
  return eligibleStatement(text) && Boolean(durableFact(text)?.subject || commitmentFor(text))
}

function durableFact(text: string): { subject?: string; value: string } | undefined {
  const direct = text.replace(/^(?:(?:recuerda|no olvides) que |remember (?:that )?|corrección[: ,]+|ahora )/iu, '')
  const tone = /^(?:cuando estoy|when i am) (cansad[oa]|frustrad[oa]|triste|feliz|tired|frustrated|sad|happy)[, ]+/iu.exec(direct)
  const response = tone && /^(?:prefiero|i prefer) ([^.!?\n]{2,120})[.!]?$/iu.exec(direct.slice(tone[0].length))
  if (tone?.[1] && response?.[1]) return { subject: 'user.preference.tone.' + tone[1].toLowerCase(), value: response[1] }
  const job = /^(?:trabajo como|me dedico a|i work as(?: an?)?)\s+([\p{L} '-]{2,60})[.!]?$/iu.exec(direct)
  if (job?.[1]) return { subject: 'user.preference.fact.profesion', value: job[1] }
  const fullName = direct.match(/^(?:mi nombre es|me llamo|my name is)\s+([\p{L}'-]+(?: [\p{Lu}][\p{L}'-]+){0,3})[.!]?$/iu)
  if (fullName?.[1] && !/\b(?:y|and|pero|but|soy|vivo|trabajo)\b/iu.test(fullName[1])) {
    return { subject: 'user.identity.name', value: fullName[1] }
  }
  const name = direct.match(/^(?:(?:hola|hi)[, !]+)?(?:mi nombre es|me llamo|my name is)\s+([\p{L}][\p{L}'-]{1,80})/iu)
  if (name?.[1] !== undefined) return { subject: 'user.identity.name', value: name[1] }
  const home = direct.match(/^(?:vivo en|i live in)\s+([\p{L} '-]{2,60})[.!]?$/iu)
  if (home?.[1]) return { subject: 'user.identity.home', value: home[1] }
  const labelled = direct.match(/^(?:mi|my) ([\p{L} -]{2,48}?) (?:se llama|es|is called|is) ([^.!?\n]{1,120})[.!]?$/iu)
  if (labelled?.[1] && labelled[2]) {
    const key = factLabel(labelled[1])
    if (key) return { subject: key, value: labelled[2].trim() }
  }
  const style = text.match(/\b(?:prefiero|i prefer|quiero)\s+(?:respuestas?|answers?)\s+([^.!?\n]{2,160})/iu)
    ?? text.match(/\b(?:prefiero|i prefer)\s+((?:breve|concise|short|detailed)\b[^.!?\n]{0,140})/iu)
  if (style?.[1] !== undefined) {
    const value = /\b(?:concise|short|breve|corto|corta)\b/iu.test(style[1])
      ? 'short'
      : /\b(?:detailed|long|detallad[oa]|extens[oa])\b/iu.test(style[1]) ? 'long' : style[1].trim()
    return { subject: 'user.preference.response_style', value }
  }
  const mentionsSandbox = /\b(?:sandbox|código|code)\b/iu.test(text)
  const signalsImportance = /\b(?:siempre|always|nunca|never|importante|important|recuerda|remember)\b/iu.test(text)
  if (mentionsSandbox && signalsImportance) {
    return { subject: 'user.preference.sandbox', value: text.slice(0, 240) }
  }
  // Independent notes are not mutually exclusive facts. A shared subject
  // would silently supersede every earlier note on the next unrelated write.
  if (isDurableUserSignal(text)) return { value: text.slice(0, 240) }
  return undefined
}

function factLabel(label: string): string | undefined {
  const key = label.toLowerCase().normalize('NFKD').replace(/\p{Diacritic}/gu, '').trim()
  if (key === 'profession') return 'user.preference.fact.profesion'
  if (key === 'nombre' || key === 'name') return 'user.identity.name'
  const known = /^(?:perro|gato|mascota|dog|cat|pet|profesion|profession|proyecto|project|[\p{L} -]+ favorit[oa]|favou?rite [\p{L} -]+)$/u
  if (!known.test(key)) {
    return undefined
  }
  return 'user.preference.fact.' + key.replace(/\s+/gu, '_')
}

/**
 * Resolve a direct question to the same subject used when the user taught it.
 * @param text - Current human request.
 * @returns Exact subject, or undefined for ordinary topical recall.
 */
export function requestedFactSubject(text: string): string | undefined {
  const query = text.toLowerCase().normalize('NFKD').replace(/\p{Diacritic}/gu, '').trim()
    .replace(/^[¿\s]*(?:recuerdas |sabes |te acuerdas de |do you remember |do you know )?/u, '').replace(/[.?!\s]+$/u, '')
  if (query === 'a que me dedico' || query === 'what do i do for work') return 'user.preference.fact.profesion'
  if (query === 'donde vivo' || query === 'where do i live') return 'user.identity.home'
  if (query === 'como me llamo') return 'user.identity.name'
  const match = /^(?:(?:como se llama|cual es|que es) mi |what(?:'s| is) my )([\p{L} -]{2,48})$/u.exec(query)
  return match?.[1] ? factLabel(match[1]) : undefined
}

function projectIdFor(session: Session): string | undefined {
  const cwd = session.header.cwd
  if (cwd !== undefined) {
    const project = basename(cwd).trim()
    if (project !== '') return project.slice(0, 256)
  }
  return session.header.agentPreset?.trim().slice(0, 256) || undefined
}

function entitiesFor(text: string, projectId: string | undefined, sourceEventType: string): CognitiveMemoryEntity[] {
  const entities: CognitiveMemoryEntity[] = []
  const add = (type: CognitiveMemoryEntity['type'], value: string): void => {
    const normalized = value.normalize('NFKD').toLocaleLowerCase().replace(/\p{Diacritic}/gu, '').trim()
    if (normalized.length < 2 || entities.some(entity => entity.type === type && entity.normalized === normalized)) return
    entities.push({ type, value: value.slice(0, 160), normalized })
  }
  if (projectId !== undefined) add('project', projectId)
  add('event', sourceEventType)
  for (const match of text.matchAll(/(?:[A-Za-z]:[\\/][^\s"']+|[\w./-]+\.(?:ts|tsx|js|jsx|json|md|py|html|css|yml|yaml|txt|pdf))/gu)) {
    add('file', basename(match[0]))
  }
  for (const match of text.matchAll(/\b(?:gpt[-\w.]*|claude[-\w.]*|codex|luna|chatgpt|openclaw)\b/giu)) add('model', match[0])
  for (const token of tokenizeForEntities(text).slice(0, 12)) add('concept', token)
  return entities.slice(0, 32)
}

function tokenizeForEntities(value: string): string[] {
  const stop = new Set(['this', 'that', 'with', 'from', 'para', 'como', 'when', 'when', 'user', 'event', 'the', 'and', 'que', 'una', 'los', 'las'])
  return [...new Set((value.normalize('NFKD').toLocaleLowerCase().replace(/\p{Diacritic}/gu, '').match(/[\p{L}\p{N}_-]{4,}/gu) ?? []).filter(token => !stop.has(token)))]
}

function observationFor(session: Session, event: SessionEvent): Observation | undefined {
  switch (event.type) {
    case 'user/message': {
      const text = messageText(event.data)
      if (text === undefined) return undefined
      if (
        session.header.origin !== 'subagent'
        && event.data.source.kind === 'user'
        && eligibleStatement(text)
        && isDurableUserSignal(text)
      ) {
        return observation(session, event, 'preference', `User preference: ${text}`, 0.95)
      }
      return observation(session, event, 'interaction', `User interaction: ${text}`, 0.7)
    }
    case 'turn/end': {
      const reason = event.data.reason
      if (reason.kind === 'completed') {
        return observation(session, event, 'success', `Task completed in session ${String(session.id)}`, 0.85)
      }
      if (reason.kind === 'error') {
        const detail = errorText(reason.error)
        return observation(session, event, 'error', `Task failed: ${detail}`, 0.9)
      }
      return undefined
    }
    case 'tool/result': {
      const result = event.data.message.content[0]
      if (result.isError === true) {
        return observation(session, event, 'error', `Tool failed: ${toolResultText(event.data.message)}`, 0.9)
      }
      return observation(session, event, 'success', `Tool completed: ${toolResultText(event.data.message)}`, 0.8)
    }
    default:
      return undefined
  }
}

/** Detect explicit user signals that should survive the current interaction. */
const DURABLE_USER_SIGNAL_PATTERNS = [
  /\b(?:esto es importante|this is important|recuerda(?: esto)?|remember(?: this)?|no olvides|don't forget)\b/iu,
  /\b(?:i prefer|prefiero|siempre|always|nunca|never)\b/iu,
  /\b(?:mi nombre es|my name is|soy|i am|i'm)\b/iu,
  /\b(?:vivo en|i live in|trabajo en|i work (?:on|at)|estoy trabajando en|i'm working on)\b/iu,
] as const

function isDurableUserSignal(text: string): boolean {
  return DURABLE_USER_SIGNAL_PATTERNS.some(pattern => pattern.test(text))
}

function observation(session: Session, event: SessionEvent, kind: MemoryKind, summary: string, confidence: number): Observation {
  return {
    sessionId: String(session.id),
    eventSeq: event.seq,
    kind,
    summary: sanitize(summary),
    sourceEventType: event.type,
    confidence,
    occurredAt: event.time,
  }
}

function messageText(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || !('content' in value)) return undefined
  const content = (value as { content?: unknown }).content
  if (!Array.isArray(content)) return undefined
  const parts = content.flatMap((part: unknown) => {
    if (typeof part !== 'object' || part === null || !('text' in part) || !('type' in part) || part.type !== 'text') return []
    const text = (part as { text?: unknown }).text
    return typeof text === 'string' ? [text] : []
  })
  const text = parts.join(' ').trim()
  return text === '' ? undefined : text
}

function toolResultText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value !== 'object' || value === null || !('content' in value)) return 'unknown tool result'
  const content = (value as { content?: unknown }).content
  if (!Array.isArray(content)) return typeof content === 'string' ? content : 'unknown tool result'
  const parts = content.flatMap((part: unknown) => {
    if (typeof part !== 'object' || part === null) return []
    if ('text' in part && typeof (part as { text?: unknown }).text === 'string') {
      return [(part as { text: string }).text]
    }
    if ('content' in part) return [toolResultText(part)]
    return []
  })
  const result = parts.join(' ').trim()
  return result === '' ? 'unknown tool result' : result
}

function errorText(value: unknown): string {
  if (typeof value === 'object' && value !== null && 'message' in value) {
    const message = (value as { message?: unknown }).message
    if (typeof message === 'string' && message.trim() !== '') return message
  }
  return String(value)
}

function sanitize(value: string): string {
  return value
    .replace(/bearer\s+\S+/giu, 'Bearer [redacted]')
    .replace(/(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|secret|authorization|cookie)\s*[:=]\s*\S+/giu, '$1=[redacted]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9_]+|xox[baprs]-[A-Za-z0-9-]+)\b/gu, '[redacted-token]')
    .replace(/https?:\/\/[^\s]+/giu, '[redacted-url]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu, '[redacted-email]')
    .trim()
    .slice(0, MAX_SUMMARY_CHARS)
}

function cognitivePath(path: string): string {
  return path.endsWith('.jsonl') ? `${path.slice(0, -'.jsonl'.length)}.cognitive.jsonl` : `${path}.cognitive.jsonl`
}

export default LearningMemoryService
