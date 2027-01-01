/** Bounded, pure string-table recipes. Data only: no code, regex, I/O or permissions. */
import { createHash } from 'node:crypto'
type Row = Record<string, string>
type Transform = { op: 'trim' | 'lower' | 'upper'; column: string }
  | { op: 'filter-equals'; column: string; value: string }
  | { op: 'project'; columns: string[] }
  | { op: 'distinct' }
  | { op: 'sort'; column: string; direction: 'asc' | 'desc' }
/** Canonical bounded table recipe with an exact supplied-fixture fingerprint. */
export interface CheckedTableRecipe {
  columns: string[]
  outputColumns: string[]
  steps: Transform[]
  passed: number
  fixtureFingerprint: string
}
const MAX_ROWS = 64
const MAX_COLUMNS = 12
const MAX_STEPS = 8
const MAX_BYTES = 8192
const STEP_REPAIR = 'FACTORY_TABLE_STEP: use 1-8 string-table operations: trim, lower, upper, filter-equals, ' +
  'project, distinct, sort; for numeric calculation use phoenix_amplifier recipe-test or logos; for metrics use phoenix_evolution_analyze metrics.'
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const exact = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
function column(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/u.test(value)
    || Object.hasOwn(Object.prototype, value) || value === 'prototype') throw Error('FACTORY_TABLE_COLUMN')
  return value
}
function columns(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_COLUMNS) throw Error('FACTORY_TABLE_COLUMN')
  const list = value.map(column)
  if (new Set(list).size !== list.length) throw Error('FACTORY_TABLE_COLUMN')
  return list
}
function cell(value: unknown): string {
  if (typeof value !== 'string' || value.length > 256) throw Error('FACTORY_TABLE_CELL')
  return value
}
function readRows(value: unknown, fields: readonly string[]): Row[] {
  if (!isRecord(value) || !exact(value, ['rows'])) throw Error('FACTORY_TABLE_INPUT')
  if (!Array.isArray(value.rows) || value.rows.length > MAX_ROWS) throw Error('FACTORY_TABLE_ROWS')
  return value.rows.map((row: unknown) => {
    if (!isRecord(row) || !exact(row, fields)) throw Error('FACTORY_TABLE_ROW')
    return Object.fromEntries(fields.map(key => [key, cell(row[key])]))
  })
}
function parseSteps(value: unknown, input: string[]): { steps: Transform[]; output: string[] } {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_STEPS) throw Error(STEP_REPAIR)
  let output = [...input]
  const activeColumn = (name: unknown): string => {
    const key = column(name)
    if (!output.includes(key)) throw Error('FACTORY_TABLE_COLUMN')
    return key
  }
  const steps = value.map((raw: unknown): Transform => {
    if (!isRecord(raw)) throw Error(STEP_REPAIR)
    const op = raw.op
    if ((op === 'trim' || op === 'lower' || op === 'upper') && exact(raw, ['op', 'column'])) {
      return { op, column: activeColumn(raw.column) }
    }
    if (op === 'filter-equals' && exact(raw, ['op', 'column', 'value'])) {
      return { op, column: activeColumn(raw.column), value: cell(raw.value) }
    }
    if (op === 'project' && exact(raw, ['op', 'columns'])) {
      const selected = columns(raw.columns).map(activeColumn)
      output = selected
      return { op, columns: selected }
    }
    if (op === 'distinct' && exact(raw, ['op'])) return { op }
    if (op === 'sort' && exact(raw, ['op', 'column', 'direction']) && (raw.direction === 'asc' || raw.direction === 'desc')) {
      return { op, column: activeColumn(raw.column), direction: raw.direction }
    }
    throw Error(STEP_REPAIR)
  })
  return { steps, output }
}
function compare(a: string, b: string): number { return a === b ? 0 : a < b ? -1 : 1 }
function transformRows(initial: Row[], steps: readonly Transform[]): Row[] {
  let rows = initial
  for (const step of steps) {
    switch (step.op) {
      case 'trim': case 'lower': case 'upper': {
        const fn = step.op === 'trim' ? (s: string) => s.trim()
          : step.op === 'lower' ? (s: string) => s.toLowerCase() : (s: string) => s.toUpperCase()
        rows = rows.map(row => ({ ...row, [step.column]: cell(fn(cell(row[step.column]))) }))
        break
      }
      case 'filter-equals': rows = rows.filter(row => row[step.column] === step.value); break
      case 'project': rows = rows.map(row => Object.fromEntries(step.columns.map(key => [key, cell(row[key])]))); break
      case 'distinct': {
        const seen = new Set<string>()
        rows = rows.filter((row) => {
          const key = JSON.stringify(row)
          if (seen.has(key)) return false
          seen.add(key)
          return true
        })
        break
      }
      case 'sort': rows = [...rows].sort((a, b) => compare(cell(a[step.column]), cell(b[step.column])) * (step.direction === 'asc' ? 1 : -1)); break
    }
  }
  if (Buffer.byteLength(JSON.stringify({ rows }), 'utf8') > MAX_BYTES) throw Error('FACTORY_TABLE_OUTPUT_LIMIT')
  return rows
}
/** Validate declarative table steps and evaluate three to eight distinct fixtures.
 * @param value - Untrusted synthetic definition, including exact test expectations.
 * @returns Verified detached recipe and fingerprint, not permission or independent validation.
 */
export function verifyTableRecipe(value: Record<string, unknown>): CheckedTableRecipe {
  if (!exact(value, ['id', 'title', 'kind', 'columns', 'steps', 'fixtures']) || value.kind !== 'table'
    || typeof value.id !== 'string' || !/^[a-z][a-z0-9_-]{0,47}$/u.test(value.id)
    || typeof value.title !== 'string' || !value.title.trim() || value.title.length > 100) throw Error('FACTORY_FIELDS')
  const input = columns(value.columns)
  const parsed = parseSteps(value.steps, input)
  if (!Array.isArray(value.fixtures) || value.fixtures.length < 3 || value.fixtures.length > 8) throw Error('FACTORY_TABLE_FIXTURES')
  const seen = new Set<string>()
  const evidence = createHash('sha256')
  for (const fixture of value.fixtures as unknown[]) {
    if (!isRecord(fixture) || !exact(fixture, ['inputs', 'expected'])) throw Error('FACTORY_TABLE_FIXTURES')
    const rows = readRows(fixture.inputs, input)
    const key = JSON.stringify(rows)
    if (seen.has(key)) throw Error('FACTORY_TABLE_DUPLICATE_FIXTURE')
    seen.add(key)
    const expected = readRows(fixture.expected, parsed.output)
    evidence.update(JSON.stringify([rows, expected]))
    if (JSON.stringify(transformRows(rows, parsed.steps)) !== JSON.stringify(expected)) throw Error('FACTORY_TABLE_FIXTURE_FAILED')
  }
  return { columns: input, outputColumns: parsed.output, steps: parsed.steps, passed: seen.size, fixtureFingerprint: evidence.digest('hex') }
}
/** Apply a previously checked recipe to new, bounded literal rows.
 * @param recipe - Validated program from the factory or verifier.
 * @param inputs - Exact input row map, treated as data only.
 * @returns Deterministic output rows without evaluating their strings.
 */
export function executeTableRecipe(recipe: CheckedTableRecipe, inputs: unknown): { results: { rows: Row[] }; deterministic: true } {
  return { results: { rows: transformRows(readRows(inputs, recipe.columns), recipe.steps) }, deterministic: true }
}
