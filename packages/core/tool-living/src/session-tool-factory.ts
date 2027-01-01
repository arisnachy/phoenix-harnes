/** Session-owned, fixture-tested numeric and text-table tools. No eval, shell, I/O, or new permissions. */
import { executeNumericRecipe, verifyNumericRecipe, verifySingleExpressionRecipe } from './amplifier.ts'

import { executeTableRecipe, verifyTableRecipe, type CheckedTableRecipe } from './session-table-recipe.ts'
type CheckedRecipe = ReturnType<typeof verifyNumericRecipe> | CheckedTableRecipe

/** Convert a single expression to the same bounded DAG verifier; never execute text. */
function checkedRecipe(data: Record<string, unknown>): CheckedRecipe {
  if (data.kind === 'table') return verifyTableRecipe(data)
  if (Object.hasOwn(data, 'program')) {
    if (Object.keys(data).some(key => !['id', 'title', 'program', 'fixtures'].includes(key))) throw Error('FACTORY_FIELDS')
    return verifyNumericRecipe({ program: data.program, fixtures: data.fixtures })
  }
  if (Object.keys(data).some(key => !['id', 'title', 'inputs', 'output', 'expression', 'fixtures'].includes(key))
    || typeof data.output !== 'string' || !Array.isArray(data.fixtures) || data.fixtures.length > 8) throw Error('FACTORY_FIELDS')
  return verifySingleExpressionRecipe({ inputs: data.inputs, output: data.output, expression: data.expression, fixtures: data.fixtures })
}

interface Entry {
  id: string
  title: string
  recipe: CheckedRecipe
}
interface Scope {
  expiresAt: number
  tools: Map<string, Entry>
}

export class SessionToolFactory {
  private readonly scopes = new Map<string, Scope>()

  private scope(key: string, create: boolean): Scope | undefined {
    if (!/^[A-Za-z0-9_:-]{1,128}$/u.test(key)) throw Error('FACTORY_SCOPE_REQUIRED')
    const now = Date.now()
    for (const [id, value] of this.scopes) {
      if (value.expiresAt <= now) this.scopes.delete(id)
    }
    let scope = this.scopes.get(key)
    if (scope === undefined && create) {
      if (this.scopes.size >= 64) throw Error('FACTORY_SCOPE_LIMIT')
      scope = { expiresAt: now + 24 * 60 * 60 * 1000, tools: new Map() }
      this.scopes.set(key, scope)
    }
    return scope
  }

  private describe(entry: Entry) {
    return {
      id: entry.id, title: entry.title,
      ...('program' in entry.recipe
        ? { inputs: entry.recipe.program.inputs, outputs: entry.recipe.program.steps.map(step => step.output) }
        : { kind: 'table', inputs: ['rows'], outputs: ['rows'],
          inputColumns: entry.recipe.columns, outputColumns: entry.recipe.outputColumns }),
      fixturesPassed: entry.recipe.passed, deterministic: true,
      externalValidation: false, persistent: false, externalPermissions: false,
    }
  }

  execute(key: string, operation: string, raw: string): unknown {
    if (Buffer.byteLength(raw, 'utf8') > 8192) throw Error('FACTORY_INPUT_LIMIT')
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('FACTORY_INPUT')
    const data = value as Record<string, unknown>
    const scope = this.scope(key, false)
    if (operation === 'list') {
      if (Object.keys(data).length !== 0) throw Error('FACTORY_FIELDS')
      return { tools: [...(scope?.tools.values() ?? [])].map(entry => this.describe(entry)) }
    }
    const id = data.id
    if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,47}$/u.test(id)) throw Error('FACTORY_ID')
    if (operation === 'create') {
      if (typeof data.title !== 'string' || data.title.trim().length === 0
        || data.title.length > 100) throw Error('FACTORY_FIELDS')
      const recipe = checkedRecipe(data)
      // A rejected definition must never consume a session slot.
      const targetScope = scope ?? this.scope(key, true)
      if (targetScope === undefined) throw Error('FACTORY_SCOPE_REQUIRED')
      const entry: Entry = { id, title: data.title.trim(), recipe }
      const existing = targetScope.tools.get(id)
      if (existing !== undefined) {
        if (JSON.stringify(existing) !== JSON.stringify(entry)) throw Error('FACTORY_ID_EXISTS')
        return { ...this.describe(existing), reused: true }
      }
      if (targetScope.tools.size >= 16) throw Error('FACTORY_TOOL_LIMIT')
      targetScope.tools.set(id, entry)
      return { ...this.describe(entry), reused: false }
    }
    if (operation === 'remove') {
      if (Object.keys(data).some(k => k !== 'id')) throw Error('FACTORY_FIELDS')
      return { id, removed: scope?.tools.delete(id) ?? false }
    }
    if (operation !== 'run' || Object.keys(data).some(k => k !== 'id' && k !== 'inputs')) throw Error('FACTORY_FIELDS')
    const entry = scope?.tools.get(id)
    if (entry === undefined) throw Error('FACTORY_TOOL_NOT_FOUND')
    const result = 'program' in entry.recipe
      ? executeNumericRecipe(entry.recipe.program, data.inputs) : executeTableRecipe(entry.recipe, data.inputs)
    return { ...result, id, fixtureCount: entry.recipe.passed, externalValidation: false }
  }
}
