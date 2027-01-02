import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@phoenix-ai/cordis'
import type { Agent } from '@phoenix-ai/dsh-agent'
import { CallId } from '@phoenix-ai/dsh-llm'
import { afterEach, describe, expect, it } from 'vitest'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import { LivingCreationId } from '@phoenix-ai/dsh-living'
import LocalLivingRegistry from '@phoenix-ai/dsh-living-local'
import * as ToolLiving from '../src/index.ts'

const disposers: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(disposers.splice(0).reverse().map(dispose => dispose())) })

async function bench() {
  const root = new Context()
  const dir = await mkdtemp(join(tmpdir(), 'phoenix-tool-living-'))
  const promptFiber = await root.plugin(SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: false, persona: '' })
  const toolsFiber = await root.plugin(ToolRuntime, {})
  const livingFiber = await root.plugin(LocalLivingRegistry, { path: join(dir, 'living.json'), bridgePort: 0 })
  const toolFiber = await root.plugin(ToolLiving)
  disposers.push(
    () => promptFiber.dispose(),
    () => toolsFiber.dispose(),
    () => livingFiber.dispose(),
    () => toolFiber.dispose(),
  )
  return root
}

describe('tool-living', () => {
  it('saves an exact pure table recipe only after human review and reuses it after cold memory recovery', async () => {
    const root = await bench()
    const scope = (session: string) => session.startsWith('qa-table-') ? 'qa-project' : 'other-project'
    const records: Array<Record<string, unknown>> = []
    const memory = {
      projectIdForSession: scope,
      allCognitiveRecords: () => records,
      rememberCognitive: (input: Record<string, unknown>) => {
        const row = { ...input, status: 'active', provenance: { sourceEventType: input.sourceEventType } }
        records.push(row)
        return Promise.resolve(row)
      },
    }
    root.provide('learningMemory', memory as never)
    const payload = {
      id: 'clean-items', title: 'Clean synthetic items', kind: 'table', columns: ['item'],
      steps: [{ op: 'trim', column: 'item' }, { op: 'upper', column: 'item' }],
      fixtures: [' A ', ' b ', 'c'].map(item => ({ inputs: { rows: [{ item }] }, expected: { rows: [{ item: item.trim().toUpperCase() }] } })),
    }
    let reviewed = 0
    let automatic = true
    root.provide('userQuestions', { ask(input: { questions: Array<{ id: string; detail: string; sensitive: boolean; options: Array<{ label: string; recommended?: boolean }> }> }) {
      const q = input.questions[0]
      if (!q) throw Error('Expected one approval question')
      expect(q.sensitive).toBe(true)
      expect(JSON.parse(q.detail)).toEqual(payload)
      expect(q.options.find(option => option.recommended)?.label).toBe('Cancelar')
      reviewed++
      const option = q.options[1]
      if (!option) throw Error('Expected approval option')
      return Promise.resolve({ automatic, answers: [{ id: q.id, selected: [option.label] }] })
    } } as never)
    const actor = (id: string, origin?: string) => ({
      id, session: { id, seq: 1, header: origin ? { origin } : {}, events: [], append: () => ({}) },
    } as unknown as Agent)
    const call = (id: string, args: Record<string, unknown>, agent = actor('qa-table-a')) => root.tools.execute({
      name: 'phoenix_recipe', callId: CallId(id), arguments: args, agent, signal: new AbortController().signal,
    })
    expect((await call('table-auto', { operation: 'save-table', payload })).isError).toBe(true)
    expect(records).toHaveLength(0)
    automatic = false
    const save = await call('table-save', { operation: 'save-table', payload })
    expect(save.isError).toBe(false)
    if (save.isError || typeof save.value !== 'string') throw Error('Expected approved table receipt')
    const r = JSON.parse(save.value) as { id: string; stored: boolean; reused: boolean; fixtures: number }
    expect(r).toMatchObject({ stored: true, reused: false, fixtures: 3 })
    expect(r.id).toMatch(/^[a-f0-9]{64}$/u)
    expect(records).toHaveLength(1)
    const describeArgs = { operation: 'describe', payload: { id: r.id, kind: 'table' } }
    const description = await call('table-describe', describeArgs, actor('qa-table-b'))
    expect(description.isError).toBe(false)
    if (description.isError || typeof description.value !== 'string') throw Error('Expected reviewed recipe description')
    expect(JSON.parse(description.value)).toEqual({
      id: r.id, kind: 'table', name: 'clean-items', inputs: ['item'], outputs: ['item'], fixtures: 3,
      runOperation: 'run-table', inputShape: 'literal-string-rows', operations: ['trim', 'upper'],
      deterministic: true, externalPermissions: false, independentValidation: false,
    })
    expect((await call('table-describe-wrong-kind', { operation: 'describe', payload: { id: r.id, kind: 'numeric' } })).isError).toBe(true)
    expect((await call('table-describe-foreign', describeArgs, actor('qa-other'))).isError).toBe(true)
    expect((await call('table-describe-child', describeArgs, actor('qa-table-child', 'subagent'))).isError).toBe(true)
    expect((await call('table-describe-extra', { operation: 'describe', payload: { ...describeArgs.payload, extra: true } })).isError).toBe(true)
    expect(records).toHaveLength(1)

    expect(records[0]?.subject).toBe('phoenix.amplifier.table-recipe.v1.' + r.id)
    const repeat = await call('table-repeat', { operation: 'save-table', input_json: JSON.stringify(payload) })
    expect(repeat.isError || typeof repeat.value !== 'string' ? undefined : JSON.parse(repeat.value)).toMatchObject({ reused: true, id: r.id })
    expect(reviewed).toBe(2)
    const catalog = await call('table-catalog', { operation: 'list' })
    expect(catalog.isError).toBe(false)
    if (catalog.isError || typeof catalog.value !== 'string') throw Error('Expected scoped recipe catalog')
    expect(JSON.parse(catalog.value)).toMatchObject({ recipes: [
      { id: r.id, kind: 'table', name: 'clean-items', inputs: ['item'], outputs: ['item'], fixtures: 3 },
    ] })
    expect(catalog.value).not.toContain('Clean synthetic items')
    expect(catalog.value).not.toContain('expected')
    const legacyList = await call('table-legacy-catalog', { operation: 'list', input_json: '{ }' })
    expect(legacyList.isError).toBe(false)
    expect((await call('table-list-invalid', { operation: 'list', payload: { id: r.id } })).isError).toBe(true)
    const foreignCatalog = await call('table-foreign-catalog', { operation: 'list' }, actor('qa-other'))
    expect(foreignCatalog.isError || typeof foreignCatalog.value !== 'string' ? undefined : JSON.parse(foreignCatalog.value))
      .toMatchObject({ recipes: [] })
    expect((await call('table-child-catalog', { operation: 'list' }, actor('qa-table-child', 'subagent'))).isError).toBe(true)
    // Simulate reopening a process by replacing the stored record objects, not by caching a checked recipe.
    records.splice(0, records.length, ...JSON.parse(JSON.stringify(records)) as Array<Record<string, unknown>>)
    const run = { operation: 'run-table', payload: { id: r.id, inputs: { rows: [{ item: ' d ' }] } } }
    expect((await call('table-foreign', run, actor('qa-other'))).isError).toBe(true)
    expect((await call('table-child', run, actor('qa-table-child', 'subagent'))).isError).toBe(true)
    expect((await call('table-ambiguous', { ...run, input_json: '{}' })).isError).toBe(true)
    for (const [index, input_json] of ['null', '[]', '42', '{}', JSON.stringify({ ...run.payload, extra: true })].entries()) {
      expect((await call('table-malformed-' + String(index), { operation: 'run-table', input_json })).isError).toBe(true)
    }
    expect((await call('numeric-null', { operation: 'run', input_json: 'null' })).isError).toBe(true)
    expect(records).toHaveLength(1)

    const result = await call('table-run', run, actor('qa-table-b'))
    expect(result.isError || typeof result.value !== 'string' ? undefined : JSON.parse(result.value)).toMatchObject({ results: { rows: [{ item: 'D' }] }, fixtureCount: 3, externalValidation: false })
    const record = records[0]
    if (!record || typeof record.value !== 'string') throw Error('Expected stored definition')
    record.value += ' '
    expect((await call('table-tampered', run)).isError).toBe(true)
    expect((await call('table-describe-tampered', describeArgs)).isError).toBe(true)
    const corrupted = await call('table-corrupted-catalog',{ operation: 'list' })
    expect(corrupted.isError || typeof corrupted.value !== 'string' ? undefined : JSON.parse(corrupted.value))
      .toMatchObject({ recipes: [] })
  })

  it('shows the current factory operation without claiming a creation before execution', async () => {
    const root = await bench()
    const tool = root.tools.get('phoenix_tool_factory')
    const present = (operation: string, payload?: unknown) => tool?.presentCall?.({
      operation, ...(payload === undefined ? {} : { payload }),
    })
    expect(present('list')).toMatchObject({ title: 'PHOENIX · Consultar herramientas temporales', kind: 'read' })
    expect(present('create', {})).toMatchObject({ title: 'PHOENIX · Preparar herramienta temporal', kind: 'other' })
    expect(present('run', {})).toMatchObject({ title: 'PHOENIX · Ejecutar herramienta temporal', kind: 'other' })
    expect(present('remove', {})).toMatchObject({ title: 'PHOENIX · Retirar herramienta temporal', kind: 'other' })
  })
  it('lists temporary tools using the model-facing operation alone', async () => {
    const root = await bench()
    const agent = { id: 'qa-formula', session: { id: 'qa-formula', header: {}, events: [], append: () => ({}) } } as unknown as Agent
    const result = await root.tools.execute({ name: 'phoenix_tool_factory', callId: CallId('qa-list'),
      arguments: { operation: 'list' }, agent, signal: new AbortController().signal })
    expect(result.isError).toBe(false)
    expect(result.isError ? undefined : result.value).toBe('{"tools":[]}')
  })

  it('creates a native single-expression tool from structured payload, verifies distinct fixtures, and runs an unseen case', async () => {
    const root = await bench()
    const agent = { id: 'qa-formula', session: { id: 'qa-formula', header: {}, events: [], append: () => ({}) } } as unknown as Agent
    const call = (id: string, args: Record<string, unknown>) => root.tools.execute({ name: 'phoenix_tool_factory',
      callId: CallId(id), arguments: args, agent, signal: new AbortController().signal })
    const create = await call('qa-create', { operation: 'create', payload: {
      id: 'restock_needed', title: 'Restock to target', inputs: ['target', 'stock'], output: 'units',
      expression: { op: 'max', args: [0, { op: 'sub', args: [{ var: 'target' }, { var: 'stock' }] }] },
      fixtures: [{ inputs: { target: 10, stock: 3 }, expected: 7 },
        { inputs: { target: 10, stock: 15 }, expected: 0 },
        { inputs: { target: 24, stock: 24 }, expected: { units: 0 } }],
    } })
    expect(create.isError).toBe(false)
    if (create.isError || typeof create.value !== 'string') throw Error('Expected a factory receipt')
    expect(JSON.parse(create.value)).toMatchObject({
      id: 'restock_needed', fixturesPassed: 3, persistent: false, externalPermissions: false,
    })
    const run = await call('qa-unseen', { operation: 'run', payload: { id: 'restock_needed', inputs: { target: 30, stock: 17 } } })
    expect(run.isError).toBe(false)
    if (run.isError || typeof run.value !== 'string') throw Error('Expected a factory result')
    expect(JSON.parse(run.value)).toMatchObject({ results: { units: 13 }, fixtureCount: 3 })
    const foreign = { id: 'qa-other', session: { id: 'qa-other', header: {}, events: [], append: () => ({}) } } as unknown as Agent
    expect((await root.tools.execute({ name: 'phoenix_tool_factory', callId: CallId('qa-forbidden'),
      arguments: { operation: 'run', payload: { id: 'restock_needed', inputs: { target: 30, stock: 17 } } },
      agent: foreign, signal: new AbortController().signal })).isError).toBe(true)
  })
  it('executes table recipes through the real tool registry, scoped to the root session', async () => {
    const root = await bench()
    const agent = { id: 'qa-table', session: { id: 'qa-table', header: {}, events: [], append: () => ({}) } } as unknown as Agent
    const call = (id: string, args: Record<string, unknown>, owner = agent) => root.tools.execute({
      name: 'phoenix_tool_factory', callId: CallId(id), arguments: args, agent: owner, signal: new AbortController().signal,
    })
    const payload = {
      id: 'clean-names', title: 'Clean fictitious names', kind: 'table', columns: ['item'],
      steps: [{ op: 'trim', column: 'item' }, { op: 'upper', column: 'item' }, { op: 'distinct' }],
      fixtures: [' A ', ' b ', 'c'].map(item => ({ inputs: { rows: [{ item }] }, expected: { rows: [{ item: item.trim().toUpperCase() }] } })),
    }
    const verify = await root.tools.execute({ name: 'phoenix_amplifier', callId: CallId('qa-table-proof'),
      arguments: { operation: 'table-recipe-test', payload }, signal: new AbortController().signal })
    expect(verify.isError).toBe(false)
    if (verify.isError || typeof verify.value !== 'string') throw Error('Expected pure table receipt')
    expect(JSON.parse(verify.value)).toMatchObject({ kind: 'table', passed: 3, verifiedInputs: false,
      persistent: false, externalValidation: false, externalPermissions: false })
    expect(JSON.parse(verify.value)).not.toHaveProperty('fixtures')
    const amplifierSchema = root.tools.schemas().find(item => item.name === 'phoenix_amplifier')
    expect(amplifierSchema?.description).toContain('calculate')
    expect(amplifierSchema?.description).toContain('sort-number')
    const params = amplifierSchema?.parameters.properties as Record<string, { description?: string }> | undefined
    const example = /Numeric table example payload: (.+?) End example\./u.exec(params?.payload?.description ?? '')
    expect(example?.[1]).toBeDefined()
    const examplePayload: unknown = JSON.parse(example?.[1] ?? '{}')
    const exampleReceipt = await root.tools.execute({ name: 'phoenix_amplifier', callId: CallId('qa-worked-table-example'),
      arguments: { operation: 'table-recipe-test', payload: examplePayload }, signal: new AbortController().signal })
    expect(exampleReceipt.isError).toBe(false)
    if (exampleReceipt.isError || typeof exampleReceipt.value !== 'string') throw Error('Expected executable worked example')
    expect(JSON.parse(exampleReceipt.value)).toMatchObject({ kind: 'table', passed: 3, persistent: false, externalPermissions: false })
    const numericPayload = { id: 'rank-utility', title: 'Rank synthetic scores', kind: 'table', columns: ['gain', 'cost'],
      steps: [{ op: 'calculate', output: 'score', operator: 'div', args: [{ column: 'gain' }, { column: 'cost' }] }],
      fixtures: [2, 4, 6].map(gain => ({ inputs: { rows: [{ gain: String(gain), cost: '2' }] },
        expected: { rows: [{ gain: String(gain), cost: '2', score: String(gain/2) }] } })),
    }
    const numericProof = await root.tools.execute({ name: 'phoenix_amplifier', callId: CallId('qa-numeric-table-proof'),
      arguments: { operation: 'table-recipe-test', payload: numericPayload }, signal: new AbortController().signal })
    expect(numericProof.isError).toBe(false)
    if (numericProof.isError || typeof numericProof.value !== 'string') throw Error('Expected numeric table receipt')
    expect(JSON.parse(numericProof.value)).toMatchObject({ kind: 'table', passed: 3, persistent: false, externalPermissions: false })
    const before = await call('qa-table-before-create', { operation: 'list' })
    expect(before.isError ? undefined : before.value).toBe('{"tools":[]}')
    const made = await call('qa-table-create', { operation: 'create', payload })
    expect(made.isError).toBe(false)
    if (made.isError || typeof made.value !== 'string') throw Error('Expected table receipt')
    expect(JSON.parse(made.value)).toMatchObject({ id: 'clean-names', kind: 'table', fixturesPassed: 3,
      persistent: false, externalPermissions: false, externalValidation: false })
    const run = { operation: 'run', payload: { id: 'clean-names', inputs: { rows: [{ item: ' D ' }, { item: 'd' }, { item: ' e ' }] } } }
    const result = await call('qa-table-run', run)
    expect(result.isError).toBe(false)
    if (result.isError || typeof result.value !== 'string') throw Error('Expected table result')
    expect(JSON.parse(result.value)).toMatchObject({ results: { rows: [{ item: 'D' }, { item: 'E' }] }, fixtureCount: 3 })
    const child = { id: 'qa-child', session: { id: 'qa-child', header: { origin: 'subagent' }, events: [], append: () => ({}) } } as unknown as Agent
    expect((await call('qa-table-child', { operation: 'create', payload }, child)).isError).toBe(true)
    expect((await call('qa-table-invalid', { operation: 'run', payload: { id: 'clean-names', inputs: { rows: [{ item: 1 }] } } })).isError).toBe(true)
  })
  it('keeps legacy JSON transport and rejects ambiguous or missing payloads', async () => {
    const root = await bench()
    const agent = { id: 'qa-legacy', session: { id: 'qa-legacy', header: {}, events: [], append: () => ({}) } } as unknown as Agent
    const call = (id: string, args: Record<string, unknown>) => root.tools.execute({ name: 'phoenix_tool_factory',
      callId: CallId(id), arguments: args, agent, signal: new AbortController().signal })
    const listed = await call('qa-legacy-list', { operation: 'list', input_json: '{}' })
    expect(listed.isError).toBe(false)
    expect(listed.isError ? undefined : listed.value).toBe('{"tools":[]}')
    expect((await call('qa-conflict', { operation: 'list', payload: {}, input_json: '{}' })).isError).toBe(true)
    expect((await call('qa-missing', { operation: 'create' })).isError).toBe(true)
    expect((await call('qa-missing-run', { operation: 'run' })).isError).toBe(true)
  })
  it('verifies a single-expression recipe through the real read-only amplifier transport', async () => {
    const root = await bench()
    const call = (id: string, args: Record<string, unknown>) => root.tools.execute({ name: 'phoenix_amplifier',
      callId: CallId(id), arguments: args, signal: new AbortController().signal })
    const payload = {
      inputs: ['target', 'stock'], output: 'units', expression: {
        op: 'max', args: [0, { op: 'sub', args: [{ var: 'target' }, { var: 'stock' }] }],
      }, fixtures: [{ inputs: { target: 10, stock: 3 }, expected: 7 },
        { inputs: { target: 10, stock: 15 }, expected: 0 }, { inputs: { target: 24, stock: 24 }, expected: { units: 0 } }],
    }
    const result = await call('qa-simple-recipe', { operation: 'recipe-test', payload })
    expect(result.isError).toBe(false)
    if (result.isError || typeof result.value !== 'string') throw Error('Expected a native receipt')
    expect(JSON.parse(result.value)).toMatchObject({ passed: 3, verifiedInputs: false,
      program: { inputs: ['target', 'stock'], steps: [{ id: 'formula', dependsOn: [], output: 'units' }] },
      fixtures: [{ expected: { units: 7 } }, { expected: { units: 0 } }, { expected: { units: 0 } }],
    })
    expect((await call('qa-simple-bad', { operation: 'recipe-test', payload: { ...payload, expression: 'process.exit()' } })).isError).toBe(true)
    expect((await call('qa-simple-mixed', { operation: 'recipe-test', payload, input_json: '{}' })).isError).toBe(true)
    expect((await call('qa-simple-absent', { operation: 'recipe-test' })).isError).toBe(true)
    const legacy = await call('qa-legacy-recipe', { operation: 'recipe-test', input_json: JSON.stringify(payload) })
    expect(legacy.isError).toBe(false)
    if (legacy.isError || typeof legacy.value !== 'string') throw Error('Expected a legacy receipt')
    expect(JSON.parse(legacy.value)).toEqual(JSON.parse(result.value))
    const logos = await call('qa-structured-logos', { operation: 'logos', payload: {
      variables: { x: 3 }, expression: { op: 'mul', args: [{ var: 'x' }, 2] }, constraints: [{ op: 'eq', value: 6 }],
    } })
    expect(logos.isError).toBe(false)
    if (logos.isError || typeof logos.value !== 'string') throw Error('Expected a read-only arithmetic receipt')
    expect(JSON.parse(logos.value)).toMatchObject({ value: 6, valid: true })
  })
  it('mounts governed native speaker control and denies a missing target before device access', async () => {
    const root = await bench()
    const tool = root.tools.get('phoenix_audio_control')
    expect(tool).toBeDefined()
    const raw = await tool!.execute({ operation: 'mute' }, {} as never) as string
    expect(JSON.parse(raw)).toMatchObject({ status: 'denied', reason: 'CURRENT_TARGET_REQUIRED' })
  })
  it('legacy living_act is unable to execute without an interactive approval', async()=>{
    const root=await bench()
    const id=LivingCreationId('generic-installed-app')
    await root.living.remember({
      id,title:'Inventory app',kind:'inventory',targetLevel:'controllable',
      state:['stock'],actions:['adjust-stock'],events:['stock-changed'],resources:[],actors:[],
    })
    let calls=0
    const release=root.living.attach(id,{
      act:()=>{calls+=1;return { ok:true }},
      readState:()=>({ stock:10 }),subscribe:()=>()=>undefined,
    })
    const result=await root.tools.get('living_act')!.execute({
      id:'generic-installed-app',action:'adjust-stock',input_json:'{"count":2}',
    },{} as never) as { result_json:string }
    const payload=JSON.parse(result.result_json) as { status:string;executed:boolean }
    expect(payload.status).toBe('denied')
    expect(payload.executed).toBe(false)
    expect(calls).toBe(0)
    release()
  })


  it('exposes live tool registration without Living resource secrets or clinical records', async()=>{
    const root=await bench()
    await root.living.remember({
      id:LivingCreationId('warehouse-connector'),title:'Warehouse',
      kind:'inventory',targetLevel:'connected',
      state:['health'],actions:['get_stock'],events:[],
      resources:['phoenix-control://sensitive-bearer-token'],actors:[],
    })
    const tool=root.tools.get('system_runtime_inspect')
    expect(tool).toBeDefined()
    const raw=await tool!.execute({},{} as never) as string
    const result=JSON.parse(raw) as {
      registeredToolNames:string[]
      livingConnectors:{ id:string;declaredActions:string[];connected:boolean }[]
      permissions:string
    }
    expect(result.registeredToolNames).toContain('system_environment_inspect')
    expect(result.registeredToolNames).toContain('system_hardware_inspect')
    expect(result.registeredToolNames).toContain('adaptive_app_execute_approved')
    expect(result.livingConnectors.find(item=>item.id==='warehouse-connector')?.declaredActions).toEqual(['get_stock'])
    expect(JSON.stringify(result)).not.toContain('sensitive-bearer-token')
    expect(result.permissions).toContain('user-approval')
  })


  it('states one universal rule instead of enumerating creation domains', async () => {
    const root = await bench()
    const assembly = await root.systemPrompt.assemble()
    const section = assembly.sections.find(item => item.name === 'tool:living')
    expect(section?.text).toBe(ToolLiving.LIVING_CREATION_POLICY)
    expect(ToolLiving.LIVING_CREATION_POLICY).toContain('Universal Living Creation policy:')
    expect(ToolLiving.LIVING_CREATION_POLICY).toContain('deliverable is the mission')
    expect(ToolLiving.LIVING_CREATION_POLICY).toContain('native Living tools')
    expect(ToolLiving.LIVING_CREATION_POLICY).not.toMatch(/chess|spreadsheet|warehouse/i)
  })

  it('requires a connector for every Phoenix-created output with no static downgrade', async () => {
    expect(ToolLiving.LIVING_CREATION_POLICY).toContain('Phoenix connectivity is an optional enhancement')
    expect(ToolLiving.LIVING_CREATION_POLICY).toContain('Connector setup is fail-soft')
    expect(ToolLiving.LIVING_CREATION_POLICY).toContain('preserve any offline manifest')
  })

  it('requires telemetry, error surfacing, and live control surfaces', async () => {
    expect(ToolLiving.LIVING_CREATION_POLICY).toContain('expose only the smallest meaningful state/actions/events')
    expect(ToolLiving.LIVING_CREATION_POLICY).toContain('keep telemetry bounded')
  })

  it('gates background agents on explicit user consent with low-resource operation', async () => {
    expect(ToolLiving.LIVING_CREATION_POLICY).toContain('Keep agents optional and user-approved')
    expect(ToolLiving.LIVING_CREATION_POLICY).toContain('connectivity never implies background workers')
  })

  it('binds connector, telemetry, error, and manifest state to durable memory across every model', async () => {
    expect(ToolLiving.LIVING_CREATION_POLICY).toContain('retain enough resources in the manifest to reconnect later')
  })

  it('registers an unknown connected creation kind through the model-facing tool', async () => {
    const root = await bench()
    const tool = root.tools.get('living_register_creation')
    expect(tool).toBeDefined()
    const value = await tool!.execute({
      id: 'strange-1', title: 'Unforeseen thing', kind: 'future-kind-xyz', target_level: 'connected',
      state: ['revision', 'health', 'last_error', 'updated_at'], actions: [], events: [], resources: ['artifact'], actors: [],
    }, {} as never) as { connector_json: string }
    expect(value).toMatchObject({ id: 'strange-1', kind: 'future-kind-xyz', target_level: 'connected', achieved_level: 'static', connected: false })
    expect(JSON.parse(value.connector_json)).toMatchObject({ protocol: 'phoenix-living-http-v1', creation_id: 'strange-1' })
  })

  it('refuses static targets in the model-facing creation flow', async () => {
    const root = await bench()
    const tool = root.tools.get('living_register_creation')!
    await expect(tool.execute({
      id: 'static-1', title: 'Static attempt', kind: 'document', target_level: 'static',
      state: [], actions: [], events: [], resources: ['artifact'], actors: [],
    }, {} as never)).rejects.toThrow(/target_level/i)
  })

  it('auto-provisions one stable control link and emits secret-safe connector modules', async () => {
    const root = await bench()
    const register = root.tools.get('living_register_creation')!
    const first = await register.execute({
      id: 'app-1',
      title: 'Managed app',
      kind: 'future-app',
      target_level: 'controllable',
      state: ['status'],
      actions: ['refresh'],
      events: ['changed'],
      resources: ['source:C:/workspace/app-1'],
      actors: [],
    }, {} as never) as { connector_json: string }

    const firstConnector = JSON.parse(first.connector_json) as {
      protocol: string
      creation_id: string
      endpoint: string
      token: string
    }
    expect(firstConnector).toMatchObject({
      protocol: 'phoenix-living-http-v1',
      creation_id: 'app-1',
    })
    expect(firstConnector.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1\/living$/)
    expect(firstConnector.token.length).toBeGreaterThanOrEqual(32)

    const second = await register.execute({
      id: 'app-1',
      title: 'Managed app',
      kind: 'future-app',
      target_level: 'controllable',
      state: ['status'],
      actions: ['refresh'],
      events: ['changed'],
      resources: ['source:C:/workspace/app-1', 'deployment:local'],
      actors: [],
    }, {} as never) as { connector_json: string }
    const secondConnector = JSON.parse(second.connector_json) as { token: string }
    expect(secondConnector.token).toBe(firstConnector.token)

    const snapshot = root.living.inspect(LivingCreationId('app-1'))
    expect(snapshot.manifest.resources.filter(resource => resource.startsWith('phoenix-control://'))).toHaveLength(1)
    expect(snapshot.manifest.resources).toContain('deployment:local')

    const kit = await root.tools.get('living_get_connector_kit')!.execute({ id: 'app-1' }, {} as never) as {
      javascript_module: string
      python_module: string
      security_note: string
    }
    expect(kit.javascript_module).toContain('PHOENIX_CONTROL_TOKEN')
    expect(kit.python_module).toContain('PHOENIX_CONTROL_TOKEN')
    expect(kit.javascript_module).not.toContain(firstConnector.token)
    expect(kit.python_module).not.toContain(firstConnector.token)
    expect(kit.security_note).toMatch(/never expose.*bearer token/i)
  })

  it('refuses completion verification until the declared live level is really attached', async () => {
    const root = await bench()
    await root.living.remember({
      id: LivingCreationId('sim-1'), title: 'Simulation', kind: 'novel-system', targetLevel: 'controllable',
      state: ['tick'], events: ['tickChanged'], actions: ['advance'], resources: [], actors: [],
    })
    const verify = root.tools.get('living_verify_creation')!
    await expect(verify.execute({ id: 'sim-1' }, {} as never)).rejects.toThrow(/not ready/i)

    const dispose = root.living.attach(LivingCreationId('sim-1'), {
      readState: () => ({ tick: 0 }), subscribe: () => () => undefined, act: () => ({ ok: true }),
    })
    await expect(verify.execute({ id: 'sim-1' }, {} as never)).resolves.toMatchObject({
      id: 'sim-1', target_level: 'controllable', achieved_level: 'controllable', connected: true,
    })
    dispose()
  })

  it('forgets a creation only through the explicit destructive tool and detaches its provider', async () => {
    const root = await bench()
    const id = LivingCreationId('retired-1')
    await root.living.remember({
      id, title: 'Retired creation', kind: 'future-retired', targetLevel: 'static',
      state: [], actions: [], events: [], resources: ['artifact'], actors: [],
    })
    let detached = false
    root.living.attach(id, { subscribe: () => () => { detached = true } })

    const forget = root.tools.get('living_forget_creation')
    expect(forget).toBeDefined()
    await expect(forget!.execute({ id: 'retired-1' }, {} as never)).resolves.toEqual({ id: 'retired-1', forgotten: true })

    expect(detached).toBe(true)
    expect(root.living.list()).toEqual([])
    expect(() => root.living.inspect(id)).toThrow(/unknown living creation/i)
  })
})

describe('provider-neutral intelligence amplifier integration',()=>{
  it('registers a real deterministic tool and reports local verification without assuming model connectivity',async()=>{
    const root=await bench()
    const tool=root.tools.get('phoenix_amplifier')
    expect(tool).toBeDefined()
    const output=await tool!.execute({ operation:'logos',input_json:JSON.stringify({ variables:{ x:3 },expression:{ op:'mul',args:[{ var:'x' },4] },constraints:[{ op:'eq',value:12 }] }) },{} as never) as string
    expect(JSON.parse(output)).toMatchObject({ value:12,valid:true,verifiedInputs:false })
    const raw=await root.tools.get('system_runtime_inspect')!.execute({},{} as never) as string
    expect(JSON.parse(raw) as unknown).toMatchObject({ offlineVerification: { registered:true,requiresNetwork:false,requiresModelForCalculation:false,modelAvailability:'not-inspected' } })
  })
})
