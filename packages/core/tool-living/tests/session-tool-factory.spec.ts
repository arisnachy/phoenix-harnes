import { describe, expect, it } from 'vitest'
import { SessionToolFactory } from '../src/session-tool-factory.ts'

const definition = {
  id: 'double', title: 'Double a value',
  program: { inputs: ['x'], steps: [{ id: 'double-step', dependsOn: [], output: 'y',
    expression: { op: 'mul', args: [{ var: 'x' }, 2] } }] },
  fixtures: [{ inputs: { x: 1 }, expected: { y: 2 } },
    { inputs: { x: 2 }, expected: { y: 4 } },
    { inputs: { x: 3 }, expected: { y: 6 } }],
}
describe('session tool factory', () => {
  it('creates, discovers, executes and removes fixture-tested tools without persistence', () => {
    const factory = new SessionToolFactory()
    expect(factory.execute('session-a', 'create', JSON.stringify(definition))).toMatchObject({
      id: 'double', fixturesPassed: 3, persistent: false, externalPermissions: false,
    })
    expect(factory.execute('session-a', 'create', JSON.stringify(definition))).toMatchObject({ reused: true })
    expect(factory.execute('session-a', 'list', '{}')).toMatchObject({ tools: [{ id: 'double' }] })
    expect(factory.execute('session-a', 'run', '{"id":"double","inputs":{"x":9}}')).toMatchObject({
      results: { y: 18 }, deterministic: true, externalValidation: false,
    })
    expect(factory.execute('session-b', 'list', '{}')).toEqual({ tools: [] })
    expect(() => factory.execute('session-b', 'run', '{"id":"double","inputs":{"x":9}}')).toThrow('FACTORY_TOOL_NOT_FOUND')
    expect(factory.execute('session-a', 'remove', '{"id":"double"}')).toEqual({ id: 'double', removed: true })
    expect(factory.execute('session-a', 'list', '{}')).toEqual({ tools: [] })
  })
  it('does not exhaust live scope capacity with rejected tool definitions', () => {
    const factory = new SessionToolFactory()
    for (let i = 0; i < 64; i++) {
      expect(() => factory.execute('failed-' + String(i), 'create', JSON.stringify({ ...definition, fixtures: [] })))
        .toThrow('AMPLIFIER_RECIPE_FIXTURES')
    }
    expect(factory.execute('valid-session', 'create', JSON.stringify(definition))).toMatchObject({ id: 'double', fixturesPassed: 3 })
  })
  it('rejects malformed, duplicate or incorrect single-expression fixtures with no registered tool', () => {
    const factory = new SessionToolFactory()
    const formula = { id: 'formula', title: 'Double', inputs: ['x'], output: 'y',
      expression: { op: 'mul', args: [{ var: 'x' }, 2] },
      fixtures: [{ inputs: { x: 1 }, expected: 2 }, { inputs: { x: 2 }, expected: 4 }, { inputs: { x: 3 }, expected: 6 }] }
    const attempt = (data: unknown) => factory.execute('session-a', 'create', JSON.stringify(data))
    expect(() => attempt({ ...formula, expression: 'process.exit()' })).toThrow()
    expect(() => attempt({ ...formula, output: '__proto__' })).toThrow()
    expect(() => attempt({ ...formula, program: definition.program })).toThrow('FACTORY_FIELDS')
    expect(() => attempt({ ...formula, fixtures: [formula.fixtures[0], formula.fixtures[0], formula.fixtures[2]] })).toThrow('AMPLIFIER_DUPLICATE_FIXTURE')
    expect(() => attempt({ ...formula, fixtures: [...formula.fixtures.slice(0, 2), { inputs: { x: 3 }, expected: 99 }] })).toThrow('AMPLIFIER_RECIPE_FIXTURE_FAILED')
    expect(factory.execute('session-a', 'list', '{}')).toEqual({ tools: [] })
  })
  it('rejects failed fixtures and conflicting definitions rather than promoting them', () => {
    const factory = new SessionToolFactory()
    const broken = { ...definition, fixtures: [...definition.fixtures.slice(0, 2), { inputs: { x: 3 }, expected: { y: 999 } }] }
    expect(() => factory.execute('session-a', 'create', JSON.stringify(broken))).toThrow('AMPLIFIER_RECIPE_FIXTURE_FAILED')
    expect(factory.execute('session-a', 'list', '{}')).toEqual({ tools: [] })
    factory.execute('session-a', 'create', JSON.stringify(definition))
    expect(() => factory.execute('session-a', 'create', JSON.stringify({ ...definition, title: 'Changed' }))).toThrow('FACTORY_ID_EXISTS')
  })
})

const rowDefinition = {
  id: 'clean-catalog', title: 'Clean fictitious catalog', kind: 'table', columns: ['item', 'state', 'note'],
  steps: [{ op: 'trim', column: 'item' }, { op: 'lower', column: 'state' },
    { op: 'filter-equals', column: 'state', value: 'active' }, { op: 'project', columns: ['item'] },
    { op: 'distinct' }, { op: 'sort', column: 'item', direction: 'asc' }],
  fixtures: [
    { inputs: { rows: [{ item: ' B ', state: 'ACTIVE', note: 'x' }, { item: 'A', state: 'active', note: 'y' }] }, expected: { rows: [{ item: 'A' }, { item: 'B' }] } },
    { inputs: { rows: [{ item: 'X', state: 'inactive', note: 'z' }] }, expected: { rows: [] } },
    { inputs: { rows: [{ item: ' A ', state: 'active', note: 'x' }, { item: 'A', state: 'ACTIVE', note: 'y' }] }, expected: { rows: [{ item: 'A' }] } },
  ],
}

