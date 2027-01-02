/**
 * Event-sourced cognitive memory for PHOENIX.
 *
 * The session log remains the canonical conversation archive. This ledger is
 * a durable, redacted index of meaningful events and their derived memory
 * layers. Offline compaction creates a separate index, not a modified session archive.
 *
 * @module @phoenix-ai/dsh-session-learning/cognitive
 */

import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import type { EventEmitter } from 'node:events'
import type { MemoryId, MemoryKind } from './ledger.ts'

/** Memory layers projected from one canonical session event. */
export type CognitiveMemoryLayer =
  | 'autobiographical'
  | 'working'
  | 'episodic'
  | 'semantic'
  | 'procedural'
  | 'prospective'
  | 'associative'
  | 'temporal'

/** Kinds used by the cognitive index. */
export type CognitiveMemoryKind = MemoryKind | 'event' | 'conversation' | 'decision' | 'fact' | 'mission' | 'pending'

/** Lifecycle state of one canonical cognitive record. */
export type CognitiveMemoryStatus = 'active' | 'superseded' | 'obsolete' | 'forgotten'

/** A named entity used by associative retrieval. */
export interface CognitiveMemoryEntity {
  readonly type: 'person' | 'project' | 'file' | 'tool' | 'model' | 'mission' | 'concept' | 'event'
  readonly value: string
  readonly normalized: string
}

/** A typed edge between an event source and an entity or another memory. */
export interface CognitiveMemoryRelation {
  readonly type: 'about' | 'caused' | 'resolvedBy' | 'dependsOn' | 'partOf' | 'mentions' | 'contradicts' | 'supersedes'
  readonly from: string
  readonly to: string
}

/** Immutable source information retained with every cognitive record. */
export interface CognitiveMemoryProvenance {
  readonly sessionId: string
  readonly eventSeq: number
  readonly sourceEventType: string
  readonly sourceUri: string
  readonly occurredAt: number
  readonly projectId?: string
}

/** Canonical event projection plus derived memory metadata. */
export interface CognitiveMemoryRecord {
  readonly id: MemoryId
  readonly sessionId: string
  readonly eventSeq: number
  readonly kind: CognitiveMemoryKind
  readonly layers: readonly CognitiveMemoryLayer[]
  readonly content: string
  readonly summary: string
  readonly subject?: string
  readonly value?: string
  readonly projectId?: string
  readonly entities: readonly CognitiveMemoryEntity[]
  readonly relations: readonly CognitiveMemoryRelation[]
  readonly provenance: CognitiveMemoryProvenance
  readonly confidence: number
  readonly importance: number
  readonly frequency: number
  readonly validFrom: number
  readonly validUntil?: number
  readonly recordedAt: number
  readonly lastObservedAt: number
  readonly status: CognitiveMemoryStatus
  readonly supersedes?: MemoryId
  readonly supersededBy?: MemoryId
}

/** Input used to derive one cognitive record from a session event. */
export interface CognitiveMemoryInput {
  readonly sessionId: string
  readonly eventSeq: number
  readonly kind: CognitiveMemoryKind
  readonly layers: readonly CognitiveMemoryLayer[]
  readonly content: string
  readonly summary: string
  readonly sourceEventType: string
  readonly occurredAt: number
  readonly projectId?: string
  readonly subject?: string
  readonly value?: string
  readonly entities?: readonly CognitiveMemoryEntity[]
  readonly relations?: readonly CognitiveMemoryRelation[]
  readonly confidence: number
  readonly importance: number
}

/** Filters used by the deterministic hybrid cognitive search. */
export interface CognitiveMemoryQuery {
  readonly query?: string
  /** Only durable records eligible for a bounded prompt projection. */
  readonly promptOnly?: boolean
  /** Treat an unassigned project as an exact scope, never a wildcard. */
  readonly strictProject?: boolean
  /** Restrict to curated human records, excluding arbitrary tool text. */
  readonly personal?: boolean
  /** Exact active fact key, independent of the language of the question. */
  readonly subject?: string
  /** Optional exact fact class, used to recover prior assistant decisions. */
  readonly kind?: CognitiveMemoryKind
  readonly layers?: readonly CognitiveMemoryLayer[]
  readonly projectId?: string
  readonly sessionId?: string
  readonly entity?: string
  readonly from?: number
  readonly to?: number
  readonly includeHistory?: boolean
  readonly limit?: number
}

/** One search result with explainable ranking signals. */
export interface CognitiveMemoryHit {
  readonly record: CognitiveMemoryRecord
  readonly score: number
  readonly reasons: readonly string[]
}

/**
 * Deterministic automatic-recall strength. This is intentionally separate from
 * explicit search: weak stale memories remain auditable/searchable but stop
 * consuming the model-facing working context.
 */
function automaticRecallStrength(record: CognitiveMemoryRecord, referenceTime: number): number {
  if (record.status !== 'active') return 0
  const ageMillis = Math.max(0, referenceTime - record.lastObservedAt)
  const ageDays = ageMillis / 86_400_000
  const durable = record.layers.includes('semantic') || record.layers.includes('procedural')
  const workingOnly = record.layers.includes('working') && !durable
  const halfLifeDays = durable ? 365 : workingOnly ? 2 : 30
  const decay = Math.pow(0.5, ageDays / halfLifeDays)
  const reinforcement = Math.min(1, Math.log2(Math.max(1, record.frequency) + 1) / 4)
  const base = record.importance * 0.45
    + record.confidence * 0.25
    + reinforcement * 0.15
    + (durable ? 0.15 : 0)
  return Math.min(1, Math.max(0, base * (0.35 + decay * 0.65)))
}

