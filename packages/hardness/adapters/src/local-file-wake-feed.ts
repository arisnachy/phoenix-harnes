/** Durable, exact-file local metadata feed. The model is never used to poll the filesystem. */
import { createHash,randomUUID } from 'node:crypto'
import { isAbsolute,resolve } from 'node:path'
import { MailFile } from './assistant-mail-store.ts'
import { localFileChange,sampleLocalFile,type LocalFileScope,type LocalFileObservation } from './local-file-wake-scope.ts'
import { MAX_LOCAL_FILE_WATCHES,wakeEvent,type WakeEngine,type WakeTrigger } from './wake-engine.ts'

const MAX_WATCHES=MAX_LOCAL_FILE_WATCHES
const arms=new WeakMap<WakeEngine,Promise<unknown>>()
const DIGEST=/^[a-f0-9]{64}$/u
const KINDS=['file.created','file.modified','file.deleted'] as const
/** Exact event types independently supported by the native file feed. */
export type LocalFileEventType=typeof KINDS[number]
type Issue='scope-changed'|'delivery-uncertain'
interface PendingFileEvent {
  readonly id:string
  readonly kind:LocalFileEventType
  readonly occurredAt:string
  readonly after:LocalFileObservation
}
/** Durable consent scope, baseline and outstanding event receipt. */
export interface LocalFileWakeRow {
  readonly triggerId:string
  readonly binding:string
  readonly scope:LocalFileScope
  readonly baseline:LocalFileObservation
  readonly ruleUpdatedAt:string
  readonly fireCount:number
  readonly needsBaseline?:true
  readonly pending?:PendingFileEvent
  readonly issue?:Issue
}
function record(value:unknown):Record<string,unknown>{
  if(value===null||typeof value!=='object'||Array.isArray(value))throw Error('Invalid local file wake record')
  return value as Record<string,unknown>
}
function str(value:unknown,max:number):string{
  if(typeof value!=='string'||!value||value.length>max||/[\p{Cc}\p{Cf}]/u.test(value))throw Error('Invalid local file wake string')
  return value
}
function timestamp(value:unknown):string{
  const raw=str(value,64)
  if(!Number.isFinite(Date.parse(raw)))throw Error('Invalid local file watch timestamp')
  return raw
}
function observation(raw:unknown):LocalFileObservation{
  const value=record(raw)
  if(value.state==='absent')return { state:'absent' }
  const signature=str(value.signature,64),bytes=str(value.bytes,32)
  if(value.state!=='present'||!DIGEST.test(signature)||!/^\d+$/u.test(bytes))throw Error('Invalid file observation')
  return { state:'present',signature,bytes }
}
/** Compute the internal binding without disclosing the full absolute path in the wake rule.
 * @param scope - Exact canonical scope approved by the owner.
 * @returns Host-only binding digest.
 */
