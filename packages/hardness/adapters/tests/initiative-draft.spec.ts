import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JsonProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
import { describe, expect, it } from 'vitest'
import * as proposal from '../src/initiative-proposal.ts'
import { saveInitiativeDraftFile, type InitiativeDraft } from '../src/initiative-draft.ts'
import { runAmplifier } from '../../../core/tool-living/src/amplifier.ts'
import type { SessionEvent } from '@phoenix-ai/dsh-session'

type Draft = InitiativeDraft
const api=proposal as unknown as {
  prepareInitiativeDraft:(raw:unknown,allowed:boolean,events:readonly SessionEvent[])=>Draft|undefined
  validateInitiativeDraft:(raw:unknown)=>Draft
}
function prepare(raw:unknown,allowed:boolean,events:readonly SessionEvent[]=[]):Draft|undefined{
  expect(typeof api.prepareInitiativeDraft).toBe('function')
  return api.prepareInitiativeDraft(raw,allowed,events)
}
const body='Propuesta de inventario: registrar entradas y salidas en una tabla de control. Revisar diferencias al cierre y probar con datos ficticios antes de usarla.'
const document={ kind:'proposal',draft:{ kind:'document',body } }
const program={ inputs:['n'],steps:[{ id:'double',dependsOn:[],output:'d',expression:{ op:'mul',args:[{ var:'n' },2] } }] }
const fixtures=[{ inputs:{ n:1 },expected:{ d:2 } },{ inputs:{ n:3 },expected:{ d:6 } },{ inputs:{ n:0 },expected:{ d:0 } }]
function receipt(error=false,operation='recipe-test',cases:typeof fixtures=fixtures):readonly SessionEvent[]{
  return [
    { type:'turn/start',data:{ turn:1 } },
    { type:'tool/call',data:{ name:'phoenix_amplifier',callId:'qa-numeric',arguments:JSON.stringify({ operation,input_json:JSON.stringify({ program,fixtures:cases }) }) } },
    { type:'tool/result',data:{ error,message:{ source:{ callId:'qa-numeric' },content:[{ isError:error,content:[{ type:'text',text:JSON.stringify({ program,fixtures:cases,passed:3,verifiedInputs:false }) }] }] } } },
  ] as unknown as SessionEvent[]
}
function structuredReceipt(args: unknown, returned: unknown): readonly SessionEvent[] {
  return [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'tool/call', data: { name: 'phoenix_amplifier', callId: 'qa-structured', arguments: JSON.stringify(args) } },
    { type: 'tool/result', data: { message: { source: { callId: 'qa-structured' }, content: [
      { isError: false, content: [{ type: 'text', text: JSON.stringify(returned) }] },
    ] } } },
  ] as unknown as SessionEvent[]
}

