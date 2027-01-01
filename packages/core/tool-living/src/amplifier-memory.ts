/** Persist only explicit, fixture-checked pure programs in the existing
 * cognitive ledger. No new database, execution permissions or background job. */
import { createHash } from 'node:crypto'
import { executeNumericRecipe, verifyNumericRecipe } from './amplifier.ts'
import type { AdaptiveApprovalService } from './approved-action.ts'
import { executeTableRecipe, verifyTableRecipe } from './session-table-recipe.ts'
import { livingActionSafety } from './living-action-safety.ts'

type RecordRow = {
  subject?: string
  value?: string
  projectId?: string
  sessionId: string
  status: string
  kind?: string
  provenance?: { sourceEventType: string }
}
type RecipeMemory = {
  projectIdForSession(sessionId: string): string | undefined
  allCognitiveRecords(): RecordRow[]
  rememberCognitive(input: {
    sessionId: string
    eventSeq: number
    projectId?: string
    kind: 'skill'
    layers: readonly ['procedural']
    subject: string
    content: string
    summary: string
    value: string
    sourceEventType: string
    occurredAt: number
    confidence: number
    importance: number
  }): Promise<RecordRow>
}
/** Calling session and existing approval and durable memory services. */
export type RecipeContext = {
  memory: RecipeMemory
  sessionId: string
  eventSeq: number
  agent?: unknown
  signal?: AbortSignal
  ask?: AdaptiveApprovalService
}
const PREFIX = 'phoenix.amplifier.recipe.'
const TABLE_PREFIX = 'phoenix.amplifier.table-recipe.v1.'
const TABLE_SAVE_SOURCE = 'tool/phoenix_recipe_save_table'
const MAX_SAVE_BYTES = 2000
const MAX_RECORDS = 32
type RecipeKind = 'numeric' | 'table'
type SaveRecipeReceipt = { id: string; stored: true; reused: boolean; fixtures: number }
type StoredNumericResult = ReturnType<typeof executeNumericRecipe> & { id: string; fixtureCount: number; externalValidation: false }
type RecipeCatalogEntry = {
  id: string
  kind: RecipeKind
  name?: string
  inputs: string[]
  outputs: string[]
  fixtures: number
}
type RecipeCatalog = { recipes: RecipeCatalogEntry[]; omittedInvalid: number; truncated: boolean; externalPermissions: false }
type RecipeDescription = RecipeCatalogEntry & {
  runOperation: 'run' | 'run-table'
  inputShape: 'numeric-object' | 'literal-string-rows'
  operations: string[]
  deterministic: true
  externalPermissions: false
  independentValidation: false
}
type StoredTableResult = ReturnType<typeof executeTableRecipe> & {
  id: string
  fixtureCount: number
  externalValidation: false
  externalPermissions: false
}
const inFlight = new WeakMap<RecipeMemory, Set<string>>()
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const scope = (row: RecordRow, projectId: string | undefined, sessionId: string) => projectId === undefined
  ? row.projectId === undefined && row.sessionId === sessionId : row.projectId === projectId
const sensitiveTablePatterns = [
  /bearer\s+\S+/iu,
  /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|secret|authorization|cookie)\s*[:=]\s*\S+/iu,
  /\b(?:sk-[a-z0-9_-]+|gh[pousr]_[a-z0-9_]+|xox[baprs]-[a-z0-9_-]+)\b/iu,
  /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/iu,
]
function rows(ctx: RecipeContext, projectId: string | undefined) {
  return ctx.memory.allCognitiveRecords().filter(row =>
    (row.subject?.startsWith(PREFIX) || row.subject?.startsWith(TABLE_PREFIX)) && scope(row, projectId, ctx.sessionId))
}
function isReviewedRecord(row: RecordRow, table: boolean): boolean {
  return !table || (row.kind === 'skill' && row.provenance?.sourceEventType === TABLE_SAVE_SOURCE)
}
function checkedSize(raw: string): void {
  if (Buffer.byteLength(raw, 'utf8') > MAX_SAVE_BYTES) throw Error('AMPLIFIER_RECIPE_SAVE_LIMIT')
}
function exactTableDefinition(raw: string): Record<string, unknown> {
  const value: unknown = JSON.parse(raw)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Error('FACTORY_FIELDS')
  return value as Record<string, unknown>
}