export function localFileBinding(scope:LocalFileScope):string{
  if(!isAbsolute(scope.root)||!/^\d+:\d+$/u.test(scope.rootIdentity)||!scope.relativePath||scope.relativePath.length>1024)
    throw Error('Invalid local file binding')
  const root=resolve(scope.root),relative=scope.relativePath
  return createHash('sha256').update(JSON.stringify([process.platform==='win32'?root.toLowerCase():root,
    scope.rootIdentity,process.platform==='win32'?relative.toLowerCase():relative])).digest('hex')
}
function parseRows(value:unknown):LocalFileWakeRow[]{
  if(!Array.isArray(value)||value.length>MAX_WATCHES)throw Error('Invalid local file wake ledger')
  const ids=new Set<string>()
  return value.map((raw:unknown)=>{
    const row=record(raw),triggerId=str(row.triggerId,256),binding=str(row.binding,64),s=record(row.scope)
    const scope={ root:str(s.root,2048),rootIdentity:str(s.rootIdentity,128),relativePath:str(s.relativePath,1024) }
    if(ids.has(triggerId)||binding!==localFileBinding(scope)||typeof row.fireCount!=='number'||!Number.isSafeInteger(row.fireCount)||row.fireCount<0)
      throw Error('Invalid local file wake binding')
    ids.add(triggerId)
    let pending:PendingFileEvent|undefined
    if(row.pending!==undefined){
      const event=record(row.pending),id=str(event.id,96),kind=event.kind
      if(!/^file-[a-f0-9-]{36}$/u.test(id)||!KINDS.includes(kind as LocalFileEventType))throw Error('Invalid pending file event')
      pending={ id,kind:kind as LocalFileEventType,occurredAt:timestamp(event.occurredAt),after:observation(event.after) }
    }
    if(row.issue!==undefined&&row.issue!=='scope-changed'&&row.issue!=='delivery-uncertain')throw Error('Invalid local file issue')
    if(row.needsBaseline!==undefined&&row.needsBaseline!==true)throw Error('Invalid local file rebaseline flag')
    return { triggerId,binding,scope,baseline:observation(row.baseline),ruleUpdatedAt:timestamp(row.ruleUpdatedAt),fireCount:row.fireCount,
      ...(row.needsBaseline===true?{ needsBaseline:true }:{}),...(pending?{ pending }:{}),
      ...(row.issue!==undefined?{ issue:row.issue }:{}) }
  })
}
/** Owner-local watch baseline storage, atomically persisted before dispatch. */
export class LocalFileWakeLedger {
  private readonly file:MailFile<LocalFileWakeRow[]>
  constructor(path:string){this.file=new MailFile(path,()=>[],parseRows)}
  /** Read the durable native file watch baseline and receipt records.
   * @returns Durable validated watch rows.
   */
  list():Promise<LocalFileWakeRow[]>{return this.file.read()}
  /** Atomically replace the record for one exact file watch.
   * @param row New baseline or receipt.
   */
  async put(row:LocalFileWakeRow):Promise<void>{await this.file.change(rows=>[...rows.filter(x=>x.triggerId!==row.triggerId),row])}
  /** Persist a new authorized baseline only when its watch does not exist.
   * @param row Initial authorized baseline; never reset an existing watch.
   */
  async ensure(row:LocalFileWakeRow):Promise<void>{
    await this.file.change(rows=>rows.some(x=>x.triggerId===row.triggerId)?rows:[...rows,row])
  }
  /** Remove a terminal or deleted native watch from the metadata ledger.
   * @param id Terminal or deleted rule id.
   */
  async remove(id:string):Promise<void>{await this.file.change(rows=>rows.filter(row=>row.triggerId!==id))}
}
/** Arm one explicitly approved exact path. Caller enforces the owner consent gate.
 * @param engine - Durable protected wake engine.
 * @param ledger - Owner-local metadata baseline store.
 * @param scope - Exact approved canonical path.
 * @param baseline - Confirmed metadata observed at approval, never historical events.
 * @param targetAgentId - Owner's exact conversation.
 * @param eventType - One expected observation transition.
 * @param once - Whether to complete after one confirmed notice.
 * @param title - User-visible watch label.
 * @returns Durable native rule.
 */
