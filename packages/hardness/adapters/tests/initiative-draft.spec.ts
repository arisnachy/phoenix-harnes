import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import * as proposal from '../src/initiative-proposal.ts'
import { saveInitiativeDraftFile } from '../src/initiative-draft.ts'
import type { SessionEvent } from '@phoenix-ai/dsh-session'

interface Draft {
  kind:'document'|'numeric-tool'
  name:string
  mediaType:string
  sha256:string
  bytes:number
  body:string
  fixturesPassed?:number
}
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