/** Save a verified numeric recipe after exact human review.
 * @param raw - Bounded numeric definition and supplied fixtures.
 * @param ctx - Calling session, durable memory and approval service.
 * @returns Scope-bound receipt with supplied fixture count.
 */
export async function saveNumericRecipe(raw: string, ctx: RecipeContext): Promise<SaveRecipeReceipt> {
  checkedSize(raw)
  const checked = verifyNumericRecipe(JSON.parse(raw))
  const canonical = JSON.stringify({ program: checked.program, fixtures: checked.fixtures })
  checkedSize(canonical)
  return saveCheckedRecipe(canonical, checked.passed, 'numeric', ctx)
}

/** Save a verified pure table recipe only after exact human review.
 * @param raw - Bounded non-sensitive table definition with supplied fixtures.
 * @param ctx - Calling root session, memory ledger and approval service.
 * @returns Scope-bound receipt; no external permission or independent validation.
 */
export async function saveTableRecipe(raw: string, ctx: RecipeContext): Promise<SaveRecipeReceipt> {
  checkedSize(raw)
  const value = exactTableDefinition(raw)
  const checked = verifyTableRecipe(value)
  const canonical = JSON.stringify(value)
  checkedSize(canonical)
  // Reject known patterns before the durable memory sanitizer could rewrite the approved definition.
  if (!livingActionSafety(value) || sensitiveTablePatterns.some(pattern => pattern.test(canonical))) {
    throw Error('AMPLIFIER_RECIPE_SENSITIVE_INPUT')
  }
  return saveCheckedRecipe(canonical, checked.passed, 'table', ctx)
}