export async function armLocalFileWatch(engine:WakeEngine,ledger:LocalFileWakeLedger,scope:LocalFileScope,baseline:LocalFileObservation,
  targetAgentId:string,eventType:LocalFileEventType,once:boolean,title:string):Promise<WakeTrigger>{
  const run=async():Promise<WakeTrigger>=>{
    const binding=localFileBinding(scope),rules=await engine.list()
    const known=new Map(rules.map(rule=>[rule.id,rule]))
    for(const row of await ledger.list()){
      const rule=known.get(row.triggerId)
      if(!rule||rule.status==='cancelled'||rule.status==='completed'||rule.localFileBinding!==row.binding)await ledger.remove(row.triggerId)
    }
    const rule=await engine.create({ title,source:'local-filesystem',eventType,instruction:'Notify the owner of the exact approved local file metadata change.',
      mode:'notify',createdBy:'user',targetAgentId,once,localFileBinding:binding })
    try{
      await ledger.ensure({ triggerId:rule.id,binding,scope,baseline,ruleUpdatedAt:rule.updatedAt,fireCount:rule.fireCount })
    }catch(error){
      if(!known.has(rule.id))await engine.cancel(rule.id)
      throw error
    }
    return rule
  }
  const result=(arms.get(engine)??Promise.resolve()).then(run)
  arms.set(engine,result.then(()=>undefined,()=>undefined))
  return result
}
/** Verify quiet metadata changes and dispatch only exact consent-bound notifications. */
export class LocalFileWakeFeed {
  private active:Promise<void>|undefined
  private stopped=false
  constructor(private readonly engine:WakeEngine,private readonly ledger:LocalFileWakeLedger){}
  /** Reconcile authorized metadata; concurrent callers share the active pass.
   * @returns Completed single serialized metadata pass.
   */
  poll():Promise<void>{
    if(this.stopped)return Promise.resolve()
    if(!this.active)this.active=this.scan().finally(()=>{this.active=undefined})
    return this.active
  }
  /** Stop future observations and await the in-flight native pass. */
  async stop():Promise<void>{this.stopped=true;await this.active}
  private isStopped():boolean{return this.stopped}
  private async scan():Promise<void>{
    for(const row of await this.ledger.list()){
      if(this.isStopped())return
      const rule=await this.engine.get(row.triggerId)
      if(!rule||rule.status==='cancelled'||rule.status==='completed'||rule.localFileBinding!==row.binding){await this.ledger.remove(row.triggerId);continue}
      if(rule.status==='paused'){
        if(!row.needsBaseline){const { pending:_pending,issue:_issue,...rest }=row;await this.ledger.put({ ...rest,needsBaseline:true })}
        continue
      }
      if(row.pending&&rule.history.some(item=>item.eventId===row.pending?.id&&item.status==='completed')){
        await this.commit(row,row.pending.after,rule);continue
      }
      if(row.issue)continue
      let after:LocalFileObservation
      try{after=await sampleLocalFile(row.scope)}catch{await this.ledger.put({ ...row,issue:'scope-changed' });continue}
      if(row.needsBaseline||row.ruleUpdatedAt!==rule.updatedAt){await this.commit(row,after,rule);continue}
      if(this.isStopped())return
      if(row.pending){await this.deliver(row,rule);continue}
      const change=localFileChange(row.baseline,after)
      if(!change)continue
      const kind:LocalFileEventType=`file.${change}`
      if(kind!==rule.eventType){await this.commit(row,after,rule);continue}
      const pending:PendingFileEvent={ id:'file-'+randomUUID(),kind,occurredAt:new Date().toISOString(),after }
      const staged={ ...row,pending }
      await this.ledger.put(staged)
      if(!this.isStopped())await this.deliver(staged,rule)
    }
  }
  private async commit(row:LocalFileWakeRow,baseline:LocalFileObservation,rule:WakeTrigger):Promise<void>{
    await this.ledger.put({ triggerId:row.triggerId,binding:row.binding,scope:row.scope,baseline,
      ruleUpdatedAt:rule.updatedAt,fireCount:rule.fireCount })
  }
  private async deliver(row:LocalFileWakeRow,rule:WakeTrigger):Promise<void>{
    const pending=row.pending
    if(!pending)return
    const event=wakeEvent({ id:pending.id,source:'local-filesystem',eventType:pending.kind,occurredAt:pending.occurredAt,
      attributes:{ path:row.scope.relativePath } })
    const result=await this.engine.emitLocalFile(event,rule.id,row.binding)
    const latest=await this.engine.get(rule.id)
    if(latest?.history.some(item=>item.eventId===pending.id&&item.status==='completed')){await this.commit(row,pending.after,latest);return}
    if(latest?.status!=='active')return
    if(result.deferred)return
    await this.ledger.put({ ...row,ruleUpdatedAt:latest.updatedAt,fireCount:latest.fireCount,issue:'delivery-uncertain' })
  }
}
/** Install lightweight metadata reconciliation; no model polling or filesystem content reads.
 * @param feed - Native local file feed.
 * @param onFailure - Content-free diagnostic callback.
 * @param pollMs - Bounded polling interval; defaults to five seconds.
 * @returns Disposer.
 */
export function installLocalFileWakeFeed(feed:LocalFileWakeFeed,onFailure:()=>void,pollMs=5000):()=>void{
  if(!Number.isInteger(pollMs)||pollMs<5000)throw Error('Local file polling interval must be at least five seconds')
  const tick=()=>{void feed.poll().catch(()=>{onFailure()})}
  const timer=setInterval(tick,pollMs);timer.unref();tick()
  return ()=>{clearInterval(timer);void feed.stop()}
}