describe('session table tool factory', () => {
  it('creates a verified table transformation and uses it on a new independent fixture', () => {
    const factory = new SessionToolFactory()
    expect(factory.execute('session-a', 'create', JSON.stringify(rowDefinition))).toMatchObject({
      id: 'clean-catalog', kind: 'table', inputs: ['rows'], outputs: ['rows'], fixturesPassed: 3,
      deterministic: true, externalValidation: false, persistent: false, externalPermissions: false,
    })
    expect(factory.execute('session-a', 'list', '{}')).toMatchObject({ tools: [{ id: 'clean-catalog', kind: 'table',
      inputColumns: ['item', 'state', 'note'], outputColumns: ['item'] }] })
    expect(factory.execute('session-a', 'create', JSON.stringify(rowDefinition))).toMatchObject({ reused: true })
    expect(factory.execute('session-a', 'run', JSON.stringify({ id: 'clean-catalog', inputs: { rows: [
      { item: ' C ', state: 'ACTIVE', note: 'ignore' }, { item: 'B', state: 'Active', note: 'ignore' },
      { item: ' C', state: 'active', note: 'other' }, { item: 'A', state: 'off', note: 'ignore' },
    ] } }))).toMatchObject({ results: { rows: [{ item: 'B' }, { item: 'C' }] }, id: 'clean-catalog', externalValidation: false })
    expect(() => factory.execute('another-session', 'run', '{"id":"clean-catalog","inputs":{"rows":[]}}')).toThrow('FACTORY_TOOL_NOT_FOUND')
    expect(factory.execute('session-a', 'remove', '{"id":"clean-catalog"}')).toEqual({ id: 'clean-catalog', removed: true })
  })
  it('rejects unknown operations, removed columns, prototype fields and ambiguous definitions', () => {
    const factory = new SessionToolFactory()
    const create = (def: unknown) => factory.execute('session-a', 'create', JSON.stringify(def))
    expect(() => create({ ...rowDefinition, steps: [{ op: 'eval', code: 'process.exit()' }] })).toThrow('FACTORY_TABLE_STEP')
    expect(() => create({ ...rowDefinition, steps: [{ op: 'aggregate', column: 'item' }] }))
      .toThrow(/FACTORY_TABLE_STEP.*trim.*sort.*recipe-test/u)
    expect(() => create({ ...rowDefinition, steps: [{ op: 'project', columns: ['item'] }, { op: 'trim', column: 'note' }] })).toThrow('FACTORY_TABLE_COLUMN')
    expect(() => create({ ...rowDefinition, columns: ['__proto__'] })).toThrow('FACTORY_TABLE_COLUMN')
    expect(() => create({ ...rowDefinition, program: definition.program })).toThrow('FACTORY_FIELDS')
    expect(factory.execute('session-a', 'list', '{}')).toEqual({ tools: [] })
  })
  it('requires distinct canonical fixtures and exact expected results', () => {
    const factory = new SessionToolFactory()
    const create = (fixtures: unknown[]) => factory.execute('session-a', 'create', JSON.stringify({ ...rowDefinition, fixtures }))
    const first = rowDefinition.fixtures[0]!
    const duplicate = { ...first, inputs: { rows: first.inputs.rows.map(r => ({ note: r.note, state: r.state, item: r.item })) } }
    expect(() => create([first, duplicate, rowDefinition.fixtures[2]])).toThrow('FACTORY_TABLE_DUPLICATE_FIXTURE')
    expect(() => create([first, rowDefinition.fixtures[1], { ...rowDefinition.fixtures[2], expected: { rows: [] } }])).toThrow('FACTORY_TABLE_FIXTURE_FAILED')
    expect(factory.execute('session-a', 'list', '{}')).toEqual({ tools: [] })
  })
  it('does not reuse a recipe ID with different fixture evidence', () => {
    const factory = new SessionToolFactory()
    factory.execute('session-a', 'create', JSON.stringify(rowDefinition))
    const updated = { ...rowDefinition, fixtures: [rowDefinition.fixtures[0], rowDefinition.fixtures[1],
      { inputs: { rows: [{ item: 'D', state: 'active', note: '' }] }, expected: { rows: [{ item: 'D' }] } }] }
    expect(() => factory.execute('session-a', 'create', JSON.stringify(updated))).toThrow('FACTORY_ID_EXISTS')
  })
  it('bounds data and rejects malformed inputs without modifying a verified tool', () => {
    const factory = new SessionToolFactory()
    factory.execute('session-a', 'create', JSON.stringify(rowDefinition))
    const run = (inputs: unknown) => factory.execute('session-a', 'run', JSON.stringify({ id: 'clean-catalog', inputs }))
    expect(() => run({ rows: [{ item: 'abc', state: 'active', note: 'x', surprise: 'y' }] })).toThrow('FACTORY_TABLE_ROW')
    expect(() => run({ rows: [{ item: 1, state: 'active', note: 'x' }] })).toThrow('FACTORY_TABLE_CELL')
    expect(() => run({ rows: Array(65).fill({ item: 'x', state: 'off', note: '' }) })).toThrow('FACTORY_TABLE_ROWS')
    expect(() => run({ rows: [{ item: 'a'.repeat(257), state: 'active', note: '' }] })).toThrow('FACTORY_TABLE_CELL')
    expect(() => run({ rows: [], command: 'echo' })).toThrow('FACTORY_TABLE_INPUT')
    expect(run({ rows: [] })).toMatchObject({ results: { rows: [] } })
    expect(() => run({ rows: [{ item: 'abc', state: 'İ'.repeat(256), note: '' }] })).toThrow('FACTORY_TABLE_CELL')
    expect(run({ rows: [{ item: '=1+1', state: 'ACTIVE', note: '' }] })).toMatchObject({ results: { rows: [{ item: '=1+1' }] } })
  })
})