async function saveCheckedRecipe(canonical: string, passed: number, kind: RecipeKind, ctx: RecipeContext): Promise<SaveRecipeReceipt> {
  if (ctx.signal?.aborted) throw Error('AMPLIFIER_RECIPE_APPROVAL_REQUIRED')
  const table = kind === 'table'
  const digest = hash(canonical)
  const subject = (table ? TABLE_PREFIX : PREFIX) + digest
  const projectId = ctx.memory.projectIdForSession(ctx.sessionId)
  const find = () => rows(ctx, projectId).find(row =>
    row.subject === subject && row.status === 'active' && row.value === canonical && isReviewedRecord(row, table))
  if (find()) return { id: digest, stored: true, reused: true, fixtures: passed }
  // Includes historical rows so forgetting cannot be used to grow the ledger indefinitely.
  if (rows(ctx, projectId).length >= MAX_RECORDS) throw Error('AMPLIFIER_RECIPE_QUOTA')
  if (!ctx.ask) throw Error('AMPLIFIER_RECIPE_APPROVAL_REQUIRED')
  const approvalId = table ? 'amplifier-save-table-recipe' : 'amplifier-save-recipe'
  const allow = table ? 'Guardar este procedimiento tabular' : 'Guardar este procedimiento numérico'
  const question = table
    ? '¿Guardar este procedimiento tabular y sus casos ficticios de prueba en la memoria de este ámbito?'
    : '¿Guardar este procedimiento y sus casos numéricos de prueba en la memoria de este ámbito?'
  const reply = await ctx.ask.ask({
    questions: [{ id: approvalId, header: 'PHOENIX · Aprendizaje verificable', question,
      detail: canonical, sensitive: true,
      options: [{ label: 'Cancelar', description: 'No se guarda nada.', recommended: true },
        { label: allow, description: 'Autoriza solo este procedimiento, sin permisos de ejecución externa.' }],
    }],
    ...(ctx.agent === undefined ? {} : { agent: ctx.agent }),
    ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
  })
  const answers = reply.answers?.filter(answer => answer.id === approvalId)
  const selected = answers?.[0]?.selected
  if (reply.automatic === true || ctx.signal?.aborted || answers?.length !== 1 || selected?.length !== 1 || selected[0] !== allow) {
    throw Error('AMPLIFIER_RECIPE_APPROVAL_REQUIRED')
  }
  if (ctx.memory.projectIdForSession(ctx.sessionId) !== projectId) throw Error('AMPLIFIER_RECIPE_SCOPE_CHANGED')
  const scopeKey = JSON.stringify([projectId ?? null, projectId === undefined ? ctx.sessionId : null])
  let active = inFlight.get(ctx.memory)
  if (!active) { active = new Set(); inFlight.set(ctx.memory, active) }
  if (active.has(scopeKey)) throw Error('AMPLIFIER_RECIPE_SAVE_BUSY')
  active.add(scopeKey)
  try {
    if (find()) return { id: digest, stored: true, reused: true, fixtures: passed }
    if (rows(ctx, projectId).length >= MAX_RECORDS) throw Error('AMPLIFIER_RECIPE_QUOTA')
    if (ctx.signal?.aborted || ctx.memory.projectIdForSession(ctx.sessionId) !== projectId) {
      throw Error('AMPLIFIER_RECIPE_SCOPE_CHANGED')
    }
    const label = table ? 'table' : 'numerical'
    const record = await ctx.memory.rememberCognitive({
      sessionId: ctx.sessionId, eventSeq: ctx.eventSeq,
      ...(projectId === undefined ? {} : { projectId }), kind: 'skill', layers: ['procedural'], subject,
      summary: 'Approved ' + label + ' recipe ' + digest + '; passed supplied fixtures; not independently validated.',
      content: 'Approved deterministic ' + label + ' recipe ' + digest, value: canonical,
      sourceEventType: table ? TABLE_SAVE_SOURCE : 'tool/phoenix_recipe_save',
      occurredAt: Date.now(), confidence: 0.8, importance: 0.5,
    })
    if (record.value !== canonical || record.subject !== subject || !scope(record, projectId, ctx.sessionId)
      || record.status !== 'active' || !isReviewedRecord(record, table) || !find()) throw Error('AMPLIFIER_RECIPE_PERSISTENCE_UNVERIFIED')
    return { id: digest, stored: true, reused: false, fixtures: passed }
  } finally { active.delete(scopeKey) }
}

function storedDefinition(prefix: string, digest: unknown, ctx: RecipeContext): { id: string; definition: string } {
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/u.test(digest)) throw Error('AMPLIFIER_RECIPE_ID')
  const projectId = ctx.memory.projectIdForSession(ctx.sessionId)
  const record = rows(ctx, projectId).find(row =>
    row.subject === prefix + digest && row.status === 'active' && isReviewedRecord(row, prefix === TABLE_PREFIX))
  if (!record?.value || hash(record.value) !== digest) throw Error('AMPLIFIER_RECIPE_NOT_FOUND')
  return { id: digest, definition: record.value }
}

/** Revalidate and run an approved stored numeric recipe.
 * @param digest - Exact SHA-256 recipe id.
 * @param inputs - New bounded numeric inputs.
 * @param ctx - Current memory scope.
 * @returns Deterministic result and supplied fixture count.
 */
export function runStoredNumericRecipe(digest: unknown, inputs: unknown, ctx: RecipeContext): StoredNumericResult {
  const stored = storedDefinition(PREFIX, digest, ctx)
  const checked = verifyNumericRecipe(JSON.parse(stored.definition))
  return { ...executeNumericRecipe(checked.program, inputs), id: stored.id, fixtureCount: checked.passed, externalValidation: false }
}

/** Revalidate and execute a saved table recipe on literal string rows only.
 * @param digest - Exact SHA-256 id of a reviewed table recipe.
 * @param inputs - Bounded literal rows, never evaluated as code.
 * @param ctx - Current root-session memory scope.
 * @returns Deterministic result and supplied fixture count.
 */
