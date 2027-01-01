/** Bounded inert artifacts for an explicitly approved Finix initiative. */
import { createHash } from 'node:crypto'
import type { SessionEvent } from '@phoenix-ai/dsh-session'
import type { ContentBlock } from '@phoenix-ai/dsh-llm'

const MAX_BYTES=16000

/** A durable review draft, never executable authority or a tool installation. */
export interface InitiativeDraft {
  readonly kind:'document'|'numeric-tool'
  readonly name:string
  readonly mediaType:'text/plain'|'application/json'
  readonly sha256:string
  readonly bytes:number
  readonly body:string
  readonly fixturesPassed?:number
}

function object(value:unknown):value is Record<string,unknown>{
  return value!==null&&typeof value==='object'&&!Array.isArray(value)
}
function fields(value:Record<string,unknown>,allowed:readonly string[]):boolean{
  return Object.keys(value).every(key=>allowed.includes(key))
}
function validText(body:unknown):body is string{
  return typeof body==='string'&&body.trim().length>=40&&Buffer.byteLength(body,'utf8')<=MAX_BYTES
    &&!/[\p{Cf}\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]/u.test(body)
}
function makeDraft(kind:InitiativeDraft['kind'],body:string,fixturesPassed?:number):InitiativeDraft{
  if(!validText(body))throw Error('invalid bounded initiative draft body')
  if(kind==='numeric-tool'&&(!Number.isSafeInteger(fixturesPassed)||fixturesPassed===undefined||fixturesPassed<3||fixturesPassed>8))throw Error('invalid native fixture receipt')
  const sha256=createHash('sha256').update(body,'utf8').digest('hex')
  const extension=kind==='document'?'txt':'json'
  return { kind,name:'finix-draft-'+sha256.slice(0,16)+'.'+extension,mediaType:kind==='document'?'text/plain':'application/json',
    sha256,bytes:Buffer.byteLength(body,'utf8'),body,...(fixturesPassed===undefined?{}:{ fixturesPassed }) }
}
function numberMap(value:unknown):readonly [string,number][]|undefined{
  if(!object(value)||Object.keys(value).length<1||Object.keys(value).length>64)return undefined
  const pairs:[string,number][]=[]
  for(const [key,n] of Object.entries(value)){
    if(!/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/u.test(key)||typeof n!=='number'||!Number.isFinite(n))return undefined
    pairs.push([key,n])
  }
  return pairs.sort(([a],[b])=>a.localeCompare(b))
}
function fixtureSignature(value:unknown):string|undefined{
  if(!Array.isArray(value)||value.length<3||value.length>8)return undefined
  const signatures:string[]=[]
  const seenInputs=new Set<string>()
  for(const entry of value){
    if(!object(entry)||!fields(entry,['inputs','expected']))return undefined
    const inputs=numberMap(entry.inputs),expected=numberMap(entry.expected)
    if(inputs===undefined||expected===undefined)return undefined
    const inputSignature=JSON.stringify(inputs)
    if(seenInputs.has(inputSignature))return undefined
    seenInputs.add(inputSignature)
    signatures.push(JSON.stringify([inputs,expected]))
  }
  return JSON.stringify(signatures)
}
/** Canonical structural correlation with the requested program, not a second evaluator. */
function programSignature(raw: unknown): string | undefined {
  if (!object(raw) || !fields(raw, ['inputs', 'steps']) || !Array.isArray(raw.inputs) || !Array.isArray(raw.steps)
    || raw.inputs.length < 1 || raw.inputs.length > 64 || raw.steps.length < 1 || raw.steps.length > 16) return undefined
  const identifier = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_.-]{0,63}$/u.test(value)
  const ids = (value: unknown): string[] | undefined => {
    if (!Array.isArray(value) || value.length > 64 || !value.every(identifier) || new Set(value).size !== value.length) return undefined
    return value
  }
  const inputs = ids(raw.inputs)
  if (inputs === undefined) return undefined
  let remaining = 512
  function expression(value: unknown, depth = 0): unknown {
    if (--remaining < 0 || depth > 16) throw Error('expression bound')
    if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e12) return value
    if (!object(value)) throw Error('expression object required')
    if (Object.hasOwn(value, 'var') && Object.keys(value).length === 1 && identifier(value.var)) return { var: value.var }
    if (!fields(value, ['op', 'args']) || !['add', 'sub', 'mul', 'div', 'min', 'max'].includes(String(value.op))
      || !Array.isArray(value.args) || value.args.length !== 2) throw Error('invalid expression')
    return { op: value.op, args: (value.args as unknown[]).map(item => expression(item, depth + 1)) }
  }
  const steps: { id: string; dependsOn: string[]; output: string; expression: unknown }[] = []
  try {
    for (const step of raw.steps as unknown[]) {
      if (!object(step) || !fields(step, ['id', 'dependsOn', 'output', 'expression']) || !identifier(step.id) || !identifier(step.output)) return undefined
      const dependsOn = ids(step.dependsOn)
      if (dependsOn === undefined || steps.some(existing => existing.id === step.id || existing.output === step.output)) return undefined
      steps.push({ id: step.id, dependsOn: [...dependsOn].sort(), output: step.output, expression: expression(step.expression) })
    }
  } catch { return undefined }
  return JSON.stringify({ inputs, steps: steps.sort((a, b) => a.id.localeCompare(b.id)) })
}