/**
 * Decide whether one active memory should enter automatic context. Explicit
 * memory_search and timeline remain complete and are never hidden by this
 * policy. Identity, strong durable preferences, missions, errors and pending
 * work are protected from ordinary decay.
 */
function isAutomaticallyRecallable(record: CognitiveMemoryRecord, referenceTime: number): boolean {
  if (record.status !== 'active') return false
  if (record.kind === 'pending' || record.kind === 'mission' || record.kind === 'error' || record.layers.includes('prospective')) return true
  const subject = record.subject ?? ''
  if (/^(?:user\.(?:identity|preference)\.|phoenix\.identity\.|assistant\.identity\.)/u.test(subject)) return true
  if (record.importance >= 0.9 && record.confidence >= 0.8) return true
  return automaticRecallStrength(record, referenceTime) >= 0.32
}

type CognitiveLedgerRow =
  | { readonly op: 'event'; readonly record: CognitiveMemoryRecord }
  | { readonly op: 'reinforce'; readonly id: MemoryId; readonly frequency: number; readonly lastObservedAt: number; readonly sourceKey?: string }
  | { readonly op: 'supersede'; readonly id: MemoryId; readonly supersededBy: MemoryId; readonly validUntil: number }
  | { readonly op: 'forget'; readonly id: MemoryId; readonly forgottenAt: number }

const LAYERS: readonly CognitiveMemoryLayer[] = [
  'autobiographical', 'working', 'episodic', 'semantic', 'procedural', 'prospective', 'associative', 'temporal',
]
const KINDS: readonly CognitiveMemoryKind[] = [
  'interaction', 'error', 'success', 'lesson', 'skill', 'preference', 'event', 'conversation', 'decision', 'fact', 'mission', 'pending',
]
const MAX_CONTENT_LENGTH = 16_384
const MAX_SUMMARY_LENGTH = 4_096
const MAX_ENTITIES = 32
const MAX_RELATIONS = 64
const DEFAULT_LIMIT = 50
const DEFAULT_COGNITIVE_MAX_BYTES = 512 * 1024 * 1024

/** New cognitive writes are blocked at the configured storage ceiling, not silently pruned. */
export class CognitiveMemoryCapacityError extends Error {
  constructor(maxBytes: number) {
    super('cognitive memory storage limit (' + maxBytes + ' bytes) reached; offline compaction or administrator cleanup required')
    this.name = 'CognitiveMemoryCapacityError'
  }
}
const STOP_WORDS = new Set([
  'a', 'about', 'after', 'all', 'and', 'are', 'at', 'be', 'been', 'by', 'de', 'del', 'el', 'en', 'es', 'for', 'from', 'has', 'have',
  'i', 'in', 'is', 'it', 'la', 'las', 'los', 'my', 'of', 'on', 'or', 'que', 'the', 'to', 'un', 'una', 'with', 'y',
])
const TOKEN_ALIASES: Readonly<Record<string, string>> = {
  always: 'prefer',
  breve: 'short',
  concise: 'short',
  corto: 'short',
  corta: 'short',
  detailed: 'long',
  detail: 'long',
  detallado: 'long',
  extensa: 'long',
  extenso: 'long',
  prefer: 'prefer',
  prefiero: 'prefer',
  remember: 'remember',
  recuerda: 'remember',
  sandbox: 'sandbox',
}

/** Durable append-only cognitive ledger with derived hybrid retrieval. */
export class CognitiveMemoryLedger {
  /** Resolved JSONL path used by this ledger. */
  readonly path: string
  private readonly records = new Map<MemoryId, CognitiveMemoryRecord>()
  // IDs only. Read the authoritative version on every lookup, never cached prompt text.
  private readonly promptIds = new Set<MemoryId>()
  private readonly bySubject = new Map<string, MemoryId>()
  private readonly semanticIds = new Set<MemoryId>()
  private readonly latest = new Map<string | undefined, number>()
  private readonly sourceIndex = new Map<string, MemoryId>()
  private writeChain: Promise<void> = Promise.resolve()
  private operationChain: Promise<void> = Promise.resolve()
  private loadFailed = false
  // Index immutable ledger versions, never query results. Every query still
  // applies current project, visibility, supersession and retention filters.
  private terms = new WeakMap<CognitiveMemoryRecord, Set<string>>()
  private indexedChars = 0

  private searchTerms(record: CognitiveMemoryRecord): Set<string> {
    const cached = this.terms.get(record)
    if (cached) return cached
    const entities = record.entities.map(entity => entity.value).join(' ')
    const text = `${record.summary} ${record.content} ${record.subject ?? ''} ${record.value ?? ''} ${entities}`
    const terms = tokenize(text)
    if (this.indexedChars + text.length <= 2_000_000) {
      this.terms.set(record, terms)
      this.indexedChars += text.length
    }
    return terms
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.operationChain.then(operation)
    this.operationChain = pending.then(() => undefined, () => undefined)
    return pending
  }

  /**
   * @param path - JSONL path owned by this ledger.
   * @param maxBytes - Hard write ceiling; existing records remain readable.
   */
  constructor(path: string, private readonly maxBytes = DEFAULT_COGNITIVE_MAX_BYTES) {
    if (path.trim() === '') throw new TypeError('cognitive memory ledger path must be non-empty')
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new TypeError('cognitive memory byte limit must be a positive safe integer')
    this.path = resolve(path)
  }

