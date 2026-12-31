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
    if(!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/u.test(key)||typeof n!=='number'||!Number.isFinite(n))return undefined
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
      const input=object(args)&&args.operation==='recipe-test'?json(args.input_json):undefined
      const signature=object(input)&&object(input.program)?fixtureSignature(input.fixtures):undefined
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
      if(!numericReceipt(result)||fixtureSignature(result.fixtures)!==signature)continue
      try{checked=makeDraft('numeric-tool',JSON.stringify(result,null,2),result.passed)}catch{continue}
    }
  }
  return checked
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