function recipeInputSignature(input: unknown): string | undefined {
  if (!object(input)) return undefined
  if (Object.hasOwn(input, 'program')) {
    if (!fields(input, ['program', 'fixtures'])) return undefined
    const program = programSignature(input.program), fixtures = fixtureSignature(input.fixtures)
    return program === undefined || fixtures === undefined ? undefined : JSON.stringify([program, fixtures])
  }
  if (!fields(input, ['inputs', 'output', 'expression', 'fixtures']) || typeof input.output !== 'string'
    || !Array.isArray(input.fixtures) || input.fixtures.length > 8) return undefined
  const output = input.output
  const fixtures: unknown[] = []
  for (const row of input.fixtures as unknown[]) {
    if (!object(row) || !fields(row, ['inputs', 'expected'])) return undefined
    fixtures.push({ inputs: row.inputs, expected: typeof row.expected === 'number' ? { [output]: row.expected } : row.expected })
  }
  return recipeInputSignature({ program: { inputs: input.inputs, steps: [{ id: 'formula', dependsOn: [], output, expression: input.expression }] }, fixtures })
}
function numericReceipt(raw:unknown):raw is { program: Record<string,unknown>;fixtures:unknown[];passed:number;verifiedInputs:false }{
  if(!object(raw)||!fields(raw,['program','fixtures','passed','verifiedInputs'])||!object(raw.program)
    ||!fields(raw.program,['inputs','steps'])||!Array.isArray(raw.program.inputs)||!Array.isArray(raw.program.steps)
    ||raw.program.inputs.length<1||raw.program.inputs.length>64||raw.program.steps.length<1||raw.program.steps.length>64
    ||!Array.isArray(raw.fixtures)||fixtureSignature(raw.fixtures)===undefined
    ||raw.passed!==raw.fixtures.length||raw.verifiedInputs!==false)return false
  return true
}
function json(value:unknown):unknown{
  if(typeof value!=='string'||Buffer.byteLength(value,'utf8')>MAX_BYTES)return undefined
  try{return JSON.parse(value) as unknown}catch{return undefined}
}
function recipeFromCurrentTurn(events:readonly SessionEvent[]):InitiativeDraft|undefined{
  const start=events.findLastIndex(event=>event.type==='turn/start')
  if(start<0)return undefined
  const pending=new Map<string,string>()
  let checked:InitiativeDraft|undefined
  for(const event of events.slice(start)){
    if(event.type==='tool/call'&&event.data.name==='phoenix_amplifier'){
      const args=json(event.data.arguments)
      const input=object(args)&&args.operation==='recipe-test'&&!(Object.hasOwn(args,'payload')&&Object.hasOwn(args,'input_json'))
        ? Object.hasOwn(args,'payload') ? args.payload : json(args.input_json) : undefined
      const signature=recipeInputSignature(input)
      if(signature!==undefined)pending.set(event.data.callId,signature)
      continue
    }
    if(event.type!=='tool/result')continue
    const id=event.data.message.source.callId,signature=pending.get(id)
    if(signature===undefined)continue
    pending.delete(id)
    const block=event.data.message.content.at(0)
    if(event.data.error||block===undefined||block.isError)continue
    for(const chunk of block.content){
      const result=chunk.type==='text'?json(chunk.text):undefined
      if(!numericReceipt(result)||recipeInputSignature({ program: result.program, fixtures: result.fixtures })!==signature)continue
      try{checked=makeDraft('numeric-tool',JSON.stringify(result,null,2),result.passed)}catch{continue}
    }
  }
  return checked
}