  /** Load canonical event rows and lifecycle rows without compacting them. */
  async load(): Promise<void> {
    return this.serialize(() => this.loadInternal())
  }

  private async loadInternal(): Promise<void> {
    await this.writeChain
    this.records.clear()
    this.promptIds.clear()
    this.semanticIds.clear()
    this.bySubject.clear()
    this.latest.clear()
    this.sourceIndex.clear()
    this.terms = new WeakMap()
    this.indexedChars = 0
    this.loadFailed = false
    try {
      for await (const { row } of readCognitiveRows(this.path)) {
        if (row !== undefined && !isTransientChunkRow(row)) this.applyRow(row)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      this.loadFailed = true
      this.records.clear()
      this.promptIds.clear()
      this.semanticIds.clear()
      this.bySubject.clear()
      this.latest.clear()
      this.sourceIndex.clear()
      throw error
    }
  }

  /**
   * Add one source event or consolidate it into an existing semantic fact.
   * Replaying the same source event is idempotent; no canonical event is pruned.
   * @param input - Redacted event projection.
   * @returns The active or explicitly forgotten record for that source.
   */
  async remember(input: CognitiveMemoryInput): Promise<CognitiveMemoryRecord> {
    return this.serialize(() => this.rememberInternal(input))
  }

  /** Replace a specific reviewed note without a gap between tombstone and replacement.
   * @param id - Active owner-selected memory.
   * @param input - Validated replacement in the same scope.
   * @returns Updated record.
   */
  async revise(id: MemoryId, input: CognitiveMemoryInput): Promise<CognitiveMemoryRecord> {
    return this.serialize(async () => {
      const old = this.records.get(id)
      if (!old || !personalMemory(old) || old.projectId !== input.projectId || old.subject !== input.subject
        || old.kind !== input.kind || input.sourceEventType !== 'owner/revision') throw Error('Stale memory')
      return this.rememberInternal(input, old)
    })
  }

  private async rememberInternal(input: CognitiveMemoryInput, reviewed?: CognitiveMemoryRecord): Promise<CognitiveMemoryRecord> {
    if (this.loadFailed) throw new Error('cognitive memory: initial ledger load failed; writes suspended')
    validateInput(input)
    const sourceKey = sourceKeyOf(input)
    // A past user message can receive a more specific fact key after an
    // upgrade. Its deletion still applies to that original source event.
    const deleted = input.sourceEventType === 'user/message'
      ? this.sourceIndex.get(deletedUserEvent(input)) : undefined
    const existingId = deleted ?? this.sourceIndex.get(sourceKey)
    if (existingId !== undefined) {
      const existing = this.records.get(existingId)
      if (existing !== undefined) return { ...existing }
    }

    const previous = reviewed ?? (input.subject === undefined || !input.layers.includes('semantic')
      ? undefined
      : this.currentSubject(input.subject, input.projectId))
    // Sessions can replay out of chronological order during startup.
    if (previous && input.sourceEventType === 'user/message' && input.occurredAt < previous.lastObservedAt) {
      return { ...previous }
    }
    const same = !reviewed && previous !== undefined && sameValue(previous, input)
    if (same) {
      const reinforced: CognitiveLedgerRow = {
        op: 'reinforce',
        id: previous.id,
        frequency: previous.frequency + 1,
        lastObservedAt: Math.max(previous.lastObservedAt, input.occurredAt),
        sourceKey,
      }
      await this.appendRows([reinforced])
      this.applyRow(reinforced)
      reportLearning('reinforced', input.layers.includes('procedural'))
      return { ...previous, frequency: reinforced.frequency, lastObservedAt: reinforced.lastObservedAt }
    }

    const record = makeRecord(input, previous?.id)
    const rows: CognitiveLedgerRow[] = [{ op: 'event', record }]
    if (previous !== undefined) {
      rows.push({ op: 'supersede', id: previous.id, supersededBy: record.id, validUntil: input.occurredAt })
    }
    await this.appendRows(rows)
    for (const row of rows) this.applyRow(row)
    reportLearning('recorded', input.layers.includes('procedural'))
    return { ...record }
  }

  /** Search records using lexical, entity, relation, metadata, and recency signals.
   * @param query - optional hybrid-search filters and result limit.
   * @returns ranked records with explainable matching signals.
   */
  search(query: CognitiveMemoryQuery = {}): CognitiveMemoryHit[] {
    const limit = query.limit ?? DEFAULT_LIMIT
    if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError('cognitive memory search limit must be a positive safe integer')
    const queryTokens = [...tokenize(query.query ?? '')]
    const semantic = query.layers?.length === 1 && query.layers[0] === 'semantic'
    let ids: ReadonlySet<MemoryId> | MemoryId[] | undefined
    if (query.promptOnly) {
      ids = semantic ? this.semanticIds : this.promptIds
      if (semantic && query.subject) {
        const exact = this.currentSubject(query.subject, query.projectId)
        ids = exact ? [exact.id] : []
      }
    }
    const pool = ids ? Array.from(ids, id => this.records.get(id)).filter(record => record !== undefined)
      : [...this.records.values()]
    const candidates = pool
      .filter(record => !query.personal || personalMemory(record))
      .filter(record => query.subject === undefined || record.subject === query.subject)
      .filter(record => query.includeHistory === true ? record.status !== 'forgotten' : record.status === 'active')
      .filter(record => query.layers === undefined || query.layers.some(layer => record.layers.includes(layer)))
      .filter(record => query.kind === undefined || record.kind === query.kind)
      .filter(record => record.projectId === query.projectId || query.projectId === undefined && !query.promptOnly && !query.strictProject)
      .filter(record => query.sessionId === undefined || record.sessionId === query.sessionId)
      .filter(record => query.from === undefined || record.provenance.occurredAt >= query.from)
      .filter(record => query.to === undefined || record.provenance.occurredAt <= query.to)
      .filter(record => query.entity === undefined || hasEntity(record, query.entity))

    if (candidates.length === 0) return []
    const bounds = recencyBounds(candidates)
    const hasQuery = queryTokens.length > 0
    const scored = candidates.flatMap((record) => {
      const textTokens = hasQuery
        ? this.searchTerms(record)
        : undefined
      const overlap = hasQuery && textTokens !== undefined
        ? queryTokens.filter(token => textTokens.has(token)).length
        : 0
      const entityMatches = query.entity === undefined
        ? hasQuery ? queryTokens.filter(token => record.entities.some(entity => entity.normalized === token)).length : 0
        : 1
      const relationMatches = hasQuery
        ? queryTokens.filter(token => record.relations.some(relation => relation.from === token || relation.to === token)).length
        : 0
      if (hasQuery && overlap === 0 && entityMatches === 0 && relationMatches === 0) return []
      const lexicalScore = hasQuery ? overlap / queryTokens.length : 0
      const entityScore = hasQuery ? Math.min(1, entityMatches / queryTokens.length) : query.entity === undefined ? 0 : 1
      const relationScore = hasQuery ? Math.min(1, relationMatches / queryTokens.length) : 0
      const recencyScore = recency(record.lastObservedAt, bounds)
      const score = lexicalScore * 0.5 + entityScore * 0.15 + relationScore * 0.1
        + record.importance * 0.1 + record.confidence * 0.1 + Math.min(1, Math.log2(record.frequency + 1) / 8) * 0.05 + recencyScore * 0.05
      const reasons = [
        ...lexicalScore > 0 ? [`lexical:${overlap}/${queryTokens.length}`] : [],
        ...entityScore > 0 ? ['entity-match'] : [],
        ...relationScore > 0 ? ['relation-match'] : [],
        `importance:${record.importance.toFixed(2)}`,
        `confidence:${record.confidence.toFixed(2)}`,
        `frequency:${String(record.frequency)}`,
      ]
      return [{ record: { ...record }, score, reasons }]
    })
    return scored.sort((left, right) => right.score - left.score || right.record.lastObservedAt - left.record.lastObservedAt)
      .slice(0, limit)
  }

  /**
   * Automatic recall with deterministic, non-destructive forgetting.
   * Old low-value episodic/working memories decay out of model context while
   * explicit search/history can still retrieve their canonical records.
   * @param query - Same filters as search; limit is applied after retention.
   * @returns Ranked active hits that remain strong enough for automatic context.
   */
  recall(query: CognitiveMemoryQuery = {}): CognitiveMemoryHit[] {
    const limit = query.limit ?? DEFAULT_LIMIT
    if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError('cognitive memory recall limit must be a positive safe integer')
    const overscan = Math.min(512, Math.max(limit, limit * 8))
    const ranked = this.search({ ...query, limit: overscan })
    if (ranked.length === 0) return []
    const referenceTime = this.latestActiveObservation(query.projectId)
    return ranked
      .filter(hit => isAutomaticallyRecallable(hit.record, referenceTime))
      .slice(0, limit)
  }

  /** Return all non-forgotten records for a subject, including superseded values.
   * @param subject - exact normalized subject to inspect.
   * @param projectId - optional project isolation key.
   * @returns chronological records, including superseded values.
   */
  history(subject: string, projectId?: string): CognitiveMemoryRecord[] {
    const normalized = normalize(subject)
    return [...this.records.values()]
      .filter(record => record.status !== 'forgotten' && normalize(record.subject ?? '') === normalized)
      .filter(record => projectId === undefined || record.projectId === projectId)
      .sort((left, right) => left.validFrom - right.validFrom || left.recordedAt - right.recordedAt)
      .map(record => ({ ...record }))
  }

  /** Return the latest active working records for a project or session.
   * @param projectId - optional project isolation key.
   * @param sessionId - optional session isolation key.
   * @param limit - positive maximum number of records.
   * @returns newest active working records.
   */
  working(projectId?: string, sessionId?: string, limit = 20): CognitiveMemoryRecord[] {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError('working memory limit must be a positive safe integer')
    return [...this.records.values()]
      .filter(record => record.status === 'active' && record.layers.includes('working'))
      .filter(record => projectId === undefined || record.projectId === projectId)
      .filter(record => sessionId === undefined || record.sessionId === sessionId)
      .sort((left, right) => right.lastObservedAt - left.lastObservedAt)
      .slice(0, limit)
      .map(record => ({ ...record }))
  }

  /** Return a chronological project or time-window view without using a summary index as authority.
   * @param query - project, session, history, and time-window filters.
   * @returns canonical records ordered by occurrence.
   */
  timeline(query: Pick<CognitiveMemoryQuery, 'projectId' | 'sessionId' | 'from' | 'to' | 'includeHistory'> = {}): CognitiveMemoryRecord[] {
    return [...this.records.values()]
      .filter(record => query.includeHistory === true ? record.status !== 'forgotten' : record.status === 'active')
      .filter(record => query.projectId === undefined || record.projectId === query.projectId)
      .filter(record => query.sessionId === undefined || record.sessionId === query.sessionId)
      .filter(record => query.from === undefined || record.provenance.occurredAt >= query.from)
      .filter(record => query.to === undefined || record.provenance.occurredAt <= query.to)
      .sort((left, right) => left.provenance.occurredAt - right.provenance.occurredAt || left.eventSeq - right.eventSeq)
      .map(record => ({ ...record }))
  }

  /** Read active owner-visible records without copying the chat archive.
   * @returns Current human evidence for local Settings.
   */
  personalRecords(): CognitiveMemoryRecord[] {
    const result: CognitiveMemoryRecord[] = []
    for (const id of this.semanticIds) {
      const record = this.records.get(id)
      if (record && personalMemory(record)) result.push({ ...record })
    }
    return result
  }

  /** Return every canonical record for audit; explicit tombstones remain visible here.
   * @returns all records ordered by recording time.
   */
  allRecords(): CognitiveMemoryRecord[] {
    return [...this.records.values()].sort((left, right) => left.recordedAt - right.recordedAt).map(record => ({ ...record }))
  }

  /** Append an explicit forget tombstone; the underlying canonical event remains auditable.
   * @param id - canonical cognitive record to mark forgotten.
   * @returns a promise that settles after the tombstone is durable.
   */
  async forget(id: MemoryId): Promise<void> {
    return this.serialize(() => this.forgetInternal(id))
  }

  private async forgetInternal(id: MemoryId): Promise<void> {
    if (this.loadFailed) throw new Error('cognitive memory: initial ledger load failed; writes suspended')
    const record = this.records.get(id)
    if (record === undefined || record.status === 'forgotten') return
    const row: CognitiveLedgerRow = { op: 'forget', id, forgottenAt: Date.now() }
    await this.appendRows([row])
    this.applyRow(row)
  }

  private currentSubject(subject: string, projectId?: string): CognitiveMemoryRecord | undefined {
    const id = this.bySubject.get(JSON.stringify([projectId, subject]))
    return id === undefined ? undefined : this.records.get(id)
  }

  private latestActiveObservation(projectId?: string): number {
    const cached = this.latest.get(projectId)
    if (cached !== undefined) return cached
    let latest = 0
    for (const record of this.records.values()) {
      if (record.status !== 'active') continue
      if (projectId !== undefined && record.projectId !== projectId) continue
      if (record.lastObservedAt > latest) latest = record.lastObservedAt
    }
    this.latest.set(projectId, latest)
    return latest
  }

  private async appendRows(rows: readonly CognitiveLedgerRow[]): Promise<void> {
    const lines = rows.map(row => JSON.stringify(row) + '\n')
    if (lines.some(line => Buffer.byteLength(line) > MAX_COGNITIVE_ROW_BYTES)) throw new Error('cognitive memory row exceeds size limit')
    const text = lines.join('')
    const task = this.writeChain.then(async () => {
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      // All writes to this owner-only index are serialized. Check the actual
      // file size before each append, including old indexes above the ceiling.
      const file = await open(this.path, 'a', 0o600)
      try {
        if ((await file.stat()).size + Buffer.byteLength(text) > this.maxBytes) {
          throw new CognitiveMemoryCapacityError(this.maxBytes)
        }
        await file.writeFile(text, 'utf8')
      } finally {
        await file.close()
      }
    })
    this.writeChain = task.then(() => undefined, () => undefined)
    await task
  }

  private indexActive(record: CognitiveMemoryRecord): void {
    if (record.subject && record.layers.includes('semantic')) {
      this.bySubject.set(JSON.stringify([record.projectId, record.subject]), record.id)
    }
    if (personalMemory(record) && this.indexedChars < 2_000_000) this.searchTerms(record)
    if (record.kind !== 'conversation' && record.kind !== 'interaction' && record.kind !== 'event') {
      this.promptIds.add(record.id)
      if (record.layers.includes('semantic')) this.semanticIds.add(record.id)
    }
    for (const key of [undefined, record.projectId]) {
      const latest = this.latest.get(key)
      if (latest !== undefined && record.lastObservedAt > latest) this.latest.set(key, record.lastObservedAt)
    }
  }

  private applyRow(row: CognitiveLedgerRow): void {
    if (row.op === 'event') {
      this.records.set(row.record.id, row.record)
      this.indexActive(row.record)
      this.sourceIndex.set(sourceKeyOf(row.record), row.record.id)
      // Reconcile earlier releases' two projections of the same human statement
      // during replay, including a delayed curator write after an owner edit.
      const source = row.record.provenance.sourceEventType
      if (source === 'user/message' && personalMemory(row.record)) {
        this.sourceIndex.set('human:' + eventKey(row.record), row.record.id)
      } else if (source.startsWith('autonomous/user-')) {
        const key = eventKey(row.record)
        this.sourceIndex.set('curated:' + key, row.record.id)
        const id = this.sourceIndex.get('human:' + key)
        const original = id && this.records.get(id)
        if (original && original.status !== 'active') {
          this.applyRow({ op: 'forget', id: row.record.id, forgottenAt: original.lastObservedAt })
        }
      }
      return
    }
    const existing = this.records.get(row.id)
    if (existing === undefined) return
    if (row.op === 'reinforce') {
      if (row.sourceKey !== undefined) this.sourceIndex.set(row.sourceKey, row.id)
      const updated = { ...existing, frequency: row.frequency, lastObservedAt: row.lastObservedAt }
      this.records.set(row.id, updated)
      if (updated.status === 'active') this.indexActive(updated)
      return
    }
    if (existing.provenance.sourceEventType === 'user/message') {
      const other = this.sourceIndex.get('curated:' + eventKey(existing))
      if (other && this.records.get(other)?.status === 'active') this.applyRow({ ...row, id: other })
    }
    const key = JSON.stringify([existing.projectId, existing.subject])
    if (this.bySubject.get(key) === row.id) this.bySubject.delete(key)
    this.promptIds.delete(row.id)
    this.semanticIds.delete(row.id)
    for (const key of [undefined, existing.projectId]) {
      if (existing.lastObservedAt === this.latest.get(key)) this.latest.delete(key)
    }
    if (row.op === 'supersede') {
      this.records.set(row.id, { ...existing, status: 'superseded', validUntil: row.validUntil, supersededBy: row.supersededBy })
    } else {
      this.records.set(row.id, { ...existing, status: 'forgotten' })
      if (existing.provenance.sourceEventType === 'user/message') this.sourceIndex.set(deletedUserEvent(existing), row.id)
    }
  }
}

function makeRecord(input: CognitiveMemoryInput, supersedes?: MemoryId): CognitiveMemoryRecord {
  const id = `cognitive-${randomUUID()}` as MemoryId
  const sourceUri = `session:${input.sessionId}#event:${String(input.eventSeq)}`
  const entities = input.entities === undefined ? [] : input.entities.map(entity => ({ ...entity }))
  const relations = input.relations === undefined
    ? entities.map(entity => ({ type: 'mentions' as const, from: sourceUri, to: entity.normalized }))
    : input.relations.map(relation => ({ ...relation }))
  return {
    id,
    sessionId: input.sessionId,
    eventSeq: input.eventSeq,
    kind: input.kind,
    layers: [...new Set(input.layers)],
    content: input.content,
    summary: input.summary,
    ...input.subject === undefined ? {} : { subject: input.subject },
    ...input.value === undefined ? {} : { value: input.value },
    ...input.projectId === undefined ? {} : { projectId: input.projectId },
    entities,
    relations,
    provenance: {
      sessionId: input.sessionId,
      eventSeq: input.eventSeq,
      sourceEventType: input.sourceEventType,
      sourceUri,
      occurredAt: input.occurredAt,
      ...input.projectId === undefined ? {} : { projectId: input.projectId },
    },
    confidence: input.confidence,
    importance: input.importance,
    frequency: 1,
    validFrom: input.occurredAt,
    recordedAt: Date.now(),
    lastObservedAt: input.occurredAt,
    status: 'active',
    ...supersedes === undefined ? {} : { supersedes },
  }
}

/** Identify durable, explicitly human-authored facts and project episodes.
 * @param record - Stored record with unmodified provenance.
 * @returns True for personal evidence available to the owner.
 */
export function personalMemory(record: CognitiveMemoryRecord): boolean {
  return record.status === 'active' && record.layers.includes('semantic')
    && ['user/message', 'owner/revision', 'owner/copy'].includes(record.provenance.sourceEventType)
    && ['preference', 'decision', 'fact', 'pending'].includes(record.kind)
}

function sameValue(record: CognitiveMemoryRecord, input: CognitiveMemoryInput): boolean {
  // Sorting tokens conflates distinct human names and reversals of a decision.
  if (input.subject?.startsWith('user.')) return (record.value ?? record.content) === (input.value ?? input.content)
  const left = normalize(record.value ?? record.content)
  const right = normalize(input.value ?? input.content)
  return left !== '' && left === right
}

function eventKey(record: CognitiveMemoryRecord): string {
  return JSON.stringify([record.projectId, record.sessionId, record.eventSeq])
}

function deletedUserEvent(input: { sessionId: string; eventSeq: number }): string {
  return 'forgotten-user:' + input.sessionId + ':' + String(input.eventSeq)
}

function sourceKeyOf(input: CognitiveMemoryInput | CognitiveMemoryRecord): string {
  const sourceEventType = 'provenance' in input ? input.provenance.sourceEventType : input.sourceEventType
  return createHash('sha256').update(JSON.stringify([input.sessionId, input.eventSeq, sourceEventType, input.kind, input.subject ?? ''])).digest('hex')
}

function hasEntity(record: CognitiveMemoryRecord, query: string): boolean {
  const target = normalize(query)
  return record.entities.some(entity => entity.normalized === target || entity.normalized.includes(target))
}

interface RecencyBounds {
  readonly oldest: number
  readonly newest: number
}

function recencyBounds(candidates: readonly CognitiveMemoryRecord[]): RecencyBounds {
  let oldest = Number.POSITIVE_INFINITY
  let newest = Number.NEGATIVE_INFINITY
  for (const record of candidates) {
    if (record.lastObservedAt < oldest) oldest = record.lastObservedAt
    if (record.lastObservedAt > newest) newest = record.lastObservedAt
  }
  return { oldest, newest }
}

function recency(observedAt: number, bounds: RecencyBounds): number {
  if (bounds.newest === bounds.oldest) return 1
  return (observedAt - bounds.oldest) / (bounds.newest - bounds.oldest)
}

function tokenize(value: string): Set<string> {
  const tokens = value.normalize('NFKD').toLocaleLowerCase().replace(/\p{Diacritic}/gu, '').match(/[\p{L}\p{N}_-]{2,}/gu) ?? []
  return new Set(tokens.map(token => TOKEN_ALIASES[token] ?? token).filter(token => !STOP_WORDS.has(token)))
}

/** Normalize identifiers and facts for deduplication and associative search.
 * @param value - text to tokenize and normalize.
 * @returns sorted canonical token text.
 */
export function normalize(value: string): string {
  return [...tokenize(value)].sort().join(' ')
}

function validateInput(input: CognitiveMemoryInput): void {
  if (typeof input.sessionId !== 'string' || input.sessionId.trim() === '') throw new TypeError('cognitive memory sessionId must be non-empty')
  if (!Number.isSafeInteger(input.eventSeq) || input.eventSeq < 0) throw new TypeError('cognitive memory eventSeq must be a non-negative safe integer')
  if (!KINDS.includes(input.kind)) throw new TypeError('cognitive memory kind is unsupported')
  const knownLayers = new Set<string>(LAYERS)
  if (input.layers.length === 0 || input.layers.some(layer => !knownLayers.has(layer))) throw new TypeError('cognitive memory layers are unsupported')
  if (typeof input.content !== 'string' || input.content.trim() === '' || input.content.length > MAX_CONTENT_LENGTH) throw new TypeError(`cognitive memory content must contain 1-${MAX_CONTENT_LENGTH} characters`)
  if (typeof input.summary !== 'string' || input.summary.trim() === '' || input.summary.length > MAX_SUMMARY_LENGTH) throw new TypeError(`cognitive memory summary must contain 1-${MAX_SUMMARY_LENGTH} characters`)
  if (typeof input.sourceEventType !== 'string' || input.sourceEventType.trim() === '') throw new TypeError('cognitive memory sourceEventType must be non-empty')
  if (!Number.isFinite(input.occurredAt) || input.occurredAt < 0) throw new TypeError('cognitive memory occurredAt must be a non-negative finite number')
  if (!Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1) throw new TypeError('cognitive memory confidence must be between 0 and 1')
  if (!Number.isFinite(input.importance) || input.importance < 0 || input.importance > 1) throw new TypeError('cognitive memory importance must be between 0 and 1')
  if (input.projectId !== undefined && (typeof input.projectId !== 'string' || input.projectId.trim() === '' || input.projectId.length > 256)) throw new TypeError('cognitive memory projectId is invalid')
  if (input.subject !== undefined && (typeof input.subject !== 'string' || input.subject.trim() === '' || input.subject.length > 256)) throw new TypeError('cognitive memory subject is invalid')
  if (input.value !== undefined && (typeof input.value !== 'string' || input.value.length > MAX_SUMMARY_LENGTH)) throw new TypeError('cognitive memory value is invalid')
  if (input.entities !== undefined && (!Array.isArray(input.entities) || input.entities.length > MAX_ENTITIES)) throw new TypeError('cognitive memory entities are invalid')
  if (input.relations !== undefined && (!Array.isArray(input.relations) || input.relations.length > MAX_RELATIONS)) throw new TypeError('cognitive memory relations are invalid')
}

/** Legacy auto-generated chunk index rows are redundant, never canonical messages or explicit facts. */
function isTransientChunkRow(row: CognitiveLedgerRow): boolean {
  return row.op === 'event'
    && row.record.provenance.sourceEventType === 'assistant/chunk'
    && row.record.subject === undefined
    && row.record.layers.includes('working')
    && !row.record.layers.includes('semantic')
    && ['event', 'error', 'pending'].includes(row.record.kind)
}

const MAX_COGNITIVE_ROW_BYTES = 1024 * 1024

/** Bounded streaming decoder; a corrupt/oversized row fails closed instead of replaying into an empty index. */
async function* readCognitiveRows(
  path: string, onBytes?: (bytes: Buffer) => void,
): AsyncGenerator<{ row: CognitiveLedgerRow | undefined; bytes: Buffer }> {
  let pending = Buffer.alloc(0)
  let line = 0
  const decode = (bytes: Buffer) => {
    line++
    if (bytes.length > MAX_COGNITIVE_ROW_BYTES) throw new Error('cognitive memory row ' + line + ' exceeds size limit')
    const text = bytes.toString('utf8').trim()
    if (text === '') return { row: undefined, bytes }
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      throw new Error('cognitive memory row ' + line + ' is not valid JSON')
    }
    return { row: validateRow(raw, line), bytes }
  }
  for await (const chunk of createReadStream(path, { highWaterMark: 64 * 1024 })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    onBytes?.(bytes)
    const data = pending.length === 0 ? bytes : Buffer.concat([pending, bytes])
    let offset = 0
    for (let end = data.indexOf(10, offset); end !== -1; end = data.indexOf(10, offset)) {
      yield decode(data.subarray(offset, end + 1))
      offset = end + 1
    }
    pending = Buffer.from(data.subarray(offset))
    if (pending.length > MAX_COGNITIVE_ROW_BYTES) throw new Error('cognitive memory row ' + (line + 1) + ' exceeds size limit')
  }
  if (pending.length > 0) yield decode(pending)
}