describe('structured numeric initiative receipts', () => {
  const request = { kind: 'proposal', draft: { kind: 'numeric-tool' } }
  const expression = { op: 'mul', args: [{ var: 'n' }, 2] }
  const payload = { inputs: ['n'], output: 'd', expression, fixtures: [
    { inputs: { n: 1 }, expected: 2 }, { inputs: { n: 3 }, expected: 6 }, { inputs: { n: 0 }, expected: { d: 0 } },
  ] }
  const actual = { program: { inputs: ['n'], steps: [{ id: 'formula', dependsOn: [], output: 'd', expression }] },
    fixtures, passed: 3, verifiedInputs: false }

  it('retains the exact receipt from an approved structured single-expression recipe call', () => {
    const args = { operation: 'recipe-test', payload }
    const draft = prepare(request, true, structuredReceipt(args, actual))
    expect(draft).toMatchObject({ kind: 'numeric-tool', fixturesPassed: 3 })
    expect(draft && JSON.parse(draft.body)).toEqual(actual)
    expect(prepare(request, false, structuredReceipt(args, actual))).toBeUndefined()
    expect(prepare(request, true, structuredReceipt({ ...args, input_json: '{}' }, actual))).toBeUndefined()
  })

  it('accepts the same legacy DAG returned in topological order, including valid dotted output IDs', () => {
    const first = { id: 'first', dependsOn: [], output: 'a.one', expression: { op: 'mul', args: [{ var: 'n' }, 2] } }
    const second = { id: 'second', dependsOn: ['first'], output: 'b-two', expression: { op: 'add', args: [{ var: 'a.one' }, 1] } }
    const cases = [
      { inputs: { n: 1 }, expected: { 'a.one': 2, 'b-two': 3 } },
      { inputs: { n: 3 }, expected: { 'a.one': 6, 'b-two': 7 } },
      { inputs: { n: 0 }, expected: { 'a.one': 0, 'b-two': 1 } },
    ]
    const raw = { program: { inputs: ['n'], steps: [second, first] }, fixtures: cases }
    const canonical = { program: { inputs: ['n'], steps: [first, second] }, fixtures: cases, passed: 3, verifiedInputs: false }
    const draft = prepare(request, true, structuredReceipt({ operation: 'recipe-test', input_json: JSON.stringify(raw) }, canonical))
    expect(draft).toMatchObject({ kind: 'numeric-tool', fixturesPassed: 3 })
    expect(draft && JSON.parse(draft.body)).toEqual(canonical)
  })
  it('rejects a receipt for a different expression despite identical fixtures when inputs used the legacy program form', () => {
    const altered = { program: { ...program, steps: [{ id: 'double', dependsOn: [], output: 'd', expression: { op: 'add', args: [{ var: 'n' }, 1] } }] },
      fixtures, passed: 3, verifiedInputs: false }
    expect(prepare(request, true, structuredReceipt({ operation: 'recipe-test', input_json: JSON.stringify({ program, fixtures }) }, altered)))
      .toBeUndefined()
  })
})
describe('Finix committed inert draft qualification',()=>{
  it('requires host-approved draft mode; old tasks and no material result do not create anything',()=>{
    expect(prepare(document,false)).toBeUndefined()
    expect(prepare({ kind:'none',draft:document.draft },true)).toBeUndefined()
  })
  it('produces a real bounded text payload with a host-derived filename and immutable hash',()=>{
    const draft=prepare(document,true)!
    expect(draft.kind).toBe('document')
    expect(draft.mediaType).toBe('text/plain')
    expect(draft.body).toBe(body)
    expect(draft.bytes).toBe(Buffer.byteLength(body))
    expect(draft.sha256).toBe(createHash('sha256').update(body).digest('hex'))
    expect(draft.name).toBe('finix-draft-'+draft.sha256.slice(0,16)+'.txt')
    expect(api.validateInitiativeDraft(draft)).toEqual(draft)
    expect(()=>api.validateInitiativeDraft({ ...draft,body:body+' altered' })).toThrow()
  })
  it('refuses model supplied paths, extra fields, hidden controls and oversized text',()=>{
    expect(prepare({ ...document,draft:{ ...document.draft,path:'../../private.txt' } },true)).toBeUndefined()
    expect(prepare({ ...document,draft:{ kind:'document',body:body+'\u0000' } },true)).toBeUndefined()
    expect(prepare({ ...document,draft:{ kind:'document',body:'x'.repeat(16001) } },true)).toBeUndefined()
  })
  it('refuses same-size corruption during native store read-back',async()=>{
    const draft=prepare(document,true)!
    const ref={ attachmentId:'sha256:'+draft.sha256,bytes:draft.bytes,mediaType:draft.mediaType,name:draft.name }
    const corrupted=Buffer.from(draft.body);corrupted[0]=corrupted[0]!^1
    await expect(saveInitiativeDraftFile({ saveFile:async()=>ref as never,readFile:async()=>({ ref:ref as never,data:corrupted }) },draft as never)).rejects.toThrow('readback mismatch')
  })
  it('derives a numeric draft from the current successful native recipe verification, never a model claim',()=>{
    const request={ kind:'proposal',draft:{ kind:'numeric-tool' } }
    expect(prepare(request,true)).toBeUndefined()
    expect(prepare(request,true,receipt(true))).toBeUndefined()
    expect(prepare(request,true,receipt(false,'logos'))).toBeUndefined()
    expect(prepare(request,true,receipt(false,'recipe-test',[fixtures[0]!,{ inputs:{ n:1 },expected:{ d:11 } },fixtures[2]!]))).toBeUndefined()
    expect(prepare(request,true,[...receipt(),{ type:'turn/start',data:{ turn:2 } } as unknown as SessionEvent])).toBeUndefined()
    const draft=prepare(request,true,receipt())!
    expect(draft.kind).toBe('numeric-tool')
    expect(draft.fixturesPassed).toBe(3)
    expect(draft.mediaType).toBe('application/json')
    expect(JSON.parse(draft.body)).toMatchObject({ program,fixtures,passed:3,verifiedInputs:false })
    expect(api.validateInitiativeDraft(draft)).toEqual(draft)
  })
})