/** Read only the allowlisted native table proof fields, accepting the old unbound receipt only for counts.
 * @param raw - Current tool result payload, not model prose.
 * @param requireDefinition - Require a hash binding the exact verified definition for a draft.
 * @returns Validated aggregate proof without row data, or no evidence.
 */
export function readTableProof(raw: unknown, requireDefinition = false):
  { passed: number; fixtureFingerprint: string; definitionFingerprint?: string } | undefined {
  const required = ['kind', 'passed', 'fixtureFingerprint', 'verifiedInputs', 'persistent', 'externalValidation', 'externalPermissions']
  if (!object(raw) || !fields(raw, [...required, 'definitionFingerprint']) || required.some(key => !Object.hasOwn(raw, key))
    || raw.kind !== 'table' || typeof raw.passed !== 'number' || !Number.isInteger(raw.passed) || raw.passed < 3 || raw.passed > 8
    || raw.verifiedInputs !== false || raw.persistent !== false || raw.externalValidation !== false || raw.externalPermissions !== false
    || typeof raw.fixtureFingerprint !== 'string' || !/^[a-f0-9]{64}$/u.test(raw.fixtureFingerprint)) return undefined
  const bound = raw.definitionFingerprint
  if ((bound !== undefined || requireDefinition) && (typeof bound !== 'string' || !/^[a-f0-9]{64}$/u.test(bound))) return undefined
  return { passed: raw.passed, fixtureFingerprint: raw.fixtureFingerprint, ...(typeof bound === 'string' ? { definitionFingerprint: bound } : {}) }
}

function tablePrototypeFromCurrentTurn(events: readonly SessionEvent[]): InitiativeDraft | undefined {
  const start = events.findLastIndex(event => event.type === 'turn/start')
  if (start < 0) return undefined
  const calls = new Set<string>(), results = new Set<string>()
  const pending = new Map<string, { definition: Record<string, unknown>; fingerprint: string; count: number; draft?: InitiativeDraft }>()
  for (const event of events.slice(start)) {
    if (event.type === 'tool/call') {
      const id = String(event.data.callId)
      if (calls.has(id) || results.has(id)) { pending.delete(id); continue }
      calls.add(id)
      if (calls.size > 256) return undefined
      if (event.data.name !== 'phoenix_amplifier') continue
      const args = json(event.data.arguments)
      if (!object(args) || args.operation !== 'table-recipe-test' || !fields(args, ['operation', 'payload', 'input_json'])
        || Object.hasOwn(args, 'payload') === Object.hasOwn(args, 'input_json')) continue
      const definition = Object.hasOwn(args, 'payload') ? args.payload : json(args.input_json)
      const expected = ['id', 'title', 'kind', 'columns', 'steps', 'fixtures']
      if (!object(definition) || definition.kind !== 'table' || !fields(definition, expected)
        || expected.some(key => !Object.hasOwn(definition, key)) || !Array.isArray(definition.fixtures)
        || definition.fixtures.length < 3 || definition.fixtures.length > 8) continue
      const encoded = JSON.stringify(definition)
      if (Buffer.byteLength(encoded, 'utf8') > 8192) continue
      pending.set(id, { definition, fingerprint: createHash('sha256').update(encoded, 'utf8').digest('hex'), count: definition.fixtures.length })
      continue
    }
    if (event.type !== 'tool/result') continue
    const id = String(event.data.message.source.callId)
    if (results.has(id)) { pending.delete(id); continue }
    results.add(id)
    if (results.size > 256) return undefined
    const candidate = pending.get(id)
    const rawContent: unknown = event.data.message.content
    if (candidate === undefined || event.data.error || !Array.isArray(rawContent) || rawContent.length !== 1) continue
    const block: unknown = rawContent[0]
    if (!object(block) || (block.isError !== undefined && block.isError !== false)
      || !Array.isArray(block.content) || block.content.length !== 1) continue
    const chunk: unknown = block.content[0]
    if (!object(chunk) || chunk.type !== 'text') continue
    const proof = readTableProof(json(chunk.text), true)
    if (proof === undefined || proof.passed !== candidate.count || proof.definitionFingerprint !== candidate.fingerprint) continue
    // Use the legacy plain-text document kind: older hosts can still read the inert artifact.
    const document = { schema: 'phoenix.inert-table-prototype.v1', definition: candidate.definition,
      verification: { ...proof, verifiedInputs: false, externalValidation: false, installed: false },
      note: 'Prototipo inerte. Casos suministrados, no validación independiente. No ejecutar, instalar ni publicar sin revisión.' }
    try {
      const readable = JSON.stringify(document, null, 2)
      candidate.draft = makeDraft('document', Buffer.byteLength(readable, 'utf8') <= MAX_BYTES ? readable : JSON.stringify(document))
    } catch { /* Invalid or oversized inert content remains a proposal, not an artifact. */ }
  }
  return [...pending.values()].findLast(candidate => candidate.draft !== undefined)?.draft
}
/** Prepare one inert draft only under a Host-approved mode and from actual native recipe receipts.
 * @param raw Untrusted structured child result.
 * @param allowed Host-issued draft mode; never inferred from the child.
 * @param events Current scoped child session events.
 * @returns Bounded review draft or no draft. No storage, execution or promotion.
 */