/**
 * Offline compaction from a frozen, independently backed-up source. Exclusive
 * destination creation never replaces a journal; failure leaves no success
 * receipt and the administrator must not activate the incomplete destination.
 */
export async function compactCognitiveLedger(source: string, destination: string): Promise<{
  sourceBytes: number
  destinationBytes: number
  retainedRows: number
  skippedChunks: number
  sourceSha256: string
  destinationSha256: string
}> {
  const before = await stat(source)
  if (!before.isFile()) throw new Error('cognitive source must be a regular file')
  const sourceHash = createHash('sha256')
  const destinationHash = createHash('sha256')
  let sourceBytes = 0
  let destinationBytes = 0
  let retainedRows = 0
  let skippedChunks = 0
  const output = await open(destination, 'wx', 0o600)
  let batch: Buffer[] = []
  let batchBytes = 0
  const flush = async () => {
    if (batchBytes === 0) return
    const bytes = Buffer.concat(batch, batchBytes)
    await output.writeFile(bytes)
    destinationHash.update(bytes)
    destinationBytes += bytes.length
    batch = []
    batchBytes = 0
  }
  try {
    for await (const { row, bytes } of readCognitiveRows(source, (data) => {
      sourceBytes += data.length
      sourceHash.update(data)
    })) {
      if (row !== undefined && isTransientChunkRow(row)) {
        skippedChunks++
        continue
      }
      if (row !== undefined) retainedRows++
      // The old loader accepts an unterminated final valid row. Ensure the
      // new index is append-safe even when such a source is compacted.
      const appendSafe = bytes.at(-1) === 10 ? bytes : Buffer.concat([bytes, Buffer.from('\n')])
      batch.push(appendSafe)
      batchBytes += appendSafe.length
      if (batchBytes >= MAX_COGNITIVE_ROW_BYTES) await flush()
    }
    await flush()
    await output.sync()
    const after = await stat(source)
    if (before.size !== sourceBytes || before.size !== after.size || before.mtimeMs !== after.mtimeMs
      || before.ino !== after.ino || before.dev !== after.dev) {
      throw new Error('cognitive source changed during offline compaction')
    }
    if ((await output.stat()).size !== destinationBytes) throw new Error('cognitive destination size verification failed')
    return {
      sourceBytes, destinationBytes, retainedRows, skippedChunks,
      sourceSha256: sourceHash.digest('hex'), destinationSha256: destinationHash.digest('hex'),
    }
  } finally {
    await output.close()
  }
}