export function runStoredTableRecipe(digest: unknown, inputs: unknown, ctx: RecipeContext): StoredTableResult {
  const stored = storedDefinition(TABLE_PREFIX, digest, ctx)
  const checked = verifyTableRecipe(exactTableDefinition(stored.definition))
  return { ...executeTableRecipe(checked, inputs), id: stored.id, fixtureCount: checked.passed,
    externalValidation: false, externalPermissions: false }
}

/** Describe the reusable shape of an exact reviewed procedure without returning
 * its fixture values, expressions, filter literals or new execution permissions.
 * @param digest - Exact approved recipe SHA-256.
 * @param kind - Numeric or table kind from the catalog.
 * @param ctx - Current root-session memory scope.
 * @returns Revalidated input/output shapes and the appropriate pure operation.
 */
export function describeStoredRecipe(digest: unknown, kind: unknown, ctx: RecipeContext): RecipeDescription {
  if (kind !== 'numeric' && kind !== 'table') throw Error('AMPLIFIER_RECIPE_FIELDS')
  const stored = storedDefinition(kind === 'table' ? TABLE_PREFIX : PREFIX, digest, ctx)
  checkedSize(stored.definition)
  const flags = { deterministic: true, externalPermissions: false, independentValidation: false } as const
  if (kind === 'table') {
    const definition = exactTableDefinition(stored.definition)
    const checked = verifyTableRecipe(definition)
    if (typeof definition.id !== 'string') throw Error('FACTORY_FIELDS')
    return { id: stored.id, kind, name: definition.id, inputs: checked.columns, outputs: checked.outputColumns,
      fixtures: checked.passed, runOperation: 'run-table', inputShape: 'literal-string-rows',
      operations: checked.steps.map(step => step.op), ...flags }
  }
  const checked = verifyNumericRecipe(JSON.parse(stored.definition) as unknown)
  return { id: stored.id, kind, inputs: checked.program.inputs, outputs: checked.program.steps.map(step => step.output),
    fixtures: checked.passed, runOperation: 'run', inputShape: 'numeric-object',
    operations: checked.program.steps.map(step => typeof step.expression === 'number' ? 'constant'
      : 'var' in step.expression ? 'variable' : step.expression.op), ...flags }
}

/** List only approved, valid reusable procedure metadata in the calling scope.
 * @param ctx - Calling root-session and existing cognitive memory service.
 * @returns Bounded names, SHA-256 ids and field schemas; never fixture values or external permission.
 */
export function listStoredRecipes(ctx: RecipeContext): RecipeCatalog {
  const projectId = ctx.memory.projectIdForSession(ctx.sessionId)
  const active = rows(ctx, projectId).filter(row => row.status === 'active')
  const recipes: RecipeCatalogEntry[] = []
  const seen = new Set<string>()
  let omittedInvalid = 0
  for (const row of active.slice(0, MAX_RECORDS)) {
    try {
      const subject = row.subject ?? ''
      const table = subject.startsWith(TABLE_PREFIX)
      const digest = subject.slice((table ? TABLE_PREFIX : PREFIX).length)
      if (!/^[a-f0-9]{64}$/u.test(digest) || !row.value || hash(row.value) !== digest || !isReviewedRecord(row, table)) {
        throw Error('AMPLIFIER_RECIPE_NOT_FOUND')
      }
      checkedSize(row.value)
      if (seen.has(subject)) continue
      if (table) {
        const definition = exactTableDefinition(row.value)
        const checked = verifyTableRecipe(definition)
        if (typeof definition.id !== 'string') throw Error('FACTORY_FIELDS')
        recipes.push({ id: digest, kind: 'table', name: definition.id,
          inputs: checked.columns, outputs: checked.outputColumns, fixtures: checked.passed })
      } else {
        const checked = verifyNumericRecipe(JSON.parse(row.value))
        recipes.push({ id: digest, kind: 'numeric', inputs: checked.program.inputs,
          outputs: checked.program.steps.map(step => step.output), fixtures: checked.passed })
      }
      seen.add(subject)
    } catch { omittedInvalid++ }
  }
  return { recipes, omittedInvalid, truncated: active.length > MAX_RECORDS, externalPermissions: false }
}