export function prepareInitiativeDraft(raw:unknown,allowed:boolean,events:readonly SessionEvent[]):InitiativeDraft|undefined{
  if(!allowed||!object(raw)||raw.kind!=='proposal'||!object(raw.draft))return undefined
  const draft=raw.draft
  if(draft.kind==='document'&&fields(draft,['kind','body'])&&validText(draft.body))return makeDraft('document',draft.body)
  if(draft.kind==='numeric-tool'&&fields(draft,['kind']))return recipeFromCurrentTurn(events)
  if(draft.kind==='table-tool'&&fields(draft,['kind']))return tablePrototypeFromCurrentTurn(events)
  return undefined
}

/** Revalidate the complete persisted inert artifact, including content hash and host-derived metadata.
 * @param raw Untrusted serialized history draft.
 * @returns Canonical validated copy; throws if the record was altered.
 */
export function validateInitiativeDraft(raw:unknown):InitiativeDraft{
  if(!object(raw)||!fields(raw,['kind','name','mediaType','sha256','bytes','body','fixturesPassed'])
    ||(raw.kind!=='document'&&raw.kind!=='numeric-tool')||!validText(raw.body))throw Error('invalid initiative draft')
  if(raw.kind==='numeric-tool'){
    const recipe=json(raw.body)
    if(!numericReceipt(recipe)||raw.fixturesPassed!==recipe.passed)throw Error('invalid persisted numeric receipt')
  }else if(raw.fixturesPassed!==undefined)throw Error('invalid document fixture count')
  const expected=makeDraft(raw.kind,raw.body,raw.kind==='numeric-tool'&&typeof raw.fixturesPassed==='number'?raw.fixturesPassed:undefined)
  if(raw.name!==expected.name||raw.mediaType!==expected.mediaType||raw.sha256!==expected.sha256||raw.bytes!==expected.bytes)throw Error('initiative draft integrity mismatch')
  return expected
}

/** Native file reference for one inert draft. */
export type InitiativeDraftFile=Extract<ContentBlock,{ type:'file' }>['attachment']

/** Existing native content-addressed attachment service, not model-provided paths. */
export interface InitiativeDraftStore {
  saveFile(input:{ data:Uint8Array;mediaType:string;name:string }):Promise<InitiativeDraftFile>
  readFile(ref:InitiativeDraftFile,signal:AbortSignal):Promise<{ ref:InitiativeDraftFile;data:Uint8Array }>
}

/** Check that a native attachment reference exactly identifies the committed draft.
 * @param value Untrusted or returned native attachment metadata.
 * @param draft Canonical committed draft.
 * @returns Whether every file identity field agrees.
 */
export function matchesInitiativeDraftFile(value:unknown,draft:InitiativeDraft):value is InitiativeDraftFile{
  return object(value)&&value.attachmentId==='sha256:'+draft.sha256&&value.bytes===draft.bytes
    &&value.mediaType===draft.mediaType&&value.name===draft.name
}

/** Save and reopen an approved committed draft through the existing native attachment store.
 * @param store Host-owned attachment service.
 * @param value Persisted draft, revalidated before storage.
 * @returns Exact native file reference after read-back hash verification.
 */
export async function saveInitiativeDraftFile(store:InitiativeDraftStore,value:InitiativeDraft):Promise<InitiativeDraftFile>{
  const draft=validateInitiativeDraft(value),data=Buffer.from(draft.body,'utf8')
  const file=await store.saveFile({ data,mediaType:draft.mediaType,name:draft.name })
  if(!matchesInitiativeDraftFile(file,draft))throw Error('initiative draft attachment mismatch')
  const stored=await store.readFile(file,AbortSignal.timeout(3000))
  if(!matchesInitiativeDraftFile(stored.ref,draft)||stored.data.byteLength!==draft.bytes
    ||createHash('sha256').update(stored.data).digest('hex')!==draft.sha256)throw Error('initiative draft readback mismatch')
  return file
}
