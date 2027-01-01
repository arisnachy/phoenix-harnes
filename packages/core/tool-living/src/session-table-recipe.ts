/** Bounded, pure literal-table recipes. Data only: no code, I/O or permissions. */
import { createHash } from 'node:crypto'
type Row = Record<string, string>
type NumericOperand = number | { column: string }
type NumericOperator = 'add' | 'sub' | 'mul' | 'div' | 'min' | 'max'
const numericOperators: readonly NumericOperator[] = ['add', 'sub', 'mul', 'div', 'min', 'max']
type Transform = { op: 'trim' | 'lower' | 'upper'; column: string }
  | { op: 'filter-equals'; column: string; value: string }
  | { op: 'project'; columns: string[] }
  | { op: 'distinct' }
  | { op: 'sort' | 'sort-number'; column: string; direction: 'asc' | 'desc' }
  | { op: 'calculate'; output: string; operator: NumericOperator; args: [NumericOperand, NumericOperand] }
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
const STEP_REPAIR = 'FACTORY_TABLE_STEP: use 1-8 literal-table operations: trim, lower, upper, filter-equals, ' +
  'project, distinct, sort, sort-number, calculate; for non-table numeric calculation use phoenix_amplifier recipe-test or logos; for metrics use phoenix_evolution_analyze metrics.'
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
function boundedNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e12) throw Error('FACTORY_TABLE_NUMBER')
  return value
}
function numericCell(value: unknown): number {
  const text = cell(value)
  // Explicit ASCII decimal/exponent only. No whitespace, formula, hexadecimal, Infinity or coercion.
  if (!/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/u.test(text)) throw Error('FACTORY_TABLE_NUMBER')
  const result = boundedNumber(Number(text))
  if (result === 0 && /[1-9]/u.test((text.split(/[eE]/u)[0] ?? ''))) throw Error('FACTORY_TABLE_NUMBER')
  return result
}
function calculate(operator: NumericOperator, a: number, b: number): number {
  switch (operator) {
    case 'add': return boundedNumber(a + b)
    case 'sub': return boundedNumber(a - b)
    case 'mul': return boundedNumber(a * b)
    case 'div': if (b === 0) throw Error('FACTORY_TABLE_DIV_ZERO'); return boundedNumber(a / b)
    case 'min': return Math.min(a, b)
    case 'max': return Math.max(a, b)
  }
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
    if (!output.includes(key)) throw Error('FACTORY_TABLE_COLUMN: reference an active column from inputs or earlier calculate steps, ' +
      'not a projected-away or future column')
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
    if ((op === 'sort' || op === 'sort-number') && exact(raw, ['op', 'column', 'direction']) && (raw.direction === 'asc' || raw.direction === 'desc')) {
      return { op, column: activeColumn(raw.column), direction: raw.direction }
    }
    if (op === 'calculate' && exact(raw, ['op', 'output', 'operator', 'args'])
      && numericOperators.includes(raw.operator as NumericOperator) && Array.isArray(raw.args) && raw.args.length === 2) {
      const name = column(raw.output)
      if (input.includes(name) || output.includes(name)) throw Error('FACTORY_TABLE_COLUMN: calculate requires a new output column, ' +
        'not an existing input or active output')
      if (output.length >= MAX_COLUMNS) throw Error('FACTORY_TABLE_COLUMN: maximum 12 active columns; project unused columns first')
      const operand = (value: unknown): NumericOperand => {
        if (isRecord(value) && exact(value, ['column'])) return { column: activeColumn(value.column) }
        return boundedNumber(value)
      }
      const args: [NumericOperand, NumericOperand] = [operand(raw.args[0]), operand(raw.args[1])]
      output = [...output, name]
      return { op, output: name, operator: raw.operator as NumericOperator, args }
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
      case 'sort-number': {
        const direction = step.direction === 'asc' ? 1 : -1
        rows = rows.map(row => ({ row, value: numericCell(row[step.column]) }))
          .sort((a, b) => (a.value - b.value) * direction).map(item => item.row)
        break
      }
      case 'calculate': {
        const value = (row: Row, operand: NumericOperand) => typeof operand === 'number' ? operand : numericCell(row[operand.column])
        rows = rows.map(row => ({ ...row,
          [step.output]: String(calculate(step.operator, value(row, step.args[0]), value(row, step.args[1]))) }))
        break
      }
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