describe('verified inert table prototypes', () => {
  const request = { kind: 'proposal', draft: { kind: 'table-tool' } }
  const payload = { kind: 'table', id: 'clean-catalog', title: 'Fictitious catalog', columns: ['item'],
    steps: [{ op: 'trim', column: 'item' }], fixtures: [
      { inputs: { rows: [{ item: ' A ' }] }, expected: { rows: [{ item: 'A' }] } },
      { inputs: { rows: [{ item: ' B ' }] }, expected: { rows: [{ item: 'B' }] } },
      { inputs: { rows: [{ item: ' C ' }] }, expected: { rows: [{ item: 'C' }] } },
    ] }
  const actual = () => runAmplifier('table-recipe-test', JSON.stringify(payload)) as Record<string, unknown>
  it('preserves the exact current-cycle native verifier proof as an inert rollback-readable document', () => {
    const verified = actual()
    expect(verified.definitionFingerprint).toBe(createHash('sha256').update(JSON.stringify(payload)).digest('hex'))
    const events = structuredReceipt({ operation: 'table-recipe-test', payload }, verified)
    expect(prepare(request, false, events)).toBeUndefined()
    const draft = prepare(request, true, events)
    expect(draft).toMatchObject({ kind: 'document', mediaType: 'text/plain' })
    expect(draft).not.toHaveProperty('fixturesPassed')
    if (!draft) throw Error('missing verified draft')
    expect(JSON.parse(draft.body)).toMatchObject({ schema: 'phoenix.inert-table-prototype.v1', definition: payload,
      verification: { passed: 3, definitionFingerprint: verified.definitionFingerprint, externalValidation: false, installed: false } })
    expect(api.validateInitiativeDraft(draft)).toEqual(draft)
    const legacy = prepare(request, true, structuredReceipt({ operation: 'table-recipe-test', input_json: JSON.stringify(payload) }, verified))
    expect(legacy?.sha256).toBe(draft.sha256)
  })
  it('retains an approved inert prototype through a cold JSON ledger and suppresses a duplicate', async () => {
    const draft = prepare(request, true, structuredReceipt({ operation: 'table-recipe-test', payload }, actual()))
    if (!draft) throw Error('missing verified inert draft')
    const directory = await mkdtemp(join(tmpdir(), 'phoenix-table-draft-qa-'))
    try {
      const path = join(directory, 'ledger.json')
      const now = new Date('2027-01-01T09:00:00.000Z')
      const executor = { execute: async () => ({ summary: 'Propuesta por evaluar: Tabla ficticia', draft }) }
      const engine = new ProactivityEngine(new JsonProactivityStore(path), executor)
      const task = await engine.create({ title: 'Synthetic table review', instruction: 'Review text table prototype with fictitious data.',
        createdBy: 'user', targetAgentId: 'owner-qa', executionPolicy: 'companion-local', companionInitiative: true,
        companionInitiativeDrafts: true, recurrence: { kind: 'interval', everyMs: 300000 }, runAt: now.toISOString(),
        delivery: 'work', catchUp: 'latest' })
      await engine.runDue(now)
      const cold = new ProactivityEngine(new JsonProactivityStore(path), executor)
      expect((await cold.get(task.id))?.history[0]?.draft).toEqual(draft)
      await cold.runDue(new Date(now.getTime() + 300000))
      expect((await cold.get(task.id))?.history.filter(row => row.draft !== undefined)).toHaveLength(1)
      await cold.cancel(task.id)
      const closed = await new ProactivityEngine(new JsonProactivityStore(path), executor).get(task.id)
      expect(closed?.status).toBe('cancelled')
      expect(closed?.history[0]?.draft).toEqual(draft)
    } finally { await rm(directory, { recursive: true, force: true }) }
  })
  it('rejects mismatched, stale, failed, ambiguous, and unbound receipts', () => {
    const verified = actual(), args = { operation: 'table-recipe-test', payload }
    const altered = { ...payload, steps: [{ op: 'upper', column: 'item' }] }
    const { definitionFingerprint: _omitted, ...old } = verified
    expect(prepare(request, true, structuredReceipt({ ...args, payload: altered }, verified))).toBeUndefined()
    expect(prepare(request, true, structuredReceipt(args, old))).toBeUndefined()
    expect(prepare(request, true, structuredReceipt(args, { ...verified, passed: 7 }))).toBeUndefined()
    expect(prepare(request, true, structuredReceipt(args, { ...verified, unknown: 'not evidence' }))).toBeUndefined()
    expect(prepare(request, true, structuredReceipt({ ...args, input_json: '{}' }, verified))).toBeUndefined()
    const events = structuredReceipt(args, verified)
    expect(prepare(request, true, [...events, { type: 'turn/start', data: { turn: 2 } } as SessionEvent])).toBeUndefined()
    expect(prepare(request, true, [...events, events[2]!])).toBeUndefined()
    const failed = { ...events[2], data: { ...events[2]!.data, error: { code: 'rejected' } } } as SessionEvent
    expect(prepare(request, true, [events[0]!, events[1]!, failed])).toBeUndefined()
    const ambiguousResult = { type: 'tool/result', data: { message: { source: { callId: 'qa-structured' }, content: [
      { isError: 'unknown', content: [{ type: 'text', text: JSON.stringify(verified) }] },
    ] } } } as unknown as SessionEvent
    expect(prepare(request, true, [events[0]!, events[1]!, ambiguousResult])).toBeUndefined()
    expect(prepare({ kind: 'proposal', draft: { kind: 'table-tool', body: 'Model supplied content' } }, true, events)).toBeUndefined()
  })
})