function validateRow(value: unknown, line: number): CognitiveLedgerRow {
  if (typeof value !== 'object' || value === null || !('op' in value)) throw new TypeError(`cognitive memory row ${line} has no operation`)
  const row = value as {
    op?: unknown
    record?: unknown
    id?: unknown
    frequency?: unknown
    lastObservedAt?: unknown
    sourceKey?: unknown
    supersededBy?: unknown
    validUntil?: unknown
    forgottenAt?: unknown
  }
  if (row.op === 'event') {
    if (typeof row.record !== 'object' || row.record === null) throw new TypeError(`cognitive memory row ${line} has no record`)
    const record = row.record as CognitiveMemoryRecord
    const input: CognitiveMemoryInput = {
      sessionId: record.sessionId,
      eventSeq: record.eventSeq,
      kind: record.kind,
      layers: record.layers,
      content: record.content,
      summary: record.summary,
      sourceEventType: record.provenance.sourceEventType,
      occurredAt: record.provenance.occurredAt,
      ...record.projectId === undefined ? {} : { projectId: record.projectId },
      ...record.subject === undefined ? {} : { subject: record.subject },
      ...record.value === undefined ? {} : { value: record.value },
      entities: record.entities,
      relations: record.relations,
      confidence: record.confidence,
      importance: record.importance,
    }
    validateInput(input)
    if (typeof record.id !== 'string' || typeof record.recordedAt !== 'number' || record.status !== 'active' || typeof record.frequency !== 'number' || typeof record.lastObservedAt !== 'number') throw new TypeError(`cognitive memory row ${line} has invalid record identity`)
    if (record.provenance.sourceUri !== `session:${record.sessionId}#event:${String(record.eventSeq)}`) throw new TypeError(`cognitive memory row ${line} has invalid provenance`)
    return { op: 'event', record: { ...record, id: record.id, status: 'active' } }
  }
  if (row.op === 'reinforce' && typeof row.id === 'string' && typeof row.frequency === 'number' && Number.isSafeInteger(row.frequency) && row.frequency >= 1 && typeof row.lastObservedAt === 'number' && Number.isFinite(row.lastObservedAt)) {
    if (row.sourceKey !== undefined && (typeof row.sourceKey !== 'string' || !/^[a-f0-9]{64}$/u.test(row.sourceKey))) throw new TypeError(`cognitive memory row ${line} has invalid source key`)
    return { op: 'reinforce', id: row.id as MemoryId, frequency: row.frequency, lastObservedAt: row.lastObservedAt,
      ...row.sourceKey === undefined ? {} : { sourceKey: row.sourceKey } }
  }
  if (row.op === 'supersede' && typeof row.id === 'string' && typeof row.supersededBy === 'string' && typeof row.validUntil === 'number' && Number.isFinite(row.validUntil)) {
    return { op: 'supersede', id: row.id as MemoryId, supersededBy: row.supersededBy as MemoryId, validUntil: row.validUntil }
  }
  if (row.op === 'forget' && typeof row.id === 'string' && typeof row.forgottenAt === 'number' && Number.isFinite(row.forgottenAt)) {
    return { op: 'forget', id: row.id as MemoryId, forgottenAt: row.forgottenAt }
  }
  throw new TypeError(`cognitive memory row ${line} has unsupported operation`)
}

/** Publish only aggregate-safe metadata after a durable, non-duplicate ledger write. */
function reportLearning(action: 'recorded' | 'reinforced', procedural: boolean): void {
  try {
    const telemetry: EventEmitter = process
    telemetry.emit('phoenix:telemetry:learning', { at: Date.now(), action, procedural })
  } catch { /* Observability must never change a successful memory write. */ }
}
